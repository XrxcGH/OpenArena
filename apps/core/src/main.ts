/**
 * Core entry point. Run by the desktop app as an Electron utility process,
 * or directly with `npm run core` for development.
 *
 * Messages to the parent: {t:'ready', port, url}, {t:'heartbeat', ...},
 * {t:'fatal', says}. From the parent: {t:'stop'}.
 */

import { configFromEnv } from './config.js';
import { nextFreePort } from './ports.js';
import { CoreStartError, startCore, type RunningCore } from './core.js';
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
  const monitor = new LoopLagMonitor();
  monitor.start();
  let core: RunningCore;
  try {
    core = await startCore(config, { monitor });
  } catch (err) {
    const says = err instanceof CoreStartError ? err.message : 'The Fieldside core could not start. Make a diagnostics bundle and tell the maintainers.';
    const suggestedPort = err instanceof CoreStartError && err.messageId === 'boot.portInUse' ? await nextFreePort(config.port, config.host) : null;
    toParent({ t: 'fatal', says, ...(suggestedPort ? { suggestedPort } : {}) });
    console.error(says);
    process.exit(1);
  }

  // After boot, an uncaught error is logged and the show keeps running.
  process.on('uncaughtException', (err) => {
    console.error(`Fieldside core caught an unexpected error and kept running: ${err instanceof Error ? err.message : String(err)}`);
  });
  process.on('unhandledRejection', (reason) => {
    console.error(`Fieldside core caught an unexpected error and kept running: ${reason instanceof Error ? reason.message : String(reason)}`);
  });

  const stopBeat = startHeartbeat(toParent, monitor, () => core.state().meta.lastSeq);

  let stopping = false;
  const stop = async (reason?: string) => {
    if (stopping) return;
    stopping = true;
    stopBeat();
    monitor.stop();
    await core.close(reason);
    process.exit(0);
  };

  onParent((message) => {
    if ((message as { t?: unknown })?.t === 'stop') void stop();
  });
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());

  toParent({ t: 'ready', port: core.port, url: core.url });
  console.log(`Fieldside core ${config.version} is serving ${core.url} (stream ${core.log.stream}, seq ${core.log.lastSeq}).`);
}

void main();
