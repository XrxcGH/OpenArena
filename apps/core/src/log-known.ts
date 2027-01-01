/**
 * What this computer still knows of an event's log beyond the log file itself: the snapshot beside it, and the backups
 * of the same event. A disk can leave zeros, or nothing, where saved entries were, and the file alone may then look
 * whole. Nothing here changes a file, and no copy is used by itself: a person restores a backup.
 */

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalize, type AnyEnvelope } from '@openarena/event-log';
import { initialState, isPracticeMatch, matchShort, type LogDamage, type OpenArenaState } from '@openarena/domain';
import { backupFolderName, backupInfo } from './allinone/backup.js';
import { EventFolder } from './folder.js';
import { readStreamFile, readStreams, streamFileName, streamName, type LogReadResult } from './log.js';
import { askOutside, existsSync, readFileSync, readOutside } from './outside.js';
import type { Snapshot } from './snapshots.js';
import { replay } from './state/reduce.js';

/** A backup folder can be on a drive or a network that does not answer. The start does not wait longer for it. */
const BACKUP_WAIT_MS = 3000;

export interface KnownLog {
  /** The last entry known to have been in the log. */
  throughSeq: number;
  /** The backup that has the most entries this log lacks, or null. */
  backup: NonNullable<LogDamage['backup']> | null;
  /** The ids of every entry in that backup. */
  inBackup?: ReadonlySet<string>;
  /** The team list and the event settings in that backup, as text to compare. */
  setup?: string;
  /** The matches with a result there. */
  results: Map<string, KnownResult>;
}

const setupOf = (state: OpenArenaState): string => canonicalize({ teams: state.teams, settings: state.event.settings });

