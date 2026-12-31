// @ts-check
/**
 * What a main screen shows, highest first, in one place:
 *
 * 1. An emergency. The frame draws its plate over everything (surface.js), so it never waits for this order.
 * 2. A match that needs the screen: running, then stopped, then being scored or checked, then a result for its full time.
 * 3. A loaded match that has taken the screen, then PLAYED AGAIN.
 * 4. Alliance selection, or a ceremony. A loaded match waits for a ceremony until SHOW MATCH.
 * 5. An item the desk chose. With SHOW ANYWAY it covers 3 too, and never 2.
 * 6. The delay card. Under anything above it, and in a planned break, it is a strip.
 * 7. An item of the autopilot, when it is on (packages/domain/src/autopilot.ts).
 * 8. The clock of a planned break.
 * 9. The last result, when the event keeps it until the next match.
 * 10. The base picture of the autopilot. Without it: up next, the rankings, and the slides in turn.
 *
 * A screen with a field follows only that field. Any other takes the highest
 * of all fields. Pure: the display draws it, and the desk's words come from it.
 */

import { isFun, isPractice } from './model.js';
import { publicTimes } from './next-rows.js';

/**
 * @typedef {import('./model.js').PublicState} PublicState
 * @typedef {import('./model.js').MatchRecord} MatchRecord
 * @typedef {NonNullable<PublicState['alerts']['statusCard']>} StatusCard
 * @typedef {{ matchKey: string, from: number | null, until: number | null, strip?: number }} ResultTime
 * @typedef {{ kind: string, title: string, from: number, to: number }} PlannedBreak
 * @typedef {{ id: string, n: number, starts: number, from: number, until: number, any?: true, fieldId?: string, card?: string, pin?: true }} CrowdItem
 * @typedef {{ part: string, base: string, since: number, item: CrowdItem | null }} AutoShow
 * @typedef {{ main: Record<string, AutoShow>, side: AutoShow, time: { key: string, at: number | null } | null, first: { what: string, day: string, at: number | null, about: boolean }, selectionAt: number | null }} CrowdAuto
 * @typedef {'match' | 'result' | 'loaded' | 'again' | 'selection' | 'ceremony' | 'item' | 'card' | 'break' | 'turns'} ShownKind
 * @typedef {{ kind: ShownKind, record: MatchRecord | null, strips: MatchRecord[], card: StatusCard | null, break: PlannedBreak | null, item: CrowdItem | null, auto: AutoShow | null, base: boolean }} Shown
 *   `strips`: results that something newer covers. `card`: a delay card that is only a strip here. `base`: a result that had its time and stays until the next match.
 *   `auto`: what the autopilot chose for this screen, when the turn is its own.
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
  // The thank you of a fun match nobody counted shows for the result time.
  if (r.endedAt) return nowMs - ms(r.endedAt) < (state.screens?.resultSec ?? 30) * 1000;
  // A saved practice score counts as posted: it shows for its result time.
  if (r.state === 'committed' && state.results[r.match.matchKey]) return false;
  const over = [ms(r.stopped?.at), ms(r.since), ms(r.startedAt)].find(Number.isFinite);
  return over !== undefined && nowMs - over < PRACTICE_LEAVES_MS;
}

/** What the screens showed before there were switches. */
const TODAY = new Set(['upNext', 'rankings', 'breakClock']);

/** Whether a crowd feature is on. @param {PublicState} state @param {string} id */
export const crowdOn = (state, id) => state.screens?.crowd?.on?.[id] ?? TODAY.has(id);

/** The item the desk chose for this screen, or null. One from before a match that started here is over, by the order of the log and not by a clock, however late the word of its end comes. @param {PublicState} state @param {number} nowMs @param {string | null} [fieldId] @returns {CrowdItem | null} */
export function itemNow(state, nowMs, fieldId) {
  const item = state.screens?.crowd?.item;
  return item && (!item.fieldId || item.fieldId === fieldId) && isUp(item, state, nowMs, fieldId) ? item : null;
}

