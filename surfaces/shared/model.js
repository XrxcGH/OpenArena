// @ts-check
/**
 * View models for the display surfaces. Pure functions of public state, so
 * every screen agrees about what is on the field, what is next, who is
 * leading, and what to say when there is nothing to show. Tests run these in
 * Node; the surfaces only turn them into elements.
 *
 * Privacy: team numbers and team names only. Nothing here reads or shows a
 * person.
 */

import { formatClock, startMs } from './clock.js';
import { laterDay, timeText } from './event-time.js';
import {
  ARENA_WORDS,
  DQ_OUTCOME,
  ESTIMATE,
  FIELD_NOW,
  LATE,
  LINKED_STANDBY,
  NOW_PLAYING,
  REVIEW_STEPS,
  TIMES_ESTIMATED,
  TIMES_SCHEDULED,
  PRACTICE_LINE,
  RECORD_LINE,
  SAYS,
  SCHEDULED,
  byPoints,
  copiedLabel,
  dqOutcomeLine,
  lastResultLine,
  nextPeriodIn,
  nextPeriodNext,
  tiedLine,
  unofficialLabel,
  winsWord,
  wonHow,
} from './says.js';

/**
 * @typedef {{ id: string, teams: string[], surrogates?: string[], noShows?: Array<{ team: string }> }} Side
 * @typedef {{ matchKey: string, level: string, number: number, set?: number, fieldId: string, scheduledStart: string, sides: Side[], fun?: { format: string, title: string, sideNames: Record<string, string> } }} Match
 * @typedef {{ match: Match, state: string, isReplay: boolean, period: string | null, startedAt: string | null, postedAt?: string, postedSeq?: number, startedSeq?: number, since?: string, savedAt?: string, endedAt?: string, stopped?: { at: string }, goalFirst?: { side: string, by: string } }} MatchRecord
 * @typedef {{ id: string, teams: string[], score: number, rankingPoints?: Record<string, number>, parts?: Array<{ period: string, points: number }> }} SideResult
 * @typedef {{ matchKey: string, official: boolean, source: string, sides: SideResult[], result?: { winner: string | null, tie: boolean }, outcome?: { winner: string | null, tie: boolean, reason: 'disqualification' | 'tiebreak', criterion?: string }, committedAt?: string, cards?: Array<{ side: string, team: string | null, card: 'yellow' | 'red' }> }} MatchResult
 * @typedef {{ rank: number, team: string, matchesCounted: number, wins: number, losses: number, ties: number, rankingScore: number, tiebreakers?: Record<string, number> }} RankingRow
 * @typedef {{
 *   meta: { stream: string | null, lastSeq: number, eventKey: string | null, program: string | null },
 *   mode: { fieldMode: 'linked' | 'allInOne' | null, fieldSystem: string | null, official: boolean },
 *   matches: { byKey: Record<string, MatchRecord>, order: string[], onField: Record<string, string | null>, starts?: Record<string, number> },
 *   results: Record<string, MatchResult>,
 *   rankings: { standings: { asOfMatch: string | null, official: boolean, rows: RankingRow[] } | null, moves?: { matchKey: string, before: Record<string, number> }, column?: { id: string, word: string, decimals: number } },
 *   alerts: { emergency: { kind: string, message: string } | null, statusCard: { kind: string, message: string, returnAt: string | null, fieldId?: string | null } | null },
 *   screens?: { resultSec: number, leadSec: number | null, results: Array<{ matchKey: string, from: number | null, until: number | null, strip?: number }>, again: Array<{ matchKey: string, until: number }>, untilNext?: true, crowd?: CrowdScreens, heldAt?: number, break?: { kind: string, title: string, from: number, to: number } | null, fun?: { title: string, from: number, to: number, notNow?: true } | null },
 *   simulation?: boolean,
 *   teams?: Record<string, string>,
 *   event?: { name: string, shortName?: string, timeZone?: string, fields?: unknown, rulesSeq?: number } | null,
 *   display?: { credit?: boolean, theme?: 'iris' | 'graphite' },
 *   live?: LiveScores,
 *   playoffs?: any,
 *   cards?: { teams: Record<string, 'yellow'>, alliances: Record<string, 'yellow'> },
 *   pits?: { byTeam: Record<string, { area: string, pit: string }> },
 * }} PublicState
 * @typedef {{ item: import('./screen-order.js').CrowdItem | null, match: string | null, running: string | null, off: string[], ceremony?: { starts: number }, auto?: import('./screen-order.js').CrowdAuto, breaks?: Array<{ from: number, to: number }> }} CrowdLive What the desk and the autopilot chose just now. It comes with each beat.
 * @typedef {{ on: Record<string, boolean>, set: string[], sec: Record<string, number>, rest: Record<string, number>, thanks: Array<{ id: string, title: string, line: string }>, minutesLate: boolean, teamTimes: boolean, best?: import('./crowd.js').BestOfDay | null } & Partial<CrowdLive>} CrowdScreens
 *   The crowd features (packages/domain/src/crowd.ts). `set`: the ones somebody set a switch for; the others look as they always did.
 * @typedef {{ id: string, label: string }} SideLabel
 * @typedef {Record<string, Array<{ id: string, score: number, pieces?: number }>>} LiveScores
 */

/** Words for match levels, for titles such as "Qualification 12". */
const LEVEL_WORDS = /** @type {Record<string, string>} */ ({
  practice: 'Practice',
  qualification: 'Qualification',
  playoff: 'Playoff',
  final: 'Final',
  test: 'Test',
  scrimmage: 'Scrimmage',
});

/** Short forms for chips and tight rows, such as "Q12". */
const LEVEL_SHORT = /** @type {Record<string, string>} */ ({
  practice: 'P',
  qualification: 'Q',
  playoff: 'M',
  final: 'F',
  test: 'T',
  scrimmage: 'S',
});

/** A side's word, from the program's side labels or its id ("red" reads "Red"). @param {string} id @param {SideLabel[]} [labels] */
export function sideLabel(id, labels = []) {
  const found = labels.find((s) => s.id === id);
  if (found) return found.label;
  return id.charAt(0).toUpperCase() + id.slice(1);
}

/** A station's words, such as "Red 1" for red1. @param {string} station @param {SideLabel[]} [labels] */
export function stationLabel(station, labels = []) {
  const m = /^(.*?)(\d+)$/.exec(station);
  if (!m) return sideLabel(station, labels);
  return `${sideLabel(m[1] ?? '', labels)} ${m[2]}`;
}

/** A practice match: never ranked, never an official result. @param {{ level: string }} match */
export function isPractice(match) {
  return match.level === 'practice';
}

/** A bracket match by its set: "Playoff match 3", then "(tie replay)" from the second attempt on. The domain's matchName says the same. @param {string} word @param {number} set @param {number} attempt */
function bracketName(word, set, attempt) {
  if (attempt <= 1) return `${word} ${set}`;
  return attempt === 2 ? `${word} ${set} (tie replay)` : `${word} ${set} (tie replay ${attempt - 1})`;
}

