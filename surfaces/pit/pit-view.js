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

import { afterMatch, barView, boardSides, cardFrame, codeOf, countsWins, finalWords, isAgain, numbersFinals, partOf, plateOf, AGAIN } from '../shared/board-view.js';
import { laterDay, wholeMinute } from '../shared/event-time.js';
import { allianceTeams, deckRows, halfWord, isFun, isPlayoff, isPractice, lastResult, pages, rankingsView, scoreView, sideLabel, teamName } from '../shared/model.js';
import { LATE_FROM_MIN, nextRows } from '../shared/next-rows.js';

/** Rankings rows on a page, matches in the schedule, and teams in a column of the pit list. */
export const PIT_RANKS = 8;
export const PIT_NEXT = 5;
export const PIT_LIST_ROWS = 8;
/** Columns of the pit list. */
export const PIT_LIST_COLUMNS = 6;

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
 * @typedef {{ code: string, time: string, given: string, first: boolean, sides: import('../shared/next-rows.js').RowSide[] }} NextRow
 * @typedef {{ timing?: Timing | null, stopped?: Record<string, number>, labels?: SideLabel[], lost?: boolean, breaks?: boolean, clockText: (ms: number) => string }} PitOptions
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
    const c = cardFrame(card, nowMs, state);
    return { kind: 'card', word: c.kind, message: [c.field, c.message].filter(Boolean).join('  \u00b7  '), back: c.back };
  }

  const code = (/** @type {import('../shared/model.js').Match} */ m) => finalWords(codeOf(m), numbersFinals(state));
  const record = deckRows(state, nowMs, null).find((r) => r.now !== '')?.record;
  if (record) {
    const stoppedAt = opts.stopped?.[record.match.matchKey];
    const lost = Boolean(opts.lost) && record.state === 'running';
    const plate = plateOf(opts.timing ?? null, record, nowMs, { stoppedAt, lost });
    // A screen that does not know when the match was stopped has the word in place of the time.
    if (record.state === 'aborted') Object.assign(plate, plate.dead ? { clock: 'STOPPED', dead: false } : { per: 'STOPPED', sec: '' });
    return { kind: 'field', small: isAgain(record) ? AGAIN : isPractice(record.match) && !isFun(record.match) ? 'PRACTICE' : 'ON FIELD', code: code(record.match), sides: boardSides(state, record, labels), plate, bar: barView(opts.timing ?? null, record, nowMs, stoppedAt), lost };
  }

  const pause = opts.breaks ? state.screens?.break : null;
  if (pause && nowMs < pause.to) return { kind: 'card', word: pause.title.toUpperCase(), message: '', back: `ENDS AT ${opts.clockText(wholeMinute(pause.to))}` };

  const last = lastResult(state, null, labels).record;
  if (last) {
    const sides = scoreView(state, last, {}, labels).sides;
    const won = sides.find((s) => halfWord(s) === 'winner');
    const word = won ? `${sideLabel(won.id, labels).toUpperCase()} WINS` : sides.some((s) => halfWord(s) === 'tie') ? 'TIE' : 'RESULT';
    // Never LAST or FINAL here: beside the FINALS of the table that reads as the end of the event.
    return { kind: 'last', small: 'JUST PLAYED', code: code(last.match), sides: boardSides(state, last, labels, sides, state.results[last.match.matchKey]?.cards ?? []).map((s) => inPickOrder(state, wholeSide(state, s))), plate: { clock: word, icon: 'check', per: '', sec: '', dark: false, dead: false }, bar: [], lost: false };
  }
  return { kind: 'none' };
}

/**
 * The line that calls people to a fun match of the day plan, or says that one was canceled, or '' without one. The core sends it from an hour before.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {Pick<PitOptions, 'clockText'>} opts
 */
export function pitFun(state, nowMs, opts) {
  const fun = state.screens?.fun;
  // A planned block ends with 9 minutes to clear the field, so by then its match was played.
  if (!fun || nowMs >= (fun.notNow ? fun.to : fun.to - 9 * 60_000) || state.alerts.emergency) return '';
  // The strip shows it on the field.
  if (deckRows(state, nowMs, null).some((r) => r.now !== '' && r.record && isFun(r.record.match))) return '';
  if (fun.notNow) return `${fun.title.toUpperCase()}: NOT NOW`;
  return `${fun.title.toUpperCase()}, MEET AT THE FIELD, ABOUT ${opts.clockText(fun.from)}`;
}

/** After a match a side is its whole alliance, with the team that sat out in its place. @param {PublicState} state @param {BoardSide} side @returns {BoardSide} */
function wholeSide(state, side) {
  if (!side.out) return side;
  const more = side.out.split(' ').map((number) => ({ number, name: teamName(state, number), card: state.cards?.teams[number] ?? null, given: false, rank: null, move: 0 }));
  return { ...side, out: '', teams: [...side.teams, ...more] };
}

/** An alliance stands captain first, as in the rows under the strip. @param {PublicState} state @param {BoardSide} side @returns {BoardSide} */
function inPickOrder(state, side) {
  const all = allianceTeams(state, side.alliance, side.teams.map((t) => t.number));
  return side.alliance === null ? side : { ...side, teams: [...side.teams].sort((a, b) => all.indexOf(a.number) - all.indexOf(b.number)) };
}

