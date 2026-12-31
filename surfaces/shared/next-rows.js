// @ts-check
/**
 * The matches to come as the public screens show them (the audience display,
 * the pit, and the field timer): in the order they are played, bracket matches
 * that wait for a result with them, and one rule for their times. While play
 * is on time a match shows the time the teams were given. Once it is late the
 * screens say ABOUT, rounded up, so a time is never over already.
 * Pure, so tests run it in Node.
 */

import { codeOf, isAgain, seriesOf } from './board-view.js';
import { F, bracketBoard } from './bracket-view.js';
import { laterDay } from './event-time.js';
import { LATE_FROM_MIN, PACE, allianceTeams, aroundBreaks, outOfBreaks, playGap, roundUp, upcomingWithTimes } from './model.js';
import { ESTIMATE } from './says.js';

/**
 * @typedef {import('./model.js').PublicState} PublicState
 * @typedef {import('./model.js').MatchRecord} MatchRecord
 * @typedef {{ id: string, alliance: number | null, teams: string[], from: string, card: import('./board-view.js').CardColor | null, cards: string[] }} RowSide `card`: the yellow the alliance carries. `cards`: the teams that carry one, in qualification.
 * @typedef {{ record: MatchRecord, atMs: number | null, label: string, given: number | null, at: number | null, shown: number | null, about: boolean, late: number | null }} TimedMatch
 *   `given`: the time the teams have. `at`: the time it starts at, to the minute. `shown`: the time to show, with the word ABOUT when `about`.
 *   `late`: minutes behind the given time, null when the times say nothing about today.
 * @typedef {{ key: string, code: string, record: MatchRecord | null, given: number | null, shown: number | null, about: boolean, sides: RowSide[] }} NextRow
 */

export { LATE_FROM_MIN };
const MIN = 60_000;

/**
 * The matches still to play, with the time to show for each. A match after a
 * late one moves with it, as far behind it as it was planned; a long break
 * in the plan takes the delay up.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {string | null} [fieldId]
 * @returns {TimedMatch[]}
 */
export function publicTimes(state, nowMs, fieldId) {
  const list = timesOf(state, nowMs, fieldId);
  const fields = new Set(list.map((u) => u.record.match.fieldId));
  if (fieldId || fields.size < 2) return list;
  // Each field runs on its own: a late one moves nothing on another, and every screen says the same time.
  const own = new Map([...fields].flatMap((f) => (f ? timesOf(state, nowMs, f) : [])).map((u) => [u.record.match.matchKey, u]));
  return list.map((u) => own.get(u.record.match.matchKey) ?? u);
}

/** The times of one field, or of all matches as one line. @param {PublicState} state @param {number} nowMs @param {string | null} [fieldId] @returns {TimedMatch[]} */
function timesOf(state, nowMs, fieldId) {
  /** @type {{ at: number, given: number } | null} */
  let before = null;
  const breaks = state.screens?.crowd?.breaks;
  const out = (/** @type {number} */ ms) => outOfBreaks(breaks, ms);
  const list = upcomingWithTimes(state, nowMs, fieldId).map((u) => {
    const planned = Date.parse(u.record.match.scheduledStart);
    const given = Number.isFinite(planned) ? planned : null;
    if (u.atMs === null) return { ...u, given, at: null };
    let at = Math.max(u.atMs, nowMs);
    if (before) at = Math.max(u.atMs, before.at + (u.label === ESTIMATE || given === null ? 0 : Math.min(playGap(breaks, before.given, given), PACE.maxCycleSec * 1000)));
    if (u.record.state !== 'loaded') at = aroundBreaks(breaks, at, given);
    // A loaded match goes on now, also one played before its turn.
    before = { at: u.record.state === 'loaded' ? nowMs : at, given: given ?? at };
    return { ...u, given, at };
  });
  const behind = (/** @type {{ at: number | null, given: number | null }} */ u) => (u.at === null || u.given === null ? 0 : u.at - u.given);
  const late = list.some((u) => behind(u) >= LATE_FROM_MIN * MIN);
  // The autopilot counts how often the time of the next match moved. After the second time it says that times will follow.
  const time = state.screens?.crowd?.auto?.time;
  const field = time && (state.matches.byKey[time.key]?.match.fieldId ?? null);
  /** Whether the late match moves this one: on the same field, and with a time that does not hold, or would come before the late one's. @param {{ at: number | null, given: number | null, record: MatchRecord }} u */
  const moved = (u) => (u.record.match.fieldId ?? null) === field && (u.given === null || behind(u) > 0 || u.given < (time?.at ?? 0));
  /** ABOUT that time. The match on the field goes on now, break or not, and one that is hardly late keeps the time it was given. @param {typeof list[number]} u @param {number} ms */
  const show = (u, ms) => {
    const free = u.record.state === 'loaded' ? ms : out(ms);
    return free !== ms && u.given !== null && u.at !== null && u.at < free ? { about: false, shown: u.given } : { about: true, shown: free };
  };
  const follow = { about: false, shown: null };
  return list.map((u) => {
    const { at } = u;
    if (time && u.record.match.matchKey === time.key) return { ...u, ...(time.at === null ? follow : show(u, time.at)), late: at === null || u.given === null || laterDay(at, nowMs) ? null : Math.floor(behind({ at, given: u.given }) / MIN) };
    // With no time for the next one there is none for those behind it, and none of them comes before it.
    if (time && at !== null && !laterDay(at, nowMs) && moved(u)) return { ...u, ...(time.at === null ? follow : show(u, Math.max(roundUp(at), time.at))), late: u.given === null ? null : Math.floor(behind({ at, given: u.given }) / MIN) };
    const about = at !== null && (u.given === null || (late && behind({ at, given: u.given }) > 0) || (u.record.state !== 'loaded' && out(u.given) !== u.given));
    return { ...u, ...(about ? show(u, roundUp(at)) : { about, shown: at === null ? null : u.given }), late: at === null || u.given === null || laterDay(at, nowMs) ? null : Math.floor(behind({ at, given: u.given }) / MIN) };
  });
}

