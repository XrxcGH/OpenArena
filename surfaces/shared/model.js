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

import { ESTIMATE, FIELD_NOW, LINKED_STANDBY, NOW_PLAYING, TIMES_ESTIMATED, TIMES_SCHEDULED, PRACTICE_LINE, RECORD_LINE, SAYS, SCHEDULED, copiedLabel, unofficialLabel } from './says.js';

/**
 * @typedef {{ id: string, teams: string[], surrogates?: string[] }} Side
 * @typedef {{ matchKey: string, level: string, number: number, set?: number, fieldId: string, scheduledStart: string, sides: Side[] }} Match
 * @typedef {{ match: Match, state: string, isReplay: boolean, period: string | null, startedAt: string | null }} MatchRecord
 * @typedef {{ id: string, teams: string[], score: number }} SideResult
 * @typedef {{ matchKey: string, official: boolean, source: string, sides: SideResult[], result?: { winner: string | null, tie: boolean } }} MatchResult
 * @typedef {{ rank: number, team: string, matchesCounted: number, wins: number, losses: number, ties: number, rankingScore: number }} RankingRow
 * @typedef {{
 *   meta: { stream: string | null, lastSeq: number, eventKey: string | null, program: string | null },
 *   mode: { fieldMode: 'linked' | 'allInOne' | null, fieldSystem: string | null, official: boolean },
 *   matches: { byKey: Record<string, MatchRecord>, order: string[], onField: Record<string, string | null> },
 *   results: Record<string, MatchResult>,
 *   rankings: { standings: { asOfMatch: string | null, official: boolean, rows: RankingRow[] } | null },
 *   alerts: { emergency: { kind: string, message: string } | null, statusCard: { kind: string, message: string, returnAt: string | null } | null },
 *   teams?: Record<string, string>,
 *   event?: { name: string, shortName?: string, fields?: unknown } | null,
 *   display?: { credit?: boolean, resultHoldSec?: number, theme?: 'iris' | 'graphite' },
 *   live?: LiveScores,
 *   playoffs?: any,
 * }} PublicState
 * @typedef {{ id: string, label: string }} SideLabel
 * @typedef {Record<string, Array<{ id: string, score: number }>>} LiveScores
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

/** "Qualification 12", "Playoff match 3", or "Final 1". @param {Match} match */
export function matchTitle(match) {
  const word = LEVEL_WORDS[match.level] ?? 'Match';
  if (match.set !== undefined && match.level === 'playoff') return bracketName('Playoff match', match.set, match.number);
  if (match.set !== undefined && match.level === 'final') return bracketName('Final', match.set, match.number);
  return match.set !== undefined ? `${word} ${match.set}-${match.number}` : `${word} ${match.number}`;
}

/** "Q12", "M3", "F1", "M3 replay". A practice match stays "Practice 3", so it never reads as a scheduled match. @param {Match} match */
export function matchShort(match) {
  if (match.level === 'practice') return matchTitle(match);
  const letter = LEVEL_SHORT[match.level] ?? '';
  if (match.set !== undefined && (match.level === 'playoff' || match.level === 'final')) {
    const n = match.number;
    return n <= 1 ? `${letter}${match.set}` : n === 2 ? `${letter}${match.set} replay` : `${letter}${match.set} replay ${n - 1}`;
  }
  return match.set !== undefined ? `${letter}${match.set}-${match.number}` : `${letter}${match.number}`;
}

/** A team's name, or an empty string. Names only; never anything about a person. @param {PublicState} state @param {string} team */
export function teamName(state, team) {
  return state.teams?.[team] ?? '';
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
    if (!r || !UPCOMING.has(r.state)) continue;
    if (fieldId && r.match.fieldId !== fieldId) continue;
    out.push(r);
  }
  // A loaded match is next whatever its published position.
  return out.sort((a, b) => Number(b.state === 'loaded') - Number(a.state === 'loaded'));
}

/** Middle value; the mean of the middle two for an even count. @param {number[]} values */
export function median(values) {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] ?? NaN : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
}

/** Cycle limits for the pace of play: shorter or longer cycles are not real cycles. */
export const PACE = { minCycleSec: 90, maxCycleSec: 20 * 60, cycles: 8 };

/**
 * The pace of play: the median of the last 8 real start-to-start cycles, in
 * seconds, or null before there are any.
 * @param {PublicState} state
 * @param {string | null} [fieldId]
 */