/** Finals after this one are overtime matches, as in the domain's match.ts. */
const LAST_FINAL = 3;

/** "Qualification 12", "Playoff match 3", or "Final 1". @param {Match} match */
export function matchTitle(match) {
  if (match.fun) return match.fun.title;
  const word = LEVEL_WORDS[match.level] ?? 'Match';
  if (match.set !== undefined && match.level === 'playoff') return bracketName('Playoff match', match.set, match.number);
  if (match.set !== undefined && match.level === 'final') return match.set > LAST_FINAL ? bracketName('Overtime', match.set - LAST_FINAL, match.number) : bracketName('Final', match.set, match.number);
  return match.set !== undefined ? `${word} ${match.set}-${match.number}` : `${word} ${match.number}`;
}

/** A fun match with robots: a practice match with a name of its own. It never counts, and no list of matches has it. @param {{ fun?: object }} match */
export function isFun(match) {
  return match.fun !== undefined;
}

/** "Q12", "M3", "F1", "M3 replay". A practice match stays "Practice 3", so it never reads as a scheduled match. @param {Match} match */
export function matchShort(match) {
  if (match.level === 'practice') return matchTitle(match);
  const letter = LEVEL_SHORT[match.level] ?? '';
  if (match.set !== undefined && (match.level === 'playoff' || match.level === 'final')) {
    const n = match.number;
    const short = match.level === 'final' && match.set > LAST_FINAL ? `OT${match.set - LAST_FINAL}` : `${letter}${match.set}`;
    return n <= 1 ? short : n === 2 ? `${short} replay` : `${short} replay ${n - 1}`;
  }
  return match.set !== undefined ? `${letter}${match.set}-${match.number}` : `${letter}${match.number}`;
}

/** A team's name, or an empty string. Names only; never anything about a person. @param {PublicState} state @param {string} team */
export function teamName(state, team) {
  return state.teams?.[team] ?? '';
}

/**
 * A field's words from the event ("Field 1" or the name the host gave it).
 * @param {PublicState} state
 * @param {string} fieldId
 */
export function fieldLabel(state, fieldId) {
  const fields = Array.isArray(state.event?.fields) ? /** @type {Array<{ fieldId?: unknown, label?: unknown }>} */ (state.event.fields) : [];
  const found = fields.find((f) => f && f.fieldId === fieldId);
  return typeof found?.label === 'string' && found.label ? found.label : `Field ${fieldId}`;
}

/**
 * The match a screen should show: the one on its field, or the first field's.
 * @param {PublicState} state
 * @param {string | null} [fieldId]
 * @returns {MatchRecord | null}
 */
export function matchOnField(state, fieldId) {
  const onField = state.matches.onField;
  const key = fieldId ? onField[fieldId] : Object.values(onField).find(Boolean);
  return key ? state.matches.byKey[key] ?? null : null;
}

/** States in which a match has not started yet and can still be played. */
const UPCOMING = new Set(['scheduled', 'loaded', 'replayPending']);

/**
 * Matches not yet played, in published order. A match on the field comes first.
 * @param {PublicState} state
 * @param {string | null} [fieldId]
 * @returns {MatchRecord[]}
 */
export function upcomingMatches(state, fieldId) {
  const out = [];
  for (const key of state.matches.order) {
    const r = state.matches.byKey[key];
    if (!r || !UPCOMING.has(r.state) || isFun(r.match)) continue;
    if (fieldId && r.match.fieldId !== fieldId) continue;
    out.push(r);
  }
  // A loaded match is next whatever its published position.
  return out.sort((a, b) => Number(b.state === 'loaded') - Number(a.state === 'loaded'));
}

/** The bracket has its champion and nothing is left to play. @param {PublicState} state */
export function allPlayed(state) {
  return typeof state.playoffs?.bracket?.champion === 'number' && upcomingMatches(state).length === 0;
}

/** Middle value; the mean of the middle two for an even count. @param {number[]} values */
export function median(values) {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] ?? NaN : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
}

/** Cycle limits for the pace of play: shorter or longer cycles are not real cycles. */
export const PACE = { minCycleSec: 90, maxCycleSec: 20 * 60, longestCycleSec: 45 * 60, cycles: 8 };

/** The longest gap between two starts that is a cycle: more than usual when the schedule itself plans long ones. @param {MatchRecord[]} records */
function cycleLimitSec(records) {
  const planned = records.map((r) => Date.parse(r.match.scheduledStart)).filter(Number.isFinite).sort((a, b) => a - b);
  const usual = median(planned.slice(1).map((t, i) => (t - (planned[i] ?? t)) / 1000)) || 0;
  return Math.max(PACE.maxCycleSec, Math.min(PACE.longestCycleSec, usual * 1.5));
}

/**
 * The pace of play: the median of the last 8 real start-to-start cycles, in
 * seconds, or null before there are any.
 * @param {PublicState} state
 * @param {string | null} [fieldId]
 * @param {(r: MatchRecord) => boolean} [only]
 */
export function cycleSeconds(state, fieldId, only = () => true) {
  const records = Object.values(state.matches.byKey).filter((r) => (!fieldId || r.match.fieldId === fieldId) && only(r));
  const limit = cycleLimitSec(records);
  const starts = records
    .filter((r) => r.startedAt)
    .map((r) => Date.parse(/** @type {string} */ (r.startedAt)))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const cycles = [];
  for (let i = 1; i < starts.length; i += 1) {
    const sec = ((starts[i] ?? 0) - (starts[i - 1] ?? 0)) / 1000;
    if (sec >= PACE.minCycleSec && sec <= limit) cycles.push(sec);
  }
  const recent = cycles.slice(-PACE.cycles);
  return recent.length ? median(recent) : null;
}

/**
 * Start times for upcoming matches. With a pace of play the times are
 * estimates from the last start; never earlier than now or the published
 * time. Without one they are the published times, or running late once a
 * minute past. A playoff match is never late in all-in-one mode, where
 * OpenArena made its time: it is estimated for now, and the ones after it
 * follow as far apart as they were planned. A status card with a return
 * time moves them: none starts before play goes on. Every time says which.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {string | null} [fieldId]
 * @returns {Array<{ record: MatchRecord, atMs: number | null, label: string }>}
 */
export function upcomingWithTimes(state, nowMs, fieldId) {
  const list = plannedWithTimes(state, nowMs, fieldId);
  const card = state.alerts?.statusCard;
  const back = Date.parse(card?.returnAt ?? '');
  if (!(back > nowMs)) return list;
  // A delay on one field moves only the matches there.
  const there = (/** @type {typeof list[number]} */ u) => !card?.fieldId || u.record.match.fieldId === card.fieldId;
  // The first waits for the return, and the ones after it stay as far apart as they were.
  let least = back;
  const breaks = state.screens?.crowd?.breaks;
  return list.map((u, i) => {
    if (u.atMs === null || !there(u)) return u;
    const next = list.slice(i + 1).find(there)?.atMs ?? u.atMs;
    const atMs = u.record.state === 'loaded' ? Math.max(u.atMs, least) : aroundBreaks(breaks, Math.max(u.atMs, least), Date.parse(u.record.match.scheduledStart));
    least = atMs + Math.min(Math.max(0, next - u.atMs), PACE.maxCycleSec * 1000);
    return atMs === u.atMs ? u : { ...u, atMs, label: ESTIMATE };
  });
}

