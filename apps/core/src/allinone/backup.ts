/**
 * Backup and restore. Because OpenArena is the event's only record in
 * all-in-one mode, it copies the event folder's log, snapshots, and setup
 * files (event.json and teams.json, which name the event the log belongs to)
 * to a second location the admin chose (for example a USB drive) after every
 * commit and every 5 minutes. Codes and other machine secrets live outside
 * the event folder and are never copied.
 *
 * Backups are on from the start: until the admin chooses a folder, they go to
 * a folder on this computer, with a warning that the same drive holds both.
 *
 * A backup only ever adds to a log that is already there. When the folder for
 * this event key holds a log this event does not contain (another event with
 * the same key, or more of the same one), it is left alone and the backup goes
 * to the same name with a number after it.
 *
 * Restore copies the backup into a folder beside the event folder, with a
 * marker in it, and swaps the two when the copy is whole. The marker makes the
 * core write `desk.backup.restored`, and nothing starts until the head referee
 * confirms the next match. A staged restore runs only after a clean stop the
 * operator chose, never after a crash or a supervisor kill. The start after
 * one that was cut off finishes the swap or puts the event back.
 */

import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, copyFileSync, createReadStream, createWriteStream, cpSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { basename, dirname, join, posix, resolve, win32 } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { says, type EventDeleteDetails } from '@openarena/domain';
import { atomicWrite, atomicWriteLater, existsLater, jsonText, Line, makeDirLater, removeLater, renameLater } from '../folder.js';
import { firstEntryId, streamFileName, type EventLog } from '../log.js';
import { compareBackup, logGap } from '../log-compare.js';
import * as outside from '../outside.js';
import { DriveBusyError, DriveSilentError, DrivesFullError, askOutside, driveOf, readOutside } from '../outside.js';

export const BACKUP_EVERY_MS = 5 * 60_000;
export const BACKUP_AMBER_MS = 10 * 60_000;
export const RESTORE_MARKER = 'restored-from.json';
/** Folder parts a backup carries. Exports are rebuilt from the log; audit files stay local. */
export const BACKUP_PARTS = ['logs', 'snapshots'] as const;
/**
 * The event folder's setup files. A restore needs them: the core opens the
 * stream event.json names, and without them it would open an empty one and
 * ask for the first-run wizard again.
 */
export const BACKUP_FILES = ['event.json', 'teams.json'] as const;

export const BACKUP_SAYS = {
  sameDrive: 'This backup folder is on the same drive as the event folder. If that drive fails, both copies are lost. Choose a USB drive or another drive.',
  onThisComputer: 'Backups are on this computer only. Choose a USB drive, so a copy survives if the computer breaks.',
  unread: 'OpenArena could not read which backup folder was chosen, so backups go to a folder on this computer. Choose the backup folder again.',
  insideEvent: 'The backup must be somewhere other than the event folder, such as a USB drive.',
  insideLibrary: 'The backup cannot go in the folder that holds the events. Choose a USB drive or another folder.',
  staged: 'The restore is ready. It runs only when you press Restart now and restore. Nothing changes until then.',
  confirmFirst: 'Confirm the restore in the dialog first.',
  cancelled: 'The restore is cancelled. Nothing was changed.',
  cancelledKeptIn: (folder: string) => `The restore is cancelled. The event is still in the folder ${folder}, beside its own. Open it from the Events page.`,
  noneStaged: 'No restore is waiting.',
  failed: (from: string, problem: string) => `The restore from ${from} did not finish: ${problem} The event folder is as it was before.`,
  noAnswer: 'The backup drive does not answer, so this backup is missing.',
  silent: 'The backup drive does not answer. Check that it is plugged in, then try again.',
  busy: 'OpenArena is still reading a backup. Wait a minute, then try again.',
  twoSilent: 'OpenArena still waits for drives that do not answer, so it does not try another. Unplug them, then try again. If that does not help, restart OpenArena.',
  copyFailed: 'OpenArena could not copy the backup. Check that the drive is plugged in.',
  diskFull: 'This computer has no room left for the copy. Free some space on the drive that holds the events.',
  inUse: 'Another program has a file of the backup open. Close it.',
  swapFailed: 'OpenArena could not put the backup in place of the event. Close any program or window that has the event folder open.',
  cutOff: 'OpenArena or the computer stopped in the middle of it.',
  keyClash: (key: string) => `This backup is for the event ${key}, and another event on this computer uses that key. Open that event and restore it there.`,
  otherEvent: (key: string, current: string) => `This backup is for the event ${key}, not the open event ${current}.`,
  sameKey: 'This backup is from a different event that uses the same event key.',
  keptOther: (kept: string, used: string) => says('backup.keptOther').replace('{kept}', kept).replace('{used}', used),
  committedButFailed: (reason: string) => `Committed, but the backup failed: ${reason}`,
};

/** What to tell a person who waited for an outside drive and got no answer. */
export const driveSays = (err: DriveSilentError): string => (err instanceof DriveBusyError ? BACKUP_SAYS.busy : err instanceof DrivesFullError ? BACKUP_SAYS.twoSilent : BACKUP_SAYS.silent);

