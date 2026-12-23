// @ts-check
/**
 * What the pit screen shows, as plain data: the now strip (the match on the
 * field, or the last result between matches, or the host's status card),
 * the on-deck card, one page of rankings or of the pit list, and the schedule
 * with the on-deck row marked. Pure functions of public state, so tests run them in Node and
 * pit.js only turns them into elements.
 *
 * Privacy: team numbers and team names only, plus pits while the host has the
 * pit list on.
 */

import { clockView } from '../shared/clock.js';
import { laterDay } from '../shared/event-time.js';
import {
  PIT_LIST_ROWS,
  PIT_RANK_ROWS,
  PIT_SCHEDULE_ROWS,
  allPlayed,
  deckRows,
  deckTimesNote,
  dqDecided,
  fieldLabel,
  isPractice,
  lastResult,
  matchShort,
  matchViewKind,
  pages,
  plainSides,
  rankingsView,
  returnLine,
  shownScoreView,
  sideLabel,
  statusTag,
  teamName,
} from '../shared/model.js';
import { ARENA_WORDS, PIT_WORDS, SAYS, STATUS_CARD_LABELS, nowCardLine, onDeckNote, pageOf } from '../shared/says.js';

/** The letters that fit the first card's line of words, and the note above the schedule. */
const CARD_LINE = 51;
const NOTE_LINE = 35;

/**
 * @typedef {import('../shared/model.js').PublicState} PublicState
 * @typedef {import('../shared/model.js').SideLabel} SideLabel
 * @typedef {import('../shared/model.js').LiveScores} LiveScores
 * @typedef {import('../shared/clock.js').Timing} Timing
 * @typedef {{ id: string, label: string, word: string, alliance: number | null, score: number }} MiniSide
 * @typedef {{
 *   kind: 'match' | 'last' | 'card' | 'none',
 *   label: string,
 *   short: string,
 *   sides: MiniSide[] | null,
 *   time: string,
 *   timeLabel: string,
 *   line: string,
 * }} NowCard
 * @typedef {{ label: string, short: string, time: string, timeLabel: string }} DeckCard
 * @typedef {{ short: string, time: string, here: boolean, sides: Array<{ id: string, teams: string[], alliance: number | null }> }} ScheduleRow
 * @typedef {{
 *   timing?: Timing | null,
 *   live?: LiveScores,
 *   stopped?: Record<string, number>,
 *   labels?: SideLabel[],
 *   clockText: (ms: number) => string,
 * }} PitOptions
 */

/**
 * The first card of the now strip. A status card from the host (lunch, a
 * field reset) comes first; then the match on a field with its score and
 * clock; between matches, the last result with Final.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {PitOptions} opts
 * @returns {NowCard}
 */
