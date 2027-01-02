/**
 * The referee crew: who scores and calls what on each field, where the referees
 * stand, and the checks on what a page sends. The core folds the `desk.crew.*`,
 * `desk.foul.*`, `desk.referee.*`, `desk.card.*`, and `desk.review.*` events
 * into CrewSlice. An event that saved no crew has none of this, and works as before.
 */

import type { CardKind, FoulKind, RefereeVote, ReplayCause, TeamNumber } from '@openarena/event-log';
import type { FoulRule, SeasonPack } from '@openarena/schemas';
import type { Side } from '../match.js';

/** `placeId` of a call the head referee or the desk made. No place of a crew may have these ids. */
export const HEAD_PLACE = 'headReferee';
export const DESK_PLACE = 'desk';

/** Seconds after the match end before the head referee may go on without a referee who can still be reached. */
export const WITHOUT_AFTER_SEC = 30;
/** A referee or head referee tablet that is quiet this long has no link. */
export const CREW_LINK_LOST_MS = 20_000;
export const ROTATION_MAX = 20;

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

/** A person and the tablet they carry. Only the id goes in the log. The id is never used again for another person. */
export interface CrewReferee {
  refereeId: string;
}

/** Where a referee stands. It is a scorer station too when it has boxes. */
export interface CrewPlace {
  placeId: string;
  /** On every screen: "RED NEAR". */
  label: string;
  /** The sides whose boxes it scores. A foul may be called on either side from any place. */
  sides: string[];
  /** Scoring field ids of the season pack, such as `towerLevel`. Empty: fouls only. */
  boxes: string[];
}

export interface CrewScorer {
  stationId: string;
  label: string;
  /** Sides, and `field` for elements both sides share. */
  sides: string[];
  boxes: string[];
}

export interface CrewField {
  fieldId: string;
  referees: CrewReferee[];
  /** In the order the referees move clockwise: each one goes to the next place, the last one to the first. */
  places: CrewPlace[];
  scorers: CrewScorer[];
}

export interface CrewSetup {
  headReferee: 'tablet' | 'desk';
  /** `automatic` is refused until a counter exists. */
  counting: 'byHand' | 'automatic';
  missingTablet: 'doNotStart' | 'askDesk';
  /** One for each field of the event. Ids are unique over all fields. No places and no scorers: the desk does it all. */
  fields: CrewField[];
}

export interface CrewRotation {
  qualification: number;
  playoff: number;
  /**
   * Which way around the field the referees move. Clockwise is the order of `places`, seen from above with the scoring
   * table at the bottom and blue on the left: BLUE NEAR, BLUE FAR, RED FAR, RED NEAR. Absent in a saved rotation: clockwise.
   */
  direction?: 'clockwise' | 'counterclockwise';
}

/** What a program's crew looks like. Programs are data: a program without a row gets OTHER_CREW. */
interface CrewShape {
  places: Array<{ id: string; label: string; side: string; robotBoxes: boolean }>;
  /** Exactly these places, no fewer. */
  placesFixed: boolean;
  minScorers: number;
  rotation: CrewRotation;
  countOnly: boolean;
  /** The most scorers for one alliance. With two, the head referee picks where their numbers differ. */
  scorersEach: 1 | 2;
}

