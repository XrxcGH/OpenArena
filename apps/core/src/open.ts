/**
 * Opens the event this start is for, or the Events home. Used by the core's
 * entry point (main.ts) at the first start and at every restart inside it.
 *
 * An event that cannot open never locks staff out: the Events home opens
 * instead and says which event and folder it was. library.json still names
 * that event, so the next start tries it again.
 */

import { initialState, says, type OpenArenaState } from '@openarena/domain';
import type { CoreConfig } from './config.js';
import { CoreStartError, startCore, type RunningCore, type StartOptions } from './core.js';
import { eventInLog } from './desk/eventStore.js';
import { LOBBY_KEY, fillEvent, resolveEventFolder, type ResolvedEvent } from './desk/library.js';
import { EventFolder } from './folder.js';
import { readStreams } from './log.js';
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
    library.notOpen = currentId;
    config.dataDir = library.lobbyDir();
    config.eventKey = LOBBY_KEY;
    try {
      return await startCore(config, { ...options, library, home: true, currentId: null, openFailed: { says: fillEvent(says(why), event), emergency } });
    } catch (second) {
      throw second instanceof CoreStartError && second.messageId === 'boot.portInUse' ? second : new CoreStartError(why, err, event);
    }
  }
}

/** The emergency banner an event has up, as far as its log and the changes kept beside the settings can be read. */
function bannerOf(dataDir: string, setupKey: string, machineDir: string): OpenArenaState['alerts']['emergency'] {
  try {
    const folder = new EventFolder(dataDir);
    const stored = folder.readJsonSafe<{ eventKey?: string; wizardCompletedAt?: string | null }>('event.json');
    const key = (stored?.wizardCompletedAt && stored.eventKey) || eventInLog(folder)?.eventKey || setupKey;
    const events = readStreams(folder, `openarena:${key}`);
    const have = new Set(events.map((e) => e.id));
    const kept = new UnsavedFile(machineDir, dataDir).read().filter((e) => !have.has(e.id));
    return replay([...events, ...kept], initialState()).alerts.emergency;
  } catch {
    return null;
  }
}
