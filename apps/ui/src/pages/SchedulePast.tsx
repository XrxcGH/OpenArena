/** Planned matches whose start has passed already: the host reads how many and says yes before they are published. */

import type { ScheduledMatch } from '@openarena/domain';
import { dateOf, timeOf } from '../lib/time.js';
import { Callout } from '../shell/pageKit.js';

/** Null when every match starts now or later. */
export function pastSays(matches: readonly ScheduledMatch[], now: number, timeZone: string | undefined, todo = 'Set a later first match above and make the schedule again.'): string | null {
  const past = matches.map((m) => m.scheduledStart).filter((at) => Date.parse(at) < now).sort((a, b) => Date.parse(a) - Date.parse(b));
  if (past.length === 0) return null;
  const many = past.length === 1 ? '1 match starts' : `${past.length} matches start`;
  return `${many} at a time that has passed. The first is planned for ${timeOf(past[0]!, timeZone)} on ${dateOf(past[0]!, timeZone)}. ${todo}`;
}

export function PastStarts({ says, accepted, onAccept }: { says: string | null; accepted: boolean; onAccept: (yes: boolean) => void }) {
  if (!says) return null;
  return (
    <>
      <Callout kind="warn">{says}</Callout>
      <label className="checkbox">
        <input type="checkbox" checked={accepted} onChange={(e) => onAccept(e.target.checked)} />
        Publish with start times that have passed.
      </label>
    </>
  );
}
