/**
 * What one event folder's logs hold that another's do not. Folders of one event (a backup, or a folder a restore
 * moved aside) start with the same bytes, because a log only grows and a copy is byte for byte. So the logs are
 * compared by content, up to the entry where they part, and never by their dates or lengths.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { BackupCompare } from '@openarena/domain';

/** Entries OpenArena writes on its own when it opens, closes, or backs up an event: nothing is lost with them. */
export const HOUSEKEEPING_TYPES: readonly string[] = ['log.opened', 'log.closed', 'desk.event.opened', 'desk.event.closed', 'desk.event.deleted', 'desk.backup.written', 'desk.backup.restored'];

/** The settings pages whose changes are in the event folder. The other sections are this computer's own settings. */
const EVENT_SECTIONS: readonly unknown[] = ['event', 'teams'];

interface Entry {
  type?: unknown;
  at?: unknown;
  data?: { matchKey?: unknown; section?: unknown };
}

export interface LogGap {
  /** Entries the other folder does not have, without the housekeeping. */
  entries: number;
  /** The matches with a committed score among them. */
  matches: string[];
  /** When the first of them was written. */
  since: string | null;
  /** Some of what the other folder does not have cannot be read, so it may be anything. */
  unreadable: boolean;
  /** The logs start with the same entries. */
  shared: boolean;
}

const isHousekeeping = (e: Entry): boolean => HOUSEKEEPING_TYPES.includes(String(e.type)) || (e.type === 'desk.config.changed' && !EVENT_SECTIONS.includes(e.data?.section));

const logFiles = (dir: string): string[] => {
  try {
    return readdirSync(join(dir, 'logs')).filter((n) => n.endsWith('.ndjson'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
};

/**
 * The entries in part of a log file. A power loss can leave zeros where entries were, so those are damage. A last
 * line that is not whole was still being written, and is not.
 */
function entriesIn(bytes: Buffer): { entries: Entry[]; damaged: boolean } {
  const entries: Entry[] = [];
  let damaged = bytes.includes(0);
  const lines = bytes.toString('utf8').split('\n');
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    try {
      const e = JSON.parse(line) as Entry | null;
      if (e && typeof e === 'object') entries.push(e);
      else damaged = true;
    } catch {
      if (i < lines.length - 1) damaged = true;
    }
  });
  return { entries, damaged };
}

/** Where two files part: the start of the first line that is not the same in both. */
function partsAt(a: Buffer, b: Buffer): number {
  let same = 0;
  let end = Math.min(a.length, b.length);
  if (a.subarray(0, end).equals(b.subarray(0, end))) same = end;
  while (same < end) {
    const mid = (same + end + 1) >> 1;
    if (a.subarray(same, mid).equals(b.subarray(same, mid))) same = mid;
    else end = mid - 1;
  }
  return same === 0 ? 0 : a.lastIndexOf(0x0a, same - 1) + 1;
}

function readGap(dir: string, other: string): LogGap {
  const gap: LogGap = { entries: 0, matches: [], since: null, unreadable: false, shared: false };
  try {
    for (const name of logFiles(dir)) {
      const mine = readFileSync(join(dir, 'logs', name));
      let theirs = Buffer.alloc(0);
      try {
        theirs = readFileSync(join(other, 'logs', name));
      } catch {
        // A log that is missing or cannot be read there holds nothing of this one.
      }
      const from = partsAt(mine, theirs);
      if (from > 0) gap.shared = true;
      const { entries, damaged } = entriesIn(mine.subarray(from));
      if (damaged || mine.length === 0) gap.unreadable = true;
      for (const e of entries) {
        if (isHousekeeping(e)) continue;
        gap.entries += 1;
        if (typeof e.at === 'string' && (gap.since === null || Date.parse(e.at) < Date.parse(gap.since))) gap.since = e.at;
        const key = e.type === 'match.committed' ? e.data?.matchKey : null;
        if (typeof key === 'string' && !gap.matches.includes(key)) gap.matches.push(key);
      }
    }
  } catch {
    gap.unreadable = true;
  }
  return gap;
}

/** The size and time of every log in a folder. */
function stampOf(dir: string): string {
  return logFiles(dir)
    .map((n) => {
      const s = statSync(join(dir, 'logs', n));
      return `${n}:${s.size}:${s.mtimeMs}`;
    })
    .join('|');
}

/** Keeps the last answer for each folder until one of its logs changes, so a list of events stays fast. */
function remember<T>(read: (...dirs: string[]) => T): (...dirs: string[]) => T {
  const kept = new Map<string, { stamp: string; value: T }>();
  return (...dirs) => {
    const stamp = dirs.map(stampOf).join('||');
    const key = dirs.join('|');
    const last = kept.get(key);
    if (last?.stamp === stamp) return last.value;
    const value = read(...dirs);
    kept.set(key, { stamp, value });
    return value;
  };
}

const rememberedGap = remember((dir, other) => readGap(dir!, other!));

/** What the logs in `dir` hold that the logs in `other` do not. `fresh` reads them again even when they look unchanged: before a delete. */
export function logGap(dir: string, other: string, fresh = false): LogGap {
  if (fresh) return readGap(dir, other);
  try {
    return rememberedGap(dir, other);
  } catch {
    return readGap(dir, other);
  }
}

/** True only when every entry in `dir` that matters is shown to be in `other` too. */
export function addsNothing(dir: string, other: string, fresh = false): boolean {
  const gap = logGap(dir, other, fresh);
  return gap.entries === 0 && !gap.unreadable;
}

const rememberedScores = remember((dir) => {
  const keys = new Set<string>();
  for (const name of logFiles(dir!)) {
    const bytes = readFileSync(join(dir!, 'logs', name));
    const { entries, damaged } = entriesIn(bytes);
    if (damaged || bytes.length === 0) throw new Error('damaged');
    for (const e of entries) if (e.type === 'match.committed' && typeof e.data?.matchKey === 'string') keys.add(e.data.matchKey);
  }
  return keys;
});

/** The matches with a committed score in a folder's logs. Null when any part of a log cannot be read. */
export function scoredMatches(dir: string): ReadonlySet<string> | null {
  try {
    return rememberedScores(dir);
  } catch {
    return null;
  }
}

/** How a backup compares with the event it would replace, or is all that is left of. */
export function compareBackup(eventDir: string, backupDir: string): BackupCompare {
  const gap = logGap(eventDir, backupDir);
  const eventScored = scoredMatches(eventDir)?.size ?? null;
  // A new event on another computer, set up only to restore into, has no result to lose.
  const onlySetUp = !gap.shared && eventScored === 0;
  return {
    behind: gap.unreadable || (gap.entries > 0 && !onlySetUp),
    backupScored: scoredMatches(backupDir)?.size ?? null,
    eventScored,
    missingMatches: gap.matches,
    missingSince: gap.since,
  };
}
