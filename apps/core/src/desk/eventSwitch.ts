/** Opening, making, closing, and deleting events from a running core. */

import { join } from 'node:path';
import { says, type EventDeleteDetails, type EventLibraryInfo, type EventSummary, type OpenArenaState } from '@openarena/domain';
import { DriveSilentError } from '../outside.js';
import { RestoreStager, fullestBackupOf, isInside, returnEvent, type BackupStore } from '../allinone/backup.js';
import type { Engine } from '../allinone/engine.js';
import type { EventBus } from '../bus.js';
import { EventFolder, removeLater } from '../folder.js';
import { holdFolder, type FolderHold } from '../folder-lock.js';
import { checkLogWritesLater } from '../log.js';
import type { RobotService } from '../robot.js';
import { UnsavedFile } from '../unsaved.js';
import type { AccessStore } from './access.js';
import { EventLibrary, LIBRARY_SAYS, LOBBY_KEY, fillEvent } from './library.js';

/** Where a switch goes: another event, a new event, or the Events home. */
export type SwitchTarget = { kind: 'open'; id: string } | { kind: 'new' } | { kind: 'home' };

type Refusal = { ok: false; status: number; says: string };

export type SwitchOutcome =
  | { ok: true; restartNeeded: true; robotStop: 'none' | 'confirmed' | 'unconfirmed'; matchesAborted: string[]; sessionsEnded: number; id: string | null; backupMissing?: string }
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
  /** An emergency kept this event open after another one was chosen, and its banner is still up. */
  calledOff(): boolean;
  /**
   * Closes this event before another opens (or the Events home): every check first, so a switch that fails
   * changes nothing. Then Stop All, a backup, desk.event.closed, the library, and every other session ended.
   * The caller restarts the core to open the next one.
   */
  switchTo(next: SwitchTarget, byRole: string, keepToken?: string): Promise<SwitchOutcome>;
  /** What deleting a listed event would lose, and its newest backup. Null when it is not listed. */
  deleteDetails(id: string): Promise<EventDeleteDetails | null>;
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
  folder: EventFolder;
  bus: EventBus;
  /** When a backup was last restored into this event, or null. */
  restoredAt: string | null;
  /** This start's event could not open, so this is the Events home: what to say now. */
  openFailed: () => string | null;
  state: () => OpenArenaState;
  robot: RobotService;
  access: AccessStore;
  engine: Engine;
  backups: BackupStore;
  backupNow: () => Promise<{ ok: boolean; reason: string | null } | null>;
  /** Resolves once all that is logged is on the disk; rejects when the disk refused it. */
  saved: () => Promise<void>;
  /** Restarts the core by itself when the page that chose the event does not. */
  restartSoon: () => void;
  cancelRestart: () => void;
  /** True once the core is closing. */
  closed: () => boolean;
  /** An event was deleted. */
  deleted: (id: string) => void;
}

const no = (says: string, status = 409): Refusal => ({ ok: false, status, says });

export interface EventSwitch extends DeskEvents {
  /** Another event was chosen, and this one is closing. */
  switching(): boolean;
  /** An emergency ended the switch, and library.json still has to name this event again. */
  undoPending(): boolean;
  /** Tries that again. */
  retryUndo(): void;
  /** Resolves once the try that runs now, if any, is over. */
  undone(): Promise<void>;
}

