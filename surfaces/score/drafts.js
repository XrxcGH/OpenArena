// @ts-check
/**
 * Scorer drafts, kept on the tablet until the desk has them. A draft belongs
 * to one attempt at one match: the event and the start time of that run. A
 * replay, or the same match key in another event, starts empty, so a tablet
 * never resends values nobody entered for this attempt. No DOM here; tests
 * run it in Node.
 */

/**
 * @typedef {{ attempt: string, values: Record<string, unknown>, rev?: number, unsent?: true, station?: string }} Draft
 *   `rev`: the desk's revision the values came from. `unsent`: a value here has not reached the desk. `station`: the one its last tap was made on.
 * @typedef {{ matchKey: string, stationId: string, device: string, seq: number, values: Record<string, unknown>, enteredAt: string, startedAt?: string, seenRev?: number, returns?: number, final?: true }} Queued
 * @typedef {{ meta: { eventKey: string | null }, matches: { byKey: Record<string, { state: string, startedAt: string | null } | undefined> } }} PubLike
 */

/** Where drafts live in local storage, after `openarena.score.`. Version 1 drafts had no attempt. */
export const DRAFTS_KEY = 'drafts.v2';

/**
 * The attempt id: the event and the start time of this run of the match. A
 * replay or another event gives a new id; a resume after an abort keeps the
 * start time, so it keeps the draft.
 * @param {string | null | undefined} eventKey
 * @param {{ startedAt: string | null } | null | undefined} record
 */
export function attemptOf(eventKey, record) {
  return `${eventKey ?? ''}|${record?.startedAt ?? ''}`;
}

/** @param {string} attempt @returns {[string, string]} */
function split(attempt) {
  const i = attempt.indexOf('|');
  return i < 0 ? [attempt, ''] : [attempt.slice(0, i), attempt.slice(i + 1)];
}

/**
 * True when a draft belongs to the current attempt. A draft made before the
 * feed knew the start time ('ev|') matches any start in the same event; a
 * draft made before the feed loaded at all ('' or '|') matches anything.
 * @param {string} draft
 * @param {string} current
 */
export function sameAttempt(draft, current) {
  if (draft === current) return true;
  const [de, ds] = split(draft);
  const [ce] = split(current);
  if (de === '' && ds === '') return true;
  return de === ce && ds === '';
}

/**
 * The drafts of a page that opens. One that does not name its run may be from
 * an earlier one, so it is not used.
 * @param {Record<string, Draft>} drafts
 * @returns {Record<string, Draft>}
 */
export function savedDrafts(drafts) {
  return Object.fromEntries(Object.entries(drafts).filter(([, d]) => split(d?.attempt ?? '').every((x) => x !== '')));
}

/**
 * Brings drafts and the send queue in line with what the desk has open. A
 * draft with nothing unsent follows an entry another tablet sent for the same
 * station; an unsent one keeps its values and the revision they came from.
 * @param {Record<string, Draft>} drafts
 * @param {Queued[]} queue
 * @param {Array<{ matchKey: string, state: string, myEntry?: { flat?: Record<string, unknown>, rev?: number, device?: string } | null }>} matches the open matches from /api/score/context
 * @param {PubLike | null} pub public state, or null before it loads
 * @param {string} [device] this tablet's own id
 * @returns {{ drafts: Record<string, Draft>, queue: Queued[], changed: boolean, dropped: Queued[] }} dropped: the queued entries taken out, so the page can show them
 */
export function reconcileDrafts(drafts, queue, matches, pub, device = '') {
  /** @type {Record<string, Draft>} */
  const out = { ...drafts };
  let q = queue;
  let changed = false;
  /** @type {Queued[]} */
  const dropped = [];
  /** @param {string} key */
  const drop = (key) => {
    if (key in out) {
      delete out[key];
      changed = true;
    }
    const kept = q.filter((item) => item.matchKey !== key);
    if (kept.length !== q.length) {
      dropped.push(...q.filter((item) => item.matchKey === key));
      q = kept;
      changed = true;
    }
  };
  for (const m of matches) {
    const key = m.matchKey;
    // Entry never opens while a match is only loaded: anything here is from an earlier attempt or another event.
    if (m.state === 'loaded') {
      drop(key);
      continue;
    }
    const cur = pub ? attemptOf(pub.meta.eventKey, pub.matches.byKey[key] ?? null) : null;
    const draft = out[key];
    if (draft && cur !== null) {
      if (!sameAttempt(draft.attempt, cur)) drop(key);
      else if (draft.attempt !== cur) {
        out[key] = { ...draft, attempt: cur };
        changed = true;
      }
    }
    // Start from what the desk already has, so a reloaded tablet shows its last entry.
    const mine = m.myEntry;
    if (!mine?.flat) continue;
    const rev = mine.rev === undefined ? {} : { rev: mine.rev };
    const now = out[key];
    if (!now) {
      out[key] = { attempt: cur ?? '', values: { ...mine.flat }, ...rev };
      changed = true;
    } else if (now.rev !== mine.rev && (mine.device === device || !now.unsent)) {
      // This tablet's own entry was made from this draft. Another tablet's replaces it only when nothing here is unsent.
      out[key] = { ...now, ...(mine.device === device ? {} : { values: { ...mine.flat } }), ...rev };
      changed = true;
    }
  }
  if (pub) {
    const open = new Set(matches.map((m) => m.matchKey));
    for (const key of Object.keys(out)) {
      if (open.has(key)) continue;
      // A stopped match may resume with the same start time, so its draft stays.
      if (pub.matches.byKey[key]?.state === 'aborted') continue;
      delete out[key];
      changed = true;
    }
  }
  return { drafts: out, queue: q, changed, dropped };
}

/** @param {number} n */
export function waitingLine(n) {
  return n === 1 ? '1 entry waiting to send.' : `${n} entries waiting to send.`;
}

/**
 * @param {string} enteredAt
 * @param {(ms: number) => string} clockText
 */
export function sentLine(enteredAt, clockText) {
  const at = Date.parse(enteredAt);
  return Number.isFinite(at) ? `Sent. The desk has this tablet's entry from ${clockText(at)}.` : 'Sent. The desk has this tablet\'s entry.';
}

/**
 * While the match runs and on the check screen, before Send final: the entry
 * is saved here and the desk has it, but nothing final is sent, so it never says Sent.
 * @param {string} enteredAt
 * @param {(ms: number) => string} clockText
 */
export function syncedLine(enteredAt, clockText) {
  const at = Date.parse(enteredAt);
  return Number.isFinite(at) ? `Saved on this tablet. Synced at ${clockText(at)}.` : 'Saved on this tablet.';
}

/** @param {string} id */
export function unknownStationLine(id) {
  return `This link names station ${id}, which this event does not have. Pick this tablet's station.`;
}

/** Shown under the station picker while a match is open. */
export const STATION_LOCKED = 'The station is locked while a match is open.';
