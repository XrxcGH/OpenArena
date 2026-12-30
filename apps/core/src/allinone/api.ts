/**
 * The all-in-one API: sign-in, codes, event setup, schedule, match control,
 * scorer entries, head referee review, corrections, exports, and backups.
 *
 * Every route is listed in API_ROUTES with the roles that may use it;
 * the server answers nothing else. Codes arrive only in POST bodies.
 * Every POST must be JSON from this site: a request whose Origin names another
 * site is refused, so a page elsewhere cannot act with a tablet's session.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AnyEnvelope } from '@openarena/event-log';
import type { TLSSocket } from 'node:tls';
import { PLAYOFF_SAYS, ROLE_LABELS, message, says, type Role } from '@openarena/domain';
import { asking } from '../answers.js';
import type { EventFolder } from '../folder.js';
import { rolesOf, type AccessStore } from '../desk/access.js';
import type { BackupStore } from './backup.js';
import { BACKUP_API_ROUTES } from './backup-api.js';
import { READINESS_API_ROUTES } from './readiness-api.js';
import { LOSS_API_ROUTES, lossQuestion, type LossDeps } from '../log-loss.js';
import { AGREE_API_ROUTES, type TwoYes } from '../two-yes.js';
import { PLAYOFF_API_ROUTES } from './playoffs-api.js';
import type { Playoffs } from './playoffs.js';
import { CREW_API_ROUTES, headGate } from './crew-api.js';
import type { CrewAccess } from './crew-access.js';
import { DAY_API_ROUTES } from './day-api.js';
import type { Day } from './day.js';
import { PITS_API_ROUTES } from './pits-api.js';
import { CALL_API_ROUTES } from './call-api.js';
import { HOLD_API_ROUTES } from './hold-api.js';
import type { Pits } from './pits.js';
import type { DeskTrust } from '../desk/trust.js';
import type { RouteReach, SecondDesk } from '../desk/second-desk.js';
import { PRESENCE_WINDOW_MS, type Actor, type CommandResult, type Engine } from './engine.js';
import { EXPORT_NAMES, buildExport, writeExports, type ExportName } from './exports-writer.js';
import { allPaths, computeSideScores, matchName, pathsForStation } from '@openarena/domain';
import type { PackRegistry } from './packs.js';

export interface ApiDeps {
  engine: Engine;
  packs: PackRegistry;
  /** Codes, sessions, and lockouts, shared with the setup dashboard (desk/access.ts). */
  access: AccessStore;
  /** Plain HTTP from this computer counts as the desk role (see desk/api.ts). */
  loopbackIsDesk: boolean;
  /** Which requests from this computer act as the desk (desk/trust.ts). Absent: plain loopback when loopbackIsDesk. */
  deskTrust?: DeskTrust;
  /** The desk on a second computer (desk/second-desk.ts); absent where the core serves none. */
  secondDesk?: SecondDesk;
  backups: BackupStore;
  folder: EventFolder;
  /** Every entry on the disk, oldest first. */
  events: () => AnyEnvelope[];
  /** Stops in force that the disk does not have yet, oldest first. */
  held: () => readonly AnyEnvelope[];
  /** Resolves once all that is logged is on the disk; rejects when the disk refused it. */
  saved: () => Promise<void>;
  /** True once every stop, banner change and call so far is saved; false when that takes too long (core.ts). */
  safetySaved: () => Promise<boolean>;
  /** Writes a backup now, once all that is logged is on the disk, and logs it; resolves to what happened. */
  backupNow: (why: 'commit' | 'manual' | 'interval') => Promise<{ ok: boolean; reason: string | null } | null>;
  /** Stages a restore for the next start. */
  stageRestore: (path: string) => Promise<string[]>;
  /** Logs that a setting section changed (never values). */
  configChanged: (section: string, byRole: string, more?: object) => void;
  now: () => number;
  /** Alliance selection and playoffs; absent where the core runs none. */
  playoffs?: Playoffs;
  /** Results the event log lost (log-loss.ts); absent where nobody asks about them. */
  loss?: LossDeps;
  /** What the event lead and the head referee decide together (two-yes.ts). */
  yes?: TwoYes;
  /** The pit layout; absent where the core keeps none. */
  pits?: Pits;
  /** The head referee PIN and the join links; absent where the core runs no crew. */
  crewAccess?: CrewAccess;
  /** The day plan; absent where the core keeps none. */
  day?: Day;
}

interface Ctx {
  req: IncomingMessage;
  url: URL;
  body: Record<string, unknown>;
  actor: Actor;
  sessionToken: string | undefined;
  device: string;
  loopback: boolean;
}

interface Reply {
  status: number;
  body: unknown;
  headers?: Record<string, string | string[]>;
  raw?: { contentType: string; text: string; filename: string };
}

