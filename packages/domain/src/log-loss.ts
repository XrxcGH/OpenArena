/** Results that a damaged event log lost: what the desk must see, and when a start asks first. */

import type { LogDamage } from './desk.js';

/** Someone must still act on this one: results are missing, a restore would bring entries back, or nobody knows what was lost. */
export function lossOpen(d: LogDamage): boolean {
  if (d.confirmedLost) return false;
  return Boolean(d.missingMatches?.length) || d.missingThrough === undefined || Boolean(d.backupsUnread) || Boolean(d.backup && !d.onlyLook);
}

/** A restore of the named backup is still the way to get them back. */
export const lossRestores = (d: LogDamage): boolean => lossOpen(d) && Boolean(d.backup) && !d.onlyLook;

/** The next start asks first. Not again once someone chose to go on, or once the event went on by itself. */
export const lossAsks = (d: LogDamage): boolean => lossOpen(d) && !d.goOn && !d.onlyLook;
