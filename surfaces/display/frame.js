// @ts-check
/**
 * What the audience display shows, worked out from public state: one view
 * per screen (a match on the field, up next, standby), each naming its
 * header, halves, center column, rail, says-why line, and foot. Pure, so
 * tests run it in Node; display.js turns it into elements with the shared
 * arena renderers.
 */

import { clockView } from '../shared/clock.js';
import { laterDay, timeText } from '../shared/event-time.js';
import {
  isPlayoff,
  isPractice,
  lastResult,
  matchTitle,
  matchOnField,
  matchViewKind,
  minutesUntil,
  nextPeriodLine,
  nowPlaying,
  nowPlayingLine,
  plainSides,
  queueRows,
  railView,
  reviewSteps,
  saysFor,
  shownScoreView,
  sidePill,
  statusTag,
  finalHeadline,
  breakdownView,
  upcomingWithTimes,
} from '../shared/model.js';
import { championLine } from '../shared/playoffs.js';
import { ARENA_WORDS, ESTIMATE, LATE, PRACTICE_LINE, SAYS, copyOfField, firstMatchLine, ofTotal, startsIn, withDay } from '../shared/says.js';

/**
 * @typedef {import('../shared/model.js').PublicState} PublicState
 * @typedef {import('../shared/model.js').MatchRecord} MatchRecord
 * @typedef {import('../shared/model.js').SideView} SideView
 * @typedef {import('../shared/model.js').SideLabel} SideLabel
 * @typedef {import('../shared/model.js').LiveScores} LiveScores
 * @typedef {import('../shared/model.js').MatchViewKind} MatchViewKind
 * @typedef {import('../shared/model.js').RailView} RailView
 * @typedef {import('../shared/model.js').BreakdownView} BreakdownView
 * @typedef {import('../shared/clock.js').Timing} Timing
 * @typedef {import('../shared/icons.js').IconName} IconName
 * @typedef {{ word: string, icon: IconName | null, tone: 'out' | 'inv' | 'fill' | 'stop' }} Tag
 * @typedef {{ score?: boolean, plain?: boolean, teamsOnly?: boolean, quiet?: boolean, pill?: { word: string, icon: IconName } | null, tag?: string }} HalfOptions
 * @typedef {{ side: SideView, opts: HalfOptions }} Half
 * @typedef {{ what: string, todo: string, icon?: IconName }} Says
 * @typedef {{
 *   mode: 'clock' | 'review' | 'final' | 'stop',
 *   phase: string, quiet: boolean, clock: string, sub: string,
 *   steps: Array<{ label: string, state: 'done' | 'now' | 'next' }> | null,
 *   label: string, headline: string, line: string,
 *   breakdown: BreakdownView | null,
 * }} Center
 * @typedef {{
 *   kind: MatchViewKind, title: string, of: string, tag: Tag | null, field: string,
 *   halves: Half[], center: Center, final: boolean, rail: RailView | null, says: Says, rec: string,
 * }} MatchFrame
 */

/** A start or wall time for the big clocks: "10:42", with no day period, so it fits the 600 px column. @param {number} ms */
export function clockTime(ms) {
  return timeText(ms).replace(/[^\d:]/g, '');
}

/** `clockTime`, with the weekday when that is a later day: "Mon 9:00". @param {number} ms @param {number} nowMs */
export function dayTime(ms, nowMs) {
  return [laterDay(ms, nowMs).split(',')[0], clockTime(ms)].filter(Boolean).join(' ');
}

/** "Field 1", from the event's field label when it has one. @param {PublicState} state @param {string | null | undefined} fieldId */
export function fieldWord(state, fieldId) {
  if (!fieldId) return '';
  const fields = /** @type {Array<{ fieldId?: string, label?: string }> | undefined} */ (Array.isArray(state.event?.fields) ? state.event?.fields : undefined);
  return fields?.find((f) => f.fieldId === fieldId)?.label ?? `Field ${fieldId}`;
}

/**
 * The note beside a match title: "of 48", the count of published matches
 * at its level. Practice, a single match, and the playoffs have none: the
 * bracket adds matches as it goes, so a count would be wrong.
 * @param {PublicState} state
 * @param {MatchRecord} record
 */
export function matchOf(state, record) {
  if (isPractice(record.match) || isPlayoff(record.match.level)) return '';
  const level = record.match.level;
  const total = state.matches.order.filter((k) => state.matches.byKey[k]?.match.level === level).length;
  return total > 1 ? ofTotal(total) : '';
}