/** True when `child` is `parent` or inside it. Windows paths compare without case. */
export function isInside(child: string, parent: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = platform === 'win32' ? win32 : posix;
  const norm = (s: string) => (platform === 'win32' ? p.resolve(s).toLowerCase() : p.resolve(s));
  const rel = p.relative(norm(parent), norm(child));
  return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel));
}

/** The nearest folder that exists at or above `p`. */
function existingAncestor(p: string): string {
  let at = resolve(p);
  while (!existsSync(at)) {
    const up = dirname(at);
    if (up === at) break;
    at = up;
  }
  return at;
}

/** True when two folders are on the same drive (Windows: the same root; elsewhere: the same device). */
export function sameDrive(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32') {
    const root = (s: string) => win32.parse(win32.resolve(s)).root.toLowerCase();
    return root(a) === root(b);
  }
  // shortcut: this waits for a drive that does not answer. Ask through outside.ts before a release for anything but Windows.
  try {
    return statSync(existingAncestor(a)).dev === statSync(existingAncestor(b)).dev;
  } catch {
    return false;
  }
}

export interface BackupTarget {
  /** Folder chosen by the admin. Kept in the machine folder, never in the event folder or the log. */
  path: string;
  /** A label for screens and the log, such as "USB drive". */
  label: string;
}

/** A backup this event left alone because it holds a log this event does not contain. */
export interface KeptBackup {
  path: string;
  name: string;
  eventKey: string | null;
  writtenAt: string | null;
  throughSeq: number | null;
}

/** The longest a new backup folder is waited for. */
const TARGET_WAIT_MS = 10_000;

/** More numbered folders than any drive should hold for one event key. */
const MAX_BACKUP_FOLDERS = 99;

export function backupFolderName(eventKey: string): string {
  return `openarena-backup-${eventKey.replace(/[^a-z0-9-]/gi, '-')}`;
}

function copyFile(from: string, to: string): number {
  if (!existsSync(from)) return 0;
  const tmp = `${to}.${process.pid}.tmp`;
  copyFileSync(from, tmp);
  renameSync(tmp, to);
  return 1;
}

function copyTree(src: string, dest: string): number {
  let files = 0;
  if (!existsSync(src)) return 0;
  mkdirSync(dest, { recursive: true });
  for (const name of readdirSync(src)) {
    const from = join(src, name);
    const to = join(dest, name);
    if (statSync(from).isDirectory()) files += copyTree(from, to);
    else if (!name.endsWith('.tmp')) files += copyFile(from, to);
  }
  return files;
}

/** copyFile for a running core, which goes on meanwhile. `saved`: the log it is writing (BackupStore.write). */
async function copyLater(from: string, to: string, stopped: () => boolean, saved?: SavedLog): Promise<number> {
  if (stopped()) throw new Error('The core is closing.');
  if (!(await existsLater(from))) return 0;
  const tmp = `${to}.${process.pid}.tmp`;
  // On the drive before it takes its name: a stick pulled out after "Backup written" has all of it.
  const out = () => createWriteStream(tmp, { flush: true });
  if (saved && basename(from) === saved.name) await pipeline(createReadStream(from, { end: saved.bytes - 1 }), out());
  else if (saved && basename(from) === saved.name.replace(/\.ndjson$/, '.json')) {
    // A snapshot of more than the copied log would read as a log that lost entries. snapshots.ts writes the seq near the start.
    const snapshot = await fs.readFile(from);
    if (Number(/"throughSeq":(\d+)/.exec(snapshot.toString('utf8', 0, 1024))?.[1] ?? 0) > saved.seq) return 0;
    await pipeline([snapshot], out());
  } else await pipeline(createReadStream(from), out());
  await fs.rename(tmp, to);
  return 1;
}

async function copyTreeLater(src: string, dest: string, stopped: () => boolean, saved?: SavedLog): Promise<number> {
  let files = 0;
  if (!(await existsLater(src))) return 0;
  await fs.mkdir(dest, { recursive: true });
  for (const name of await fs.readdir(src)) {
    const from = join(src, name);
    const to = join(dest, name);
    if ((await fs.stat(from)).isDirectory()) files += await copyTreeLater(from, to, stopped, saved);
    else if (!name.endsWith('.tmp')) files += await copyLater(from, to, stopped, saved);
  }
  return files;
}

const logNames = async (dir: string): Promise<string[]> => (await fs.readdir(dir)).filter((n) => n.endsWith('.ndjson'));

async function fileStamp(file: string): Promise<string> {
  const s = await fs.stat(file);
  return `${s.size}:${s.mtimeMs}`;
}

/** See EventLog.saved. */
export type SavedLog = EventLog['saved'];
export type BackupWritten = { ok: boolean; reason: string | null; label: string; files: number };

