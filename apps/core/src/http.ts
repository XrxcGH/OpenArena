/**
 * The LAN server: static surfaces, the operator UI, a small JSON API, and a
 * WebSocket feed of public events. No third-party loads; a strict CSP on
 * every page.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { realpathSync, statSync } from 'node:fs';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { eventDay } from './auto-marks.js';
import { HERE_ONLY, MAIN_ONLY, type SecondDesk, type SecondRefusal } from './desk/second-desk.js';
import { formatAt, type AnyEnvelope, type ScoreFinal } from '@openarena/event-log';
import { SCREEN_ID, bestOfDay, computeSideScores, crowdOn, crowdView, emptyCrew, isRuleCode, readCrowd, publicResult, publicCards, publicPits, publicPlayoffs, qualificationStandings, resultFlag, says, screenRanking, screenTimes, unpostedMatches, unpostedPlayoffMatches, withoutUnposted, zeroedSides, type BestOfDay, type CommitPack, type CrowdLive, type MatchResult, type OpenArenaState, type Role, type ScreenBreak, type ScreenFun, type ScreenKind, type ScreenSeen } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import type { LiveSides } from './allinone/live-score.js';
import type { EventBus } from './bus.js';
import { listInterfaces } from './net.js';
import { isLoopback, matchRoute } from './routes.js';
import { simulationRefusal } from './simulation.js';
import { BUILTIN_PACKS } from './allinone/packs.js';
import { cardPoints } from './score-cards.js';
import { contentType, readStatic, resolveInside } from './static.js';
import type { PublicSeason } from './season.js';

/** Who sent a request, as the server resolved it from the session cookie and the socket. */
export interface RequestActor {
  roles: Role[];
  /** The log's role: the session's highest role, or `loopback`. */
  label: string;
  device?: string;
  /** The desk of a second computer. */
  second?: boolean;
}

/** The robot-control service as the server sees it (see robot.ts). */
export interface RobotApi {
  view(): unknown;
  act(
    action: string,
    body: Record<string, unknown>,
    actor: RequestActor,
  ): Promise<{ ok: true; view: unknown; stops?: unknown } | { ok: false; status: number; says: string; signIn?: string }>;
}

const MAX_POST_BYTES = 16 * 1024;

/** How often the core sends each live feed socket a small message and a ping. Pages cannot see a ping, so they watch for the message. */
const BEAT_MS = 1000;
/**
 * A socket that leaves this many pings in a row unanswered is ended and leaves the screens count. It counts pings, not
 * time, so a core that was busy never blames the screens. A browser answers a ping on its own, even in a background tab.
 */
const MISSED_BEATS = 5;

// The feed needs no sign-in, so every link has limits. A screen sends two or three small messages when it connects
// and almost nothing after, so the limits are far above any real screen.
/** The largest message a link may send. */
const MAX_MESSAGE_BYTES = 4 * 1024;
/** Messages and pings a link may send between two beats, and the bytes; one that sends more is ended. */
export const FLOOD_MESSAGES = 50;
const FLOOD_BYTES = 64 * 1024;
/** What a link may leave unread. A screen that falls this far behind is ended; it connects again and picks up where it was. */
const MAX_UNREAD_BYTES = 1024 * 1024;
/** Missed events go out this many at a time, and the next lot only once the last has left. */
const RESEND_EVENTS = 100;
/** Open links on one server: from one address (a venue's screens can share one), and in all. */
export const ADDRESS_LINKS = 150;
const ALL_LINKS = 600;
/** New links one address may open at once, and per second after that. */
const NEW_LINKS = 300;
const NEW_LINKS_PER_S = 30;
/** Open connections of any kind: from one address (a page load uses about 6 on each screen), and in all. This computer is not counted. */
export const ADDRESS_CONNECTIONS = 300;
const ALL_CONNECTIONS = 2000;
/** Page and data reads one address on the network may make at once, and per second after that. A page takes about 30. */
const READS = 6000;
const READS_PER_S = 500;
/**
 * Reads one connection may have waiting. A browser sends the next only after the last is answered, so a network
 * address that piles up more is turned away for a while: twice as long each time, until it has behaved for a while.
 */
const WAITING_READS = 3;
const TURNED_AWAY_MS = 10_000;
const LONGEST_AWAY_MS = 120_000;
const FORGIVEN_MS = 600_000;
/** Connections an address with a second desk may still open for its stops while it is turned away, and per second after that. Its open pages ask about twice a second each, and must not use them all up. */
const STOP_CONNECTIONS = 20;
const STOP_CONNECTIONS_PER_S = 20;
/** What arrives on a connection is read this much at a time, so a pile of requests is dropped before most of it is read. */
const SIP_BYTES = 512;
/** A browser sends about 20. */
const MAX_HEADERS = 100;
/** An answer a device on the network has stopped taking for this long is dropped. */
const UNREAD_MS = 30_000;
/** Whole-feed reads (/api/feed) per second and unfinished, for everyone together. No screen uses it. */
const FEED_READS_PER_S = 10;
const FEED_READS_OPEN = 4;

export interface ServerDeps {
  version: string;
  surfacesDir: string | null;
  uiDir: string | null;
  bus: EventBus;
  getState: () => OpenArenaState;
  /** What a page sends back with a start, so one from before a stop is refused (stop-count.ts). */
  getStops?: () => string;
  /** The last live score per open match (side totals only). Absent: screens get no live score in public state. */
  getLive?: () => Record<string, LiveSides>;
  getStream: () => string;
  /** When this core started: screens reload when it changes, since a new core may serve another event's log under the same stream. */
  startedAt?: string;
  /** The public part of the season. Absent: screens count the clock up and use side ids as labels. */
  getSeason?: () => PublicSeason;
  /** The event's scoring pack, so public results carry points by period. Absent or null: results have no parts. */
  getPack?: () => SeasonPack | null;
  /** The planned lunch or break that is on now, for the screens. */
  getBreak?: () => ScreenBreak | null;
  /** The fun match of the day plan that starts soon or is on. */
  getFun?: () => ScreenFun | null;
  /** What the desk chose for the screens (crowd.ts). `changed` calls back at once, before the next beat. */
  crowd?: { live(): CrowdLive; finding(seen: ScreenSeen): object; changed(call: () => void): () => void };
  now?: () => Date;
  /** How far the clock was set since a match started, by its start (clock-set.ts). */
  getMoved?: () => Record<string, number>;
  /** Serve HTTPS with this certificate (LAN endpoints); plain HTTP when absent (this computer). */
  tls?: { cert: string; key: string };
  /** POST and desk routes (apps/core/src/desk/api.ts). */
  api?: { handles(method: string, path: string): boolean; handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> };
  /** Counts live feed sockets, for the Screens count on the status bar. */
  clients?: Set<object>;
  /** Each live feed socket's surface, for the ready check. */
  screens?: Map<object, ScreenSeen>;
  /** A made-up event of the simulator (simulation.ts): every page says so, and nothing leaves its folder. */
  simulation?: boolean;
  /** Experimental robot control (see robot.ts). Absent: the robot routes say it is not part of this build. */
  robot?: RobotApi;
  /** The desk on a second computer. Absent: none gets in. */
  secondDesk?: SecondDesk;
  /** Resolves who sent a request (the session cookie); robot actions log this role, never one from the body. */
  actorOf?: (req: IncomingMessage) => RequestActor;
}

