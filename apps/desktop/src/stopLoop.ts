/**
 * Sends one press of Stop All until the core answers or is gone for good. The desktop Stop All key, the Stop All button
 * of the desktop app, and the button in a browser all use it. A core that is busy or restarting must not lose a press:
 * after 2 seconds with no answer another copy goes out, and the first and the newest ones stay open, so the core also
 * reads the first one when it is free. More open ones would leave a browser no connection for the next copy. Every copy
 * carries the press's id, so the core acts on one press once, and its time, so a copy that reaches a restarted core
 * never stops a match that started after the press. No imports: the page uses it too.
 */

/** How long a press waits for an answer before the person is told and another copy goes out. */
export const SEND_TIMEOUT_MS = 2000;
/** How soon a copy follows one the core refused to take, while it restarts. */
const REFUSED_RETRY_MS = 500;
/** How many copies wait for an answer at once. A browser has six connections to one core. */
const OPEN_COPIES = 3;

/** While a press has no answer. Never says that it failed: it is still on its way. */
export const STOP_ALL_WAITING = 'OpenArena does not answer yet, so Stop All is not confirmed. Stop the robots by hand now. OpenArena keeps sending this Stop All and says when it is done.';

export interface Press {
  id: string;
  /** Null when the sender does not know the core's time yet. The core then stops everything. */
  at: number | null;
}

export interface StopLoopDeps<T> {
  /** The core's address, read before every copy: a restart can change it. */
  origin(): string | null;
  /** True when no core runs and none will start by itself. */
  gone(): boolean;
  /** Sent beside the press, such as who sent it. */
  extra?: Record<string, unknown>;
  read(status: number, body: unknown): T;
  /** The answer when the core is gone. */
  lost(): T;
  /** Called once, when the press has no answer yet. */
  waiting(): void;
}

/** With `sent`, the first copy is already on its way from somewhere else, so this starts with the wait for its answer. `over` ends it with no answer from here. */
export function sendPress<T>(press: Press, deps: StopLoopDeps<T>, sent = false, over?: AbortSignal): Promise<T | null> {
  const ended = new AbortController();
  return new Promise((resolve) => {
    let copy = 0;
    let told = false;
    let open: AbortController[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (r: T | null) => {
      if (ended.signal.aborted) return;
      clearTimeout(timer);
      ended.abort();
      for (const c of open) c.abort();
      resolve(r);
    };
    const tell = () => {
      if (told) return;
      told = true;
      try {
        deps.waiting();
      } catch {
        // A message that cannot show must not end the sending.
      }
    };
    const again = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        tell();
        send();
      }, ms);
    };
    const send = () => {
      if (deps.gone()) return settle(deps.lost());
      const origin = deps.origin();
      again(origin !== null ? SEND_TIMEOUT_MS : REFUSED_RETRY_MS);
      if (origin === null) return tell();
      copy += 1;
      const mine = copy;
      if (open.length >= OPEN_COPIES) open.splice(1, 1)[0]!.abort();
      const copyEnd = new AbortController();
      open.push(copyEnd);
      fetch(`${origin}/api/robot/stop-all`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...deps.extra, press: { ...press, copy } }),
        signal: copyEnd.signal,
      })
        .then(async (res) => settle(deps.read(res.status, await res.json().catch(() => null))))
        .catch(() => {
          open = open.filter((c) => c !== copyEnd);
          // The connection broke. A later copy already runs its own clock.
          if (ended.signal.aborted || mine !== copy) return;
          tell();
          again(REFUSED_RETRY_MS);
        });
    };
    over?.addEventListener('abort', () => settle(null));
    if (sent) {
      copy = 1;
      again(SEND_TIMEOUT_MS);
    } else send();
  });
}