export interface KnownLogs {
  /** By the name of the log file. */
  logs: Map<string, KnownLog>;
  /**
   * Backups of the same event that went another way than the log here, by the name of the log file, at the place where
   * they part. An older version, or a start without the backup drive, went on after a cut without a word.
   */
  parted: Map<string, KnownLog & { sharedSeq: number; sharedAt: string | null }>;
  /** The backup folder, or a backup in it, did not answer or could not be read. */
  backupsUnread: boolean;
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

const snapshotFile = (folder: EventFolder, stream: string): string => folder.path('snapshots', streamFileName(stream).replace(/\.ndjson$/, '.json'));

/** The snapshot of a stream, whichever version wrote it: here only its last entry and its results count. */
function fromSnapshot(folder: EventFolder, stream: string): KnownLog | null {
  try {
    const snap = JSON.parse(readFileSync(snapshotFile(folder, stream)).toString('utf8')) as Snapshot;
    if (snap.stream !== stream || !Number.isInteger(snap.throughSeq)) return null;
    return { throughSeq: snap.throughSeq, backup: null, results: resultsIn(snap.state) };
  } catch {
    return null;
  }
}

/** When setup of the event in this folder was finished: its own for every event, also with the same key. */
function setUpAt(dir: string): string | null {
  return new EventFolder(dir).readJsonSafe<{ wizardCompletedAt?: string | null }>('event.json')?.wizardCompletedAt ?? null;
}

/** A log file as it is now, read and as bytes. */
type LogHere = LogReadResult & { bytes: Buffer };

function logHere(folder: EventFolder, stream: string): LogHere | null {
  const file = folder.path('logs', streamFileName(stream));
  try {
    return { ...readStreamFile(file, stream), bytes: existsSync(file) ? readFileSync(file) : Buffer.alloc(0) };
  } catch {
    // Opening the log says what is wrong with it. Until then no backup has more.
    return null;
  }
}

/**
 * A backup's copy of a stream, when it goes on after the last good entry of the log here. An entry's id is its own, so
 * the same id at the same place means the same log up to there. A log with no good entry goes by the event's setup. The
 * core logs each backup after it is made, so a log that nothing happened to is never the start of its backup. Throws
 * when the backup cannot be read. Only inside readOutside: it may be on a drive that does not answer.
 */
function fromBackup(folder: EventFolder, base: string, stream: string, here: LogHere, dir: string, name: string): (KnownLog & { sharedSeq?: number; sharedAt?: string | null }) | null {
  const file = join('logs', streamFileName(stream));
  try {
    const bytes = readFileSync(join(dir, file));
    // The usual case, and a quick one: a whole log that starts with everything its backup has.
    if (!here.damaged && here.bytes.length >= bytes.length && bytes.equals(here.bytes.subarray(0, bytes.length))) return null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const mine = here.events;
  const theirs = readStreamFile(join(dir, file), stream).events;
  let same = 0;
  while (same < mine.length && same < theirs.length && mine[same]!.id === theirs[same]!.id) same += 1;
  if (same === theirs.length) return null;
  // No shared start: another event with the same key, unless nothing here can be read and the setup is the same one.
  if (same === 0 && (mine.length > 0 || setUpAt(dir) === null || setUpAt(dir) !== setUpAt(folder.root))) return null;
  const parts = same < mine.length;
  // A restore put an older backup back on purpose, here or in the event that this backup is of.
  if (parts && [...mine.slice(same), ...theirs.slice(same)].some((e) => e.type === 'desk.backup.restored')) return null;
  const all = readStreams(new EventFolder(dir), base);
  const then = replay(all, initialState());
  return {
    throughSeq: theirs.length,
    backup: { name, path: dir, writtenAt: backupInfo(dir).writtenAt, throughSeq: theirs.length },
    inBackup: new Set(all.map((e) => e.id)),
    setup: setupOf(then),
    results: resultsIn(then),
    ...(parts ? { sharedSeq: same, sharedAt: mine[same - 1]?.at ?? null } : {}),
  };
}

/** Reads what is known of each stream of an event. `target` null: no backups to look in. */
export async function knownLogs(folder: EventFolder, base: string, eventKey: string, target: { path: string; isDefault: boolean } | null): Promise<KnownLogs> {
  const known = new Map<string, KnownLog>();
  const parted: KnownLogs['parted'] = new Map();
  // A log file that is gone leaves its snapshot, and the first one may be only in a backup.
  const streams = [base];
  for (let n = 2; [folder.path('logs', streamFileName(streamName(base, n))), snapshotFile(folder, streamName(base, n))].some((f) => existsSync(f)); n += 1) streams.push(streamName(base, n));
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
    if (more.backup && more.backup.throughSeq > (have.backup?.throughSeq ?? 0)) Object.assign(have, { backup: more.backup, inBackup: more.inBackup, setup: more.setup });
  };
  for (const stream of streams) add(stream, fromSnapshot(folder, stream));
  if (!target) return { logs: known, parted, backupsUnread: false };
  const here = new Map(streams.map((s) => [s, logHere(folder, s)]));
  let unread = false;
  const until = performance.now() + BACKUP_WAIT_MS;
  const first = backupFolderName(eventKey);
  const names = await askOutside(target.path, BACKUP_WAIT_MS, (ask) => ask(() => readdir(target.path))).catch((err: NodeJS.ErrnoException) => {
    // The folder on this computer is made with the first backup. Any other one may be on a drive that is not plugged in.
    unread = !(target.isDefault && err.code === 'ENOENT');
    return [] as string[];
  });
  for (const name of names.filter((x) => x === first || (x.startsWith(`${first}-`) && /^\d+$/.test(x.slice(first.length + 1))))) {
    const dir = join(target.path, name);
    const look = (stream: string): void => {
      const mine = here.get(stream);
      if (!mine) return;
      try {
        const found = fromBackup(folder, base, stream, mine, dir, name);
        if (found?.sharedSeq === undefined) add(stream, found);
        else if (found.throughSeq > (parted.get(streamFileName(stream))?.throughSeq ?? 0)) parted.set(streamFileName(stream), { ...found, sharedSeq: found.sharedSeq, sharedAt: found.sharedAt ?? null });
      } catch {
        unread = true;
      }
    };
    await readOutside(dir, until - performance.now(), () => streams.forEach(look)).catch(() => void (unread = true));
  }
  return { logs: known, parted, backupsUnread: unread };
}

/**
 * What staff enter and a restore of an older backup would take out: matches, scores, fouls, cards, alliances, the
 * schedule, and the event's own values, which a recount changes too. Not what a start or the match clock writes by itself.
 */
const STAFF_ENTRY = /^(alliances|awards|card|foul|playoff|schedule)\.|^desk\.(card|day|foul|pits|schedule|settings)\.|^match\.(scheduled|started|committed|posted)$|^score\.(final|corrected|scorer\.committed)$/;

/** The known results the event does not have now, or has only in an older form, in the short form. */
function missingFrom(k: KnownLog, state: OpenArenaState): string[] {
  const matches: string[] = [];
  for (const [key, was] of k.results) {
    const now = state.matches.byKey[key];
    const there = now?.state === 'posted' || (now?.state === 'committed' && !was.posted);
    if (!there || (state.scoring.results[key]?.eventId ?? '') < was.score) matches.push(was.name);
  }
  return matches;
}

/**
 * The damaged logs, each with what is known to be missing from it and from the results now, and every log that lacks
 * results a backup of it has. At most one says to restore its backup.
 */
export function withMissing(damaged: readonly LogDamage[], { logs, parted, backupsUnread }: KnownLogs, state: OpenArenaState, entries: () => readonly AnyEnvelope[]): LogDamage[] {
  if (damaged.length === 0 && parted.size === 0) return [];
  const all = entries();
  const staffWentOn = (inBackup: ReadonlySet<string> | undefined): boolean => all.some((e) => STAFF_ENTRY.test(e.type) && !inBackup?.has(e.id));
  const changed = (k: KnownLog): Pick<LogDamage, 'setupChanged'> => (k.setup !== undefined && k.setup !== setupOf(state) ? { setupChanged: true } : {});
  const out = damaged.map((damage): LogDamage => {
    const unread = backupsUnread ? { backupsUnread } : {};
    const k = logs.get(damage.file);
    if (!k || k.throughSeq <= damage.lastGoodSeq) return { ...damage, ...unread };
    const matches = missingFrom(k, state);
    const { backup, inBackup } = k;
    const wentOn = backup !== null && staffWentOn(inBackup);
    return { ...damage, missingThrough: k.throughSeq, missingMatches: matches, backup, ...(wentOn ? { onlyLook: true } : {}), ...(backup ? changed(k) : unread) };
  });
  for (const [file, k] of parted) {
    const missingMatches = missingFrom(k, state);
    // The damage of the same file says it already.
    if (missingMatches.length === 0 || out.some((d) => d.file === file && d.backup)) continue;
    out.push({ file, parted: true, lastGoodSeq: k.sharedSeq, lastGoodAt: k.sharedAt, missingThrough: k.throughSeq, missingMatches, backup: k.backup, ...(staffWentOn(k.inBackup) ? { onlyLook: true } : {}), ...changed(k) });
  }
  // The newest file's backup also has what was entered after the older damage.
  const newest = [...out].reverse().find((d) => d.backup);
  return out.map((d) => (d.backup && d !== newest ? { ...d, onlyLook: true } : d));
}
