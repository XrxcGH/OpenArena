/**
 * The operator UI's link to the setup dashboard routes (apps/core/src/desk/api.ts):
 * GET /api/desk on a poll, one POST helper that turns every refusal into its
 * sentence, and a React context so pages read DeskInfo without a new prop.
 */

import { createContext, useContext } from 'react';
import type { DeskInfo } from '@openarena/domain';
import { deskShut, endAfter, isLate, linkDown, pollSignal, saveLimit, saveSignal, unsure } from './lib/link.js';
import { withSignIn } from './lib/signInAsk.js';

export async function fetchDesk(): Promise<DeskInfo> {
  const res = await fetch('/api/desk', { cache: 'no-store', credentials: 'same-origin', signal: pollSignal() });
  if (!res.ok) throw new Error(`desk ${res.status}`);
  return (await res.json()) as DeskInfo;
}

export type PostResult<T = Record<string, unknown>> = ({ ok: true } & T) | { ok: false; says: string; problems?: string[]; code?: string; status: number; body?: Record<string, unknown> };

/** POSTs JSON to a desk route. Codes go only in this body, never in the address. A refusal for want of a sign-in asks for the code, then sends again. */
export async function post<T = Record<string, unknown>>(path: string, body: unknown): Promise<PostResult<T>> {
  try {
    if (linkDown.get() && !deskShut.get()) throw new Error('no link');
    const limitMs = saveLimit(path, body);
    const send = async () => {
      const res = await fetch(path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
        signal: endAfter(limitMs, saveSignal()),
      });
      const data = (await res.json().catch((err) => {
        // The answer broke off: it says nothing.
        if (isLate(err)) throw err;
        return {};
      })) as Record<string, unknown>;
      return { res, data, status: res.status, signIn: data.signIn };
    };
    // Behind the door of a second desk (shell/SecondDoor.tsx) no dialog could ask.
    const { res, data } = await (deskShut.get() ? send() : withSignIn(send));
    if (!res.ok || data.ok === false) {
      return { ok: false, status: res.status, body: data, says: typeof data.says === 'string' ? data.says : `OpenArena refused that (${res.status}).`, ...(Array.isArray(data.problems) ? { problems: data.problems as string[] } : {}), ...(typeof data.code === 'string' ? { code: data.code } : {}) };
    }
    return { ...(data as T), ok: true } as PostResult<T>;
  } catch (err) {
    if (isLate(err)) return { ok: false, status: 0, says: unsure(path) };
    return { ok: false, status: 0, says: 'OpenArena cannot reach its core right now. Try again in a moment.' };
  }
}

export interface DeskContextValue {
  desk: DeskInfo;
  /** Polls /api/desk again now (after a save). */
  refresh: () => Promise<void>;
  toast: (text: string, kind?: 'ok' | 'err' | 'info' | 'warn') => void;
  /** Restarts the core, through the desktop app or, in a browser, the core itself. */
  /** `restore`: the restore button, the only restart that runs a prepared restore. */
  restartCore: (restore?: boolean) => Promise<void>;
  /** Moves to another page. */
  go: (pageId: string) => void;
  /** A match clock is running: the restart controls wait until it ends, so Stop All keeps its path to the core. */
  matchRunning: boolean;
  /** How many matches run now. Null or absent: not known. */
  running?: number | null;
}

export const DeskContext = createContext<DeskContextValue | null>(null);

export function useDesk(): DeskContextValue {
  const v = useContext(DeskContext);
  if (!v) throw new Error('useDesk outside the desk shell');
  return v;
}