export class BackupStore {
  readonly #defaultPath: string | null;
  readonly #line: Line;
  #kept: { backup: KeptBackup; used: string } | null = null;
  /** The chosen folder as this run read or saved it: a heartbeat asks for it, and must not wait for a disk. */
  #target: BackupTarget | null | undefined;
  #stopped = false;
  /** The file that names the chosen folder is damaged. */
  unread = false;
  /** Saves of the chosen folder, one after another. */
  readonly #chosen = new Line();
  /** The line of each drive that has writes to do, and how many. The shared line serves one drive at a time, so no drive waits for another. */
  readonly #going = new Map<string, { line: Line; writes: number }>();
  /** Backup logs this run wrote or checked, by the log they copy, with their size and time then. */
  readonly #checked = new Map<string, string>();

  /** With a default path, backups go there until the admin chooses a folder. `line`: the slow writes to wait behind. */
  constructor(
    private readonly machineDir: string,
    opts: { defaultPath?: string | null; line?: Line } = {},
  ) {
    this.#defaultPath = opts.defaultPath ?? null;
    this.#line = opts.line ?? new Line();
    this.target();
  }

  #file(): string {
    return join(this.machineDir, 'backup.json');
  }

  target(): (BackupTarget & { isDefault: boolean }) | null {
    if (this.#target === undefined) {
      const f = this.#file();
      if (existsSync(f)) {
        try {
          const read = JSON.parse(readFileSync(f, 'utf8')) as BackupTarget;
          if (typeof read.path !== 'string' || typeof read.label !== 'string') throw new Error('It names no folder.');
          this.#target = read;
          this.unread = false;
        } catch {
          // Read again at the next call: another program may have had it open.
          this.unread = true;
        }
      } else this.#target = null;
    }
    if (this.#target) return { ...this.#target, isDefault: false };
    return this.#defaultPath ? { path: this.#defaultPath, label: 'This computer', isDefault: true } : null;
  }

  /** Warnings about the current target: the default folder, and a folder on the event folder's drive. */
  targetWarnings(eventDir: string): string[] {
    const t = this.target();
    if (!t) return [];
    return [...(t.isDefault ? [this.unread ? BACKUP_SAYS.unread : BACKUP_SAYS.onThisComputer] : sameDrive(t.path, eventDir) ? [BACKUP_SAYS.sameDrive] : []), ...(this.#kept ? [BACKUP_SAYS.keptOther(this.#kept.backup.name, this.#kept.used)] : [])];
  }

  /** The backup the last write left alone, if any. The one with the most log entries when there are several. */
  kept(): KeptBackup | null {
    return this.#kept?.backup ?? null;
  }

  /** Sets the backup folder; returns plain problems, empty when it was set. */
  async setTarget(path: unknown, label: unknown, eventDir: string, eventsRoot: string | null = null): Promise<string[]> {
    if (typeof path !== 'string' || path.trim().length === 0) return ['Type the backup folder, such as a folder on a USB drive.'];
    const p = path.trim();
    const l = typeof label === 'string' && label.trim() ? label.trim().slice(0, 40) : 'Backup folder';
    if (isInside(p, eventDir)) return [BACKUP_SAYS.insideEvent];
    if (eventsRoot && isInside(p, eventsRoot)) return [BACKUP_SAYS.insideLibrary];
    try {
      await askOutside(p, TARGET_WAIT_MS, (ask) => ask(() => fs.mkdir(p, { recursive: true })));
    } catch (err) {
      if (err instanceof DriveSilentError) return [driveSays(err)];
      return ['OpenArena cannot create or write that folder. Check the drive is plugged in.'];
    }
    await this.#chosen.add(async () => {
      await atomicWriteLater(this.#file(), jsonText({ path: p, label: l }));
      this.#target = { path: p, label: l };
      this.unread = false;
    });
    this.#kept = null;
    return [];
  }

  /** True when every complete entry in the backup log `to` is also in the event's log `from`, at the same place. */
  async #contains(from: string, to: string): Promise<boolean> {
    const key = `${from}|${to}`;
    if (this.#checked.get(key) === (await fileStamp(to))) return true;
    const kept = await fs.readFile(to);
    const end = kept.lastIndexOf(0x0a) + 1;
    if (end === 0) return true;
    return (await existsLater(from)) && (await fs.readFile(from)).subarray(0, end).equals(kept.subarray(0, end));
  }

  /** True when a backup of `eventDir` into `dest` loses nothing that is there. A log that cannot be read counts as a loss. */
  async #mayReplace(eventDir: string, dest: string): Promise<boolean> {
    let names: string[];
    try {
      names = await logNames(join(dest, 'logs'));
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT';
    }
    try {
      for (const name of names) if (!(await this.#contains(join(eventDir, 'logs', name), join(dest, 'logs', name)))) return false;
      return true;
    } catch {
      return false;
    }
  }

  /** The first folder for this event key that this event may write to, and the fullest one it had to leave alone. */
  async #destination(root: string, eventDir: string, eventKey: string): Promise<{ dest: string; kept: KeptBackup | null }> {
    let kept: KeptBackup | null = null;
    for (let n = 1; n <= MAX_BACKUP_FOLDERS; n += 1) {
      const name = n === 1 ? backupFolderName(eventKey) : `${backupFolderName(eventKey)}-${n}`;
      const dest = join(root, name);
      if (await this.#mayReplace(eventDir, dest)) return { dest, kept };
      const { files: _files, ...info } = infoIn(await fs.readFile(join(dest, 'backup.json'), 'utf8').catch(() => ''));
      if (!kept || (info.throughSeq ?? 0) > (kept.throughSeq ?? 0)) kept = { path: dest, name, ...info };
    }
    throw new Error('Every backup folder for this event key holds another log.');
  }

  /**
   * Copies the event folder's log, snapshots, and setup files to the target, one backup after another. The core goes
   * on meanwhile, however slow the drive is. `saved`: the log it is writing, as far as it is on the disk (log.ts): only
   * that much is copied, and no snapshot of more.
   */
  write(eventDir: string, eventKey: string, saved?: SavedLog): Promise<BackupWritten> {
    const target = this.target();
    const drive = target ? driveOf(target.path) : '';
    const shared = [...this.#going.values()].some((g) => g.line === this.#line);
    const going = this.#going.get(drive) ?? { line: shared ? new Line() : this.#line, writes: 0 };
    this.#going.set(drive, going);
    going.writes += 1;
    return going.line.add(() => this.#write(target, eventDir, eventKey, saved)).finally(() => {
      if ((going.writes -= 1) === 0) this.#going.delete(drive);
    });
  }

  /** A backup still on its way ends at its next step: the event folder is soon another core's. */
  stop(): void {
    this.#stopped = true;
  }

  async #write(target: ReturnType<BackupStore['target']>, eventDir: string, eventKey: string, saved?: SavedLog): Promise<BackupWritten> {
    if (!target) return { ok: false, reason: 'No backup location is set.', label: 'none', files: 0 };
    try {
      if (target.isDefault) await fs.mkdir(target.path, { recursive: true });
      const { dest, kept } = await this.#destination(target.path, eventDir, eventKey);
      this.#kept = kept ? { backup: kept, used: basename(dest) } : null;
      const stopped = () => this.#stopped;
      let files = 0;
      for (const part of BACKUP_PARTS) files += await copyTreeLater(join(eventDir, part), join(dest, part), stopped, saved);
      await fs.mkdir(dest, { recursive: true });
      for (const name of BACKUP_FILES) files += await copyLater(join(eventDir, name), join(dest, name), stopped);
      if (stopped()) throw new Error('The core is closing.');
      await atomicWriteLater(join(dest, 'backup.json'), `${JSON.stringify({ eventKey, writtenAt: new Date().toISOString(), files, ...(saved ? { throughSeq: saved.seq } : {}) }, null, 2)}\n`);
      for (const name of await logNames(join(dest, 'logs')).catch(() => [])) this.#checked.set(`${join(eventDir, 'logs', name)}|${join(dest, 'logs', name)}`, await fileStamp(join(dest, 'logs', name)));
      return { ok: true, reason: null, label: target.label, files };
    } catch {
      return { ok: false, reason: 'The backup folder could not be written.', label: target.label, files: 0 };
    }
  }
}

/** Plain problems with a backup folder; empty when it can be restored from. While the core runs, only inside readOutside, and so for the two below. */
export function backupProblems(backupDir: string): string[] {
  if (!outside.existsSync(backupDir)) return ['That folder does not exist.'];
  const logs = join(backupDir, 'logs');
  if (!outside.existsSync(logs) || !outside.readdirSync(logs).some((n) => n.endsWith('.ndjson'))) return ['That folder has no OpenArena event log. Choose the openarena-backup folder for the event.'];
  return [];
}

/** What a backup folder's backup.json says, with nulls for what it does not. */
export function backupInfo(dir: string): BackupInfo {
  try {
    return infoIn(outside.readFileSync(join(dir, 'backup.json')).toString('utf8'));
  } catch {
    return infoIn('');
  }
}

interface BackupInfo {
  eventKey: string | null;
  writtenAt: string | null;
  throughSeq: number | null;
  files: number | null;
}

function infoIn(text: string): BackupInfo {
  try {
    const b = JSON.parse(text) as Record<string, unknown>;
    return {
      eventKey: typeof b.eventKey === 'string' ? b.eventKey : null,
      writtenAt: typeof b.writtenAt === 'string' ? b.writtenAt : null,
      throughSeq: typeof b.throughSeq === 'number' ? b.throughSeq : null,
      files: typeof b.files === 'number' ? b.files : null,
    };
  } catch {
    return { eventKey: null, writtenAt: null, throughSeq: null, files: null };
  }
}

/**
 * The backup under `root` that holds the most of this event's own log, or null: the one that lacks the fewest of its
 * scores, then of its other entries, then the one with the most scored matches, then the newest. Another event's
 * backup with the same key is not one. When the event's log is too damaged to tell, one with its key is given as unproven.
 * Rejects with DriveSilentError when the drive does not answer within `waitMs`.
 */
export async function fullestBackupOf(root: string, eventDir: string, eventKey: string, waitMs = 10_000): Promise<EventDeleteDetails['backup']> {
  if (!eventKey) return null;
  const until = performance.now() + waitMs;
  const file = join('logs', streamFileName(`openarena:${eventKey}`));
  const first = firstEntryId(join(eventDir, file));
  let best: { backup: NonNullable<EventDeleteDetails['backup']>; rank: Array<number | string> } | null = null;
  const there = await askOutside(root, waitMs, (ask) => ask(() => fs.readdir(root))).catch((err) => {
    if (err instanceof DriveSilentError) throw err;
    return [] as string[];
  });
  const look = (path: string): void => {
    if (first && firstEntryId(join(path, file)) !== first) return;
    const { writtenAt, eventKey: key } = backupInfo(path);
    if (!first && key !== eventKey) return;
    const { entries, matches } = logGap(eventDir, path);
    const compare = compareBackup(eventDir, path);
    const rank = [-matches.length, -entries, compare.backupScored ?? -1, writtenAt ?? ''];
    const at = best ? rank.findIndex((v, i) => v !== best!.rank[i]) : 0;
    if (!best || (at >= 0 && rank[at]! > best.rank[at]!)) best = { backup: { path, writtenAt, ...(first ? {} : { unproven: true }), compare }, rank };
  };
  for (let n = 1; n <= MAX_BACKUP_FOLDERS; n += 1) {
    const name = n === 1 ? backupFolderName(eventKey) : `${backupFolderName(eventKey)}-${n}`;
    if (there.includes(name)) await readOutside(join(root, name), until - performance.now(), () => look(join(root, name)));
  }
  return (best as { backup: NonNullable<EventDeleteDetails['backup']> } | null)?.backup ?? null;
}

/** Tries for a rename Windows refuses, while a virus scanner or Explorer has a file of the folder open. */
const MOVE_TRIES = 15;
const MOVE_AGAIN_MS = 200;

function moveFolder(from: string, to: string): void {
  for (let left = MOVE_TRIES; ; left -= 1) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      if (left <= 1 || !['EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, MOVE_AGAIN_MS);
    }
  }
}

/** Folders beside the event folder that are only there while a restore runs. The dot keeps them off the Events list. */
const besideEvent = (eventDir: string, what: 'restoring' | 'putting-back'): string => join(dirname(eventDir), `.${what}-${basename(eventDir)}`);

const isFilled = (dir: string): boolean => existsSync(dir) && readdirSync(dir).length > 0;

/** Removes a folder a restore made. One that stays is in no list and in no way: the next restore removes it. */
function clearAway(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // See above.
  }
}

