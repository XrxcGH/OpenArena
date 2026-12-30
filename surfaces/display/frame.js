// @ts-check
/**
 * What the audience display shows, worked out from public state: one view
 * per screen (a match being played or checked, up next, the posted result,
 * the delay card, standby). Pure, so tests run it in Node; display.js turns
 * it into elements with the shared board renderers.
 */

import { AGAIN, barView, boardSides, boardTitle, clockTime, codeOf, dayTime, fieldTag, finalWords, isAgain, kindOf, numbersFinals, partOf, plateOf, resultView, roundOf, withPieces } from '../shared/board-view.js';
import { wholeMinute } from '../shared/event-time.js';
import { isFun, isPractice, matchOnField, matchViewKind, shownScoreView, sideLabel, upcomingWithTimes } from '../shared/model.js';
import { showsMinutes } from '../shared/crowd.js';
import { LATE_FROM_MIN, nextRows, publicTimes } from '../shared/next-rows.js';
import { copyOfField } from '../shared/says.js';

/**
 * @typedef {import('../shared/model.js').PublicState} PublicState
 * @typedef {import('../shared/model.js').MatchRecord} MatchRecord
 * @typedef {import('../shared/model.js').SideLabel} SideLabel
 * @typedef {import('../shared/model.js').LiveScores} LiveScores
 * @typedef {import('../shared/clock.js').Timing} Timing
 * @typedef {import('../shared/board-view.js').BoardSide} BoardSide
 * @typedef {import('../shared/board-view.js').PlateView} PlateView
 * @typedef {import('../shared/board-view.js').BarPart} BarPart
 * @typedef {{ word: string, tone?: 'late' | 'ok', icon?: import('../shared/icons.js').IconName }} Tag
 * @typedef {{ title: string, round: string, tag: Tag | null, field: string, fun?: boolean }} Head `fun`: with the band that says it does not count.
 * @typedef {{ kind: 'board', head: Head, code: string, sides: BoardSide[], plate: PlateView, bar: BarPart[], alarm: 'stop' | 'link' | '' }} BoardFrame
 * @typedef {{ code: string, time: string, sides: Array<import('../shared/next-rows.js').RowSide & { word: string }> }} LaterRow
 * @typedef {{ kind: 'next', head: Head, code: string, when: string, sides: BoardSide[], later: LaterRow[], column: string }} NextFrame `column`: the heading over the times of the later matches.
 * @typedef {{ kind: 'result', head: Head, view: import('../shared/board-view.js').ResultView, sentence: string }} ResultFrame `sentence`: who won a fun match.
 * @typedef {{ kind: 'fun', head: Head, thanks: boolean, sides: BoardSide[] }} FunFrame The title card of a fun match, or the thank you after one that has no score.
 * @typedef {{ field: string, code: string, sides: Array<{ id: string, word: string, score: number }> }} StripFrame
 * @typedef {{ head: Head, code: string }} AgainFrame
 * @typedef {{ title: string, clock: string, words: string, part: number, next: LaterRow | null }} BreakFrame `part`: how much of the break is over, 0 to 1.
 */

/**
 * The desk's second projector thumb, opened with `preview=1&as=posted`: a
 * committed match on this field shows as it will once the desk posts it, so
 * the operator sees the final screen before it goes on air. Any other page,
 * or a match not committed, is left as it is.
 * @param {PublicState} state
 * @param {URLSearchParams} params
 * @returns {PublicState}
 */
export function asPostedPreview(state, params) {
  if (params.get('preview') !== '1' || params.get('as') !== 'posted') return state;
  const record = matchOnField(state, params.get('field'));
  if (!record || record.state !== 'committed' || !state.results[record.match.matchKey]) return state;
  const key = record.match.matchKey;
  const posted = { ...state, matches: { ...state.matches, byKey: { ...state.matches.byKey, [key]: { ...record, state: 'posted' } } } };
  return state.screens ? { ...posted, screens: { ...state.screens, results: [{ matchKey: key, from: 0, until: Infinity }] } } : posted;
}

/**
 * The audience display's view of a match on its field, or of a posted result
 * inside its hold: up next until it starts, the board while it is played and
 * checked, and the result once the desk posted it.
 * @param {PublicState} state
 * @param {MatchRecord} record
 * @param {{ live?: LiveScores, labels?: SideLabel[], pack?: (Timing & import('../shared/board-view.js').BoardPack) | null, nowMs: number, stoppedAt?: number, lost?: boolean }} opts
 *   `lost` is true once the link has been down too long to trust the clock.
 * @returns {BoardFrame | NextFrame | ResultFrame | FunFrame}
 */
