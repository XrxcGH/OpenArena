// @ts-check
/**
 * What the board screens show (the audience display, the pit, and the field
 * timer), as plain data: match codes and round names, the two sides, the
 * clock plate, the period bar, and the posted result with its score cards
 * and ranking points. Pure, so tests run it in Node; board.js draws it.
 *
 * Card marks and a team that sits out are drawn only when the core sends them:
 * `cards` of the state and of a posted result, and `sitsOut` beside the
 * alliances of a playoff match.
 */

import { clockView, formatClock, startMs } from './clock.js';
import { goalAt } from './goal-shifts.js';
import { laterDay, timeText } from './event-time.js';
import { allianceTeams, fieldLabel, halfWord, hasStarted, isFun, isPlayoff, isPractice, matchShort, matchTitle, plainSides, railView, sideLabel, breakdownView, teamName } from './model.js';
import { BRACKETS, bracketBoard } from './bracket-view.js';
import { STATUS_CARD_LABELS } from './says.js';

/**
 * @typedef {import('./model.js').PublicState} PublicState
 * @typedef {import('./model.js').MatchRecord} MatchRecord
 * @typedef {import('./model.js').MatchResult} MatchResult
 * @typedef {import('./model.js').SideLabel} SideLabel
 * @typedef {import('./model.js').SideView} SideView
 * @typedef {import('./clock.js').Timing} Timing
 * @typedef {import('./icons.js').IconName} IconName
 * @typedef {'yellow' | 'red'} CardColor
 * @typedef {{ side: string, team: string | null, card: CardColor }} GivenCard A card in a posted result.
 * @typedef {{ number: string, name: string, card: CardColor | null, given: boolean, rank: number | null, move: number }} BoardTeam
 *   `given`: the card is from this match and is written in words; else it is a yellow carried from an earlier one. `move`: places up after this match, below 0 for down.
 * @typedef {{ count: number, word: string, icon: IconName, open: boolean, aim: boolean, known: boolean }} PieceChip The game pieces of a side: "58 FUEL". `open`: its goal counts now. `aim`: it is active too. `known`: false while a match runs and nobody said whose goal is active.
 * @typedef {{ id: string, word: string, alliance: number | null, card: CardColor | null, given: boolean, score: number | null, pieces: PieceChip | null, teams: BoardTeam[], out: string, hidden: boolean }} BoardSide `hidden`: its lineup is not public yet, so the teams are the whole alliance.
 * @typedef {{ clock: string, icon: IconName, per: string, sec: string, dark: boolean, dead: boolean }} PlateView
 * @typedef {{ id: string, label: string, icon: IconName | null, flex: number, state: 'done' | 'now' | 'next', fill: number, half: string }} BarPart
 */

/** The match's short name with no "replay": "Q14", "M13", "F1", "P3". A replay is said beside it. @param {import('./model.js').Match} match */
export function codeOf(match) {
  if (isFun(match)) return 'FUN';
  return isPractice(match) ? `P${match.number}` : (matchShort(match).split(' ')[0] ?? '');
}

/** The mark for the cards one team or one alliance got: red over yellow. @param {GivenCard[]} cards @returns {CardColor | null} */
const cardOf = (cards) => (cards.some((c) => c.card === 'red') ? 'red' : cards.length ? 'yellow' : null);

/** A bracket match played again after a tie, or any match the desk replays. @param {MatchRecord} record */
export function isAgain(record) {
  return record.isReplay || record.state === 'replayPending' || (record.match.set !== undefined && record.match.number > 1);
}

/** The bracket series of a match, or null. @param {PublicState} state @param {string} matchKey */
export function seriesOf(state, matchKey) {
  const list = /** @type {any[]} */ (state.playoffs?.bracket?.series ?? []);
  return list.find((s) => s.matchKeys?.includes(matchKey)) ?? null;
}

/** The finals that count wins: first to two. @param {PublicState} state */
export function countsWins(state) {
  return /** @type {any[]} */ (state.playoffs?.bracket?.series ?? []).filter((s) => s.column === 'finals' && !/^OT/.test(s.seriesId)).length >= 3;
}