export type ApiRoute = {
  method: 'GET' | 'POST';
  path: string;
  /** Roles that may use it; empty means anyone, signed in or not. */
  roles: Role[];
  /** The role the operator UI offers to sign in as when this route refuses. A route for one role needs none. */
  signIn?: Role;
  says: string;
  handle: (d: ApiDeps, c: Ctx) => Reply | Promise<Reply>;
} & RouteReach;

const ok = (body: unknown = { ok: true }): Reply => ({ status: 200, body });
const fail = (status: number, text: string, problems?: string[], extra?: Record<string, unknown>): Reply => ({ status, body: { ok: false, says: text, ...(problems ? { problems } : {}), ...(extra ?? {}) } });

/** A refusal names the role to sign in as (signIn) when only that role may go on; a success says what happened. */
function fromCommand(r: CommandResult, extra?: (body: unknown) => Record<string, unknown>): Reply {
  if (!r.ok) return fail(r.status, r.says, r.problems, { ...(r.signIn ? { signIn: r.signIn } : {}), ...(r.code ? { code: r.code } : {}), ...(r.body !== undefined ? { result: r.body } : {}) });
  return ok({ ok: true, seq: r.events[r.events.length - 1]?.seq ?? null, ...(r.says ? { says: r.says } : {}), ...(r.body !== undefined ? (extra ? extra(r.body) : { result: r.body }) : {}) });
}

/** True once the page that asked is gone (closed, reloaded, or off the network), so work it waits for can end. */
const left = (c: Ctx) => () => c.req.socket.destroyed;

const DESK: Role[] = ['desk'];
const REVIEW: Role[] = ['desk', 'official'];
const OFFICIAL: Role[] = ['official', 'desk'];
const ADMIN: Role[] = ['admin'];
/** A referee scores the climb boxes of the own place. */
const SCORER: Role[] = ['scorer', 'referee'];
const ANY: Role[] = [];

/** A start is the last moment a restore brings lost results back whole, so it asks once (log-loss.ts). */
function startMatch(d: ApiDeps, c: Ctx): Reply {
  const question = d.loss ? lossQuestion(d.loss.losses()) : null;
  return question ? fail(409, question, undefined, { code: 'lostResults' }) : fromCommand(retimed(d, c, d.engine.startMatch(c.actor, c.body)));
}