/** Removes an event folder with nothing in it, so another can take its place. One with anything in it is never removed. */
function makeRoom(eventDir: string): void {
  if (existsSync(eventDir)) rmdirSync(eventDir);
}

/** Puts a folder a restore moved aside back, as a copy when Windows does not let it move. The copy too takes its place only when it is whole. False when neither works. */
function putBack(movedTo: string, eventDir: string): boolean {
  const copy = besideEvent(eventDir, 'putting-back');
  try {
    makeRoom(eventDir);
    try {
      renameSync(movedTo, eventDir);
    } catch {
      rmSync(copy, { recursive: true, force: true });
      cpSync(movedTo, copy, { recursive: true });
      moveFolder(copy, eventDir);
    }
    return true;
  } catch {
    clearAway(copy);
    // An empty folder keeps the event's place.
    mkdirSync(eventDir, { recursive: true });
    return false;
  }
}

/** The files a backup carries, with their sizes. */
function carried(dir: string): string {
  const out: string[] = [];
  const add = (path: string): void => {
    const at = join(dir, path);
    if (!existsSync(at)) return;
    const s = statSync(at);
    if (!s.isDirectory()) out.push(`${path} ${s.size}`);
    else for (const name of readdirSync(at).sort()) if (!name.endsWith('.tmp')) add(join(path, name));
  };
  for (const part of [...BACKUP_PARTS, ...BACKUP_FILES]) add(part);
  return out.join('\n');
}

