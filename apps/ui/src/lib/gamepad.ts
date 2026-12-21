/**
 * A USB gamepad or arcade button box, read through the browser Gamepad API,
 * for two match actions only: Start (hold 1 s) and Load the next match.
 * Never Stop All (EQ14): the browser reads a pad only while OpenArena is in
 * front, so it could fail silently. Pure logic; shell/FieldKeys.tsx polls.
 */

import { createStore } from './store.js';

export const START_HOLD_MS = 1000;

export type PadEvent =
  | { t: 'press'; index: number }
  | { t: 'loadNext' }
  | { t: 'startHold' }
  | { t: 'start' }
  | { t: 'startCanceled' }
  | { t: 'paused' };

export interface PadButtons {
  start: number | null;
  loadNext: number | null;
}

/** Edge and hold detection for one pad. Load fires once per press; Start fires once after a 1 s hold and needs a release before it can fire again. */
export class PadReader {
  #prev: boolean[] = [];
  #holdSince: number | null = null;
  #fired = false;
  #pressedOnce = false;

  /** True once any button was pressed since the page loaded (the browser shows a pad only after that). */
  get armed(): boolean {
    return this.#pressedOnce;
  }

  /** 0 to 1 while Start is held, else null. */
  holdProgress(nowMs: number): number | null {
    if (this.#holdSince === null || this.#fired) return null;
    return Math.min(1, Math.max(0, (nowMs - this.#holdSince) / START_HOLD_MS));
  }

  /** Ends this hold with no start and no cancel (the start was refused at once). */
  cancelHold(): void {
    if (this.#holdSince !== null) this.#fired = true;
  }

  step(pressed: readonly boolean[], nowMs: number, focused: boolean, map: PadButtons): PadEvent[] {
    if (!focused) {
      // Nothing acts while OpenArena is not in front, and a button still down on return is not a new press.
      const wasHolding = this.#holdSince !== null;
      this.#holdSince = null;
      this.#fired = false;
      this.#prev = [...pressed];
      return wasHolding ? [{ t: 'startCanceled' }, { t: 'paused' }] : [{ t: 'paused' }];
    }
    const out: PadEvent[] = [];
    const down = (i: number) => pressed[i] === true && this.#prev[i] !== true;
    for (let i = 0; i < pressed.length; i++) {
      if (down(i)) {
        this.#pressedOnce = true;
        out.push({ t: 'press', index: i });
      }
    }
    if (map.loadNext !== null && down(map.loadNext)) out.push({ t: 'loadNext' });
    if (map.start !== null) {
      const held = pressed[map.start] === true;
      // A hold begins only on a down edge: a button already down (after learning it, or on coming back to the window) never starts a match.
      if (down(map.start) && this.#holdSince === null) {
        this.#holdSince = nowMs;
        this.#fired = false;
        out.push({ t: 'startHold' });
      }
      if (held && this.#holdSince !== null && !this.#fired && nowMs - this.#holdSince >= START_HOLD_MS) {
        this.#fired = true;
        out.push({ t: 'start' });
      }
      if (!held && this.#holdSince !== null) {
        if (!this.#fired) out.push({ t: 'startCanceled' });
        this.#holdSince = null;
        this.#fired = false;
      }
    }
    this.#prev = [...pressed];
    return out;
  }
}

/** What the Field tools page shows about the pad. */
export interface PadStatus {
  /** The pad's id, as the browser names it, or null when none is connected. */
  id: string | null;
  armed: boolean;
  focused: boolean;
  /** The last press, for the input test line. */
  lastPress: { index: number; at: number } | null;
}

export const padStatusStore = createStore<PadStatus>({ id: null, armed: false, focused: true, lastPress: null });
/** True while the Field tools page is open: the pad is polled even with no mapping. */
export const padPageOpenStore = createStore<boolean>(false);
/** Input test: presses show and do nothing. */
export const padTestStore = createStore<boolean>(false);
/** Which button the page is learning, if any. */
export const padLearnStore = createStore<'start' | 'loadNext' | null>(null);

export function padStatusWords(s: PadStatus): string {
  if (!s.id) return 'Not connected';
  if (!s.armed) return 'Not armed: press any button on it';
  if (!s.focused) return 'Paused: OpenArena is not in front';
  return 'Armed while OpenArena is in front';
}
