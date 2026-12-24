/**
 * Calls to the all-in-one routes. Every action needs a signed-in role; the
 * session rides in an HttpOnly cookie the core sets, so codes never sit in
 * this page's memory after sign-in.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { coreNow } from '../../lib/coreClock.js';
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
  } catch {
    body = {};
  }
  return { ...body, status: res.status, ok: res.ok && body.ok !== false } as Reply;
}

export async function post(path: string, body: unknown = {}): Promise<Reply> {
  try {
    const send = (to: string, what: unknown) => withSignIn(async () => read(await fetch(to, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(what) })));
    return await withLossAsk(() => send(path, body), () => send('/api/log/loss', { action: 'goOn' }));
  } catch {
    return { status: 0, ok: false, says: 'OpenArena did not answer. Check that it is still running.' };
  }
}

export async function get(path: string, signal?: AbortSignal): Promise<Reply> {
  try {
    const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...(signal ? { signal } : {}) });
    return await read(res);
  } catch {
    return { status: 0, ok: false, says: 'OpenArena did not answer. Check that it is still running.' };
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

/** Polls a GET route while the page is open. */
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
      if (asking) return;
      asking = true;
      const r = await get(path, AbortSignal.timeout(10_000));
      asking = false;
      if (!cancelled) setReply(r);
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