/** The time, or the end of the break it falls in. No screen names a time inside a planned break. @param {Array<{ from: number, to: number }> | undefined} breaks Ordered by their start. @param {number} ms */
export function outOfBreaks(breaks, ms) {
  for (const b of breaks ?? []) if (ms >= b.from && ms < b.to) ms = b.to;
  return ms;
}

/** Late from this many minutes on. Under it a screen keeps the time the teams were given and says nothing. */
export const LATE_FROM_MIN = 5;

/** Up to the next five minutes. @param {number} ms */
export const roundUp = (ms) => Math.ceil(ms / 300_000) * 300_000;

/** When a match is played: after a break, also when it is late and its time, rounded up, falls in the break. @param {Array<{ from: number, to: number }> | undefined} breaks @param {number} at @param {number | null} given */
export function aroundBreaks(breaks, at, given) {
  const up = roundUp(at);
  const after = outOfBreaks(breaks, up);
  const late = given === null || !Number.isFinite(given) || at - given >= LATE_FROM_MIN * 60_000;
  return late && after !== up ? after : outOfBreaks(breaks, at);
}

/** How far apart two matches were given, without a break between them. From a time inside a break, one match at most. @param {Array<{ from: number, to: number }> | undefined} breaks @param {number} from @param {number} to */
export function playGap(breaks, from, to) {
  let gap = to - from;
  for (const b of breaks ?? []) {
    if (from < b.from && to >= b.to) gap -= b.to - b.from;
    else if (from >= b.from && from < b.to) gap = Math.min(gap, PACE.maxCycleSec * 1000);
  }
  return Math.max(0, gap);
}

/** `upcomingWithTimes` before a status card moves them. @param {PublicState} state @param {number} nowMs @param {string | null} [fieldId] @returns {ReturnType<typeof upcomingWithTimes>} */
function plannedWithTimes(state, nowMs, fieldId) {
  const upcoming = upcomingMatches(state, fieldId);
  /** @param {MatchRecord} r */
  const isOwn = (r) => state.mode?.fieldMode === 'allInOne' && isPlayoff(r.match.level) && Number.isFinite(Date.parse(r.match.scheduledStart));
  const pace = cycleSeconds(state, fieldId);
  // A practice or fun match moves no counted one.
  const practice = upcoming[0] ? isPractice(upcoming[0].match) : false;
  const lastStart = Object.values(state.matches.byKey)
    .filter((r) => r.startedAt && (practice || !isPractice(r.match)) && (!fieldId || r.match.fieldId === fieldId))
    .map((r) => Date.parse(/** @type {string} */ (r.startedAt)))
    .filter(Number.isFinite)
    .reduce((max, t) => Math.max(max, t), -Infinity);
  let prev = Number.isFinite(lastStart) ? lastStart : null;
  /** The playoff match listed before. @type {{ scheduled: number, atMs: number, fieldId: string } | null} */
  let before = null;
  const breaks = state.screens?.crowd?.breaks;
  /** Without a pace: the last match that a break moved. @type {{ scheduled: number, atMs: number } | null} */
  let moved = null;
  /** @param {MatchRecord} record @param {number} at */
  const outside = (record, at) => (record.state === 'loaded' ? at : aroundBreaks(breaks, at, Date.parse(record.match.scheduledStart)));
  return upcoming.map((record) => {
    const scheduled = Date.parse(record.match.scheduledStart);
    const own = isOwn(record);
    // The plan has every planned break in it already, and it moves with each start and post. A pace would count the breaks again.
    const cycle = own ? null : pace;
    const late = nowMs - scheduled >= 60_000;
    let least = own && late ? nowMs : scheduled;
    if (own) {
      if (before) least = Math.max(least, before.atMs + Math.max(playGap(breaks, before.scheduled, scheduled), before.fieldId === record.match.fieldId ? PACE.minCycleSec * 1000 : 0));
      before = { scheduled, atMs: record.state === 'loaded' ? nowMs : outside(record, least), fieldId: record.match.fieldId };
    }
    if (cycle === null || prev === null) {
      if (!own && moved) least = Math.max(least, moved.atMs + Math.min(playGap(breaks, moved.scheduled, scheduled), PACE.maxCycleSec * 1000));
      const at = outside(record, least);
      if (!own && at > scheduled) moved = { scheduled, atMs: at };
      if (Number.isFinite(scheduled) && at > scheduled) return { record, atMs: at, label: ESTIMATE };
      return { record, atMs: Number.isFinite(scheduled) ? scheduled : null, label: late ? LATE : SCHEDULED };
    }
    const free = Math.max(prev + cycle * 1000, nowMs);
    const at = outside(record, Number.isFinite(least) ? Math.max(free, least) : free);
    // A loaded match does not wait for its time, so one played before its turn moves nothing back.
    prev = record.state === 'loaded' ? free : at;
    return { record, atMs: at, label: ESTIMATE };
  });
}

/**
 * Each team's next match, sorted by team number.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {SideLabel[]} [labels]
 * @returns {Array<{ team: string, name: string, matchKey: string, title: string, short: string, side: string, sideLabel: string, atMs: number | null, label: string, onField: boolean }>}
 */
export function nextMatchByTeam(state, nowMs, labels = []) {
  /** @type {Map<string, ReturnType<typeof nextMatchByTeam>[number]>} */
  const seen = new Map();
  for (const { record, atMs, label } of upcomingWithTimes(state, nowMs)) {
    for (const side of record.match.sides) {
      for (const team of side.teams) {
        if (seen.has(team)) continue;
        seen.set(team, {
          team,
          name: teamName(state, team),
          matchKey: record.match.matchKey,
          title: matchTitle(record.match),
          short: matchShort(record.match),
          side: side.id,
          sideLabel: sideLabel(side.id, labels),
          atMs,
          label,
          onField: record.state === 'loaded',
        });
      }
    }
  }
  return [...seen.values()].sort((a, b) => compareTeams(a.team, b.team));
}

/** Team numbers sort as numbers, then by any letter suffix. @param {string} a @param {string} b */
export function compareTeams(a, b) {
  const na = Number.parseInt(a, 10);
  const nb = Number.parseInt(b, 10);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a.localeCompare(b);
}

/**
 * The line that says what is happening with a match. Never empty.
 * @param {MatchRecord | null} record
 * @returns {{ what: string, todo: string }}
 */
export function matchStatusLine(record) {
  if (!record) return SAYS.noMatch;
  if (isPractice(record.match)) {
    switch (record.state) {
      case 'running':
        return SAYS.practiceRunning;
      case 'scoring':
      case 'underReview':
        return SAYS.practiceScoring;
      case 'committed':
      case 'posted':
        return SAYS.practiceFinal;
      case 'aborted':
        return SAYS.practiceStopped;
      default:
        break;
    }
  }
  switch (record.state) {
    case 'loaded':
      return SAYS.loaded;
    case 'running':
      return SAYS.running;
    case 'scoring':
      return SAYS.scoring;
    case 'underReview':
      return SAYS.underReview;
    case 'committed':
      return SAYS.committedHeld;
    case 'posted':
      return SAYS.posted;
    case 'aborted':
      return SAYS.aborted;
    case 'replayPending':
      return SAYS.replayPending;
    default:
      return SAYS.noMatch;
  }
}

