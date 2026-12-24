import type { OpenArenaState } from '@openarena/domain';
import { LINK_MS } from './lib/link.js';

export type CoreStatus =
  | { kind: 'connecting' }
  | { kind: 'up'; state: OpenArenaState; coreNow?: number }
  /** `state` is the last one, so the page and what is typed in it are still there when the link is back. */
  | { kind: 'down'; since: number; state?: OpenArenaState };

/** Reads full state from the core, with the core's own time at the answer (to the second). This page may run on a computer with another clock. */
export async function fetchState(): Promise<{ state: OpenArenaState; coreNow: number }> {
  const res = await fetch('/api/state', { cache: 'no-store', signal: AbortSignal.timeout(LINK_MS) });
  if (!res.ok) throw new Error(`state ${res.status}`);
  return { state: (await res.json()) as OpenArenaState, coreNow: Date.parse(res.headers.get('date') ?? '') };
}