/** The finals have numbers: they count wins, or a second one is planned. A final that may be the only one has none. @param {PublicState} state */
export function numbersFinals(state) {
  const finals = /** @type {any[]} */ (state.playoffs?.bracket?.series ?? []).filter((s) => s.column === 'finals');
  return countsWins(state) || finals.slice(1).some((s) => s.matchKeys?.length > 0);
}

/** "FINAL 2" for F2, which reads as field 2. @param {string} code @param {boolean} counts True when the finals have numbers. */
export const finalWords = (code, counts) => code.replace(/^F(\d)/, (_, n) => (n === '1' && !counts ? 'FINAL' : `FINAL ${n}`));

/** A match that is played a second time. REPLAY is the word for a video. */
export const AGAIN = 'PLAYED AGAIN';

/** "UPPER ROUND 2" for a bracket match, "FIRST TO 2 WINS" for such a final, else empty. @param {PublicState} state @param {MatchRecord} record */
export function roundOf(state, record) {
  const s = isPlayoff(record.match.level) ? seriesOf(state, record.match.matchKey) : null;
  let word = '';
  if (s?.column === 'finals') word = countsWins(state) ? 'FIRST TO 2 WINS' : '';
  else if (s) {
    const col = BRACKETS[state.playoffs.bracket.formatId]?.at[s.seriesId]?.[0];
    word = `${s.column === 'lower' ? 'LOWER' : 'UPPER'}${col === undefined ? ' BRACKET' : ` ROUND ${col + 1}`}`;
  }
  return [word, isAgain(record) ? AGAIN : ''].filter(Boolean).join(', ');
}

/** True for a final that decides the event unless it makes a second one: it has no number. @param {PublicState} state @param {import('./model.js').Match} match */
function onlyFinal(state, match) {
  return match.level === 'final' && match.set === 1 && seriesOf(state, match.matchKey)?.column === 'finals' && !numbersFinals(state);
}

/** The header's match name: "QUALIFICATION 14", "M8", "FINAL 1", or "FINAL" when there may be only one. @param {PublicState} state @param {import('./model.js').Match} match */
export function boardTitle(state, match) {
  if (onlyFinal(state, match)) return 'FINAL';
  if (match.level === 'playoff' && match.set !== undefined) return codeOf(match);
  return matchTitle(match).replace(/ \(tie replay.*\)$/, '').toUpperCase();
}

/** The kind of match, for "UP NEXT": "QUALIFICATION", "PRACTICE", "UPPER ROUND 2". @param {PublicState} state @param {MatchRecord} record */
export function kindOf(state, record) {
  if (isPlayoff(record.match.level)) return roundOf(state, record).replace(/(, )?PLAYED AGAIN$/, '') || 'FINAL';
  return matchTitle(record.match).replace(/ [\d-]+$/, '').toUpperCase();
}

/** The part of the event a screen is in, from the level of its next match. @param {PublicState} state @param {string} [level] Empty when no match is left. */
export function partOf(state, level = '') {
  if (level === 'practice') return 'PRACTICE';
  if (level === 'playoff' || (!level && state.playoffs?.bracket)) return 'PLAYOFFS';
  return level || state.matches.order.length ? 'QUALIFICATION' : '';
}

/** The match the rankings were worked out after: "AFTER Q16". @param {PublicState} state */
export function afterMatch(state) {
  const key = state.rankings.standings?.asOfMatch;
  const last = key ? state.matches.byKey[key] : undefined;
  return last ? `AFTER ${matchShort(last.match).toUpperCase()}` : '';
}

/** Where a delay is, only when the event has more than one field. @param {PublicState} state @param {string | null | undefined} fieldId */
const delayField = (state, fieldId) => (fieldId ? fieldTag(state, fieldId) : fieldId === null && Array.isArray(state.event?.fields) && state.event.fields.length > 1 ? 'All fields' : '');

/** The field's name, only when the event has more than one. @param {PublicState} state @param {string} fieldId */
export function fieldTag(state, fieldId) {
  return Array.isArray(state.event?.fields) && state.event.fields.length > 1 ? fieldLabel(state, fieldId) : '';
}