/** Who keeps the record when OpenArena does not: the field system's name, or a plain stand-in. @param {PublicState} state */
export function recordSystem(state) {
  return state.mode.fieldSystem ?? 'the field system';
}

/**
 * @typedef {{ id: string, label: string, teams: Array<{ number: string, name: string, surrogate: boolean }>, score: number | null, word: '' | 'Leading' | 'Level' | 'Winner' | 'Tie' }} SideView
 * @typedef {{ kind: 'final' | 'unofficial' | 'live' | 'none', sides: SideView[], label: string, plain: boolean }} ScoreView
 */

/**
 * Every team of an alliance, also the one that sits out: the captain first,
 * then the picks and the backup. A match with another team keeps its own.
 * @param {PublicState} state
 * @param {number | null} alliance
 * @param {string[]} [playing] The teams of its match.
 * @returns {string[]}
 */
export function allianceTeams(state, alliance, playing = []) {
  const a = /** @type {any[]} */ (state.playoffs?.selection?.alliances ?? []).find((x) => x.alliance === alliance);
  const listed = /** @type {string[]} */ (a?.members ?? [a?.captain, ...(a?.picks ?? []), a?.backup].filter(Boolean));
  const all = listed.length ? listed : (a?.lineup ?? []);
  return alliance !== null && all.length >= playing.length && playing.every((t) => all.includes(t)) ? all : playing;
}

/** True once a match was started. Before that nobody outside the crew knows who plays in an alliance with a spare team. @param {MatchRecord} record */
export const hasStarted = (record) => !UPCOMING.has(record.state);

/**
 * A match's sides with their teams and no score, for a match not yet played.
 * @param {PublicState} state
 * @param {MatchRecord} record
 * @param {SideLabel[]} [labels]
 * @returns {SideView[]}
 */
export function plainSides(state, record, labels = []) {
  // A playoff side names its alliance after the side word: "Red, alliance 1".
  const alliances = state.playoffs?.byMatch?.[record.match.matchKey];
  return record.match.sides.map((side) => ({
    id: side.id,
    label: alliances?.[side.id] ? `${sideLabel(side.id, labels)}, alliance ${alliances[side.id]}` : sideLabel(side.id, labels),
    teams: side.teams.map((number) => ({ number, name: teamName(state, number), surrogate: (side.surrogates ?? []).includes(number) })),
    score: null,
    word: '',
  }));
}

/**
 * The score panel for a match. "Winner" and "Tie" appear only on an
 * official final; anything else reads "Leading" or "Level".
 *
 * `plain` is true when the numbers are not current: an unofficial result, a
 * live score after the clock stopped (scoring and under review), and a
 * stopped match. A plain half is the plate color with the bar and the word,
 * never the alliance wash.
 * @param {PublicState} state
 * @param {MatchRecord} record
 * @param {LiveScores} [live] Last live scores by match key, from `score.realtime`.
 * @param {SideLabel[]} [labels]
 * @returns {ScoreView}
 */
export function scoreView(state, record, live = {}, labels = []) {
  const result = state.results[record.match.matchKey];
  const sides = plainSides(state, record, labels);

  const stopped = record.state === 'aborted';
  /** @param {Array<{ id: string, score: number }>} scores */
  const fill = (scores) => {
    for (const s of sides) s.score = scores.find((x) => x.id === s.id)?.score ?? 0;
  };
  /** Leading and Level: never a result. */
  const compare = () => {
    const values = sides.map((s) => s.score ?? 0);
    const top = Math.max(...values);
    const level = values.filter((v) => v === top).length > 1;
    for (const s of sides) s.word = level ? 'Level' : s.score === top ? 'Leading' : '';
  };

  if (result) {
    fill(result.sides);
    if (isPractice(record.match)) {
      // A practice final shows Winner or Tie, labeled as practice. It is never the event's record.
      const flag = result.result;
      if (flag) {
        for (const s of sides) s.word = flag.tie ? 'Tie' : flag.winner === s.id ? 'Winner' : '';
      }
      return { kind: 'final', sides, label: PRACTICE_LINE, plain: false };
    }
    if (result.official) {
      // A disqualification or a tiebreaker that decided a playoff match comes before the score.
      const flag = result.outcome ?? result.result;
      if (flag) {
        for (const s of sides) s.word = flag.tie ? 'Tie' : flag.winner === s.id ? 'Winner' : '';
      }
      // Table play has no result flag: the scores speak for themselves.
      const label = state.mode.fieldMode === 'allInOne' || result.source === 'openarena' ? RECORD_LINE : copiedLabel(recordSystem(state));
      return { kind: 'final', sides, label, plain: false };
    }
    compare();
    return { kind: 'unofficial', sides, label: unofficialLabel(recordSystem(state)), plain: true };
  }

  const liveScores = live[record.match.matchKey];
  if (liveScores && ['running', 'scoring', 'underReview'].includes(record.state)) {
    fill(liveScores);
    compare();
    return { kind: 'live', sides, label: isPractice(record.match) ? PRACTICE_LINE : `${SAYS.liveScore.what} ${SAYS.liveScore.todo}`, plain: record.state !== 'running' };
  }
  return { kind: 'none', sides, label: '', plain: stopped };
}

/**
 * The score a screen draws for a match. A committed match held under review
 * until the desk posts it shows the last live score with its Unofficial tag,
 * never the committed one: the official result goes on air only at Post.
 * With no live score kept, the halves show teams only.
 * @param {PublicState} state
 * @param {MatchRecord} record
 * @param {LiveScores} [live]
 * @param {SideLabel[]} [labels]
 * @returns {ScoreView}
 */
export function shownScoreView(state, record, live = {}, labels = []) {
  const view = scoreView(state, record, live, labels);
  if (record.state !== 'committed' || matchViewKind(record, view, state) !== 'review') return view;
  const results = { ...state.results };
  delete results[record.match.matchKey];
  return scoreView({ ...state, results }, { ...record, state: 'underReview' }, live, labels);
}

/**
 * Standings rows for a screen, with the line that says whose record they are.
 * `top` marks ranks 1 to 3 (an accent-filled rank cell); `played` marks the
 * teams of the match the standings were last worked out after (an accent edge).
 * @param {PublicState} state
 * `word` is the heading of the score column: RP, or what a season with no ranking points ranks by.
 * @returns {{ rows: Array<RankingRow & { name: string, record: string, score: string, top: boolean, played: boolean }>, word: string, label: string, asOf: string } | null}
 */
