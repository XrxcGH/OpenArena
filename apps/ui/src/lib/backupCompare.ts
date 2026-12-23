import type { BackupCompare, EventSummary } from '@openarena/domain';

/** Longer lists of matches end in a count. */
const MAX_NAMED = 8;

const when = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const matches = (n: number): string => (n === 0 ? 'no scored match' : n === 1 ? '1 scored match' : `${n} scored matches`);

function named(keys: string[]): string {
  const more = keys.length > MAX_NAMED ? keys.length - (MAX_NAMED - 1) : 0;
  const parts = more ? [...keys.slice(0, MAX_NAMED - 1), `${more} more`] : keys;
  return parts.length < 3 ? parts.join(' and ') : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;
}

/** What a backup holds next to its event, in plain sentences. `lead` starts the one that names what it does not have. */
export function compareSays(c: BackupCompare, event: 'The open event' | 'This event', lead: string): { alarm: boolean; lines: string[] } {
  const lines: string[] = [];
  if (c.backupScored === null) lines.push('OpenArena could not read all of this backup, so it cannot say how many scored matches it has.');
  if (c.eventScored === null) lines.push(`OpenArena could not read all of the log of ${event.toLowerCase()}, so it cannot say how many scored matches that has.`);
  if (c.backupScored !== null && c.eventScored !== null) lines.push(`This backup has ${matches(c.backupScored)}. ${event} has ${c.eventScored || 'none'}.`);
  if (c.behind) {
    const scores = c.missingMatches.length === 0 ? '' : `the ${c.missingMatches.length === 1 ? 'score' : 'scores'} of ${named(c.missingMatches)}`;
    const rest = c.missingSince ? `everything ${scores ? 'else ' : ''}entered since ${when(c.missingSince)}` : '';
    if (scores || rest) lines.push(`${lead}: ${[scores, rest].filter(Boolean).join(', and ')}.`);
    else if (c.eventScored !== null) lines.push(`${lead}: changes to the event settings or the team list.`);
  }
  return { alarm: c.behind || c.backupScored === null, lines };
}

/** The line under a folder a restore moved aside, and under the event it came from: when that was, and how many matches have scores. */
export function keptLine(e: EventSummary): string {
  const n = e.matchesScored;
  if (n === undefined) return '';
  const count = n === null ? 'OpenArena could not read all of its scores.' : `${matches(n).replace(/^n/, 'N')}.`;
  return e.keptAt ? `Restore on ${when(e.keptAt)}. ${count}` : count;
}