/**
 * Both sides of a match for the board: the side word, its alliance in the
 * playoffs, and its teams. A card mark is the yellow a team or an alliance
 * carries from a posted match. With `given`, the cards of a posted result come
 * before it, and those are written in words.
 * @param {PublicState} state
 * @param {MatchRecord} record
 * @param {SideLabel[]} labels
 * @param {Array<{ id: string, score: number | null }> | null} [scores]
 * @param {GivenCard[] | null} [given]
 * @returns {BoardSide[]}
 */
export function boardSides(state, record, labels, scores = null, given = null) {
  const alliances = state.playoffs?.byMatch?.[record.match.matchKey];
  /** @param {GivenCard[]} mine @param {CardColor | null | undefined} carried */
  const card = (mine, carried) => ({ card: cardOf(mine) ?? carried ?? null, given: mine.length > 0 });
  return plainSides(state, record, labels).map((side) => {
    const alliance = alliances?.[side.id] ?? null;
    const sits = /** @type {string[]} */ (alliances?.sitsOut?.[side.id] ?? []);
    const listed = allianceTeams(state, alliance, side.teams.map((t) => t.number));
    // Without a list of the alliance the order of the numbers gives nothing away.
    const all = sits.every((t) => listed.includes(t)) ? listed : [...new Set([...listed, ...sits])].sort((a, b) => Number(a) - Number(b));
    // Who sits out is secret until the field is set. Nothing tells a screen when that is, so it waits for the start.
    const hidden = !hasStarted(record) && alliance !== null && all.length > 2;
    // Captain first, before the start and after it: a match never changes its order on a screen.
    const teams = hidden ? all.map((number) => ({ number, name: teamName(state, number) })) : alliance === null ? side.teams : [...side.teams].sort((a, b) => listed.indexOf(a.number) - listed.indexOf(b.number));
    return {
      id: side.id,
      word: record.match.fun?.sideNames[side.id] ?? sideLabel(side.id, labels).toUpperCase(),
      alliance,
      ...card((given ?? []).filter((c) => c.side === side.id && c.team === null), alliance === null ? null : state.cards?.alliances[alliance]),
      score: scores?.find((s) => s.id === side.id)?.score ?? null,
      pieces: null,
      teams: teams.map((t) => ({ number: t.number, name: t.name, ...card((given ?? []).filter((c) => c.team === t.number), state.cards?.teams[t.number]), rank: null, move: 0 })),
      out: hidden ? '' : sits.join(' '),
      hidden,
    };
  });
}

/**
 * The live sides with the game pieces each of them has, and whether its goal
 * counts now. Without a live count there is no chip, and with a clock that
 * does not run, or before anybody said whose goal is first, none is marked.
 * @param {BoardSide[]} sides
 * @param {(Timing & BoardPack) | null} pack
 * @param {MatchRecord} record
 * @param {Array<{ id: string, pieces?: number }> | null} live
 * @param {number | null} nowMs Null when the clock of the match does not run, or may be wrong.
 * @returns {BoardSide[]}
 */
export function withPieces(sides, pack, record, live, nowMs) {
  const p = pack?.pieces;
  if (!p) return sides;
  const elapsed = nowMs !== null && record.state === 'running' && record.startedAt ? (nowMs - startMs(record.startedAt)) / 1000 : null;
  const turns = Boolean(pack.goalShifts) && elapsed !== null && pack.periods.some((x) => elapsed >= x.startSec && elapsed < x.endSec);
  return sides.map((side) => {
    const count = live?.find((s) => s.id === side.id)?.pieces;
    if (count === undefined) return side;
    const goal = elapsed === null ? null : goalAt(pack.goalShifts, pack.periods, elapsed, side.id, record.goalFirst?.side);
    return { ...side, pieces: { count, word: count === 1 ? p.one : p.label, icon: /** @type {IconName} */ (p.icon), open: Boolean(goal && (goal.on || goal.late)), aim: Boolean(goal?.on), known: goal !== null || !turns } };
  });
}

// ---- Times and the status card ------------------------------------------

/** A start or wall time for the board: "10:42", with no day period. @param {number} ms */
export function clockTime(ms) {
  return timeText(ms).replace(/[^\d:]/g, '');
}