/** @param {CrowdItem} item @param {PublicState} state @param {number} nowMs @param {string | null} [fieldId] */
const isUp = (item, state, nowMs, fieldId) => nowMs < item.until && crowdOn(state, item.id) && !startedSince(state, item.starts, fieldId);

/** By the order of the log, never by a clock. @param {PublicState} state @param {number} starts @param {string | null} [fieldId] */
const startedSince = (state, starts, fieldId) =>
  Object.values(state.matches.byKey).some((r) => (!fieldId || r.match.fieldId === fieldId) && (r.startedSeq ?? 0) > starts) ||
  // Also a match that was discarded since.
  Object.entries(state.matches.starts ?? {}).some(([f, n]) => (!fieldId || f === fieldId) && n > starts);

/** Whether the page of a ceremony is up. Any match that starts ends it. @param {PublicState} state */
export function ceremonyOn(state) {
  const up = state.screens?.crowd?.ceremony;
  return up !== undefined && !startedSince(state, up.starts);
}

/** What the autopilot chose for this screen, or null while it is off. @param {PublicState} state @param {string | null} [fieldId] @returns {AutoShow | null} */
export const autoNow = (state, fieldId) => state.screens?.crowd?.auto?.main[fieldId ?? ''] ?? state.screens?.crowd?.auto?.main[''] ?? null;

/** Here a delay card is only a strip: nobody waits for a match. The bracket and the champions have no room for one. */
const AT_REST = new Set(['break', 'dayEnd', 'morning']);
const NO_ROOM = new Set(['bracket', 'champion']);
/** Here the next match is what the hall waits for, so the last result may stay. */
const IN_PLAY = new Set(['late', 'playoffs', 'between', 'longGap']);

/** When a loaded match is expected to start, and from when it may have the screen. Null while nobody knows. @param {MatchRecord} r @param {PublicState} state @param {number} nowMs @returns {{ clock: number, start: number, takes: number } | null} */
function due(r, state, nowMs) {
  const pause = breakNow(state, nowMs);
  const set = state.screens?.leadSec ?? null;
  const card = cardOn(state, r.match.fieldId);
  // While the event is held the start stands still too: the start of a late match is always the time now.
  const held = state.screens?.heldAt;
  const clock = held === undefined ? nowMs : Math.min(nowMs, held);
  const at = publicTimes(state, clock, r.match.fieldId).find((u) => u.record.match.matchKey === r.match.matchKey)?.atMs ?? clock;
  if (state.screens?.crowd?.match === r.match.matchKey) return { clock, start: at, takes: -Infinity };
  if (ceremonyOn(state)) return null;
  // The desk loads a fun match to show it at once, mostly in a break. Only a delay goes first.
  if (isFun(r.match) && (!card || BREAK_CARDS.has(card.kind))) return { clock, start: at, takes: -Infinity };
  if (set === null && !pause && !card) return { clock, start: at, takes: -Infinity };
  // Nobody knows when play goes on: the card stays.
  if (card && !card.returnAt) return null;
  const start = Math.max(at, pause?.to ?? -Infinity);
  return { clock, start, takes: start - (set === null ? WAITS_MS : set * 1000) };
}

