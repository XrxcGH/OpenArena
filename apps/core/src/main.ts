/**
 * Core entry point. Run by the desktop app as an Electron utility process,
 * or directly with `npm run core` for development.
 *
 * Messages to the parent: {t:'ready', port, url, dataDir}, {t:'heartbeat', ...},
 * {t:'fatal', says, retry?} (retry: only the disk stopped it, so a later start may work), {t:'restart'} (stop this core and start it again),
 * {t:'restoring', from} (this start copies a backup and sends nothing until {t:'restored'}, however long it takes).
 * From the parent: {t:'stop'}, or {t:'stop', update:'auto'|'asked'} before an update of OpenArena: the core answers
 * {t:'updateRefused', says, running} and goes on, or backs up the event, answers {t:'updateReady'}, and stops. With no parent, or one that does not answer,
 * the core restarts inside this process.
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { says as sayLine } from '@openarena/domain';
import { configFromEnv } from './config.js';
import { DEMO_EVENT_KEY, runDemo } from './demo.js';
import { nextFreePort } from './ports.js';
import { CoreStartError, type RunningCore } from './core.js';
import { openCore } from './open.js';
import { LoopLagMonitor, endsWithin, runningMatches, startHeartbeat } from './watchdog.js';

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

/** How long a parent has to answer {t:'restart'} with {t:'stop'}. */
const PARENT_RESTART_MS = 3000;
const RESTORE_NOTICE_MS = 200;
/** How long a core has to close. After that the process ends, which lets go of the port and the event folder. */
const CLOSE_MS = 15_000;

async function main(): Promise<void> {
  const config = configFromEnv();
  // The demo runs in its own fresh folder, so it never opens a real event or this computer's real admin code.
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
  let restartCore: () => void = () => undefined;
  const restoring = async (from: string | null): Promise<void> => {
    toParent(from === null ? { t: 'restored' } : { t: 'restoring', from });
    if (from === null) return;
    console.log(`OpenArena is restoring the event from ${from}. This can take several minutes.`);
    // The message has to be out before the copy keeps this process busy.
    await sleep(RESTORE_NOTICE_MS);
  };
  const open = (): Promise<RunningCore> => openCore(config, { monitor, requestRestart: () => restartCore(), demo, restoring });
  const failed = async (err: unknown): Promise<never> => {
    const says = err instanceof CoreStartError ? err.message : sayLine('boot.coreFailed');
    const suggestedPort = err instanceof CoreStartError && err.messageId === 'boot.portInUse' ? await nextFreePort(config.port, config.host) : null;
    const retry = err instanceof CoreStartError && (err.messageId === 'boot.folderNotWritable' || err.messageId === 'boot.eventNotWritable');
    toParent({ t: 'fatal', says, ...(suggestedPort ? { suggestedPort } : {}), ...(retry ? { retry } : {}) });
    console.error(says);
    return process.exit(1);
  };
  try {
    core = await open();
  } catch (err) {
    return failed(err);
  }

  // After boot, an uncaught error is logged and the show keeps running.
  process.on('uncaughtException', (err) => {
    console.error(`OpenArena core caught an unexpected error and kept running: ${err instanceof Error ? err.message : String(err)}`);
  });
  process.on('unhandledRejection', (reason) => {
    console.error(`OpenArena core caught an unexpected error and kept running: ${reason instanceof Error ? reason.message : String(reason)}`);
  });

  const stopBeat = startHeartbeat(toParent, monitor, () => core.state().meta.lastSeq, () => core.restartLoses(), () => runningMatches(core.state()), 1000, () => core.updateHold());

  const announce = () => {
    toParent({ t: 'ready', port: core.port, url: core.url, dataDir: config.dataDir });
    console.log(`OpenArena core ${config.version} is serving ${core.url} (stream ${core.log.stream}, seq ${core.log.lastSeq}).`);
  };

  let stopping = false;
  let restarting: Promise<void> | null = null;
  // operator: a stop the operator chose (quit, or restart from here). Only such a stop lets the restore button's restore run at the next start.
  // SIGTERM is the system's or a supervisor's stop, so it never applies one.
  const stop = async (reason?: string, operator = false) => {
    if (stopping) return;
    stopping = true;
    await restarting;
    stopBeat();
    monitor.stop();
    await closeCore(reason, operator);
    process.exit(0);
  };

  const closeCore = async (reason?: string, operator = false) => {
    if (await endsWithin(core.close(reason, { operator }), CLOSE_MS)) return;
    const says = sayLine('core.closeStuck');
    toParent({ t: 'fatal', says });
    console.error(says);
    process.exit(1);
  };

  const restartHere = async () => {
    await closeCore(undefined, true);
    // The demo keeps its own folder; any other run reads its settings again, as a new process would.
    if (!demo) Object.assign(config, configFromEnv());
    try {
      core = await open();
    } catch (err) {
      return failed(err);
    }
    announce();
  };
  restartCore = () => {
    const here = () => {
      if (stopping || restarting) return;
      restarting = restartHere().finally(() => {
        restarting = null;
      });
    };
    if (!parentPort && !process.send) return here();
    toParent({ t: 'restart' });
    setTimeout(here, PARENT_RESTART_MS).unref();
  };

  /** Backs up and checks, then answers. The last check and the stop are one step, so no match is loaded in between. */
  const stopForUpdate = async (asked: boolean) => {
    const refused = (says: string) => toParent({ t: 'updateRefused', says, running: runningMatches(core.state()) });
    if (restarting) return refused(sayLine('core.restarting'));
    const from = core;
    const says = await from.prepareUpdate(asked).catch(() => sayLine('update.noBackup'));
    if (stopping) return;
    if (says !== null || restarting || core !== from) return refused(says ?? sayLine('core.restarting'));
    toParent({ t: 'updateReady' });
    await stop(undefined, true);
  };

  onParent((message) => {
    const m = message as { t?: unknown; update?: unknown } | null;
    if (m?.t !== 'stop') return;
    void (m.update === 'auto' || m.update === 'asked' ? stopForUpdate(m.update === 'asked') : stop(undefined, true));
  });
  process.on('SIGINT', () => void stop(undefined, true));
  process.on('SIGTERM', () => void stop());

  if (demo) {
    try {
      // `npm run demo -- --play-all` plays every qualification first, so alliance selection can start at once.
      const d = await runDemo(core, process.env.OPENARENA_DEMO_PLAY === 'all' ? { playMatches: Number.MAX_SAFE_INTEGER } : {});
      console.log(`Demo scrimmage ready: ${d.teams.length} fictional teams, ${d.matchKeys.length} matches, ${d.played.length} already played.`);
      console.log(`Admin code for this demo run only, for every device: ${d.adminCode}`);
    } catch (err) {
      console.error(`Demo setup stopped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  announce();
}

void main();