const SCREEN_KINDS: readonly ScreenKind[] = ['display', 'timer', 'pit', 'testcard', 'score', 'ref', 'front'];
const SCREEN_PARAM = /^[A-Za-z0-9_-]{1,24}$/;
/** A name such as "Stage left" or "Gym 2". */
const SCREEN_NAME = /^[\p{L}\p{N} _-]{1,24}$/u;

/** The word a screen has for what it draws. */
const SHOWS = /^[a-zA-Z]{1,20}$/;
const TURN = /^[a-zA-Z]{1,20}(:\d{1,3})?$/;

/** Which surface opened a live feed socket, from its ?surface=, ?station= and ?field= query. Anything unknown is 'other' or null. */
export function screenFrom(url: URL, address: string | undefined, at: Date): ScreenSeen {
  const surface = url.searchParams.get('surface') ?? '';
  const param = (k: string) => {
    const v = url.searchParams.get(k);
    return v !== null && SCREEN_PARAM.test(v) ? v : null;
  };
  const name = url.searchParams.get('name')?.trim();
  const id = url.searchParams.get('id') ?? '';
  return {
    kind: (SCREEN_KINDS as readonly string[]).includes(surface) ? (surface as ScreenKind) : 'other',
    station: param('station'),
    field: param('field'),
    ...(name && SCREEN_NAME.test(name) ? { name } : {}),
    ...(SCREEN_ID.test(`${surface}-${id}`) ? { id: `${surface}-${id}` } : {}),
    address: (address ?? '').replace(/^::ffff:/, ''),
    since: formatAt(at),
  };
}

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "media-src 'self'",
  "connect-src 'self' ws: wss:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * The audience display may sit in a frame on this core's own pages (the desk's
 * projector preview), and nowhere else. Every other page frames nowhere.
 */
export const CSP_FRAMEABLE = CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'");

/** Whether a path is a page the desk may frame: the audience display only. */
export function frameableByDesk(path: string): boolean {
  return path === '/s/display/' || path === '/s/display/index.html';
}

function securityHeaders(res: ServerResponse): void {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`${text}\n`);
}

/** Page files as last read, shared by every answer until the file changes. Kept by true path, since a disk may take many spellings of one name. */
export const keptFiles = new Map<string, { mtimeMs: number; size: number; body: Buffer }>();
/** Far more than OpenArena serves. */
const MAX_KEPT_FILES = 1000;

function sendFile(res: ServerResponse, file: string): void {
  res.writeHead(200, { 'Content-Type': contentType(file), 'Cache-Control': 'no-cache' });
  const { mtimeMs, size } = statSync(file);
  const path = realpathSync.native(file);
  let kept = keptFiles.get(path);
  if (kept?.mtimeMs !== mtimeMs || kept.size !== size) {
    kept = { mtimeMs, size, body: readStatic(file) };
    if (keptFiles.size >= MAX_KEPT_FILES) keptFiles.clear();
    keptFiles.set(path, kept);
  }
  res.end(kept.body);
}

/**
 * Team names for screens, by team number: the registered name, else the
 * short name. Read from a `teams` slice when one exists, as either
 * `{ byNumber: Record<number, Team> }` or `Record<number, Team>`. Names only:
 * never notes, places, or pronunciations.
 */
export function publicTeams(state: OpenArenaState): Record<string, string> {
  const slice = (state as unknown as { teams?: unknown }).teams;
  if (!slice || typeof slice !== 'object') return {};
  const byNumber = 'byNumber' in slice && slice.byNumber && typeof slice.byNumber === 'object' ? (slice.byNumber as Record<string, unknown>) : (slice as Record<string, unknown>);
  const out: Record<string, string> = {};
  for (const [number, team] of Object.entries(byNumber)) {
    if (!team || typeof team !== 'object') continue;
    const t = team as { displayName?: unknown; shortName?: unknown };
    const name = typeof t.displayName === 'string' && t.displayName ? t.displayName : typeof t.shortName === 'string' ? t.shortName : '';
    if (name) out[number] = name;
  }
  return out;
}

/**
 * Committed results with each side's points by part (each period, then
 * penalty), worked out from the committed breakdown with the event's pack.
 * Totals only, as screens show them: never a station, a tablet, a value, or
 * a team whose disqualification a correction took back.
 * A result with no breakdown (copied from a field system) gets no parts.
 * Each one is worked out once and kept: the autopilot asks for all of them every second.
 */
export function publicResults(results: Record<string, MatchResult>, pack: SeasonPack | null | undefined, playoffs?: OpenArenaState['playoffs']): Record<string, MatchResult> {
  const out: Record<string, MatchResult> = {};
  for (const [k, result] of Object.entries(results)) {
    let kept = keptResults.get(result);
    if (kept?.key !== k || kept.pack !== pack || kept.playoffs !== playoffs) {
      kept = { key: k, pack, playoffs, shown: shownResult(k, result, pack, playoffs) };
      keptResults.set(result, kept);
    }
    out[k] = kept.shown;
  }
  return out;
}
/** A card, or its event, as anyone may read it: with a rule's code, and never with the head referee's own words. */
function publicCard<T extends object>(card: T): T {
  if (!('rule' in card) || isRuleCode(card.rule, BUILTIN_PACKS)) return card;
  const { rule: _rule, ...rest } = card;
  return rest as T;
}

const keptResults = new WeakMap<MatchResult, { key: string; pack: SeasonPack | null | undefined; playoffs: OpenArenaState['playoffs'] | undefined; shown: MatchResult }>();

function shownResult(k: string, { wasThere: _wasThere, ...full }: MatchResult, pack: SeasonPack | null | undefined, playoffs: OpenArenaState['playoffs'] | undefined): MatchResult {
  const r = full.cards ? { ...full, cards: full.cards.map(publicCard) } : full;
  if (!pack || Object.keys(r.breakdown?.sides ?? {}).length === 0) return publicResult(playoffs, r);
  const scores = computeSideScores(pack, r.sides.map((s) => s.id), r.breakdown);
  const zero = zeroedSides(playoffs, k, r);
  const withParts = r.sides.map((s) => {
    if (!scores[s.id]) return s;
    const points = cardPoints(pack, scores[s.id]!.contributions);
    return { ...s, parts: scores[s.id]!.parts, cardPoints: zero.includes(s.id) ? points.map(() => 0) : points };
  });
  return publicResult(playoffs, { ...r, sides: withParts });
}

/**
 * State a viewer may see: no scorer entries, corrections, or robot state. Live scores are side totals of matches not
 * posted yet, the last ones shown before the commit. A committed result, and the rankings and bracket it changes, wait until the desk posts it; `unposted` shows them.
 */