/** The matches that are loaded and do not have the screen yet. `takesMs`: how long until they do, or null while a hold or a delay leaves that open. @param {PublicState} state @param {number} nowMs @param {string | null} [fieldId] @returns {Array<{ record: MatchRecord, takesMs: number | null }>} */
export function waitingLoaded(state, nowMs, fieldId) {
  return Object.entries(state.matches.onField).flatMap(([f, k]) => {
    const record = state.matches.byKey[k ?? ''];
    if (record?.state !== 'loaded' || (fieldId && f !== fieldId)) return [];
    const d = due(record, state, nowMs);
    if (d && d.clock >= d.takes) return [];
    return [{ record, takesMs: d && state.screens?.heldAt === undefined ? d.takes - d.clock : null }];
  });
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
  const item = itemNow(state, nowMs, fieldId);
  const auto = autoNow(state, fieldId);
  const own = auto?.item && isUp(auto.item, state, nowMs, fieldId) ? auto.item : null;
  const out = (/** @type {ShownKind} */ kind, /** @type {MatchRecord | null} */ record = null, base = false) => ({
    kind,
    record,
    strips: kind === 'match' || kind === 'result' ? times.filter((t) => t.strip && t.r !== record).map((t) => t.r) : [],
    card: kind === 'card' || (kind === 'break' && card && BREAK_CARDS.has(card.kind)) ? null : card,
    break: kind === 'break' ? pause : null,
    item: kind === 'item' ? (item ?? own) : null,
    auto: kind === 'turns' ? auto : null,
    base,
  });

  const onField = Object.keys(state.matches.onField).filter((f) => !fieldId || f === fieldId).flatMap((f) => {
    const r = byKey[state.matches.onField[f] ?? ''];
    return r ? [r] : [];
  });
  // Of two that run, the one the desk picked, else the one that started last. Of two that are stopped or checked, the one that got there last.
  const came = (/** @type {MatchRecord} */ r) => [r.state === 'aborted' ? ms(r.stopped?.at) : NaN, r.state === 'running' ? ms(r.startedAt) : ms(r.since), ms(r.startedAt)].find(Number.isFinite) ?? 0;
  const picked = (/** @type {MatchRecord} */ r) => r.state === 'running' && state.screens?.crowd?.running === r.match.matchKey;
  const match = onField.filter((r) => needsScreen(r, state, nowMs)).sort((a, b) => (RANK[a.state] ?? 9) - (RANK[b.state] ?? 9) || Number(picked(b)) - Number(picked(a)) || came(b) - came(a))[0];
  if (match) return out('match', match);

  const result = times.find((t) => t.full);
  if (result) return out('result', result.r);

  const selection = Boolean(/** @type {any} */ (state.playoffs)?.screen);
  const ceremony = ceremonyOn(state);
  if (item?.any && !selection && !ceremony) return out('item');

  // Of two that are loaded, the one the desk chose with SHOW MATCH, else the one that is expected to start first.
  const chosen = (/** @type {MatchRecord} */ r) => state.screens?.crowd?.match === r.match.matchKey;
  const loaded = onField.filter((r) => r.state === 'loaded').flatMap((r) => {
    const d = due(r, state, nowMs);
    return d && d.clock >= d.takes ? [{ r, at: d.start }] : [];
  }).sort((a, b) => Number(chosen(b.r)) - Number(chosen(a.r)) || a.at - b.at)[0];
  if (loaded) return out('loaded', loaded.r);

  const again = (state.screens?.again ?? []).find((a) => nowMs < a.until && byKey[a.matchKey]?.state === 'replayPending' && here(byKey[a.matchKey]));
  if (again) return out('again', byKey[again.matchKey]);

  if (selection) return out('selection');
  if (ceremony) return out('ceremony');
  if (item) return out('item');
  const rests = Boolean(pause && crowdOn(state, 'breakClock')) || (auto !== null && AT_REST.has(auto.part) && !NO_ROOM.has(auto.base));
  if (card && !rests) return out('card');
  if (own) return out('item');
  if (pause && crowdOn(state, 'breakClock')) return out('break');
  const last = (!auto || IN_PLAY.has(auto.part)) && state.screens?.untilNext && typeof (/** @type {any} */ (state.playoffs)?.bracket?.champion) !== 'number' ? times.find((t) => !isFun(t.r.match))?.r : undefined;
  const since = last ? ms(isPractice(last.match) ? last.savedAt ?? last.postedAt : last.postedAt) : NaN;
  if (last && !Object.values(byKey).some((r) => here(r) && ms(r.startedAt) > since)) return out('result', last, true);
  return out('turns');
}