const CREW_SHAPES: Record<string, CrewShape> = {
  // Near and far are measured from the scoring table. In this order every move is to a place next to the last one.
  frc: {
    places: [
      { id: 'blueNear', label: 'BLUE NEAR', side: 'blue', robotBoxes: true },
      { id: 'blueFar', label: 'BLUE FAR', side: 'blue', robotBoxes: false },
      { id: 'redFar', label: 'RED FAR', side: 'red', robotBoxes: false },
      { id: 'redNear', label: 'RED NEAR', side: 'red', robotBoxes: true },
    ],
    placesFixed: true,
    minScorers: 0,
    // H3: RED NEAR, RED FAR, BLUE FAR, BLUE NEAR, and back to RED NEAR.
    rotation: { qualification: 2, playoff: 2, direction: 'counterclockwise' },
    countOnly: true,
    scorersEach: 2,
  },
};
const OTHER_CREW: CrewShape = {
  places: [
    { id: 'redRef', label: 'RED REF', side: 'red', robotBoxes: false },
    { id: 'blueRef', label: 'BLUE REF', side: 'blue', robotBoxes: false },
  ],
  placesFixed: false,
  minScorers: 2,
  rotation: { qualification: 0, playoff: 0 },
  countOnly: false,
  scorersEach: 1,
};
const shapeOf = (programId: string): CrewShape => CREW_SHAPES[programId] ?? OTHER_CREW;

/** Whether an event of this program may save only how many fouls there were. */
export const countsFoulsOnly = (programId: string): boolean => shapeOf(programId).countOnly;

/** How many scorers an alliance may have in this program. */
export const mostScorersEach = (programId: string): 1 | 2 => shapeOf(programId).scorersEach;

/** The rotation of a field until its head referee sets one. */
export function startingRotation(programId: string): CrewRotation {
  return { ...shapeOf(programId).rotation };
}

/** The values a referee's tablet has boxes for (surfaces/ref/referee-tablet.js). A scorer's list has every other one, or nobody could enter it. */
const REFEREE_BOXES = ['autoTower', 'towerLevel'];

const scored = (pack: SeasonPack) => pack.scoringSchema.fields.filter((f) => f.entry !== 'headReferee');

/** The full crew for a program: what the Crew page starts from. A second field gets the same crew with `-2` behind each id. */
export function startingCrew(programId: string, pack: SeasonPack, fieldIds: readonly string[]): CrewSetup {
  const shape = shapeOf(programId);
  const byReferee = shape.places.some((p) => p.robotBoxes);
  const ids = (scope: string) => scored(pack).filter((f) => f.scope === scope).map((f) => f.id);
  const refereeBoxes = byReferee ? ids('robot').filter((id) => REFEREE_BOXES.includes(id)) : [];
  const scorerBoxes = [...ids('side'), ...ids('robot').filter((id) => !refereeBoxes.includes(id))];
  const shared = ids('field');
  return {
    headReferee: 'tablet',
    counting: 'byHand',
    missingTablet: 'doNotStart',
    fields: fieldIds.map((fieldId, i) => {
      const id = (base: string) => (i === 0 ? base : `${base}-${i + 1}`);
      return {
        fieldId,
        referees: shape.places.map((_p, n) => ({ refereeId: id(`ref${n + 1}`) })),
        places: shape.places.map((p) => ({ placeId: id(p.id), label: p.label, sides: [p.side], boxes: p.robotBoxes ? refereeBoxes : [] })),
        scorers: [
          { stationId: id('redScorer'), label: 'RED SCORER', sides: ['red', ...(shared.length > 0 ? ['field'] : [])], boxes: [...scorerBoxes, ...shared] },
          { stationId: id('blueScorer'), label: 'BLUE SCORER', sides: ['blue'], boxes: scorerBoxes },
        ],
      };
    }),
  };
}

/** The setup for these fields: a field that stays keeps its crew, and a new one gets the crew of the first field with other ids. */
export function crewForFields(setup: CrewSetup, fieldIds: readonly string[]): CrewSetup {
  const like = setup.fields[0]!;
  const fields = fieldIds.flatMap((id) => setup.fields.find((f) => f.fieldId === id) ?? []);
  const idsOf = (f: CrewField) => [...f.referees.map((r) => r.refereeId), ...f.places.map((p) => p.placeId), ...f.scorers.map((s) => s.stationId)];
  const used = new Set(fields.flatMap(idsOf));
  const copy = (fieldId: string): CrewField => {
    for (let n = 1; ; n += 1) {
      const id = (was: string) => `${was.replace(/-\d+$/, '')}${n === 1 ? '' : `-${n}`}`;
      const made: CrewField = { fieldId, referees: like.referees.map((r) => ({ ...r, refereeId: id(r.refereeId) })), places: like.places.map((p) => ({ ...p, placeId: id(p.placeId) })), scorers: like.scorers.map((s) => ({ ...s, stationId: id(s.stationId) })) };
      if (idsOf(made).some((x) => used.has(x))) continue;
      for (const x of idsOf(made)) used.add(x);
      return made;
    }
  };
  return { ...setup, fields: fieldIds.map((id) => fields.find((f) => f.fieldId === id) ?? copy(id)) };
}

