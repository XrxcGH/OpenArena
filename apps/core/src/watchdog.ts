/**
 * Watchdog stub. The core measures its own event-loop lag and sends a
 * heartbeat to the desktop app, which restarts the core if heartbeats stop
 * (see apps/desktop/src/supervisor.ts). Later lanes add per-source health.
 */

export interface Heartbeat {
  t: 'heartbeat';
  at: number;
  lagMs: number;
  maxLagMs: number;
  lastSeq: number;
}

export class LoopLagMonitor {
  #timer: ReturnType<typeof setInterval> | null = null;
  #expected = 0;
  lagMs = 0;
  maxLagMs = 0;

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
    this.maxLagMs = Math.max(this.maxLagMs, this.lagMs);
    this.#expected = t + this.intervalMs;
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}

export function startHeartbeat(send: (beat: Heartbeat) => void, monitor: LoopLagMonitor, lastSeq: () => number, everyMs = 1000): () => void {
  const timer = setInterval(() => {
    send({ t: 'heartbeat', at: Date.now(), lagMs: Math.round(monitor.lagMs), maxLagMs: Math.round(monitor.maxLagMs), lastSeq: lastSeq() });
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