export function rankingsView(state) {
  const standings = state.rankings.standings;
  if (!standings || standings.rows.length === 0) return null;
  const column = state.rankings.column ?? { id: 'rankingScore', word: 'RP', decimals: 2 };
  const asOfRecord = standings.asOfMatch ? state.matches.byKey[standings.asOfMatch] : undefined;
  const played = new Set(asOfRecord ? asOfRecord.match.sides.flatMap((s) => s.teams) : []);
  return {
    rows: [...standings.rows]
      .sort((a, b) => a.rank - b.rank)
      .map((row) => ({
        ...row,
        name: teamName(state, row.team),
        record: `${row.wins}-${row.losses}-${row.ties}`,
        score: (column.id === 'rankingScore' ? row.rankingScore : (row.tiebreakers?.[column.id] ?? 0)).toFixed(column.decimals),
        top: row.rank <= 3,
        played: played.has(row.team),
      })),
    word: column.word,
    label: standings.official ? RECORD_LINE : unofficialLabel(recordSystem(state)),
    asOf: asOfRecord ? `After ${matchTitle(asOfRecord.match)}` : '',
  };
}

/** Splits a list into pages of `size`. @template T @param {T[]} list @param {number} size @returns {T[][]} */
export function pages(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * What a venue screen shows when no match is on its field: a list of panels
 * to rotate through, and the standby line when there is nothing at all.
 * @param {PublicState} state
 * @param {string | null} [fieldId] This screen's field; its next match only.
 * @returns {{ panels: Array<'next' | 'rankings'>, standby: { what: string, todo: string } }}
 */
export function idlePlan(state, fieldId) {
  /** @type {Array<'next' | 'rankings'>} */
  const panels = [];
  if (upcomingMatches(state, fieldId).length) panels.push('next');
  if (rankingsView(state)) panels.push('rankings');
  let standby = SAYS.noMatch;
  // 'home' is the Events home's lobby: no event is open.
  if (!state.meta.eventKey || state.meta.eventKey === 'unconfigured' || state.meta.eventKey === 'home') standby = SAYS.noEvent;
  else if (state.matches.order.length === 0) standby = SAYS.noSchedule;
  else if (allPlayed(state)) standby = SAYS.allPlayed;
  if (state.mode.fieldMode === 'linked' && state.matches.order.length === 0) standby = LINKED_STANDBY;
  return { panels, standby };
}

/**
 * The status card's return line: "Back at 12:30" or "Back in 4:12".
 * @param {{ returnAt: string | null }} card
 * @param {number} nowMs
 * @param {(ms: number) => string} [clockText] Formats a wall time.
 */
export function returnLine(card, nowMs, clockText = defaultClockText) {
  if (!card.returnAt) return '';
  const at = Date.parse(card.returnAt);
  if (!Number.isFinite(at)) return '';
  const left = Math.ceil((at - nowMs) / 1000);
  if (left <= 0) return `Back at ${clockText(at)}`;
  if (left <= 60 * 60) {
    const m = Math.floor(left / 60);
    return `Back in ${m}:${String(left % 60).padStart(2, '0')}`;
  }
  return `Back at ${clockText(at)}`;
}

/** @param {number} ms */
function defaultClockText(ms) {
  return timeText(ms);
}

/** How long a running match may go without the feed before the timer says it lost its link. */
export const CLOCK_LOST_AFTER_MS = 3000;

/** How long the feed may be down before a screen shows the Reconnecting band and dims its clock, so a brief blip shows nothing. */
export const RECONNECT_BAND_AFTER_MS = 3000;

/**
 * Whether a screen shows the Reconnecting band: it has a picture and the feed has been down longer than the threshold.
 * @param {{ status: string, lostForMs: number }} ctx
 */
export function showReconnecting(ctx) {
  return ctx.status !== 'live' && ctx.lostForMs > RECONNECT_BAND_AFTER_MS;
}

/**
 * What the field timer shows: the plate state, its word with a glyph, and the
 * says-why line. Never blank.
 * @param {MatchRecord | null} record
 * @param {import('./clock.js').ClockView | null} clock
 * @param {number} lostForMs How long the feed has been down; 0 while live.
 * @returns {{ state: 'waiting' | 'pre' | 'running' | 'skip' | 'over' | 'stop' | 'lost', word: string, line: { what: string, todo: string } }}
 */
export function timerPlate(record, clock, lostForMs) {
  if (!record || !clock) return { state: 'waiting', word: '\u25F7 Waiting', line: SAYS.noMatch };
  if (record.state === 'running' && lostForMs >= CLOCK_LOST_AFTER_MS) return { state: 'lost', word: '! Link lost', line: SAYS.linkLost };
  if (clock.phase === 'stopped') return { state: 'stop', word: '\u2715 Stop', line: isPractice(record.match) ? SAYS.practiceStopped : SAYS.aborted };
  if (clock.phase === 'pre') return { state: 'pre', word: record.state === 'replayPending' ? 'Replay' : 'Setting up', line: matchStatusLine(record) };
  const running = isPractice(record.match) ? SAYS.practiceRunning : SAYS.running;
  if (clock.phase === 'skip') return { state: 'skip', word: clock.periodLabel, line: running };
  if (clock.phase === 'play') return { state: 'running', word: clock.periodLabel || 'Match', line: running };
  return { state: 'over', word: 'Match over', line: matchStatusLine(record) };
}

/**
 * How long a result stays up on this screen, from `?hold=<seconds>` (0 to 300)
 * in its address, or null when the address says nothing (screen-order.js).
 * @param {URLSearchParams} params
 * @returns {number | null}
 */
export function holdMs(params) {
  const raw = params.get('hold');
  if (raw === null || raw.trim() === '' || !Number.isFinite(Number(raw))) return null;
  return Math.min(Math.max(Number(raw), 0), 300) * 1000;
}

/** States in which a match is being played or scored on a field. */
const PLAYING = new Set(['running', 'scoring', 'underReview']);

/**
 * Matches being played or scored on other fields, by field.
 * @param {PublicState} state
 * @param {string | null} [exceptFieldId] This screen's own field, left out.
 * @returns {MatchRecord[]}
 */
export function nowPlaying(state, exceptFieldId) {
  const out = [];
  for (const key of Object.values(state.matches.onField)) {
    const r = key ? state.matches.byKey[key] : undefined;
    if (!r || !PLAYING.has(r.state)) continue;
    if (exceptFieldId && r.match.fieldId === exceptFieldId) continue;
    out.push(r);
  }
  return out.sort((a, b) => a.match.fieldId.localeCompare(b.match.fieldId, undefined, { numeric: true }));
}

/** "Now playing on Field 2: Qualification 4", with the event's name for the field. @param {PublicState} state @param {MatchRecord} record */
export function nowPlayingLine(state, record) {
  return `${NOW_PLAYING} on ${fieldLabel(state, record.match.fieldId)}: ${matchTitle(record.match)}`;
}

/**
 * @typedef {{ record: MatchRecord, atMs: number | null, label: string, now: string, scores: Record<string, number> | null, scoreKind: 'final' | 'unofficial' | 'live' | null, onDeck: boolean }} DeckRow
 */

/**
 * The pit deck: every match on a field first (not yet posted), with what it
 * is doing in words, then the upcoming matches with their start times.
 * `onDeck` marks the first upcoming match that is not on a field yet: the
 * pit's on-deck card and its highlighted schedule row.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {string | null} [fieldId]
 * @param {LiveScores} [live] Last live scores by match key; an on-field row carries its score.
 * @returns {DeckRow[]}
 */
export function deckRows(state, nowMs, fieldId, live = {}) {
  /** @type {DeckRow[]} */
  const rows = [];
  const seen = new Set();
  const fields = Object.keys(state.matches.onField).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const field of fields) {
    const key = state.matches.onField[field];
    const record = key ? state.matches.byKey[key] : undefined;
    if (!record || record.state === 'posted') continue;
    if (fieldId && record.match.fieldId !== fieldId) continue;
    const v = scoreView(state, record, live);
    const scores = v.kind === 'none' ? null : Object.fromEntries(v.sides.map((s) => [s.id, s.score ?? 0]));
    rows.push({ record, atMs: null, label: '', now: FIELD_NOW[record.state] ?? '', scores, scoreKind: v.kind === 'none' ? null : v.kind, onDeck: false });
    seen.add(record.match.matchKey);
  }
  let deck = false;
  for (const up of upcomingWithTimes(state, nowMs, fieldId)) {
    if (seen.has(up.record.match.matchKey)) continue;
    const now = up.record.state === 'loaded' ? FIELD_NOW.loaded ?? '' : '';
    const onDeck = !deck && !now;
    if (onDeck) deck = true;
    rows.push({ ...up, now, scores: null, scoreKind: null, onDeck });
  }
  return rows;
}

