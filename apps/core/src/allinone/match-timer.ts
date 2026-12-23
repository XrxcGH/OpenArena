/**
 * The field clock in all-in-one mode. It listens to the log: a `match.started`
 * schedules the pack's period boundaries and the end, and an abort, end, or
 * unload cancels them. Each boundary is aimed at its absolute time from the
 * logged start, so timer drift does not add up over a match, and a core that
 * restarts mid-match picks up where the clock is.
 */

import { formatAt, type AnyEnvelope, type MatchStarted } from '@openarena/event-log';
import type { OpenArenaState } from '@openarena/domain';
import { periodBoundaries } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import type { Engine } from './engine.js';

export class MatchTimer {
  #timers = new Map<string, Array<ReturnType<typeof setTimeout>>>();

  constructor(
    private readonly engine: Engine,
    private readonly pack: () => SeasonPack | null,
    private readonly now: () => number = Date.now,
  ) {}

  /** Bus listener. */
  onEvent = (ev: AnyEnvelope): void => {
    if (ev.type === 'match.started') {
      const d = ev.data as unknown as MatchStarted;
      // Stopped again while the disk was still taking the start.
      if (this.engine.state?.matches.byKey[d.matchKey]?.state === 'aborted') return;
      this.schedule(d.matchKey, Date.parse(ev.at));
    } else if (ev.type === 'match.ended' || ev.type === 'match.aborted' || ev.type === 'match.unloaded') {
      this.cancel(String((ev.data as { matchKey?: unknown }).matchKey));
    }
  };

  /** Schedules every boundary still ahead of now for a match that started at `startMs`. */
  schedule(matchKey: string, startMs: number): void {
    this.cancel(matchKey);
    const pack = this.pack();
    if (!pack) return;
    const offset = -new Date(startMs).getTimezoneOffset();
    const handles: Array<ReturnType<typeof setTimeout>> = [];
    const elapsed = this.now() - startMs;
    const boundaries = periodBoundaries(pack);
    // The period a restart lands in is written at once if the log does not have it yet.
    const current = [...boundaries].reverse().find((b) => b.atSec * 1000 <= elapsed);
    for (const b of boundaries) {
      const atMs = startMs + b.atSec * 1000;
      const due = atMs - this.now();
      if (due < 0 && b !== current) continue;
      if (b.atSec === 0 && due <= 0 && b.period !== null) continue; // written with match.started
      const fire = () => {
        try {
          if (b.period === null) this.engine.endMatch('timer', { matchKey });
          else this.engine.timerPeriod(matchKey, b.period, formatAt(new Date(atMs), offset), b.atSec);
        } catch {
          // Only a period line lands here, and the next period puts it right. The end never waits on the disk (engine.endMatch).
        }
      };
      handles.push(setTimeout(fire, Math.max(0, due)));
    }
    this.#timers.set(matchKey, handles);
  }

  cancel(matchKey: string): void {
    for (const h of this.#timers.get(matchKey) ?? []) clearTimeout(h);
    this.#timers.delete(matchKey);
  }

  /** At boot: picks up every running match from the state. */
  resume(state: OpenArenaState): void {
    for (const key of state.matches.order) {
      const m = state.matches.byKey[key]!;
      if (m.state === 'running' && m.startedAt) this.schedule(key, Date.parse(m.startedAt));
    }
  }

  stopAll(): void {
    for (const key of [...this.#timers.keys()]) this.cancel(key);
  }

  get active(): string[] {
    return [...this.#timers.keys()];
  }
}
