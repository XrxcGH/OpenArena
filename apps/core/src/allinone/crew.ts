/**
 * The referee crew: who stands where, the head referee job, fouls, answers,
 * cards, and the way of a score from the head referee to the desk. Every rule
 * is checked here, whatever a page shows. The words are in the domain
 * (crew-says.ts), what pages get in crew-views.ts.
 *
 * With count only, the counts before a Submit live in one file in the machine
 * folder and never in the log.
 */

import { createHash } from 'node:crypto';
import { canonicalize, type AnyEnvelope, type FoulKind, type RefereeVote, type ReplayCause } from '@openarena/event-log';
import {
  CALL_ID,
  CREW_LINK_LOST_MS,
  DESK_PLACE,
  HEAD_PLACE,
  HEAD_REFEREE_STATION,
  ROLE_LABELS,
  WITHOUT_AFTER_SEC,
  STATE_WORDS,
  cardProblem,
  cardsNow,
  crewField,
  crewLimits,
  crewRefusal,
  crewRules,
  crewSetupProblems,
  countsFoulsOnly,
  crewStations,
  flattenBreakdown,
  foulCounts,
  foulFlat,
  foulPoints,
  foulProblem,
  foulRecordOf,
  formatClock,
  isPlayoffLevel,
  isFunMatch,
  isPracticeMatch,
  matchName,
  matchShort,
  movedPlaces,
  noFouls,
  placesProblem,
  readClock,
  resultFlag,
  rotationKind,
  rotationProblem,
  says,
  settingLock,
  sitsOutOf,
  startPlaces,
  startingCrew,
  startingRotation,
  type CardNow,
  type CardView,
  type CommitPayload,
  type CrewCard,
  type CrewField,
  type CrewFoul,
  type CrewLink,
  type CrewMatch,
  type CrewMatchView,
  type CrewRefusalCode,
  type CrewSetup,
  type CrewSlice,
  type CrewView,
  type DeskCrewView,
  type FoulCounts,
  type FoulView,
  type HeadJob,
  type HeadRefereeView,
  type MatchRecord,
  type MatchResult,
  type NextPlaces,
  type OpenArenaState,
  type PersonView,
  type PlaceView,
  type RefereeView,
  type ScorerStationDefinition,
  type SeatView,
  type StationEntry,
  type SubmitBlockCode,
  type SubmitState,
} from '@openarena/domain';
import { matchLengthSec } from '@openarena/schemas';
import { asking } from '../answers.js';
import type { AccessStore } from '../desk/access.js';
import type { MachineStore } from '../desk/machine.js';
import { Line, type EventFolder } from '../folder.js';
import { deviceRef, type CrewAccess } from './crew-access.js';
import { CLAIM_LIVE_MS, byOf, type Actor, type CommandResult, type Engine } from './engine.js';

export interface CrewDeps {
  state: () => OpenArenaState;
  now: () => Date;
  /** Every entry, also those that still wait for the disk. */
  events: () => readonly AnyEnvelope[];
  /** Resolves once all that is logged is on the disk; rejects when the disk refused it. */
  saved: () => Promise<void>;
  access: AccessStore;
  crewAccess: CrewAccess;
  machine: MachineStore;
  folder: EventFolder;
  /** Writes a file of the event folder; rejects when the disk refuses it. */
  saveFile: (name: string, value: unknown) => Promise<void>;
  /** A count changed that no event says: the live score looks again. */
  scoreChanged: (matchKey: string) => void;
}

type Input = Record<string, unknown>;
type Refusal = CommandResult<never>;
/** A call that came after the score was with the desk, or after it was posted. */
type Late = 'afterSubmit' | 'afterPost' | null;

const NAMES_FILE = 'crew-names.json';
const COUNTS_FILE = 'foul-counts.json';
const TAPS_KEPT = 20;
/** Submit waits this long after the end: a foul called at the buzzer is still being typed. */
const AFTER_END_MS = 3000;
const NAME_LENGTH = 40;

const no = (code: CrewRefusalCode, fill: Record<string, string | number> = {}, problems?: string[]): Refusal => ({ ok: false, ...crewRefusal(code, fill), ...(problems ? { problems } : {}) });
const done = <T>(events: AnyEnvelope[] = [], body?: T, text?: string): CommandResult<T> => ({ ok: true, events, ...(body !== undefined ? { body } : {}), ...(text ? { says: text } : {}) });
const has = (a: Actor, ...roles: Actor['roles'][number][]): boolean => roles.some((r) => a.roles.includes(r));
const words = (v: unknown): string => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');
const same = (a: unknown, b: unknown): boolean => canonicalize(a ?? null) === canonicalize(b ?? null);
const clockOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 3600 ? v : null);
const kindOf = (v: unknown): FoulKind | null => (v === 'minor' || v === 'major' ? v : null);
const placeWith = (places: Readonly<Record<string, string | null>>, refereeId: string): string | null => Object.keys(places).find((p) => places[p] === refereeId) ?? null;

/** Only what the crew setup has goes in the log: a name that a page sends along never does. */
function cleanSetup(s: CrewSetup): CrewSetup {
  return {
    headReferee: s.headReferee,
    counting: s.counting,
    missingTablet: s.missingTablet,
    fields: s.fields.map((f) => ({
      fieldId: f.fieldId,
      referees: f.referees.map((r) => ({ refereeId: r.refereeId })),
      places: f.places.map((p) => ({ placeId: p.placeId, label: p.label.trim(), sides: [...p.sides], boxes: [...p.boxes] })),
      scorers: f.scorers.map((t) => ({ stationId: t.stationId, label: t.label.trim(), sides: [...t.sides], boxes: [...t.boxes] })),
    })),
  };
}

/** Count only: what the tablets counted since the last Submit of one match. */
interface OpenCount {
  startedAt: string;
  /** The count of the last Submit, which these go on from. */
  base: FoulCounts;
  tablets: Record<string, { counts: FoulCounts; taps: string[] }>;
  /** Totals the head referee typed, by side and kind. */
  typed: Record<string, number>;
}

/** The count after its line in the log: from zero again, but each tablet's last taps stay known, since one may come twice. */
const logged = (c: OpenCount, counts: FoulCounts): OpenCount => ({
  startedAt: c.startedAt,
  base: counts,
  tablets: Object.fromEntries(Object.entries(c.tablets).map(([p, t]) => [p, { counts: noFouls(Object.keys(counts)), taps: t.taps }])),
  typed: {},
});

interface Found {
  record: MatchRecord;
  field: CrewField;
  cm: CrewMatch;
}

/** A crew referee's seat on this device. */
interface Seat {
  field: CrewField;
  refereeId: string;
}

export class Crew {
  /** When each referee tablet, and each field's head referee tablet, was last heard. Never logged. */
  readonly #seen = new Map<string, number>();
  readonly #headSeen = new Map<string, number>();
  readonly #startedAt: number;
  #names: Record<string, string>;
  /** Saves of the setup and the names, one after another, so each is checked against what the one before it left. */
  readonly #setupLine = new Line();
  #counts: Record<string, OpenCount>;
  /** The counts in the file. */
  #countsSaved: Record<string, OpenCount>;
  /** The counts on their way to the file, whose log lines are saved. */
  #countsGoing: Record<string, OpenCount> | null = null;
  readonly #countLine = new Line();
  /** The newest save of the counts. */
  #countSave: Promise<void> = Promise.resolve();
  /** Goes up each time counts are taken back, so no save that waited counts them as saved. */
  #countRound = 0;

  constructor(
    private readonly d: CrewDeps,
    private readonly e: Engine,
  ) {
    this.#startedAt = d.now().getTime();
    this.#names = d.folder.readJsonSafe<{ names?: Record<string, string> }>(NAMES_FILE)?.names ?? {};
    const stored = d.machine.readJson<{ eventKey?: string; matches?: Record<string, OpenCount> }>(COUNTS_FILE);
    this.#counts = stored?.eventKey === e.eventKey() ? (stored?.matches ?? {}) : {};
    // The core stopped between the count's line in the log and the file: the log has these taps.
    for (const [k, c] of Object.entries(this.#counts)) {
      const counted = this.slice?.matches[k]?.counted;
      if (counted && canonicalize(counted) !== canonicalize(c.base)) this.#counts[k] = logged(c, counted);
    }
    this.#countsSaved = this.#counts;
  }

  // -------------------------------------------------------------------------
  // What the state says
  // -------------------------------------------------------------------------

  get slice(): CrewSlice | undefined {
    return this.d.state().crew;
  }

  get setup(): CrewSetup | null {
    return this.slice?.setup ?? null;
  }

  /** What this event saves of a foul. An event setting, so the crew keeps no copy. */
  get foulRecord(): 'full' | 'countOnly' {
    return foulRecordOf(this.d.state().event.rules);
  }

  #record(matchKey: unknown): MatchRecord | null {
    return typeof matchKey === 'string' ? (this.d.state().matches.byKey[matchKey] ?? null) : null;
  }

  /** The crew of the field of a match, or null: the match works as before. */
  fieldOf(record: MatchRecord | null | undefined): CrewField | null {
    return record ? crewField(this.setup, record.match.fieldId) : null;
  }