/**
 * The same tablets for another season. Each one gets the boxes that its place or side has in the full crew. A crew
 * that this cannot fit, such as one with no scorers, becomes the full crew. A field that the desk does alone stays so.
 */
export function crewForSeason(setup: CrewSetup, c: { programId: string; pack: SeasonPack; sideIds: readonly string[] }): CrewSetup {
  const full = startingCrew(c.programId, c.pack, setup.fields.map((f) => f.fieldId));
  const shared = new Set(scored(c.pack).filter((f) => f.scope === 'field').map((f) => f.id));
  const next = setup.fields.map((f, i) => {
    if (f.places.length === 0 && f.scorers.length === 0) return f;
    const like = full.fields[i]!;
    let given = false;
    return {
      ...f,
      places: f.places.map((p) => ({ ...p, boxes: like.places.find((x) => x.label === p.label)?.boxes ?? [] })),
      scorers: f.scorers.map((s) => {
        const sides = s.sides.filter((x) => x !== 'field');
        const from = like.scorers.filter((x) => x.sides.some((y) => sides.includes(y)));
        // One scorer has what both sides share, as in the full crew.
        const both = !given && from.some((x) => x.sides.includes('field'));
        given ||= both;
        return { ...s, sides: both ? [...sides, 'field'] : sides, boxes: [...new Set(from.flatMap((x) => x.boxes))].filter((b) => both || !shared.has(b)) };
      }),
    };
  });
  const fitted = { ...setup, fields: next };
  return crewSetupProblems(fitted, { ...c, fieldIds: setup.fields.map((f) => f.fieldId) }).length === 0 ? fitted : { ...setup, fields: next.map((f, i) => (f.places.length === 0 && f.scorers.length === 0 ? f : full.fields[i]!)) };
}

const CREW_ID = /^[A-Za-z0-9-]{1,16}$/;
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.map((x) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {})) : []);

