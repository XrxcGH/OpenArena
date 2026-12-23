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
 * Restore runs on a clean event folder: it copies the backup in and leaves a
 * marker, so the next core start writes `desk.backup.restored` and nothing
 * starts until the head referee confirms the next match. A staged restore
 * runs only after a clean stop the operator chose, never after a crash or a
 * supervisor kill. A copy that fails puts the event folder back as it was.
 */

import { randomBytes } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, posix, resolve, win32 } from 'node:path';
import { says, type EventDeleteDetails } from '@openarena/domain';
import { atomicWrite } from '../folder.js';
import { firstEntryId, streamFileName } from '../log.js';
import { compareBackup, logGap } from '../log-compare.js';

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
  onThisComputer: 'Backups go to a folder on this computer until you choose another. Choose a USB drive for a copy that survives a failed drive.',
  insideEvent: 'The backup must be somewhere other than the event folder, such as a USB drive.',
  insideLibrary: 'The backup cannot go in the folder that holds the events. Choose a USB drive or another folder.',
  staged: 'The restore is staged. It runs when you restart OpenArena from here. Nothing changes until then.',
  notArmed: 'OpenArena restarted on its own, so the staged restore did not run. Stage it again, or cancel it.',
  confirmFirst: 'Confirm the restore in the dialog first.',
  cancelled: 'The restore is cancelled. Nothing was changed.',
  noneStaged: 'No restore is staged.',
  failed: (from: string, problem: string) => `The restore from ${from} did not finish: ${problem} The event folder is as it was before.`,
  copyFailed: 'OpenArena could not copy the backup. Check that the drive is plugged in.',
  keyClash: (key: string) => `This backup is for the event ${key}, and another event on this computer uses that key. Open that event and restore it there.`,
  otherEvent: (key: string, current: string) => `This backup is for the event ${key}, not the open event ${current}.`,
  keptOther: (kept: string, used: string) => says('backup.keptOther').replace('{kept}', kept).replace('{used}', used),
  committedButFailed: (reason: string) => `Committed, but the backup failed: ${reason}`,
};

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

const logNames = (dir: string): string[] => readdirSync(dir).filter((n) => n.endsWith('.ndjson'));

function fileStamp(file: string): string {
  const s = statSync(file);
  return `${s.size}:${s.mtimeMs}`;
}

export class BackupStore {
  readonly #defaultPath: string | null;
  #kept: { backup: KeptBackup; used: string } | null = null;
  /** Backup logs this run wrote or checked, by the log they copy, with their size and time then. */
  readonly #checked = new Map<string, string>();

  /** With a default path, backups go there until the admin chooses a folder. */
  constructor(
    private readonly machineDir: string,
    opts: { defaultPath?: string | null } = {},
  ) {
    this.#defaultPath = opts.defaultPath ?? null;
  }

