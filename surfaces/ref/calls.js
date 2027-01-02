// @ts-check
/**
 * The calls of a referee or head referee tablet on their way to the core:
 * fouls, counts, and cards. Each one is kept on the tablet until the core has
 * it, in the order it was made, so a lost link or a reload loses nothing. The
 * core takes the same call twice and writes it once. A call the core refuses
 * leaves the line and stays on the screen with the reason until it is read.
 * No DOM here; tests run it in Node.
 */

/**
 * @typedef {{ path: string, body: Record<string, any>, says: string, at: number, tried?: boolean, sentAt?: number, show?: Record<string, any> }} Call
 *   `says`: the call in words, for the screen when the core refuses it. `tried`: it went out, so the core may have it. `sentAt`: when the core had it. `show`: what the page draws until the core answers.
 * @typedef {{ status: number, ok: boolean, says?: string, code?: string, problems?: string[] }} Reply
 * @typedef {import('../shared/crew-parts.js').Foul} Foul
 */

export const CALLS_KEY = 'openarena.crew.calls';

/** What an answer means: taken, wait and send again, or refused for good. @param {Reply} r @returns {'sent' | 'wait' | 'refused'} */
export function answerOf(r) {
  if (r.ok) return 'sent';
  if (r.status === 0 || r.status >= 500 || r.status === 401 || (r.status === 403 && !r.code)) return 'wait';
  return 'refused';
}

/** Calls the core does not have yet. @param {Call[]} calls */
export const unsent = (calls) => calls.filter((c) => c.sentAt === undefined);

/** Takes out the calls that an answer already shows: those the core had before the page asked. @param {Call[]} calls @param {number} askedAt */
export const settled = (calls, askedAt) => calls.filter((c) => c.sentAt === undefined || c.sentAt >= askedAt);

/** Whether an answer may show some of these taps already, and nobody can tell which: they were on their way when the page asked. @param {Call[]} calls @param {number} askedAt */
export const unsure = (calls, askedAt) => calls.some((c) => c.path === '/api/foul/count' && (c.sentAt === undefined ? c.tried : c.sentAt >= askedAt));

/** An id for a foul, a card, or a tap. @param {string} kind */
export function callId(kind) {
  const b = new Uint8Array(9);
  crypto.getRandomValues(b);
  return `${kind}-${[...b].map((x) => x.toString(36).padStart(2, '0')).join('').slice(0, 16)}`;
}

/**
 * The fouls the core has, with this tablet's own calls on top.
 * @param {readonly Foul[]} fouls newest first @param {Call[]} calls @param {string} matchKey
 * @returns {Foul[]}
 */
export function withCalls(fouls, calls, matchKey) {
  let out = fouls.map((f) => ({ ...f }));
  for (const c of calls) {
    if (c.body.matchKey !== matchKey) continue;
    const wait = c.sentAt === undefined;
    const has = out.find((f) => f.foulId === c.body.foulId);
    if (c.path === '/api/foul/add') {
      if (has) continue;
      const kind = c.body.kind;
      out = [/** @type {Foul} */ ({ auto: false, place: '', ...c.show, foulId: c.body.foulId, version: 1, side: c.body.side, kind, team: c.body.team, removed: false, wait }), ...out];
    } else if (has && c.path === '/api/foul/change' && has.version <= c.body.version) {
      Object.assign(has, { ...c.show, side: c.body.side, kind: c.body.kind, team: c.body.team, version: c.body.version + 1, wait });
    } else if (has && c.path === '/api/foul/remove' && has.version <= c.body.version) {
      Object.assign(has, { removed: c.body.removed, version: c.body.version + 1, wait });
    }
  }
  return out;
}

/**
 * A tablet's own count with its taps that are still on the way.
 * @param {Record<string, { minor: number, major: number }>} counts @param {Call[]} calls @param {string} matchKey
 */