export function nowCard(state, nowMs, opts) {
  const labels = opts.labels ?? [];
  const card = state.alerts.statusCard;
  if (card) {
    // The message takes the card's width; when it ends goes in the line of words above it.
    const label = nowCardLine([STATUS_CARD_LABELS[card.kind] ?? STATUS_CARD_LABELS.custom ?? '', returnLine(card, nowMs, opts.clockText)]);
    return { kind: 'card', label, short: '', sides: null, time: '', timeLabel: '', line: card.message };
  }

  const onField = deckRows(state, nowMs, null, opts.live ?? {}).find((r) => r.now !== '');
  if (onField) {
    const record = onField.record;
    // A committed match held for the post shows the last live score, marked unofficial, or teams only.
    const view = shownScoreView(state, record, opts.live ?? {}, labels);
    const kind = matchViewKind(record, view, state);
    const practice = isPractice(record.match);
    const clock = clockView(opts.timing ?? null, record, nowMs, opts.stopped?.[record.match.matchKey]);
    // The view's label names a playoff alliance: "Red, alliance 1".
    const alliances = state.playoffs?.byMatch?.[record.match.matchKey];
    const sides = view.kind === 'none' ? null : view.sides.map((s) => ({ id: s.id, label: s.label, word: sideLabel(s.id, labels), alliance: allianceNumber(alliances?.[s.id]), score: s.score ?? 0 }));
    const field = Object.values(state.matches.onField).filter(Boolean).length > 1 ? fieldLabel(state, record.match.fieldId) : '';
    const unofficial = sides && (view.kind === 'live' || view.kind === 'unofficial') ? PIT_WORDS.scoreUnofficial : '';
    /** @type {string[]} */
    let words;
    let time = '';
    let timeLabel = '';
    if (kind === 'live') {
      words = [clock.periodLabel || ARENA_WORDS.liveScore, practice ? ARENA_WORDS.practiceTag : unofficial];
      time = clock.text;
    } else {
      words = [statusTag(kind, { practice, state: record.state })?.word ?? '', practice ? '' : unofficial];
      if (kind === 'setup' || kind === 'replay') {
        time = clock.text;
        timeLabel = ARENA_WORDS.matchLength;
      } else if (kind === 'stopped' && clock.text) {
        time = clock.text;
        timeLabel = ARENA_WORDS.timeLeft;
      }
    }
    // A line too long for the card leaves out the period or the state, then the field, never that the score is
    // unofficial or does not count.
    const kept = words[1] || (kind === 'live' ? '' : words[0] ?? '');
    const lines = [[field, ...words], [field, kept], [kept]].map((parts) => nowCardLine([ARENA_WORDS.now, ...parts]));
    const label = lines.find((line) => line.length <= CARD_LINE) ?? lines[2] ?? '';
    return { kind: 'match', label, short: matchShort(record.match), sides, time, timeLabel, line: '' };
  }

  const last = lastResult(state, null, labels);
  const result = last.record ? state.results[last.record.match.matchKey] : undefined;
  if (last.record && result) {
    const alliances = state.playoffs?.byMatch?.[last.record.match.matchKey];
    const sides = plainSides(state, last.record, labels).map((s) => ({
      id: s.id,
      label: s.label,
      word: sideLabel(s.id, labels),
      alliance: allianceNumber(alliances?.[s.id]),
      score: result.sides.find((x) => x.id === s.id)?.score ?? 0,
    }));
    return { kind: 'last', label: nowCardLine([PIT_WORDS.lastResult, dqDecided(result, labels) || ARENA_WORDS.final]), short: matchShort(last.record.match), sides, time: '', timeLabel: '', line: '' };
  }
  return { kind: 'none', label: ARENA_WORDS.now, short: '', sides: null, time: '', timeLabel: '', line: SAYS.noMatch.what };
}

/**
 * The on-deck card: the first upcoming match not on a field yet, with its
 * start time and whether that time is an estimate. The day of a match on
 * a later day stands in place of the call to queuing. Null when none is left.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {PitOptions} opts
 * @returns {DeckCard | null}
 */
export function deckCard(state, nowMs, opts) {
  const row = deckRows(state, nowMs, null).find((r) => r.onDeck);
  if (!row) return null;
  return {
    label: nowCardLine([ARENA_WORDS.onDeck, laterDay(row.atMs, nowMs) || ARENA_WORDS.reportToQueuing]),
    short: matchShort(row.record.match),
    time: row.atMs === null ? '' : opts.clockText(row.atMs),
    timeLabel: row.atMs === null ? '' : row.label,
  };
}

/**
 * The schedule column: the matches not on a field yet, in order, the
 * on-deck one marked, with the note above it ("Field 1 \u00b7 Q15 on deck").
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {PitOptions} opts
 * @returns {{ rows: ScheduleRow[], note: string, timesNote: string, sides: Array<{ id: string, label: string }>, teams: number }}
 */
export function scheduleView(state, nowMs, opts) {
  const labels = opts.labels ?? [];
  const deck = deckRows(state, nowMs, null).filter((r) => r.now === '');
  const shown = deck.slice(0, PIT_SCHEDULE_ROWS);
  const rows = shown.map((r) => {
    // A playoff match names each side's alliance; null outside the playoffs.
    const alliances = state.playoffs?.byMatch?.[r.record.match.matchKey];
    return {
      short: matchShort(r.record.match),
      time: r.atMs === null ? '' : opts.clockText(r.atMs),
      here: r.onDeck,
      sides: r.record.match.sides.map((s) => ({ id: s.id, teams: [...s.teams], alliance: allianceNumber(alliances?.[s.id]) })),
    };
  });
  const fields = [...new Set(shown.map((r) => r.record.match.fieldId))];
  const onDeck = shown.find((r) => r.onDeck);
  const field = fields.length === 1 && fields[0] ? fieldLabel(state, fields[0]) : '';
  const full = nowCardLine([field, onDeck ? onDeckNote(matchShort(onDeck.record.match)) : '']);
  // The on-deck card names the match too, so a note with no room keeps the field.
  const note = allPlayed(state) ? SAYS.allPlayed.what : field && full.length > NOTE_LINE ? field : full;
  const ids = shown[0]?.record.match.sides.map((s) => s.id) ?? [];
  const teams = shown.reduce((max, r) => Math.max(max, ...r.record.match.sides.map((s) => s.teams.length)), 0);
  return { rows, note, timesNote: deckTimesNote(shown, nowMs), sides: ids.map((id) => ({ id, label: sideLabel(id, labels) })), teams };
}