export function publicState(full: OpenArenaState, live: Record<string, LiveSides> = {}, pack: SeasonPack | null = null, unposted = false) {
  const state = unposted ? full : withoutUnposted(full, pack);
  const settings = state.event.settings;
  const pits = publicPits(state);
  const cards = publicCards(state);
  const waiting = unpostedMatches(full);
  const openLive: Record<string, LiveSides> = {};
  const moves = rankMoves(state, pack);
  for (const [k, sides] of Object.entries(live)) {
    const s = state.matches.byKey[k]?.state;
    if (s === 'running' || s === 'scoring' || s === 'underReview' || waiting.has(k)) openLive[k] = sides.map((x) => ({ id: x.id, score: x.score, ...(x.pieces !== undefined ? { pieces: x.pieces } : {}) }));
  }
  return {
    meta: { stream: state.meta.stream, lastSeq: state.meta.lastSeq, eventKey: state.meta.eventKey, program: state.meta.program },
    mode: state.mode,
    matches: state.matches,
    results: publicResults(state.scoring.results, pack, state.playoffs),
    // `column`: what the teams are ranked by. Another system's standings have ranking points.
    rankings: { ...state.rankings, ...(moves ? { moves } : {}), ...(pack && state.mode.fieldMode === 'allInOne' ? { column: screenRanking(pack.ranking) } : {}) },
    alerts: state.alerts,
    event: state.event.settings
      ? { name: state.event.settings.name, shortName: state.event.settings.shortName, programId: state.event.settings.programId, seasonPackId: state.event.settings.seasonPackId, timeZone: state.event.settings.timeZone, fields: state.event.settings.fields, ...(state.event.rulesSeq ? { rulesSeq: state.event.rulesSeq } : {}) }
      : null,
    // Team numbers and team names only.
    teams: publicTeams(state),
    // Screen settings the host chose. The software credit is on unless the host turned it off; the event theme is Iris unless the host picked Graphite.
    display: { credit: settings?.groundworkCredit !== false, theme: settings?.eventTheme === 'graphite' ? ('graphite' as const) : ('iris' as const) },
    // How long results stay up and when a loaded match takes the screen, the same for every screen.
    // The crowd features that are on are public too. The names and groups of the screens are not in it.
    screens: { ...screenTimes(state), crowd: { ...crowdView(settings?.crowd, { teams: Object.keys(publicTeams(state)).length, ranked: state.rankings.standings?.rows.length ?? 0 }), best: bestNow(state, full, pack) } },
    live: openLive,
    // Alliances and the bracket: alliance and team numbers only.
    playoffs: publicPlayoffs(state, pack),
    // Each team's area and pit label, only while the host has the pit list on. Absent otherwise.
    ...(pits ? { pits } : {}),
    // The yellow cards posted results left. Absent without a crew.
    ...(cards ? { cards } : {}),
  };
}

/** Best of the day of the newest posted result, while its feature is on. Kept until a match or a result changes. */
let lastBest: { of: unknown[]; best: BestOfDay | null } | null = null;
function bestNow(state: OpenArenaState, full: OpenArenaState, pack: SeasonPack | null): BestOfDay | null {
  if (!pack || state.mode.fieldMode !== 'allInOne' || !crowdOn(readCrowd(state.event.settings?.crowd), 'bestOfDay')) return null;
  // The state without the unposted results is a new one each time, so the full one says what changed.
  const of = [full.scoring, full.matches, full.event, pack, state === full];
  if (lastBest?.of.every((x, i) => x === of[i])) return lastBest.best;
  const last = Object.values(state.matches.byKey).reduce<{ postedSeq?: number; postedAt?: string | null } | null>((a, r) => ((r.postedSeq ?? 0) > (a?.postedSeq ?? 0) ? r : a), null);
  const at = Date.parse(last?.postedAt ?? '');
  const best = Number.isFinite(at) ? bestOfDay(state, pack, eventDay(at, state.event.settings?.timeZone)) : null;
  lastBest = { of, best };
  return best;
}

/** Public state with what is only true now: a planned break, a fun match that is near, and what the desk chose for the screens. */
export function withNow(shown: ReturnType<typeof publicState>, pause: ScreenBreak | null, live: CrowdLive | null, fun: ScreenFun | null = null) {
  const { crowd } = shown.screens;
  const on = live ? { ...crowd.on, ...Object.fromEntries(live.off.map((id) => [id, false])) } : crowd.on;
  return { ...shown, screens: { ...shown.screens, crowd: { ...crowd, ...live, on }, ...(pause ? { break: pause } : {}), ...(fun ? { fun } : {}) } };
}

/**
 * A public event as viewers get it. The reason for a correction, a send back,
 * or a mode switch is somebody's own words and may name a person, so it stays in the log
 * and off the feed. The same for a rule the head referee typed. The scorer tablets get a send back's reason from their own route.
 */
export function forViewers(e: AnyEnvelope, playoffs?: OpenArenaState['playoffs']): AnyEnvelope {
  if (e.type === 'card.issued') return { ...e, data: publicCard(e.data) };
  if (e.type === 'score.final' || e.type === 'score.corrected') {
    const { pack } = e.data as { pack?: Partial<CommitPack> };
    if (pack?.cards) e = { ...e, data: { ...e.data, pack: { ...pack, cards: pack.cards.map(publicCard) } } } as unknown as AnyEnvelope;
    e = withoutPlayed(e, playoffs);
  }
  if (e.type !== 'score.corrected' && e.type !== 'score.review.decided' && e.type !== 'event.mode.set') return e;
  if (!('reason' in (e.data as object))) return e;
  const { reason: _reason, ...data } = e.data as unknown as Record<string, unknown>;
  return { ...e, data } as unknown as AnyEnvelope;
}

/** A result event with 0 for a disqualified playoff alliance, and never the score it had. */
function withoutPlayed(e: AnyEnvelope, playoffs?: OpenArenaState['playoffs']): AnyEnvelope {
  const data = e.data as unknown as ScoreFinal;
  const { playedScores, ...pack } = (data.pack ?? {}) as Partial<CommitPack>;
  const zero = zeroedSides(playoffs, data.matchKey, { sides: data.sides.map((s) => ({ ...s, disqualified: pack.dq?.[s.id] ?? [] })), ...(pack.cards ? { cards: pack.cards } : {}), ...(playedScores ? { playedScores } : {}) });
  if (zero.length === 0) return playedScores ? ({ ...e, data: { ...data, pack } } as unknown as AnyEnvelope) : e;
  const without = <T,>(by: Record<string, T> | undefined) => Object.fromEntries(Object.entries(by ?? {}).filter(([id]) => !zero.includes(id)));
  const sides = data.sides.map((s) => (zero.includes(s.id) ? { ...s, score: 0 } : s));
  const { breakdown: _breakdown, ...rest } = pack;
  return { ...e, data: { ...data, sides, ...(data.result ? { result: resultFlag(Object.fromEntries(sides.map((s) => [s.id, s]))) } : {}), pack: { ...rest, aggregates: without(pack.aggregates), rp: without(pack.rp) } } } as unknown as AnyEnvelope;
}