/** Every all-in-one route. The core's route table includes these. */
export const API_ROUTES: readonly ApiRoute[] = [
  // Sign-in, codes, lockouts, event settings, the mode switch, and teams are the setup dashboard's (desk/api.ts).
  {
    method: 'GET',
    path: '/api/packs',
    roles: ANY,
    loopbackOnly: false,
    says: 'Season packs and program profiles on this computer (game rules, public).',
    handle: (d) =>
      ok({
        packs: d.packs.packs().map((p) => ({ packId: p.packId, programId: p.programId, gameName: p.gameName, seasonLabel: p.seasonLabel, fictional: p.fictional })),
        profiles: d.packs.profiles().map((p) => ({ programId: p.programId, displayName: p.displayName, fieldSystems: p.fieldSystems, matchLevels: p.matchLevels })),
      }),
  },
  { method: 'GET', path: '/api/pack', roles: ANY, loopbackOnly: false, says: 'The event\'s season pack (game rules, public).', handle: (d) => ok({ pack: d.engine.pack(), stations: d.engine.stations(), sideIds: d.engine.sideIds(), practiceShape: d.engine.practiceShape() }) },

  { method: 'POST', path: '/api/schedule/generate', roles: ADMIN, loopbackOnly: false, says: 'Generates a draft schedule.', handle: async (d, c) => fromCommand(await d.engine.generateSchedule(c.actor, c.body as never, left(c))) },
  {
    method: 'POST',
    path: '/api/schedule/fit',
    roles: ADMIN,
    loopbackOnly: false,
    says: 'Drafts as many equal matches as the days hold. A dry run only says how many fit.',
    handle: async (d, c) => fromCommand(await d.engine.fitSchedule(c.actor, c.body, left(c))),
  },
  { method: 'POST', path: '/api/schedule/publish', roles: ADMIN, loopbackOnly: false, says: 'Publishes a draft schedule.', handle: async (d, c) => fromCommand((await d.day?.oldDraft(c.body.draftId)) ?? d.engine.publishSchedule(c.actor, c.body)) },
  {
    method: 'POST',
    path: '/api/schedule/edit',
    roles: ADMIN,
    loopbackOnly: false,
    says: 'Changes the published schedule: a swap, a no-show, a withdrawal, a withdrawn team put back, or a late team, with a reason.',
    handle: (d, c) => (c.body.dryRun === true ? fromCommand(d.engine.editSchedule(c.actor, c.body)) : withBackup(d, d.engine.editSchedule(c.actor, c.body))),
  },

  { method: 'POST', path: '/api/match/load', roles: DESK, loopbackOnly: false, says: 'Loads a match on its field.', handle: (d, c) => fromCommand(d.engine.loadMatch(c.actor, c.body)) },
  { method: 'POST', path: '/api/match/unload', roles: OFFICIAL, loopbackOnly: false, says: 'Unloads a match.', handle: async (d, c) => (d.engine.state.matches.byKey[String(c.body.matchKey)]?.state === 'aborted' ? await headGate(d, c, { deskToo: true }) : null) ?? fromCommand(offField(d, c, 'is unloaded', () => d.engine.unloadMatch(c.actor, c.body))) },
  { method: 'POST', path: '/api/match/start', roles: DESK, loopbackOnly: false, says: 'Starts the match clock. With `stops` from /api/state, a start from before a stop is refused.', handle: startMatch },
  { method: 'POST', path: '/api/match/end', roles: DESK, loopbackOnly: false, says: 'Ends a running match early.', handle: (d, c) => fromCommand(d.engine.endMatch(c.actor, c.body)) },
  { method: 'POST', path: '/api/match/abort', roles: OFFICIAL, loopbackOnly: false, says: 'Stops a match, or every running one.', handle: (d, c) => fromCommand(d.engine.abortMatch(c.actor, c.body)) },
  { method: 'POST', path: '/api/match/goal-first', roles: ['official', 'desk', 'scorer'], signIn: 'official', loopbackOnly: false, says: 'Says whose goal is active first, in a season whose goals take turns (head referee, or a scorer before that).', handle: (d, c) => fromCommand(d.engine.setGoalFirst(c.actor, c.body)) },
  { method: 'POST', path: '/api/match/drivers-told', roles: OFFICIAL, loopbackOnly: false, says: 'Records that the drivers of a stopped match were told.', handle: (d, c) => fromCommand(d.engine.driversTold(c.actor, c.body)) },
  { method: 'POST', path: '/api/match/replay', roles: OFFICIAL, loopbackOnly: false, says: 'Sets a match for a replay (Official).', handle: async (d, c) => (await headGate(d, c, { deskToo: true })) ?? fromCommand(offField(d, c, 'is set for a replay', () => d.engine.replayMatch(c.actor, c.body))) },
  { method: 'POST', path: '/api/match/resume', roles: OFFICIAL, loopbackOnly: false, says: 'Scores a stopped match from what was played (Official).', handle: async (d, c) => (await headGate(d, c, { deskToo: true })) ?? fromCommand(d.engine.resumeMatch(c.actor, c.body)) },
  { method: 'POST', path: '/api/match/post', roles: DESK, loopbackOnly: false, says: 'Posts a committed result to the screens.', handle: (d, c) => fromCommand(retimed(d, c, d.engine.postMatch(c.actor, c.body))) },
  {
    method: 'GET',
    path: '/api/match/console',
    roles: DESK,
    loopbackOnly: false,
    says: 'What the match console needs for one match: tablet presence, what blocks a start, and who decides a stopped match.',
    handle: consoleView,
  },

  { method: 'POST', path: '/api/practice/open', roles: DESK, loopbackOnly: false, says: 'Loads a practice match with no schedule.', handle: (d, c) => fromCommand(d.engine.openPractice(c.actor, c.body)) },
  { method: 'GET', path: '/api/fun', roles: DESK, loopbackOnly: false, says: 'Until when a fun match can load and start on each field.', handle: (d) => ok({ fields: d.engine.settings() && d.engine.pack() ? d.engine.funView() : {}, planned: d.day?.parts()?.fun ?? [] }) },
  { method: 'POST', path: '/api/fun/open', roles: DESK, loopbackOnly: false, says: 'Loads a fun match with robots. It never counts.', handle: (d, c) => fromCommand(d.engine.openFun(c.actor, c.body)) },
  { method: 'POST', path: '/api/fun/drivers', roles: DESK, loopbackOnly: false, says: 'Says whether the own driver of one robot in a fun match stands beside it.', handle: (d, c) => fromCommand(d.engine.funDriver(c.actor, c.body)) },
  { method: 'POST', path: '/api/fun/lends', roles: DESK, loopbackOnly: false, says: 'Says whether a team lends its robot for fun matches.', handle: (d, c) => fromCommand(d.engine.funLends(c.actor, c.body)) },
  { method: 'POST', path: '/api/fun/cleared', roles: DESK, loopbackOnly: false, says: 'Says that the robots of the last fun match are off the field.', handle: (d, c) => fromCommand(d.engine.funFieldCleared(c.actor, c.body)) },
  { method: 'POST', path: '/api/fun/score', roles: DESK, loopbackOnly: false, says: 'Shows the score of a fun match, as the tablets have it now.', handle: (d, c) => fromCommand(d.engine.showFunScore(c.actor, c.body)) },
  { method: 'POST', path: '/api/fun/end', roles: DESK, loopbackOnly: false, says: 'Ends a fun match that nobody counted.', handle: (d, c) => fromCommand(d.engine.endFun(c.actor, c.body)) },
  { method: 'POST', path: '/api/practice/again', roles: DESK, loopbackOnly: false, says: 'Runs a practice match again with the same teams.', handle: (d, c) => fromCommand(d.engine.practiceAgain(c.actor, c.body)) },
  { method: 'POST', path: '/api/practice/keep', roles: DESK, loopbackOnly: false, says: 'Keeps a practice result in the log and clears the field.', handle: (d, c) => fromCommand(d.engine.keepPractice(c.actor, c.body)) },
  { method: 'POST', path: '/api/practice/discard', roles: DESK, loopbackOnly: false, says: 'Discards a practice match from the lists and screens.', handle: (d, c) => fromCommand(d.engine.discardPractice(c.actor, c.body)) },

  { method: 'GET', path: '/api/score/context', roles: SCORER, loopbackOnly: false, says: 'What a scorer tablet needs: its station, the pack, and open matches.', handle: scoreContext },
  { method: 'POST', path: '/api/score/presence', roles: SCORER, loopbackOnly: false, says: 'A scorer tablet says it is here.', handle: (d, c) => fromCommand(d.engine.heartbeat(c.actor, c.body.stationId, { queued: c.body.queued, held: c.body.held })) },
  { method: 'POST', path: '/api/score/entry', roles: SCORER, loopbackOnly: false, says: 'A scorer station\'s breakdown for one match.', handle: (d, c) => fromCommand(d.engine.scoreEntry(c.actor, c.body)) },
  { method: 'POST', path: '/api/score/release', roles: REVIEW, loopbackOnly: false, says: 'Frees a scorer station so another tablet can score it.', handle: (d, c) => fromCommand(d.engine.releaseStation(c.actor, c.body)) },

  { method: 'GET', path: '/api/review', roles: REVIEW, loopbackOnly: false, says: 'The head referee panel view of one match.', handle: reviewView },
  { method: 'POST', path: '/api/review/start', roles: REVIEW, loopbackOnly: false, says: 'Starts head referee review.', handle: (d, c) => fromCommand(d.engine.startReview(c.actor, c.body)) },
  { method: 'POST', path: '/api/review/adjust', roles: REVIEW, loopbackOnly: false, says: 'Sets values on the head referee panel, with a reason.', handle: async (d, c) => (await headGate(d, c)) ?? fromCommand(d.engine.adjust(c.actor, c.body)) },
  { method: 'POST', path: '/api/review/lost', roles: REVIEW, loopbackOnly: false, says: 'Marks a scorer station lost for one match.', handle: async (d, c) => (await headGate(d, c)) ?? fromCommand(d.engine.markStationLost(c.actor, c.body)) },
  { method: 'POST', path: '/api/review/disqualify', roles: REVIEW, loopbackOnly: false, says: 'Marks a team for disqualification, or takes the mark back.', handle: async (d, c) => (await headGate(d, c, { pin: true })) ?? fromCommand(d.engine.markDisqualified(c.actor, c.body)) },
  { method: 'POST', path: '/api/review/fouls-checked', roles: REVIEW, loopbackOnly: false, says: 'Records that the head referee checked the fouls.', handle: (d, c) => fromCommand(d.engine.checkFouls(c.actor, c.body)) },
  { method: 'POST', path: '/api/review/return', roles: REVIEW, loopbackOnly: false, says: 'Sends a match back to its scorers.', handle: async (d, c) => (await headGate(d, c)) ?? fromCommand(d.engine.returnToScorers(c.actor, c.body)) },
  { method: 'POST', path: '/api/review/commit', roles: REVIEW, loopbackOnly: false, says: 'Commits a result as the event\'s record.', handle: commit },
  { method: 'POST', path: '/api/review/confirm-restore', roles: REVIEW, loopbackOnly: false, says: 'Confirms the next match after a restore.', handle: (d, c) => fromCommand(d.engine.confirmRestore(c.actor, c.body)) },

  { method: 'POST', path: '/api/correction', roles: ['official', 'desk'], signIn: 'official', loopbackOnly: false, says: 'Corrects a committed score (Official, or the head referee at the desk).', handle: async (d, c) => (await headGate(d, c, { pin: true, elsewhere: true })) ?? correction(d, c) },
  { method: 'POST', path: '/api/dispute', roles: ['official'], loopbackOnly: false, says: 'Records a team\'s request for review and its outcome.', handle: (d, c) => fromCommand(d.engine.dispute(c.actor, c.body)) },

  { method: 'GET', path: '/api/export/*', roles: ['desk', 'official', 'admin'], loopbackOnly: false, says: 'Downloads one export.', handle: exportFile },
  {
    method: 'POST',
    path: '/api/export/write',
    roles: ['desk', 'admin'],
    loopbackOnly: false,
    says: 'Writes every export to the event folder.',
    handle: async (d) => ok({ ok: true, written: await writeExports(d.engine, d.folder, d.events, d.saved) }),
  },

  ...PLAYOFF_API_ROUTES,
  ...PITS_API_ROUTES,
  ...HOLD_API_ROUTES,
  ...CALL_API_ROUTES,
  ...CREW_API_ROUTES,
  ...DAY_API_ROUTES,
  ...BACKUP_API_ROUTES,
  ...READINESS_API_ROUTES,
  ...LOSS_API_ROUTES,
  ...AGREE_API_ROUTES,
];