export function matchFrame(state, record, opts) {
  const labels = opts.labels ?? [];
  const pack = opts.pack ?? null;
  // A committed match held for the post shows the last live score, not the committed one.
  const view = shownScoreView(state, record, opts.live ?? {}, labels);
  const kind = matchViewKind(record, view, state);
  const fun = isFun(record.match);
  if (fun && (kind === 'setup' || record.endedAt)) return funFrame(state, record, labels, Boolean(record.endedAt));
  if (kind === 'setup' || kind === 'replay') return nextFrame(state, opts.nowMs, { record, labels, fieldId: record.match.fieldId });

  const practice = isPractice(record.match);
  const field = fieldTag(state, record.match.fieldId);
  const linked = state.mode.fieldMode === 'linked';
  /** @param {string} word @returns {Head} */
  const head = (word) => ({ title: boardTitle(state, record.match), round: roundOf(state, record), ...(fun ? { fun } : {}), tag: fun ? null : practice ? { word: 'PRACTICE' } : { word, ...(word === 'OFFICIAL' ? { icon: 'check' } : {}) }, field: linked ? copyOfField(field || `Field ${record.match.fieldId}`) : field });

  const result = state.results[record.match.matchKey];
  // With a side that nobody counted there is no winner, so the numbers say nothing either.
  if (kind === 'final' && fun && !result?.result) return funFrame(state, record, labels, true);
  if (kind === 'final' && result) {
    const v = resultView(state, record, result, view.sides, { labels, pack, clockText: clockTime });
    const winner = fun ? v.sides.find((s) => s.won) : undefined;
    return { kind: 'result', head: head(linked ? 'FINAL' : 'OFFICIAL'), view: fun ? { ...v, cards: [] } : v, sentence: winner ? `${winner.word} WIN THE FUN MATCH` : '' };
  }

  const stopped = kind === 'stopped';
  // Only a running clock can be wrong: with no link a screen cannot know whether the match still runs.
  const lost = Boolean(opts.lost) && record.state === 'running';
  // A stopped match keeps the last live score this screen saw.
  const live = opts.live?.[record.match.matchKey] ?? null;
  const own = state.mode.fieldMode === 'allInOne' && ['running', 'scoring', 'underReview'].includes(record.state);
  // Nobody has sent a score yet, so it is 0. A fun match may have nobody who counts, so it says nothing until somebody does. A field this screen only copies may have one that did not get here.
  const scores = stopped ? live : view.kind !== 'none' ? view.sides : own && !fun ? record.match.sides.map((s) => ({ id: s.id, score: 0 })) : null;
  // A match that just started has no count yet: it starts from 0, as its score does.
  const counted = live ?? (record.state === 'running' && !fun && state.mode.fieldMode === 'allInOne' ? record.match.sides.map((s) => ({ id: s.id, pieces: 0 })) : null);
  return {
    kind: 'board',
    head: head(lost ? 'LAST KNOWN' : 'UNOFFICIAL'),
    code: codeOf(record.match),
    sides: withPieces(boardSides(state, record, labels, scores), pack, record, counted, lost ? null : opts.nowMs),
    plate: plateOf(pack, record, opts.nowMs, { stoppedAt: opts.stoppedAt, lost }),
    bar: barView(pack, record, opts.nowMs, opts.stoppedAt),
    alarm: lost ? 'link' : stopped ? 'stop' : '',
  };
}

/** @param {PublicState} state @param {MatchRecord} record @param {SideLabel[]} labels @param {boolean} thanks @returns {FunFrame} */
function funFrame(state, record, labels, thanks) {
  return { kind: 'fun', head: { title: boardTitle(state, record.match), round: '', tag: null, field: fieldTag(state, record.match.fieldId), fun: true }, thanks, sides: boardSides(state, record, labels) };
}

/** A row of the matches to come. @param {import('../shared/next-rows.js').NextRow} r @param {number} nowMs @param {SideLabel[]} labels @param {boolean} bracket In the playoffs a time that nobody knows yet says so, as in the pit. @returns {LaterRow} */
function laterRow(r, nowMs, labels, bracket) {
  return { code: r.code.replace(/ AGAIN$/, ''), time: r.shown === null ? (bracket ? 'TIME LATER' : '') : dayTime(r.shown, nowMs).toUpperCase(), sides: r.sides.map((s) => ({ ...s, word: sideLabel(s.id, labels).toUpperCase() })) };
}

/** Whether the autopilot has a time of its own for a match. @param {PublicState} state @param {string | undefined} key */
const isAuto = (state, key) => state.screens?.crowd?.auto?.time?.key === key;

/**
 * Up next: the match's teams on the two sides, when it starts, and the two
 * matches after it. With no `record`, the first match still to play. Null
 * when nothing is left.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {{ record?: MatchRecord, fieldId?: string | null, labels?: SideLabel[] }} [opts]
 * @returns {NextFrame}
 */