export function cycleSeconds(state, fieldId) {
  const starts = Object.values(state.matches.byKey)
    .filter((r) => r.startedAt && (!fieldId || r.match.fieldId === fieldId))
    .map((r) => Date.parse(/** @type {string} */ (r.startedAt)))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const cycles = [];
  for (let i = 1; i < starts.length; i += 1) {
    const sec = ((starts[i] ?? 0) - (starts[i - 1] ?? 0)) / 1000;
    if (sec >= PACE.minCycleSec && sec <= PACE.maxCycleSec) cycles.push(sec);
  }
  const recent = cycles.slice(-PACE.cycles);
  return recent.length ? median(recent) : null;
}

/**
 * Start times for upcoming matches. With a pace of play the times are
 * estimates from the last start; never earlier than now or the published
 * time. Without one they are the published times. Every time says which.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {string | null} [fieldId]
 * @returns {Array<{ record: MatchRecord, atMs: number | null, label: string }>}
 */
export function upcomingWithTimes(state, nowMs, fieldId) {
  const upcoming = upcomingMatches(state, fieldId);
  const cycle = cycleSeconds(state, fieldId);
  const lastStart = Object.values(state.matches.byKey)
    .filter((r) => r.startedAt && (!fieldId || r.match.fieldId === fieldId))
    .map((r) => Date.parse(/** @type {string} */ (r.startedAt)))
    .filter(Number.isFinite)
    .reduce((max, t) => Math.max(max, t), -Infinity);
  let prev = Number.isFinite(lastStart) ? lastStart : null;
  return upcoming.map((record) => {
    const scheduled = Date.parse(record.match.scheduledStart);
    if (cycle === null || prev === null) {
      return { record, atMs: Number.isFinite(scheduled) ? scheduled : null, label: SCHEDULED };
    }
    let at = Math.max(prev + cycle * 1000, nowMs);
    if (Number.isFinite(scheduled)) at = Math.max(at, scheduled);
    prev = at;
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
      return SAYS.committed;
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
 * @typedef {{ kind: 'final' | 'unofficial' | 'live' | 'none', sides: SideView[], label: string }} ScoreView
 */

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
 * @param {PublicState} state
 * @param {MatchRecord} record
 * @param {LiveScores} [live] Last live scores by match key, from `score.realtime`.
 * @param {SideLabel[]} [labels]
 * @returns {ScoreView}
 */
export function scoreView(state, record, live = {}, labels = []) {
  const result = state.results[record.match.matchKey];
  const sides = plainSides(state, record, labels);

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
      return { kind: 'final', sides, label: PRACTICE_LINE };
    }
    if (result.official) {
      const flag = result.result;
      if (flag) {
        for (const s of sides) s.word = flag.tie ? 'Tie' : flag.winner === s.id ? 'Winner' : '';
      }
      // Table play has no result flag: the scores speak for themselves.
      const label = state.mode.fieldMode === 'allInOne' || result.source === 'openarena' ? RECORD_LINE : copiedLabel(recordSystem(state));
      return { kind: 'final', sides, label };
    }
    compare();
    return { kind: 'unofficial', sides, label: unofficialLabel(recordSystem(state)) };
  }

  const liveScores = live[record.match.matchKey];
  if (liveScores && ['running', 'scoring', 'underReview'].includes(record.state)) {
    fill(liveScores);
    compare();
    return { kind: 'live', sides, label: isPractice(record.match) ? PRACTICE_LINE : `${SAYS.liveScore.what} ${SAYS.liveScore.todo}` };
  }
  return { kind: 'none', sides, label: '' };
}

/**
 * Standings rows for a screen, with the line that says whose record they are.
 * @param {PublicState} state
 * @returns {{ rows: Array<RankingRow & { name: string, record: string, score: string }>, label: string, asOf: string } | null}
 */
export function rankingsView(state) {
  const standings = state.rankings.standings;
  if (!standings || standings.rows.length === 0) return null;
  const asOfRecord = standings.asOfMatch ? state.matches.byKey[standings.asOfMatch] : undefined;
  return {
    rows: [...standings.rows]
      .sort((a, b) => a.rank - b.rank)
      .map((row) => ({
        ...row,
        name: teamName(state, row.team),
        record: `${row.wins}-${row.losses}-${row.ties}`,
        score: row.rankingScore.toFixed(2),
      })),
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
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** How long a running match may go without the feed before the timer says the clock is lost. */
export const CLOCK_LOST_AFTER_MS = 3000;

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
  if (record.state === 'running' && lostForMs >= CLOCK_LOST_AFTER_MS) return { state: 'lost', word: '! Clock lost', line: SAYS.clockLost };
  if (clock.phase === 'stopped') return { state: 'stop', word: '\u2715 Stop', line: isPractice(record.match) ? SAYS.practiceStopped : SAYS.aborted };
  if (clock.phase === 'pre') return { state: 'pre', word: record.state === 'replayPending' ? 'Replay' : 'Setting up', line: matchStatusLine(record) };
  const running = isPractice(record.match) ? SAYS.practiceRunning : SAYS.running;
  if (clock.phase === 'skip') return { state: 'skip', word: clock.periodLabel, line: running };
  if (clock.phase === 'play') return { state: 'running', word: clock.periodLabel || 'Match', line: running };
  return { state: 'over', word: 'Match over', line: matchStatusLine(record) };
}

/** Seconds a posted result stays on the audience display when nothing sets it. */
export const RESULT_HOLD_SEC = 30;

/**
 * How long a posted result stays up: `?hold=<seconds>` (0 to 300) on this
 * screen, else the host's setting, else 30 s.
 * @param {PublicState} state
 * @param {URLSearchParams} params
 */
export function resultHoldMs(state, params) {
  const raw = params.get('hold');
  const n = raw !== null && raw.trim() !== '' && Number.isFinite(Number(raw)) ? Number(raw) : state.display?.resultHoldSec ?? RESULT_HOLD_SEC;
  return Math.min(Math.max(Number.isFinite(n) ? n : RESULT_HOLD_SEC, 0), 300) * 1000;
}

/**
 * The most recently posted result still inside its hold, for this field.
 * Posting takes a match off the field; this keeps its final score up.
 * @param {PublicState} state
 * @param {Record<string, number>} posted match key to the core time it was posted, in ms
 * @param {number} nowMs
 * @param {number} holdMs
 * @param {string | null} [fieldId]
 * @returns {MatchRecord | null}
 */
export function heldResult(state, posted, nowMs, holdMs, fieldId) {
  /** @type {MatchRecord | null} */
  let best = null;
  let bestAt = -Infinity;
  for (const [key, at] of Object.entries(posted)) {
    if (!(nowMs - at < holdMs) || at > nowMs + 5000) continue;
    const record = state.matches.byKey[key];
    if (!record || record.state !== 'posted' || !state.results[key]) continue;
    if (fieldId && record.match.fieldId !== fieldId) continue;
    if (at > bestAt) {
      best = record;
      bestAt = at;
    }
  }
  return best;
}

/**
 * The match the audience display shows: the one on its field, except that a
 * posted result inside its hold beats a match that is only loaded. Post, then
 * Load next right away, still keeps the final score up for the hold.
 * @param {PublicState} state
 * @param {Record<string, number>} posted match key to the core time it was posted, in ms
 * @param {number} nowMs
 * @param {number} holdMs
 * @param {string | null} [fieldId]
 * @returns {MatchRecord | null}
 */
export function displayRecord(state, posted, nowMs, holdMs, fieldId) {
  const record = matchOnField(state, fieldId);
  const held = heldResult(state, posted, nowMs, holdMs, fieldId);
  if (record && !(held && record.state === 'loaded')) return record;
  return held;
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

/** "Now playing on Field 2: Qualification 4". @param {MatchRecord} record */
export function nowPlayingLine(record) {
  return `${NOW_PLAYING} on Field ${record.match.fieldId}: ${matchTitle(record.match)}`;
}

/**
 * The pit deck: every match on a field first (not yet posted), with what it
 * is doing in words, then the upcoming matches with their start times.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {string | null} [fieldId]
 * @param {LiveScores} [live] Last live scores by match key; an on-field row carries its score.
 * @returns {Array<{ record: MatchRecord, atMs: number | null, label: string, now: string, scores: Record<string, number> | null, scoreKind: 'final' | 'unofficial' | 'live' | null }>}
 */
export function deckRows(state, nowMs, fieldId, live = {}) {
  /** @type {Array<{ record: MatchRecord, atMs: number | null, label: string, now: string, scores: Record<string, number> | null, scoreKind: 'final' | 'unofficial' | 'live' | null }>} */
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
    rows.push({ record, atMs: null, label: '', now: FIELD_NOW[record.state] ?? '', scores, scoreKind: v.kind === 'none' ? null : v.kind });
    seen.add(record.match.matchKey);
  }
  for (const up of upcomingWithTimes(state, nowMs, fieldId)) {
    if (seen.has(up.record.match.matchKey)) continue;
    rows.push({ ...up, now: up.record.state === 'loaded' ? FIELD_NOW.loaded ?? '' : '', scores: null, scoreKind: null });
  }
  return rows;
}

/**
 * The deck's head note: which kind of times its rows show.
 * @param {Array<{ atMs: number | null, label: string, now: string }>} rows
 */
export function deckTimesNote(rows) {
  if (rows.some((r) => !r.now && r.atMs !== null && r.label === ESTIMATE)) return TIMES_ESTIMATED;
  if (rows.some((r) => !r.now && r.atMs !== null)) return TIMES_SCHEDULED;
  return '';
}
