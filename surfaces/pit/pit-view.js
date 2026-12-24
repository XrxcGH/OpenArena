// @ts-check
/**
 * What the pit screen shows, as plain data: the strip at the top (the match
 * on the field, or the last result between matches, or the host's status
 * card), the next matches with the first one marked, a page of rankings or
 * the alliances, and the pit list. Pure functions of public state, so tests
 * run them in Node and pit.js only turns them into elements.
 *
 * Privacy: team numbers and team names only, plus pits while the host has the
 * pit list on.
 */

import { afterMatch, barView, boardSides, cardFrame, codeOf, isAgain, plateOf } from '../shared/board-view.js';
import { bracketBoard } from '../shared/bracket-view.js';
import { laterDay } from '../shared/event-time.js';
import { deckRows, halfWord, isPractice, lastResult, pages, rankingsView, scoreView, sideLabel, teamName } from '../shared/model.js';
import { ESTIMATE } from '../shared/says.js';

/** Rankings rows on a page, matches in the schedule, and teams in a column of the pit list. */
export const PIT_RANKS = 8;
export const PIT_NEXT = 5;
export const PIT_LIST_ROWS = 8;
/** Columns of the pit list. */
export const PIT_LIST_COLUMNS = 6;
/** Late from this many minutes on. Under it the pit says on time. */
export const LATE_FROM_MIN = 5;

/**
 * @typedef {import('../shared/model.js').PublicState} PublicState
 * @typedef {import('../shared/model.js').MatchRecord} MatchRecord
 * @typedef {import('../shared/model.js').SideLabel} SideLabel
 * @typedef {import('../shared/clock.js').Timing} Timing
 * @typedef {import('../shared/board-view.js').BoardSide} BoardSide
 * @typedef {import('../shared/board-view.js').PlateView} PlateView
 * @typedef {import('../shared/board-view.js').BarPart} BarPart
 * @typedef {{ kind: 'field' | 'last', small: string, code: string, sides: BoardSide[], plate: PlateView, bar: BarPart[], lost: boolean }} MatchStrip
 * @typedef {{ kind: 'card', word: string, message: string, back: string } | { kind: 'none' } | MatchStrip} PitStrip
 * @typedef {{ id: string, alliance: number | null, teams: string[], from: string }} RowSide
 * @typedef {{ code: string, time: string, first: boolean, sides: RowSide[] }} NextRow
 * @typedef {{ timing?: Timing | null, stopped?: Record<string, number>, labels?: SideLabel[], lost?: boolean, clockText: (ms: number) => string }} PitOptions
 */

/**
 * The strip at the top. A status card from the host (lunch, a field reset)
 * comes first; then the match on a field with its teams and clock; between
 * matches, the last posted result. A score is only ever a posted one.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {PitOptions} opts
 * @returns {PitStrip}
 */
export function pitStrip(state, nowMs, opts) {
  const labels = opts.labels ?? [];
  const card = state.alerts.statusCard;
  if (card) {
    const c = cardFrame(card, nowMs);
    return { kind: 'card', word: c.kind, message: c.message, back: c.back };
  }

  const record = deckRows(state, nowMs, null).find((r) => r.now !== '')?.record;
  if (record) {
    const stoppedAt = opts.stopped?.[record.match.matchKey];
    const lost = Boolean(opts.lost) && record.state === 'running';
    const plate = plateOf(opts.timing ?? null, record, nowMs, { stoppedAt, lost });
    if (record.state === 'aborted' && !plate.dead) Object.assign(plate, { per: 'STOPPED', sec: '' });
    return { kind: 'field', small: isPractice(record.match) ? 'PRACTICE' : 'ON FIELD', code: codeOf(record.match), sides: boardSides(state, record, labels), plate, bar: barView(opts.timing ?? null, record, nowMs, stoppedAt), lost };
  }

  const last = lastResult(state, null, labels).record;
  if (last) {
    const sides = scoreView(state, last, {}, labels).sides;
    const won = sides.find((s) => halfWord(s) === 'winner');
    const word = won ? `${sideLabel(won.id, labels).toUpperCase()} WINS` : sides.some((s) => halfWord(s) === 'tie') ? 'TIE' : 'RESULT';
    // Never LAST or FINAL here: beside the FINALS of the table that reads as the end of the event.
    return { kind: 'last', small: 'JUST PLAYED', code: codeOf(last.match), sides: boardSides(state, last, labels, sides, state.results[last.match.matchKey]?.cards ?? []), plate: { clock: word, icon: 'check', per: '', sec: '', dark: false, dead: false }, bar: [], lost: false };
  }
  return { kind: 'none' };
}

