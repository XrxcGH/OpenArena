import type { OpenArenaState } from '@openarena/domain';
import { coreNow, followCore } from './lib/coreClock.js';

export type CoreStatus =
  | { kind: 'connecting' }
  | { kind: 'up'; state: OpenArenaState; coreNow?: number; /** No answer for a while: the core's time of the last one. */ waitingSince?: number }
  | { kind: 'down'; since: number };

/** Reads full state from the core, with the core's own time at the answer (to the second). This page may run on a computer with another clock. */
export async function fetchState(signal?: AbortSignal): Promise<{ state: OpenArenaState; coreNow: number }> {
  const res = await fetch('/api/state', { cache: 'no-store', ...(signal ? { signal } : {}) });
  if (!res.ok) throw new Error(`state ${res.status}`);
  return { state: (await res.json()) as OpenArenaState, coreNow: Date.parse(res.headers.get('date') ?? '') };
}

/** A core that is silent for this long is not answering. */
export const SILENT_MS = 2000;
/** A question without an answer is let go after this, so a new one can find the core again. */
const GIVE_UP_MS = 10_000;

/**
 * Reads the state every `everyMs`, one question at a time. A core that says nothing for two seconds keeps its last
 * state on the page, marked as old: a hanging disk must not look like a match that runs well.
 */
export function pollState(set: (next: (s: CoreStatus) => CoreStatus) => void, drawn: () => void, everyMs: number): () => void {
  let over = false;
  let asked: { at: number; by: AbortController } | null = null;
  let answered = coreNow();
  const ask = async () => {
    const mine = { at: Date.now(), by: new AbortController() };
    asked = mine;
    try {
      const up = await fetchState(mine.by.signal);
      void followCore(up.coreNow);
      answered = coreNow();
      if (!over) set(() => ({ kind: 'up', ...up }));
    } catch {
      // Let go by the timer below: the core is silent, not gone.
      if (!over && !mine.by.signal.aborted) set((s) => (s.kind === 'down' ? s : { kind: 'down', since: Date.now() }));
    }
    if (asked === mine) asked = null;
    if (!over) drawn();
  };
  const tick = () => {
    if (!asked) return void ask();
    const waited = Date.now() - asked.at;
    if (waited >= SILENT_MS) set((s) => (s.kind === 'up' && s.waitingSince === undefined ? { ...s, waitingSince: answered } : s));
    if (waited >= GIVE_UP_MS) {
      asked.by.abort();
      asked = null;
    }
    drawn();
  };
  tick();
  const timer = setInterval(tick, everyMs);
  return () => {
    over = true;
    clearInterval(timer);
    asked?.by.abort();
  };
}