export function withTaps(counts, calls, matchKey) {
  /** @type {Record<string, { minor: number, major: number }>} */
  const out = { red: { minor: 0, major: 0 }, blue: { minor: 0, major: 0 } };
  for (const [s, c] of Object.entries(counts ?? {})) out[s] = { ...c };
  for (const c of calls) {
    if (c.path !== '/api/foul/count' || c.body.matchKey !== matchKey) continue;
    const at = (out[c.body.side] ??= { minor: 0, major: 0 });
    const k = /** @type {'minor' | 'major'} */ (c.body.kind);
    at[k] = Math.max(0, at[k] + c.body.by);
  }
  return out;
}

/**
 * The cards the core has, with this tablet's own on top.
 * @param {readonly any[]} cards @param {Call[]} calls @param {string} matchKey @returns {any[]}
 */
export function withCards(cards, calls, matchKey) {
  let out = cards.map((c) => ({ ...c }));
  for (const c of calls) {
    const wait = c.sentAt === undefined;
    if (c.path === '/api/card/give' && c.body.matchKey === matchKey) {
      const has = out.find((x) => x.cardId === c.body.cardId);
      if (has && has.version >= c.body.version) continue;
      const now = { cardId: c.body.cardId, version: c.body.version, side: c.body.side, team: c.body.team, given: c.body.card, ...c.show, wait };
      out = has ? out.map((x) => (x === has ? { ...x, ...now } : x)) : [now, ...out];
    } else if (c.path === '/api/card/take-back') {
      out = out.filter((x) => x.cardId !== c.body.cardId || x.version > c.body.version);
    }
  }
  return out;
}

/**
 * The line of calls: keeps them in local storage and sends them one by one.
 * @param {{ post: (path: string, body: unknown) => Promise<Reply>, changed: () => void, store?: Storage | null }} o
 */
export function startCalls(o) {
  const store = o.store === undefined ? localStorage : o.store;
  /** @type {{ calls: Call[], refused: Array<{ call: Call, says: string }> }} */
  let line = { calls: [], refused: [] };
  try {
    const kept = JSON.parse(store?.getItem(CALLS_KEY) ?? 'null');
    if (Array.isArray(kept?.calls) && Array.isArray(kept?.refused)) line = kept;
  } catch {
    // Nothing readable: start empty.
  }
  const save = () => {
    try {
      store?.setItem(CALLS_KEY, JSON.stringify(line));
    } catch {
      // Full or private storage: the calls still send from memory.
    }
  };
  /** @type {Promise<boolean> | null} */
  let running = null;
  let disk = false;
  const run = async () => {
    for (let c = unsent(line.calls)[0]; c; c = unsent(line.calls)[0]) {
      c.tried = true;
      const r = await o.post(c.path, c.body);
      const how = answerOf(r);
      const was = disk;
      disk = r.code === 'diskRefused';
      if (how === 'wait') {
        if (disk !== was) o.changed();
        return false;
      }
      if (how === 'sent') c.sentAt = Date.now();
      else {
        line.calls = line.calls.filter((x) => x !== c);
        line.refused.push({ call: c, says: r.problems?.length ? r.problems.join(' ') : (r.says ?? 'The desk refused this call.') });
      }
      save();
      o.changed();
    }
    return true;
  };
  const flush = () => (running ??= run().finally(() => {
    running = null;
  }));
  return {
    /** @returns {Call[]} */
    get calls() {
      return line.calls;
    },
    get refused() {
      return line.refused;
    },
    /** The desk's disk refused the last call. */
    get disk() {
      return disk;
    },
    /** Keeps a call and sends it. @param {string} path @param {Record<string, any>} body @param {string} says @param {Record<string, any>} [show] */
    add(path, body, says, show) {
      line.calls.push({ path, body, says, at: Date.now(), ...(show ? { show } : {}) });
      save();
      o.changed();
      void flush();
    },
    /** Sends what waits. True when nothing is left. */
    flush,
    /** @param {number} askedAt when the page asked for the answer it now has */
    settle(askedAt) {
      const kept = settled(line.calls, askedAt);
      if (kept.length === line.calls.length) return;
      line.calls = kept;
      save();
    },
    /** The first refused call was read. */
    read() {
      line.refused.shift();
      save();
      o.changed();
    },
  };
}
/** @typedef {ReturnType<typeof startCalls>} Calls */