/**
 * The next matches: the ones not on a field yet, in order, then the bracket
 * matches whose alliances are not known yet, with where each side comes from.
 * `late` is how many minutes behind the first one is, null when the times
 * say nothing about today.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {PitOptions} opts
 * @returns {{ rows: NextRow[], late: number | null }}
 */
export function pitNext(state, nowMs, opts) {
  const deck = deckRows(state, nowMs, null).filter((r) => r.now === '');
  const bracket = Boolean(state.playoffs?.bracket);
  /** @type {NextRow[]} */
  const rows = deck.slice(0, PIT_NEXT).map((r, i) => {
    const alliances = state.playoffs?.byMatch?.[r.record.match.matchKey];
    const day = laterDay(r.atMs, nowMs).split(',')[0];
    return {
      code: codeOf(r.record.match) + (isAgain(r.record) ? ' AGAIN' : ''),
      time: r.atMs === null ? (bracket ? 'TIME LATER' : '') : [day, opts.clockText(r.atMs)].filter(Boolean).join(' ').toUpperCase(),
      first: i === 0,
      sides: boardSides(state, r.record, []).map((s) => ({ id: s.id, alliance: alliances?.[s.id] ?? null, teams: s.teams.map((t) => t.number), from: '' })),
    };
  });
  if (state.playoffs?.bracket) {
    const ids = deck[0]?.record.match.sides.map((s) => s.id) ?? ['red', 'blue'];
    for (const box of bracketBoard(state).boxes) {
      if (rows.length >= PIT_NEXT) break;
      if (box.red.alliance !== null && box.blue.alliance !== null) continue;
      rows.push({ code: box.name, time: 'TIME LATER', first: false, sides: ids.map((id) => ({ id, alliance: (id === 'red' ? box.red : box.blue).alliance, teams: (id === 'red' ? box.red : box.blue).teams, from: (id === 'red' ? box.red : box.blue).from })) });
    }
  }
  const first = deck[0];
  const planned = first ? Date.parse(first.record.match.scheduledStart) : NaN;
  const known = first && first.atMs !== null && Number.isFinite(planned) && !laterDay(first.atMs, nowMs);
  // An estimate is late by how far it is behind the plan; any other time by how far it is in the past.
  const late = known ? Math.max(0, Math.floor(((first.label === ESTIMATE ? /** @type {number} */ (first.atMs) : nowMs) - planned) / 60_000)) : null;
  return { rows, late };
}

/** The tag beside the wall clock: "ON TIME", "12 MIN LATE", or nothing. With a status card up it never says on time. @param {number | null} late @param {boolean} [held] @returns {{ word: string, tone: 'late' | 'ok' } | null} */
export function lateTag(late, held = false) {
  if (late === null || (held && late < LATE_FROM_MIN)) return null;
  if (late < LATE_FROM_MIN) return { word: 'ON TIME', tone: 'ok' };
  return { word: late > 90 ? 'RUNNING LATE' : `${late} MIN LATE`, tone: 'late' };
}

/**
 * The standings in pages of PIT_RANKS, and the match they were worked out after.
 * @param {PublicState} state
 * @returns {{ pages: Array<Array<{ rank: number, team: string, score: string }>>, asOf: string } | null}
 */
