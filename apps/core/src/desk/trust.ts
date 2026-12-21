/**
 * Which requests are the desk. The OpenArena window on this computer is the
 * desk: the desktop app sends a per-run key in a header the page cannot read.
 * Another browser on this computer is the desk only when the admin trusts
 * browsers here. With no window key (tests, the demo, a standalone core) every
 * plain loopback request is the desk, as before.
 *
 * This never touches the robot routes or the emergency routes: Stop All and
 * Emergency answer every plain request from this computer.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { TLSSocket } from 'node:tls';

export const DESK_WINDOW_HEADER = 'x-openarena-desk';

/** Plain HTTP from this computer; a LAN endpoint or TLS socket never counts. */
export function isPlainLoopback(req: IncomingMessage): boolean {
  const a = req.socket.remoteAddress;
  return (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1') && !(req.socket as TLSSocket).encrypted;
}

export interface DeskTrust {
  /** True when a window key is set, so a plain browser needs the trust setting to be the desk. */
  windowRequired: boolean;
  /** The request came from the OpenArena window. */
  window(req: IncomingMessage): boolean;
  /** The request acts as the desk without a session. */
  isDesk(req: IncomingMessage): boolean;
}

const digest = (s: string) => createHash('sha256').update(s).digest();

export function createDeskTrust({ loopbackIsDesk, windowKey, trustBrowsers }: { loopbackIsDesk: boolean; windowKey: string | null; trustBrowsers: () => boolean }): DeskTrust {
  const want = windowKey !== null ? digest(windowKey) : null;
  const window = (req: IncomingMessage): boolean => {
    if (want === null || !isPlainLoopback(req)) return false;
    const got = req.headers[DESK_WINDOW_HEADER];
    if (typeof got !== 'string' || got.length === 0) return false;
    return timingSafeEqual(digest(got), want);
  };
  return {
    windowRequired: windowKey !== null,
    window,
    isDesk: (req) => loopbackIsDesk && isPlainLoopback(req) && (windowKey === null || window(req) || trustBrowsers()),
  };
}
