/**
 * Core entry point. Run by the desktop app as an Electron utility process,
 * or directly with `npm run core` for development.
 *
 * Messages to the parent: {t:'ready', port, url}, {t:'heartbeat', ...},
 * {t:'fatal', says}. From the parent: {t:'stop'}.
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configFromEnv } from './config.js';
import { DEMO_EVENT_KEY, runDemo } from './demo.js';
import { nextFreePort } from './ports.js';
import { CoreStartError, startCore, type RunningCore } from './core.js';
import { resolveEventFolder, type ResolvedEvent } from './desk/library.js';
import { LoopLagMonitor, startHeartbeat } from './watchdog.js';

interface ParentPort {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (e: { data: unknown }) => void): void;
}

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;

function toParent(message: unknown): void {
  if (parentPort) parentPort.postMessage(message);
  else if (process.send) process.send(message);
}

function onParent(listener: (message: unknown) => void): void {
  if (parentPort) parentPort.on('message', (e) => listener(e.data));
  else process.on('message', listener);
}

async function main(): Promise<void> {
  const config = configFromEnv();
  // Demo mode (OPENARENA_DEMO=1): a fictional scrimmage in its own fresh folder, with its own codes.
  // It never opens a real event or this computer's real codes.
  const demo = process.env.OPENARENA_DEMO === '1';
  if (demo) {
    const dir = mkdtempSync(join(tmpdir(), 'openarena-demo-'));
    config.dataDir = join(dir, 'event');
    config.settingsDir = join(dir, 'machine');
    config.eventKey = DEMO_EVENT_KEY;
    config.program = 'ftc';
    config.pinned = true;
  }

  const monitor = new LoopLagMonitor();
  monitor.start();
  let core: RunningCore;
  try {
    // The event library picks the folder: the event library.json names, or the Events home's lobby. Pinned runs keep dataDir.
    let opened: ResolvedEvent;
    try {
      opened = resolveEventFolder(config);
    } catch (err) {
      throw new CoreStartError('boot.folderNotWritable', err);
    }
    config.dataDir = opened.dataDir;
    config.eventKey = opened.eventKey;
    if (opened.settingsDir) config.settingsDir = opened.settingsDir;
    core = await startCore(config, { monitor, ...(opened.library ? { library: opened.library, home: opened.home, currentId: opened.currentId } : {}), demo });
  } catch (err) {
    const says = err instanceof CoreStartError ? err.message : 'The OpenArena core could not start. Make a diagnostics bundle and tell the maintainers.';
    const suggestedPort = err instanceof CoreStartError && err.messageId === 'boot.portInUse' ? await nextFreePort(config.port, config.host) : null;
    toParent({ t: 'fatal', says, ...(suggestedPort ? { suggestedPort } : {}) });
    console.error(says);
    process.exit(1);
  }

  // After boot, an uncaught error is logged and the show keeps running.
  process.on('uncaughtException', (err) => {
    console.error(`OpenArena core caught an unexpected error and kept running: ${err instanceof Error ? err.message : String(err)}`);
  });
  process.on('unhandledRejection', (reason) => {
    console.error(`OpenArena core caught an unexpected error and kept running: ${reason instanceof Error ? reason.message : String(reason)}`);
  });

  const stopBeat = startHeartbeat(toParent, monitor, () => core.state().meta.lastSeq);

  let stopping = false;
  // operator: a stop the operator chose (quit, or restart from here), so a staged restore runs at the next start.
  // SIGTERM is the system's or a supervisor's stop, so it never applies one.
  const stop = async (reason?: string, operator = false) => {
    if (stopping) return;
    stopping = true;
    stopBeat();
    monitor.stop();
    await core.close(reason, { operator });
    process.exit(0);
  };

  onParent((message) => {
    if ((message as { t?: unknown })?.t === 'stop') void stop(undefined, true);
  });
  process.on('SIGINT', () => void stop(undefined, true));
  process.on('SIGTERM', () => void stop());

  if (demo) {
    try {
      // `npm run demo -- --play-all` plays every qualification first, so alliance selection can start at once.
      const d = await runDemo(core, process.env.OPENARENA_DEMO_PLAY === 'all' ? { playMatches: Number.MAX_SAFE_INTEGER } : {});
      console.log(`Demo scrimmage ready: ${d.teams.length} fictional teams, ${d.matchKeys.length} matches, ${d.played.length} already played.`);
      console.log(`Demo codes for this run only. Admin: ${d.codes.admin}  Desk: ${d.codes.desk}  Official (head referee): ${d.codes.official}  Scorer: ${d.codes.scorer}`);
    } catch (err) {
      console.error(`Demo setup stopped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  toParent({ t: 'ready', port: core.port, url: core.url });
  console.log(`OpenArena core ${config.version} is serving ${core.url} (stream ${core.log.stream}, seq ${core.log.lastSeq}).`);
}

void main();
