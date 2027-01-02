// @ts-check
/**
 * The scorer tablet's send queue and its held list. An entry leaves the queue
 * only when the desk has it (accepted or a duplicate). A refusal the tablet
 * cannot fix by waiting moves the entry to the held list with the desk's
 * reason; it stays there until the scorer sends it again or discards it.
 * An entry for a station another tablet holds is held too: only a person's Send
 * again tries it once more, and the entries behind it still send. Waiting
 * (offline, signed out, the desk is not scoring) leaves everything where it is.
 * No DOM here; tests run it in Node.
 */
import { sentLine, syncedLine } from './drafts.js';

/**
 * @typedef {import('./drafts.js').Queued} Queued
 * @typedef {{ item: Queued, says: string, problems: string[], code: string, heldAt: string, eventKey: string, title: string, lines: Array<[string, string]> }} Held
 * @typedef {'sent' | 'offline' | 'signIn' | 'wait' | 'hold'} Outcome
 * @typedef {{ status: number, ok: boolean, says?: string, problems?: string[], code?: string }} Reply
 * @typedef {{ eventKey: string, nowIso: string, title: string, lines: Array<[string, string]> }} Meta
 * @typedef {{ queue: Queued[], held: Held[] }} Lists
 */

/** Where the held list lives in local storage, after `openarena.score.`. */
export const HELD_KEY = 'held.v1';

/** Codes that mean wait and send again later, never hold. */
export const WAIT_CODES = ['notScoring'];

export const SAVED_SENDING = 'Saved on this tablet. Sending.';
export const WAIT_OFFLINE = 'Saved on this tablet. It sends on its own when the link to the desk is back.';
export const WAIT_DISK = 'The desk cannot save now: its disk is full or has a fault. Tell the desk. It sends on its own when the desk can save again.';
export const WAIT_SIGN_IN = 'Saved on this tablet. Sign in again to send it.';
export const CHANGED_OPEN = 'Changed on this tablet and not sent. Tap Send now.';
export const CHANGED_CLOSED = 'This tablet shows values the desk does not have. Tell the head referee.';
export const NOTHING_SENT = 'Nothing sent yet.';
export const HELD_HEAD = 'Not sent';
export const HELD_NOTE = 'The desk refused these entries. They stay on this tablet until you send them again or discard them.';
export const SEND_AGAIN = 'Send again';
export const DISCARD = 'Discard';
export const DISCARD_CONFIRM = 'Yes, throw these away';
export const DISCARD_KEEP = 'Keep them';
export const OTHER_EVENT = 'From another event. It cannot be sent here.';
export const EARLIER_RUN_SAYS = 'This entry was for an earlier run of this match. The replay starts empty.';

/**
 * What a reply to an entry means for the queue. Only a success or a duplicate
 * drops an entry; an unknown refusal holds it.
 * @param {Reply} r
 * @returns {Outcome}
 */
export function classify(r) {
  if (r.ok) return 'sent';
  if (r.code === 'diskRefused') return 'wait';
  if (r.status === 0 || r.status >= 500) return 'offline';
  if (r.status === 401 || (r.status === 403 && !r.code)) return 'signIn';
  if (r.code && WAIT_CODES.includes(r.code)) return 'wait';
  return 'hold';
}

/** The same queued entry: same station, tablet, and sequence number. @param {Queued} a @param {Queued} b */
export function sameItem(a, b) {
  return a.stationId === b.stationId && a.device === b.device && a.seq === b.seq;
}

/** @param {Held} h */
export function heldKey(h) {
  return `${h.item.stationId}|${h.item.seq}`;
}

/**
 * @param {Queued} item
 * @param {Reply} r
 * @param {Meta} meta
 * @returns {Held}
 */
export function makeHeld(item, r, meta) {
  return { item, says: r.says ?? 'The desk refused this entry.', problems: r.problems ?? [], code: r.code ?? '', heldAt: meta.nowIso, eventKey: meta.eventKey, title: meta.title, lines: meta.lines };
}

/**
 * Adds a held entry. A newer one for the same match and station replaces the
 * older, never the other way around: the answer to an older one may come last.
 * An earlier-run entry never replaces one for this run.
 * @param {Held[]} held
 * @param {Held} h
 */
export function holdInto(held, h) {
  const early = h.code === 'earlierRun';
  const same = (/** @type {Held} */ x) => x.item.matchKey === h.item.matchKey && x.item.stationId === h.item.stationId && (x.code === 'earlierRun') === early;
  if (held.some((x) => same(x) && x.item.seq > h.item.seq)) return held;
  return [...held.filter((x) => !same(x)), h];
}