/** On the disk itself, so a power cut after the restore cannot leave empty files behind. A copy of a read only file is made writable: the event writes to it. */
function flushFiles(dir: string): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const at = join(dir, e.name);
    if (e.isDirectory()) flushFiles(at);
    else {
      const { mode } = statSync(at);
      if (!(mode & 0o200)) chmodSync(at, mode | 0o200);
      const fd = openSync(at, 'r+');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
  }
}

/**
 * How far a restore is, kept on disk so the start after one that was cut off knows. `copy`: the backup is copied beside
 * the event, which is untouched. `swap`: that copy is whole and takes the event's place. `back`: it could not, and the
 * event goes back.
 */
type RestoreStep = 'copy' | 'swap' | 'back';

/** Why the copy failed. It is written beside the event, so a full disk is this computer's own. */
function copyProblem(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOSPC') return BACKUP_SAYS.diskFull;
  return code === 'EBUSY' ? BACKUP_SAYS.inUse : BACKUP_SAYS.copyFailed;
}

/**
 * Rebuilds an event folder from a backup. The backup is copied beside it first and checked, so the event folder is
 * never half of one: it is swapped by two renames at the end. A folder with anything in it is moved aside when
 * `moveAside` is set, never overwritten or deleted. After a failure, `movedTo` is where the event still is when it
 * could not be put back.
 */