/**
 * The next matches in the order they are played: the ones not on a field yet,
 * and the bracket matches whose alliances are not known yet, with where each
 * side comes from. `late` is how many minutes behind the first one is, null
 * when the times say nothing about today. `about`: on a late day every time
 * is ABOUT, with the given one beside it.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {PitOptions} opts
 * @returns {{ rows: NextRow[], late: number | null, about: boolean }}
 */
export function pitNext(state, nowMs, opts) {
  const onField = new Set(deckRows(state, nowMs, null).filter((r) => r.now !== '').map((r) => r.record.match.matchKey));
  const { rows, late, about } = nextRows(state, nowMs, { skip: (r) => onField.has(r.match.matchKey) });
  const time = (/** @type {number | null} */ ms) => (ms === null ? '' : [laterDay(ms, nowMs).split(',')[0], opts.clockText(ms)].filter(Boolean).join(' ').toUpperCase());
  return {
    late: late === null ? null : Math.max(0, late),
    about,
    rows: rows.slice(0, PIT_NEXT).map((r, i) => ({
      code: finalWords(r.code, numbersFinals(state)),
      time: r.shown === null ? (state.playoffs?.bracket ? 'TIME LATER' : '') : `${r.about && !about ? 'ABOUT ' : ''}${time(r.shown)}`,
      given: about ? time(r.given) : '',
      first: i === 0,
      sides: r.sides,
    })),
  };
}

/**
 * The words when no match is listed and there is no champion. NO MORE MATCHES
 * only when nothing can follow, or teams pack up too early.
 * @param {PublicState} state
 */
export function noneLeft(state) {
  const bracket = state.playoffs?.bracket;
  const field = Object.values(state.matches.onField).map((k) => (k ? state.matches.byKey[k] : null)).find((r) => r && r.state !== 'posted');
  if (bracket) {
    const finals = /** @type {any[]} */ (bracket.series ?? []).filter((s) => s.column === 'finals');
    if (!field || !finals.some((s) => s.matchKeys?.includes(field.match.matchKey))) return 'NEXT MATCH TO FOLLOW';
    // The final on the field can be the last one, unless two wins are needed and nobody has one.
    return countsWins(state) && !finals.some((s) => typeof s.winner === 'number') ? 'NEXT FINAL TO FOLLOW' : 'ONE MORE FINAL IF NEEDED';
  }
  // Whether playoffs are planned is only known once their roll call or selection began.
  if (state.playoffs) return 'QUALIFICATION DONE, PLAYOFFS NEXT';
  const last = field ?? state.matches.byKey[state.matches.order[state.matches.order.length - 1] ?? ''];
  if (!last || isPlayoff(last.match.level)) return 'NO MORE MATCHES';
  const part = partOf(state, last.match.level);
  return field ? `LAST ${part} MATCH` : `${part} DONE`;
}

/** The tag beside the wall clock: "ON TIME", "12 MIN LATE", or nothing. With a status card up it never says on time. @param {number | null} late @param {boolean} [held] @param {boolean} [minutes] @returns {{ word: string, tone: 'late' | 'ok' } | null} */
export function lateTag(late, held = false, minutes = true) {
  if (late === null || (held && late < LATE_FROM_MIN)) return null;
  if (late < LATE_FROM_MIN) return { word: 'ON TIME', tone: 'ok' };
  return { word: late > 90 || !minutes ? 'RUNNING LATE' : `${late} MIN LATE`, tone: 'late' };
}

/**
 * The standings in pages of PIT_RANKS, the heading of their score, and the match they were worked out after.
 * @param {PublicState} state
 * @returns {{ pages: Array<Array<{ rank: number, team: string, score: string }>>, word: string, asOf: string } | null}
 */
export function rankingsPages(state) {
  const ranks = rankingsView(state);
  if (!ranks) return null;
  return { pages: pages(ranks.rows.map((r) => ({ rank: r.rank, team: r.team, score: r.score })), PIT_RANKS), word: ranks.word, asOf: afterMatch(state) };
}

/**
 * The alliances from the start of the selection, as the audience screen has
 * them, and in the bracket with the ones that have lost their last match
 * marked. Empty before that.
 * @param {PublicState} state
 * @returns {Array<{ alliance: number, teams: string[], out: boolean }>}
 */
export function pitAlliances(state) {
  const series = /** @type {any[]} */ (state.playoffs?.bracket?.series ?? []);
  if (!series.length && !['open', 'final'].includes(state.playoffs?.selection?.status ?? '')) return [];
  const champion = state.playoffs?.bracket?.champion;
  const list = /** @type {Array<{ alliance: number }>} */ (state.playoffs?.selection?.alliances ?? []);
  return list.map((a) => {
    const mine = series.filter((s) => s.red === a.alliance || s.blue === a.alliance);
    const open = mine.some((s) => !['decided', 'notNeeded', 'tied'].includes(s.status));
    // A finalist waits for the last final even while no match of its own is open. With a champion every other alliance is out.
    const out = typeof champion === 'number' ? champion !== a.alliance : !open && mine.some((s) => s.status === 'decided' && s.winner !== a.alliance) && !mine.some((s) => s.column === 'finals');
    return { alliance: a.alliance, teams: allianceTeams(state, a.alliance), out };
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
