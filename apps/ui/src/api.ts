import type { OpenArenaState } from '@openarena/domain';

export type CoreStatus =
  | { kind: 'connecting' }
  | { kind: 'up'; state: OpenArenaState; coreNow?: number }
  | { kind: 'down'; since: number };

/** Reads full state from the core, with the core's own time at the answer (to the second). This page may run on a computer with another clock. */
export async function fetchState(signal?: AbortSignal): Promise<{ state: OpenArenaState; coreNow: number }> {
  const res = await fetch('/api/state', { cache: 'no-store', ...(signal ? { signal } : {}) });
  if (!res.ok) throw new Error(`state ${res.status}`);
  return { state: (await res.json()) as OpenArenaState, coreNow: Date.parse(res.headers.get('date') ?? '') };
}