export function restoreFromBackup(
  backupDir: string,
  eventDir: string,
  options: { moveAside?: boolean; now?: Date; onStep?: (step: RestoreStep, movedTo: string | null) => void } = {},
): { ok: boolean; problems: string[]; movedTo: string | null } {
  const problems = backupProblems(backupDir);
  if (problems.length > 0) return { ok: false, problems, movedTo: null };
  const filled = isFilled(eventDir);
  if (filled && !options.moveAside) return { ok: false, problems: ['This computer already has an event here. Restore into a clean event folder.'], movedTo: null };
  const aside = filled ? `${eventDir}-before-restore-${(options.now ?? new Date()).getTime()}` : null;
  const copy = besideEvent(eventDir, 'restoring');
  try {
    rmSync(copy, { recursive: true, force: true });
    mkdirSync(copy, { recursive: true });
    // First, so the folder never opens without it: a start then knows why it has less than the newest backup, and holds the next match.
    atomicWrite(join(copy, RESTORE_MARKER), `${JSON.stringify({ from: basename(backupDir), at: (options.now ?? new Date()).toISOString() })}\n`);
    for (const part of BACKUP_PARTS) copyTree(join(backupDir, part), join(copy, part));
    for (const name of BACKUP_FILES) copyFile(join(backupDir, name), join(copy, name));
    if (carried(copy) !== carried(backupDir)) throw new Error('The copy is not whole.');
    flushFiles(copy);
    options.onStep?.('swap', aside);
  } catch (e) {
    clearAway(copy);
    return { ok: false, problems: [copyProblem(e)], movedTo: null };
  }
  try {
    if (aside) moveFolder(eventDir, aside);
    else makeRoom(eventDir);
    moveFolder(copy, eventDir);
    return { ok: true, problems: [], movedTo: aside };
  } catch {
    const movedTo = giveUpSwap(eventDir, aside, options.onStep);
    return { ok: false, problems: [BACKUP_SAYS.swapFailed], movedTo };
  }
}

/** Ends a swap that did not work: the event goes back when it was moved, and only then the copy goes. The folder the event is still in when it could not, or null. */
function giveUpSwap(eventDir: string, aside: string | null, onStep: ((step: RestoreStep, movedTo: string | null) => void) | undefined): string | null {
  // Noted first: from here on the copy may be half gone, so no start may use it.
  let noted = true;
  try {
    onStep?.('back', aside);
  } catch {
    noted = false;
  }
  const moved = aside !== null && existsSync(aside) && !isFilled(eventDir);
  const back = !moved || putBack(aside, eventDir);
  if (noted || isFilled(eventDir)) clearAway(besideEvent(eventDir, 'restoring'));
  clearAway(besideEvent(eventDir, 'putting-back'));
  return back ? null : aside;
}
/** Hands the restore marker, if any, to `log`, then removes it: a stop between the two logs the restore twice, never not at all. */
export function takeRestoreMarker(eventDir: string, log: (marker: { from: string }) => void): void {
  const f = join(eventDir, RESTORE_MARKER);
  if (!existsSync(f)) return;
  const from = readJsonFile<{ from?: unknown }>(f)?.from;
  log({ from: typeof from === 'string' ? from : 'backup' });
  rmSync(f, { force: true });
}

// ---------------------------------------------------------------------------
// A restore staged for the next start
// ---------------------------------------------------------------------------

export const RESTORE_PENDING = 'restore-pending.json';
/** Written only by the clean stop after the restore button; one start reads and removes it. */
export const RESTORE_GO = 'restore-go.json';
/** The last staged restore that did not finish. */
export const RESTORE_RESULT = 'restore-result.json';

export interface StagedRestore {
  id: string;
  path: string;
  dataDir: string;
  stagedAt: string;
  label: string;
  eventKey: string | null;
  writtenAt: string | null;
  throughSeq: number | null;
  /** While it runs, and after one that was cut off: how far it is, and the name of the folder the event is moved to. */
  run?: { step: RestoreStep; movedTo: string | null };
}

function readJsonFile<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function writeRestoreGo(machineDir: string, id: string): void {
  atomicWrite(join(machineDir, RESTORE_GO), `${JSON.stringify({ id })}\n`);
}

/** The restore staged for this event folder, when this start has work to do for it. */
function dueRestore(machineDir: string, dataDir: string): { pending: Partial<StagedRestore> & { path: string }; go: boolean } | null {
  const go = readJsonFile<{ id?: unknown }>(join(machineDir, RESTORE_GO));
  const pending = readJsonFile<Partial<StagedRestore>>(join(machineDir, RESTORE_PENDING));
  if (!pending || typeof pending.path !== 'string') return null;
  if (typeof pending.dataDir === 'string' && pending.dataDir !== dataDir) return null;
  const allowed = go !== null && typeof pending.id === 'string' && go.id === pending.id;
  return allowed || pending.run ? { pending: { ...pending, path: pending.path }, go: allowed } : null;
}

