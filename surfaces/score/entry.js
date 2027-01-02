// @ts-check
/**
 * Score entry of one tablet, without a page: drafts, the send queue, and the
 * refused list, on the same pure parts and the same storage as scorer.js. The
 * new scorer page and the climb boxes of a referee tablet use it. Every value
 * is on the tablet the moment it is tapped, and leaves only when the desk has it.
 */

import { get, post } from '../shared/act.js';
import { DRAFTS_KEY, attemptOf, newestRun, reconcileDrafts, sameAttempt, sameEvent, savedDrafts } from './drafts.js';
import { EARLIER_RUN_SAYS, HELD_KEY, WAIT_DISK, afterSend, canRetry, discardHeld, heldKey, holdInto, leftBehind, makeHeld, retryHeld, sameValues, seenBy, sentDraft, unseenDrafts, valueLines } from './queue.js';

const PREFIX = 'openarena.score.';
/** @template T @param {string} key @param {T} otherwise @returns {T} */
export function load(key, otherwise) {
  try {
    const v = localStorage.getItem(PREFIX + key);
    return v === null ? otherwise : JSON.parse(v);
  } catch {
    return otherwise;
  }
}
/** @param {string} key @param {unknown} value */
export function save(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Full or private storage: the page still works from memory.
  }
}

/** Shown while the desk has not said which run of the match is on. */
export const READING_SAYS = 'Your count is kept. It opens in a moment.';

/** How long a tap waits for the next ones before the values are sent. Taps that never stop are sent this often. */
export const SEND_MS = 800;

/**
 * @param {{ pub: () => any, titleOf: (m: any) => string, changed: () => void }} o `pub`: the public state, for the run a value belongs to.
 */