function scoreContext(d: ApiDeps, c: Ctx): Reply {
  const e = d.engine;
  const pack = e.pack();
  const stationId = c.url.searchParams.get('station');
  const stations = e.stations();
  const station = stations.find((s) => s.stationId === stationId) ?? null;
  if (station) {
    const no = e.placeRefusal(c.actor, station.stationId);
    if (no) return fromCommand(no);
  }
  const state = e.state;
  const open = state.matches.order
    .map((k) => state.matches.byKey[k]!)
    .filter((m) => m.state === 'loaded' || m.state === 'running' || m.state === 'scoring' || m.state === 'underReview')
    // At an event with a crew a station scores only its own field.
    .filter((m) => !station || e.stations(m.match.matchKey).some((s) => s.stationId === station.stationId))
    .map((m) => ({
      matchKey: m.match.matchKey,
      level: m.match.level,
      number: m.match.number,
      fieldId: m.match.fieldId,
      state: m.state,
      sides: m.match.sides,
      paths: station && pack ? Object.fromEntries([...pathsForStation(pack, station, m.match.sides)].map(([p, info]) => [p, { label: info.label, kind: info.field.kind, min: info.field.min ?? null, max: info.field.max ?? null, choices: info.field.choices ?? null, side: info.side, entry: info.field.entry }])) : {},
      myEntry: station ? (state.scoring.entries[m.match.matchKey]?.[station.stationId] ?? null) : null,
      // Sent back by the head referee and not in review again: the reason, '' when none was given.
      sentBack: m.state === 'scoring' && state.scoring.returned?.[m.match.matchKey] !== undefined ? { reason: state.scoring.returned[m.match.matchKey]! } : null,
      // The tablet sends these two back with each entry, so the core can tell one made before the latest from another tablet or the last send back.
      revs: Object.fromEntries(Object.values(state.scoring.entries[m.match.matchKey] ?? {}).map((x) => [x.stationId, x.rev])),
      returns: state.scoring.returns?.[m.match.matchKey] ?? 0,
    }));
  // A GET never claims: it only says whether this tablet holds its station.
  const claim = station ? e.claimOf(station.stationId, c.actor.device, c.actor) : 'free';
  return ok({ mode: state.mode, packName: pack?.gameName ?? null, ...(state.event.rulesSeq ? { rulesSeq: state.event.rulesSeq } : {}), stations, station, matches: open, says: state.mode.fieldMode !== 'allInOne' ? says('mode.linkedStandby') : null, stationClaim: claim, stationSays: claim === 'other' ? e.stationTakenSays(station!.stationId) : null });
}