  #cm(record: MatchRecord): CrewMatch {
    return (
      this.slice!.matches[record.match.matchKey] ?? { places: this.slice!.placed[record.match.fieldId] ?? {}, fouls: [], counted: null, votes: {}, redFirst: null, submitted: null, takenBack: null, announced: null, replayCause: null, endedAt: null }
    );
  }

  #find(matchKey: unknown): Found | Refusal {
    if (!this.setup) return no('noCrew');
    const record = this.#record(matchKey);
    if (!record) return { ok: false, status: 404, says: says('aio.matchNotFound') };
    const field = this.fieldOf(record);
    return field ? { record, field, cm: this.#cm(record) } : no('noCrew');
  }

  /** The match that holds a field, or null. One that waits for a replay does not. */
  #openOn(fieldId: string): MatchRecord | null {
    const r = this.#record(this.d.state().matches.onField[fieldId]);
    return r && r.state !== 'replayPending' && r.state !== 'scheduled' && r.state !== 'posted' ? r : null;
  }

  /** The match the pages of a field show: the one on it, else the one posted last. */
  shown(fieldId: string): MatchRecord | null {
    const { onField, byKey } = this.d.state().matches;
    const on = this.#record(onField[fieldId]);
    if (on && this.slice?.matches[on.match.matchKey]) return on;
    const posted = Object.keys(this.slice?.matches ?? {}).map((k) => byKey[k]).filter((r): r is MatchRecord => r?.state === 'posted' && r.match.fieldId === fieldId);
    return posted.sort((a, b) => (b.postedSeq ?? 0) - (a.postedSeq ?? 0))[0] ?? null;
  }

  stations(fieldId?: string): ScorerStationDefinition[] {
    return (this.setup?.fields ?? []).filter((f) => fieldId === undefined || f.fieldId === fieldId).flatMap(crewStations);
  }

  /** The field of a seat or station, to show on its button. Only with more than one field. */
  fieldName(id: string): { field?: string } {
    const fields = this.setup?.fields ?? [];
    const own = fields.length > 1 ? fields.find((f) => f.referees.some((r) => r.refereeId === id) || crewStations(f).some((s) => s.stationId === id)) : undefined;
    return own ? { field: this.e.fieldLabel(own.fieldId) } : {};
  }

  #label(field: CrewField, placeId: string): string {
    return placeId === HEAD_PLACE ? 'HEAD' : placeId === DESK_PLACE ? 'DESK' : (field.places.find((p) => p.placeId === placeId)?.label ?? placeId);
  }

  #placeViews(field: CrewField, places: Readonly<Record<string, string | null>>): PlaceView[] {
    return field.places.map((p) => ({ placeId: p.placeId, label: p.label, refereeId: places[p.placeId] ?? null, name: this.#names[places[p.placeId] ?? ''] ?? null }));
  }

  #now(fieldId: string): Record<string, string | null> {
    return this.slice?.placed[fieldId] ?? {};
  }

  #rotation(fieldId: string) {
    return { direction: 'clockwise' as const, ...(this.slice?.rotation[fieldId] ?? startingRotation(this.e.program())) };
  }

  /** The coming move, or null when the referees stay. */
  #next(field: CrewField): NextPlaces | null {
    const { fieldId } = field;
    const s = this.d.state();
    const coming = this.#openOn(fieldId) ?? s.matches.order.map((k) => s.matches.byKey[k]!).find((r) => (r.state === 'scheduled' || r.state === 'replayPending') && r.match.fieldId === fieldId && rotationKind(r.match.level) !== null);
    const kind = (coming && rotationKind(coming.match.level)) ?? (s.playoffs?.bracket.published ? 'playoff' : 'qualification');
    const every = this.#rotation(fieldId)[kind];
    if (every === 0 || field.places.length === 0) return null;
    return { inMatches: Math.max(1, every - (this.slice?.sinceMove[fieldId]?.[kind] ?? 0)), places: this.#placeViews(field, movedPlaces(field, this.#now(fieldId), this.#rotation(fieldId).direction)) };
  }

  // -------------------------------------------------------------------------
  // Tablets
  // -------------------------------------------------------------------------

  #ms(): number {
    return this.d.now().getTime();
  }

  #link(at: number | undefined): CrewLink {
    return at === undefined ? 'never' : this.#ms() - at <= CREW_LINK_LOST_MS ? 'here' : 'lost';
  }

  /** The short name of the device that asks. */
  #ref(actor: Actor): string | null {
    const device = actor.device ?? actor.cookie;
    return device ? deviceRef(device) : null;
  }

  seatOf(actor: Actor): Seat | null {
    if (!has(actor, 'referee') || !actor.seat || actor.seat.event !== this.e.eventKey()) return null;
    const { seatId } = actor.seat;
    const field = this.setup?.fields.find((f) => f.referees.some((r) => r.refereeId === seatId));
    return field ? { field, refereeId: seatId } : null;
  }

  /** Every referee and scorer tablet of the crew and whether it is here, or null without a crew. */
  tablets(): Array<{ stationId: string; label: string; here: boolean; lastSeenMsAgo: number | null }> | null {
    if (!this.setup) return null;
    return this.setup.fields.flatMap((f) => this.#seats(f)).filter((s) => s.role !== 'headReferee').map((s) => ({ stationId: s.seatId, label: s.label, here: s.link === 'here', lastSeenMsAgo: s.lastSeenMsAgo }));
  }

  /** The name in the crew list of a seat. Names are never in the log. */
  nameOf(seatId: string): string | null {
    return this.#names[seatId] ?? null;
  }

  /** The seat of a tablet and where that person stands now, or null for a tablet with no seat. */
  placeOf(actor: Actor): { id: string; label: string; fieldId: string } | null {
    const seatId = actor.seat?.event === this.e.eventKey() ? actor.seat.seatId : null;
    for (const field of this.setup?.fields ?? []) {
      const seat = this.#seats(field).find((s) => s.seatId === seatId && s.role !== 'headReferee');
      if (seat) return { id: seat.seatId, label: seat.label, fieldId: field.fieldId };
    }
    return null;
  }

  /** The seats of the tablets heard from since then, the head referee's too. */
  heardSince(at: number): string[] {
    const heads = [...this.#headSeen].map(([fieldId, seen]) => [`${HEAD_PLACE} ${fieldId}`, seen] as const);
    return [...this.#seen, ...heads].filter(([, seen]) => seen >= at).map(([id]) => id);
  }

  #heard(seat: Seat): void {
    this.#seen.set(seat.refereeId, this.#ms());
  }

  /** True when this referee tablet may score a station: its place in this match, or without one the place in the open match, else of now. */
  standsAt(actor: Actor, stationId: string, record?: MatchRecord): boolean {
    const seat = this.seatOf(actor);
    if (!seat) return false;
    const r = record ?? this.#openOn(seat.field.fieldId);
    if (r && r.match.fieldId !== seat.field.fieldId) return false;
    const stands = placeWith(r ? this.#cm(r).places : this.#now(seat.field.fieldId), seat.refereeId) === stationId;
    if (stands) this.#heard(seat);
    return stands;
  }

  /** False for a scorer tablet of the crew at another station than its own. One that signed in with the code and took no seat may score any. */
  scoresAt(actor: Actor, stationId: string): boolean {
    if (!this.setup) return true;
    const seatId = actor.seat?.event === this.e.eventKey() ? actor.seat.seatId : null;
    return seatId === null ? actor.joined !== true : seatId === stationId;
  }

  /** True for a station that is a referee's place. */
  isPlace(stationId: string): boolean {
    return this.setup?.fields.some((f) => f.places.some((p) => p.placeId === stationId)) === true;
  }

  isHead(actor: Actor, fieldId: string): boolean {
    if (this.setup?.headReferee !== 'tablet') return false;
    return this.#hadHead(actor, fieldId) && actor.head?.event === this.e.eventKey() && actor.head.fieldIds.includes(fieldId) && has(actor, 'official', 'desk');
  }

  /** Whether this device took the job. Whoever uses it now may be another person, who did not type the PIN. */
  #hadHead(actor: Actor, fieldId: string): boolean {
    const ref = this.#ref(actor);
    return ref !== null && this.slice?.heads[fieldId]?.deviceRef === ref;
  }

  /** The field whose head referee this device is, or null. */
  headField(actor: Actor): string | null {
    return this.setup?.fields.find((f) => this.isHead(actor, f.fieldId))?.fieldId ?? null;
  }

  /** The review moved from this tablet to the desk. One that signs in as the desk is the desk. */
  movedFrom(actor: Actor): boolean {
    const ref = this.#ref(actor);
    return ref !== null && !has(actor, 'desk') && this.slice?.movedFrom?.includes(ref) === true;
  }

  /** Why this device may not act as the head referee of a field, or null. */
  headRefusal(actor: Actor, fieldId: string): Refusal | null {
    if (!has(actor, 'official', 'desk')) return no('notHead');
    if (this.movedFrom(actor)) return no('headAtDesk');
    if (this.setup?.headReferee === 'desk') return null;
    if (this.isHead(actor, fieldId)) {
      this.#headSeen.set(fieldId, this.#ms());
      return null;
    }
    return no(this.slice?.heads[fieldId] && !this.#hadHead(actor, fieldId) ? 'headElsewhere' : 'notHead');
  }

  /** A page of the head referee asked for something: that tablet is here. */
  hearHead(actor: Actor): void {
    const fieldId = this.headField(actor);
    if (fieldId) this.#headSeen.set(fieldId, this.#ms());
  }

  /** Where the head referee can say yes: on a linked tablet, on one with no link now, or only at the desk. */
  headTablet(): 'here' | 'away' | 'none' {
    if (this.setup?.headReferee !== 'tablet') return 'none';
    return this.setup.fields.some((f) => this.slice?.heads[f.fieldId] && this.#link(this.#headSeen.get(f.fieldId)) === 'here') ? 'here' : 'away';
  }

  #headJob(actor: Actor, fieldId: string): HeadJob {
    if (this.setup?.headReferee === 'desk') return { mode: 'desk', holder: has(actor, 'official', 'desk') && !this.movedFrom(actor) ? 'you' : 'other', link: 'here', lastSeenMsAgo: null };
    const at = this.#headSeen.get(fieldId);
    const held = this.slice?.heads[fieldId];
    return { mode: 'tablet', holder: this.isHead(actor, fieldId) ? 'you' : !held || this.#hadHead(actor, fieldId) ? 'nobody' : 'other', link: held ? this.#link(at) : 'never', lastSeenMsAgo: held && at !== undefined ? this.#ms() - at : null };
  }

  #seats(field: CrewField): SeatView[] {
    const now = this.#now(field.fieldId);
    const seat = (seatId: string, role: SeatView['role'], label: string, at: number | undefined): SeatView => ({
      seatId, role, label, name: this.#names[seatId] ?? null, link: this.#link(at), lastSeenMsAgo: at === undefined ? null : this.#ms() - at, joinOpen: role !== 'headReferee' && this.d.crewAccess.joinOpen(seatId),
    });
    return [
      ...(this.setup!.headReferee === 'tablet' ? [seat(HEAD_PLACE, 'headReferee', 'HEAD REFEREE', this.slice!.heads[field.fieldId] ? this.#headSeen.get(field.fieldId) : undefined)] : []),
      ...field.referees.map((r) => seat(r.refereeId, 'referee', this.#label(field, placeWith(now, r.refereeId) ?? 'NO PLACE'), this.#seen.get(r.refereeId))),
      ...field.scorers.map((t) => seat(t.stationId, 'scorer', t.label, this.e.presence.get(t.stationId))),
    ];
  }

  /** The tablets a match needs, with whether each is here. A referee with no place is not one of them. */
  #needed(field: CrewField, places: Readonly<Record<string, string | null>>): Array<{ stationId: string; label: string; here: boolean }> {
    const standing = Object.values(places);
    return this.#seats(field)
      .filter((s) => s.role !== 'referee' || standing.includes(s.seatId))
      .map((s) => {
        const placeId = s.role === 'referee' ? placeWith(places, s.seatId)! : s.seatId;
        return { stationId: placeId, label: s.role === 'referee' ? this.#label(field, placeId) : s.label, here: s.link === 'here' };
      });
  }

  #tablets(field: CrewField, places: Readonly<Record<string, string | null>>): { here: number; of: number } {
    const all = this.#needed(field, places);
    return { here: all.filter((t) => t.here).length, of: all.length };
  }

  /** The tablets a start waits for. */
  missing(record: MatchRecord): Array<{ stationId: string; label: string }> {
    return this.#needed(this.fieldOf(record)!, this.#cm(record).places)
      .filter((t) => !t.here)
      .map(({ stationId, label }) => ({ stationId, label }));
  }

  // -------------------------------------------------------------------------
  // Setup, places, seats
  // -------------------------------------------------------------------------

  view(actor: Actor): CrewView | Refusal {
    const s = this.e.settings();
    const pack = this.e.pack();
    if (!s || !pack) return { ok: false, status: 409, says: says(s ? 'aio.packMissing' : 'aio.eventNotSetUp') };
    const setup = this.setup;
    return {
      ok: true,
      setup,
      starting: startingCrew(s.programId, pack, s.fields.map((f) => f.fieldId)),
      pinSet: this.d.crewAccess.pinSet(),
      foulRecord: this.foulRecord,
      countOnlyAllowed: countsFoulsOnly(s.programId),
      foulRecordLocked: !settingLock({ lock: 'foulRecord' }, this.d.state()).open,
      fields: (setup?.fields ?? []).map((f) => {
        const open = this.#openOn(f.fieldId);
        return {
          fieldId: f.fieldId,
          label: this.e.fieldLabel(f.fieldId),
          seats: this.#seats(f),
          referees: f.referees.map((r) => ({ refereeId: r.refereeId, name: this.#names[r.refereeId] ?? null })),
          now: this.#placeViews(f, this.#now(f.fieldId)),
          next: this.#next(f),
          rotation: this.#rotation(f.fieldId),
          closed: open ? crewRefusal('matchOpen', { match: matchName(open.match) }).says : null,
          head: this.#headJob(actor, f.fieldId),
        };
      }),
    };
  }

  saveSetup(actor: Actor, input: Input): Promise<CommandResult> {
    return this.#setupLine.add(() => this.#saveSetup(input));
  }

  async #saveSetup(input: Input): Promise<CommandResult> {
    const s = this.e.settings();
    const pack = this.e.pack();
    if (!s || !pack) return { ok: false, status: 409, says: says(s ? 'aio.packMissing' : 'aio.eventNotSetUp') };
    if (this.d.state().mode.fieldMode !== 'allInOne') return { ok: false, status: 409, says: says('aio.notAllInOne') };
    const problems = crewSetupProblems(input.setup, { programId: s.programId, pack, sideIds: this.e.sideIds(), fieldIds: s.fields.map((f) => f.fieldId) });
    const given = input.names && typeof input.names === 'object' && !Array.isArray(input.names) ? Object.entries(input.names as Input) : [];
    if (given.some(([id, n]) => !/^[A-Za-z0-9-]{1,16}$/.test(id) || (n !== null && (typeof n !== 'string' || n.length > NAME_LENGTH)))) problems.push(`A name has at most ${NAME_LENGTH} characters.`);
    if (problems.length > 0) return no('badInput', { problem: problems[0]! }, problems);
    const setup = cleanSetup(input.setup as CrewSetup);
    const before = this.setup;
    // A page sends the setup and the names it started from, so it never puts back what another desk changed since.
    const moved = input.from !== undefined && !same(input.from, before) && !same(setup, before);
    const namesFrom = (input.namesFrom ?? {}) as Input;
    const renamed = given.some(([id, n]) => id in namesFrom && words(namesFrom[id]) !== (this.#names[id] ?? '') && words(n) !== (this.#names[id] ?? ''));
    if (moved || renamed) return { ...no('crewChanged'), body: { setup: before, names: this.#names } };
    const events: AnyEnvelope[] = [];
    if (!before || canonicalize(before) !== canonicalize(setup)) {
      const open = s.fields.map((f) => this.#openOn(f.fieldId)).filter((r) => r !== null);
      const waits = this.#reviewMoves(before, setup, open);
      if (open.length > 0 && !waits) return no('matchOpen', { match: matchName(open[0]!.match) });
      events.push(this.#write('desk.crew.set', { setup, byRole: 'admin', ...(waits ? { moved: waits } : {}) }, 'admin'));
    }
    for (const f of setup.fields) {
      if (placesProblem(f, this.#now(f.fieldId)) === null && (f.places.length === 0 || this.slice!.placed[f.fieldId])) continue;
      events.push(this.#write('desk.crew.placed', { fieldId: f.fieldId, places: startPlaces(f), cause: 'start', byRole: 'admin' }, 'admin'));
    }
    if (given.length > 0) {
      // A setup the disk refuses never leaves its names.
      if (events.length > 0) await this.d.saved();
      const names = { ...this.#names, ...Object.fromEntries(given.map(([id, n]) => [id, words(n)])) };
      for (const [id, n] of Object.entries(names)) if (!n) delete names[id];
      await this.d.saveFile(NAMES_FILE, { names });
      this.#names = names;
    }
    return done(events, undefined, 'The crew is saved.');
  }

  /**
   * The one change while a match is open: only the review goes from the tablet to the desk. Every open match is over,
   * and one still waits for its Submit. Gives the matches that wait, or null.
   */
  #reviewMoves(before: CrewSetup | null, setup: CrewSetup, open: readonly MatchRecord[]): string[] | null {
    if (before?.headReferee !== 'tablet' || !same({ ...before, headReferee: 'desk' }, setup)) return null;
    const found = open.map((r) => this.#find(r.match.matchKey));
    if (!found.every((m): m is Found => !('ok' in m) && this.#over(m))) return null;
    const waits = found.filter((m) => this.#submitState(m) !== 'submitted').map((m) => m.record.match.matchKey);
    return waits.length > 0 ? waits : null;
  }

  setPlaces(actor: Actor, input: Input): CommandResult {
    const field = crewField(this.setup, String(input.fieldId));
    if (!field) return no('noCrew');
    const refused = this.headRefusal(actor, field.fieldId);
    if (refused) return refused;
    const problem = placesProblem(field, input.places);
    if (problem) return no('badInput', { problem });
    const open = this.#openOn(field.fieldId);
    if (open) return no('matchOpen', { match: matchName(open.match) });
    const places = input.places as Record<string, string | null>;
    if (field.places.every((p) => (this.#now(field.fieldId)[p.placeId] ?? null) === places[p.placeId])) return done();
    return done([this.#write('desk.crew.placed', { fieldId: field.fieldId, places: Object.fromEntries(field.places.map((p) => [p.placeId, places[p.placeId]])), cause: 'swap', byRole: this.#headRole() }, this.#headRole())]);
  }

  setRotation(actor: Actor, input: Input): CommandResult {
    const field = crewField(this.setup, String(input.fieldId));
    if (!field) return no('noCrew');
    const refused = this.headRefusal(actor, field.fieldId);
    if (refused) return refused;
    const problem = rotationProblem(input);
    if (problem) return no('badInput', { problem });
    if (input.from !== undefined && !same(input.from, this.#rotation(field.fieldId))) return no('crewChanged');
    return done([this.#write('desk.crew.rotationSet', { fieldId: field.fieldId, qualification: input.qualification, playoff: input.playoff, direction: input.direction ?? this.#rotation(field.fieldId).direction, byRole: this.#headRole() }, this.#headRole())]);
  }

  /** Moves the referees when a post reached the number. Also before the next match is loaded, when that write failed. */
  moveIfDue(fieldId: string): AnyEnvelope[] {
    const field = crewField(this.setup, fieldId);
    if (!field || !this.slice?.moveDue?.[fieldId]) return [];
    return [this.#write('desk.crew.placed', { fieldId, places: movedPlaces(field, this.#now(fieldId), this.#rotation(fieldId).direction), cause: 'rotation', byRole: 'core' }, 'core')];
  }

  /** The role a seat signs in with, or null when the crew has no such tablet. The head referee is never one of them. */
  seatRole(seatId: unknown): 'referee' | 'scorer' | null {
    for (const f of this.setup?.fields ?? []) {
      if (f.referees.some((r) => r.refereeId === seatId)) return 'referee';
      if (f.scorers.some((t) => t.stationId === seatId)) return 'scorer';
    }
    return null;
  }

  /** The refusal when another live tablet has the seat, or null. */
  seatTaken(seatId: string, device: string): Refusal | null {
    const holder = this.d.access.seats(this.e.eventKey()).get(seatId);
    const scorer = this.seatRole(seatId) === 'scorer';
    // After a restart each tablet has the usual time to come back.
    const live = holder !== undefined && holder !== device && this.#ms() - Math.max(this.#startedAt, (scorer ? this.e.presence.get(seatId) : this.#seen.get(seatId)) ?? 0) < CLAIM_LIVE_MS;
    if (!live && !(scorer && this.e.claimOf(seatId, device) === 'other')) return null;
    return no('seatTaken', { seat: this.#seatLabel(seatId) });
  }

  #seatLabel(seatId: string): string {
    return this.setup?.fields.flatMap((f) => this.#seats(f)).find((s) => s.seatId === seatId)?.label ?? seatId;
  }

  /** A tablet took a seat: from now on it counts as here. */
  sat(seatId: string): void {
    if (this.seatRole(seatId) === 'referee') this.#seen.set(seatId, this.#ms());
  }

  /** The tablet keeps its seat until this is saved. One that took the seat meanwhile stays. */
  async freeSeat(actor: Actor, seatId: unknown): Promise<CommandResult> {
    if (!this.setup) return no('noCrew');
    if (typeof seatId !== 'string' || !this.seatRole(seatId)) return no('badInput', { problem: 'The crew has no such tablet.' });
    const label = this.#seatLabel(seatId);
    const byRole = byOf(actor, ['desk', 'admin']);
    const holder = () => this.d.access.seats(this.e.eventKey()).get(seatId);
    const freed = holder();
    const ev = this.e.writeDesk('desk.config.changed', { section: 'crewSeat', byRole, stationId: seatId, action: 'released' }, byRole);
    await this.d.saved();
    if (holder() !== freed) return done([ev], undefined, `${label} has another tablet by now.`);
    this.d.access.freeSeat({ event: this.e.eventKey(), seatId });
    this.d.crewAccess.endJoin(seatId);
    this.#seen.delete(seatId);
    if (this.seatRole(seatId) === 'scorer') this.e.dropClaim(seatId);
    return done([ev], undefined, `${label} is free. Another tablet can join.`);
  }

  // -------------------------------------------------------------------------
  // The head referee job
  // -------------------------------------------------------------------------

  /** The caller checked the PIN. */
  claimHead(actor: Actor, input: Input): CommandResult {
    const field = crewField(this.setup, String(input.fieldId));
    if (!field) return no('noCrew');
    if (this.setup!.headReferee === 'desk') return no('badInput', { problem: 'The head referee is at the desk at this event.' });
    const ref = this.#ref(actor);
    if (!ref) return no('notHead');
    const before = this.slice!.heads[field.fieldId]?.deviceRef ?? null;
    if (before !== null && before !== ref && input.takeOver !== true) return no('takeOver');
    const byRole = byOf(actor, ['official', 'desk']);
    const events = before === ref ? [] : [this.#write('desk.headReferee.claimed', { fieldId: field.fieldId, deviceRef: ref, takenFrom: before, byRole }, byRole)];
    this.#headSeen.set(field.fieldId, this.#ms());
    return done(events);
  }

  releaseHead(actor: Actor, input: Input): CommandResult {
    const field = crewField(this.setup, String(input.fieldId));
    if (!field) return no('noCrew');
    const refused = this.headRefusal(actor, field.fieldId);
    if (refused) return refused;
    if (this.setup!.headReferee === 'desk') return done();
    this.#headSeen.delete(field.fieldId);
    return done([this.#write('desk.headReferee.released', { fieldId: field.fieldId, deviceRef: this.#ref(actor), byRole: 'headReferee' }, 'headReferee')]);
  }

  #headRole(): string {
    return this.setup?.headReferee === 'desk' ? 'desk' : 'headReferee';
  }

  #write(type: Parameters<Engine['writeCrew']>[0], data: object, by: string, matchKey?: string): AnyEnvelope {
    return this.e.writeCrew(type, data, by, matchKey);
  }

  // -------------------------------------------------------------------------
  // Fouls
  // -------------------------------------------------------------------------

  #countOnly(): boolean {
    return this.foulRecord === 'countOnly';
  }

  /** Who calls: a referee from the place it stands at in this match, or the head referee. */
  #caller(actor: Actor, m: Found): { placeId: string; refereeId: string | null; by: string } | Refusal {
    const seat = this.seatOf(actor);
    const placeId = seat && seat.field.fieldId === m.field.fieldId ? placeWith(m.cm.places, seat.refereeId) : null;
    if (seat && placeId) {
      this.#heard(seat);
      return { placeId, refereeId: seat.refereeId, by: `referee:${placeId}` };
    }
    if (has(actor, 'referee') && !this.isHead(actor, m.field.fieldId)) return no('noPlace');
    const refused = this.headRefusal(actor, m.field.fieldId);
    if (refused) return refused;
    return { placeId: this.setup!.headReferee === 'desk' ? DESK_PLACE : HEAD_PLACE, refereeId: null, by: this.#headRole() };
  }

  /** Why a call about this match cannot land now, or null. */
  #foulsClosed(m: Found, startedAt?: unknown): Refusal | null {
    const { state } = m.record;
    const fill = { match: matchName(m.record.match), state: STATE_WORDS[state] };
    if (startedAt !== undefined && m.record.startedAt !== null && startedAt !== m.record.startedAt) return no('earlierRun', fill);
    const open = ['running', 'scoring', 'underReview', 'committed', 'posted'].includes(state) || (state === 'aborted' && m.record.startedAt !== null);
    return open ? null : no('foulsClosed', fill);
  }

  /** What a call that comes late did, worked out before it is written. */
  #late(m: Found): Late {
    if (m.record.state === 'posted' || m.record.state === 'committed') return 'afterPost';
    return this.#submitState(m) === 'submitted' ? 'afterSubmit' : null;
  }

  /** A foul call from start to end: who, whether it is open, the write, and Submit taken back when it was with the desk. */
  #call(m: Found, late: Late, ev: AnyEnvelope): CommandResult<{ late: Late }> {
    return done([ev, ...this.changed(m.record.match.matchKey)], { late });
  }

  addFoul(actor: Actor, input: Input): CommandResult {
    const m = this.#find(input.matchKey);
    if ('ok' in m) return m;
    const who = this.#caller(actor, m);
    if ('ok' in who) return who;
    if (this.#countOnly()) return no('countOnly');
    if (m.cm.fouls.some((f) => f.foulId === input.foulId)) return done([], { late: null });
    const closed = this.#foulsClosed(m, input.startedAt);
    if (closed) return closed;
    const problem = foulProblem(input, m.record.match.sides, crewRules(this.e.pack()?.packId));
    if (problem) return no('badInput', { problem });
    const { matchKey } = m.record.match;
    const late = this.#late(m);
    return this.#call(m, late, this.#write('desk.foul.entered', {
      foulId: input.foulId, matchKey, startedAt: m.record.startedAt, side: input.side, kind: input.kind, team: input.team, rule: input.rule === null ? null : words(input.rule), placeId: who.placeId, refereeId: who.refereeId, matchClock: clockOf(input.matchClock),
    }, who.by, matchKey));
  }

  /** A foul of this match that the caller may change, or the refusal. */
  #ownFoul(actor: Actor, m: Found, input: Input): { foul: CrewFoul; who: { placeId: string; by: string } } | Refusal {
    const who = this.#caller(actor, m);
    if ('ok' in who) return who;
    if (this.#countOnly()) return no('countOnly');
    const foul = m.cm.fouls.find((f) => f.foulId === input.foulId);
    if (!foul) return no('foulUnknown');
    if (who.refereeId !== null && foul.placeId !== who.placeId) return no('otherPlace');
    return this.#foulsClosed(m) ?? { foul, who };
  }

  changeFoul(actor: Actor, input: Input): CommandResult {
    const m = this.#find(input.matchKey);
    if ('ok' in m) return m;
    const own = this.#ownFoul(actor, m, input);
    if ('ok' in own) return own;
    const problem = foulProblem(input, m.record.match.sides, crewRules(this.e.pack()?.packId));
    if (problem) return no('badInput', { problem });
    const { foul, who } = own;
    const next = { side: input.side, kind: input.kind, team: input.team, rule: input.rule === null ? null : words(input.rule) };
    if (foul.side === next.side && foul.kind === next.kind && foul.team === next.team && foul.rule === next.rule) return done([], { late: null });
    if (input.version !== foul.version) return no('foulMoved');
    const { matchKey } = m.record.match;
    const late = this.#late(m);
    return this.#call(m, late, this.#write('desk.foul.changed', { foulId: foul.foulId, matchKey, version: foul.version + 1, ...next, byPlace: who.placeId }, who.by, matchKey));
  }

  removeFoul(actor: Actor, input: Input): CommandResult {
    const m = this.#find(input.matchKey);
    if ('ok' in m) return m;
    const own = this.#ownFoul(actor, m, input);
    if ('ok' in own) return own;
    const { foul, who } = own;
    const removed = input.removed !== false;
    if (foul.removed === removed) return done([], { late: null });
    if (input.version !== foul.version) return no('foulMoved');
    const { matchKey } = m.record.match;
    const late = this.#late(m);
    return this.#call(m, late, this.#write('desk.foul.removed', { foulId: foul.foulId, matchKey, version: foul.version + 1, removed, byPlace: who.placeId }, who.by, matchKey));
  }

  // --- Count only ---

  /**
   * Puts new counts in force. The answer waits until they are in the file, and that follows the log lines written just
   * before this, so the file is never ahead of the log. What the disk refuses is taken back, with every tap after it:
   * no tablet was told that those are counted, so each sends them again.
   */
  #setCounts(next: Record<string, OpenCount>): void {
    this.#counts = next;
    const round = this.#countRound;
    const lines = this.d.saved();
    const saved = this.#countLine.add(async () => {
      await lines;
      if (round !== this.#countRound) throw new Error('The foul count before this one was not saved.');
      this.#countsGoing = next;
      try {
        await this.d.machine.writeLater(COUNTS_FILE, { eventKey: this.e.eventKey(), matches: next });
        this.#countsSaved = next;
      } catch (err) {
        console.error(`The foul counts were not saved: ${err instanceof Error ? err.message : String(err)}`);
        this.#countsBack(this.#countsSaved);
        throw err;
      } finally {
        this.#countsGoing = null;
      }
    });
    lines.catch(() => {
      if (round === this.#countRound) this.#countsBack(this.#countsGoing ?? this.#countsSaved);
    });
    saved.catch(() => undefined);
    this.#countSave = saved;
    asking.getStore()?.saves.push(saved);
  }

  #countsBack(to: Record<string, OpenCount>): void {
    const from = this.#counts;
    this.#countRound += 1;
    this.#counts = to;
    for (const k of Object.keys(from)) if (from[k] !== to[k]) this.d.scoreChanged(k);
  }

  #openCount(m: Found): OpenCount | null {
    // A page sees what is saved, as it does of the state.
    const c = (asking.getStore()?.reads ? this.#countsSaved : this.#counts)[m.record.match.matchKey];
    return c && c.startedAt === m.record.startedAt ? c : null;
  }

  /** Each tablet's count since the last Submit, the total in use, and whether they agree. */
  #counted(m: Found): { tablets: Array<{ place: string; counts: FoulCounts }>; total: FoulCounts; agrees: boolean } {
    const sideIds = m.record.match.sides.map((s) => s.id);
    const c = this.#openCount(m);
    const total = noFouls(sideIds);
    let agrees = true;
    for (const side of sideIds) {
      for (const kind of ['minor', 'major'] as const) {
        const sum = Object.values(c?.tablets ?? {}).reduce((n, t) => n + (t.counts[side]?.[kind] ?? 0), ((c ? c.base : m.cm.counted) ?? {})[side]?.[kind] ?? 0);
        total[side]![kind] = c?.typed[`${side}.${kind}`] ?? sum;
        if (total[side]![kind] !== sum) agrees = false;
      }
    }
    const counting = Object.entries(c?.tablets ?? {}).filter(([, t]) => Object.values(t.counts).some((n) => n.minor + n.major > 0));
    return { tablets: counting.map(([p, t]) => ({ place: this.#label(m.field, p), counts: t.counts })), total, agrees };
  }

  #startCount(m: Found): OpenCount {
    const sideIds = m.record.match.sides.map((s) => s.id);
    return structuredClone(this.#openCount(m)) ?? { startedAt: m.record.startedAt ?? '', base: m.cm.counted ?? noFouls(sideIds), tablets: {}, typed: {} };
  }

  #keepCount(m: Found, c: OpenCount): CommandResult {
    const { matchKey } = m.record.match;
    // Before `changed`: that looks at the new count. Its line goes out in the same save as the lines before it.
    this.#setCounts({ ...this.#counts, [matchKey]: c });
    this.d.scoreChanged(matchKey);
    return done(this.changed(matchKey));
  }

  countFoul(actor: Actor, input: Input): CommandResult {
    const m = this.#find(input.matchKey);
    if ('ok' in m) return m;
    const who = this.#caller(actor, m);
    if ('ok' in who) return who;
    if (!this.#countOnly()) return no('fullDetails');
    const { tap, by } = input;
    const kind = kindOf(input.kind);
    const side = m.record.match.sides.find((s) => s.id === input.side)?.id;
    if (typeof tap !== 'string' || !CALL_ID.test(tap) || !kind || !side || (by !== 1 && by !== -1)) return no('badInput', { problem: 'That tap is not readable. Reload this page.' });
    const closed = this.#foulsClosed(m, input.startedAt) ?? (m.record.state === 'posted' || m.record.state === 'committed' ? no('foulsClosed', { match: matchName(m.record.match), state: STATE_WORDS[m.record.state] }) : null);
    const c = this.#startCount(m);
    const own = (c.tablets[who.placeId] ??= { counts: noFouls(m.record.match.sides.map((s) => s.id)), taps: [] });
    if (own.taps.includes(tap)) {
      // Sent again while the first one still waits for the disk: this answer waits for it too.
      if (this.#counts !== this.#countsSaved) asking.getStore()?.saves.push(this.#countSave);
      return done();
    }
    if (closed) return closed;
    // A tablet takes back only what it counted itself. The head referee sets the total for anything else.
    if (own.counts[side]![kind] + by < 0) return done();
    own.counts[side]![kind] += by;
    own.taps = [...own.taps, tap].slice(-TAPS_KEPT);
    // As with a foul: a new call after READY or TALK takes that answer back. First: the count follows the log lines before it.
    const vote = m.cm.votes[who.placeId]?.vote;
    const { matchKey } = m.record.match;
    const back = vote === 'ready' || vote === 'talk' ? [this.#write('desk.referee.vote', { matchKey, startedAt: m.record.startedAt, placeId: who.placeId, refereeId: who.refereeId, vote: 'waiting', byPlace: who.placeId }, who.by, matchKey)] : [];
    const kept = this.#keepCount(m, c);
    if (kept.ok) kept.events.unshift(...back);
    return kept;
  }

  setTotal(actor: Actor, input: Input): CommandResult {
    const m = this.#find(input.matchKey);
    if ('ok' in m) return m;
    const refused = this.headRefusal(actor, m.field.fieldId);
    if (refused) return refused;
    if (!this.#countOnly()) return no('fullDetails');
    const match = matchName(m.record.match);
    if (m.record.state === 'posted' || m.record.state === 'committed') return no('posted', { match });
    if (m.record.state !== 'scoring' && m.record.state !== 'underReview') return no('matchRuns', { match });
    if (input.startedAt !== m.record.startedAt) return no('earlierRun', { match });
    const kind = kindOf(input.kind);
    const side = m.record.match.sides.find((s) => s.id === input.side)?.id;
    if (!kind || !side || typeof input.value !== 'number' || !Number.isInteger(input.value) || input.value < 0 || input.value > 99) return no('badInput', { problem: 'A foul count is a whole number from 0 to 99.' });
    if (this.#counted(m).total[side]![kind] !== input.saw) return no('changed');
    const c = this.#startCount(m);
    c.typed[`${side}.${kind}`] = input.value;
    return this.#keepCount(m, c);
  }

  #foulCounts(m: Found): FoulCounts {
    return this.#countOnly() ? this.#counted(m).total : foulCounts(m.cm.postedFouls ?? m.cm.fouls, m.record.match.sides.map((s) => s.id));
  }

  /** The entries of a match with the fouls as the head referee's values, as the scoring reads them. */
  withFouls(record: MatchRecord, entries: Record<string, StationEntry>): Record<string, StationEntry> {
    const field = this.fieldOf(record);
    const pack = this.e.pack();
    if (!field || !pack) return entries;
    const result = this.d.state().scoring.results[record.match.matchKey];
    // A score on record keeps the fouls it was made with: a call after it is in the log only.
    const fouls = foulFlat(pack, this.#foulCounts({ record, field, cm: this.#cm(record) }));
    if (result && (record.state === 'committed' || record.state === 'posted')) {
      const saved = flattenBreakdown(result.breakdown);
      for (const k of Object.keys(fouls)) fouls[k] = saved[k] ?? 0;
    }
    const hr = entries[HEAD_REFEREE_STATION];
    if (!hr && Object.values(fouls).every((n) => n === 0)) return entries;
    const base = hr ?? { matchKey: record.match.matchKey, stationId: HEAD_REFEREE_STATION, side: 'field', rev: 0, seq: 0, values: {}, enteredAt: '' };
    return { ...entries, [HEAD_REFEREE_STATION]: { ...base, flat: { ...hr?.flat, ...fouls } } };
  }

  // -------------------------------------------------------------------------
  // Answers
  // -------------------------------------------------------------------------

  #over(m: Found): boolean {
    return m.record.state === 'scoring' || m.record.state === 'underReview';
  }

  /** Whether a place still has to send its boxes. */
  #boxesOpen(m: Found, placeId: string): boolean {
    if ((m.field.places.find((p) => p.placeId === placeId)?.boxes.length ?? 0) === 0) return false;
    const { entries, lost } = this.d.state().scoring;
    const { matchKey } = m.record.match;
    return entries[matchKey]?.[placeId]?.final !== true && lost[matchKey]?.[placeId] === undefined;
  }

  #person(m: Found, p: PlaceView): PersonView & { open: boolean } {
    const vote = m.cm.votes[p.placeId]?.vote ?? 'waiting';
    // Also after GO WITHOUT: a full disk may have kept its boxes from being marked lost.
    const open = vote === 'waiting' || (vote !== 'talk' && this.#boxesOpen(m, p.placeId));
    const at = this.#seen.get(p.refereeId ?? '');
    const link = this.#link(at);
    const over = this.#over(m);
    const waitingSec = open && over && m.cm.endedAt ? Math.max(0, Math.floor((this.#ms() - Date.parse(m.cm.endedAt)) / 1000)) : 0;
    const pack = this.e.pack();
    const heard = link === 'lost' && at !== undefined && m.record.startedAt !== null ? (at - Date.parse(m.record.startedAt)) / 1000 : -1;
    return {
      ...p,
      vote,
      fouls: this.#countOnly() ? Object.values(this.#openCount(m)?.tablets[p.placeId]?.counts ?? {}).reduce((n, c) => n + c.minor + c.major, 0) : m.cm.fouls.filter((f) => f.placeId === p.placeId && !f.removed).length,
      link,
      heardUntil: pack && heard >= 0 && heard < matchLengthSec(pack) ? this.#clock(heard) : null,
      waitingSec,
      canGoWithout: open && over && this.#submitState(m) !== 'submitted' && (link !== 'here' || waitingSec >= WITHOUT_AFTER_SEC),
      open,
    };
  }

  #people(m: Found): Array<PersonView & { open: boolean }> {
    const rank = (p: PersonView & { open: boolean }) => (p.vote === 'talk' ? 0 : p.open ? 1 : 2);
    return this.#placeViews(m.field, m.cm.places)
      .filter((p) => p.refereeId !== null)
      .map((p) => this.#person(m, p))
      .sort((a, b) => rank(a) - rank(b));
  }

  vote(actor: Actor, input: Input): CommandResult {
    const m = this.#find(input.matchKey);
    if ('ok' in m) return m;
    const vote = input.vote as RefereeVote;
    const asHead = typeof input.placeId === 'string';
    const atDesk = this.setup!.headReferee === 'desk';
    let placeId: string;
    let who: { placeId: string; by: string };
    if (asHead) {
      const refused = this.headRefusal(actor, m.field.fieldId);
      if (refused) return refused;
      placeId = input.placeId as string;
      who = { placeId: atDesk ? DESK_PLACE : HEAD_PLACE, by: this.#headRole() };
      if (!m.cm.places[placeId]) return no('nobodyThere', { place: this.#label(m.field, placeId) });
    } else {
      const caller = this.#caller(actor, m);
      if ('ok' in caller) return caller;
      if (caller.refereeId === null) return no('noPlace');
      placeId = caller.placeId;
      who = caller;
    }
    const may: RefereeVote[] = asHead ? ['talked', 'without', 'waiting', ...(atDesk ? (['ready', 'talk'] as const) : [])] : ['ready', 'talk', 'waiting'];
    if (!may.includes(vote)) return no('badInput', { problem: 'That answer is not readable. Reload this page.' });
    const match = matchName(m.record.match);
    const { matchKey } = m.record.match;
    if (m.record.startedAt !== null && input.startedAt !== m.record.startedAt) return no('earlierRun', { match });
    if (m.record.state === 'committed' || m.record.state === 'posted' || this.#submitState(m) === 'submitted') return no('withTheDesk', { match });
    if (!this.#over(m)) return no('matchRuns', { match });
    const boxesOpen = this.#boxesOpen(m, placeId);
    if ((m.cm.votes[placeId]?.vote ?? 'waiting') === vote && !(vote === 'without' && boxesOpen)) return done();
    if (!asHead && vote !== 'waiting') {
      // READY never passes a call, or a climb, that is still on the tablet.
      const calls = this.#countOnly() ? this.#person(m, { placeId, label: '', refereeId: null, name: null }).fouls : m.cm.fouls.filter((f) => f.placeId === placeId && !f.removed).length;
      if (input.calls !== calls || boxesOpen) return no('callsOnTheWay');
    }
    if (vote === 'without') {
      const p = this.#people(m).find((x) => x.placeId === placeId)!;
      if (p.link === 'here' && p.waitingSec < WITHOUT_AFTER_SEC) return no('tooSoonWithout', { place: p.label, seconds: WITHOUT_AFTER_SEC - p.waitingSec });
    }
    // The boxes first: a crash after them leaves the person open, and the same press finishes it.
    const lost = vote === 'without' && boxesOpen ? this.e.markStationLost(actor, { matchKey, stationId: placeId, reason: `Went on without ${this.#label(m.field, placeId)}` }) : null;
    if (lost && !lost.ok) return lost;
    const events = [...(lost?.events ?? []), this.#write('desk.referee.vote', { matchKey, startedAt: m.record.startedAt, placeId, refereeId: m.cm.places[placeId] ?? null, vote, byPlace: who.placeId }, who.by, matchKey)];
    return done(events);
  }

  // -------------------------------------------------------------------------
  // Cards
  // -------------------------------------------------------------------------

  #wholeAlliance(record: MatchRecord): boolean {
    return isPlayoffLevel(record.match.level) && this.e.pack()?.cardRules?.playoffAppliesToAlliance === true;
  }

  #cards(): CardNow[] {
    return cardsNow(this.slice?.cards ?? {}, (k) => this.#record(k)?.match.level);
  }

  /** The side where the alliance with this card plays now, or null: after a correction of an earlier match, other alliances can play this one. */
  #cardSide(record: MatchRecord, c: CardNow): string | null {
    return c.alliance === null ? c.side : (record.match.sides.find((s) => this.#alliance(record, s.id) === c.alliance)?.id ?? null);
  }

  /** The cards that count in this match. */
  #matchCards(record: MatchRecord): CardNow[] {
    return this.#cards().flatMap((c) => {
      const side = c.matchKey === record.match.matchKey ? this.#cardSide(record, c) : null;
      return side === null ? [] : [{ ...c, side }];
    });
  }

  #alliance(record: MatchRecord, side: string): number | null {
    const series = this.d.state().playoffs?.bracket.matchSeries[record.match.matchKey];
    return series && (side === 'red' || side === 'blue') ? series[side] : null;
  }

  /** The sides with every team that can get a card: the ones that play, and those of the alliance that sit out. */
  #cardSides(record: MatchRecord): Array<{ id: string; teams: string[] }> {
    const out = sitsOutOf(this.d.state(), record.match.matchKey);
    return record.match.sides.map((s) => ({ id: s.id, teams: [...s.teams, ...(out[s.id as 'red' | 'blue'] ?? [])] }));
  }

  /** Teams a red card disqualifies in this match: the team, or in playoffs its whole alliance. A team that sits out has no result here to lose. */
  redTeams(record: MatchRecord): string[] {
    if (!this.fieldOf(record)) return [];
    const plays = new Set(record.match.sides.flatMap((s) => s.teams));
    return [...new Set(this.#matchCards(record).filter((c) => c.now === 'red').flatMap((c) => (c.team !== null ? [c.team].filter((t) => plays.has(t)) : (record.match.sides.find((s) => s.id === c.side)?.teams ?? []))))];
  }

  /** A tie is played again only in a season with no tiebreakers, so only there two reds can be at the same time. */
  #tieAllowed(): boolean {
    return (this.e.pack()?.playoffTiebreakers ?? []).length === 0;
  }

  /** Both alliances red: whose red came first, and what the record says. */
  #redFirst(m: Found): { first: string; record: string } | null {
    if (!this.#wholeAlliance(m.record)) return null;
    const reds = this.#matchCards(m.record).filter((c) => c.now === 'red');
    // Match clocks compare only within one run: a replay counts from zero again.
    const clocked = (a: CardNow, b: CardNow) => Boolean(a.startedAt) && a.startedAt === b.startedAt && a.matchClock !== null && b.matchClock !== null;
    const first = m.record.match.sides.map((s) => reds.filter((c) => c.side === s.id).sort((a, b) => (clocked(a, b) && a.matchClock! - b.matchClock!) || a.order - b.order)[0]);
    const [a, b] = first;
    if (!a || !b || first.length !== 2) return null;
    const clocks = clocked(a, b);
    const same = clocks && Math.floor(a.matchClock!) === Math.floor(b.matchClock!);
    const record = same && this.#tieAllowed() ? 'same' : (clocks && !same ? a.matchClock! < b.matchClock! : a.order < b.order) ? a.side : b.side;
    return { first: m.cm.redFirst ?? record, record };
  }

  /** The caller checked the PIN at the desk. */
  giveCard(actor: Actor, input: Input): CommandResult {
    const m = this.#find(input.matchKey);
    if ('ok' in m) return m;
    const refused = this.headRefusal(actor, m.field.fieldId);
    if (refused) return refused;
    if (isFunMatch(m.record.match)) return no('badInput', { problem: 'A fun match has no cards. Stop the match and talk to the team.' });
    const problem = cardProblem(input, this.#cardSides(m.record), this.#wholeAlliance(m.record));
    if (problem) return no('badInput', { problem });
    const { matchKey } = m.record.match;
    const rule = words(input.rule);
    const before = this.slice!.cards[input.cardId as string];
    if (before) {
      const same = !before.withdrawn && before.version === input.version && before.matchKey === matchKey && before.side === input.side && before.team === input.team && before.card === input.card && before.rule === rule;
      if (same) return done();
      // A change on a tablet that is behind never gives the card to the alliance that plays here instead.
      if (before.matchKey !== matchKey || input.version !== before.version + 1 || (!before.withdrawn && !this.#matchCards(m.record).some((c) => c.cardId === before.cardId))) return no('cardMoved');
    } else if (input.version !== 1) return no('cardUnknown');
    const closed = this.#cardClosed(m.record);
    if (closed) return closed;
    const ev = this.#write('desk.card.drafted', {
      cardId: input.cardId, version: input.version, matchKey, startedAt: m.record.startedAt, side: input.side, team: input.team, alliance: this.#alliance(m.record, input.side as string), card: input.card, rule, matchClock: clockOf(input.matchClock), ...(this.setup!.headReferee === 'desk' ? { atDesk: true } : {}), byRole: this.#headRole(),
    }, this.#headRole(), matchKey);
    return done([ev, ...this.changed(matchKey)]);
  }

  #cardClosed(record: MatchRecord): Refusal | null {
    return ['loaded', 'running', 'scoring', 'underReview', 'aborted'].includes(record.state) ? null : no('cardClosed', { match: matchName(record.match), state: STATE_WORDS[record.state] });
  }

  takeCardBack(actor: Actor, input: Input): CommandResult {
    if (!this.setup) return no('noCrew');
    const card = typeof input.cardId === 'string' ? this.slice!.cards[input.cardId] : undefined;
    if (!card) return no('cardUnknown');
    const m = this.#find(card.matchKey);
    if ('ok' in m) return m;
    const refused = this.headRefusal(actor, m.field.fieldId);
    if (refused) return refused;
    if (card.withdrawn) return done();
    if (input.version !== card.version) return no('cardMoved');
    const reason = words(input.reason);
    if (reason.length < 3 || reason.length > 200) return no('cardReason');
    return this.#cardClosed(m.record) ?? done([this.#withdraw(card, reason), ...this.changed(card.matchKey)]);
  }

  #withdraw(card: CrewCard, reason: string): AnyEnvelope {
    return this.#write('desk.card.withdrawn', { cardId: card.cardId, matchKey: card.matchKey, reason, byRole: this.#headRole() }, this.#headRole(), card.matchKey);
  }

  setRedFirst(actor: Actor, input: Input): CommandResult {
    const m = this.#find(input.matchKey);
    if ('ok' in m) return m;
    const refused = this.headRefusal(actor, m.field.fieldId);
    if (refused) return refused;
    const both = this.#redFirst(m);
    if (!both) return no('notBothRed');
    const closed = this.#cardClosed(m.record);
    if (closed) return closed;
    const ids = [...m.record.match.sides.map((s) => s.id), ...(this.#tieAllowed() ? ['same'] : [])];
    if (typeof input.first !== 'string' || !ids.includes(input.first)) return no('badInput', { problem: 'Pick the alliance whose red card came first.' });
    if (both.first === input.first) return done();
    const { matchKey } = m.record.match;
    return done([this.#write('desk.card.redFirst', { matchKey, first: input.first, byRole: this.#headRole() }, this.#headRole(), matchKey), ...this.changed(matchKey)]);
  }

  /** The score with what its cards do: they are named in it, and an alliance with a red card shows 0. Only while all its teams are still disqualified. */
  withCards(record: MatchRecord, c: CommitPayload): CommitPayload {
    if (!this.fieldOf(record)) return c;
    const cards = this.#matchCards(record).filter((x) => x.now !== 'warning');
    if (cards.length === 0) return c;
    const out: CommitPayload = { ...c, pack: { ...c.pack, cards: cards.map((x) => ({ cardId: x.cardId, side: x.side, team: x.team, alliance: x.alliance, card: x.now as 'yellow' | 'red', second: x.second, rule: x.rule })) } };
    if (!this.#wholeAlliance(record)) return out;
    const red = new Set(cards.filter((x) => x.now === 'red').map((x) => x.side));
    const zero = c.sides.filter((s) => red.has(s.id) && s.teams.every((t) => c.pack.dq[s.id]?.includes(t))).map((s) => s.id);
    if (zero.length === 0) return out;
    out.pack.playedScores = Object.fromEntries(c.sides.map((s) => [s.id, s.score]));
    out.sides = c.sides.map((s) => (zero.includes(s.id) ? { ...s, score: 0 } : s));
    if (c.result) out.result = resultFlag(Object.fromEntries(out.sides.map((s) => [s.id, s])));
    return out;
  }

  /** Both alliances red: the first red loses, and only two at the same time are a tie. Otherwise the outcome as it is. */
  outcome(record: MatchRecord, c: CommitPayload, decided: MatchResult['outcome']): MatchResult['outcome'] {
    const field = this.fieldOf(record);
    const both = field && this.#redFirst({ record, field, cm: this.#cm(record) });
    if (!both || both.first === 'same' || !c.sides.every((s) => s.teams.every((t) => c.pack.dq[s.id]?.includes(t)))) return decided;
    return { winner: c.sides.find((s) => s.id !== both.first)?.id ?? null, tie: false, reason: 'disqualification' };
  }

  // -------------------------------------------------------------------------
  // Submit, and the way to the desk
  // -------------------------------------------------------------------------

  /** One short text for everything the head referee sends: a change in any of it gives another one. */
  fingerprint(m: Found): string {
    const { matchKey } = m.record.match;
    const view = this.e.reviewView(matchKey);
    const s = this.d.state().scoring;
    const text = canonicalize({
      match: matchKey,
      startedAt: m.record.startedAt,
      values: view ? flattenBreakdown(view.breakdown) : {},
      fouls: this.#countOnly() ? this.#counted(m).total : m.cm.fouls.filter((f) => !f.removed).map((f) => [f.foulId, f.side, f.kind, f.team, f.rule]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
      cards: this.#matchCards(m.record).map((c) => [c.cardId, c.side, c.team, c.now, c.second, c.rule]),
      disqualified: [...(s.dqMarks?.[matchKey] ?? [])].sort(),
      redFirst: this.#redFirst(m)?.first ?? null,
      lost: Object.keys(s.lost[matchKey] ?? {}).sort(),
      // Absent without one, so a score that is at the desk during an update stays submitted.
      ...(view && view.noShows.length > 0 ? { noShows: view.noShows.map((n) => [n.team, n.counts]).sort() } : {}),
      // A station that has to send again: it is not the score the head referee saw as complete.
      open: [...(view?.missing ?? []), ...(view?.notFinal ?? [])].sort(),
    });
    return createHash('sha256').update(text).digest('hex').slice(0, 16);
  }

  #submitState(m: Found): SubmitState {
    if (m.record.state === 'posted') return 'posted';
    if (m.cm.submitted) return m.record.state === 'committed' || m.cm.submitted.fingerprint === this.fingerprint(m) ? 'submitted' : 'changed';
    const cause = m.cm.takenBack?.cause;
    return cause === 'desk' ? 'sentBack' : cause === 'headReferee' ? 'takenBack' : cause === 'changed' ? 'changed' : 'open';
  }

  /** Records that something in a submitted score changed. The proof is the fingerprint, so a crash that keeps only the change loses nothing but this line. */
  changed(matchKey: string): AnyEnvelope[] {
    const m = this.#find(matchKey);
    if ('ok' in m || !m.cm.submitted || (m.record.state !== 'scoring' && m.record.state !== 'underReview') || this.#submitState(m) !== 'changed') return [];
    return [this.#write('desk.review.takenBack', { matchKey, fingerprint: m.cm.submitted.fingerprint, cause: 'changed', byRole: 'core' }, 'core', matchKey)];
  }

  /** What the core still waits for before a Submit. */
  #blockers(m: Found): Array<{ code: SubmitBlockCode; count: number; says: string }> {
    const ended = m.cm.endedAt ? Date.parse(m.cm.endedAt) : null;
    if (m.record.state === 'committed' || m.record.state === 'posted') return [];
    // An end that lies in the future: the clock was set back since.
    if (!this.#over(m) || (ended !== null && this.#ms() >= ended && this.#ms() - ended < AFTER_END_MS)) return [{ code: 'notOver', count: 1, says: 'REVIEW AFTER MATCH' }];
    const people = this.#people(m);
    const view = this.e.reviewView(m.record.match.matchKey);
    const places = new Set(m.field.places.map((p) => p.placeId));
    const open = [
      ...people.filter((p) => p.vote !== 'talk' && p.open).map((p) => p.link === 'here'),
      ...[...(view?.missing ?? []), ...(view?.notFinal ?? [])].filter((id) => !places.has(id)).map((id) => this.#link(this.e.presence.get(id)) === 'here'),
    ];
    const pick = (view?.differences.filter((x) => !x.settled).length ?? 0) + (view?.lostUnset ?? []).reduce((n, l) => n + l.paths.length, 0);
    const row = (code: SubmitBlockCode, count: number, text: string) => (count > 0 ? [{ code, count, says: `${count} ${text}` }] : []);
    return [
      ...row('talk', people.filter((p) => p.vote === 'talk').length, 'TO TALK'),
      ...row('waiting', open.filter((here) => here).length, 'WAITING'),
      ...row('noLink', open.filter((here) => !here).length, 'NO LINK'),
      ...row('toPick', pick, 'TO PICK'),
    ];
  }

  /** A match that goes to the desk through Submit, or the refusal. */
  #forDesk(matchKey: unknown): Found | Refusal {
    const m = this.#find(matchKey);
    if ('ok' in m) return m;
    if (isPracticeMatch(m.record.match)) return no('badInput', { problem: 'A practice match needs no Submit. The desk shows its final score.' });
    return m;
  }

  #notReady(m: Found, input: Input): Refusal | null {
    const problems = [...this.#blockers(m).map((b) => b.says), ...(input.allSeen === true ? [] : ['Look at every foul first.'])];
    return problems.length > 0 ? no('notReady', { match: matchName(m.record.match) }, problems) : null;
  }

  submit(actor: Actor, input: Input): CommandResult {
    const m = this.#forDesk(input.matchKey);
    if ('ok' in m) return m;
    const refused = this.headRefusal(actor, m.field.fieldId);
    if (refused) return refused;
    const match = matchName(m.record.match);
    if (m.record.state === 'posted' || m.record.state === 'committed') return no('posted', { match });
    const late = this.#notReady(m, input);
    if (late) return late;
    const now = this.fingerprint(m);
    if (input.fingerprint !== now) return no('changed');
    if (m.cm.submitted?.fingerprint === now) return done();
    const { matchKey } = m.record.match;
    const events = [...this.#logCount(m), this.#write('desk.review.submitted', { matchKey, startedAt: m.record.startedAt, fingerprint: now, byRole: this.#headRole() }, this.#headRole(), matchKey)];
    return done(events, undefined, `${match} is with the desk.`);
  }

  /** Count only: the four counts go in the log, and each tablet counts from zero again. */
  #logCount(m: Found): AnyEnvelope[] {
    if (!this.#countOnly()) return [];
    const { matchKey } = m.record.match;
    const counts = this.#counted(m).total;
    const open = this.#openCount(m);
    const ev = this.#write('desk.foul.counted', { matchKey, startedAt: m.record.startedAt, counts, byRole: this.#headRole() }, this.#headRole(), matchKey);
    if (open) {
      // Of the matches before this one nothing is needed any more.
      const { byKey } = this.d.state().matches;
      this.#setCounts({ ...Object.fromEntries(Object.entries(this.#counts).filter(([k]) => byKey[k]?.state !== 'posted')), [matchKey]: logged(open, counts) });
    }
    return [ev];
  }

  takeBack(actor: Actor, input: Input): CommandResult {
    const m = this.#forDesk(input.matchKey);
    if ('ok' in m) return m;
    const refused = this.headRefusal(actor, m.field.fieldId);
    return refused ?? this.#back(m, input, { cause: 'headReferee', byRole: this.#headRole() });
  }

  sendBack(actor: Actor, input: Input): CommandResult {
    const m = this.#forDesk(input.matchKey);
    if ('ok' in m) return m;
    if (!has(actor, 'desk')) return { ok: false, status: 403, says: says('auth.needRole') };
    const text = words(input.text).slice(0, 200);
    const { reason } = input;
    if ((reason !== 'card' && reason !== 'score' && reason !== 'other') || (reason === 'other' && text.length < 3)) return no('sendBackReason');
    if (m.cm.submitted && input.fingerprint !== m.cm.submitted.fingerprint) return no('changed');
    return this.#back(m, input, { cause: 'desk', reason, ...(text ? { text } : {}), byRole: 'desk' });
  }

  #back(m: Found, _input: Input, data: { cause: 'headReferee' | 'desk'; byRole: string; reason?: string; text?: string }): CommandResult {
    const { matchKey } = m.record.match;
    const match = matchName(m.record.match);
    if (m.record.state === 'posted' || m.record.state === 'committed') return no('posted', { match });
    if (this.#submitState(m) !== 'submitted') return no('notSubmitted', { match });
    return done([this.#write('desk.review.takenBack', { matchKey, fingerprint: m.cm.submitted!.fingerprint, ...data }, data.byRole, matchKey)]);
  }

  #announce(m: Found, state = this.#submitState(m)): { needed: boolean; done: boolean; lines: string[] } {
    const lines = this.#cardViews(m).filter((c) => c.card !== 'warning').map((c) => c.aloud);
    const counts = m.record.state === 'posted' || m.record.state === 'committed' || ((state === 'submitted' || this.setup!.headReferee === 'desk') && m.cm.announced?.fingerprint === this.fingerprint(m));
    return { needed: lines.length > 0, done: lines.length > 0 && counts, lines };
  }

  announced(actor: Actor, input: Input): CommandResult {
    const m = this.#forDesk(input.matchKey);
    if ('ok' in m) return m;
    if (!has(actor, 'desk')) return { ok: false, status: 403, says: says('auth.needRole') };
    const match = matchName(m.record.match);
    if (m.record.state === 'posted' || m.record.state === 'committed') return done();
    if (this.setup!.headReferee === 'tablet' && this.#submitState(m) !== 'submitted') return no('notSubmitted', { match });
    const now = this.fingerprint(m);
    if (input.fingerprint !== now) return no('changed');
    const { needed, done: did } = this.#announce(m);
    if (!needed) return no('noCard');
    if (did) return done();
    const { matchKey } = m.record.match;
    return done([this.#write('desk.card.announced', { matchKey, fingerprint: now, byRole: 'desk' }, 'desk', matchKey)]);
  }

  /** Why POST SCORE is locked now, or null. */
  #postRefusal(m: Found, input?: Input): Refusal | null {
    const match = matchName(m.record.match);
    if (m.record.state === 'committed') return null;
    if (m.record.state === 'posted') return no('posted', { match });
    if (!this.#over(m)) return m.record.state === 'aborted' ? { ok: false, status: 409, says: `${match} is stopped. The head referee decides: play it again, or score what was played.` } : no('matchRuns', { match });
    if (this.setup!.headReferee === 'desk') {
      const late = this.#notReady(m, input ?? { allSeen: true });
      if (late) return late;
    } else {
      const state = this.#submitState(m);
      if (state === 'changed' && input) return no('changed');
      if (state !== 'submitted') return no('notSubmitted', { match });
    }
    if (input && input.fingerprint !== this.fingerprint(m)) return no('changed');
    const a = this.#announce(m);
    if (a.needed && !a.done) return no('announceFirst');
    const blockers = this.e.reviewView(m.record.match.matchKey)?.blockers ?? [];
    return blockers.length > 0 ? no('notReady', { match }, blockers) : null;
  }

  /** The first half of POST SCORE: the score goes on record. The route lets the bracket follow, then calls finishPost. Press again to finish what a full disk stopped. */
  commitPost(actor: Actor, input: Input): CommandResult {
    const m = this.#forDesk(input.matchKey);
    if ('ok' in m) return m;
    if (!has(actor, 'desk')) return { ok: false, status: 403, says: says('auth.needRole') };
    const { matchKey } = m.record.match;
    // Pressed again after a write failed: only what is missing is written.
    const again = this.e.commitAgain(matchKey);
    if (m.record.state === 'posted' && !again && this.#postUnfinished(m)) return done();
    const refused = m.record.state === 'posted' && again ? null : this.#postRefusal(m, input);
    if (refused) return refused;
    if (m.record.state === 'committed' && !again) return done();
    const counted = this.#over(m) && this.setup!.headReferee === 'desk' ? this.#logCount(m) : [];
    const r = this.e.commit(actor, { matchKey, dq: this.d.state().scoring.dqMarks?.[matchKey] ?? [], confirm: true }, true);
    if (r.ok) r.events.unshift(...counted);
    return r;
  }

  /** True for a posted match that a full disk kept from its last lines: its score, its cards, or the move of the referees. */
  #postUnfinished(m: Found): boolean {
    return this.e.commitAgain(m.record.match.matchKey) || this.#cardsToIssue(m).length > 0 || this.slice!.moveDue?.[m.field.fieldId] === true;
  }

  /** The second half: the result shows, the cards are public, and the referees move when it is time. */
  finishPost(actor: Actor, matchKey: string): AnyEnvelope[] {
    const m = this.#find(matchKey) as Found;
    const events: AnyEnvelope[] = [];
    if (m.record.state !== 'posted') {
      const r = this.e.postMatch(actor, { matchKey }, true);
      if (!r.ok) throw new Error(r.says);
      events.push(...r.events);
    }
    for (const data of this.#cardsToIssue(m)) events.push(this.e.writeCrew('card.issued', data, 'headReferee', matchKey, 'public'));
    return [...events, ...this.moveIfDue(m.field.fieldId)];
  }

  /** One line for each team with a yellow or red card in this match that the log does not have yet. */
  #cardsToIssue(m: Found): object[] {
    const { matchKey } = m.record.match;
    const sides = this.#cardSides(m.record);
    const cards = this.#matchCards(m.record).filter((c) => c.now !== 'warning');
    if (cards.length === 0 || isPracticeMatch(m.record.match)) return [];
    const issued = new Set(this.d.events().filter((e) => e.type === 'card.issued' && (e.data as { matchKey?: string }).matchKey === matchKey).map((e) => `${(e.data as { cardId?: string }).cardId} ${(e.data as { team: string }).team}`));
    return cards.flatMap((c) =>
      (c.team !== null ? [c.team] : (sides.find((s) => s.id === c.side)?.teams ?? []))
        .filter((team) => !issued.has(`${c.cardId} ${team}`))
        .map((team) => ({ team, card: c.now, matchKey, refereeRole: 'headReferee', cardId: c.cardId, side: c.side, ...(c.alliance !== null ? { alliance: c.alliance } : {}), rule: c.rule, ...(c.second ? { second: true } : {}) })),
    );
  }

  // -------------------------------------------------------------------------
  // Played again
  // -------------------------------------------------------------------------

  /** Checks why a match is played again and what happens to its cards, or the refusal. `back`: the cards the fault caused. */
  replayPlan(record: MatchRecord, input: Input): { cause: ReplayCause; text?: string; back: CrewCard[] } | Refusal {
    const { cause } = input;
    const text = words(input.text).slice(0, 200);
    if ((cause !== 'arenaFault' && cause !== 'notSafe' && cause !== 'other') || (cause === 'other' && text.length < 3)) return no('replayCause');
    const own = this.#matchCards(record);
    const given = (input.cards && typeof input.cards === 'object' ? input.cards : {}) as Record<string, unknown>;
    if (cause === 'arenaFault' && own.some((c) => typeof given[c.cardId] !== 'boolean')) return no('replayCards');
    return { cause, ...(text ? { text } : {}), back: cause === 'arenaFault' ? own.filter((c) => given[c.cardId] === true) : [] };
  }

  withdrawForFault(cards: readonly CrewCard[]): AnyEnvelope[] {
    return cards.map((c) => this.#withdraw(c, 'Arena fault'));
  }

  // -------------------------------------------------------------------------
  // Views
  // -------------------------------------------------------------------------

  /** What the match clock showed, `1:10`, some seconds after the start. */
  #clock(sec: number | null): string | null {
    const pack = this.e.pack();
    return pack && sec !== null ? formatClock(readClock(pack, sec * 1000).displaySec) : null;
  }

  #rule(code: string): { code: string; label: string } {
    return { code, label: crewRules(this.e.pack()?.packId).find((r) => r.code === code)?.label ?? '' };
  }

  #foulViews(m: Found, only?: string): FoulView[] {
    const pack = this.e.pack();
    const points = foulPoints(pack);
    return m.cm.fouls
      .filter((f) => only === undefined || f.placeId === only)
      .map((f) => ({
        foulId: f.foulId,
        version: f.version,
        side: f.side,
        kind: f.kind,
        team: f.team,
        rule: f.rule === null ? null : this.#rule(f.rule),
        points: points[f.kind],
        to: m.record.match.sides.find((s) => s.id !== f.side)?.id ?? f.side,
        placeId: f.placeId,
        place: this.#label(m.field, f.placeId),
        name: this.#names[f.refereeId ?? ''] ?? null,
        clock: this.#clock(f.matchClock),
        auto: pack !== null && f.matchClock !== null && readClock(pack, f.matchClock * 1000).period?.id === 'auto',
        removed: f.removed,
        changedBy: f.changedBy === null ? null : this.#label(m.field, f.changedBy),
      }))
      .reverse();
  }

  #cardViews(m: Found): CardView[] {
    const rules = crewRules(this.e.pack()?.packId);
    const majors = foulCounts(m.cm.fouls, m.record.match.sides.map((s) => s.id));
    const kinds = { warning: 'Warning', yellow: 'Yellow card', red: 'Red card' } as const;
    return this.#matchCards(m.record).map((c) => {
      const rule = this.#rule(c.rule);
      const who = c.team !== null ? `team ${c.team}` : 'the whole alliance';
      return {
        cardId: c.cardId,
        version: c.version,
        side: c.side,
        team: c.team,
        alliance: c.alliance,
        given: c.card,
        card: c.now,
        second: c.second,
        rule,
        clock: this.#clock(c.matchClock),
        noMajorFoul: !this.#countOnly() && rules.find((r) => r.code === c.rule)?.cardNeedsMajor === true && majors[c.side]?.major === 0,
        aloud: `${c.team === null && c.alliance !== null ? `Alliance ${c.alliance}, ${kinds[c.now].toLowerCase()}` : `${this.e.sideWord(c.side)} alliance, ${who}. ${kinds[c.now]}`}${c.second ? ', second yellow' : ''}. ${[rule.code, rule.label].filter(Boolean).join(' ').replace(/\.$/, '')}.`,
      };
    });
  }

  #matchView(m: Found): CrewMatchView {
    const { match, startedAt, state } = m.record;
    const result = this.d.state().scoring.results[match.matchKey];
    const totals = this.e.reviewView(match.matchKey)?.totals ?? {};
    const cards = this.#cards();
    const part = isPlayoffLevel(match.level) ? 'playoff' : match.level;
    // Cards of other matches before this one. A posted match keeps showing what it started with.
    const before = cards.filter((c) => c.matchKey !== match.matchKey && c.part === part && c.now !== 'warning' && (startedAt === null || Date.parse(c.at) <= Date.parse(startedAt)));
    const all = this.#cardSides(m.record);
    const away = cards.filter((c) => c.matchKey === match.matchKey && this.#cardSide(m.record, c) === null).map((c) => `${c.team !== null ? `Team ${c.team}` : `Alliance ${c.alliance}`} does not play this match now. Its ${c.now === 'warning' ? 'warning' : `${c.now} card`} here does not count.${c.now === 'warning' ? '' : ' It still counts for its later matches.'}`);
    const red = new Set(part === 'playoff' && !['scheduled', 'loaded', 'running', 'aborted', 'replayPending'].includes(state) ? this.#matchCards(m.record).filter((c) => c.now === 'red').map((c) => c.side) : []);
    return {
      matchKey: match.matchKey,
      short: matchShort(match),
      title: matchName(match),
      level: match.level,
      fieldId: match.fieldId,
      state,
      startedAt,
      sides: match.sides.map((s) => {
        const alliance = this.#alliance(m.record, s.id);
        const members = all.find((x) => x.id === s.id)!.teams;
        return {
          id: s.id,
          label: this.e.sideWord(s.id),
          alliance,
          teams: [...s.teams],
          sitsOut: members.filter((t) => !s.teams.includes(t)),
          yellow: members.filter((t) => before.some((c) => c.team === t)),
          allianceYellow: alliance !== null && before.some((c) => c.alliance === alliance),
          warned: members.filter((t) => cards.some((c) => c.team === t && c.now === 'warning')),
          score: (state === 'posted' || state === 'committed' ? result?.sides.find((x) => x.id === s.id)?.score : undefined) ?? (red.has(s.id) ? 0 : totals[s.id]) ?? 0,
          ...(red.has(s.id) ? { played: result?.playedScores?.[s.id] ?? totals[s.id] ?? 0 } : {}),
        };
      }),
      points: foulPoints(this.e.pack()),
      stopped: this.#stoppedView(m.record),
      ...(away.length > 0 ? { cardsAway: away } : {}),
    };
  }

  #stoppedView(r: MatchRecord): CrewMatchView['stopped'] {
    if (!r.stopped) return null;
    const { at, role, device, driversTold } = r.stopped;
    return {
      at,
      clock: r.startedAt === null ? null : this.#clock((Date.parse(at) - this.e.startMs(r.startedAt)) / 1000),
      by: role === HEAD_PLACE ? 'HEAD REFEREE' : ((ROLE_LABELS as Record<string, string>)[role] ?? role).toUpperCase(),
      device,
      driversTold: driversTold ?? null,
      decided: r.state === 'aborted' ? null : r.state === 'replayPending' || r.state === 'scheduled' ? 'replay' : 'score',
    };
  }

  /** GET /api/referee/context, or `noPlace` with the seats a signed-in tablet can take. */
  refereeView(actor: Actor): RefereeView | Refusal {
    if (!this.setup) return no('noCrew');
    const seat = this.seatOf(actor);
    if (!seat) {
      // One that joined with a link picks no place: the desk gives it a new link.
      const seats = (actor.joined ? [] : this.setup.fields).flatMap((f) => this.#seats(f)).filter((s) => s.role === 'referee').map((s) => ({ seatId: s.seatId, label: s.label, role: s.role, free: this.seatTaken(s.seatId, actor.device ?? '') === null, ...this.fieldName(s.seatId) }));
      return { ...(no('noPlace') as Exclude<Refusal, { ok: true }>), body: { seats } };
    }
    this.#heard(seat);
    const { field, refereeId } = seat;
    const record = this.shown(field.fieldId);
    const m = record && { record, field, cm: this.#cm(record) };
    const open = m !== null && this.#openOn(field.fieldId)?.match.matchKey === m.record.match.matchKey;
    const placed = (places: Readonly<Record<string, string | null>>) => this.#placeViews(field, places).find((p) => p.refereeId === refereeId) ?? null;
    const place = placed(open ? m!.cm.places : this.#now(field.fieldId));
    const def = field.places.find((p) => p.placeId === place?.placeId);
    const inMatch = m && placeWith(m.cm.places, refereeId);
    const next = this.#next(field);
    const goes = next?.places.find((p) => p.refereeId === refereeId);
    const submit = m ? this.#submitState(m) : 'open';
    const pack = this.e.pack();
    const count = m && inMatch ? (this.#openCount(m)?.tablets[inMatch]?.counts ?? noFouls(m.record.match.sides.map((s) => s.id))) : noFouls(this.e.sideIds());
    return {
      ok: true,
      now: this.e.nowIso(),
      foulRecord: this.foulRecord,
      you: place && def ? { ...place, sides: [...def.sides], stationId: def.boxes.length > 0 ? def.placeId : null, boxes: [...def.boxes] } : null,
      next: next && goes && goes.placeId !== place?.placeId ? { inMatches: next.inMatches, placeId: goes.placeId, label: goes.label } : null,
      match: m ? this.#matchView(m) : null,
      fouls: m && inMatch && !this.#countOnly() ? this.#foulViews(m, inMatch) : [],
      count: this.#countOnly() ? count : null,
      rules: crewRules(pack?.packId),
      limits: crewLimits(pack?.packId),
      vote: (m && inMatch && m.cm.votes[inMatch]?.vote) || 'waiting',
      canVote: m !== null && inMatch !== null && this.#over(m) && submit !== 'submitted',
      submit,
    };
  }

  /** `crew` of GET /api/review. */
  headView(actor: Actor, matchKey: string | null): HeadRefereeView | null {
    const m = this.#find(matchKey);
    if ('ok' in m) return null;
    const { fieldId } = m.field;
    const state = this.#submitState(m);
    const back = m.cm.takenBack;
    return {
      head: this.#headJob(actor, fieldId),
      foulRecord: this.foulRecord,
      match: this.#matchView(m),
      now: this.#placeViews(m.field, this.#now(fieldId)),
      next: this.#next(m.field),
      rotation: this.#rotation(fieldId),
      tablets: this.#tablets(m.field, m.cm.places),
      people: this.#people(m).map(({ open: _open, ...p }) => p),
      fouls: this.#countOnly() ? [] : this.#foulViews(m),
      count: this.#countOnly() ? this.#counted(m) : null,
      cards: this.#cardViews(m),
      redFirst: this.#redFirst(m),
      rules: crewRules(this.e.pack()?.packId),
      limits: crewLimits(this.e.pack()?.packId),
      submit: {
        state,
        fingerprint: m.record.state === 'posted' && m.cm.submitted ? m.cm.submitted.fingerprint : this.fingerprint(m),
        at: this.#submitAt(m, state),
        blockers: this.#blockers(m),
        sentBack: state === 'sentBack' && back?.reason ? { reason: back.reason, text: back.text } : null,
      },
    };
  }

  #submitAt(m: Found, state: SubmitState): string | null {
    return state === 'posted' ? (m.record.postedAt ?? null) : state === 'submitted' ? m.cm.submitted!.at : (m.cm.takenBack?.at ?? null);
  }

  /** `crew` of GET /api/match/console. */
  deskView(actor: Actor, matchKey: string): DeskCrewView | null {
    const m = this.#find(matchKey);
    if ('ok' in m) return null;
    const state = this.#submitState(m);
    const practice = isPracticeMatch(m.record.match);
    const refused = practice || m.record.state === 'posted' ? null : this.#postRefusal(m);
    const counts = this.#foulCounts(m);
    return {
      head: this.#headJob(actor, m.field.fieldId),
      match: this.#matchView(m),
      tablets: this.#tablets(m.field, m.cm.places),
      submit: { state, fingerprint: state === 'submitted' || state === 'posted' ? (m.cm.submitted?.fingerprint ?? null) : null, at: this.#submitAt(m, state) },
      fouls: Object.values(counts).reduce((n, c) => n + c.minor + c.major, 0),
      cards: this.#cardViews(m),
      announce: this.#announce(m, state),
      // Also after a post that a full disk cut short: the same button writes the rest.
      canPost: !practice && (m.record.state === 'posted' ? this.#postUnfinished(m) : refused === null),
      waitingFor: !refused || refused.ok ? null : (refused.problems?.join(', ') ?? refused.says),
      next: m.record.state === 'posted' ? null : this.#next(m.field),
    };
  }
}
