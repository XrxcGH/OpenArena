// @ts-check
/**
 * What a main screen shows, highest first, in one place:
 *
 * 1. An emergency. The frame draws its plate over everything (surface.js), so it never waits for this order.
 * 2. A match that needs the screen: running, then stopped, then being scored or checked, then a result for its full time.
 * 3. A loaded match that has taken the screen, then PLAYED AGAIN.
 * 4. Alliance selection.
 * 5. The delay card. Under anything above it, and in a planned break, it is a strip.
 * 6. The clock of a planned break.
 * 7. Up next and the rankings in turn.
 *
 * A screen with a field follows only that field. Any other takes the highest
 * of all fields. Pure: the display draws it, and the desk's words come from it.
 */

import { isPractice } from './model.js';
import { publicTimes } from './next-rows.js';

/**
 * @typedef {import('./model.js').PublicState} PublicState
 * @typedef {import('./model.js').MatchRecord} MatchRecord
 * @typedef {NonNullable<PublicState['alerts']['statusCard']>} StatusCard
 * @typedef {{ matchKey: string, from: number | null, until: number | null, strip?: number }} ResultTime
 * @typedef {{ kind: string, title: string, from: number, to: number }} PlannedBreak
 * @typedef {'match' | 'result' | 'loaded' | 'again' | 'selection' | 'card' | 'break' | 'turns'} ShownKind
 * @typedef {{ kind: ShownKind, record: MatchRecord | null, strips: MatchRecord[], card: StatusCard | null, break: PlannedBreak | null }} Shown
 *   `strips`: results that something newer covers. `card`: a delay card that is only a strip here.
 */

/** A practice match that was stopped, or that nobody saved a score for, lets go of the screen after this. */
export const PRACTICE_LEAVES_MS = 180_000;

/** In a planned break, or behind a delay card, a loaded match waits until this long before its start, also when a match takes the screen as soon as it is loaded. */
export const WAITS_MS = 90_000;

/** A result may be this far ahead of a screen's clock. */
const AHEAD_MS = 5000;

/** Lower comes first. */
const RANK = /** @type {Record<string, number>} */ ({ running: 0, aborted: 1, scoring: 2, underReview: 2, committed: 2 });

/** @param {string | null | undefined} iso */
const ms = (iso) => Date.parse(iso ?? '');

/** The delay card, when it is about this screen's field. @param {PublicState} state @param {string | null} [fieldId] @returns {StatusCard | null} */
export function cardOn(state, fieldId) {
  const card = state.alerts.statusCard;
  return card && (!card.fieldId || !fieldId || card.fieldId === fieldId) ? card : null;
}

/** A lunch or break card is the same news as the clock of a planned break. */
const BREAK_CARDS = new Set(['lunch', 'break']);

/** The planned break that is on now. The return time of a lunch or break card counts more than the plan. @param {PublicState} state @param {number} nowMs @returns {PlannedBreak | null} */
export function breakNow(state, nowMs) {
  const b = state.screens?.break;
  if (!b || nowMs < b.from || nowMs >= b.to) return null;
  const card = state.alerts.statusCard;
  const back = card && BREAK_CARDS.has(card.kind) ? ms(card.returnAt) : NaN;
  if (!Number.isFinite(back)) return b;
  return nowMs < back ? { ...b, to: back } : null;
}

/** Whether a match needs the screen now. @param {MatchRecord} r @param {PublicState} state @param {number} nowMs */
function needsScreen(r, state, nowMs) {
  if (!(r.state in RANK)) return false;
  if (!isPractice(r.match) || r.state === 'running') return true;
  // A saved practice score counts as posted: it shows for its result time.
  if (r.state === 'committed' && state.results[r.match.matchKey]) return false;
  const over = [ms(r.stopped?.at), ms(r.since), ms(r.startedAt)].find(Number.isFinite);
  return over !== undefined && nowMs - over < PRACTICE_LEAVES_MS;
}

/** When a loaded match may take the screen, and its expected start, or null while it has to wait. @param {MatchRecord} r @param {PublicState} state @param {number} nowMs @returns {number | null} */
function takenAt(r, state, nowMs) {
  const pause = breakNow(state, nowMs);
  const set = state.screens?.leadSec ?? null;
  const card = cardOn(state, r.match.fieldId);
  // While the event is held the start stands still too: the start of a late match is always the time now.
  const held = state.screens?.heldAt;
  const clock = held === undefined ? nowMs : Math.min(nowMs, held);
  const at = publicTimes(state, clock, r.match.fieldId).find((u) => u.record.match.matchKey === r.match.matchKey)?.atMs ?? clock;
  if (set === null && !pause && !card) return at;
  // Nobody knows when play goes on: the card stays.
  if (card && !card.returnAt) return null;
  const expected = Math.max(at, pause?.to ?? -Infinity);
  return clock >= expected - (set === null ? WAITS_MS : set * 1000) ? expected : null;
}

