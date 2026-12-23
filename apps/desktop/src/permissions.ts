/**
 * What a page in the desktop app may use of the browser. Electron grants everything unless the app says no, so
 * this lists what OpenArena uses and refuses the rest: camera, microphone, location, screen capture, and so on.
 */

import type { Session } from 'electron';

/** Writing text to the clipboard, for the Copy buttons. */
const USED: readonly string[] = ['clipboard-sanitized-write'];

export function limitPermissions(session: Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>): void {
  session.setPermissionCheckHandler((_page, permission) => USED.includes(permission));
  session.setPermissionRequestHandler((_page, permission, answer) => answer(USED.includes(permission)));
}
