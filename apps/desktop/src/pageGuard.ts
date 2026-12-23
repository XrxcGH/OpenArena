/**
 * Loads a window's page again when its page process ends. The core and the
 * match run in other processes and are not touched. At most 3 times in 10
 * minutes; after that it stops trying and says so. No Electron imports, so it
 * is tested without a window.
 */

import { RestartBudget, type Timers } from './supervisor.js';

/** Electron is still cleaning up when it says that the process ended. */
export const PAGE_RELOAD_DELAY_MS = 500;

const realTimers = {
  setTimeout: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
  clearTimeout: (h: unknown): void => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class PageGuard {
  #budget: RestartBudget;
  #gaveUp = false;
  #next: unknown = null;

  constructor(
    private readonly load: () => void,
    private readonly giveUp: () => void,
    private readonly timers: Pick<Timers, 'setTimeout' | 'clearTimeout'> = realTimers,
    private readonly newBudget: () => RestartBudget = () => new RestartBudget(),
  ) {
    this.#budget = newBudget();
  }

  /** The page process ended. After giving up, only a person loads the page again. */
  gone(): void {
    if (this.#gaveUp || this.#next !== null) return;
    if (this.#budget.take()) {
      this.#next = this.timers.setTimeout(() => {
        this.#next = null;
        this.load();
      }, PAGE_RELOAD_DELAY_MS);
      return;
    }
    this.#gaveUp = true;
    this.giveUp();
  }

  /** A person asked for the page, or the core started again: it loads now, and by itself again after that. */
  again(): void {
    if (this.#next !== null) this.timers.clearTimeout(this.#next);
    this.#next = null;
    this.#gaveUp = false;
    this.#budget = this.newBudget();
    this.load();
  }

  /** True after giving up, until a person asks for the page. */
  get gaveUp(): boolean {
    return this.#gaveUp;
  }
}

/** What to do when a page keeps ending. `screen` names a screen window; null is the main window. */
export function pageStoppedWords(screen: string | null, stopKey: string | null): { message: string; detail: string } {
  const goesOn = 'OpenArena itself still runs: a match that is running goes on, and the other screens and the tablets keep working.';
  if (screen !== null) return { message: `The window ${screen} stopped several times, so OpenArena no longer loads it by itself.`, detail: `${goesOn} Press Load it again. If it stops again, close that window and open the screen from the Displays page.` };
  const stop = stopKey ? `The Stop All key, ${stopKey}, still works.` : 'Stop All is not in this window until the page is back. Use the emergency stop at the field if you need one.';
  return { message: 'The page in the OpenArena window stopped several times, so OpenArena no longer loads it by itself.', detail: `${goesOn} ${stop} Press Load it again. If it stops again, wait until no match runs, then close OpenArena and start it again.` };
}
