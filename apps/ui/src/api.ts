import type { OpenArenaState } from '@openarena/domain';

export type CoreStatus =
  | { kind: 'connecting' }
  | { kind: 'up'; state: OpenArenaState; version: string }
  | { kind: 'down'; since: number };

/** Reads full state from the core. The operator UI is served on this computer only. */
export async function fetchState(signal?: AbortSignal): Promise<OpenArenaState> {
  const res = await fetch('/api/state', { cache: 'no-store', ...(signal ? { signal } : {}) });
  if (!res.ok) throw new Error(`state ${res.status}`);
  return (await res.json()) as OpenArenaState;
}

export async function fetchVersion(signal?: AbortSignal): Promise<string> {
  const res = await fetch('/api/health', { cache: 'no-store', ...(signal ? { signal } : {}) });
  if (!res.ok) throw new Error(`health ${res.status}`);
  return ((await res.json()) as { version: string }).version;
}
