/** Opening, making, closing, and deleting events from a running core. */

import { join } from 'node:path';
import type { EventDeleteDetails, EventLibraryInfo, EventSummary, OpenArenaState } from '@openarena/domain';
import { RestoreStager, isInside, newestBackupOf, type BackupStore } from '../allinone/backup.js';
import type { Engine } from '../allinone/engine.js';
import { holdFolder, type FolderHold } from '../folder-lock.js';
import type { RobotService } from '../robot.js';
import { UnsavedFile } from '../unsaved.js';
import type { AccessStore } from './access.js';
import { EventLibrary, LIBRARY_SAYS } from './library.js';

/** Where a switch goes: another event, a new event, or the Events home. */
export type SwitchTarget = { kind: 'open'; id: string } | { kind: 'new' } | { kind: 'home' };

type Refusal = { ok: false; status: number; says: string };

export type SwitchOutcome =
  | { ok: true; restartNeeded: true; robotStop: 'none' | 'confirmed' | 'unconfirmed'; matchesAborted: string[]; sessionsEnded: number; id: string | null }
  | Refusal;

/** cleared: every file is gone. logged: the open event's log (or the lobby's) has a line for it. */
export type DeleteDone = { ok: true; cleared: boolean; logged: boolean } | Refusal;

/** What the desk API needs from the library and the running core. */
export interface DeskEvents {
  /** No event is open (the lobby). */
  home: boolean;
  info(): EventLibraryInfo;
  /** The full list; scans the events folder, so only GET /api/events calls it. */
  list(): EventSummary[];
  /** True when another event on this computer uses the key. */
  keyTakenByOther(eventKey: string): boolean;
  /**
   * Closes this event before another opens (or the Events home): Stop All first, a backup, every other
   * session ended, and desk.event.closed. The caller restarts the core to open the next one.
   */
  switchTo(next: SwitchTarget, byRole: string, keepToken?: string): Promise<SwitchOutcome>;
  /** What deleting a listed event would lose, and its newest backup. Null when it is not listed. */
  deleteDetails(id: string): EventDeleteDetails | null;
  /** Deletes an event that is not open. No restart. */
  deleteEvent(id: string, byRole: string): Promise<DeleteDone>;
}

export interface EventSwitchDeps {
  library: EventLibrary | null;
  demo: boolean;
  home: boolean;
  currentId: string | null;
  eventKey: string;
  machineDir: string;
  state: () => OpenArenaState;
  robot: RobotService;
  access: AccessStore;
  engine: Engine;
  backups: BackupStore;
  backupNow: () => unknown;
  /** Restarts the core by itself when the page that chose the event does not. */
  restartSoon: () => void;
  /** True once the core is closing. */
  closed: () => boolean;
}

const no = (says: string, status = 409): Refusal => ({ ok: false, status, says });

