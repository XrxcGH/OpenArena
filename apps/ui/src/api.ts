import type { OpenArenaState } from '@openarena/domain';

export type CoreStatus =
  | { kind: 'connecting' }
  | { kind: 'up'; state: OpenArenaState }
  | { kind: 'down'; since: number };

/** Reads full state from the core. The operator UI is served on this computer only. */
export async function fetchState(signal?: AbortSignal): Promise<OpenArenaState> {
  const res = await fetch('/api/state', { cache: 'no-store', ...(signal ? { signal } : {}) });
  if (!res.ok) throw new Error(`state ${res.status}`);
  return (await res.json()) as OpenArenaState;
}
