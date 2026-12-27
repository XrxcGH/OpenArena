/**
 * Calls to the all-in-one routes. Every action needs a signed-in role; the
 * session rides in an HttpOnly cookie the core sets, so codes never sit in
 * this page's memory after sign-in.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { coreNow } from '../../lib/coreClock.js';
import { endAfter, isLate, linkBack, linkDown, pollSignal, readSignal, saveLimit, saveSignal, unsure } from '../../lib/link.js';
import { withLossAsk } from '../../lib/lossAsk.js';
import { withSignIn } from '../../lib/signInAsk.js';

export interface Reply {
  status: number;
  ok: boolean;
  says?: string;
  problems?: string[];
  /** On a refusal: the role that may do this, so the page can offer its sign-in in place. */
  signIn?: string;
  [key: string]: unknown;
}

async function read(res: Response): Promise<Reply> {
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch (err) {
    // The answer broke off: it says nothing.
    if (isLate(err)) throw err;
    body = {};
  }
  return { ...body, status: res.status, ok: res.ok && body.ok !== false } as Reply;
}

const NO_ANSWER = (): Reply => ({ status: 0, ok: false, says: 'OpenArena did not answer. Check that it is still running.' });

/** No answer after `limitMs` counts as none: the browser can have used a dead connection. Nothing is sent again from here. */
export async function post(path: string, body: unknown = {}, limitMs = saveLimit(path, body)): Promise<Reply> {
  try {
    if (linkDown.get()) return NO_ANSWER();
    const send = (to: string, what: unknown) => withSignIn(async () => read(await fetch(to, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(what), signal: limitMs ? endAfter(limitMs, saveSignal()) : saveSignal() })));
    return await withLossAsk(() => send(path, body), () => send('/api/log/loss', { action: 'goOn' }));
  } catch (err) {
    return isLate(err) ? { status: 0, ok: false, says: unsure(path) } : NO_ANSWER();
  }
}

/** One read, for a poll: a later one makes up for it. */
export async function getOnce(path: string, signal = pollSignal()): Promise<Reply> {
  try {
    const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', signal });
    return await read(res);
  } catch {
    return NO_ANSWER();
  }
}

/** A read that a page makes only once. The page stays while the link is lost, so the read is made again when it is back. */
export async function get(path: string): Promise<Reply> {
  for (;;) {
    await linkBack();
    const r = await getOnce(path, readSignal());
    if (r.status !== 0 || !linkDown.get()) return r;
  }
}

/** One action button's state: busy while it runs, then the core's reply. `retry` runs the last action again (after a sign-in). */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<Reply | null>(null);
  const last = useRef<{ path: string; body: unknown } | null>(null);
  const run = useCallback(async (path: string, body: unknown = {}) => {
    last.current = { path, body };
    setBusy(true);
    const r = await post(path, body);
    setReply(r);
    setBusy(false);
    return r;
  }, []);
  const retry = useCallback(async (): Promise<Reply | null> => (last.current ? run(last.current.path, last.current.body) : null), [run]);
  const clear = useCallback(() => setReply(null), []);
  return { busy, reply, run, retry, clear };
}

/** Polls a GET route while the page is open. `askedAt` (performance.now()) tells whether an answer is older than a save. */
export function usePoll(path: string | null, everyMs = 1000): Reply | null {
  const [reply, setReply] = useState<Reply | null>(null);
  useEffect(() => {
    if (!path) {
      setReply(null);
      return undefined;
    }
    let cancelled = false;
    // One question at a time: a browser keeps few open, and a hanging core must leave room for Stop All.
    let asking = false;
    const tick = async () => {
      if (asking || linkDown.get()) return;
      asking = true;
      const askedAt = performance.now();
      const r = { ...(await getOnce(path)), askedAt };
      asking = false;
      // The page keeps the last answer while the link is lost.
      if (!cancelled && !(r.status === 0 && linkDown.get())) setReply(r);
    };
    void tick();
    const t = setInterval(tick, everyMs);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [path, everyMs]);
  return reply;
}

/** The core's time, read again every `everyMs` so clocks redraw. */
export function useNow(everyMs = 250): number {
  const [now, setNow] = useState(coreNow);
  useEffect(() => {
    const t = setInterval(() => setNow(coreNow()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}