/**
 * How long each result stays, newest first. The core sends the times, the same
 * for every screen. A longer `hold` in the screen's own address counts, a
 * shorter one does not, except in a simulation.
 * @param {PublicState} state
 * @param {{ posted?: Record<string, number>, holdMs?: number | null }} [opts] `posted`: when this screen heard of each post, for a state that has no times.
 * @returns {ResultTime[]}
 */
export function resultTimes(state, { posted = {}, holdMs = null } = {}) {
  const sent = state.screens?.results;
  if (!sent) {
    const last = Object.keys(posted).filter((k) => state.matches.byKey[k]).sort((a, b) => (state.matches.byKey[b]?.postedSeq ?? 0) - (state.matches.byKey[a]?.postedSeq ?? 0) || (posted[b] ?? 0) - (posted[a] ?? 0));
    // The log's order says which is the newest, never a clock that was turned back: an older post with a later time is over.
    return last.filter((k, i) => last.slice(0, i).every((newer) => (posted[newer] ?? 0) >= (posted[k] ?? 0))).map((k) => ({ matchKey: k, from: posted[k] ?? 0, until: (posted[k] ?? 0) + (holdMs ?? 30_000) }));
  }
  if (holdMs === null) return sent;
  return sent.map((t) => (t.from === null || t.until === null ? t : { ...t, until: state.simulation === true ? t.from + holdMs : Math.max(t.until, t.from + holdMs) }));
}

/**
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {{ fieldId?: string | null, posted?: Record<string, number>, holdMs?: number | null }} [opts]
 * @returns {Shown}
 */
export function screenOrder(state, nowMs, opts = {}) {
  const fieldId = opts.fieldId || null;
  const here = (/** @type {MatchRecord | undefined} */ r) => r !== undefined && (!fieldId || r.match.fieldId === fieldId);
  const byKey = state.matches.byKey;
  const card = cardOn(state, fieldId);
  const pause = breakNow(state, nowMs);

  const times = resultTimes(state, opts).flatMap((t) => {
    const r = byKey[t.matchKey];
    if (!r || !here(r) || !state.results[t.matchKey] || !(r.state === 'posted' || (r.state === 'committed' && isPractice(r.match)))) return [];
    const full = t.from !== null && t.until !== null && nowMs >= t.from - AHEAD_MS && nowMs < t.until;
    return [{ r, full, strip: full || nowMs < (t.strip ?? -Infinity) }];
  });
  const out = (/** @type {ShownKind} */ kind, /** @type {MatchRecord | null} */ record = null) => ({
    kind,
    record,
    strips: kind === 'match' || kind === 'result' ? times.filter((t) => t.strip && t.r !== record).map((t) => t.r) : [],
    card: kind === 'card' || kind === 'turns' || (kind === 'break' && card && BREAK_CARDS.has(card.kind)) ? null : card,
    break: kind === 'break' ? pause : null,
  });

  const onField = Object.keys(state.matches.onField).filter((f) => !fieldId || f === fieldId).flatMap((f) => {
    const r = byKey[state.matches.onField[f] ?? ''];
    return r ? [r] : [];
  });
  // Of two that run, the one that started last. Of two that are stopped or checked, the one that got there last.
  const came = (/** @type {MatchRecord} */ r) => [r.state === 'aborted' ? ms(r.stopped?.at) : NaN, r.state === 'running' ? ms(r.startedAt) : ms(r.since), ms(r.startedAt)].find(Number.isFinite) ?? 0;
  const match = onField.filter((r) => needsScreen(r, state, nowMs)).sort((a, b) => (RANK[a.state] ?? 9) - (RANK[b.state] ?? 9) || came(b) - came(a))[0];
  if (match) return out('match', match);

  const result = times.find((t) => t.full);
  if (result) return out('result', result.r);

  // Of two that are loaded, the one that is expected to start first.
  const loaded = onField.filter((r) => r.state === 'loaded').flatMap((r) => {
    const at = takenAt(r, state, nowMs);
    return at === null ? [] : [{ r, at }];
  }).sort((a, b) => a.at - b.at)[0];
  if (loaded) return out('loaded', loaded.r);

  const again = (state.screens?.again ?? []).find((a) => nowMs < a.until && byKey[a.matchKey]?.state === 'replayPending' && here(byKey[a.matchKey]));
  if (again) return out('again', byKey[again.matchKey]);

  if (/** @type {any} */ (state.playoffs)?.screen) return out('selection');
  if (pause) return out('break');
  return out(card ? 'card' : 'turns');
}