export function nextFrame(state, nowMs, opts = {}) {
  const labels = opts.labels ?? [];
  const list = publicTimes(state, nowMs, opts.fieldId);
  const key = (opts.record ?? list[0]?.record)?.match.matchKey;
  const up = list.find((u) => u.record.match.matchKey === key);
  const record = /** @type {MatchRecord} */ (up?.record ?? opts.record);
  const late = up?.late ?? 0;
  const isLate = late >= LATE_FROM_MIN;
  const again = isAgain(record);
  // A match that waits for a result and comes before this one is not after it.
  const { rows } = nextRows(state, nowMs, { fieldId: opts.fieldId });
  const at = rows.findIndex((r) => r.key === key);
  const later = rows.filter((r, i) => i > at || (i < at && r.record)).slice(0, 2);
  return {
    kind: 'next',
    head: {
      title: 'UP NEXT',
      round: kindOf(state, record),
      tag: again ? { word: AGAIN, tone: 'late' } : isLate ? { word: late > 90 || !showsMinutes(state) ? 'RUNNING LATE' : `${late} MIN LATE`, tone: 'late' } : null,
      field: fieldTag(state, record.match.fieldId),
    },
    code: finalWords(codeOf(record.match), numbersFinals(state)),
    when: up?.given === null || !up || up.shown === null ? 'TIMES WILL FOLLOW' : isAuto(state, key) ? `ABOUT ${dayTime(up.shown, nowMs).toUpperCase()}` : `${isLate ? 'SCHEDULED' : 'STARTS'} ${dayTime(up.given, nowMs).toUpperCase()}`,
    sides: boardSides(state, record, labels),
    later: later.map((r) => laterRow(r, nowMs, labels, Boolean(state.playoffs?.bracket))),
    column: later.some((r) => r.about) ? 'ABOUT' : later.some((r) => r.shown !== null) ? 'STARTS' : '',
  };
}

/** The next match for the strip under a delay card, or null. @param {PublicState} state @param {number} nowMs @param {string | null} fieldId @param {SideLabel[]} labels @returns {LaterRow | null} */
export function comingUp(state, nowMs, fieldId, labels) {
  const row = nextRows(state, nowMs, { fieldId }).rows.find((r) => r.record);
  return row ? laterRow(row, nowMs, labels, Boolean(state.playoffs?.bracket)) : null;
}

/** A result that something newer covers: its match and the two scores, with no card and no reason. @param {PublicState} state @param {MatchRecord} record @param {SideLabel[]} labels @returns {StripFrame} */
export function stripFrame(state, record, labels) {
  const sides = state.results[record.match.matchKey]?.sides ?? [];
  return { field: fieldTag(state, record.match.fieldId).toUpperCase(), code: codeOf(record.match), sides: sides.map((s) => ({ id: s.id, word: sideLabel(s.id, labels).toUpperCase(), score: s.score })) };
}

/** A match that will be played again. @param {PublicState} state @param {MatchRecord} record @returns {AgainFrame} */
export function againFrame(state, record) {
  return { head: { title: boardTitle(state, record.match), round: roundOf(state, record).replace(/(, )?PLAYED AGAIN$/, ''), tag: null, field: fieldTag(state, record.match.fieldId) }, code: finalWords(codeOf(record.match), numbersFinals(state)) };
}

/** Time left, with hours when there are any: "32:10", "1:05:10". @param {number} ms */
export function leftText(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return sec < 3600 ? `${Math.floor(sec / 60)}:${two(sec % 60)}` : `${Math.floor(sec / 3600)}:${two(Math.floor(sec / 60) % 60)}:${two(sec % 60)}`;
}

/**
 * The clock of a planned break. With a delay nobody can promise the match, so it says when the break ends.
 * @param {import('../shared/screen-order.js').PlannedBreak} b
 * @param {number} nowMs
 * @param {{ next: LaterRow | null, delay: boolean }} opts
 * @returns {BreakFrame}
 */
export function breakFrame(b, nowMs, { next, delay }) {
  const at = dayTime(wholeMinute(b.to), nowMs).toUpperCase();
  return {
    title: b.title.toUpperCase(),
    clock: leftText(b.to - nowMs),
    words: next && !delay ? `MATCHES START AT ${at}` : `${b.kind === 'lunch' ? 'LUNCH' : 'BREAK'} ENDS AT ${at}`,
    part: Math.min(1, Math.max(0, (nowMs - b.from) / Math.max(1, b.to - b.from))),
    next,
  };
}

/** What the audience reads under the event's name before the first match. @param {PublicState} state @param {number} nowMs @param {string | null} fieldId */
export function firstMatchWords(state, nowMs, fieldId) {
  const up = publicTimes(state, nowMs, fieldId)[0];
  return up && up.shown !== null && up.atMs !== null && up.atMs > nowMs ? `First match: ${up.about ? 'about ' : ''}${dayTime(up.shown, nowMs)}` : 'The first match comes soon.';
}

/** The part of the event a delay card stands in: QUALIFICATION or PLAYOFFS. @param {PublicState} state @param {number} nowMs @param {string | null} fieldId @param {MatchRecord} [record] The match that is loaded. */
export function delayPart(state, nowMs, fieldId, record) {
  return partOf(state, (record ?? upcomingWithTimes(state, nowMs, fieldId)[0]?.record)?.match.level);
}

/**
 * True before the first match is ever loaded: every published match is
 * still only scheduled.
 * @param {PublicState} state
 */
export function beforeFirstMatch(state) {
  return state.matches.order.length > 0 && state.matches.order.every((k) => state.matches.byKey[k]?.state === 'scheduled');
}