/**
 * How the last posted qualification match moved its teams: the rank each of them had without it. A team with no match
 * before it had no rank to move from. Kept until a result changes.
 */
let lastMoves: { results: unknown; matchKey: string; pack: SeasonPack; moves: { matchKey: string; before: Record<string, number> } } | null = null;
export function rankMoves(state: OpenArenaState, pack: SeasonPack | null): { matchKey: string; before: Record<string, number> } | null {
  if (!pack || !state.rankings.standings || state.mode.fieldMode !== 'allInOne') return null;
  let last: OpenArenaState['matches']['byKey'][string] | null = null;
  for (const r of Object.values(state.matches.byKey)) if (r.postedSeq !== undefined && (last?.postedSeq ?? 0) < r.postedSeq) last = r;
  const matchKey = last?.match.matchKey;
  if (!last || !matchKey || last.match.level !== 'qualification' || !state.scoring.results[matchKey]) return null;
  if (lastMoves && lastMoves.results === state.scoring.results && lastMoves.matchKey === matchKey && lastMoves.pack === pack) return lastMoves.moves;
  const { [matchKey]: _last, ...results } = state.scoring.results;
  const rows = qualificationStandings(state, results, pack, state.event.settings?.eventKey ?? state.meta.eventKey ?? '').rows;
  const mine = new Set(last.match.sides.flatMap((s) => s.teams));
  const moves = { matchKey, before: Object.fromEntries(rows.filter((r) => mine.has(r.team) && r.matchesCounted > 0).map((r) => [r.team, r.rank])) };
  lastMoves = { results: state.scoring.results, matchKey, pack, moves };
  return moves;
}

/**
 * True for a public event that would give away a committed result the desk has not posted, so viewers do not get it
 * yet. Screens load the public state again when it is posted, and from then on the feed has the event. Every rankings
 * event waits with a qualification match, since it may count that match. A bracket match that is off the schedule again
 * waits with a playoff match: a correction may have taken it off, and it says what was committed first.
 */
export function heldFromViewers(e: AnyEnvelope, state: OpenArenaState): boolean {
  if (!HELD_TYPES.has(e.type)) return false;
  const waiting = unpostedMatches(state);
  if (waiting.size === 0) return false;
  if (e.type === 'rankings.updated') return [...waiting].some((k) => state.matches.byKey[k]!.match.level === 'qualification');
  const matchKey = (e.data as { matchKey?: string }).matchKey ?? '';
  const offSchedule = e.type === 'playoff.match.dropped' || (e.type === 'match.scheduled' && 'seriesId' in e.data && !state.matches.byKey[matchKey]);
  if (offSchedule) return [...waiting].some((k) => state.playoffs?.bracket.matchSeries[k]);
  if (e.type === 'match.scheduled') return unpostedPlayoffMatches(state, waiting).has(matchKey);
  return waiting.has(matchKey);
}
const HELD_TYPES = new Set(['score.final', 'score.corrected', 'rankings.updated', 'playoff.bracket.advanced', 'playoff.match.dropped', 'match.scheduled']);

/** Whether two values from the state are the same. Parts an event did not touch are the same object, so this is quick. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * Whether each private event changed what public state shows, so screens must load it again. Worked out from the state
 * before and after it, never from its type, so a new type cannot be forgotten. Shared by every server of this core.
 */
const changedPublic = new WeakMap<AnyEnvelope, boolean>();

/** Everything a page may be shown of a state: what screens get, and the desk's preview of a result that waits. Without the live scores, which are events of their own, and the seq, which every event moves. */
function shownOf(state: OpenArenaState, pack: SeasonPack | null): unknown {
  const view = (unposted: boolean) => {
    const { meta, ...shown } = publicState(state, {}, pack, unposted);
    return { ...shown, meta: { ...meta, lastSeq: 0 } };
  };
  return [view(false), unpostedMatches(state).size > 0 ? view(true) : null];
}

/** Public events after `afterSeq`. Resume points count every event in the stream, public or not. */
function feed(bus: EventBus, state: OpenArenaState, stream: string, afterSeq: number): { ok: true; events: AnyEnvelope[] } | { ok: false; reason: string } {
  const r = bus.since(stream, afterSeq);
  if (!r.ok) return { ok: false, reason: r.reason };
  return { ok: true, events: r.events.filter((e) => e.visibility === 'public' && !heldFromViewers(e, state)).map((e) => forViewers(e, state.playoffs)) };
}

/** The result a post lets out, sent with it, so a screen shows the final score from the message. Undefined for any other event, and for one that cannot be worked out: the state has it. */
function postedResult(e: AnyEnvelope, state: OpenArenaState, pack: SeasonPack | null): MatchResult | undefined {
  if (e.type !== 'match.posted') return undefined;
  const { matchKey } = e.data as { matchKey: string };
  const result = state.matches.byKey[matchKey]?.state === 'posted' ? state.scoring.results[matchKey] : undefined;
  try {
    return result && publicResults({ [matchKey]: result }, pack, state.playoffs)[matchKey];
  } catch {
    return undefined;
  }
}

/** What each field has on it, for the beat. A screen that has something else missed a message, and loads the state again. */
export function fieldsNow(state: OpenArenaState): Array<{ fieldId: string; matchKey: string | null; state: string | null; startedAt: string | null }> {
  return Object.entries(state.matches.onField).map(([fieldId, matchKey]) => {
    const r = matchKey === null ? undefined : state.matches.byKey[matchKey];
    return { fieldId, matchKey, state: r?.state ?? null, startedAt: r?.startedAt ?? null };
  });
}

/** Each event's text as viewers get it, made once and shared by every link. */
const viewerTexts = new WeakMap<AnyEnvelope, string>();
function viewerText(e: AnyEnvelope, state: OpenArenaState, pack: SeasonPack | null): string {
  let text = viewerTexts.get(e);
  if (text === undefined) {
    const result = postedResult(e, state, pack);
    text = JSON.stringify({ ...forViewers(e, state.playoffs), ...(result ? { result } : {}) });
    viewerTexts.set(e, text);
  }
  return text;
}

/** Lets `burst` through at once, then `perSecond`. */
class Allowance {
  #left: number;
  #at = performance.now();
  constructor(
    readonly burst: number,
    readonly perSecond: number,
  ) {
    this.#left = burst;
  }
  #refill(): void {
    const at = performance.now();
    this.#left = Math.min(this.burst, this.#left + ((at - this.#at) / 1000) * this.perSecond);
    this.#at = at;
  }
  take(): boolean {
    this.#refill();
    if (this.#left < 1) return false;
    this.#left -= 1;
    return true;
  }
  full(): boolean {
    this.#refill();
    return this.#left >= this.burst;
  }
}

