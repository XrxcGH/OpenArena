/**
 * Opens the event this start is for, or the Events home. Used by the core's
 * entry point (main.ts) at the first start and at every restart inside it.
 *
 * An event that cannot open never locks staff out: the Events home opens
 * instead and says which event and folder it was. library.json still names
 * that event, so the next start tries it again. When only the disk stopped it,
 * the Events home asks for that start itself once the disk works.
 */

import { basename, join } from 'node:path';
import type { AnyEnvelope } from '@openarena/event-log';
import { initialState, says, type OpenArenaState } from '@openarena/domain';
import { BACKUP_FILES, eventAside, returnEvent } from './allinone/backup.js';
import type { CoreConfig } from './config.js';
import { CoreStartError, startCore, type RunningCore, type StartOptions } from './core.js';
import { SetupWriteError, eventInLog } from './desk/eventStore.js';
import { LOBBY_KEY, fillEvent, resolveEventFolder, type ResolvedEvent } from './desk/library.js';
import { newStart } from './desk/machine.js';
import { holdFolder } from './folder-lock.js';
import { EventFolder, readLater } from './folder.js';
import { LogWriteError, checkLogWritesLater, readStreams } from './log.js';
import { replay } from './state/reduce.js';
import { UnsavedFile } from './unsaved.js';

/** A disk that is full or refuses a file. A disk can take the first entries of a start and then no more. */
const fromDisk = (err: unknown): boolean => err instanceof LogWriteError || err instanceof SetupWriteError || ['ENOSPC', 'EPERM', 'EBUSY', 'EIO'].includes((err as NodeJS.ErrnoException)?.code ?? '');

/** Starts a core on the folder the event library names (pinned runs keep dataDir), and puts that folder in `config`. */
export async function openCore(config: CoreConfig, options: StartOptions = {}): Promise<RunningCore> {
  let opened: ResolvedEvent;
  newStart();
  try {
    opened = resolveEventFolder(config);
  } catch (err) {
    throw new CoreStartError('boot.folderNotWritable', err);
  }
  config.dataDir = opened.dataDir;
  config.eventKey = opened.eventKey;
  if (opened.settingsDir) config.settingsDir = opened.settingsDir;
  const { library, currentId, dataDir } = opened;
  try {
    return await startCore(config, { ...options, ...(library ? { library, home: opened.home, currentId } : {}) });
  } catch (err) {
    // Another program on the port or another OpenArena on the event: the Events home would not help.
    if (!library || !currentId || (err instanceof CoreStartError && ['boot.portInUse', 'boot.folderInUse', 'boot.restoreRuns'].includes(err.messageId))) throw err;
    const why = !(err instanceof CoreStartError) ? (fromDisk(err) ? 'boot.eventNotWritable' : 'boot.eventFailed') : err.messageId === 'boot.folderNotWritable' ? 'boot.eventNotWritable' : err.messageId;
    // A restore that could not put the event back left it in the folder beside its own.
    const machineDir = config.settingsDir ?? null;
    const eventDir = (machineDir && eventAside(machineDir, dataDir)) ?? dataDir;
    const event = { name: library.list().find((e) => e.id === basename(eventDir))?.name || `the event ${currentId}`, folder: eventDir };
    console.error(`${fillEvent(says(why), event)} (${String((err as Error).cause ?? err)})`);
    const left = machineDir ? stateOf(eventDir, config.eventKey, new UnsavedFile(machineDir, dataDir)) : null;
    // The key is read now: a locked log may not be readable later either.
    const stream = `openarena:${keyIn(eventDir, config.eventKey)}`;
    // On the disk that just failed: no step holds up the core's thread, so a Stop All on the Events home never waits for it.
    const check = async () => {
      const free = await holdFolder(dataDir, 0);
      if (!free) throw new Error('Another OpenArena has this event open.');
      try {
        await library.checkSave();
        if (machineDir) await returnEvent(machineDir, dataDir);
        for (const name of BACKUP_FILES) {
          await readLater(join(dataDir, name)).catch((err: NodeJS.ErrnoException) => {
            if (err.code !== 'ENOENT') throw err;
          });
        }
        await checkLogWritesLater(new EventFolder(dataDir), stream, true);
      } finally {
        await free.release();
      }
    };
    const comeBack = why === 'boot.eventNotWritable' && options.requestRestart ? { id: currentId, says: fillEvent(says('boot.eventReturns'), event), check } : null;
    library.notOpen = currentId;
    config.dataDir = library.lobbyDir();
    config.eventKey = LOBBY_KEY;
    try {
      return await startCore(config, { ...options, library, home: true, currentId: null, openFailed: { says: fillEvent(says(why), event), emergency: left?.state.alerts.emergency ?? null, stops: { id: currentId, name: event.name, state: left?.whole ? left.state : null }, comeBack } });
    } catch (second) {
      throw second instanceof CoreStartError && second.messageId === 'boot.portInUse' ? second : new CoreStartError(why, err, event);
    }
  }
}

/** The key an event's log goes by, or `setupKey` when its files name none or cannot be read. */
function keyIn(dataDir: string, setupKey: string): string {
  try {
    const folder = new EventFolder(dataDir);
    const stored = folder.readJsonSafe<{ eventKey?: string; wizardCompletedAt?: string | null }>('event.json');
    return (stored?.wizardCompletedAt && stored.eventKey) || eventInLog(folder)?.eventKey || setupKey;
  } catch {
    return setupKey;
  }
}

/** An event as far as its log and the changes kept beside the settings can be read. `whole`: the log could be read. */
function stateOf(dataDir: string, setupKey: string, unsaved: UnsavedFile): { state: OpenArenaState; whole: boolean } | null {
  let events: AnyEnvelope[] = [];
  let whole = true;
  try {
    events = readStreams(new EventFolder(dataDir), `openarena:${keyIn(dataDir, setupKey)}`);
  } catch {
    whole = false;
  }
  try {
    const have = new Set(events.map((e) => e.id));
    const kept = unsaved.read().filter((e) => !have.has(e.id));
    return { state: replay([...events, ...kept], initialState()), whole };
  } catch {
    return null;
  }
}