/**
 * The queue and held list after one send.
 * @param {Lists} s
 * @param {Queued} item the entry that was sent
 * @param {Reply} r
 * @param {Meta} meta
 * @returns {Lists & { outcome: Outcome, stop: boolean, why: string }}
 */
export function afterSend(s, item, r, meta) {
  const outcome = classify(r);
  // By identity, never by position: an entry queued while this one was in flight stays.
  const without = () => s.queue.filter((q) => !sameItem(q, item));
  if (outcome === 'sent') return { queue: without(), held: s.held, outcome, stop: false, why: '' };
  if (outcome === 'offline') return { queue: s.queue, held: s.held, outcome, stop: true, why: WAIT_OFFLINE };
  if (outcome === 'signIn') return { queue: s.queue, held: s.held, outcome, stop: true, why: WAIT_SIGN_IN };
  if (outcome === 'wait') return { queue: s.queue, held: s.held, outcome, stop: true, why: r.code === 'diskRefused' ? WAIT_DISK : (r.says ?? '') };
  // A newer entry for this match and station, queued while this one was in flight, replaces it: never hold the older values.
  const newer = s.queue.some((q) => q.matchKey === item.matchKey && q.stationId === item.stationId && q.seq > item.seq);
  if (newer) return { queue: without(), held: s.held, outcome, stop: false, why: '' };
  return { queue: without(), held: holdInto(s.held, makeHeld(item, r, meta)), outcome, stop: false, why: '' };
}

/**
 * What an entry was made from, sent with it: the station's revision, and how
 * often the match was sent back. The revision is the one the draft's values
 * came from; without one it is the desk's now, for Send again, where a person
 * checked the values. Empty when the match is not open.
 * @param {Array<{ matchKey: string, revs?: Record<string, number>, returns?: number }>} matches the open matches from /api/score/context
 * @param {string} matchKey
 * @param {string} stationId
 * @param {number} [draftRev]
 * @returns {{ seenRev?: number, returns?: number }}
 */
export function seenBy(matches, matchKey, stationId, draftRev) {
  const m = matches.find((x) => x.matchKey === matchKey);
  return m?.revs ? { seenRev: draftRev ?? m.revs[stationId] ?? 0, returns: m.returns ?? 0 } : {};
}

/**
 * Moves a held entry back to the end of the queue with a new sequence number
 * and the revision the tablet sees now. Its send back count stays, so a final
 * from before a send back never counts as the answer to it.
 * @param {Lists} s
 * @param {string} key
 * @param {number} seq
 * @param {number} [seenRev]
 * @returns {Lists}
 */
export function retryHeld(s, key, seq, seenRev) {
  const h = s.held.find((x) => heldKey(x) === key);
  // An entry from an earlier run never goes back in the queue: the replay starts empty.
  if (!h || h.code === 'earlierRun') return s;
  const { seenRev: _seenRev, ...item } = h.item;
  return { queue: [...s.queue, { ...item, seq, ...(seenRev === undefined ? {} : { seenRev }) }], held: s.held.filter((x) => x !== h) };
}

/** @param {Held[]} held @param {string} key */
export function discardHeld(held, key) {
  return held.filter((x) => heldKey(x) !== key);
}

/** A held entry from another event, or from an earlier run of its match, cannot be sent here. @param {Held} h @param {string} eventKey */
export function canRetry(h, eventKey) {
  if (h.code === 'earlierRun') return false;
  return h.eventKey === '' || h.eventKey === eventKey;
}

/** @param {unknown} v */
function valueText(v) {
  if (v === true) return 'Yes';
  if (v === false) return 'No';
  if (v === null || v === undefined || v === '') return 'None';
  return String(v);
}

/**
 * The values of an entry in words, for the held card.
 * @param {Record<string, unknown>} values
 * @param {Record<string, string>} labels path to label
 * @returns {Array<[string, string]>}
 */
export function valueLines(values, labels) {
  return Object.entries(values).map(([path, v]) => [labels[path] ?? path, valueText(v)]);
}

/** Shallow, over every key in either; a missing key equals undefined. @param {Record<string, unknown>} a @param {Record<string, unknown>} b */
export function sameValues(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (a[k] !== b[k]) return false;
  return true;
}

/**
 * The draft once the desk has these values. A newer tap keeps it unsent.
 * @param {import('./drafts.js').Draft} draft
 * @param {Record<string, unknown>} values the entry the desk took
 * @returns {import('./drafts.js').Draft}
 */
export function sentDraft(draft, values) {
  if (!draft.unsent || !sameValues(draft.values, values)) return draft;
  const { unsent: _unsent, ...rest } = draft;
  return rest;
}