function reviewView(d: ApiDeps, c: Ctx): Reply {
  const e = d.engine;
  const pack = e.pack();
  const state = e.state;
  const matchKey = c.url.searchParams.get('match');
  const candidates = state.matches.order
    .map((k) => state.matches.byKey[k]!)
    .filter((m) => m.state === 'running' || m.state === 'scoring' || m.state === 'underReview' || m.state === 'committed' || m.state === 'aborted' || e.commitAgain(m.match.matchKey));
  // A commit that stopped partway waits here too, so the head referee can commit it again. A posted match comes last: it never hides one in review.
  // A head referee tablet opens on its own field.
  e.crew?.hearHead(c.actor);
  const ownField = e.crew?.headField(c.actor) ?? null;
  const shown = ownField === null ? null : e.crew!.shown(ownField);
  const waiting = candidates.filter((m) => m.state === 'scoring' || m.state === 'underReview' || e.commitAgain(m.match.matchKey));
  // The running match comes next, so the head referee enters fouls without picking it.
  const key = matchKey ?? (shown ?? waiting.find((m) => m.state !== 'posted') ?? candidates.find((m) => m.state === 'running') ?? waiting[0])?.match.matchKey ?? null;
  const view = key ? e.reviewView(key) : null;
  const now = d.now();
  const next = e.nextUnplayed();
  return ok({
    mode: state.mode,
    // Each candidate carries its name, so the picker never falls back to the key.
    candidates: candidates.map((m) => ({ matchKey: m.match.matchKey, state: m.state, title: matchName(m.match), ...(e.commitUnfinished(m.match.matchKey) ? { unfinished: true } : {}) })),
    matchKey: key,
    view: view
      ? {
          ...view,
          paths: pack ? Object.fromEntries([...allPaths(pack, view.record.match.sides)].map(([p, info]) => [p, { label: info.label, kind: info.field.kind, min: info.field.min ?? null, max: info.field.max ?? null, choices: info.field.choices ?? null, side: info.side, entry: info.field.entry, team: info.team }])) : {},
          entries: state.scoring.entries[key!] ?? {},
          lost: state.scoring.lost[key!] ?? {},
          result: state.scoring.results[key!] ?? null,
          unfinished: e.commitAgain(key!),
          // Each side's points by part (each period, then penalty), for the panel's breakdown before commit.
          parts: pack ? Object.fromEntries(Object.entries(computeSideScores(pack, view.record.match.sides.map((s) => s.id), view.breakdown)).map(([id, s]) => [id, s.parts])) : {},
        }
      : null,
    stations: e.stations().map((s) => ({ ...s, lastSeenMsAgo: e.presence.has(s.stationId) ? now - e.presence.get(s.stationId)! : null, ...e.claimView(s.stationId) })),
    restoredAwaitingConfirm: state.ops.restoredAwaitingConfirm,
    nextUnplayed: next,
    nextUnplayedTitle: next ? matchName(state.matches.byKey[next]!.match) : null,
    reviewWaiting: says('aio.reviewWaiting'),
    crew: e.crew?.headView(c.actor, key) ?? null,
  });
}

