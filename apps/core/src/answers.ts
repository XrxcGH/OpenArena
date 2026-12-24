/**
 * What a page is told waits for the disk; what it asked for does not. A
 * request runs at once, on state that already has everything asked for
 * before it. Its answer goes out when the disk has all of that, so nothing is
 * ever confirmed and then lost. When the disk refuses, the answer says so.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { ServerResponse } from 'node:http';

export interface Asking {
  /** The request only reads: it is shown what is saved, and every stop. */
  reads: boolean;
  /** What this request asked to save: log entries, and files it says are saved (machine.ts). */
  saves: Array<Promise<void>>;
  /** The state this request last looked at (core.ts), and what resolves once that is saved. */
  seen?: object;
  looked?: Promise<void>;
  /** It logged something. From then on its answer waits for that alone, and for no change of someone else that it looks at later. */
  wrote?: boolean;
  /** A setup file was saved, and the log only says so. */
  fileFirst?: boolean;
}

/** The request the running code answers, if any. */
export const asking = new AsyncLocalStorage<Asking>();

/**
 * How the saves behind an answer went: `none` also when it only looked at a change that was then refused. `part`: the
 * disk took some of what this request asked for and refused the rest.
 */
export async function savedOf(request: Asking): Promise<{ saved: 'all' } | { saved: 'none' | 'part'; why: unknown }> {
  const ends = await Promise.allSettled([...request.saves, ...(!request.wrote && request.looked ? [request.looked] : [])]);
  const lost = ends.find((e) => e.status === 'rejected');
  if (!lost) return { saved: 'all' };
  return { saved: ends.slice(0, request.saves.length).some((e) => e.status === 'fulfilled') ? 'part' : 'none', why: lost.reason };
}

/** Keeps the answer a handler gives until `decide` settles, which may give another one to send in its place. It gets the answer's own body. */
export function holdAnswer(res: ServerResponse, decide: (body: string) => Promise<{ status?: number; body: unknown } | null>): void {
  const { writeHead, end } = res;
  let head: { status: number; headers: Record<string, string | string[]> } | null = null;
  let given = false;
  res.writeHead = ((status: number, headers: Record<string, string | string[]> = {}) => {
    if (!given) head = { status, headers };
    return res;
  }) as typeof res.writeHead;
  res.end = ((body?: unknown) => {
    // A handler that failed after it answered: the first answer stands.
    if (given) return res;
    given = true;
    const { status, headers } = head ?? { status: res.statusCode, headers: {} };
    void decide(typeof body === 'string' ? body : '').catch(() => null).then((other) => {
      res.writeHead = writeHead;
      res.end = end;
      if (other) res.writeHead(other.status ?? status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(other.body));
      else res.writeHead(status, headers).end(body as string);
    });
    return res;
  }) as typeof res.end;
}
