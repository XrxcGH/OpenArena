/**
 * What one event folder's logs hold that another's do not. Folders of one event (a backup, or a folder a restore
 * moved aside) start with the same bytes, because a log only grows and a copy is byte for byte. So the logs are
 * compared by content, up to the entry where they part, and never by their dates or lengths.
 */

import { join } from 'node:path';
import type { BackupCompare } from '@openarena/domain';
import { parseMatchKey } from '@openarena/event-log';
import { existsSync, readdirSync, readFileSync, statSync } from './outside.js';

/** Entries OpenArena writes on its own when it opens, closes, or backs up an event: nothing is lost with them. */
export const HOUSEKEEPING_TYPES: readonly string[] = ['log.opened', 'log.closed', 'desk.event.opened', 'desk.event.closed', 'desk.event.deleted', 'desk.backup.written', 'desk.backup.restored'];

/** The settings pages whose changes are in the event folder. The other sections are this computer's own settings. */
const EVENT_SECTIONS: readonly unknown[] = ['event', 'teams'];

/** The files those pages change. Team notes are only there, not in the log. */
const SETUP_FILES = ['event.json', 'teams.json'] as const;

/** What an event folder has beside those: the log, what is made from it, and the mark of a restore. */
const OTHER_PARTS: readonly string[] = ['logs', 'snapshots', 'audit', 'exports', 'restored-from.json'];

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
  /** One of the entries is a change to event.json or teams.json. */
  setup: boolean;
}

const isHousekeeping = (e: Entry): boolean => HOUSEKEEPING_TYPES.includes(String(e.type)) || (e.type === 'desk.config.changed' && !EVENT_SECTIONS.includes(e.data?.section));

/** The match whose score an entry commits. A practice match counts for nothing, so it is left out. */
function scoredKey(e: Entry): string | null {
  const key = e.type === 'match.committed' ? e.data?.matchKey : null;
  return typeof key === 'string' && parseMatchKey(key)?.level !== 'practice' ? key : null;
}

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
  const gap: LogGap = { entries: 0, matches: [], since: null, unreadable: false, shared: false, setup: false };
  try {
    for (const name of logFiles(dir)) {
      const mine = readFileSync(join(dir, 'logs', name));
      let theirs: Buffer = Buffer.alloc(0);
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
        if (e.type === 'desk.config.changed' || e.type === 'event.mode.set') gap.setup = true;
        if (typeof e.at === 'string' && (gap.since === null || Date.parse(e.at) < Date.parse(gap.since))) gap.since = e.at;
        const key = scoredKey(e);
        if (key && !gap.matches.includes(key)) gap.matches.push(key);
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

/**
 * True when `dir` has settings or a team list that `other` does not, and no change logged in `other` says why. A backup
 * that stopped part way has the whole log and older files.
 */
function setupDiffers(dir: string, other: string, fresh = false): boolean {
  try {
    return SETUP_FILES.some((name) => {
      if (!existsSync(join(dir, name))) return false;
      if (!existsSync(join(other, name))) return true;
      return !readFileSync(join(dir, name)).equals(readFileSync(join(other, name))) && !logGap(other, dir, fresh).setup;
    });
  } catch {
    return true;
  }
}

/** True when `dir` has a file of its own, such as a damaged team list that was replaced. */
function hasOwnFile(dir: string, other: string): boolean {
  try {
    return readdirSync(dir).some((name) => !OTHER_PARTS.includes(name) && !name.endsWith('.tmp') && !existsSync(join(other, name)));
  } catch {
    return true;
  }
}

/** True only when every entry and file in `dir` that matters is shown to be in `other` too. Exports are made again from the log. */
export function addsNothing(dir: string, other: string, fresh = false): boolean {
  const gap = logGap(dir, other, fresh);
  return gap.entries === 0 && !gap.unreadable && !hasOwnFile(dir, other) && !setupDiffers(dir, other, fresh);
}

const rememberedScores = remember((dir) => {
  const keys = new Set<string>();
  for (const name of logFiles(dir!)) {
    const bytes = readFileSync(join(dir!, 'logs', name));
    const { entries, damaged } = entriesIn(bytes);
    if (damaged || bytes.length === 0) throw new Error('damaged');
    for (const e of entries) {
      const key = scoredKey(e);
      if (key) keys.add(key);
    }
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

/** True when both folders have results and their logs share no entry: two events, even with the same key. */
export function isOtherEvent(eventDir: string, backupDir: string): boolean {
  return Boolean(scoredMatches(eventDir)?.size && scoredMatches(backupDir)?.size) && !logGap(eventDir, backupDir).shared;
}

/** How a backup compares with the event it would replace, or is all that is left of. */
export function compareBackup(eventDir: string, backupDir: string): BackupCompare {
  const gap = logGap(eventDir, backupDir);
  const eventScored = scoredMatches(eventDir)?.size ?? null;
  // A new event on another computer, set up only to restore into, has no result to lose.
  const onlySetUp = !gap.shared && eventScored === 0;
  return {
    behind: gap.unreadable || (gap.entries > 0 && !onlySetUp) || (gap.shared && setupDiffers(eventDir, backupDir)),
    backupScored: scoredMatches(backupDir)?.size ?? null,
    eventScored,
    missingMatches: gap.matches,
    missingSince: gap.since,
  };
}