/** The match console's view of one match. Read only; Stop All never waits on it. */
function consoleView(d: ApiDeps, c: Ctx): Reply {
  const e = d.engine;
  const key = c.url.searchParams.get('match') ?? '';
  const record = e.state.matches.byKey[key];
  if (!record) return fail(404, says('aio.matchNotFound'));
  const now = d.now();
  let stopped: { cause: 'stopAll' | 'eventClosed' | 'abort'; by: string | null; at: string; officialOverride: boolean } | null = null;
  if (record.state === 'aborted') {
    const events = [...d.events(), ...d.held()];
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i]!;
      const data = ev.data as { matchKey?: unknown; cause?: unknown; officialOverride?: unknown };
      if (ev.type !== 'match.aborted' || data.matchKey !== key) continue;
      stopped = { cause: data.cause === 'stopAll' || data.cause === 'eventClosed' ? data.cause : 'abort', by: ev.by ?? null, at: ev.at, officialOverride: data.officialOverride === true };
      break;
    }
  }
  // A referee's tablet is known by its seat, not by the place it scores.
  const crewMissing = e.crew?.fieldOf(record) ? new Set(e.crew.missing(record).map((t) => t.stationId)) : null;
  return ok({
    ok: true,
    matchKey: key,
    state: record.state,
    deskDecides: e.deskDecides(key),
    stations: e.stations(key).map((s) => {
      const lastSeenMsAgo = e.presence.has(s.stationId) ? now - e.presence.get(s.stationId)! : null;
      return { stationId: s.stationId, label: s.label, side: s.side, lastSeenMsAgo, here: crewMissing ? !crewMissing.has(s.stationId) : lastSeenMsAgo !== null && lastSeenMsAgo <= PRESENCE_WINDOW_MS, ...e.claimView(s.stationId) };
    }),
    start: record.state === 'loaded' ? e.startCheck(key) : null,
    stopped,
    crew: e.crew?.deskView(c.actor, key) ?? null,
  });
}

/** Moves the playoff matches after this one when it changed when they can start. */
function retimed(d: ApiDeps, c: Ctx, r: CommandResult): CommandResult {
  if (!r.ok) return r;
  try {
    r.events.push(...(d.playoffs?.retime(c.actor) ?? []));
  } catch {
    // The match itself is on record: a time that was not saved never makes it read as refused. The next match sets the times again.
  }
  return r;
}