/** `clockTime`, with the weekday when that is a later day: "Mon 9:00". @param {number} ms @param {number} nowMs */
export function dayTime(ms, nowMs) {
  return [laterDay(ms, nowMs).split(',')[0], clockTime(ms)].filter(Boolean).join(' ');
}

/**
 * The host's status card: its kind, when play goes on, and the host's words.
 * A return time that has passed says "Back soon", never a time that was wrong.
 * `field` is the field a delay is on, when the event has more than one.
 * @param {{ kind: string, message: string, returnAt: string | null, fieldId?: string | null }} card
 * @param {number} nowMs
 * @param {PublicState | null} [state]
 */
export function cardFrame(card, nowMs, state = null) {
  const at = card.returnAt ? Date.parse(card.returnAt) : NaN;
  const kind = (STATUS_CARD_LABELS[card.kind] ?? 'Announcement').toUpperCase();
  return { kind, back: !Number.isFinite(at) ? '' : at <= nowMs ? 'BACK SOON' : `BACK AT ${dayTime(at, nowMs).toUpperCase()}`, message: card.message, field: state ? delayField(state, card.fieldId).toUpperCase() : '' };
}

// ---- The clock plate and the period bar ----------------------------------

/** A skipped period up to this long (the pause after AUTO) has no part of its own on the bar. */
const SHORT_GAP_SEC = 5;

/** A period's word on the plate. TELEOP before the SHIFTS is the transition. @param {import('./clock.js').Period} p @param {Timing} timing */
function periodWord(p, timing) {
  if (p.id === 'teleop' && timing.periods.some((x) => x.id === 'shift1')) return 'TRANSITION';
  return (p.label.split(',')[0] ?? '').toUpperCase();
}

/** ":17", or "1:17" from a minute up. @param {number} sec */
const secText = (sec) => (sec >= 60 ? formatClock(sec) : `:${String(sec).padStart(2, '0')}`);

/**
 * The clock plate of a match on a field. `lost` is true once the link has
 * been down too long to know the time: it then shows dashes, never a clock
 * that may be wrong.
 * @param {Timing | null} timing
 * @param {MatchRecord} record
 * @param {number} nowMs
 * @param {{ stoppedAt?: number, lost?: boolean }} [opts]
 * @returns {PlateView}
 */
export function plateOf(timing, record, nowMs, opts = {}) {
  if (opts.lost) return { clock: '', icon: 'noscreen', per: '', sec: '', dark: true, dead: true };
  const view = clockView(timing, record, nowMs, opts.stoppedAt);
  const stopped = view.phase === 'stopped';
  if (stopped && !view.text) return { clock: '', icon: 'stop', per: '', sec: '', dark: true, dead: true };
  if (view.phase === 'over') return { clock: view.text, icon: 'clock', per: 'MATCH OVER', sec: '', dark: false, dead: false };
  if (view.phase === 'pre') return { clock: view.text, icon: 'clock', per: 'READY', sec: '', dark: false, dead: false };
  const plate = { clock: view.text, icon: /** @type {IconName} */ (stopped ? 'stop' : 'tele'), per: view.periodLabel.toUpperCase(), sec: '', dark: stopped, dead: false };
  if (!timing || !record.startedAt) return plate;
  const periods = [...timing.periods].sort((a, b) => a.startSec - b.startSec);
  const t = ((stopped ? opts.stoppedAt ?? nowMs : nowMs) - startMs(record.startedAt)) / 1000;
  const i = periods.findIndex((p) => t >= p.startSec && t < p.endSec);
  const p = periods[i];
  if (!p) return { ...plate, per: '' };
  const next = periods[i + 1];
  const left = Math.max(0, Math.ceil(p.endSec - t - 1e-9));
  const skip = (timing.clockAxis.skipsPeriods ?? []).includes(p.id);
  if (!stopped) plate.icon = p.robotPhase === 'auto' ? 'auto' : skip || periodWord(p, timing) === 'TRANSITION' ? 'swap' : 'tele';
  if (skip) {
    if (p.endSec - p.startSec <= SHORT_GAP_SEC) return { ...plate, per: 'TELEOP IN', sec: secText(left) };
    return { ...plate, clock: stopped ? view.text : (view.skipText ?? view.text), per: 'TRANSITION' };
  }
  if (p.id === 'flowers') return { ...plate, per: 'FLOWERS OPEN' };
  if (next?.id === 'flowers') return { ...plate, per: 'FLOWERS IN', sec: secText(left) };
  // The last period ends with the match, so the clock above already shows its seconds.
  return { ...plate, per: periodWord(p, timing), sec: next ? secText(left) : '' };
}