const labelOf = (p: { label?: string; path: string }): string => p.label ?? basename(p.path);

/** The backup this start copies, or null: applyStagedRestore() may then take minutes, and nothing else runs meanwhile. */
export function restoreAhead(machineDir: string, dataDir: string): string | null {
  const due = dueRestore(machineDir, dataDir);
  return due ? labelOf(due.pending) : null;
}

/** Whether a restore of this event has begun and not ended. While another core holds the folder, that core runs it. */
export function restoreRuns(machineDir: string, dataDir: string): boolean {
  const pending = readJsonFile<Partial<StagedRestore>>(join(machineDir, RESTORE_PENDING));
  return pending?.dataDir === dataDir && (pending.run?.step === 'copy' || pending.run?.step === 'swap');
}

/** A restore cut off between its two renames leaves no event folder. An empty one keeps the event's place, so this start opens it and applyStagedRestore() can finish. */
export function keepRestorePlace(machineDir: string): void {
  const pending = readJsonFile<Partial<StagedRestore>>(join(machineDir, RESTORE_PENDING));
  if (pending?.run && typeof pending.dataDir === 'string' && existsSync(dirname(pending.dataDir))) mkdirSync(pending.dataDir, { recursive: true });
}

/** The folder an event is in while a restore could not put it back, or null. Its own folder is empty then, and must never open or be written to. */
export function eventAside(machineDir: string, dataDir: string): string | null {
  const pending = readJsonFile<Partial<StagedRestore>>(join(machineDir, RESTORE_PENDING));
  if (!pending?.run?.movedTo || pending.dataDir !== dataDir || isFilled(dataDir)) return null;
  const aside = join(dirname(dataDir), basename(pending.run.movedTo));
  return existsSync(aside) ? aside : null;
}

/** Two moves of one event never run at once. */
const returning = new Line();

/**
 * Moves such an event back into its own folder. Rejects while Windows does not let it, with the folder it is still in
 * as `aside`. The next start of the event ends the restore. A running core goes on meanwhile.
 */
export function returnEvent(machineDir: string, dataDir: string): Promise<void> {
  return returning.add(async () => {
    const aside = asideIn(await fs.readFile(join(machineDir, RESTORE_PENDING), 'utf8').catch(() => ''), dataDir);
    if (!aside || (await fs.readdir(dataDir).catch(() => [])).length > 0 || !(await existsLater(aside))) return;
    try {
      if (await existsLater(dataDir)) await fs.rmdir(dataDir);
      await renameLater(aside, dataDir);
    } catch (err) {
      throw Object.assign(err as Error, { aside });
    } finally {
      await makeDirLater(dataDir);
    }
  });
}

/** Where restore-pending.json (`text`) says the event of `dataDir` was moved to, or null. */
function asideIn(text: string, dataDir: string): string | null {
  try {
    const pending = JSON.parse(text) as Partial<StagedRestore> | null;
    return pending?.run?.movedTo && pending.dataDir === dataDir ? join(dirname(dataDir), basename(pending.run.movedTo)) : null;
  } catch {
    return null;
  }
}

/** What was left of a restore that was cut off: finished when its copy was whole, else the event is as it was, or goes back. */
function endCutRestore(dataDir: string, run: NonNullable<StagedRestore['run']>, onStep: (step: RestoreStep, movedTo: string | null) => void): ReturnType<typeof restoreFromBackup> {
  const copy = besideEvent(dataDir, 'restoring');
  const aside = run.movedTo === null ? null : join(dirname(dataDir), run.movedTo);
  if (run.step === 'swap') {
    const whole = existsSync(copy);
    if (!whole && existsSync(join(dataDir, RESTORE_MARKER))) return { ok: true, problems: [], movedTo: aside };
    if (whole && !isFilled(dataDir)) {
      try {
        makeRoom(dataDir);
        moveFolder(copy, dataDir);
        return { ok: true, problems: [], movedTo: aside };
      } catch {
        // The event goes back instead.
      }
    }
  }
  return { ok: false, problems: [BACKUP_SAYS.cutOff], movedTo: giveUpSwap(dataDir, aside, onStep) };
}

/**
 * Applies a restore the admin staged, at the start after the restart of the
 * restore button. Any other close, a crash restart, a supervisor kill, or an
 * older file with no id never applies, and the staged restore stays for the
 * admin to run or cancel. One that was cut off is finished or taken back. A restore
 * staged in another event folder waits for that event. Returns null when
 * nothing ran.
 */