/** Unloads a match or sets it for a replay. A correction made while it was on the field may have left it without a place in the bracket, so the bracket follows again. */
function offField(d: ApiDeps, c: Ctx, done: string, run: () => CommandResult): CommandResult {
  const r = run();
  if (!r.ok) return r;
  if (!d.playoffs) return retimed(d, c, r);
  const key = c.body.matchKey as string;
  const name = matchName(d.engine.state.matches.byKey[key]!.match);
  try {
    const p = d.playoffs.afterResult(c.actor);
    r.events.push(...p.events);
    if (p.says) r.says = [d.engine.state.matches.byKey[key] ? r.says : `${name} ${done}.`, p.says].filter(Boolean).join(' ');
  } catch {
    // The match is off the field. Alliances and playoffs says what the bracket still needs.
  }
  return retimed(d, c, r);
}

/** Moves the bracket after a commit or a correction, and adds what moved to the answer. */
function followed(d: ApiDeps, c: Ctx, r: CommandResult, saved = r.ok ? r.says : ''): CommandResult {
  if (!r.ok || !d.playoffs) return r;
  // The result is already on record: a bracket that fails to follow never turns the commit into an error.
  try {
    const p = d.playoffs.afterResult(c.actor);
    r.events.push(...p.events);
    if (p.says) r.says = [saved, p.says].filter(Boolean).join(' ');
  } catch {
    r.says = [saved, PLAYOFF_SAYS.bracketBehind].filter(Boolean).join(' ');
  }
  return r;
}

/** A commit or correction answers with the backup it wrote, so the page can say when that failed. */
async function withBackup(d: ApiDeps, r: CommandResult): Promise<Reply> {
  const backup = r.ok ? await d.backupNow('commit') : null;
  const reply = fromCommand(r);
  return r.ok ? { ...reply, body: { ...(reply.body as Record<string, unknown>), backup } } : reply;
}

async function commit(d: ApiDeps, c: Ctx): Promise<Reply> {
  const before = d.engine.state.meta.lastSeq;
  let r: CommandResult;
  try {
    r = d.engine.commit(c.actor, c.body);
  } catch (err) {
    // Nothing written: the usual answer is true. Part of it written: say so, and that committing again finishes it.
    if (d.engine.state.meta.lastSeq === before) throw err;
    return fail(500, says('aio.commitUnfinished'));
  }
  return withBackup(d, followed(d, c, r));
}

async function correction(d: ApiDeps, c: Ctx): Promise<Reply> {
  const before = d.engine.state.meta.lastSeq;
  let r: CommandResult;
  try {
    r = d.engine.correct(c.actor, c.body);
  } catch (err) {
    // As in commit: once the corrected score is written, say what is missing and what finishes it.
    if (d.engine.state.meta.lastSeq === before) throw err;
    return fail(500, says('aio.correctionUnfinished'));
  }
  const written = r.ok ? r.events.length : 0;
  // Where the bracket moves after all, as after a write that failed before, what moved is the answer.
  const done = followed(d, c, r, (r.ok && r.says !== PLAYOFF_SAYS.correctionKeeps && r.says !== PLAYOFF_SAYS.correctionKeepsTie && r.says) || 'Score corrected.');
  // Other alliances may need more rest before their next match.
  return withBackup(d, done.ok && done.events.length > written ? retimed(d, c, done) : done);
}

function exportFile(d: ApiDeps, c: Ctx): Reply {
  const name = c.url.pathname.slice('/api/export/'.length) as ExportName;
  if (!(EXPORT_NAMES as readonly string[]).includes(name)) return fail(404, `There is no export called "${name}".`);
  const f = buildExport(d.engine, name, d.events);
  if (!f) return fail(409, says('aio.eventNotSetUp'));
  const filename = `${d.engine.eventKey()}-${name}`;
  return { status: 200, body: null, raw: { contentType: f.contentType, text: f.body, filename } };
}

// ---------------------------------------------------------------------------
// HTTP plumbing
// ---------------------------------------------------------------------------

export function findApiRoute(method: string, path: string): ApiRoute | null {
  for (const r of API_ROUTES) {
    if (r.method !== method) continue;
    if (r.path.endsWith('*') ? path.startsWith(r.path.slice(0, -1)) && path.length > r.path.length - 1 : path === r.path) {
      // A literal route wins over a prefix route.
      if (r.path.endsWith('*') && API_ROUTES.some((x) => x.method === method && x.path === path)) continue;
      return r;
    }
  }
  return null;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

const BODY_LIMIT = 1024 * 1024;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > BODY_LIMIT) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sameHost(origin: string, host: string | undefined): boolean {
  try {
    return host !== undefined && new URL(origin).host === host;
  } catch {
    return false;
  }
}

