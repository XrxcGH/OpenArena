// @ts-check
/**
 * What the audience display shows, worked out from public state: one view
 * per screen (a match being played or checked, up next, the posted result,
 * the delay card, standby). Pure, so tests run it in Node; display.js turns
 * it into elements with the shared board renderers.
 */

import { AGAIN, barView, boardSides, boardTitle, clockTime, codeOf, dayTime, fieldTag, finalWords, isAgain, kindOf, numbersFinals, partOf, plateOf, resultView, roundOf, withPieces } from '../shared/board-view.js';
import { isPractice, matchOnField, matchViewKind, shownScoreView, sideLabel, upcomingWithTimes } from '../shared/model.js';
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
 * @typedef {{ title: string, round: string, tag: Tag | null, field: string }} Head
 * @typedef {{ kind: 'board', head: Head, code: string, sides: BoardSide[], plate: PlateView, bar: BarPart[], alarm: 'stop' | 'link' | '' }} BoardFrame
 * @typedef {{ code: string, time: string, sides: Array<import('../shared/next-rows.js').RowSide & { word: string }> }} LaterRow
 * @typedef {{ kind: 'next', head: Head, code: string, when: string, sides: BoardSide[], later: LaterRow[], column: string }} NextFrame `column`: the heading over the times of the later matches.
 * @typedef {{ kind: 'result', head: Head, view: import('../shared/board-view.js').ResultView }} ResultFrame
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
  return { ...state, matches: { ...state.matches, byKey: { ...state.matches.byKey, [key]: { ...record, state: 'posted' } } } };
}

/**
 * The audience display's view of a match on its field, or of a posted result
 * inside its hold: up next until it starts, the board while it is played and
 * checked, and the result once the desk posted it.
 * @param {PublicState} state
 * @param {MatchRecord} record
 * @param {{ live?: LiveScores, labels?: SideLabel[], pack?: (Timing & import('../shared/board-view.js').BoardPack) | null, nowMs: number, stoppedAt?: number, lost?: boolean }} opts
 *   `lost` is true once the link has been down too long to trust the clock.
 * @returns {BoardFrame | NextFrame | ResultFrame}
 */
export function matchFrame(state, record, opts) {
  const labels = opts.labels ?? [];
  const pack = opts.pack ?? null;
  // A committed match held for the post shows the last live score, not the committed one.
  const view = shownScoreView(state, record, opts.live ?? {}, labels);
  const kind = matchViewKind(record, view, state);
  if (kind === 'setup' || kind === 'replay') return nextFrame(state, opts.nowMs, { record, labels, fieldId: record.match.fieldId });

  const practice = isPractice(record.match);
  const field = fieldTag(state, record.match.fieldId);
  const linked = state.mode.fieldMode === 'linked';
  /** @param {string} word @returns {Head} */
  const head = (word) => ({ title: boardTitle(state, record.match), round: roundOf(state, record), tag: practice ? { word: 'PRACTICE' } : { word, ...(word === 'OFFICIAL' ? { icon: 'check' } : {}) }, field: linked ? copyOfField(field || `Field ${record.match.fieldId}`) : field });

  const result = state.results[record.match.matchKey];
  if (kind === 'final' && result) return { kind: 'result', head: head(linked ? 'FINAL' : 'OFFICIAL'), view: resultView(state, record, result, view.sides, { labels, pack, clockText: clockTime }) };

  const stopped = kind === 'stopped';
  // Only a running clock can be wrong: with no link a screen cannot know whether the match still runs.
  const lost = Boolean(opts.lost) && record.state === 'running';
  // A stopped match keeps the last live score this screen saw.
  const live = opts.live?.[record.match.matchKey] ?? null;
  const own = state.mode.fieldMode === 'allInOne' && ['running', 'scoring', 'underReview'].includes(record.state);
  // Nobody has sent a score yet, so it is 0. A field this screen only copies may have one that did not get here.
  const scores = stopped ? live : view.kind !== 'none' ? view.sides : own ? record.match.sides.map((s) => ({ id: s.id, score: 0 })) : null;
  // A match that just started has no count yet: it starts from 0, as its score does.
  const counted = live ?? (record.state === 'running' && state.mode.fieldMode === 'allInOne' ? record.match.sides.map((s) => ({ id: s.id, pieces: 0 })) : null);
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

/** A row of the matches to come. @param {import('../shared/next-rows.js').NextRow} r @param {number} nowMs @param {SideLabel[]} labels @param {boolean} bracket In the playoffs a time that nobody knows yet says so, as in the pit. @returns {LaterRow} */
function laterRow(r, nowMs, labels, bracket) {
  return { code: r.code.replace(/ AGAIN$/, ''), time: r.shown === null ? (bracket ? 'TIME LATER' : '') : dayTime(r.shown, nowMs).toUpperCase(), sides: r.sides.map((s) => ({ ...s, word: sideLabel(s.id, labels).toUpperCase() })) };
}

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
      tag: again ? { word: AGAIN, tone: 'late' } : isLate ? { word: late > 90 ? 'RUNNING LATE' : `${late} MIN LATE`, tone: 'late' } : null,
      field: fieldTag(state, record.match.fieldId),
    },
    code: finalWords(codeOf(record.match), numbersFinals(state)),
    when: up?.given === null || !up ? 'TIMES WILL FOLLOW' : `${isLate ? 'SCHEDULED' : 'STARTS'} ${dayTime(up.given, nowMs).toUpperCase()}`,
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
