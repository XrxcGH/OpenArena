/**
 * Calls to the all-in-one routes. Every action needs a signed-in role; the
 * session rides in an HttpOnly cookie the core sets, so codes never sit in
 * this page's memory after sign-in.
 */

import { useCallback, useEffect, useState } from 'react';

export interface Reply {
  status: number;
  ok: boolean;
  says?: string;
  problems?: string[];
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
    const res = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return await read(res);
  } catch {
    return { status: 0, ok: false, says: 'OpenArena did not answer. Check that it is still running.' };
  }
}

export async function get(path: string): Promise<Reply> {
  try {
    const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
    return await read(res);
  } catch {
    return { status: 0, ok: false, says: 'OpenArena did not answer. Check that it is still running.' };
  }
}

/** One action button's state: busy while it runs, then the core's reply. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<Reply | null>(null);
  const run = useCallback(async (path: string, body: unknown = {}) => {
    setBusy(true);
    const r = await post(path, body);
    setReply(r);
    setBusy(false);
    return r;
  }, []);
  return { busy, reply, run, clear: () => setReply(null) };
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
    const tick = async () => {
      const r = await get(path);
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

/** Ticks once a second so clocks redraw. */
export function useNow(everyMs = 250): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}
