/**
 * Opens the event this start is for, or the Events home. Used by the core's
 * entry point (main.ts) at the first start and at every restart inside it.
 *
 * An event that cannot open never locks staff out: the Events home opens
 * instead and says which event and folder it was. library.json still names
 * that event, so the next start tries it again. When only the disk stopped it,
 * the Events home asks for that start itself once the disk works.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AnyEnvelope } from '@openarena/event-log';
import { initialState, says, type OpenArenaState } from '@openarena/domain';
import { BACKUP_FILES } from './allinone/backup.js';
import type { CoreConfig } from './config.js';
import { CoreStartError, fillEvent, startCore, type RunningCore, type StartOptions } from './core.js';
import { eventInLog } from './desk/eventStore.js';
import { LOBBY_KEY, resolveEventFolder, type ResolvedEvent } from './desk/library.js';
import { holdFolder } from './folder-lock.js';
import { EventFolder } from './folder.js';
import { checkLogWrites, readStreams } from './log.js';
import { replay } from './state/reduce.js';
import { UnsavedFile } from './unsaved.js';

/** Starts a core on the folder the event library names (pinned runs keep dataDir), and puts that folder in `config`. */
export async function openCore(config: CoreConfig, options: StartOptions = {}): Promise<RunningCore> {
  let opened: ResolvedEvent;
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
    if (!library || !currentId || (err instanceof CoreStartError && ['boot.portInUse', 'boot.folderInUse'].includes(err.messageId))) throw err;
    const why = !(err instanceof CoreStartError) ? 'boot.eventFailed' : err.messageId === 'boot.folderNotWritable' ? 'boot.eventNotWritable' : err.messageId;
    const event = { name: library.list().find((e) => e.id === currentId)?.name || `the event ${currentId}`, folder: dataDir };
    console.error(`${fillEvent(says(why), event)} (${String((err as Error).cause ?? err)})`);
    const emergency = config.settingsDir ? bannerOf(dataDir, config.eventKey, config.settingsDir) : null;
    // The key is read now: a locked log may not be readable later either.
    const stream = `openarena:${keyIn(dataDir, config.eventKey)}`;
    const check = async () => {
      const free = await holdFolder(dataDir, 0);
      if (!free) throw new Error('Another OpenArena has this event open.');
      try {
        library.checkSave();
        for (const name of BACKUP_FILES) if (existsSync(join(dataDir, name))) readFileSync(join(dataDir, name));
        checkLogWrites(new EventFolder(dataDir), stream, true);
      } finally {
        await free.release();
      }
    };
    const comeBack = why === 'boot.eventNotWritable' && options.requestRestart ? { id: currentId, says: fillEvent(says('boot.eventReturns'), event), check } : null;
    library.notOpen = currentId;
    config.dataDir = library.lobbyDir();
    config.eventKey = LOBBY_KEY;
    try {
      return await startCore(config, { ...options, library, home: true, currentId: null, openFailed: { says: fillEvent(says(why), event), emergency, comeBack } });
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

/** An event's log, or nothing when it cannot be read: a banner kept beside the settings still counts then. */
function eventsIn(dataDir: string, setupKey: string): AnyEnvelope[] {
  try {
    return readStreams(new EventFolder(dataDir), `openarena:${keyIn(dataDir, setupKey)}`);
  } catch {
    return [];
  }
}

/** The emergency banner an event has up, as far as its log and the changes kept beside the settings can be read. */
function bannerOf(dataDir: string, setupKey: string, machineDir: string): OpenArenaState['alerts']['emergency'] {
  try {
    const events = eventsIn(dataDir, setupKey);
    const have = new Set(events.map((e) => e.id));
    const kept = new UnsavedFile(machineDir, dataDir).read().filter((e) => !have.has(e.id));
    return replay([...events, ...kept], initialState()).alerts.emergency;
  } catch {
    return null;
  }
}