export function createEventSwitch(deps: EventSwitchDeps): DeskEvents & { switching(): boolean } {
  const { library, home, currentId, eventKey, robot, access, engine, backups } = deps;
  const pinnedSays = deps.demo ? LIBRARY_SAYS.demo : LIBRARY_SAYS.pinned;
  // Read once at start: whether any event on this computer has finished setup.
  const firstEvent = library ? library.firstEvent() : false;
  let switching = false;

  const switchTo = async (next: SwitchTarget, byRole: string, keepToken?: string): Promise<SwitchOutcome> => {
    if (!library) return no(pinnedSays);
    if (switching) return no(LIBRARY_SAYS.switching);
    if (deps.state().alerts.emergency) return no(LIBRARY_SAYS.emergency);
    if (next.kind === 'home' && home) return no(LIBRARY_SAYS.alreadyHome);
    if (robot.benchRunning()) return no(LIBRARY_SAYS.benchRunning);
    if (next.kind === 'open') {
      if (!library.dirOf(next.id)) return no(LIBRARY_SAYS.unknown, 404);
      if (next.id === currentId) return no(LIBRARY_SAYS.current);
      const target = library.list().find((e) => e.id === next.id);
      if (!target) return no(LIBRARY_SAYS.unknown, 404);
      if (target.status === 'damaged') return no(LIBRARY_SAYS.damaged);
      if (target.keyClash) return no(LIBRARY_SAYS.duplicateKey(target.eventKey));
    }
    switching = true;
    try {
      if (next.kind === 'open') {
        const free = await holdFolder(join(library.root, next.id), 0);
        if (!free) {
          switching = false;
          return no(LIBRARY_SAYS.inUse);
        }
        await free.release();
      }
      const { robotStop, matchesAborted } = await robot.stopForClose({ abortMatches: true, actor: { roles: ['admin'], label: byRole }, reason: 'The event was closed.' });
      try {
        deps.backupNow();
      } catch {
        // A failed backup is logged by backupNow when it can be; the close goes on.
      }
      let id: string | null = next.kind === 'open' ? next.id : null;
      if (next.kind === 'new') {
        try {
          id = library.create();
        } catch {
          switching = false;
          return no(LIBRARY_SAYS.cannotMake, 500);
        }
      }
      const sessionsEnded = access.endAllExcept(keepToken);
      if (!home) engine.writeDesk('desk.event.closed', { next: next.kind, byRole, robotStop, matchesAborted, sessionsEnded }, byRole);
      library.setCurrent(id, id ? { fromEventKey: home ? null : eventKey, byRole } : null);
      // A page that closed or lost its connection must not leave this half done. An unconfirmed STOP waits for a person to look at the robot.
      if (robotStop !== 'unconfirmed') deps.restartSoon();
      return { ok: true, restartNeeded: true, robotStop, matchesAborted, sessionsEnded, id };
    } catch (err) {
      switching = false;
      throw err;
    }
  };

  const deleteEvent = async (id: string, byRole: string): Promise<DeleteDone> => {
    if (!library) return no(pinnedSays);
    if (switching || deps.closed()) return no(LIBRARY_SAYS.switching);
    if (id === currentId) return no(LIBRARY_SAYS.deleteOpen);
    const folders = library.foldersOf(id) ?? [];
    const dir = folders[0] ?? null;
    const backupFolder = backups.target()?.path;
    if (backupFolder && folders.some((f) => isInside(backupFolder, f))) return no(LIBRARY_SAYS.deleteHoldsBackups);
    const holds: FolderHold[] = [];
    let r: ReturnType<EventLibrary['delete']>;
    try {
      for (const f of folders) {
        const free = await holdFolder(f, 0);
        if (!free) return no(LIBRARY_SAYS.inUse);
        holds.push(free);
      }
      // The locks took a moment, and a switch may have started in it.
      if (switching || deps.closed()) return no(LIBRARY_SAYS.switching);
      r = library.delete(id);
    } finally {
      for (const h of holds) await h.release();
    }
    if (!r.ok) return r;
    // A later event can get the same folder name; nothing kept for this one is for it.
    for (const f of folders) new UnsavedFile(deps.machineDir, f).remove();
    let logged = true;
    try {
      engine.writeDesk('desk.event.deleted', { eventKey: r.eventKey, copies: r.copies, byRole }, byRole);
    } catch {
      logged = false;
    }
    try {
      // A later event can get the same folder name, and a restore staged for this one must not wait for it.
      const staged = dir ? new RestoreStager(deps.machineDir, dir) : null;
      if (staged?.staged()) staged.cancel();
    } catch {
      // The restore stays staged for a folder that is gone; it never runs without a restart from there.
    }
    return { ok: true, cleared: await library.clearDeleted(r.aside), logged };
  };

  return {
    home,
    info: () =>
      library
        ? { enabled: true, pinnedSays: null, home, root: library.root, backupFolder: backups.target()?.path ?? null, currentId, recent: library.recent(), restartPending: switching, firstEvent }
        : { enabled: false, pinnedSays, home: false, root: null, currentId: null, recent: [], restartPending: false, firstEvent: false },
    list: () => library?.list() ?? [],
    keyTakenByOther: (key) => library?.keyTaken(key, currentId) ?? false,
    switchTo,
    deleteDetails: (id) => {
      const folders = library?.foldersOf(id);
      if (!folders) return null;
      const { eventKey: key, matchesScored, lastChangedAt } = EventLibrary.contents(folders);
      const backupFolder = backups.target()?.path ?? null;
      return { matchesScored, lastChangedAt, backupFolder, backup: backupFolder ? newestBackupOf(backupFolder, folders[0]!, key) : null };
    },
    deleteEvent,
    switching: () => switching,
  };
}