export function rankingsPages(state) {
  const ranks = rankingsView(state);
  if (!ranks) return null;
  return { pages: pages(ranks.rows.map((r) => ({ rank: r.rank, team: r.team, score: r.score })), PIT_RANKS), asOf: afterMatch(state) };
}

/**
 * The alliances once the bracket is out, with the ones that have lost their
 * last match marked. Empty before that.
 * @param {PublicState} state
 * @returns {Array<{ alliance: number, teams: string[], out: boolean }>}
 */
export function pitAlliances(state) {
  const series = /** @type {any[]} */ (state.playoffs?.bracket?.series ?? []);
  if (!series.length) return [];
  const champion = state.playoffs?.bracket?.champion;
  const list = /** @type {Array<{ alliance: number, lineup: string[] }>} */ (state.playoffs?.selection?.alliances ?? []);
  return list.map((a) => {
    const mine = series.filter((s) => s.red === a.alliance || s.blue === a.alliance);
    const open = mine.some((s) => s.status !== 'decided' && s.status !== 'notNeeded');
    // A finalist waits for the last final even while no match of its own is open.
    const out = champion !== a.alliance && !open && mine.some((s) => s.status === 'decided' && s.winner !== a.alliance) && (typeof champion === 'number' || !mine.some((s) => s.column === 'finals'));
    return { alliance: a.alliance, teams: a.lineup, out };
  });
}

/**
 * The pit list in pages, by team number, one area at a time. Empty while the
 * host has the list off or no team has a pit. A page fills down, then across.
 * @param {PublicState} state
 * @param {number} [each] Teams on a page.
 * @returns {{ pages: Array<{ area: string, teams: Array<{ team: string, name: string, pit: string }> }>, missing: boolean }}
 */
export function pitListPages(state, each = PIT_LIST_ROWS * PIT_LIST_COLUMNS) {
  const byTeam = state.pits?.byTeam ?? {};
  /** @type {Map<string, Array<{ team: string, name: string, pit: string }>>} */
  const areas = new Map();
  for (const [team, { area, pit }] of Object.entries(byTeam)) areas.set(area, [...(areas.get(area) ?? []), { team, name: teamName(state, team), pit }]);
  /** @param {string} a @param {string} b */
  const inOrder = (a, b) => a.localeCompare(b, 'en', { numeric: true });
  const lists = [...areas].sort(([a], [b]) => inOrder(a, b)).map(([area, teams]) => ({ area, teams: teams.sort((a, b) => inOrder(a.team, b.team)) }));
  return {
    pages: lists.flatMap((l) => pages(l.teams, each).map((teams) => ({ area: l.area, teams }))),
    missing: Object.keys(state.teams ?? {}).some((t) => !byTeam[t]),
  };
}

/**
 * The turns of the screen: after each page of rankings comes the pit list,
 * each going through its own pages in order. With more pages of rankings the
 * pit list starts over early. With more pit pages they are shared out over
 * the rankings, so no page comes back later than after one turn of all pages.
 * The number at the end keeps each turn apart, so the Rotator can find its
 * place again.
 * @param {number} rankPages
 * @param {number} pitPages
 * @returns {string[]} "0 0" for the first rankings page, "pits 0 0" for the first pit page
 */
export function pitTurns(rankPages, pitPages) {
  const turns = [];
  if (rankPages && pitPages > rankPages) {
    for (let i = 0, pit = 0; i < rankPages; i += 1) {
      turns.push(`${i} 0`);
      for (; pit < Math.floor(((i + 1) * pitPages) / rankPages); pit += 1) turns.push(`pits ${pit} 0`);
    }
    return turns;
  }
  // Until both are at their first page again.
  for (let i = 0; i === 0 || (rankPages && i % rankPages) || (pitPages && i % pitPages); i += 1) {
    if (rankPages) turns.push(`${i % rankPages} ${Math.floor(i / rankPages)}`);
    if (pitPages) turns.push(`pits ${i % pitPages} ${Math.floor(i / pitPages)}`);
  }
  return turns;
}
