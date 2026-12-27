import { resolve } from 'node:path';
import { DEFAULT_PORT } from '@openarena/domain';

declare const __OPENARENA_VERSION__: string | undefined;

/** The version baked in at build time; "dev" when run from source. */
export const OPENARENA_VERSION = typeof __OPENARENA_VERSION__ === 'string' ? __OPENARENA_VERSION__ : 'dev';

export interface CoreConfig {
  /** The event folder root (event.json, logs/, snapshots/, audit/, exports/). */
  dataDir: string;
  /** Built web surfaces. Null serves none. */
  surfacesDir: string | null;
  /** Built operator UI. Null serves none. */
  uiDir: string | null;
  /** Interface to bind. Loopback until the operator picks a network in the wizard. */
  host: string;
  /** 0 picks any free port (tests). */
  port: number;
  /** Event key for the default stream until an event is set up. */
  eventKey: string;
  program: string;
  /** Built-in season pack to use; absent picks the program's first built-in pack. */
  packId?: string | null;
  version: string;
  /** Machine settings folder (network, codes, TLS); outside every event folder. Defaults beside the data folder. */
  settingsDir?: string;
  /** Serve the LAN endpoints from machine settings. Off in most tests. */
  lan?: boolean;
  /** True when the port came from the environment, so it overrides machine settings. */
  portExplicit?: boolean;
  /** Save an explicit port to machine settings (the operator chose it after a port conflict). */
  savePort?: boolean;
  /** Core restarts the desktop app made in the last 10 minutes. */
  restarts?: number;
  /** The folder that holds one folder per event (the Events home lists them). Absent: one pinned folder. */
  eventsDir?: string;
  /** True when this run opens dataDir only and cannot switch events (OPENARENA_DATA_DIR, tests, the demo). */
  pinned?: boolean;
  /** A made-up event of the simulator (simulation.ts): it stays in its own folder and on this computer. */
  simulation?: boolean;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): CoreConfig {
  const simulation = env.OPENARENA_SIMULATION === '1';
  const port = env.OPENARENA_PORT ? Number.parseInt(env.OPENARENA_PORT, 10) : DEFAULT_PORT;
  return {
    dataDir: resolve(env.OPENARENA_DATA_DIR ?? 'openarena-data'),
    surfacesDir: env.OPENARENA_SURFACES_DIR ? resolve(env.OPENARENA_SURFACES_DIR) : null,
    uiDir: env.OPENARENA_UI_DIR ? resolve(env.OPENARENA_UI_DIR) : null,
    host: (simulation ? null : env.OPENARENA_HOST) ?? '127.0.0.1',
    port: Number.isFinite(port) ? port : DEFAULT_PORT,
    eventKey: env.OPENARENA_EVENT_KEY ?? 'unconfigured',
    program: env.OPENARENA_PROGRAM ?? 'ftc',
    packId: env.OPENARENA_PACK_ID ?? null,
    version: OPENARENA_VERSION,
    ...(env.OPENARENA_SETTINGS_DIR ? { settingsDir: resolve(env.OPENARENA_SETTINGS_DIR) } : {}),
    lan: env.OPENARENA_LAN !== '0',
    portExplicit: Boolean(env.OPENARENA_PORT),
    savePort: env.OPENARENA_PORT_SAVE === '1',
    ...(env.OPENARENA_RESTARTS ? { restarts: Number.parseInt(env.OPENARENA_RESTARTS, 10) || 0 } : {}),
    ...(env.OPENARENA_EVENTS_DIR ? { eventsDir: resolve(env.OPENARENA_EVENTS_DIR) } : {}),
    pinned: simulation || Boolean(env.OPENARENA_DATA_DIR) || !env.OPENARENA_EVENTS_DIR,
    ...(simulation ? { simulation } : {}),
  };
}