/** One side of a row, with the yellow cards it carries from posted matches. @param {PublicState} state @param {string} id @param {number | null} alliance @param {string[]} teams @param {string} [from] @returns {RowSide} */
function rowSide(state, id, alliance, teams, from = '') {
  return { id, alliance, teams, from, card: (alliance === null ? null : state.cards?.alliances[alliance]) ?? null, cards: alliance === null ? teams.filter((t) => state.cards?.teams[t]) : [] };
}

/**
 * The rows of the matches to come. A bracket match that waits for a result
 * stands in its place in the order of play, with where each side comes from.
 * It takes the time of the next one planned, and those behind it move back a
 * match: such a time is ABOUT.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {{ fieldId?: string | null, skip?: (record: MatchRecord) => boolean }} [opts] `skip` leaves out matches shown elsewhere on the screen.
 * @returns {{ rows: NextRow[], late: number | null, about: boolean }} `about` is true on a late day, `late` is for the first row.
 */
export function nextRows(state, nowMs, opts = {}) {
  const list = publicTimes(state, nowMs, opts.fieldId).filter((u) => !opts.skip?.(u.record));
  /** @type {NextRow[]} */
  const known = list.map((u) => {
    const { match } = u.record;
    const alliances = state.playoffs?.byMatch?.[match.matchKey];
    return {
      key: match.matchKey,
      code: codeOf(match) + (isAgain(u.record) ? ' AGAIN' : ''),
      record: u.record,
      given: u.given,
      shown: u.shown,
      about: u.about,
      sides: match.sides.map((s) => rowSide(state, s.id, alliances?.[s.id] ?? null, allianceTeams(state, alliances?.[s.id] ?? null, s.teams))),
    };
  });
  const first = { late: list[0]?.late ?? null, about: list.some((u) => u.about) };
  const boxes = state.playoffs?.bracket ? bracketBoard(state).boxes : [];
  /** A match with no field yet could be on another one than this screen's. */
  const elsewhere = Boolean(opts.fieldId) && Array.isArray(state.event?.fields) && state.event.fields.length > 1;
  const ids = list[0]?.record.match.sides.map((s) => s.id) ?? ['red', 'blue'];
  const open = elsewhere ? [] : boxes.filter((b) => !b.planned || b.red.alliance === null || b.blue.alliance === null);
  if (!open.length) return { rows: known, ...first };

  const place = (/** @type {NextRow} */ r) => {
    const s = r.record ? seriesOf(state, r.key) : null;
    return r.record && !s ? -1 : boxes.findIndex((b) => b.id === (!s ? r.key : s.column === 'finals' ? F : s.seriesId));
  };
  /** @type {NextRow[]} */
  const waiting = open.map((b) => ({ key: b.id, code: b.name, record: null, given: null, shown: null, about: false, sides: ids.map((id) => {
    const { alliance, teams, from } = id === 'red' ? b.red : b.blue;
    return rowSide(state, id, alliance, teams, from);
  }) }));
  const rows = [...known];
  // The core's order stays as it is: a match played again stands behind the next one of its round.
  for (const w of waiting) {
    const i = rows.findIndex((r) => r.record?.state !== 'loaded' && place(r) > place(w));
    rows.splice(i < 0 ? rows.length : i, 0, w);
  }
  const times = known.flatMap((r) => (r.shown === null ? [] : [r.given ?? r.shown])).sort((a, b) => a - b);
  const step = Math.min(...times.slice(1).map((t, i) => t - (times[i] ?? t)).filter((d) => d > 0));
  const gap = rows.findIndex((r) => !r.record);
  const last = rows.reduce((n, r, i) => (r.record ? i : n), -1);
  // With one known time nobody knows how long a match takes, so the ones behind an open one have none.
  let at = rows[gap - 1]?.shown ?? null;
  for (let i = gap; i <= last; i += 1) {
    const r = /** @type {NextRow} */ (rows[i]);
    const next = at === null ? (rows.slice(i).find((x) => x.shown !== null)?.shown ?? null) : at + step;
    at = next === null || !Number.isFinite(step) ? null : Math.max(next, r.shown ?? 0);
    const up = at === null ? null : roundUp(at);
    const shown = up === null ? null : outOfBreaks(state.screens?.crowd?.breaks, up);
    // The ones behind a match that a break moved stay as far apart as before.
    if (shown !== up) at = shown;
    Object.assign(r, { shown, about: at !== null });
  }
  return { rows, ...first };
}