/**
 * The deck's head note: which kind of times its rows show. When they are not
 * all for today, the later day instead: "Sun, Mar 14", or where the day changes:
 * "From Q40: Sun". It stands beside the event name, so it stays short.
 * @param {Array<{ record: MatchRecord, atMs: number | null, label: string, now: string }>} rows
 * @param {number} nowMs
 */
export function deckTimesNote(rows, nowMs) {
  const timed = rows.filter((r) => !r.now && r.atMs !== null);
  if (timed.length === 0) return '';
  const days = timed.map((r) => laterDay(r.atMs, nowMs));
  const turn = days.findIndex((d) => d !== days[0]);
  const next = timed[turn];
  if (next) return `From ${matchShort(next.record.match)}: ${days[turn]?.split(',')[0] || 'today'}`;
  return days[0] || (timed.some((r) => r.label === ESTIMATE) ? TIMES_ESTIMATED : TIMES_SCHEDULED);
}

// ---------------------------------------------------------------------------
// The arena frame: views for the redesigned audience display, pit, and field
// timer. Pure, like everything above; the surfaces turn them into elements
// with views.js.
// ---------------------------------------------------------------------------

/** Rankings rows a page on the audience display. */
export const RANK_PAGE = 8;

/**
 * @typedef {{ id: string, label: string, flex: number, gap: boolean, state: 'done' | 'now' | 'next', fill: number }} RailSegment
 * @typedef {{ segments: RailSegment[], current: number, playhead: number, done: boolean, stopped: boolean }} RailView
 */

/** States in which a match has not started. */
const NOT_STARTED = new Set(['scheduled', 'loaded', 'replayPending']);

/**
 * The period rail: one segment per pack period, as wide as its period
 * (`flex` is its seconds). A period the clock skips (a transition with robots
 * still) is a gap with no word. `current` is the segment the match is in and
 * `playhead` how far through it (0 to 1); -1 before the start, after the end,
 * and for a stop whose time this screen does not know.
 * @param {import('./clock.js').Timing | null | undefined} timing The season pack's periods and clock axis.
 * @param {{ state: string, startedAt: string | null } | null} record
 * @param {number} nowMs
 * @param {number} [stoppedAt] When the match was stopped, in core ms (surface.js `stopped`).
 * @returns {RailView}
 */
export function railView(timing, record, nowMs, stoppedAt) {
  if (!timing || timing.periods.length === 0) return { segments: [], current: -1, playhead: 0, done: false, stopped: false };
  const skips = new Set(timing.clockAxis.skipsPeriods ?? []);
  const periods = [...timing.periods].sort((a, b) => a.startSec - b.startSec);
  const length = periods.reduce((max, p) => Math.max(max, p.endSec), 0);
  const started = startMs(record?.startedAt);
  const state = record?.state ?? 'scheduled';
  const stopped = state === 'aborted';
  /** Seconds into the match, or null when the rail shows no position. */
  let t = null;
  if (!record || NOT_STARTED.has(state) || !Number.isFinite(started)) t = null;
  else if (stopped) t = stoppedAt !== undefined && Number.isFinite(stoppedAt) ? Math.max(0, (stoppedAt - started) / 1000) : null;
  else if (state === 'running') t = Math.max(0, (nowMs - started) / 1000);
  else t = Infinity;
  const done = t !== null && !stopped && t >= length;
  /** @type {RailSegment[]} */
  const segments = periods.map((p) => {
    const gap = skips.has(p.id);
    const dur = Math.max(1e-9, p.endSec - p.startSec);
    /** @type {RailSegment['state']} */
    let st = 'next';
    let fill = 0;
    if (t !== null && t >= p.endSec) {
      st = 'done';
      fill = 1;
    } else if (t !== null && t >= p.startSec) {
      st = 'now';
      fill = Math.min(1, (t - p.startSec) / dur);
    }
    return { id: p.id, label: gap ? '' : p.label, flex: p.endSec - p.startSec, gap, state: st, fill };
  });
  const current = done ? -1 : segments.findIndex((s) => s.state === 'now');
  return { segments, current, playhead: current >= 0 ? segments[current]?.fill ?? 0 : 0, done, stopped };
}

/**
 * The line under a running clock: the next period and when it starts
 * ("ENDGAME in 0:42"), or "TELEOP next" when a transition comes first.
 * Empty before the start, in the last period, and with no season.
 * @param {import('./clock.js').Timing | null | undefined} timing
 * @param {{ state: string, startedAt: string | null }} record
 * @param {number} nowMs
 */
export function nextPeriodLine(timing, record, nowMs) {
  if (!timing || record.state !== 'running' || !record.startedAt) return '';
  const started = startMs(record.startedAt);
  if (!Number.isFinite(started)) return '';
  const t = Math.max(0, (nowMs - started) / 1000);
  const skips = new Set(timing.clockAxis.skipsPeriods ?? []);
  const periods = [...timing.periods].sort((a, b) => a.startSec - b.startSec);
  const i = periods.findIndex((p) => t >= p.startSec && t < p.endSec);
  if (i < 0) return '';
  const cur = periods[i];
  const next = periods[i + 1];
  if (!cur || !next) return '';
  if (skips.has(cur.id)) return nextPeriodIn(next.label, formatClock(Math.ceil(next.startSec - t - 1e-9)));
  if (skips.has(next.id)) {
    const after = periods.slice(i + 2).find((p) => !skips.has(p.id));
    return after ? nextPeriodNext(after.label) : '';
  }
  return nextPeriodIn(next.label, formatClock(Math.ceil(next.startSec - t - 1e-9)));
}