/**
 * The drafts that are about to go with a count that is nowhere else: not with the desk, not in the queue, and not in the
 * refused list. They are queued first, so the desk takes them or the scorer reads why not.
 * @param {Record<string, import('./drafts.js').Draft>} drafts @param {Record<string, import('./drafts.js').Draft>} kept the drafts that stay @param {Lists} s
 * @returns {string[]} match keys
 */
export function unseenDrafts(drafts, kept, s) {
  return Object.keys(drafts).filter((key) => {
    const d = drafts[key];
    // An entry holds only what its station scores.
    const has = (/** @type {Queued} */ q) => q.matchKey === key && d?.attempt.endsWith(`|${q.startedAt ?? ''}`) && Object.entries(q.values).every(([p, v]) => d?.values[p] === v) && Object.keys(q.values).length > 0;
    return d?.unsent && !kept[key]?.unsent && !s.queue.some(has) && !s.held.some((x) => has(x.item));
  });
}

/**
 * The matches whose draft was marked unsent when this page opened: taps made
 * just before the page before it went away. `take` gives each one once, when
 * its match is open and known to be the same run.
 * @param {Record<string, import('./drafts.js').Draft>} drafts the drafts the page opened with
 */
export function leftBehind(drafts) {
  const left = new Set(Object.keys(drafts).filter((k) => drafts[k]?.unsent));
  return {
    /**
     * @param {Lists & { drafts: Record<string, import('./drafts.js').Draft>, matches: Array<{ matchKey: string, state: string, myEntry?: { flat?: Record<string, unknown> } | null }>, attemptOf: (key: string) => string, stationId: string, own?: (key: string, stationId: string, values: Record<string, unknown>) => Record<string, unknown> }} o `own`: what a station sends of the values
     * @returns {Array<{ matchKey: string, stationId: string }>} what to queue now
     */
    take(o) {
      return o.matches.flatMap(({ matchKey, state, myEntry }) => {
        const d = o.drafts[matchKey];
        // A run that did not start in the public state yet is looked at again.
        if (state === 'loaded' || !left.has(matchKey) || (d && d.attempt !== o.attemptOf(matchKey) && o.attemptOf(matchKey).endsWith('|'))) return [];
        left.delete(matchKey);
        if (!d?.unsent || d.attempt !== o.attemptOf(matchKey)) return [];
        const stationId = d.station ?? o.stationId;
        const own = o.own?.(matchKey, stationId, d.values) ?? d.values;
        const same = (/** @type {Queued} */ q) => q.matchKey === matchKey && q.stationId === stationId && sameValues(q.values, own);
        // It waits already, the desk refused it and a person has to look, or the desk has it.
        if (o.queue.some(same) || o.held.some((x) => x.code !== 'earlierRun' && same(x.item))) return [];
        return myEntry && stationId === o.stationId && sameValues(own, myEntry.flat ?? {}) ? [] : [{ matchKey, stationId }];
      });
    },
  };
}

/**
 * One match's status line on the tablet: refused, waiting, sending, sent, changed, or nothing yet.
 * Sent only once the desk has a final entry; a working entry the desk has reads saved and synced.
 * @param {{ matchKey: string, stationId: string, open: boolean, queue: Queued[], held: Held[], pending: boolean, offline: boolean, why: string, myEntry: { flat?: Record<string, unknown>, enteredAt?: string, final?: boolean } | null, values: Record<string, unknown>, clockText: (ms: number) => string }} o
 * @returns {{ tone: 'sent' | 'busy' | 'wait' | 'bad' | 'note' | 'none', glyph: string, text: string }}
 */
export function entryStatus(o) {
  const mine = (/** @type {Queued} */ q) => q.matchKey === o.matchKey && q.stationId === o.stationId;
  const refused = o.held.find((h) => mine(h.item) && h.code !== 'earlierRun');
  if (refused) return { tone: 'bad', glyph: '\u2715', text: `Refused. ${refused.says}` };
  if (o.pending || o.queue.some(mine)) {
    if (o.offline) return { tone: 'wait', glyph: '\u27F2', text: WAIT_OFFLINE };
    if (o.why) return { tone: 'wait', glyph: '\u27F2', text: `Saved on this tablet, not sent yet. ${o.why}` };
    return { tone: 'busy', glyph: '\u25CF', text: SAVED_SENDING };
  }
  if (o.myEntry && sameValues(o.values, o.myEntry.flat ?? {})) {
    const at = o.myEntry.enteredAt ?? '';
    return { tone: 'sent', glyph: '\u2713', text: o.myEntry.final === true ? sentLine(at, o.clockText) : syncedLine(at, o.clockText) };
  }
  if (o.myEntry || Object.keys(o.values).length > 0) return { tone: 'note', glyph: '!', text: o.open ? CHANGED_OPEN : CHANGED_CLOSED };
  return { tone: 'none', glyph: '', text: NOTHING_SENT };
}