export function applyStagedRestore(machineDir: string, dataDir: string, now = new Date()): { ok: boolean; from: string; problems: string[] } | null {
  const due = dueRestore(machineDir, dataDir);
  rmSync(join(machineDir, RESTORE_GO), { force: true });
  if (!due) return null;
  const { pending } = due;
  const pendingFile = join(machineDir, RESTORE_PENDING);
  const from = labelOf(pending);
  const note = (run?: StagedRestore['run']): void => {
    const { run: _was, ...staged } = pending;
    atomicWrite(pendingFile, `${JSON.stringify({ ...staged, ...(run ? { run } : {}) }, null, 2)}\n`);
  };
  const onStep = (step: RestoreStep, movedTo: string | null): void => note({ step, movedTo: movedTo && basename(movedTo) });
  let r: ReturnType<typeof restoreFromBackup>;
  if (pending.run) {
    r = endCutRestore(dataDir, pending.run, onStep);
    // This start only puts the event back: why the restore failed is known already.
    const known = pending.run.step === 'back' ? readJsonFile<{ problems?: unknown }>(join(machineDir, RESTORE_RESULT))?.problems : null;
    if (!r.ok && Array.isArray(known) && known.length > 0) r = { ...r, problems: known.map(String) };
  }
  else {
    onStep('copy', null);
    r = restoreFromBackup(pending.path, dataDir, { moveAside: true, now, onStep });
  }
  if (r.ok) {
    rmSync(join(machineDir, RESTORE_RESULT), { force: true });
    rmSync(pendingFile, { force: true });
    return { ok: true, from, problems: [] };
  }
  atomicWrite(join(machineDir, RESTORE_RESULT), `${JSON.stringify({ from, problems: r.problems, at: now.toISOString(), ...(r.movedTo ? { keptIn: basename(r.movedTo) } : {}) }, null, 2)}\n`);
  // An event that is still aside goes back at a later start.
  note(r.movedTo ? { step: 'back', movedTo: basename(r.movedTo) } : undefined);
  return { ok: false, from, problems: r.problems };
}
/** Stages, cancels, and starts the restore for one event folder. A staged one stays ready, also over a restart, until it ran or failed. */
export class RestoreStager {
  #ready: boolean;
  /** The restore button was pressed: the restart it asked for runs the restore. Any other close or restart leaves it staged. */
  #asked = false;
  /** Its changes, one after another. */
  readonly #line = new Line();
  /** The file as this run read or wrote it. Every heartbeat asks, and a disk that hangs must not hold it up. */
  #pending: StagedRestore | null;

  constructor(
    private readonly machineDir: string,
    private readonly dataDir: string,
  ) {
    this.#pending = readJsonFile<StagedRestore>(this.#file(RESTORE_PENDING));
    this.#ready = typeof this.#pending?.id === 'string' && !existsSync(this.#file(RESTORE_RESULT));
  }

  #file(name: string): string {
    return join(this.machineDir, name);
  }

  /** The restore staged for this event folder, if any. `armed`: the restore button runs it. */
  staged(): (StagedRestore & { armed: boolean }) | null {
    const p = this.#pending;
    if (!p || typeof p.path !== 'string' || p.dataDir !== this.dataDir) return null;
    return { ...p, armed: this.#ready };
  }

  stage(plan: { path: string; label: string; eventKey: string | null; writtenAt: string | null; throughSeq: number | null }, now = new Date()): Promise<StagedRestore & { armed: boolean }> {
    const staged: StagedRestore = { id: randomBytes(8).toString('hex'), path: plan.path, dataDir: this.dataDir, stagedAt: now.toISOString(), label: plan.label, eventKey: plan.eventKey, writtenAt: plan.writtenAt, throughSeq: plan.throughSeq };
    return this.#line.add(async () => {
      await atomicWriteLater(this.#file(RESTORE_PENDING), jsonText(staged));
      this.#pending = staged;
      await removeLater(this.#file(RESTORE_GO));
      await removeLater(this.#file(RESTORE_RESULT));
      this.#ready = true;
      this.#asked = false;
      return { ...staged, armed: true };
    });
  }

  /** Removes the staged restore, its go file, and its last failure. True when one was staged. */
  cancel(): Promise<boolean> {
    return this.#line.add(async () => {
      const had = existsSync(this.#file(RESTORE_PENDING));
      for (const name of [RESTORE_PENDING, RESTORE_GO, RESTORE_RESULT]) await removeLater(this.#file(name));
      this.#pending = null;
      this.#ready = false;
      this.#asked = false;
      return had;
    });
  }

  /** `keptIn` is the name of the folder the event is in, beside its own, when it could not be put back. */
  lastFailure(): { from: string; problems: string[]; at: string; keptIn?: string } | null {
    const r = readJsonFile<{ from?: unknown; problems?: unknown; at?: unknown; keptIn?: unknown }>(this.#file(RESTORE_RESULT));
    if (!r || typeof r.from !== 'string' || !Array.isArray(r.problems)) return null;
    return { from: r.from, problems: r.problems.filter((x): x is string => typeof x === 'string'), at: typeof r.at === 'string' ? r.at : '', ...(typeof r.keptIn === 'string' ? { keptIn: r.keptIn } : {}) };
  }

  /** Before every restart: whether it is the one of the restore button. */
  restarts(restore: boolean): void {
    this.#asked = restore;
  }

  /** Called first on close. Only a clean stop after the restore button lets the next start apply the restore. */
  onCleanClose(operator: boolean): void {
    const s = this.staged();
    if (operator && this.#asked && s?.armed) writeRestoreGo(this.machineDir, s.id);
  }
}
