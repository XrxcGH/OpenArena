/**
 * The public live score: side totals of an open match from its scorer
 * entries, written as `score.realtime` at most once a gap per match.
 *
 * The bus listener only notes the match and sets a timer, so it does no
 * scoring math inside `bus.publish` (which also runs inside the Stop All
 * append). The totals are read and written from this feed's own timer, never
 * from the match timer, and from a request only at the commit, so the last
 * change is shown before it. A match that is posted, stops, or reloads
 * drops its live score and any pending update. A committed match keeps the last
 * one until its post, so a screen opened then shows what the others show. A
 * correction before the post shows as one more live score.
 */

import type { AnyEnvelope } from '@openarena/event-log';

/** The least time between two live score writes for one match. */
export const LIVE_SCORE_GAP_MS = 1000;

export type LiveSides = Array<{ id: string; score: number; pieces?: number }>;

export interface LiveScoreDeps {
  /** Side totals of an open match, or null when it has none to show. */
  totals(matchKey: string): LiveSides | null;
  /** Writes `score.realtime`. */
  write(matchKey: string, sides: LiveSides): void;
  now(): number;
  gapMs?: number;
}

/** Events that may change a match's live totals. */
const TRIGGERS = new Set(['score.scorer.committed', 'desk.score.stationLost', 'desk.foul.entered', 'desk.foul.changed', 'desk.foul.removed', 'desk.foul.counted', 'desk.match.resumed', 'score.corrected']);

/** Events after which a match has no live score. */
const CLEARS = new Set(['match.loaded', 'match.started', 'match.unloaded', 'match.aborted', 'match.posted', 'desk.practice.closed']);

function sameSides(a: LiveSides | undefined, b: LiveSides): boolean {
  return !!a && a.length === b.length && a.every((s, i) => s.id === b[i]!.id && s.score === b[i]!.score && s.pieces === b[i]!.pieces);
}

export class LiveScoreFeed {
  #last = new Map<string, LiveSides>();
  #lastAt = new Map<string, number>();
  #pending = new Map<string, ReturnType<typeof setTimeout>>();
  #stopped = false;

  constructor(private readonly d: LiveScoreDeps) {}

  /** Keeps the last live score per match from the log. Never writes. */
  track(ev: AnyEnvelope): void {
    const k = (ev.data as { matchKey?: unknown } | undefined)?.matchKey;
    if (typeof k !== 'string') return;
    if (ev.type === 'score.realtime') {
      const sides = (ev.data as unknown as { sides?: unknown }).sides;
      if (Array.isArray(sides)) this.#last.set(k, sides.map((s: LiveSides[number]) => ({ id: String(s.id), score: Number(s.score), ...(s.pieces !== undefined ? { pieces: Number(s.pieces) } : {}) })));
    } else if (CLEARS.has(ev.type) || ev.type === 'match.committed') {
      if (ev.type !== 'match.committed') {
        this.#last.delete(k);
        this.#lastAt.delete(k);
      }
      const t = this.#pending.get(k);
      if (t) clearTimeout(t);
      this.#pending.delete(k);
    }
  }

  /** Bus listener: O(1), no scoring math. */
  onEvent = (ev: AnyEnvelope): void => {
    this.track(ev);
    if (!TRIGGERS.has(ev.type)) return;
    const k = (ev.data as { matchKey?: unknown } | undefined)?.matchKey;
    if (typeof k === 'string') this.schedule(k);
  };

  /** Writes an update that still waits for its time now. */
  flush(k: string): void {
    const t = this.#pending.get(k);
    if (!t) return;
    clearTimeout(t);
    this.#pending.delete(k);
    this.#emit(k);
  }

  /** The points of the event changed: every open match with a live score is worked out again. */
  pointsChanged(): void {
    for (const k of this.#last.keys()) this.schedule(k);
  }

  /** Writes a match's totals after the gap, when they are not the last ones written. */
  schedule(k: string): void {
    if (this.#stopped || this.#pending.has(k)) return;
    const gap = this.d.gapMs ?? LIVE_SCORE_GAP_MS;
    // Never longer than the gap: a clock set back would make the score wait for hours.
    const wait = Math.min(gap, Math.max(0, (this.#lastAt.get(k) ?? -Infinity) + gap - this.d.now()));
    const t = setTimeout(() => {
      this.#pending.delete(k);
      this.#emit(k);
    }, wait);
    (t as { unref?: () => void }).unref?.();
    this.#pending.set(k, t);
  }

  #emit(k: string): void {
    if (this.#stopped) return;
    try {
      const sides = this.d.totals(k);
      if (!sides || sameSides(this.#last.get(k), sides)) return;
      this.#lastAt.set(k, this.d.now());
      this.d.write(k, sides);
    } catch {
      // A failed read or write skips this update; the next entry tries again.
    }
  }

  /** The last live score per match. */
  snapshot(): Record<string, LiveSides> {
    return Object.fromEntries([...this.#last].map(([k, sides]) => [k, sides.map((s) => ({ ...s }))]));
  }

  stop(): void {
    this.#stopped = true;
    for (const t of this.#pending.values()) clearTimeout(t);
    this.#pending.clear();
  }
}