function send(res: ServerResponse, reply: Reply): void {
  const headers: Record<string, string | string[]> = { 'Cache-Control': 'no-store', ...(reply.headers ?? {}) };
  if (reply.raw) {
    headers['Content-Type'] = reply.raw.contentType;
    headers['Content-Disposition'] = `attachment; filename="${reply.raw.filename.replace(/[^A-Za-z0-9._-]/g, '-')}"`;
    res.writeHead(reply.status, headers);
    res.end(reply.raw.text);
    return;
  }
  headers['Content-Type'] = 'application/json; charset=utf-8';
  res.writeHead(reply.status, headers);
  res.end(JSON.stringify(reply.body));
}

/**
 * Handles a request when it is an all-in-one route; returns false otherwise.
 * The core's route table already allowed the method and path.
 */
export function handleApi(d: ApiDeps, req: IncomingMessage, res: ServerResponse, url: URL): boolean {
  const method = req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET');
  const route = findApiRoute(method, url.pathname);
  if (!route) return false;
  void (async () => {
    const cookies = parseCookies(req.headers.cookie);
    const setCookies: string[] = [];
    let device = cookies.fs_device;
    if (!device || !/^[A-Za-z0-9_-]{16,64}$/.test(device)) {
      device = (await import('node:crypto')).randomBytes(18).toString('base64url');
      setCookies.push(`fs_device=${device}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${(req.socket as TLSSocket).encrypted ? '; Secure' : ''}`);
    }
    const session = d.access.session(cookies.fs_session);
    const addr = req.socket.remoteAddress;
    // Only the plain loopback server is this computer; a LAN endpoint (HTTPS) is never trusted that way.
    const loopback = (addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1') && !(req.socket as TLSSocket).encrypted;
    const second = d.secondDesk?.of(req) ?? null;
    const roles: Role[] = session ? rolesOf(session) : [];
    if ((d.deskTrust ? d.deskTrust.isDesk(req) : loopback && d.loopbackIsDesk) && !roles.includes('desk')) roles.push('desk');
    const actor: Actor = { roles, ...(session ? { device: session.device } : {}), ...(session?.seat ? { seat: session.seat } : {}), ...(session?.joined ? { joined: true } : {}), ...(session?.head ? { head: session.head } : {}), cookie: device, here: loopback, ...(second ? { second: true } : {}) };
    const finish = (reply: Reply) => {
      if (setCookies.length > 0) {
        const existing = reply.headers?.['Set-Cookie'];
        reply.headers = { ...(reply.headers ?? {}), 'Set-Cookie': [...setCookies, ...(existing ? (Array.isArray(existing) ? existing : [existing]) : [])] };
      }
      send(res, reply);
    };
    if (url.searchParams.has('code')) {
      // Codes never travel in a URL. The value is not logged.
      console.warn(`Refused a code sent in a query string to ${url.pathname}.`);
    }
    if (route.loopbackOnly && !loopback && !(second && route.secondDesk.may === 'yes')) return finish(fail(403, 'This opens only on the OpenArena computer.'));
    if (route.roles.length > 0 && !route.roles.some((r) => actor.roles.includes(r))) {
      return finish(
        fail(
          session ? 403 : 401,
          `${message('auth.needRole').what} It needs: ${route.roles.map((r) => ROLE_LABELS[r]).join(' or ')}.`,
          undefined,
          // Routes for one role (corrections, the schedule, backups): the operator UI offers that sign-in in place.
          route.signIn ? { signIn: route.signIn } : route.roles.length === 1 && (route.roles[0] === 'official' || route.roles[0] === 'admin') ? { signIn: route.roles[0] } : undefined,
        ),
      );
    }
    let body: Record<string, unknown> = {};
    if (method === 'POST') {
      const origin = req.headers.origin;
      if (origin && !sameHost(origin, req.headers.host)) return finish(fail(403, 'A page from another site cannot act on OpenArena.'));
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return finish(fail(415, 'Send JSON.'));
      try {
        const text = await readBody(req);
        const parsed = text ? (JSON.parse(text) as unknown) : {};
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return finish(fail(400, 'The request body must be a JSON object.'));
        body = parsed as Record<string, unknown>;
      } catch {
        return finish(fail(400, 'The request body is not readable JSON, or it is larger than 1 MB.'));
      }
      // The main desk may have ended the sign-in while the rest of this request was on its way.
      if (second && !d.secondDesk!.of(req)) return finish(fail(401, says('second.ended')));
    }
    try {
      finish(await route.handle(d, { req, url, body, actor, sessionToken: cookies.fs_session, device, loopback }));
    } catch (err) {
      // Part of it is in the log, so "Nothing was changed" would be false.
      if (asking.getStore()?.wrote) return finish(fail(500, says('aio.partlySaved')));
      const problems = (err as { problems?: Array<{ message: string }> }).problems;
      finish(fail(500, 'OpenArena could not do that. Nothing was changed. Try again.', problems?.map((p) => p.message)));
    }
  })();
  return true;
}