/**
 * The period bar: a part per period, as wide as its seconds. The pause after
 * AUTO joins the part after it, and the two halves of the FTC TELEOP are one
 * part with a mark where the FLOWERS open.
 * @param {Timing | null} timing
 * @param {MatchRecord | null} record
 * @param {number} nowMs
 * @param {number} [stoppedAt]
 * @returns {BarPart[]}
 */
export function barView(timing, record, nowMs, stoppedAt) {
  if (!timing) return [];
  const rail = railView(timing, record, nowMs, stoppedAt);
  /** @type {BarPart[]} */
  const out = [];
  /** @type {typeof rail.segments} */
  let waiting = [];
  /** @param {typeof rail.segments} list @returns {Pick<BarPart, 'flex' | 'state' | 'fill'>} */
  const join = (list) => {
    const flex = list.reduce((n, s) => n + s.flex, 0);
    const fill = list.reduce((n, s) => n + s.fill * s.flex, 0) / Math.max(1e-9, flex);
    return { flex, fill, state: list.every((s) => s.state === 'done') ? 'done' : list.every((s) => s.state === 'next') ? 'next' : 'now' };
  };
  for (const s of rail.segments) {
    const p = timing.periods.find((x) => x.id === s.id);
    if (!p) continue;
    const last = out[out.length - 1];
    if (s.gap && s.flex <= SHORT_GAP_SEC) {
      waiting.push(s);
      continue;
    }
    if (s.id === 'flowers' && last) {
      Object.assign(last, join([{ ...s, flex: last.flex, state: last.state, fill: last.fill }, s]), { half: 'FLOWERS' });
      continue;
    }
    const word = periodWord(p, timing);
    const swap = s.gap || word === 'TRANSITION';
    out.push({ id: s.id, label: swap ? '' : s.id === 'endGame' ? 'END' : word.replace(/^SHIFT /, ''), icon: swap ? 'swap' : null, half: '', ...join([...waiting, s]) });
    waiting = [];
  }
  return out;
}

// ---- The posted result ----------------------------------------------------

/**
 * @typedef {{ icon: IconName | null, word: string, what: string }} GoLine
 * @typedef {BoardSide & { won: boolean, verdict: string, dq: boolean, dqTeams: string[], go: GoLine | null }} ResultSide
 * @typedef {{ id: string, label: string, icon: IconName | null, values: Record<string, string> }} ScoreCard
 * @typedef {{ first: string, goals: Array<{ need: number, label: string }>, sides: Record<string, { first: boolean, bars: Array<{ have: number, got: boolean, part: number }>, total: number }> }} RpCard
 * @typedef {{ sides: ResultSide[], band: { word: string, icon: IconName | null, note: string, small: boolean } | null, cards: ScoreCard[], rp: RpCard | null }} ResultView
 * @typedef {{ pieces?: { label: string, one: string, icon: string } | null, goalShifts?: import('./goal-shifts.js').GoalRule | null, cards?: Array<{ id: string, label: string, icon: string }>, rpGoals?: Array<{ id: string, label: string, aggregate: string, need: number }> }} BoardPack
 */

/**
 * Where an alliance goes after a posted playoff match, or how the finals
 * stand. Null when the bracket does not say.
 * @param {PublicState} state
 * @param {any} series
 * @param {number | null} alliance
 * @returns {GoLine | null}
 */