/**
 * The header tag: the match view's status, or "Copy of Field 1" on a screen
 * that copies a field system's display (linked mode).
 * @param {PublicState} state
 * @param {MatchViewKind} kind
 * @param {MatchRecord | null} record
 * @returns {Tag | null}
 */
export function headTag(state, kind, record) {
  if (state.mode.fieldMode === 'linked' && record) return { word: copyOfField(fieldWord(state, record.match.fieldId)), icon: null, tone: 'out' };
  return statusTag(kind, { practice: record ? isPractice(record.match) : false, state: record?.state });
}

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
 * The audience display's view of a match on its field (or a posted result
 * inside its hold): setting up, live, review, final, or stopped.
 * @param {PublicState} state
 * @param {MatchRecord} record
 * @param {{ live?: LiveScores, labels?: SideLabel[], timing?: Timing | null, nowMs: number, stoppedAt?: number }} opts
 * @returns {MatchFrame}
 */
export function matchFrame(state, record, opts) {
  const timing = opts.timing ?? null;
  // A committed match held for the post shows the last live score, not the committed one.
  const view = shownScoreView(state, record, opts.live ?? {}, opts.labels ?? []);
  const kind = matchViewKind(record, view, state);
  const practice = isPractice(record.match);
  const clock = clockView(timing, record, opts.nowMs, opts.stoppedAt);
  const hasScore = view.kind !== 'none';
  const result = state.results[record.match.matchKey] ?? null;

  /** @type {Center} */
  const center = { mode: 'clock', phase: '', quiet: false, clock: clock.text, sub: '', steps: null, label: '', headline: '', line: '', breakdown: null };
  /** @type {(side: SideView) => HalfOptions} */
  let half = () => ({ teamsOnly: true });

  switch (kind) {
    case 'setup':
    case 'replay':
      center.phase = ARENA_WORDS.settingUp;
      center.quiet = true;
      center.sub = timing ? ARENA_WORDS.matchLength : '';
      break;
    case 'live':
      if (clock.phase === 'over') {
        center.phase = ARENA_WORDS.matchOver;
        center.quiet = true;
      } else {
        center.phase = clock.periodLabel;
        center.sub = practice ? ARENA_WORDS.practiceScore : nextPeriodLine(timing, record, opts.nowMs);
      }
      half = (side) => (hasScore ? { score: true, pill: sidePill(side) } : { teamsOnly: true });
      break;
    case 'review':
      center.mode = 'review';
      center.phase = ARENA_WORDS.matchOver;
      center.quiet = true;
      // A committed match waiting for the desk's post: scorers and the head referee are done, the final score is next.
      center.steps = reviewSteps(record.state);
      half = () => (hasScore ? { score: true, plain: true, tag: ARENA_WORDS.unofficial } : { plain: true, teamsOnly: true });
      break;
    case 'final': {
      center.mode = 'final';
      const words = finalHeadline(view, result);
      center.label = words?.label ?? ARENA_WORDS.finalScore;
      center.headline = words?.headline ?? '';
      center.line = words?.line ?? '';
      center.breakdown = breakdownView(result, timing, record.match.level);
      half = (side) => ({ score: true, pill: sidePill(side) });
      break;
    }
    case 'stopped':
      center.mode = 'stop';
      // Time left on a clock that counts down; a count-up clock shows the time played with no word under it.
      center.sub = clock.text && timing?.clockAxis.direction === 'down' ? ARENA_WORDS.timeLeft : '';
      half = () => ({ plain: true, teamsOnly: true });
      break;
    default:
      break;
  }

  const rail = kind === 'final' ? null : railView(timing, record, opts.nowMs, opts.stoppedAt);
  const isUnofficial = view.kind === 'unofficial';
  // The final that decides the bracket also says who won the event.
  const champion = kind === 'final' && isPlayoff(record.match.level) ? championLine(state) : '';
  return {
    kind,
    title: matchTitle(record.match),
    of: matchOf(state, record),
    tag: headTag(state, kind, record),
    // On a copy, the tag names the field.
    field: state.mode.fieldMode === 'linked' ? '' : fieldWord(state, record.match.fieldId),
    // Held for the post, a committed score shows no Winner outline yet.
    halves: view.sides.map((side) => (kind === 'review' && side.word ? { ...side, word: /** @type {const} */ ('') } : side)).map((side) => ({ side, opts: half(side) })),
    center,
    final: kind === 'final',
    rail: rail && rail.segments.length > 0 ? rail : null,
    says: champion ? { what: champion, todo: '', icon: 'check' } : saysFor(kind, { practice, state: record.state }),
    rec: practice ? PRACTICE_LINE : kind === 'final' || isUnofficial ? view.label : state.event?.name ?? '',
  };
}