/** An alliance number from the playoffs' by-match map, or null. @param {unknown} v @returns {number | null} */
function allianceNumber(v) {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number.parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * The rankings column: the standings in pages of PIT_RANK_ROWS, with the
 * note above it ("After Q14", and "1 of 2" when there are pages).
 * @param {PublicState} state
 * @returns {{ pages: Array<Array<{ rank: number, team: string, name: string, score: string, record: string, top: boolean }>>, asOf: string, label: string } | null}
 */
export function rankingsPages(state) {
  const ranks = rankingsView(state);
  if (!ranks) return null;
  const key = state.rankings.standings?.asOfMatch;
  const asOfRecord = key ? state.matches.byKey[key] : undefined;
  const rows = ranks.rows.map((r) => ({ rank: r.rank, team: r.team, name: r.name, score: r.score, record: r.record, top: r.top }));
  return { pages: pages(rows, PIT_RANK_ROWS), asOf: asOfRecord ? `After ${matchShort(asOfRecord.match)}` : '', label: ranks.label };
}

/**
 * The rankings note for one page: "After Q14 \u00b7 1 of 2".
 * @param {string} asOf
 * @param {number} page 0-based
 * @param {number} total
 */
export function rankingsNote(asOf, page, total) {
  return nowCardLine([asOf, total > 1 ? pageOf(page + 1, total) : '']);
}

/** More pages than this, and the pit list leaves out the names to hold twice the teams, when that saves a page. */
const PAGES_WITH_NAMES = 2;

/**
 * The pit list in pages, by team number, one area at a time. Empty while the
 * host has the list off or no team has a pit. `across` is how many teams share
 * a row; a page fills down, then across.
 * @param {PublicState} state
 * @param {boolean} wide The list has the whole width of a wide screen.
 * @returns {{ pages: Array<{ area: string, teams: Array<{ team: string, name: string, pit: string }> }>, names: boolean, across: number, missing: boolean }}
 */
export function pitListPages(state, wide) {
  const byTeam = state.pits?.byTeam ?? {};
  /** @type {Map<string, Array<{ team: string, name: string, pit: string }>>} */
  const areas = new Map();
  for (const [team, { area, pit }] of Object.entries(byTeam)) areas.set(area, [...(areas.get(area) ?? []), { team, name: teamName(state, team), pit }]);
  /** @param {string} a @param {string} b */
  const inOrder = (a, b) => a.localeCompare(b, 'en', { numeric: true });
  const lists = [...areas].sort(([a], [b]) => inOrder(a, b)).map(([area, teams]) => ({ area: areas.size > 1 ? area : '', teams: teams.sort((a, b) => inOrder(a.team, b.team)) }));
  let across = wide ? 2 : 1;
  /** @param {number} each */
  const pagesOf = (each) => lists.reduce((n, l) => n + Math.ceil(l.teams.length / (each * PIT_LIST_ROWS)), 0);
  // Small areas take a page each with or without names, so the names stay.
  const names = pagesOf(across) <= Math.max(PAGES_WITH_NAMES, pagesOf(across * 2));
  if (!names) across *= 2;
  return {
    pages: lists.flatMap((l) => pages(l.teams, across * PIT_LIST_ROWS).map((teams) => ({ area: l.area, teams }))),
    names,
    across,
    missing: Object.keys(state.teams ?? {}).some((t) => !byTeam[t]),
  };
}

/**
 * The turns of the left part: after each page of rankings comes the pit list,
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