export function goLine(state, series, alliance) {
  const bracket = state.playoffs?.bracket;
  if (!bracket || alliance === null) return null;
  const all = /** @type {any[]} */ (bracket.series ?? []);
  if (series.column === 'finals') {
    if (bracket.champion === alliance) return { icon: 'check', word: 'CHAMPIONS', what: '' };
    if (typeof bracket.champion === 'number') return { icon: null, word: 'SECOND PLACE', what: '' };
    // The first final counted: the bracket winner lost it, so one more decides.
    if (!countsWins(state)) return { icon: 'to', word: 'NEXT', what: 'FINAL 2' };
    const finals = all.filter((s) => s.column === 'finals');
    const mine = finals.filter((s) => s.winner === alliance).length;
    const theirs = finals.filter((s) => typeof s.winner === 'number' && s.winner !== alliance).length;
    return { icon: null, word: mine > theirs ? 'LEADS' : mine < theirs ? 'TRAILS' : 'SERIES', what: `${mine} - ${theirs}` };
  }
  const next = all.find((s) => s !== series && (s.red === alliance || s.blue === alliance) && s.status !== 'decided' && s.status !== 'notNeeded');
  if (!next) return series.winner === alliance ? { icon: 'to', word: 'ADVANCES', what: '' } : { icon: 'x', word: 'ELIMINATED', what: '' };
  if (next.column === 'finals') return { icon: 'to', word: 'ADVANCES', what: 'FINALS' };
  const what = next.short ?? next.seriesId;
  return next.column === 'lower' && series.column === 'upper' ? { icon: 'down', word: 'TO LOWER BRACKET', what } : { icon: 'to', word: 'ADVANCES', what };
}

/**
 * The finals under the champion, the higher number first: "FINALS 2 - 0" in
 * matches won, or "FINAL 118 - 104", the score of the match that decided.
 * @param {PublicState} state
 * @returns {{ word: string, score: string } | null}
 */
export function finalsLine(state) {
  const box = bracketBoard(state).boxes.find((b) => b.champion);
  const last = box?.scores[box.scores.length - 1];
  return last ? { word: countsWins(state) ? 'FINALS' : 'FINAL', score: [last.red, last.blue].sort((a, b) => b - a).join(' - ') } : null;
}

/**
 * The posted result: the winner (or a tie, and what follows), each side's
 * teams with their rank now, the score cards, and the ranking points.
 * @param {PublicState} state
 * @param {MatchRecord} record
 * @param {MatchResult} result
 * @param {SideView[]} view The sides from scoreView, which alone decides who may be called the winner.
 * @param {{ labels: SideLabel[], pack: (Timing & BoardPack) | null, clockText: (ms: number) => string }} opts
 * @returns {ResultView}
 */
export function resultView(state, record, result, view, opts) {
  const playoff = isPlayoff(record.match.level);
  const practice = isPractice(record.match);
  const series = playoff ? seriesOf(state, record.match.matchKey) : null;
  const tie = view.some((s) => halfWord(s) === 'tie');
  const ranks = playoff || practice ? [] : (state.rankings.standings?.rows ?? []);
  // Only the match posted last says how its teams moved.
  const moves = state.rankings.moves;
  const before = moves?.matchKey === record.match.matchKey ? moves.before : {};
  /** @param {string} team */
  const place = (team) => {
    const rank = ranks.find((r) => r.team === team)?.rank ?? null;
    return { rank, move: rank === null ? 0 : (before[team] ?? rank) - rank };
  };
  const saved = (/** @type {string} */ id) => /** @type {any} */ (result.sides.find((s) => s.id === id));

  const sides = boardSides(state, record, opts.labels, view, result.cards ?? []).map((side) => {
    const dqTeams = /** @type {string[]} */ (saved(side.id)?.disqualified ?? []);
    const word = view.find((v) => v.id === side.id);
    return {
      ...side,
      teams: side.teams.map((t) => ({ ...t, ...place(t.number) })),
      won: word ? halfWord(word) === 'winner' : false,
      verdict: word?.word ?? '',
      dq: playoff && dqTeams.length > 0,
      dqTeams,
      go: series && !tie ? goLine(state, series, side.alliance) : null,
    };
  });

  /** @type {ResultView['band']} */
  let band = null;
  if (tie) {
    band = { word: 'TIE', icon: null, note: '', small: false };
    const again = state.matches.order.map((k) => state.matches.byKey[k]).find((r) => r && r.match.matchKey !== record.match.matchKey && (r.state === 'scheduled' || r.state === 'loaded') && series?.matchKeys?.includes(r.match.matchKey));
    // A tied final counts for nobody where the next one is another final. Else it is played again, like every tie.
    if (!again && series?.column === 'finals' && countsWins(state)) {
      const finals = /** @type {any[]} */ (state.playoffs.bracket.series).filter((s) => s.column === 'finals');
      const wins = (/** @type {number | null} */ n) => finals.filter((s) => s.winner !== null && s.winner === n).length;
      band.note = `SERIES ${wins(sides[0]?.alliance ?? null)} - ${wins(sides[1]?.alliance ?? null)}`;
    } else if (series) {
      const at = again ? Date.parse(again.match.scheduledStart) : NaN;
      band.icon = 'redo';
      band.note = Number.isFinite(at) ? `PLAY AGAIN AT ${opts.clockText(at)}` : 'PLAY AGAIN';
    }
  } else if (result.outcome?.reason === 'tiebreak') band = { word: 'TIE BROKEN BY', icon: null, note: (result.outcome.criterion ?? 'A TIEBREAKER').toUpperCase(), small: true };

  const rp = playoff || practice ? null : rpCard(result, opts.pack, tie);
  const cards = scoreCards(result, opts.pack, record.match.level);
  // One part that is the whole score only says the two large numbers again.
  const [only] = cards;
  const again = !rp && cards.length === 1 && result.sides.every((s) => only?.values[s.id] === String(s.score));
  return { sides, band, cards: again ? [] : cards, rp };
}

