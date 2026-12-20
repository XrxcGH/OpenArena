/**
 * Backup and restore. Because OpenArena is the event's only record in
 * all-in-one mode, it copies the event folder's log, snapshots, and setup
 * files (event.json and teams.json, which name the event the log belongs to)
 * to a second location the admin chose (for example a USB drive) after every
 * commit and every 5 minutes. Codes and other machine secrets live outside
 * the event folder and are never copied.
 *
 * Restore runs on a clean event folder: it copies the backup in and leaves a
 * marker, so the next core start writes `desk.backup.restored` and nothing
 * starts until the head referee confirms the next match.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { atomicWrite } from '../folder.js';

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

export interface BackupTarget {
  /** Folder chosen by the admin. Kept in the machine folder, never in the event folder or the log. */
  path: string;
  /** A label for screens and the log, such as "USB drive". */
  label: string;
}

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

export class BackupStore {
  constructor(private readonly machineDir: string) {}

  #file(): string {
    return join(this.machineDir, 'backup.json');
  }

  target(): BackupTarget | null {
    const f = this.#file();
    if (!existsSync(f)) return null;
    try {
      return JSON.parse(readFileSync(f, 'utf8')) as BackupTarget;
    } catch {
      return null;
    }
  }

  /** Sets the backup folder; returns plain problems, empty when it was set. */
  setTarget(path: unknown, label: unknown, eventDir: string): string[] {
    if (typeof path !== 'string' || path.trim().length === 0) return ['Type the backup folder, such as a folder on a USB drive.'];
    const p = path.trim();
    const l = typeof label === 'string' && label.trim() ? label.trim().slice(0, 40) : 'Backup folder';
    if (p.startsWith(eventDir)) return ['The backup must be somewhere other than the event folder, such as a USB drive.'];
    try {
      mkdirSync(p, { recursive: true });
    } catch {
      return ['OpenArena cannot create or write that folder. Check the drive is plugged in.'];
    }
    atomicWrite(this.#file(), `${JSON.stringify({ path: p, label: l }, null, 2)}\n`);
    return [];
  }

  /** Copies the event folder's log, snapshots, and setup files to the target. */
  write(eventDir: string, eventKey: string): { ok: boolean; reason: string | null; label: string; files: number } {
    const target = this.target();
    if (!target) return { ok: false, reason: 'No backup location is set.', label: 'none', files: 0 };
    try {
      const dest = join(target.path, backupFolderName(eventKey));
      let files = 0;
      for (const part of BACKUP_PARTS) files += copyTree(join(eventDir, part), join(dest, part));
      mkdirSync(dest, { recursive: true });
      for (const name of BACKUP_FILES) files += copyFile(join(eventDir, name), join(dest, name));
      atomicWrite(join(dest, 'backup.json'), `${JSON.stringify({ eventKey, writtenAt: new Date().toISOString(), files }, null, 2)}\n`);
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

/**
 * Rebuilds an event folder from a backup. The target must have no event log
 * yet (a clean machine or a fresh folder); an existing folder is moved aside
 * first when `moveAside` is set, never overwritten.
 */
export function restoreFromBackup(backupDir: string, eventDir: string, options: { moveAside?: boolean; now?: Date } = {}): { ok: boolean; problems: string[]; movedTo: string | null } {
  const problems = backupProblems(backupDir);
  if (problems.length > 0) return { ok: false, problems, movedTo: null };
  let movedTo: string | null = null;
  const logs = join(eventDir, 'logs');
  if (existsSync(logs) && readdirSync(logs).some((n) => n.endsWith('.ndjson'))) {
    if (!options.moveAside) return { ok: false, problems: ['This computer already has an event log here. Restore into a clean event folder.'], movedTo: null };
    movedTo = `${eventDir}-before-restore-${(options.now ?? new Date()).getTime()}`;
    renameSync(eventDir, movedTo);
  }
  mkdirSync(eventDir, { recursive: true });
  for (const part of BACKUP_PARTS) {
    rmSync(join(eventDir, part), { recursive: true, force: true });
    copyTree(join(backupDir, part), join(eventDir, part));
  }
  for (const name of BACKUP_FILES) {
    rmSync(join(eventDir, name), { force: true });
    copyFile(join(backupDir, name), join(eventDir, name));
  }
  atomicWrite(join(eventDir, RESTORE_MARKER), `${JSON.stringify({ from: basename(backupDir), at: (options.now ?? new Date()).toISOString() })}\n`);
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