/** Plain sentences for everything wrong with a crew setup; empty when it can be saved. */
export function crewSetupProblems(setup: unknown, c: { programId: string; pack: SeasonPack; sideIds: readonly string[]; fieldIds: readonly string[] }): string[] {
  const s = (setup && typeof setup === 'object' ? setup : {}) as Record<string, unknown>;
  const shape = shapeOf(c.programId);
  const out: string[] = [];
  if (s.headReferee !== 'tablet' && s.headReferee !== 'desk') out.push('The head referee is on a tablet or at the desk.');
  if (s.counting === 'automatic') out.push('No counter is set up, so counting is by hand.');
  else if (s.counting !== 'byHand') out.push('Counting is by hand or automatic.');
  if (s.missingTablet !== 'doNotStart' && s.missingTablet !== 'askDesk') out.push('With a tablet missing: do not start, or ask the desk.');
  const fields = list(s.fields);
  if (fields.map((f) => String(f.fieldId)).sort().join() !== [...c.fieldIds].sort().join()) return [...out, 'Set up a crew for each field of the event.'];
  const used = new Set<string>([HEAD_PLACE, DESK_PLACE]);
  const boxes = new Map(scored(c.pack).map((f) => [f.id, f]));
  for (const f of fields) {
    const referees = list(f.referees);
    const places = list(f.places);
    const scorers = list(f.scorers);
    for (const id of [...referees.map((r) => r.refereeId), ...places.map((p) => p.placeId), ...scorers.map((x) => x.stationId)]) {
      if (typeof id !== 'string' || !CREW_ID.test(id)) out.push('Each tablet and place needs a short id (letters, digits, dashes).');
      else if (used.has(id)) out.push(`"${id}" is used twice.`);
      else used.add(id);
    }
    if (places.length === 0 && scorers.length === 0) {
      if (s.headReferee !== 'desk') out.push('With no tablets, the head referee is at the desk.');
      continue;
    }
    if (shape.placesFixed ? places.map((p) => p.label).sort().join() !== shape.places.map((p) => p.label).sort().join() : places.length < shape.places.length) {
      out.push(shape.placesFixed ? `The places are ${shape.places.map((p) => p.label).join(', ')}.` : `This program needs at least ${shape.places.length} referees.`);
    }
    if (scorers.length < shape.minScorers) out.push(`This program needs at least ${shape.minScorers} scorers.`);
    if (referees.length > places.length) out.push('There are more referees than places.');
    if (referees.length < places.filter((p) => Array.isArray(p.boxes) && p.boxes.length > 0).length) out.push('A place that also scores needs a referee.');
    const covered = new Set<string>();
    for (const t of [...places, ...scorers]) {
      const label = typeof t.label === 'string' ? t.label.trim() : '';
      if (!label || label.length > 16) out.push('Each tablet and place needs a name of 1 to 16 characters.');
      const sides = strings(t.sides) ? t.sides : [];
      if (sides.length === 0 || sides.some((x) => x !== 'field' && !c.sideIds.includes(x))) out.push(`${label || 'A tablet'} needs a side: ${[...c.sideIds, 'field'].join(', ')}.`);
      if (!strings(t.boxes) || t.boxes.some((b) => !boxes.has(b))) {
        out.push(`${label || 'A tablet'} has a box this season does not have.`);
        continue;
      }
      for (const b of t.boxes) for (const side of sides) if ((side === 'field') === (boxes.get(b)!.scope === 'field')) covered.add(`${side}|${b}`);
    }
    // A box nobody scores would count as zero without a word.
    for (const b of boxes.values()) for (const side of b.scope === 'field' ? ['field'] : c.sideIds) if (!covered.has(`${side}|${b.id}`)) out.push(`Nobody scores "${b.label}"${side === 'field' ? '' : ` for ${side}`}. Give it to a tablet.`);
  }
  return [...new Set(out)];
}

/** The first problem with a rotation, or null. */
export function rotationProblem(r: { qualification?: unknown; playoff?: unknown; direction?: unknown }): string | null {
  if (r.direction !== undefined && r.direction !== 'clockwise' && r.direction !== 'counterclockwise') return 'The referees move clockwise or counterclockwise.';
  const good = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= ROTATION_MAX;
  return good(r.qualification) && good(r.playoff) ? null : `Move after 1 to ${ROTATION_MAX} matches, or 0 for never.`;
}