/**
 * @typedef {{ id: string, label: string, values: Record<string, string>, total: boolean }} BreakdownRow
 * @typedef {{ sides: string[], rows: BreakdownRow[] }} BreakdownView
 */

/** True for a playoff or final match. @param {string | undefined} level */
export function isPlayoff(level) {
  return level === 'playoff' || level === 'final';
}

/**
 * The final's center breakdown: one row per part (each period, then
 * Penalty shown as "+N"), then Rank pts when the result carries ranking
 * points. A playoff match earns none, whatever its log stored, so it has no
 * such row. Null when the result has no parts (a result copied from a field
 * system, or a core with no pack loaded): show the totals only.
 * @param {MatchResult | null | undefined} result
 * @param {import('./clock.js').Timing | null | undefined} timing The pack's periods, for their words.
 * @param {string} [level] The match's level.
 * @returns {BreakdownView | null}
 */
export function breakdownView(result, timing, level) {
  if (!result || !result.sides.some((s) => Array.isArray(s.parts) && s.parts.length > 0)) return null;
  /** @type {string[]} */
  const ids = [];
  for (const s of result.sides) for (const p of s.parts ?? []) if (!ids.includes(p.period)) ids.push(p.period);
  /** @param {string} id */
  const word = (id) => {
    const period = timing?.periods.find((p) => p.id === id);
    return id === 'penalty' ? ARENA_WORDS.penalty : id === 'any' ? ARENA_WORDS.points : period?.scoreLabel ?? period?.label ?? id;
  };
  /** @type {BreakdownRow[]} */
  const rows = ids.map((id) => ({
    id,
    label: word(id),
    values: Object.fromEntries(
      result.sides.map((s) => {
        const points = s.parts?.find((p) => p.period === id)?.points ?? 0;
        return [s.id, id === 'penalty' ? `+${points}` : String(points)];
      }),
    ),
    total: false,
  }));
  if (!isPlayoff(level) && result.sides.some((s) => s.rankingPoints && Object.keys(s.rankingPoints).length > 0)) {
    rows.push({
      id: 'rankPts',
      label: ARENA_WORDS.rankPts,
      values: Object.fromEntries(result.sides.map((s) => [s.id, String(Object.values(s.rankingPoints ?? {}).reduce((a, b) => a + b, 0))])),
      total: true,
    });
  }
  return { sides: result.sides.map((s) => s.id), rows };
}

/**
 * What the audience display is showing for a match, which picks the layout,
 * the status tag, and the says-why line.
 * @typedef {'standby' | 'setup' | 'replay' | 'live' | 'review' | 'final' | 'stopped'} MatchViewKind
 */

/**
 * @param {MatchRecord | null} record
 * @param {ScoreView | null} [view] scoreView for the record, so a committed result reads final only when it is.
 * @param {PublicState | null} [state] With it, a committed all-in-one match stays under review until the desk posts it, as the desk says it will. Practice shows its final at once.
 * @returns {MatchViewKind}
 */
export function matchViewKind(record, view = null, state = null) {
  if (!record) return 'standby';
  switch (record.state) {
    case 'scheduled':
    case 'loaded':
      return record.isReplay ? 'replay' : 'setup';
    case 'replayPending':
      return 'replay';
    case 'running':
      return 'live';
    case 'scoring':
    case 'underReview':
      return 'review';
    case 'committed':
      if (state?.mode?.fieldMode === 'allInOne' && !isPractice(record.match)) return 'review';
      return view && view.kind !== 'final' ? 'review' : 'final';
    case 'posted':
      return view && view.kind !== 'final' ? 'review' : 'final';
    case 'aborted':
      return 'stopped';
    default:
      return 'standby';
  }
}

/** @typedef {import('./icons.js').IconName} IconName */

/**
 * The says-why row: one bold sentence, one muted reason, and its icon.
 * Practice matches say they do not count.
 * @param {MatchViewKind} kind
 * @param {{ practice?: boolean, state?: string }} [opts] `state` tells scoring (scorers still entering) from under review, and a committed match held for the post.
 * @returns {{ what: string, todo: string, icon: IconName }}
 */
export function saysFor(kind, opts = {}) {
  const p = Boolean(opts.practice);
  switch (kind) {
    case 'setup':
      return { ...SAYS.loaded, icon: 'clock' };
    case 'replay':
      return { ...SAYS.replayPending, icon: 'clock' };
    case 'live':
      return { ...(p ? SAYS.practiceRunning : SAYS.liveScore), icon: 'dot' };
    case 'review':
      if (p) return { ...SAYS.practiceScoring, icon: 'clock' };
      // Committed and held for the desk's post: the head referee is done, so the line says so.
      if (opts.state === 'committed') return { ...SAYS.committedHeld, icon: 'clock' };
      return { ...(opts.state === 'scoring' ? SAYS.scoring : SAYS.underReview), icon: 'clock' };
    case 'final':
      return { ...(p ? SAYS.practiceFinal : SAYS.committed), icon: 'check' };
    case 'stopped':
      return { ...(p ? SAYS.practiceStopped : SAYS.aborted), icon: 'x' };
    default:
      return { ...SAYS.noMatch, icon: 'clock' };
  }
}

/**
 * The header's status tag: a word, an icon, and its tone (`out` outline,
 * `inv` ink fill, `fill` accent fill, `stop` Ember).
 * @param {MatchViewKind} kind
 * @param {{ practice?: boolean, state?: string }} [opts] `state` tells scoring and committed from under review, as in saysFor.
 * @returns {{ word: string, icon: IconName | null, tone: 'out' | 'inv' | 'fill' | 'stop' } | null}
 */
export function statusTag(kind, opts = {}) {
  if (opts.practice && kind !== 'stopped' && kind !== 'standby') return { word: ARENA_WORDS.practiceTag, icon: null, tone: 'fill' };
  switch (kind) {
    case 'setup':
      return { word: ARENA_WORDS.settingUp, icon: 'clock', tone: 'out' };
    case 'replay':
      return { word: ARENA_WORDS.replay, icon: 'clock', tone: 'out' };
    case 'live':
      return { word: ARENA_WORDS.liveScore, icon: 'dot', tone: 'out' };
    case 'review': {
      const word = opts.state === 'scoring' ? ARENA_WORDS.scorersEntering : opts.state === 'committed' ? ARENA_WORDS.committed : ARENA_WORDS.underReview;
      return { word, icon: 'clock', tone: 'out' };
    }
    case 'final':
      return { word: ARENA_WORDS.final, icon: 'check', tone: 'inv' };
    case 'stopped':
      return { word: ARENA_WORDS.stopped, icon: 'x', tone: 'stop' };
    default:
      return null;
  }
}

/**
 * The pill on a half: Leading (live, ahead), Winner, or Tied (a final). A
 * level live score has no pill. Pills sit on the wash inverse: ink fill.
 * @param {SideView} side
 * @returns {{ word: string, icon: IconName } | null}
 */
