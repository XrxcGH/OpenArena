import type { OpenArenaState } from '@openarena/domain';
import { LINK_MS, endAfter } from './lib/link.js';

export type CoreStatus =
  | { kind: 'connecting' }
  | { kind: 'up'; state: OpenArenaState; coreNow?: number; /** No answer for a while: the core's time of the last one. */ waitingSince?: number }
  /** `state` is the last one, so the page and what is typed in it are still there when the link is back. */
  | { kind: 'down'; since: number; state?: OpenArenaState; shut?: Shut };

/** The core answers, but does not let this second desk in. `mayStop`: Stop All and Emergency still go through. */
export interface Shut {
  why: 'signIn' | 'off';
  mayStop: boolean;
}

export class ShutError extends Error {
  constructor(readonly shut: Shut) {
    super(shut.why);
  }
}

/** A core that is silent for this long is not answering. The page keeps its last state, marked as old. */
export const SILENT_MS = 2000;

/** The window event that has App.tsx read the state at once, not at its next turn. */
export const STATE_NOW_EVENT = 'openarena:state-now';

/** Reads full state from the core, with the core's own time at the answer (to the second). This page may run on a computer with another clock. */
export async function fetchState(): Promise<{ state: OpenArenaState; coreNow: number }> {
  const res = await fetch('/api/state', { cache: 'no-store', signal: endAfter(LINK_MS) });
  if (res.status === 401 || res.status === 403) {
    const { mayStop } = ((await res.json().catch(() => null)) ?? {}) as { mayStop?: unknown };
    if (typeof mayStop === 'boolean') throw new ShutError({ why: res.status === 401 ? 'signIn' : 'off', mayStop });
  }
  if (!res.ok) throw new Error(`state ${res.status}`);
  return { state: (await res.json()) as OpenArenaState, coreNow: Date.parse(res.headers.get('date') ?? '') };
}