function sameHost(origin: string, host: string): boolean {
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

const LOOPBACK_NAMES = ['localhost', '127.0.0.1', '[::1]'];

/**
 * True when the Host header names the address this socket is bound to. A web
 * page whose own name resolves to this computer (DNS rebinding) sends its own
 * name as the Host, so it is refused before any route answers. The server on
 * this computer also answers to localhost and the loopback addresses on any
 * port, so the UI's dev server can proxy to it; a LAN server answers only to
 * its own address and port.
 */
export function hostAllowed(host: string | undefined, localAddress: string | undefined, localPort: number | undefined, tls: boolean): boolean {
  if (!host || !localAddress) return false;
  let u: URL;
  try {
    u = new URL(`${tls ? 'https' : 'http'}://${host}`);
  } catch {
    return false;
  }
  if (u.username || u.password || u.pathname !== '/' || u.search || u.hash) return false;
  const local = localAddress.replace(/^::ffff:/, '');
  const own = local.includes(':') ? `[${local}]` : local;
  if (u.hostname === own && Number(u.port || (tls ? 443 : 80)) === localPort) return true;
  return !tls && isLoopback(localAddress) && LOOPBACK_NAMES.includes(u.hostname);
}

const WRONG_HOST = "OpenArena answers only at this computer's own address. Open it by that address, not by another name.";

export function createOpenArenaServer(deps: ServerDeps): Server {
  const now = deps.now ?? (() => new Date());
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, autoPong: false });
  const feedReads = new Allowance(FEED_READS_PER_S, FEED_READS_PER_S);
  const addresses = new Map<string, { open: number; opens: Allowance; reads: Allowance; awayUntil: number; timesAway: number; connections: number; stops: Allowance }>();
  const waiting = new WeakMap<object, number>();
  let feedsOpen = 0;
  /** The state as of the last event, and what it showed once that was needed. */
  let before: { state: OpenArenaState; shown?: unknown } = { state: deps.getState() };
  let publicBody: { state: OpenArenaState; lastSeq: number; pack: SeasonPack | null; pause: string; body: Buffer } | null = null;

  // Before any link hears of the event.
  const stopWatching = deps.bus.subscribe((e) => {
    const last = before;
    before = { state: deps.getState() };
    if (e.visibility === 'public' || changedPublic.has(e)) return;
    const { state } = before;
    if ((Object.keys(state) as Array<keyof OpenArenaState>).every((k) => k === 'meta' || state[k] === last.state[k])) {
      before.shown = last.shown;
      changedPublic.set(e, false);
      return;
    }
    const pack = deps.getPack?.() ?? null;
    before.shown = shownOf(state, pack);
    changedPublic.set(e, !same(last.shown ?? shownOf(last.state, pack), before.shown));
  });
  /** Whether a page must load the state again for an event it is not sent. Tablets also show settings that are not in public state. */
  const needsReload = (e: AnyEnvelope): boolean => e.type === 'desk.event.set' || changedPublic.get(e) === true;

  const listener = (req: IncomingMessage, res: ServerResponse) => {
    try {
      handle(req, res);
    } catch {
      if (!res.headersSent) sendText(res, 500, 'OpenArena hit an error answering this request. Try again.');
      else res.end();
    }
  };
  // Every request comes to the listener, so none gets past the limits: it refuses a missing Host itself.
  const server: Server = deps.tls
    ? (createTlsServer({ cert: deps.tls.cert, key: deps.tls.key, requireHostHeader: false }, listener) as unknown as Server)
    : createServer({ requireHostHeader: false }, listener);
  server.on('checkExpectation', listener);
  server.maxHeadersCount = MAX_HEADERS;

  const mark = deps.simulation ? { simulation: true } : {};
  const breakNow = (): ScreenBreak | null => deps.getBreak?.() ?? null;
  const funNow = (): ScreenFun | null => deps.getFun?.() ?? null;
  /** Public state with what depends on the time now. */
  const publicNow = (unposted = false) => {
    const shown = publicState(deps.getState(), deps.getLive?.() ?? {}, deps.getPack?.() ?? null, unposted);
    return { ...withNow(shown, breakNow(), deps.crowd?.live() ?? null, funNow()), ...mark };
  };
  /** Public state as sent. Every screen asks after each event, so it is worked out once per event and shared. */
  function publicStateBody(): Buffer {
    const state = deps.getState();
    const pack = deps.getPack?.() ?? null;
    const pause = JSON.stringify([breakNow(), funNow(), deps.crowd?.live()]);
    if (publicBody?.state !== state || publicBody.lastSeq !== state.meta.lastSeq || publicBody.pack !== pack || publicBody.pause !== pause) {
      publicBody = { state, lastSeq: state.meta.lastSeq, pack, pause, body: Buffer.from(JSON.stringify(publicNow())) };
    }
    return publicBody.body;
  }

  /** The desk or an Official by session, or this computer, which reads the full state from /api/state anyway. */
  function seesUnposted(req: IncomingMessage): boolean {
    if (!deps.tls && isLoopback(req.socket.remoteAddress)) return true;
    return deps.actorOf?.(req).roles.some((r) => r === 'desk' || r === 'official') ?? false;
  }

  /** Stop All or the emergency banner from a second desk: never turned back for what else its address asked for. */
  function stopsFromDesk(req: IncomingMessage): boolean {
    const path = (req.url ?? '').split('?')[0]!;
    if (req.method !== 'POST' || (path !== '/api/emergency/raise' && matchRoute('POST', path)?.secondDesk?.may !== 'stop')) return false;
    return deps.secondDesk?.mayStop(req) === true;
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
    const { socket } = req;
    const ahead = waiting.get(socket) ?? 0;
    if (dropped.has(socket)) return;
    if (turnedAway(socket.remoteAddress) && !stopsFromDesk(req)) return drop(socket);
    if (ahead >= WAITING_READS) {
      turnAway(addressOf(socket.remoteAddress ?? ''));
      return drop(socket);
    }
    waiting.set(socket, ahead + 1);
    res.once('close', () => waiting.set(socket, (waiting.get(socket) ?? 1) - 1));
    // This computer is the desk and the operator UI, so it has no allowance to run out of.
    if (!isLoopback(socket.remoteAddress)) {
      // A page always says how long its request is. One sent in endless tiny parts costs far more to read than to send.
      if (req.headers['transfer-encoding'] !== undefined) return drop(socket);
      // A whole request that still waits for its answer is OpenArena's wait, not a reader that stopped reading.
      res.setTimeout(UNREAD_MS, () => {
        if (!req.complete || res.headersSent) socket.destroy();
      });
      if (!addressOf(socket.remoteAddress ?? '').reads.take() && !stopsFromDesk(req)) {
        res.setHeader('Connection', 'close');
        return sendText(res, 429, says('net.busy'));
      }
    }
    securityHeaders(res);
    if (!hostAllowed(req.headers.host, req.socket.localAddress, req.socket.localPort, Boolean(deps.tls))) return sendText(res, 403, WRONG_HOST);
    const url = new URL(req.url ?? '/', 'http://openarena.invalid');
    const path = url.pathname;
    if (frameableByDesk(path)) res.setHeader('Content-Security-Policy', CSP_FRAMEABLE);
    const method = req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET');
    const rule = matchRoute(method, path);
    if (!rule) return sendText(res, 404, 'There is nothing at this address on OpenArena.');
    // LAN endpoints (HTTPS) never answer this-computer-only routes, whoever asks.
    // Only a second desk gets in, by its own sign-in and what each route says of it.
    const away = rule.loopbackOnly && (deps.tls || !isLoopback(req.socket.remoteAddress)) ? rule.secondDesk : null;
    const refusal = (): SecondRefusal | null => away && (deps.secondDesk ? deps.secondDesk.refusal(req, away) : { status: 403, says: HERE_ONLY });
    const turnBack = ({ status, says: why, mayStop }: SecondRefusal) =>
      path.startsWith('/api/') ? sendJson(res, status, { ok: false, says: why, ...(mayStop === undefined ? {} : { mayStop }) }) : sendText(res, status, why);
    const no = refusal();
    if (no) return turnBack(no);
    const closed = deps.simulation ? simulationRefusal(rule, path) : null;
    if (closed) return sendJson(res, 409, { ok: false, says: closed });
    if (deps.api?.handles(method, path)) {
      deps.api.handle(req, res, url).catch(() => {
        if (!res.headersSent) sendText(res, 500, 'OpenArena hit an error answering this request. Try again.');
        else res.end();
      });
      return;
    }

    if (path === '/api/health') return sendJson(res, 200, { ok: true, version: deps.version, stream: deps.getStream(), lastSeq: deps.getState().meta.lastSeq });
    if (path === '/api/time') {
      const t = now();
      const moved = deps.getMoved?.() ?? {};
      return sendJson(res, 200, { now: t.getTime(), at: formatAt(t), ...(Object.keys(moved).length > 0 ? { moved } : {}) });
    }
    if (path === '/api/state') {
      // Any program on this computer may read this, so pits (locks, reasons, seed) come only from /api/pits, after a sign-in.
      // The crew's fouls, answers, and cards stay out too. The desk still reads whether there is a crew, and how it is set up.
      const { pits: _pits, crew, ...state } = deps.getState();
      // The desk page counts its clocks by the core's own time.
      res.setHeader('Date', now().toUTCString());
      const breaks = deps.crowd?.live().breaks;
      const withoutTyped = ([k, r]: [string, MatchResult]) => [k, r.cards ? { ...r, cards: r.cards.map(publicCard) } : r];
      const scoring = { ...state.scoring, results: Object.fromEntries(Object.entries(state.scoring.results).map(withoutTyped)) };
      return sendJson(res, 200, { ...state, ...(crew ? { scoring, crew: { ...emptyCrew(), setup: crew.setup } } : {}), ...(deps.getStops ? { stops: deps.getStops() } : {}), ...(breaks ? { breaks } : {}) });
    }
    if (path === '/api/public-state') {
      // The desk's preview of the screen after the post. Anyone else who asks gets what every screen gets.
      if (url.searchParams.get('unposted') === '1' && seesUnposted(req)) return sendJson(res, 200, publicNow(true));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return void res.end(publicStateBody());
    }
    if (path === '/api/public-season') return sendJson(res, 200, deps.getSeason ? deps.getSeason() : { pack: null, profile: null });
    if (path === '/api/interfaces') return sendJson(res, 200, listInterfaces());
    if (path === '/api/robot') {
      if (!deps.robot) return sendJson(res, 404, { ok: false, says: 'Robot control is not part of this build.' });
      return sendJson(res, 200, deps.robot.view());
    }
    if (method === 'POST' && path.startsWith('/api/robot/')) return void robotAction(req, res, path.slice('/api/robot/'.length), (body) => (away?.may === 'yes' && body.value !== 'off' ? MAIN_ONLY : refusal()));
    if (path === '/api/feed') {
      const stream = url.searchParams.get('stream') ?? deps.getStream();
      const afterSeq = Number.parseInt(url.searchParams.get('afterSeq') ?? '0', 10);
      if (!Number.isFinite(afterSeq) || afterSeq < 0) return sendJson(res, 400, { ok: false, says: 'afterSeq must be a whole number of 0 or more.' });
      if (feedsOpen >= FEED_READS_OPEN || !feedReads.take()) return sendJson(res, 429, { ok: false, says: says('net.busy') });
      feedsOpen += 1;
      res.once('close', () => (feedsOpen -= 1));
      return sendJson(res, 200, feed(deps.bus, deps.getState(), stream, afterSeq));
    }
    if (path === '/ws') return sendText(res, 426, 'This address is for live updates. Screens connect to it on their own.');

    if (path === '/') return serveFrom(res, deps.surfacesDir, '/front/', says('surface.noEvent'));
    if (path.startsWith('/s/')) {
      const rest = path.slice('/s/'.length);
      if (rest.startsWith('_')) return sendText(res, 404, 'There is nothing at this address on OpenArena.');
      return serveFrom(res, deps.surfacesDir, `/${rest}`);
    }
    if (path === '/app' || path.startsWith('/app/')) {
      if (path === '/app') {
        res.writeHead(302, { Location: '/app/' });
        return void res.end();
      }
      const rest = path.slice('/app/'.length);
      // The operator UI is a single page: unknown paths without an extension get index.html.
      const target = rest === '' || !rest.split('/').pop()!.includes('.') ? '/index.html' : `/${rest}`;
      return serveFrom(res, deps.uiDir, target, 'The operator UI is not built yet. Run npm run build.');
    }
    return sendText(res, 404, 'There is nothing at this address on OpenArena.');
  }

  async function robotAction(req: IncomingMessage, res: ServerResponse, action: string, refusal: (body: Record<string, unknown>) => SecondRefusal | null): Promise<void> {
    if (!deps.robot) return sendJson(res, 404, { ok: false, says: 'Robot control is not part of this build.' });
    // A page from another site may not post here: JSON only, and the same origin when the browser says one.
    const origin = req.headers.origin;
    if ((origin !== undefined && !(req.headers.host !== undefined && sameHost(origin, req.headers.host))) || !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
      return sendJson(res, 403, { ok: false, says: 'Robot actions come only from the OpenArena operator UI on this computer.' });
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_POST_BYTES) return sendJson(res, 413, { ok: false, says: 'That request is too large.' });
      chunks.push(chunk);
    }
    let body: unknown;
    try {
      body = chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return sendJson(res, 400, { ok: false, says: 'That request is not valid JSON.' });
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return sendJson(res, 400, { ok: false, says: 'That request is not a JSON object.' });
    // Asked again with all of it here: the main desk may have ended the sign-in meanwhile.
    const no = refusal(body as Record<string, unknown>);
    if (no) return sendJson(res, no.status, { ok: false, says: no.says });
    const actor = deps.actorOf ? deps.actorOf(req) : { roles: [], label: 'loopback' };
    try {
      const r = await deps.robot.act(action, body as Record<string, unknown>, actor);
      if (r.ok) return sendJson(res, 200, r);
      return sendJson(res, r.status, { ok: false, says: r.says, ...(r.signIn ? { signIn: r.signIn } : {}) });
    } catch {
      return sendJson(res, 500, { ok: false, says: 'OpenArena hit an error on that robot action. Press Stop All if a robot is moving, then send the maintainers this event\'s logs folder.' });
    }
  }

  function serveFrom(res: ServerResponse, root: string | null, urlPath: string, missing = 'There is nothing at this address on OpenArena.'): void {
    if (!root) return sendText(res, 404, missing);
    const file = resolveInside(root, urlPath);
    if (!file) return sendText(res, 404, missing);
    sendFile(res, file);
  }

  const turnedAway = (address = '') => !isLoopback(address) && (addresses.get(address)?.awayUntil ?? 0) > performance.now();
  /** A second desk is at this address, so its connections are read up to the first request that is no stop. */
  const stopsComeFrom = (address = '') => deps.tls !== undefined && deps.secondDesk?.usedFrom(address) === true;
  function turnAway(from: ReturnType<typeof addressOf>): void {
    const at = performance.now();
    if (from.awayUntil > at) return;
    if (at - from.awayUntil > FORGIVEN_MS) from.timesAway = 0;
    from.awayUntil = at + Math.min(TURNED_AWAY_MS * 2 ** from.timesAway, LONGEST_AWAY_MS);
    from.timesAway += 1;
  }

  let connections = 0;
  server.on('connection', (socket: Socket) => {
    const address = socket.remoteAddress ?? '';
    if (isLoopback(address)) return;
    const from = addressOf(address);
    if ((turnedAway(address) && !(stopsComeFrom(address) && from.stops.take())) || from.connections >= ADDRESS_CONNECTIONS || (connections >= ALL_CONNECTIONS && !deps.secondDesk?.usedFrom(address))) return void socket.destroy();
    from.connections += 1;
    connections += 1;
    socket.once('close', () => {
      from.connections -= 1;
      connections -= 1;
    });
  });
  server.on(deps.tls ? 'secureConnection' : 'connection', sip);

  /** Hands what arrives to the HTTP reader a little at a time. In one go, it would read every request of a pile before any limit could stop it. */
  function sip(socket: Socket): void {
    const [read] = socket.listeners('data') as Array<(chunk: Buffer) => void>;
    if (!read || socket.destroyed) return;
    const take = (chunk: Buffer) => {
      if (turnedAway(socket.remoteAddress) && !stopsComeFrom(socket.remoteAddress)) return drop(socket);
      for (let at = 0; at < chunk.length && !socket.destroyed; at += SIP_BYTES) {
        // The reader has enough for now: the rest waits until it goes on.
        if (socket.isPaused()) return void socket.unshift(chunk.subarray(at));
        // It became a live link, and no screen sends on one before it is answered.
        if (!socket.listeners('data').includes(take)) return void socket.destroy();
        read.call(socket, chunk.subarray(at, at + SIP_BYTES));
      }
    };
    socket.removeListener('data', read);
    socket.on('data', take);
  }

  const dropped = new WeakSet<Socket>();
  /** Closes a connection. Requests already read from it get no answer. */
  function drop(socket: Socket): void {
    dropped.add(socket);
    socket.destroy();
  }

  function addressOf(address: string) {
    let from = addresses.get(address);
    if (!from) {
      // Forget addresses with nothing open and full allowances, so the list stays small.
      if (addresses.size > ALL_LINKS) for (const [k, a] of addresses) if (a.open === 0 && a.connections === 0 && a.opens.full() && a.reads.full() && (a.awayUntil === 0 || a.awayUntil + FORGIVEN_MS < performance.now())) addresses.delete(k);
      addresses.set(address, (from = { open: 0, opens: new Allowance(NEW_LINKS, NEW_LINKS_PER_S), reads: new Allowance(READS, READS_PER_S), awayUntil: 0, timesAway: 0, connections: 0, stops: new Allowance(STOP_CONNECTIONS, STOP_CONNECTIONS_PER_S) }));
    }
    return from;
  }

  /** Takes a place for one more link from `address`, or says no. The caller gives it back with `leave`. */
  function enter(address: string): boolean {
    const from = addressOf(address);
    if (!from.opens.take() || from.open >= ADDRESS_LINKS || wss.clients.size >= ALL_LINKS) return false;
    from.open += 1;
    return true;
  }

  function leave(address: string): void {
    const from = addresses.get(address);
    if (from) from.open -= 1;
  }

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // A link that drops while it is being answered is not an error here.
    socket.on('error', () => undefined);
    // Requests end here, so what arrives next is for the link (see sip).
    socket.removeAllListeners('data');
    const refuse = (status: string) => {
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`, () => socket.destroy());
    };
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://openarena.invalid');
    } catch {
      return refuse('400 Bad Request');
    }
    const origin = req.headers.origin;
    const host = req.headers.host;
    // A page from another site may not open a feed to this one, nor a page reached by another name.
    const hostOk = hostAllowed(host, req.socket.localAddress, req.socket.localPort, Boolean(deps.tls));
    const originOk = !origin || (host !== undefined && sameHost(origin, host));
    if (url.pathname !== '/ws' || !hostOk || !originOk) {
      return refuse('403 Forbidden');
    }
    const address = req.socket.remoteAddress ?? '';
    if (turnedAway(address)) return void socket.destroy();
    // The page tries again on its own, a little later each time.
    if (!enter(address)) return refuse('503 Service Unavailable');
    socket.once('close', () => leave(address));
    wss.handleUpgrade(req, socket, head, (ws) => onSocket(ws, url, req));
  });

  function onSocket(ws: WebSocket, url: URL, req: IncomingMessage): void {
    let live = false;
    /** The oldest point this link asked to resume from and has not been answered, so repeats become one answer. */
    let asked: { stream: string; afterSeq: number } | null = null;
    /** True while missed events are going out. */
    let resending = false;
    /** True once this link had its answer for this beat. */
    let answered = false;
    let messages = 0;
    let bytes = 0;
    // The desk's projector preview is the desk looking, not a screen in the room: it is not counted.
    const preview = url.searchParams.get('preview') === '1';
    const seen = preview ? null : screenFrom(url, req.socket.remoteAddress, now());
    if (seen) {
      deps.clients?.add(ws);
      deps.screens?.set(ws, seen);
    }
    const sendText = (text: string, sent?: () => void) => {
      if (ws.readyState !== ws.OPEN) return;
      if (ws.bufferedAmount > MAX_UNREAD_BYTES) return ws.terminate();
      ws.send(text, sent);
    };
    const send = (msg: unknown) => sendText(JSON.stringify(msg));
    /** Counts what the link sends. False once it is a flood, and the link is ended. */
    const counted = (): boolean => {
      messages += 1;
      if (messages > FLOOD_MESSAGES) ws.terminate();
      return ws.readyState === ws.OPEN;
    };
    /**
     * Sends the events after `afterSeq` a few at a time, in the shared turns, each lot once the last has left. New
     * events wait for their place at the end, so a screen gets every event once and in order.
     */
    const resend = (stream: string, afterSeq: number, first: boolean, reload = false): void =>
      deps.bus.turns.add(() => {
        if (ws.readyState !== ws.OPEN) return;
        const r = stream === deps.getStream() ? deps.bus.since(stream, afterSeq, RESEND_EVENTS) : { ok: false as const, reason: 'otherStream' };
        const last = !r.ok || !r.more;
        if (last) {
          live = true;
          resending = false;
        }
        if (!r.ok) return send({ t: 'reload', reason: r.reason });
        const sent = r.events.filter((e) => e.visibility === 'public' && !heldFromViewers(e, deps.getState()));
        // A change the page is not sent may be newer than the state it loaded: it loads it again, after the last lot.
        const owes = reload || r.events.some((e) => (e.visibility === 'public' ? preview && heldFromViewers(e, deps.getState()) : needsReload(e)));
        const next = () => {
          if (!last) resend(stream, r.events.at(-1)!.seq, false, owes);
        };
        const texts = sent.map((e) => viewerText(e, deps.getState(), deps.getPack?.() ?? null));
        // The last lot goes out even when empty: a screen waits for it to know where the missed events end.
        if (texts.length === 0 && !first && !last) return next();
        sendText(`{"t":"events","stream":${JSON.stringify(stream)},${last ? '' : '"more":true,'}"events":[${texts.join(',')}]}`, next);
        if (last && owes) send({ t: 'reload', reason: 'setup' });
      });
    /** Answers the resume asked for: the first at once, repeats at most once a beat. */
    const answer = () => {
      if (!asked || resending || answered) return;
      const { stream, afterSeq } = asked;
      asked = null;
      answered = true;
      live = false;
      resending = true;
      resend(stream, afterSeq, true);
    };
    const { rewrites } = deps.bus;
    // A page from before `rewrites` loads everything when the core's start is another one, so it names that here too.
    const startedAt = deps.startedAt && (rewrites === 0 ? deps.startedAt : `${deps.startedAt}/${rewrites}`);
    send({ t: 'hello', version: deps.version, stream: deps.getStream(), lastSeq: deps.getState().meta.lastSeq, now: now().getTime(), beatMs: BEAT_MS, rewrites, ...(startedAt ? { startedAt } : {}) });
    const unsubscribe = deps.bus.subscribe((event, late) => {
      // A link counts by seq, so it would leave this one out: it loads the state again. Also one that has not asked for
      // anything yet: its hello was from before this.
      if (late) return void ((event.visibility === 'public' || needsReload(event)) && send({ t: 'reload', reason: 'late' }));
      if ((live || resending) && event.visibility === 'public' && heldFromViewers(event, deps.getState())) {
        // The desk's preview of the screen after the post shows the held result, so it loads again. A reload tells nothing of the result.
        if (preview) send({ t: 'reload', reason: 'unposted' });
      } else if (live && event.visibility === 'public') sendText(`{"t":"event","event":${viewerText(event, deps.getState(), deps.getPack?.() ?? null)}}`);
      // Setup changes and some of the desk's are private, but screens show some of what they set: ask them to reload public state. While missed events go out, the last lot does.
      else if (live && event.visibility !== 'public' && needsReload(event)) send({ t: 'reload', reason: 'setup' });
    });
    let missed = 0;
    let sentBeats = 0;
    // A message that is too large or malformed ends the link.
    ws.on('error', () => ws.terminate());
    ws.on('pong', () => {
      if (counted()) missed = 0;
    });
    ws.on('ping', (data) => {
      if (counted()) ws.pong(data);
    });
    ws.on('message', (raw) => {
      if (!counted()) return;
      missed = 0;
      let msg: { t?: unknown; stream?: unknown; afterSeq?: unknown; on?: unknown; what?: unknown; item?: unknown; turn?: unknown; from?: unknown };
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.t === 'resume') {
        const stream = typeof msg.stream === 'string' ? msg.stream : deps.getStream();
        const afterSeq = typeof msg.afterSeq === 'number' && msg.afterSeq >= 0 ? msg.afterSeq : 0;
        asked = { stream, afterSeq: asked?.stream === stream ? Math.min(asked.afterSeq, afterSeq) : afterSeq };
        answer();
      } else if (msg.t === 'sound' && typeof msg.on === 'boolean') {
        // A field timer says whether its sound can be heard, for the desk.
        if (seen?.kind === 'timer') seen.sound = msg.on;
      } else if (msg.t === 'shows' && typeof msg.what === 'string' && SHOWS.test(msg.what)) {
        // What the screen draws, for SCREENS NOW.
        if (!seen) return;
        seen.shows = msg.what;
        if (typeof msg.item === 'number' && Number.isInteger(msg.item)) seen.item = msg.item;
        else delete seen.item;
        delete seen.turn;
        delete seen.turnFrom;
        if (typeof msg.turn === 'string' && TURN.test(msg.turn) && typeof msg.from === 'number' && Number.isFinite(msg.from)) Object.assign(seen, { turn: msg.turn, turnFrom: msg.from });
        seen.showsAt = now().getTime();
      }
    });
    // A link that still has something to send gets no beat: it would only come late.
    const beat = () => {
      if (ws.bufferedAmount !== 0) return;
      send({ t: 'beat', n: (sentBeats += 1), now: now().getTime(), emergency: deps.getState().alerts.emergency, fields: fieldsNow(deps.getState()), break: breakNow(), fun: funNow(), ...(deps.crowd ? { crowd: deps.crowd.live() } : {}), ...(seen && deps.crowd ? deps.crowd.finding(seen) : {}) });
    };
    const crowdChanged = deps.crowd?.changed(beat);
    const ping = setInterval(() => {
      const read = req.socket.bytesRead;
      if (missed >= MISSED_BEATS || read - bytes > FLOOD_BYTES) return ws.terminate();
      missed += 1;
      messages = 0;
      bytes = read;
      answered = false;
      answer();
      beat();
      if (ws.readyState === ws.OPEN) ws.ping();
    }, BEAT_MS);
    ws.on('close', () => {
      deps.clients?.delete(ws);
      deps.screens?.delete(ws);
      clearInterval(ping);
      crowdChanged?.();
      unsubscribe();
    });
  }

  // Links connect again and start from the core's seq.
  deps.bus.onRenumber(() => {
    for (const client of wss.clients) client.terminate();
  });

  // A server waits for its open links before it closes, so they end first; else one screen would hold up a restart.
  const close = server.close.bind(server);
  server.close = (done) => {
    for (const client of wss.clients) client.terminate();
    wss.close();
    stopWatching();
    return close(done);
  };
  return server;
}
