/**
 * The Stop All button of the main window. The page sends each press itself and hands it to the app at the same moment,
 * so the press goes on when the page is taken away while the core restarts. The app sends nothing for 2 seconds: the
 * page is normally done by then. After that it sends copies of the same press, like the Stop All key does.
 *
 * It also holds what the standby page and a page that just loaded must say about a press, of the button or the key.
 * Pure of Electron; main.ts gives it the core and the window.
 */

import { CORE_UNREACHABLE, STOP_ALL_WAITING, stopAllOutcome, type SendResult } from './stopKey.js';
import { sendPress, type Press } from './stopLoop.js';

export interface StopButtonDeps {
  origin(): string | null;
  gone(): boolean;
  /** For the notification and the beep: a press that waited, and then its answer. */
  say(r: SendResult, wait: 'waiting' | 'over'): void;
  /** What the pages show changed. */
  changed(): void;
  /** The window shows the standby page, not the operator page. */
  standby(): boolean;
}

/** What a page shows: whether a press still waits, and the answer to a button press that waited. */
export interface StopNews {
  waiting: boolean;
  said: ({ id: string } & SendResult) | null;
}

/** After this the answer is old: a page that loads during a later match must not show it as new. */
export const SAID_MS = 60_000;

export class StopButton {
  #sending = new Map<string, AbortController>();
  #waiting = new Set<string>();
  #said: StopNews['said'] = null;
  #saidAt = 0;
  /** A press failed for good, and no page has loaded since. */
  #failed: string | null = null;

  constructor(private readonly deps: StopButtonDeps) {}

  async press(raw: unknown): Promise<void> {
    const p = raw as Partial<Press> | null;
    if (typeof p?.id !== 'string' || typeof p.at !== 'number' || this.#sending.has(p.id)) return;
    const { id, at } = p as Press;
    const over = new AbortController();
    this.#sending.set(id, over);
    const r = await sendPress<SendResult>(
      { id, at },
      {
        origin: this.deps.origin,
        gone: this.deps.gone,
        read: (status, body) => stopAllOutcome(null, status, body),
        lost: () => ({ ok: false, says: CORE_UNREACHABLE }),
        waiting: () => {
          this.waits(id);
          this.deps.say({ ok: false, says: STOP_ALL_WAITING }, 'waiting');
        },
      },
      true,
      over.signal,
    );
    this.#sending.delete(id);
    if (!r) return;
    this.#said = { id, ...r };
    this.#saidAt = performance.now();
    this.answered(id, r);
    this.deps.say(r, 'over');
  }

  /** The page has its answer. Once the app told a person to wait, the app says the end of it too. */
  done(id: unknown): void {
    if (typeof id === 'string' && !this.#waiting.has(id)) this.#sending.get(id)?.abort();
  }

  /** A press of the button or the key has no answer yet. */
  waits(id: string): void {
    this.#waiting.add(id);
    this.deps.changed();
  }

  answered(id: string, r: SendResult): void {
    if (!this.#waiting.delete(id)) return;
    this.#failed = r.ok || !this.deps.standby() ? null : r.says;
    this.deps.changed();
  }

  /** The operator page took over from the standby page. */
  pageLoaded(): void {
    this.#failed = null;
  }

  news(): StopNews {
    return { waiting: this.#waiting.size > 0, said: performance.now() - this.#saidAt < SAID_MS ? this.#said : null };
  }

  /** The standby page's words: a Stop All that is not confirmed, or that failed, comes before everything else there. */
  standby(title: string, body: string): { title: string; body: string } {
    if (this.#waiting.size > 0) return { title: 'Stop All is not confirmed. Stop the robots by hand now.', body: `OpenArena keeps sending this Stop All and says when it is done. ${title} ${body}` };
    if (this.#failed) return { title: 'Stop All did not work. Stop the robots by hand now.', body: `${this.#failed} ${title} ${body}` };
    return { title, body };
  }
}

/** What the standby page says while a core that stopped by itself starts again. `running`: the names of the matches that ran. */
export function restartWords(running: readonly string[]): string {
  if (running.length === 0) return 'Screens keep their last picture. No match was running. If this repeats, tell the maintainers.';
  const names = running.length < 3 ? running.join(' and ') : `${running.slice(0, -1).join(', ')}, and ${running.at(-1)}`;
  const one = running.length === 1;
  return `${names} ${one ? 'was' : 'were'} running, and the ${one ? 'match clock goes' : 'match clocks go'} on. Stop All on this screen works again in a few seconds. Until then, stop the robots by hand if you need to.`;
}