/**
 * @typedef {{
 *   title: string, tag: Tag, field: string,
 *   halves: Half[],
 *   startsLabel: string, time: string, sub: string,
 *   rows: ReturnType<typeof queueRows>,
 *   says: Says | null, rec: string,
 * }} UpNextFrame
 */

/**
 * Up next: the next match's teams on the halves, when it starts, then the
 * On deck and Then rows. Null when nothing is left to play.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {{ fieldId?: string | null, labels?: SideLabel[] }} [opts]
 * @returns {UpNextFrame | null}
 */
export function upNextFrame(state, nowMs, opts = {}) {
  const fieldId = opts.fieldId ?? null;
  const up = upcomingWithTimes(state, nowMs, fieldId)[0];
  if (!up) return null;
  const timed = up.atMs !== null;
  const day = laterDay(up.atMs, nowMs);
  const playing = nowPlaying(state, fieldId)[0];
  const last = lastResult(state, fieldId, opts.labels ?? []).line;
  return {
    title: matchTitle(up.record.match),
    tag: { word: ARENA_WORDS.upNext, icon: 'clock', tone: 'out' },
    field: fieldWord(state, up.record.match.fieldId),
    halves: plainSides(state, up.record, opts.labels ?? []).map((side) => ({ side, opts: { teamsOnly: true } })),
    startsLabel: !timed ? ARENA_WORDS.upNext : up.label === LATE ? ARENA_WORDS.scheduledFor : ARENA_WORDS.startsAt,
    time: up.atMs !== null ? clockTime(up.atMs) : '',
    sub: up.atMs === null ? '' : day ? withDay(up.label, day) : startsIn(up.label, minutesUntil(up.atMs, nowMs)),
    // On another day the weekday stands where "On deck" would.
    rows: queueRows(state, nowMs, { fieldId, skip: up.record.match.matchKey, count: 3 }).map((r) => ({ ...r, word: laterDay(r.atMs, nowMs).split(',')[0] || r.word })),
    says: timed ? { ...(up.label === ESTIMATE ? SAYS.upNextEstimated : SAYS.upNextScheduled), icon: 'clock' } : null,
    rec: last || (playing ? nowPlayingLine(state, playing) : ''),
  };
}

/**
 * True before the first match is ever loaded: every published match is
 * still only scheduled. Standby then shows the first match card.
 * @param {PublicState} state
 */
export function beforeFirstMatch(state) {
  return state.matches.order.length > 0 && state.matches.order.every((k) => state.matches.byKey[k]?.state === 'scheduled');
}

/**
 * @typedef {{
 *   event: string, game: string, field: string,
 *   first: { title: string, sides: Array<{ id: string, label: string, teams: string[] }>, time: string, label: string, day: string } | null,
 *   says: Says,
 * }} StandbyFrame
 */

/**
 * Standby with an event open: the event and game names, the time now, and
 * the first match card before play begins. Audience copy only.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {{ fieldId?: string | null, labels?: SideLabel[], game?: string, standby: { what: string, todo: string } }} opts
 * @returns {StandbyFrame}
 */
export function standbyFrame(state, nowMs, opts) {
  const fieldId = opts.fieldId ?? null;
  const up = beforeFirstMatch(state) ? upcomingWithTimes(state, nowMs, fieldId)[0] : undefined;
  const first = up
    ? {
        title: matchTitle(up.record.match),
        sides: plainSides(state, up.record, opts.labels ?? []).map((s) => ({ id: s.id, label: s.label, teams: s.teams.map((t) => t.number) })),
        time: up.atMs !== null ? clockTime(up.atMs) : '',
        label: up.atMs !== null ? up.label : '',
        day: laterDay(up.atMs, nowMs),
      }
    : null;
  return {
    event: state.event?.name ?? '',
    // With no event open, the season is only the default one.
    game: opts.standby === SAYS.noEvent ? '' : (opts.game ?? ''),
    field: fieldWord(state, fieldId ?? up?.record.match.fieldId ?? null),
    first,
    says: { ...(first?.label === LATE ? SAYS.firstMatchLate : first?.time ? firstMatchLine(first.day ? `${first.time} on ${first.day}` : first.time) : opts.standby), icon: 'clock' },
  };
}