export function sidePill(side) {
  if (side.word === 'Leading') return { word: ARENA_WORDS.leading, icon: 'up' };
  if (side.word === 'Winner') return { word: 'Winner', icon: 'star' };
  if (side.word === 'Tie') return { word: ARENA_WORDS.tied, icon: 'equal' };
  return null;
}

/**
 * A half's outline mark: `winner` or `tie` on a final (the half gets an ink
 * outline as well as the pill), else empty.
 * @param {SideView} side
 * @returns {'winner' | 'tie' | ''}
 */
export function halfWord(side) {
  return side.word === 'Winner' ? 'winner' : side.word === 'Tie' ? 'tie' : '';
}

/**
 * The review steps on the air: scorers, the head referee, the final score.
 * While scorers still enter, step 1 is the current one ("Scorers are
 * entering"); under review, step 2. Committed and held for the desk's post,
 * steps 1 and 2 are done and the final score is next; posted, all three are
 * done. Each step reads its `now` words while current and its `done` words
 * once behind.
 * @param {string} state The match state.
 * @returns {Array<{ label: string, state: 'done' | 'now' | 'next' }>}
 */
export function reviewSteps(state) {
  /** @type {Array<'done' | 'now' | 'next'>} */
  const marks =
    state === 'posted'
      ? ['done', 'done', 'done']
      : state === 'committed'
        ? ['done', 'done', 'next']
        : state === 'underReview'
          ? ['done', 'now', 'next']
          : ['now', 'next', 'next'];
  return REVIEW_STEPS.map((step, i) => {
    const mark = marks[i] ?? 'next';
    return { label: mark === 'done' ? step.done : step.now, state: mark };
  });
}

/**
 * The final's center words: "Final score", then "Red wins" and "by 23
 * points", or "Tied" and "87 each". When a disqualification or a tiebreaker decided a playoff
 * match, the line says so in place of the points. Null for anything but a
 * final with a result flag (table play has none).
 * @param {ScoreView} view
 * @param {MatchResult | null | undefined} result
 * @returns {{ label: string, headline: string, line: string } | null}
 */
export function finalHeadline(view, result) {
  const flag = result?.outcome ?? result?.result;
  if (view.kind !== 'final' || !flag) return null;
  const byDq = Boolean(result?.outcome);
  if (flag.tie) return { label: ARENA_WORDS.finalScore, headline: ARENA_WORDS.tied, line: byDq ? DQ_OUTCOME.tied : tiedLine(view.sides[0]?.score ?? 0) };
  const winner = view.sides.find((s) => s.id === flag.winner);
  if (!winner) return null;
  const best = winner.score ?? 0;
  const other = Math.max(...view.sides.filter((s) => s !== winner).map((s) => s.score ?? 0), 0);
  // The side's word only, never its alliance: "Red wins", not "Red, alliance 1 wins".
  return { label: ARENA_WORDS.finalScore, headline: winsWord(winner.label.split(',')[0] ?? winner.label), line: byDq ? wonHow(result?.outcome) : byPoints(best - other) };
}

/**
 * "Blue wins by disqualification" or "Blue wins on major foul points" when that, not the score, decided the match; else empty.
 * @param {MatchResult | null | undefined} result
 * @param {SideLabel[]} [labels]
 * @returns {string}
 */
export function dqDecided(result, labels = []) {
  const outcome = result?.outcome;
  if (!outcome) return '';
  if (outcome.tie || outcome.winner === null) return dqOutcomeLine(null);
  return `${winsWord(sideLabel(outcome.winner, labels))} ${wonHow(outcome)}`;
}

/**
 * Up next's queue rows under the matchup: ON DECK, then THEN rows, each
 * with its start time. `skip` is the match already shown on the halves.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {{ fieldId?: string | null, skip?: string | null, count?: number }} [opts]
 * @returns {Array<{ record: MatchRecord, word: string, title: string, short: string, atMs: number | null, label: string }>}
 */
export function queueRows(state, nowMs, opts = {}) {
  const count = opts.count ?? 3;
  return upcomingWithTimes(state, nowMs, opts.fieldId ?? null)
    .filter((u) => u.record.match.matchKey !== opts.skip)
    .slice(0, count)
    .map((u, i) => ({ record: u.record, word: i === 0 ? ARENA_WORDS.onDeck : ARENA_WORDS.then, title: matchTitle(u.record.match), short: matchShort(u.record.match), atMs: u.atMs, label: u.label }));
}

/** Whole minutes from now until a start time, never negative. @param {number} atMs @param {number} nowMs */
export function minutesUntil(atMs, nowMs) {
  return Math.max(0, Math.floor((atMs - nowMs) / 60_000));
}

/**
 * The foot line on Up next and the pit between matches: the official result
 * of the match posted last on this field, so a correction to an earlier match
 * never takes its place. Empty when there is none.
 * @param {PublicState} state
 * @param {string | null} [fieldId]
 * @param {SideLabel[]} [labels]
 */
export function lastResult(state, fieldId, labels = []) {
  /** @type {{ record: MatchRecord, result: MatchResult } | null} */
  let best = null;
  let bestAt = -Infinity;
  let bestSeq = -1;
  for (const [key, result] of Object.entries(state.results)) {
    const record = state.matches.byKey[key];
    if (!record || !result.official || isPractice(record.match)) continue;
    if (fieldId && record.match.fieldId !== fieldId) continue;
    const at = Date.parse(record.postedAt ?? record.startedAt ?? result.committedAt ?? '');
    const order = Number.isFinite(at) ? at : state.matches.order.indexOf(key);
    const seq = record.postedSeq ?? 0;
    if (seq > bestSeq || (seq === bestSeq && order > bestAt)) {
      best = { record, result };
      bestAt = order;
      bestSeq = seq;
    }
  }
  if (!best) return { record: null, line: '' };
  const sides = best.record.match.sides.map((s) => ({ label: sideLabel(s.id, labels), score: best?.result.sides.find((x) => x.id === s.id)?.score ?? 0 }));
  return { record: best.record, line: lastResultLine(matchTitle(best.record.match), sides, dqDecided(best.result, labels)) };
}

/**
 * Who plays next at one station, for a field timer bound to it (Waiting):
 * the next match on this field and the team at that position.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {string} station Such as red2.
 * @param {string | null} [fieldId]
 * @param {SideLabel[]} [labels]
 * @returns {{ record: MatchRecord, title: string, team: string, name: string, station: string, atMs: number | null, label: string } | null}
 */
export function nextForStation(state, nowMs, station, fieldId, labels = []) {
  const m = /^(.*?)(\d+)$/.exec(station);
  if (!m) return null;
  const sideId = m[1] ?? '';
  const index = Number(m[2]) - 1;
  for (const up of upcomingWithTimes(state, nowMs, fieldId ?? null)) {
    const side = up.record.match.sides.find((s) => s.id === sideId);
    const team = side?.teams[index];
    if (!team) continue;
    return { record: up.record, title: matchTitle(up.record.match), team, name: teamName(state, team), station: stationLabel(station, labels), atMs: up.atMs, label: up.label };
  }
  return null;
}
