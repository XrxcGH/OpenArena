// @ts-check
/**
 * What the audience display shows, worked out from public state: one view
 * per screen (a match being played or checked, up next, the posted result,
 * the delay card, standby). Pure, so tests run it in Node; display.js turns
 * it into elements with the shared board renderers.
 */

import { AGAIN, barView, boardSides, boardTitle, clockTime, codeOf, countsWins, dayTime, fieldTag, isAgain, kindOf, partOf, plateOf, resultView, roundOf, withPieces } from '../shared/board-view.js';
import { isPractice, matchOnField, matchViewKind, plainSides, shownScoreView, sideLabel, upcomingWithTimes } from '../shared/model.js';
import { bracketBoard } from '../shared/bracket-view.js';
import { ESTIMATE, LATE, copyOfField } from '../shared/says.js';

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
 * @typedef {{ kind: 'board', head: Head, sides: BoardSide[], plate: PlateView, bar: BarPart[], alarm: 'stop' | 'link' | '' }} BoardFrame
 * @typedef {{ code: string, time: string, sides: Array<{ id: string, word: string, alliance: number | null, teams: string[], from: string }> }} LaterRow
 * @typedef {{ kind: 'next', head: Head, code: string, when: string, sides: BoardSide[], later: LaterRow[], timed: boolean }} NextFrame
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

/** Late from this many minutes on. Under it the screen keeps the time the teams were given and says nothing. */
export const LATE_FROM_MIN = 5;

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
  const head = (word) => ({ title: boardTitle(record.match), round: roundOf(state, record), tag: practice ? { word: 'PRACTICE' } : { word, ...(word === 'OFFICIAL' ? { icon: 'check' } : {}) }, field: linked ? copyOfField(field || `Field ${record.match.fieldId}`) : field });

  const result = state.results[record.match.matchKey];
  if (kind === 'final' && result) return { kind: 'result', head: head(linked ? 'FINAL' : 'OFFICIAL'), view: resultView(state, record, result, view.sides, { labels, pack, clockText: clockTime }) };

  const stopped = kind === 'stopped';
  // Only a running clock can be wrong: with no link a screen cannot know whether the match still runs.
  const lost = Boolean(opts.lost) && record.state === 'running';
  // A stopped match keeps the last live score this screen saw.
  const live = opts.live?.[record.match.matchKey] ?? null;
  const scores = stopped ? live : view.kind === 'none' ? null : view.sides;
  // A match that just started has no count yet: it starts from 0, as its score does.
  const counted = live ?? (record.state === 'running' && state.mode.fieldMode === 'allInOne' ? record.match.sides.map((s) => ({ id: s.id, pieces: 0 })) : null);
  return {
    kind: 'board',
    head: head(lost ? 'LAST KNOWN' : 'UNOFFICIAL'),
    sides: withPieces(boardSides(state, record, labels, scores), pack, record, counted, lost ? null : opts.nowMs),
    plate: plateOf(pack, record, opts.nowMs, { stoppedAt: opts.stoppedAt, lost }),
    bar: barView(pack, record, opts.nowMs, opts.stoppedAt),
    alarm: lost ? 'link' : stopped ? 'stop' : '',
  };
}

/** @param {PublicState} state @param {MatchRecord} record @param {SideLabel[]} labels @returns {LaterRow['sides']} */
function rowSides(state, record, labels) {
  const alliances = state.playoffs?.byMatch?.[record.match.matchKey];
  return plainSides(state, record, labels).map((s) => ({ id: s.id, word: sideLabel(s.id, labels).toUpperCase(), alliance: alliances?.[s.id] ?? null, teams: s.teams.map((t) => t.number), from: '' }));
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
  const list = upcomingWithTimes(state, nowMs, opts.fieldId ?? null);
  const at = opts.record ? list.findIndex((u) => u.record.match.matchKey === opts.record?.match.matchKey) : 0;
  const up = list[at] ?? { record: /** @type {MatchRecord} */ (opts.record), atMs: null, label: '' };
  const { record } = up;
  const planned = Date.parse(record.match.scheduledStart);
  const late = Number.isFinite(planned) && up.label !== ESTIMATE ? Math.floor((nowMs - planned) / 60_000) : 0;
  const isLate = up.label === LATE && late >= LATE_FROM_MIN;
  const again = isAgain(record);
  return {
    kind: 'next',
    head: {
      title: 'UP NEXT',
      round: kindOf(state, record),
      tag: again ? { word: AGAIN, tone: 'late' } : isLate ? { word: late > 90 ? 'RUNNING LATE' : `${late} MIN LATE`, tone: 'late' } : null,
      field: fieldTag(state, record.match.fieldId),
    },
    code: codeOf(record.match),
    when: up.atMs === null ? 'TIMES WILL FOLLOW' : `${isLate ? 'SCHEDULED' : 'STARTS'} ${dayTime(up.atMs, nowMs).toUpperCase()}`,
    sides: boardSides(state, record, labels),
    later: list
      .filter((u) => u.record.match.matchKey !== record.match.matchKey)
      .slice(0, 2)
      .map((u) => ({ code: codeOf(u.record.match), time: u.atMs === null ? '' : dayTime(u.atMs, nowMs).toUpperCase(), sides: rowSides(state, u.record, labels) })),
    timed: list.some((u) => u.atMs !== null),
  };
}

/** The next match for the strip under a delay card, or null. @param {PublicState} state @param {number} nowMs @param {string | null} fieldId @param {SideLabel[]} labels @returns {LaterRow | null} */
export function comingUp(state, nowMs, fieldId, labels) {
  const up = upcomingWithTimes(state, nowMs, fieldId)[0];
  return up ? { code: codeOf(up.record.match), time: up.atMs === null ? '' : dayTime(up.atMs, nowMs).toUpperCase(), sides: rowSides(state, up.record, labels) } : null;
}

/** What the audience reads under the event's name before the first match. @param {PublicState} state @param {number} nowMs @param {string | null} fieldId */
export function firstMatchWords(state, nowMs, fieldId) {
  const up = upcomingWithTimes(state, nowMs, fieldId)[0];
  return up && up.atMs !== null && up.atMs > nowMs ? `First match: ${dayTime(up.atMs, nowMs)}` : 'The first match comes soon.';
}

/** The part of the event a delay card stands in: QUALIFICATION or PLAYOFFS. @param {PublicState} state @param {number} nowMs @param {string | null} fieldId @param {MatchRecord} [record] The match that is loaded. */
export function delayPart(state, nowMs, fieldId, record) {
  return partOf(state, (record ?? upcomingWithTimes(state, nowMs, fieldId)[0]?.record)?.match.level);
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
 * True before the first match is ever loaded: every published match is
 * still only scheduled.
 * @param {PublicState} state
 */
export function beforeFirstMatch(state) {
  return state.matches.order.length > 0 && state.matches.order.every((k) => state.matches.byKey[k]?.state === 'scheduled');
}
