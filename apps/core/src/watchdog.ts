/**
 * The core measures its own event-loop lag and sends a heartbeat to the
 * desktop app, which restarts the core if heartbeats stop
 * (apps/desktop/src/supervisor.ts).
 */

import { matchName, type OpenArenaState } from '@openarena/domain';
import type { UpdateHold } from './update-hold.js';

export interface Heartbeat {
  t: 'heartbeat';
  at: number;
  lagMs: number;
  maxLagMs: number;
  lastSeq: number;
  /** True when a stop or restart now would lose a Stop All or banner change. */
  restartLoses: boolean;
  /** The names of the matches that run now, for the question before OpenArena stops. */
  running: string[];
  /** What an update of OpenArena has to wait for. Absent: not known. */
  update?: UpdateHold;
}

export const runningMatches = (state: OpenArenaState): string[] =>
  Object.values(state.matches.byKey)
    .filter((r) => r.state === 'running')
    .map((r) => matchName(r.match));

/** How far back the worst lag reaches. */
export const LAG_WINDOW_MS = 10 * 60_000;
const LAG_BUCKET_MS = 60_000;

export class LoopLagMonitor {
  #timer: ReturnType<typeof setInterval> | null = null;
  #expected = 0;
  /** The worst lag in each minute of the window, oldest first. */
  #buckets: Array<{ start: number; max: number }> = [];
  lagMs = 0;
  /** The worst lag since the core started. */
  lifetimeMaxLagMs = 0;

  /** The worst lag in the window, so one spike at start or after sleep stops warning. */
  get maxLagMs(): number {
    const from = this.now() - LAG_WINDOW_MS;
    let max = this.lagMs;
    for (const b of this.#buckets) if (b.start > from && b.max > max) max = b.max;
    return max;
  }

  /** Buckets kept now; for tests. */
  get bucketCount(): number {
    return this.#buckets.length;
  }

  constructor(
    readonly intervalMs = 500,
    private readonly now: () => number = () => performance.now(),
  ) {}

  start(): void {
    if (this.#timer) return;
    this.#expected = this.now() + this.intervalMs;
    this.#timer = setInterval(() => this.tick(), this.intervalMs);
    this.#timer.unref?.();
  }

  /** Called by the timer; public for tests. */
  tick(): void {
    const t = this.now();
    this.lagMs = Math.max(0, t - this.#expected);
    const start = Math.floor(t / LAG_BUCKET_MS) * LAG_BUCKET_MS;
    const last = this.#buckets.at(-1);
    if (last && last.start === start) last.max = Math.max(last.max, this.lagMs);
    else this.#buckets.push({ start, max: this.lagMs });
    while (this.#buckets.length > 0 && this.#buckets[0]!.start <= t - LAG_WINDOW_MS) this.#buckets.shift();
    this.lifetimeMaxLagMs = Math.max(this.lifetimeMaxLagMs, this.lagMs);
    this.#expected = t + this.intervalMs;
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}

export function startHeartbeat(send: (beat: Heartbeat) => void, monitor: LoopLagMonitor, lastSeq: () => number, restartLoses: () => boolean, running: () => string[], everyMs = 1000, update?: () => UpdateHold): () => void {
  // What cannot be worked out is not known. It never stops the heartbeat, or the desktop app would end this core.
  const known = (): { update?: UpdateHold } => {
    try {
      return update ? { update: update() } : {};
    } catch {
      return {};
    }
  };
  const timer = setInterval(() => {
    send({ t: 'heartbeat', at: Date.now(), lagMs: Math.round(monitor.lagMs), maxLagMs: Math.round(monitor.maxLagMs), lastSeq: lastSeq(), restartLoses: restartLoses(), running: running(), ...known() });
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** True when `work` ends within `ms`; false when it is still going then. */
export function endsWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(false), ms);
    work.then(() => resolve(true), reject).finally(() => clearTimeout(timer));
  });
}
