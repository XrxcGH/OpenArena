/**
 * What this computer still knows of an event's log beyond the log file itself: the snapshot beside it, and the backups
 * of the same event. A disk can leave zeros, or nothing, where saved entries were, and the file alone may then look
 * whole. Nothing here changes a file, and no copy is used by itself: a person restores a backup.
 */

import { existsSync, readFileSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { initialState, isPracticeMatch, matchShort, type LogDamage, type OpenArenaState } from '@openarena/domain';
import { backupFolderName, backupInfo } from './allinone/backup.js';
import { EventFolder } from './folder.js';
import { readStreamFile, readStreams, streamFileName, streamName } from './log.js';
import type { Snapshot } from './snapshots.js';
import { replay } from './state/reduce.js';
import { endsWithin } from './watchdog.js';

/** A backup folder can be on a drive or a network that does not answer. The start does not wait longer for it. */
const BACKUP_WAIT_MS = 3000;

export interface KnownLog {
  /** The last entry known to have been in the log. */
  throughSeq: number;
  /** The backup that has the most entries this log lacks, or null. */
  backup: NonNullable<LogDamage['backup']> | null;
  /** The matches with a result there. */
  results: Map<string, KnownResult>;
}

interface KnownResult {
  /** The match, in the short form. */
  name: string;
  /** The entry its score is from, or ''. Ids sort by time. */
  score: string;
  posted: boolean;
}

function resultsIn(state: OpenArenaState): KnownLog['results'] {
  const results: KnownLog['results'] = new Map();
  for (const [key, r] of Object.entries(state.matches.byKey)) {
    if (isPracticeMatch(r.match) || (r.state !== 'committed' && r.state !== 'posted')) continue;
    results.set(key, { name: matchShort(r.match), score: state.scoring.results[key]?.eventId ?? '', posted: r.state === 'posted' });
  }
  return results;
}

/** The snapshot of a stream, whichever version wrote it: here only its last entry and its results count. */
function fromSnapshot(folder: EventFolder, stream: string): KnownLog | null {
  try {
    const snap = JSON.parse(readFileSync(folder.path('snapshots', streamFileName(stream).replace(/\.ndjson$/, '.json')), 'utf8')) as Snapshot;
    if (snap.stream !== stream || !Number.isInteger(snap.throughSeq)) return null;
    return { throughSeq: snap.throughSeq, backup: null, results: resultsIn(snap.state) };
  } catch {
    return null;
  }
}

/** The part of a log before its first zero and its last whole line. */
function wholeLines(bytes: Buffer): Buffer {
  const zero = bytes.indexOf(0);
  const upTo = zero < 0 ? bytes : bytes.subarray(0, zero);
  return upTo.subarray(0, upTo.lastIndexOf(0x0a) + 1);
}

/**
 * A backup's copy of a stream, when it starts with every whole line of the log here and goes on after it. The core logs
 * each backup after it is made, so a log that nothing happened to is never the start of its backup.
 */
async function fromBackup(folder: EventFolder, base: string, stream: string, dir: string, name: string): Promise<KnownLog | null> {
  const file = join('logs', streamFileName(stream));
  try {
    const mine = wholeLines(await readFile(folder.path(file)));
    const theirs = await readFile(join(dir, file));
    if (mine.length === 0 || theirs.length <= mine.length || !theirs.subarray(0, mine.length).equals(mine)) return null;
    const throughSeq = readStreamFile(join(dir, file), stream).events.length;
    return { throughSeq, backup: { name, path: dir, writtenAt: backupInfo(dir).writtenAt, throughSeq }, results: resultsIn(replay(readStreams(new EventFolder(dir), base), initialState())) };
  } catch {
    return null;
  }
}

/** Reads what is known of each stream of an event. `backupRoot` null: no backups to look in. */
export async function knownLogs(folder: EventFolder, base: string, eventKey: string, backupRoot: string | null): Promise<Map<string, KnownLog>> {
  const known = new Map<string, KnownLog>();
  const streams: string[] = [];
  for (let n = 1; existsSync(folder.path('logs', streamFileName(streamName(base, n)))); n += 1) streams.push(streamName(base, n));
  const add = (stream: string, more: KnownLog | null): void => {
    const file = streamFileName(stream);
    const have = known.get(file);
    if (!more) return;
    if (!have) return void known.set(file, more);
    for (const [key, r] of more.results) {
      const old = have.results.get(key);
      have.results.set(key, old ? { name: r.name, score: r.score > old.score ? r.score : old.score, posted: r.posted || old.posted } : r);
    }
    have.throughSeq = Math.max(have.throughSeq, more.throughSeq);
    if (more.backup && more.backup.throughSeq > (have.backup?.throughSeq ?? 0)) have.backup = more.backup;
  };
  for (const stream of streams) add(stream, fromSnapshot(folder, stream));
  if (!backupRoot || streams.length === 0) return known;
  let late = false;
  const look = async (): Promise<void> => {
    const first = backupFolderName(eventKey);
    const names = await readdir(backupRoot).catch(() => [] as string[]);
    for (const name of names.filter((x) => x === first || (x.startsWith(`${first}-`) && /^\d+$/.test(x.slice(first.length + 1))))) {
      for (const stream of streams) {
        const found = await fromBackup(folder, base, stream, join(backupRoot, name), name);
        if (late) return;
        add(stream, found);
      }
    }
  };
  late = !(await endsWithin(look(), BACKUP_WAIT_MS));
  return known;
}

/** A damaged log, with what is known to be missing from it and from the results now. */
export function withMissing(damage: LogDamage, known: Map<string, KnownLog>, state: OpenArenaState): LogDamage {
  const k = known.get(damage.file);
  if (!k || k.throughSeq <= damage.lastGoodSeq) return damage;
  const matches: string[] = [];
  for (const [key, was] of k.results) {
    const now = state.matches.byKey[key];
    const there = now?.state === 'posted' || (now?.state === 'committed' && !was.posted);
    if (!there || (state.scoring.results[key]?.eventId ?? '') < was.score) matches.push(was.name);
  }
  return { ...damage, missingThrough: k.throughSeq, missingMatches: matches, backup: k.backup && k.backup.throughSeq > damage.lastGoodSeq ? k.backup : null };
}