/** The most score cards beside the ranking points, and alone. */
const MOST_CARDS = 5;

/**
 * The score cards: the pack's own groups (AUTO FUEL, CLIMB), else the points
 * of each period.
 * @param {MatchResult} result
 * @param {(Timing & BoardPack) | null} pack
 * @param {string} level
 * @returns {ScoreCard[]}
 */
export function scoreCards(result, pack, level) {
  const groups = pack?.cards ?? [];
  const points = (/** @type {any} */ side) => /** @type {number[] | undefined} */ (side.cardPoints);
  if (groups.length && groups.length <= MOST_CARDS && result.sides.every((s) => points(s)?.length === groups.length)) {
    return groups.map((g, i) => ({
      id: g.id,
      label: g.label,
      icon: /** @type {IconName} */ (g.icon),
      values: Object.fromEntries(result.sides.map((s) => [s.id, g.id === 'foul' && points(s)?.[i] ? `+${points(s)?.[i]}` : String(points(s)?.[i] ?? 0)])),
    }));
  }
  const rows = (breakdownView(result, pack, level)?.rows ?? []).filter((r) => !r.total);
  return rows.length > MOST_CARDS + 1 ? [] : rows.map((r) => ({ id: r.id, label: (r.label.split(',')[0] ?? '').toUpperCase(), icon: null, values: r.values }));
}

/** The longest bar of a ranking point that was not earned. The number can be there while something else it needs is not. */
const NOT_EARNED = 0.9;

/** @param {MatchResult} result @param {BoardPack | null} pack @param {boolean} tie @returns {RpCard | null} */
function rpCard(result, pack, tie) {
  const goals = pack?.rpGoals ?? [];
  if (!result.sides.some((s) => s.rankingPoints && Object.keys(s.rankingPoints).length > 0)) return null;
  return {
    first: tie ? 'TIE' : 'WIN',
    goals: goals.map((g) => ({ need: g.need, label: g.label })),
    sides: Object.fromEntries(
      result.sides.map((s) => {
        const have = /** @type {Record<string, number>} */ (/** @type {any} */ (s).aggregates ?? {});
        const earned = s.rankingPoints ?? {};
        return [
          s.id,
          {
            first: Boolean(earned.win ?? earned.tie),
            bars: goals.map((g) => ({ have: have[g.aggregate] ?? 0, got: earned[g.id] !== undefined, part: Math.min(earned[g.id] !== undefined ? 1 : NOT_EARNED, (have[g.aggregate] ?? 0) / Math.max(1, g.need)) })),
            total: Object.values(earned).reduce((a, b) => a + b, 0),
          },
        ];
      }),
    ),
  };
}
