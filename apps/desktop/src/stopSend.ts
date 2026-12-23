/**
 * Sends one press of the desktop Stop All key to the core until the core
 * answers or is gone for good. A core that is busy or restarting must not lose
 * a press: after 2 seconds with no answer another copy goes out, and the
 * earlier ones stay open, so the core also reads the first one when it is free.
 * Every copy carries the press's id, so the core acts on one press once, and
 * its time, so a copy that reaches a restarted core never stops a match that
 * started after the press. Pure of Electron; main.ts gives it the core.
 */

import { CORE_UNREACHABLE, SEND_TIMEOUT_MS, STOP_ALL_WAITING, stopAllOutcome, type SendResult } from './stopKey.js';

/** How soon a copy follows one the core refused to take, while it restarts. */
const REFUSED_RETRY_MS = 500;

export interface StopSendDeps {
  /** The core's address, read before every copy: a restart can change it. */
  origin(): string | null;
  /** True when no core runs and none will start by itself. */
  gone(): boolean;
  now(): number;
  id(): string;
}

/** `waiting` is called once, when the press has no answer yet. */
export function sendStopAll(accelerator: string, deps: StopSendDeps, waiting: (r: SendResult) => void): Promise<SendResult> {
  const press = { id: deps.id(), at: deps.now() };
  const ended = new AbortController();
  return new Promise((resolve) => {
    let copy = 0;
    let told = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (r: SendResult) => {
      if (ended.signal.aborted) return;
      clearTimeout(timer);
      ended.abort();
      resolve(r);
    };
    const tell = () => {
      if (told) return;
      told = true;
      waiting({ ok: false, says: STOP_ALL_WAITING });
    };
    const again = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        tell();
        send();
      }, ms);
    };
    const send = () => {
      if (deps.gone()) return settle({ ok: false, says: CORE_UNREACHABLE });
      const origin = deps.origin();
      again(origin ? SEND_TIMEOUT_MS : REFUSED_RETRY_MS);
      if (!origin) return tell();
      copy += 1;
      const mine = copy;
      fetch(`${origin}/api/robot/stop-all`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ via: 'desktopKey', press: { ...press, copy } }),
        signal: ended.signal,
      })
        .then(async (res) => settle(stopAllOutcome(accelerator, res.status, await res.json().catch(() => null))))
        .catch(() => {
          // The connection broke. A later copy already runs its own clock.
          if (ended.signal.aborted || mine !== copy) return;
          tell();
          again(REFUSED_RETRY_MS);
        });
    };
    send();
  });
}