  #file(): string {
    return join(this.machineDir, 'backup.json');
  }

  target(): (BackupTarget & { isDefault: boolean }) | null {
    const f = this.#file();
    if (!existsSync(f)) return this.#defaultPath ? { path: this.#defaultPath, label: 'This computer', isDefault: true } : null;
    try {
      return { ...(JSON.parse(readFileSync(f, 'utf8')) as BackupTarget), isDefault: false };
    } catch {
      return null;
    }
  }

  /** Warnings about the current target: the default folder, and a folder on the event folder's drive. */
  targetWarnings(eventDir: string): string[] {
    const t = this.target();
    if (!t) return [];
    return [...(t.isDefault ? [BACKUP_SAYS.onThisComputer] : []), ...(sameDrive(t.path, eventDir) ? [BACKUP_SAYS.sameDrive] : []), ...(this.#kept ? [BACKUP_SAYS.keptOther(this.#kept.backup.name, this.#kept.used)] : [])];
  }

  /** The backup the last write left alone, if any. The one with the most log entries when there are several. */
  kept(): KeptBackup | null {
    return this.#kept?.backup ?? null;
  }

  /** Sets the backup folder; returns plain problems, empty when it was set. */
  setTarget(path: unknown, label: unknown, eventDir: string, eventsRoot: string | null = null): string[] {
    if (typeof path !== 'string' || path.trim().length === 0) return ['Type the backup folder, such as a folder on a USB drive.'];
    const p = path.trim();
    const l = typeof label === 'string' && label.trim() ? label.trim().slice(0, 40) : 'Backup folder';
    if (isInside(p, eventDir)) return [BACKUP_SAYS.insideEvent];
    if (eventsRoot && isInside(p, eventsRoot)) return [BACKUP_SAYS.insideLibrary];
    try {
      mkdirSync(p, { recursive: true });
    } catch {
      return ['OpenArena cannot create or write that folder. Check the drive is plugged in.'];
    }
    atomicWrite(this.#file(), `${JSON.stringify({ path: p, label: l }, null, 2)}\n`);
    this.#kept = null;
    return [];
  }

  /** True when every complete entry in the backup log `to` is also in the event's log `from`, at the same place. */
  #contains(from: string, to: string): boolean {
    const key = `${from}|${to}`;
    if (this.#checked.get(key) === fileStamp(to)) return true;
    const kept = readFileSync(to);
    const end = kept.lastIndexOf(0x0a) + 1;
    if (end === 0) return true;
    return existsSync(from) && readFileSync(from).subarray(0, end).equals(kept.subarray(0, end));
  }

  /** True when a backup of `eventDir` into `dest` loses nothing that is there. A log that cannot be read counts as a loss. */
  #mayReplace(eventDir: string, dest: string): boolean {
    let names: string[];
    try {
      names = logNames(join(dest, 'logs'));
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT';
    }
    try {
      return names.every((name) => this.#contains(join(eventDir, 'logs', name), join(dest, 'logs', name)));
    } catch {
      return false;
    }
  }

  /** The first folder for this event key that this event may write to, and the fullest one it had to leave alone. */
  #destination(root: string, eventDir: string, eventKey: string): { dest: string; kept: KeptBackup | null } {
    let kept: KeptBackup | null = null;
    for (let n = 1; n <= MAX_BACKUP_FOLDERS; n += 1) {
      const name = n === 1 ? backupFolderName(eventKey) : `${backupFolderName(eventKey)}-${n}`;
      const dest = join(root, name);
      if (this.#mayReplace(eventDir, dest)) return { dest, kept };
      const { files: _files, ...info } = backupInfo(dest);
      if (!kept || (info.throughSeq ?? 0) > (kept.throughSeq ?? 0)) kept = { path: dest, name, ...info };
    }
    throw new Error('Every backup folder for this event key holds another log.');
  }

  /** Copies the event folder's log, snapshots, and setup files to the target. */
  write(eventDir: string, eventKey: string, throughSeq?: number): { ok: boolean; reason: string | null; label: string; files: number } {
    const target = this.target();
    if (!target) return { ok: false, reason: 'No backup location is set.', label: 'none', files: 0 };
    try {
      if (target.isDefault) mkdirSync(target.path, { recursive: true });
      const { dest, kept } = this.#destination(target.path, eventDir, eventKey);
      this.#kept = kept ? { backup: kept, used: basename(dest) } : null;
      let files = 0;
      for (const part of BACKUP_PARTS) files += copyTree(join(eventDir, part), join(dest, part));
      mkdirSync(dest, { recursive: true });
      for (const name of BACKUP_FILES) files += copyFile(join(eventDir, name), join(dest, name));
      atomicWrite(join(dest, 'backup.json'), `${JSON.stringify({ eventKey, writtenAt: new Date().toISOString(), files, ...(throughSeq !== undefined ? { throughSeq } : {}) }, null, 2)}\n`);
      if (existsSync(join(dest, 'logs'))) {
        for (const name of logNames(join(dest, 'logs'))) this.#checked.set(`${join(eventDir, 'logs', name)}|${join(dest, 'logs', name)}`, fileStamp(join(dest, 'logs', name)));
      }
      return { ok: true, reason: null, label: target.label, files };
    } catch {
      return { ok: false, reason: 'The backup folder could not be written.', label: target.label, files: 0 };
    }
  }
}

/** Plain problems with a backup folder; empty when it can be restored from. */
export function backupProblems(backupDir: string): string[] {
  if (!existsSync(backupDir)) return ['That folder does not exist.'];
  const logs = join(backupDir, 'logs');
  if (!existsSync(logs) || !readdirSync(logs).some((n) => n.endsWith('.ndjson'))) return ['That folder has no OpenArena event log. Choose the openarena-backup folder for the event.'];
  return [];
}

/** What a backup folder's backup.json says, with nulls for what it does not. */
export function backupInfo(dir: string): { eventKey: string | null; writtenAt: string | null; throughSeq: number | null; files: number | null } {
  try {
    const b = JSON.parse(readFileSync(join(dir, 'backup.json'), 'utf8')) as Record<string, unknown>;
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
 */
export function fullestBackupOf(root: string, eventDir: string, eventKey: string): EventDeleteDetails['backup'] {
  if (!eventKey) return null;
  const file = join('logs', streamFileName(`openarena:${eventKey}`));
  const first = firstEntryId(join(eventDir, file));
  let best: { backup: NonNullable<EventDeleteDetails['backup']>; rank: Array<number | string> } | null = null;
  for (let n = 1; n <= MAX_BACKUP_FOLDERS; n += 1) {
    const path = join(root, n === 1 ? backupFolderName(eventKey) : `${backupFolderName(eventKey)}-${n}`);
    if (first && firstEntryId(join(path, file)) !== first) continue;
    const { writtenAt, eventKey: key } = backupInfo(path);
    if (!first && key !== eventKey) continue;
    const { entries, matches } = logGap(eventDir, path);
    const compare = compareBackup(eventDir, path);
    const rank = [-matches.length, -entries, compare.backupScored ?? -1, writtenAt ?? ''];
    const at = best ? rank.findIndex((v, i) => v !== best!.rank[i]) : 0;
    if (!best || (at >= 0 && rank[at]! > best.rank[at]!)) best = { backup: { path, writtenAt, ...(first ? {} : { unproven: true }), compare }, rank };
  }
  return best?.backup ?? null;
}

/** Puts a folder a restore moved aside back, as a copy when Windows does not let it move. False when neither works. */
function putBack(movedTo: string, eventDir: string): boolean {
  try {
    rmSync(eventDir, { recursive: true, force: true });
    try {
      renameSync(movedTo, eventDir);
    } catch {
      cpSync(movedTo, eventDir, { recursive: true });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Rebuilds an event folder from a backup. The target must have no event log
 * yet (a clean machine or a fresh folder); an existing folder is moved aside
 * first when `moveAside` is set, never overwritten. After a failure, `movedTo`
 * is where the event still is when it could not be put back.
 */
export function restoreFromBackup(backupDir: string, eventDir: string, options: { moveAside?: boolean; now?: Date } = {}): { ok: boolean; problems: string[]; movedTo: string | null } {
  const problems = backupProblems(backupDir);
  if (problems.length > 0) return { ok: false, problems, movedTo: null };
  let movedTo: string | null = null;
  const logs = join(eventDir, 'logs');
  const hasLog = existsSync(logs) && readdirSync(logs).some((n) => n.endsWith('.ndjson'));
  if (hasLog && !options.moveAside) return { ok: false, problems: ['This computer already has an event log here. Restore into a clean event folder.'], movedTo: null };
  const existed = existsSync(eventDir);
  // Anything already in the folder, a log or only its setup files, is moved aside so a failed copy can put it back.
  if (options.moveAside && existed && readdirSync(eventDir).length > 0) {
    movedTo = `${eventDir}-before-restore-${(options.now ?? new Date()).getTime()}`;
    renameSync(eventDir, movedTo);
  }
  try {
    mkdirSync(eventDir, { recursive: true });
    // First: a start after a restore that was cut off then knows why this folder has less than the newest backup.
    atomicWrite(join(eventDir, RESTORE_MARKER), `${JSON.stringify({ from: basename(backupDir), at: (options.now ?? new Date()).toISOString() })}\n`);
    for (const part of BACKUP_PARTS) {
      rmSync(join(eventDir, part), { recursive: true, force: true });
      copyTree(join(backupDir, part), join(eventDir, part));
    }
    for (const name of BACKUP_FILES) {
      rmSync(join(eventDir, name), { force: true });
      copyFile(join(backupDir, name), join(eventDir, name));
    }
  } catch {
    // Put the event folder back as it was. A folder that was there and not moved aside is never deleted.
    if (movedTo) {
      if (putBack(movedTo, eventDir)) movedTo = null;
    } else if (!existed) {
      rmSync(eventDir, { recursive: true, force: true });
    } else {
      rmSync(join(eventDir, RESTORE_MARKER), { force: true });
    }
    return { ok: false, problems: [BACKUP_SAYS.copyFailed], movedTo };
  }
  return { ok: true, problems: [], movedTo };
}

/** Reads and removes the restore marker, if any. */
export function takeRestoreMarker(eventDir: string): { from: string } | null {
  const f = join(eventDir, RESTORE_MARKER);
  if (!existsSync(f)) return null;
  try {
    const m = JSON.parse(readFileSync(f, 'utf8')) as { from: string };
    rmSync(f, { force: true });
    return m;
  } catch {
    rmSync(f, { force: true });
    return { from: 'backup' };
  }
}

// ---------------------------------------------------------------------------
// A restore staged for the next start
// ---------------------------------------------------------------------------

export const RESTORE_PENDING = 'restore-pending.json';
/** Written only by a clean stop the operator chose; one start reads and removes it. */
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

/**
 * Applies a restore the admin staged, at the start after a clean stop the
 * operator chose. A crash restart, a supervisor kill, or an older file with
 * no id never applies, and the staged restore stays for the admin to stage
 * again or cancel. A restore staged in another event folder waits for that
 * event. Returns null when nothing ran.
 */
export function applyStagedRestore(machineDir: string, dataDir: string, now = new Date()): { ok: boolean; from: string; problems: string[] } | null {
  const goFile = join(machineDir, RESTORE_GO);
  const go = readJsonFile<{ id?: unknown }>(goFile);
  rmSync(goFile, { force: true });
  const pendingFile = join(machineDir, RESTORE_PENDING);
  if (!existsSync(pendingFile)) return null;
  const pending = readJsonFile<Partial<StagedRestore>>(pendingFile);
  if (!pending || typeof pending.path !== 'string') return null;
  if (typeof pending.dataDir === 'string' && pending.dataDir !== dataDir) return null;
  if (!go || typeof pending.id !== 'string' || go.id !== pending.id) return null;
  const from = pending.label ?? basename(pending.path);
  let r: ReturnType<typeof restoreFromBackup>;
  try {
    r = restoreFromBackup(pending.path, dataDir, { moveAside: true, now });
  } catch {
    // A folder Windows will not move (OneDrive, Explorer, antivirus): the core starts on the old folder and says why.
    r = { ok: false, problems: [BACKUP_SAYS.copyFailed], movedTo: null };
  }
  if (r.ok) {
    rmSync(pendingFile, { force: true });
    rmSync(join(machineDir, RESTORE_RESULT), { force: true });
    return { ok: true, from, problems: [] };
  }
  atomicWrite(join(machineDir, RESTORE_RESULT), `${JSON.stringify({ from, problems: r.problems, at: now.toISOString(), ...(r.movedTo ? { keptIn: basename(r.movedTo) } : {}) }, null, 2)}\n`);
  return { ok: false, from, problems: r.problems };
}

/** Stages, cancels, and arms the restore for one event folder. Armed lasts for this run only. */
export class RestoreStager {
  #armed = false;

  constructor(
    private readonly machineDir: string,
    private readonly dataDir: string,
  ) {}

  #file(name: string): string {
    return join(this.machineDir, name);
  }

  /** The restore staged for this event folder, if any. */
  staged(): (StagedRestore & { armed: boolean }) | null {
    const p = readJsonFile<StagedRestore>(this.#file(RESTORE_PENDING));
    if (!p || typeof p.path !== 'string' || p.dataDir !== this.dataDir) return null;
    return { ...p, armed: this.#armed && typeof p.id === 'string' };
  }

  stage(plan: { path: string; label: string; eventKey: string | null; writtenAt: string | null; throughSeq: number | null }, now = new Date()): StagedRestore & { armed: boolean } {
    const staged: StagedRestore = { id: randomBytes(8).toString('hex'), path: plan.path, dataDir: this.dataDir, stagedAt: now.toISOString(), label: plan.label, eventKey: plan.eventKey, writtenAt: plan.writtenAt, throughSeq: plan.throughSeq };
    atomicWrite(this.#file(RESTORE_PENDING), `${JSON.stringify(staged, null, 2)}\n`);
    rmSync(this.#file(RESTORE_GO), { force: true });
    rmSync(this.#file(RESTORE_RESULT), { force: true });
    this.#armed = true;
    return { ...staged, armed: true };
  }

  /** Removes the staged restore, its go file, and its last failure. True when one was staged. */
  cancel(): boolean {
    const had = existsSync(this.#file(RESTORE_PENDING));
    for (const name of [RESTORE_PENDING, RESTORE_GO, RESTORE_RESULT]) rmSync(this.#file(name), { force: true });
    this.#armed = false;
    return had;
  }

  /** `keptIn` is the name of the folder the event is in, beside its own, when it could not be put back. */
  lastFailure(): { from: string; problems: string[]; at: string; keptIn?: string } | null {
    const r = readJsonFile<{ from?: unknown; problems?: unknown; at?: unknown; keptIn?: unknown }>(this.#file(RESTORE_RESULT));
    if (!r || typeof r.from !== 'string' || !Array.isArray(r.problems)) return null;
    return { from: r.from, problems: r.problems.filter((x): x is string => typeof x === 'string'), at: typeof r.at === 'string' ? r.at : '', ...(typeof r.keptIn === 'string' ? { keptIn: r.keptIn } : {}) };
  }

  /** Called first on close. Only a clean stop the operator chose, with a restore armed in this run, lets the next start apply it. */
  onCleanClose(operator: boolean): void {
    const s = this.staged();
    if (operator && this.#armed && s) writeRestoreGo(this.machineDir, s.id);
  }
}
