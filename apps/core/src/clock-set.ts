/**
 * How far this computer's clock was set since each match started. A start keeps the time it was written with, so after
 * the clock is set a screen that takes the new time would count a running match wrong. It adds this to the start. The
 * core's own end of a match runs on a timer, which a set clock does not move.
 */

import type { AnyEnvelope } from '@openarena/event-log';
import type { OpenArenaState } from '@openarena/domain';

/** Less than this is a clock that is kept right a little at a time, which no match shows. */
const LEAST_MS = 250;
const OVER = new Set(['match.ended', 'match.loaded', 'match.unloaded', 'match.posted']);

export class ClockSet {
  /** `apart`: the clock minus the steady one when the match started. `stopped`: how far it was set by the stop, which is what a stopped clock shows. */
  readonly #runs = new Map<string, { startedAt: string; apart: number; stopped?: number }>();

  constructor(
    private readonly now: () => number,
    /** Runs on evenly, whatever the clock is set to. */
    private readonly steady: () => number,
  ) {}

  #apart = (): number => this.now() - this.steady();

  /** Bus listener. */
  onEvent = (ev: AnyEnvelope): void => {
    const k = String((ev.data as { matchKey?: unknown } | undefined)?.matchKey);
    if (ev.type === 'match.started') this.#runs.set(k, { startedAt: ev.at, apart: this.#apart() });
    else if (OVER.has(ev.type)) this.#runs.delete(k);
    else if (ev.type === 'match.aborted') {
      const run = this.#runs.get(k);
      if (run) run.stopped ??= this.#apart() - run.apart;
    }
  };

  /** At boot. How far the clock was set while no core ran is not known. */
  resume(state: OpenArenaState): void {
    for (const [k, r] of Object.entries(state.matches.byKey)) if (r.state === 'running' && r.startedAt) this.#runs.set(k, { startedAt: r.startedAt, apart: this.#apart() });
  }

  /** In ms by the start of the match, only for the ones it changes. */
  moved(): Record<string, number> {
    return Object.fromEntries([...this.#runs.values()].map((r) => [r.startedAt, Math.round(r.stopped ?? this.#apart() - r.apart)] as const).filter(([, ms]) => Math.abs(ms) >= LEAST_MS));
  }

  /** When a match started by the clock as it is now, as the screens count it. */
  startMs(startedAt: string): number {
    return Date.parse(startedAt) + (this.moved()[startedAt] ?? 0);
  }
}