export function createEventSwitch(deps: EventSwitchDeps): EventSwitch {
  const { library, home, currentId, eventKey, robot, access, engine, backups } = deps;
  const pinnedSays = deps.demo ? LIBRARY_SAYS.demo : LIBRARY_SAYS.pinned;
  // Read once at start: whether any event on this computer has finished setup.
  const firstEvent = library ? library.firstEvent() : false;
  // Read again only after a delete: it looks into both folders.
  let keptCopy = library?.keptCopy(currentId, deps.restoredAt) ?? null;
  let switching = false;
  /** The switch that waits for the restart, with the folder it made. Null: none does. */
  let chosen: { made: string | null } | null = null;
  let undoSwitch = false;
  let calledOff = false;
  let undoing: Promise<void> | null = null;
  /** The delete that runs now. A switch waits for it: it may be of the event the switch goes to. */
  let deleting: Promise<unknown> | null = null;

  const callOffSwitch = () => {
    // Standing in for an event that did not open, the Events home stays too: the next start would try that event again, without this banner.
    if (!library || !(chosen || deps.openFailed() !== null)) return;
    if (chosen) calledOff = true;
    deps.cancelRestart();
    undoSwitch = true;
    undoing ??= (async () => {
      try {
        await library.setCurrent(currentId, null);
      } catch {
        return; // Tried again with the save timer and at the close.
      }
      undoSwitch = false;
      const made = chosen?.made;
      chosen = null;
      switching = false;
      if (made) await library.discard(made);
    })().finally(() => (undoing = null));
  };
  // An emergency is never refused and never left behind: this event stays open, with its banner up.
  deps.bus.subscribe((ev) => {
    if (ev.type === 'emergency.raised') callOffSwitch();
  });

  const switchTo = async (next: SwitchTarget, byRole: string, keepToken?: string): Promise<SwitchOutcome> => {
    if (!library) return no(pinnedSays);
    const notNow = (): Refusal | null => {
      if (switching) return no(LIBRARY_SAYS.switching);
      if (deps.state().alerts.emergency) return no(LIBRARY_SAYS.emergency);
      if (next.kind === 'home' && home) return no(LIBRARY_SAYS.alreadyHome);
      return robot.benchRunning() ? no(LIBRARY_SAYS.benchRunning) : null;
    };
    if (deleting) await deleting.catch(() => undefined);
    const first = notNow();
    if (first) return first;
    if (next.kind === 'open' && library.dirOf(next.id)) {
      const dir = join(library.root, next.id);
      try {
        await returnEvent(deps.machineDir, dir);
      } catch (err) {
        const { aside } = err as { aside?: string };
        return no(fillEvent(says('events.cannotWrite'), { name: library.list().find((e) => aside && e.path === aside)?.name || `the event ${next.id}`, folder: aside ?? dir }));
      }
      // Asked again, since the core went on meanwhile. From here to `switching = true` nothing waits.
      while (deleting) await deleting.catch(() => undefined);
      const since = notNow();
      if (since) return since;
    }
    const target = next.kind === 'open' ? library.list().find((e) => e.id === next.id) : undefined;
    if (next.kind === 'open') {
      if (next.id === currentId) return no(LIBRARY_SAYS.current);
      if (!target) return no(LIBRARY_SAYS.unknown, 404);
      if (target.status === 'damaged' && !target.repairable) return no(LIBRARY_SAYS.damaged);
      if (target.keyClash) return no(LIBRARY_SAYS.duplicateKey(target.eventKey));
    }
    let made: string | null = null;
    const stay = async (text: string, status = 409): Promise<Refusal> => {
      if (made) await library.discard(made);
      switching = false;
      return no(text, status);
    };
    switching = true;
    try {
      try {
        await library.checkSave();
      } catch {
        return stay(says('setup.notSaved'), 500);
      }
      if (!home) {
        try {
          await checkLogWritesLater(deps.folder, `openarena:${eventKey}`);
        } catch {
          return stay(says('events.staysOpen'), 500);
        }
      }
      if (next.kind === 'open') {
        const dir = join(library.root, next.id);
        const free = await holdFolder(dir, 0);
        if (!free) return stay(LIBRARY_SAYS.inUse);
        // A folder a restore moved aside has its event's key. Two of one key are never open at once, not even in two OpenArenas.
        for (const e of library.list().filter((o) => target?.eventKey && o.eventKey === target.eventKey && o.id !== next.id && o.id !== currentId)) {
          const other = await holdFolder(e.path, 0);
          if (!other) {
            await free.release();
            return stay(LIBRARY_SAYS.inUse);
          }
          await other.release();
        }
        try {
          await checkLogWritesLater(new EventFolder(dir), `openarena:${target?.status === 'ready' || target?.repairable ? target.eventKey : 'unconfigured'}`);
        } catch {
          return stay(fillEvent(says('events.cannotWrite'), { name: target?.name || `the event ${next.id}`, folder: dir }));
        } finally {
          await free.release();
        }
      } else if (next.kind === 'new') {
        try {
          made = await library.create();
          await checkLogWritesLater(new EventFolder(join(library.root, made)), 'openarena:unconfigured');
        } catch {
          return stay(LIBRARY_SAYS.cannotMake, 500);
        }
      } else {
        try {
          await checkLogWritesLater(new EventFolder(library.lobbyDir()), `openarena:${LOBBY_KEY}`);
        } catch {
          return stay(fillEvent(says('events.cannotWrite'), { name: 'the Events list', folder: library.lobbyDir() }), 500);
        }
      }
      const { robotStop, matchesAborted } = await robot.stopForClose({ abortMatches: true, actor: { roles: ['admin'], label: byRole }, reason: 'The event was closed.' });
      // A failed backup is logged by backupNow when it can be; the close goes on, and its answer says so.
      const backup = await deps.backupNow().catch(() => ({ ok: false, reason: null }));
      // One may have gone up while the robot stopped.
      if (deps.state().alerts.emergency) return stay(LIBRARY_SAYS.emergency);
      engine.stopMakingSchedule();
      const id = next.kind === 'open' ? next.id : made;
      const sessionsEnded = access.countExcept(keepToken);
      if (!home) engine.writeDesk('desk.event.closed', { next: next.kind, byRole, robotStop, matchesAborted, sessionsEnded }, byRole);
      await deps.saved();
      await undoing;
      if (deps.state().alerts.emergency) return stay(LIBRARY_SAYS.emergency);
      // From here on an emergency takes the choice back.
      chosen = { made };
      undoSwitch = false;
      calledOff = false;
      try {
        await library.setCurrent(id, id ? { fromEventKey: home ? null : eventKey, byRole } : null);
      } catch (err) {
        chosen = null;
        throw err;
      }
      if (chosen === null || undoSwitch) {
        await undoing;
        calledOff = false;
        return no(LIBRARY_SAYS.emergency);
      }
      try {
        access.endAllExcept(keepToken);
      } catch {
        // They are ended here. The switch is saved, so it goes on.
      }
      // A page that closed or lost its connection must not leave this half done. An unconfirmed STOP waits for a person to look at the robot.
      if (robotStop !== 'unconfirmed') deps.restartSoon();
      return { ok: true, restartNeeded: true, robotStop, matchesAborted, sessionsEnded, id, ...(backup && !backup.ok ? { backupMissing: says('events.closedNoBackup') } : {}) };
    } catch (err) {
      await stay('');
      throw err;
    }
  };

  const deleteEvent = async (id: string, byRole: string): Promise<DeleteDone> => {
    if (deleting) await deleting.catch(() => undefined);
    const going = deleteNow(id, byRole);
    deleting = going;
    return going.finally(() => {
      if (deleting === going) deleting = null;
    });
  };
  const deleteNow = async (id: string, byRole: string): Promise<DeleteDone> => {
    if (!library) return no(pinnedSays);
    if (switching || deps.closed()) return no(LIBRARY_SAYS.switching);
    if (id === currentId) return no(LIBRARY_SAYS.deleteOpen);
    const folders = library.foldersOf(id) ?? [];
    const dir = folders[0] ?? null;
    const backupFolder = backups.target()?.path;
    if (backupFolder && folders.some((f) => isInside(backupFolder, f))) return no(LIBRARY_SAYS.deleteHoldsBackups);
    const holds: FolderHold[] = [];
    let r: Awaited<ReturnType<EventLibrary['delete']>>;
    try {
      for (const f of folders) {
        const free = await holdFolder(f, 0);
        if (!free) return no(LIBRARY_SAYS.inUse);
        holds.push(free);
      }
      // The locks took a moment, and a switch may have started in it.
      if (switching || deps.closed()) return no(LIBRARY_SAYS.switching);
      r = await library.delete(id);
    } finally {
      for (const h of holds) await h.release();
    }
    if (!r.ok) return r;
    deps.deleted(id);
    keptCopy = library.keptCopy(currentId, deps.restoredAt);
    // A later event can get the same folder name; nothing kept for this one is for it.
    for (const f of folders) await removeLater(new UnsavedFile(deps.machineDir, f).file).catch(() => undefined);
    let logged = true;
    try {
      engine.writeDesk('desk.event.deleted', { eventKey: r.eventKey, copies: r.copies, byRole }, byRole);
      await deps.saved();
    } catch {
      logged = false;
    }
    try {
      // A later event can get the same folder name, and a restore staged for this one must not wait for it.
      const staged = dir ? new RestoreStager(deps.machineDir, dir) : null;
      if (staged?.staged()) await staged.cancel();
    } catch {
      // The restore stays staged for a folder that is gone; it never runs without a restart from there.
    }
    return { ok: true, cleared: await library.clearDeleted(r.aside), logged };
  };

  return {
    home,
    info: () =>
      library
        ? { enabled: true, pinnedSays: null, home, root: library.root, backupFolder: backups.target()?.path ?? null, currentId, keptCopy, recent: library.recent(), restartPending: switching, switchCalledOff: calledOff, firstEvent, openFailed: deps.openFailed() }
        : { enabled: false, pinnedSays, home: false, root: null, currentId: null, recent: [], restartPending: false, firstEvent: false },
    list: () => library?.list() ?? [],
    keyTakenByOther: (key) => library?.keyTaken(key, currentId) ?? false,
    calledOff: () => calledOff && deps.state().alerts.emergency !== null,
    switchTo,
    deleteDetails: async (id) => {
      const folders = library?.foldersOf(id);
      if (!folders) return null;
      const { eventKey: key, keyUnknown, matchesScored, lastChangedAt } = EventLibrary.contents(folders);
      const backupFolder = backups.target()?.path ?? null;
      let silent = false;
      const backup = backupFolder
        ? await fullestBackupOf(backupFolder, folders[0]!, key).catch((err) => {
            if (!(err instanceof DriveSilentError)) throw err;
            silent = true;
            return null;
          })
        : null;
      return { matchesScored, lastChangedAt, backupFolder, backup, ...(keyUnknown || silent ? { backupUnknown: true } : {}) };
    },
    deleteEvent,
    switching: () => switching,
    undoPending: () => undoSwitch,
    undone: async () => undoing ?? undefined,
    retryUndo: () => {
      if (undoSwitch) callOffSwitch();
    },
  };
}