export function startEntry(o) {
  let device = load('device', '');
  if (!/^[A-Za-z0-9_-]{4,40}$/.test(device)) {
    device = `t${Math.random().toString(36).slice(2, 10)}`;
    save('device', device);
  }
  /** @type {string | null} */
  let station = null;
  /** @type {import('./drafts.js').Queued[]} */
  let queue = load('queue', []);
  /** @type {Record<string, import('./drafts.js').Draft>} */
  let drafts = savedDrafts(load(DRAFTS_KEY, {}));
  const left = leftBehind(drafts);
  /** @type {import('./queue.js').Held[]} */
  let held = load(HELD_KEY, []);
  let offline = false;
  let why = '';
  let taken = '';
  /** @type {string | null} */
  let pending = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {any} */
  let context = null;
  /** @type {Record<string, string>} */
  const labels = {};

  const matches = () => /** @type {any[]} */ (context?.matches ?? []);
  /** Whether the run of each match is known: the public state is there, and the last poll is of the same event. */
  const known = () => Boolean(o.pub()) && sameEvent(o.pub(), matches());
  const nextSeq = (/** @type {string} */ id) => {
    const n = Number(load(`seq.${id}`, 0)) + 1;
    save(`seq.${id}`, n);
    return n;
  };
  const attempt = (/** @type {string} */ key) => {
    const p = o.pub();
    return p ? attemptOf(p.meta?.eventKey, newestRun(p.matches?.byKey?.[key], matches().find((m) => m.matchKey === key))) : '';
  };
  /** The match was loaded again and did not start: a value tapped now was meant for the run before. @param {string} at */
  const noRun = (at) => at.endsWith('|');
  const meta = (/** @type {import('./drafts.js').Queued} */ item) => {
    const m = matches().find((x) => x.matchKey === item.matchKey);
    return { eventKey: o.pub()?.meta?.eventKey ?? '', nowIso: new Date().toISOString(), title: m ? o.titleOf(m) : item.matchKey, lines: valueLines(item.values, labels) };
  };

  /** A tablet that changed its station in this match sends only what the new one scores. @param {string} key @param {string} id @param {Record<string, unknown>} all */
  const ownOf = (key, id, all) => {
    const paths = id === station ? matches().find((m) => m.matchKey === key)?.paths : null;
    return Object.fromEntries(Object.entries(all).filter(([p]) => !paths || p in paths));
  };
  /** Puts the whole draft in the queue. The newest one counts. @param {string} key @param {boolean} [final] @param {string | null} [id] the station that made it */
  const push = (key, final = false, id = station) => {
    if (!id) return;
    queue = queue.filter((q) => q.matchKey !== key || q.stationId !== id);
    const d = drafts[key];
    if (d) {
      d.unsent = true;
      save(DRAFTS_KEY, drafts);
    }
    const own = ownOf(key, id, d?.values ?? {});
    const startedAt = d ? d.attempt.slice(d.attempt.indexOf('|') + 1) : '';
    queue.push({ matchKey: key, stationId: id, device, seq: nextSeq(id), values: own, enteredAt: new Date().toISOString(), ...(startedAt ? { startedAt } : {}), ...seenBy(matches(), key, id, d?.rev ?? 0), ...(final ? { final: /** @type {const} */ (true) } : {}) });
    held = held.filter((x) => !(x.item.matchKey === key && x.item.stationId === id && x.code !== 'earlierRun'));
    save(HELD_KEY, held);
    save('queue', queue);
  };

  /** Queues the taps that still wait for the next one. */
  const settle = () => {
    clearTimeout(timer);
    timer = undefined;
    const key = pending;
    pending = null;
    if (key) push(key);
  };

  /** @type {Promise<void> | null} */
  let running = null;
  /** @returns {Promise<void>} */
  const run = async () => {
    let sent = false;
    let stop = false;
    while (queue.length > 0) {
      const item = /** @type {import('./drafts.js').Queued} */ (queue[0]);
      const r = await post('/api/score/entry', item, true);
      const a = afterSend({ queue, held }, item, r, meta(item));
      queue = a.queue;
      held = a.held;
      offline = a.outcome === 'offline';
      why = a.stop ? a.why : '';
      if (r.code === 'stationTaken') taken = r.says ?? '';
      save('queue', queue);
      save(HELD_KEY, held);
      if (a.outcome === 'sent') {
        sent = true;
        const d = drafts[item.matchKey];
        if (d) {
          // What it does not send stays on the tablet, and is not unsent.
          drafts[item.matchKey] = { ...sentDraft({ ...d, values: ownOf(item.matchKey, item.stationId, d.values) }, item.values), values: d.values };
          save(DRAFTS_KEY, drafts);
        }
      }
      stop = a.stop;
      if (stop) break;
    }
    if (sent) await refresh();
    // A tap that was queued while the desk was asked.
    if (!stop && queue.length > 0) return run();
    o.changed();
  };
  const flush = () => (running ??= run().finally(() => {
    running = null;
  }));

  let asked = 0;
  /** The newest question that has its answer. An answer to an earlier one says how it was before. */
  let had = 0;
  const refresh = async () => {
    const n = (asked += 1);
    const r = await get(`/api/score/context?station=${encodeURIComponent(station ?? '')}`);
    if (n < had) return r;
    had = n;
    offline = r.status === 0;
    if (!r.ok) return r;
    context = r;
    taken = r.stationClaim === 'other' ? (r.stationSays ?? '') : '';
    for (const m of matches()) for (const [path, info] of Object.entries(m.paths ?? {})) labels[path] = /** @type {any} */ (info).label ?? path;
    reconcile();
    return r;
  };

  /** Takes out drafts of an earlier run, and starts from what the desk has. Entries it takes out go to the refused list. */
  const reconcile = () => {
    if (!context) return;
    tidy();
    if (!station || !known()) return;
    const more = left.take({ drafts, queue, held, matches: matches(), attemptOf: attempt, stationId: station, own: ownOf });
    for (const x of more) if (x.matchKey !== pending) push(x.matchKey, false, x.stationId);
    if (more.length > 0) void flush();
  };
  const tidy = () => {
    const look = () => reconcileDrafts(drafts, queue, matches(), o.pub(), device);
    let rc = look();
    const unseen = unseenDrafts(drafts, rc.drafts, { queue, held });
    if (pending !== null && !rc.drafts[pending]?.unsent) {
      clearTimeout(timer);
      timer = undefined;
      pending = null;
    }
    for (const key of unseen) push(key, false, drafts[key]?.station ?? station);
    if (unseen.length > 0) rc = look();
    if (!rc.changed) return;
    drafts = rc.drafts;
    queue = rc.queue;
    for (const item of rc.dropped) held = holdInto(held, makeHeld(item, { status: 409, ok: false, says: EARLIER_RUN_SAYS, code: 'earlierRun' }, meta(item)));
    save(DRAFTS_KEY, drafts);
    save('queue', queue);
    if (rc.dropped.length > 0) save(HELD_KEY, held);
    if (unseen.length > 0) void flush();
  };

  const mine = (/** @type {string} */ key) => (/** @type {import('./drafts.js').Queued} */ q) => q.matchKey === key && q.stationId === station;
  const now = (/** @type {string} */ key) => {
    const d = drafts[key];
    return d && sameAttempt(d.attempt, attempt(key)) ? d : null;
  };
  const values = (/** @type {string} */ key) => /** @type {Record<string, any>} */ (now(key)?.values ?? {});

  /** The page may never come back: what waits goes now. */
  const leave = () => {
    if (!pending) return;
    settle();
    const last = queue.at(-1);
    // The one before it may never get its answer here. The core counts each number once.
    if (running && last) void post('/api/score/entry', last, true);
    else void flush();
  };
  globalThis.window?.addEventListener?.('pagehide', leave);
  globalThis.document?.addEventListener?.('visibilitychange', () => {
    if (document.visibilityState === 'hidden') leave();
    else if (queue.length > 0) void flush();
  });

  return {
    get station() {
      return station;
    },
    /** @param {string | null} id */
    use(id) {
      if (id === station) return;
      // A tap that still waits belongs to the station it was made on.
      settle();
      station = id;
      context = null;
    },
    /** Null too while the run of a match is unknown: a value entered then would belong to no run, and push the saved ones out. */
    get context() {
      return known() ? context : null;
    },
    get offline() {
      return offline;
    },
    /** The desk's disk refused the last send. */
    get disk() {
      return why === WAIT_DISK;
    },
    get taken() {
      return taken;
    },
    get held() {
      return held;
    },
    match: (/** @type {string} */ key) => (known() ? (matches().find((m) => m.matchKey === key) ?? null) : null),
    values,
    /** @param {string} key @param {Record<string, unknown>} change */
    set(key, change) {
      const at = attempt(key);
      if (!known() || noRun(at)) return o.changed();
      const prev = drafts[key];
      const same = prev && sameAttempt(prev.attempt, at);
      drafts[key] = { attempt: at, values: { ...(same ? prev.values : {}), ...change }, rev: same ? (prev.rev ?? 0) : 0, unsent: true, ...(station ? { station } : {}) };
      save(DRAFTS_KEY, drafts);
      if (pending && pending !== key) push(pending);
      pending = key;
      timer ??= setTimeout(() => {
        settle();
        void flush();
      }, SEND_MS);
      o.changed();
    },
    /** This tablet is done with a match. True once the desk has it. @param {string} key @param {Record<string, unknown>} fill values nobody touched, as they are shown */
    async final(key, fill) {
      const at = attempt(key);
      if (!known() || noRun(at)) return false;
      clearTimeout(timer);
      timer = undefined;
      if (pending && pending !== key) push(pending);
      pending = null;
      const prev = drafts[key];
      const same = prev && sameAttempt(prev.attempt, at);
      drafts[key] = { attempt: at, values: { ...fill, ...(same ? prev.values : {}) }, rev: same ? (prev.rev ?? 0) : 0, unsent: true, ...(station ? { station } : {}) };
      push(key, true);
      o.changed();
      // An entry already on its way ends first, then this one goes.
      await flush();
      if (queue.some(mine(key))) await flush();
      return !queue.some(mine(key)) && !held.some((x) => mine(key)(x.item));
    },
    /** @param {string} key @returns {'none' | 'saved' | 'sending' | 'waiting' | 'refused'} */
    status(key) {
      if (held.some((x) => mine(key)(x.item) && x.code !== 'earlierRun')) return 'refused';
      if (pending === key || queue.some(mine(key))) return offline || why ? 'waiting' : 'sending';
      const entry = matches().find((m) => m.matchKey === key)?.myEntry;
      if (entry && sameValues(values(key), entry.flat ?? {})) return 'saved';
      return now(key)?.unsent ? (offline || why ? 'waiting' : 'sending') : 'none';
    },
    /** How many values of a match the desk does not have yet. @param {string} key */
    waiting(key) {
      const q = queue.find(mine(key));
      const flat = matches().find((m) => m.matchKey === key)?.myEntry?.flat ?? {};
      const at = pending === key ? values(key) : q?.values;
      return at ? Object.entries(at).filter(([p, v]) => flat[p] !== v).map(([p]) => p) : [];
    },
    /** Whether a final is on its way. @param {string} key */
    finalQueued: (key) => queue.some((q) => mine(key)(q) && q.final === true),
    canRetry: (/** @type {import('./queue.js').Held} */ x) => canRetry(x, o.pub()?.meta?.eventKey ?? ''),
    /** @param {import('./queue.js').Held} x */
    retry(x) {
      const seenRev = seenBy(matches(), x.item.matchKey, x.item.stationId).seenRev;
      const s = retryHeld({ queue, held }, heldKey(x), nextSeq(x.item.stationId), seenRev);
      queue = s.queue;
      held = s.held;
      const d = drafts[x.item.matchKey];
      if (d && seenRev !== undefined) {
        d.rev = seenRev;
        save(DRAFTS_KEY, drafts);
      }
      save('queue', queue);
      save(HELD_KEY, held);
      void flush();
    },
    /** @param {import('./queue.js').Held} x */
    discard(x) {
      held = discardHeld(held, heldKey(x));
      save(HELD_KEY, held);
      const d = drafts[x.item.matchKey];
      // Nothing was tapped since: the page goes back to what the desk has.
      if (d && x.code !== 'earlierRun' && sameValues(ownOf(x.item.matchKey, x.item.stationId, d.values), x.item.values)) {
        delete drafts[x.item.matchKey];
        save(DRAFTS_KEY, drafts);
        reconcile();
      }
      o.changed();
    },
    refresh,
    reconcile,
    flush,
    async here() {
      if (!station) return;
      const r = await post('/api/score/presence', { stationId: station, queued: queue.length, held: held.length });
      if (r.status !== 0) offline = false;
      if (r.code === 'stationTaken') taken = r.says ?? '';
      else if (r.ok) taken = '';
      if (queue.length > 0) void flush();
    },
  };
}
/** @typedef {ReturnType<typeof startEntry>} Entry */

/** The values of a robot field by robot, in the order of the teams. @param {Record<string, any>} paths @param {string} side @param {string} field @returns {string[]} */
export function robotPaths(paths, side, field) {
  const all = Object.keys(paths).filter((p) => p.startsWith(`r.${side}.`));
  const spots = [...new Set(all.map((p) => p.split('.').slice(2, -1).join('.')))];
  return spots.map((s) => `r.${side}.${s}.${field}`).filter((p) => p in paths);
}