/** The first problem with who stands where, or null. Every place is named, and a place that has boxes has somebody. */
export function placesProblem(field: CrewField, places: unknown): string | null {
  const p = (places && typeof places === 'object' && !Array.isArray(places) ? places : {}) as Record<string, unknown>;
  if (Object.keys(p).sort().join() !== field.places.map((x) => x.placeId).sort().join()) return 'Name every place once.';
  const seen = new Set<unknown>();
  for (const place of field.places) {
    const who = p[place.placeId];
    if (who === null) {
      if (place.boxes.length > 0) return `${place.label} also scores. Put a referee there.`;
      continue;
    }
    if (!field.referees.some((r) => r.refereeId === who)) return 'That referee is not on the crew of this field.';
    if (seen.has(who)) return 'One referee cannot stand in two places.';
    seen.add(who);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Rules a page offers
// ---------------------------------------------------------------------------

export type CrewRule = FoulRule;

const rule = (code: string, label: string, fouls: FoulKind[], card = false, cardNeedsMajor = false): CrewRule => ({ code, label, fouls, card, cardNeedsMajor });

/** The seasons whose pack has no `foulRules` of its own, by pack id. A season with no list has the text box only. */
const CREW_RULES: Record<string, readonly CrewRule[]> = {
  'frc-2026-rebuilt': [
    rule('G410', 'Bumpers', ['minor', 'major']),
    rule('G415', 'Contact inside', ['major'], true, true),
    rule('G416', 'Damage', ['major'], true, true),
    rule('G417', 'Tip or tangle', ['major'], true, true),
    rule('G418', 'Pinning', ['minor', 'major']),
    rule('G420', '', ['major']),
    rule('G423', 'Reaching in', ['minor', 'major']),
    rule('G211', 'Egregious', [], true),
    rule('G201', 'Behavior', [], true),
  ],
  'ftc-2026-27-biobuzz': [rule('G419', '', ['major'], true, true), rule('G420', '', ['major'], true, true), rule('G201', '', [], true)],
};

export function crewRules(pack: SeasonPack | null | undefined): readonly CrewRule[] {
  return pack?.foulRules ?? CREW_RULES[pack?.packId ?? ''] ?? [];
}

/** True for a code of one of these seasons' lists. Anything else is somebody's own words and may name a person, so it stays with the crew. */
export const isRuleCode = (rule: unknown, packs: readonly SeasonPack[]): boolean => packs.some((p) => crewRules(p).some((r) => r.code === rule));

/** How many robots of one side may have a box, by pack id, where the pack has no `maxRobots`. At an event with a crew only, so older results stay. */
const CREW_LIMITS: Record<string, Readonly<Record<string, number>>> = { 'frc-2026-rebuilt': { autoTower: 2 } };

export function crewLimits(pack: SeasonPack | null | undefined): Readonly<Record<string, number>> {
  const own = pack?.scoringSchema.fields.flatMap((f) => (f.maxRobots === undefined ? [] : [[f.id, f.maxRobots] as const])) ?? [];
  return { ...CREW_LIMITS[pack?.packId ?? ''], ...Object.fromEntries(own) };
}

/** A rule code from the list, or the person's own words: 1 to 60 characters on one line. */
const ruleText = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0 && v.length <= 60 && !/[\r\n]/.test(v);
/** Ids a tablet makes: fouls, cards, and count taps. */
export const CALL_ID = /^[A-Za-z0-9_-]{8,40}$/;

const teamProblem = (team: unknown, side: Side | undefined): string | null => (team === null || (typeof team === 'string' && side?.teams.includes(team)) ? null : `Team ${String(team)} is not on that side in this match.`);

/** The first problem with a foul as a page sends it, or null. */
export function foulProblem(f: { foulId?: unknown; side?: unknown; kind?: unknown; team?: unknown; rule?: unknown }, sides: readonly Side[], rules: readonly CrewRule[]): string | null {
  const side = sides.find((s) => s.id === f.side);
  if (typeof f.foulId !== 'string' || !CALL_ID.test(f.foulId) || !side || (f.kind !== 'minor' && f.kind !== 'major')) return 'That foul is not readable. Reload this page.';
  const team = teamProblem(f.team, side);
  if (team) return team;
  if (f.rule === null) return null;
  if (!ruleText(f.rule)) return 'A rule is one line of at most 60 characters.';
  const known = rules.find((r) => r.code === f.rule);
  if (known && !known.fouls.includes(f.kind)) return known.fouls.length > 0 ? `${known.code} is always a ${known.fouls[0]} foul.` : `${known.code} is a rule for cards.`;
  return null;
}

/** The first problem with a card, or null. `wholeAlliance`: a playoff match of a season whose cards go to the alliance. */
export function cardProblem(c: { cardId?: unknown; side?: unknown; team?: unknown; card?: unknown; rule?: unknown }, sides: readonly Side[], wholeAlliance: boolean): string | null {
  const side = sides.find((s) => s.id === c.side);
  if (typeof c.cardId !== 'string' || !CALL_ID.test(c.cardId) || !side || (c.card !== 'warning' && c.card !== 'yellow' && c.card !== 'red')) return 'That card is not readable. Reload this page.';
  if (wholeAlliance !== (c.team === null)) return wholeAlliance ? 'In playoffs the whole alliance gets the card.' : 'Pick the team first.';
  const team = teamProblem(c.team, side);
  if (team) return team;
  return ruleText(c.rule) ? null : 'Pick the rule first.';
}

// ---------------------------------------------------------------------------
// State, folded from the log
// ---------------------------------------------------------------------------

export interface CrewFoul {
  foulId: string;
  version: number;
  side: string;
  kind: FoulKind;
  team: TeamNumber | null;
  rule: string | null;
  /** The place and person it was made with. A change never changes them. */
  placeId: string;
  refereeId: string | null;
  matchClock: number | null;
  removed: boolean;
  /** Who changed or removed it last; null when nobody did. */
  changedBy: string | null;
  at: string;
}

export type FoulCounts = Record<string, { minor: number; major: number }>;

export interface CrewVote {
  vote: RefereeVote;
  byPlace: string;
  at: string;
}

/** The calls about one match. A replay starts them again when it is loaded; its cards stay in CrewSlice.cards. */
export interface CrewMatch {
  /** Who stood where when it was loaded. */
  places: Record<string, string | null>;
  /** Oldest first, removed ones too. */
  fouls: CrewFoul[];
  /** The fouls as they were at the post, from then until the score is saved: a call after the post never changes it. */
  postedFouls?: CrewFoul[];
  /** Count only: from the last Submit. */
  counted: FoulCounts | null;
  /** By place. A place that is not here is waiting. */
  votes: Record<string, CrewVote>;
  redFirst: string | null;
  /** It counts only while its fingerprint is still the one of the match. */
  submitted: { fingerprint: string; at: string } | null;
  /** Why the last Submit no longer counts. Null while one counts, and before the first. */
  takenBack: { cause: 'headReferee' | 'desk' | 'changed'; reason: 'card' | 'score' | 'other' | null; text: string | null; at: string } | null;
  announced: { fingerprint: string; at: string } | null;
  replayCause: ReplayCause | null;
  /** When it ended, or was set to score what was played. Null before that. */
  endedAt: string | null;
}

export interface CrewCard {
  cardId: string;
  version: number;
  matchKey: string;
  side: string;
  team: TeamNumber | null;
  alliance: number | null;
  card: CardKind;
  rule: string;
  matchClock: number | null;
  /** Which run of the match `matchClock` is from. Absent in a snapshot an earlier version made. */
  startedAt?: string | null;
  /** 1 for the first card given at the event. A changed card keeps it. */
  order: number;
  withdrawn: { reason: string; at: string } | null;
  at: string;
}

export interface CrewSlice {
  setup: CrewSetup | null;
  /** By field: who stands where now. */
  placed: Record<string, Record<string, string | null>>;
  rotation: Record<string, CrewRotation>;
  /** By field and kind of match: matches posted for the first time since the last move. */
  sinceMove: Record<string, CrewRotation>;
  /** By field: the device with the head referee job. */
  heads: Record<string, { deviceRef: string; at: string } | null>;
  matches: Record<string, CrewMatch>;
  cards: Record<string, CrewCard>;
  /** Fields whose referees must move: a post reached the number, and the move is not in the log yet. Absent when none. */
  moveDue?: Record<string, true>;
  /** The devices that lost the head referee job when the review moved to the desk. Absent when none, and once the job is on a tablet again. */
  movedFrom?: string[];
}

export function emptyCrew(): CrewSlice {
  return { setup: null, placed: {}, rotation: {}, sinceMove: {}, heads: {}, matches: {}, cards: {} };
}
