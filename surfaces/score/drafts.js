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
 * @typedef {{ state: string, startedAt?: string | null, startedSeq?: number }} Run what one source says about a match: its state, and the number of its newest start
 * @typedef {{ meta: { eventKey: string | null }, matches: { byKey: Record<string, { state: string, startedAt: string | null, startedSeq?: number } | undefined> } }} PubLike
 */

/** Where drafts live in local storage, after `openarena.score.`. Version 1 drafts had no attempt. */
export const DRAFTS_KEY = 'drafts.v2';

/**
 * The newer of what the public state and the scorer context say about a match. Either one can be behind the other. A
 * later start is newer, and a match with no start time is newer than the same start: it was loaded again after it.
 * @template {Run} P @template {Run} M
 * @param {P | null | undefined} pub @param {M | null | undefined} m the match in the context
 * @returns {P | M | null}
 */
export function newestRun(pub, m) {
  if (!pub || !m || m.startedAt === undefined) return pub ?? (m?.startedAt === undefined ? null : m);
  const later = (m.startedSeq ?? 0) - (pub.startedSeq ?? 0);
  return later > 0 || (later === 0 && m.startedAt === null) ? m : pub;
}

/**
 * True while the public state and the scorer context speak of the same event. One of them is old when they do not, and
 * nobody can tell which: the same match key may be in both. A core from before the context named its event counts as the same.
 * @param {PubLike | null | undefined} pub @param {Array<{ eventKey?: string | null }>} matches
 */
export const sameEvent = (pub, matches) => matches.every((m) => m.eventKey === undefined || m.eventKey === pub?.meta.eventKey);

/**
 * The attempt id: the event and the start time of this run of the match. A
 * replay or another event gives a new id; a resume after an abort keeps the
 * start time, so it keeps the draft.
 * @param {string | null | undefined} eventKey
 * @param {{ startedAt?: string | null } | null | undefined} record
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
 * @param {Array<Run & { matchKey: string, eventKey?: string | null, myEntry?: { flat?: Record<string, unknown>, rev?: number, device?: string } | null }>} matches the open matches from /api/score/context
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
  /** @param {(item: Queued) => boolean} goes */
  const takeOut = (goes) => {
    if (!q.some(goes)) return;
    dropped.push(...q.filter(goes));
    q = q.filter((item) => !goes(item));
    changed = true;
  };
  /** @param {string} key */
  const drop = (key) => {
    if (key in out) {
      delete out[key];
      changed = true;
    }
    takeOut((item) => item.matchKey === key);
  };
  for (const m of matches) {
    const key = m.matchKey;
    if (pub && !sameEvent(pub, [m])) continue;
    const run = newestRun(pub?.matches.byKey[key], m);
    // Entry never opens while a match is only loaded: anything here is from an earlier attempt or another event.
    // The context can still say loaded after the match started, so the newer of the two decides.
    if (m.state === 'loaded' && (run ?? m).state === 'loaded') {
      drop(key);
      continue;
    }
    const cur = pub ? attemptOf(pub.meta.eventKey, run) : null;
    const draft = out[key];
    // An entry of an earlier run whose draft went before: the first entry of this run would push it out unseen.
    if (cur !== null && run) takeOut((item) => item.matchKey === key && Boolean(item.startedAt) && item.startedAt !== (run.startedAt ?? ''));
    if (draft && cur !== null) {
      if (!sameAttempt(draft.attempt, cur)) drop(key);
      else if (draft.attempt !== cur) {
        out[key] = { ...draft, attempt: cur };
        changed = true;
      }
    }
    // Start from what the desk already has, so a reloaded tablet shows its last entry.
    const mine = m.myEntry;
    // A context from before the replay started has the entry of the earlier run.
    if (!mine?.flat || (run && m.startedAt !== undefined && m.startedAt !== run.startedAt)) continue;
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
      const r = pub.matches.byKey[key];
      // A stopped match may resume with the same start time, and one still played may only be missing in an older context.
      // A public state from before the draft's own start says nothing about it. The draft stays.
      if (r && (['aborted', 'running', 'scoring', 'underReview'].includes(r.state) || (r.startedAt ?? '') < split(out[key]?.attempt ?? '')[1])) continue;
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
