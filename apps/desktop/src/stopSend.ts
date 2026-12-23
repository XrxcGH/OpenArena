/** Sends one press of the desktop Stop All key to the core (stopLoop.ts), and says what came of it. Pure of Electron; main.ts gives it the core. */

import { CORE_UNREACHABLE, STOP_ALL_WAITING, stopAllOutcome, type SendResult } from './stopKey.js';
import { sendPress } from './stopLoop.js';

export interface StopSendDeps {
  /** The core's address, read before every copy: a restart can change it. */
  origin(): string | null;
  /** True when no core runs and none will start by itself. */
  gone(): boolean;
  now(): number;
  id(): string;
}

/** `waiting` is called once, when the press has no answer yet. */
export async function sendStopAll(accelerator: string, deps: StopSendDeps, waiting: (r: SendResult) => void): Promise<SendResult> {
  const lost = () => ({ ok: false, says: CORE_UNREACHABLE });
  const r = await sendPress<SendResult>(
    { id: deps.id(), at: deps.now() },
    {
      origin: deps.origin,
      gone: deps.gone,
      extra: { via: 'desktopKey' },
      read: (status, body) => stopAllOutcome(accelerator, status, body),
      lost,
      waiting: () => waiting({ ok: false, says: STOP_ALL_WAITING }),
    },
  );
  return r ?? lost();
}
