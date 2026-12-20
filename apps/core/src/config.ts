import { resolve } from 'node:path';
import { DEFAULT_PORT } from '@fieldside/domain';

declare const __FIELDSIDE_VERSION__: string | undefined;

/** The version baked in at build time; "dev" when run from source. */
export const FIELDSIDE_VERSION = typeof __FIELDSIDE_VERSION__ === 'string' ? __FIELDSIDE_VERSION__ : 'dev';

export interface CoreConfig {
  /** The event folder root (event.json, logs/, snapshots/, audit/, exports/). */
  dataDir: string;
  /** Built web surfaces (front page, display, and the rest). Null serves none. */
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
  version: string;
  /** Machine-only files (role code hashes, the backup location). Never inside the event folder. Defaults to "<dataDir>-machine". */
  machineDir?: string;
}

/** Reads the core's settings from the environment the desktop app passes. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): CoreConfig {
  const port = env.FIELDSIDE_PORT ? Number.parseInt(env.FIELDSIDE_PORT, 10) : DEFAULT_PORT;
  return {
    dataDir: resolve(env.FIELDSIDE_DATA_DIR ?? 'fieldside-data'),
    surfacesDir: env.FIELDSIDE_SURFACES_DIR ? resolve(env.FIELDSIDE_SURFACES_DIR) : null,
    uiDir: env.FIELDSIDE_UI_DIR ? resolve(env.FIELDSIDE_UI_DIR) : null,
    host: env.FIELDSIDE_HOST ?? '127.0.0.1',
    port: Number.isFinite(port) ? port : DEFAULT_PORT,
    eventKey: env.FIELDSIDE_EVENT_KEY ?? 'unconfigured',
    program: env.FIELDSIDE_PROGRAM ?? 'ftc',
    version: FIELDSIDE_VERSION,
    ...(env.FIELDSIDE_MACHINE_DIR ? { machineDir: resolve(env.FIELDSIDE_MACHINE_DIR) } : {}),
  };
}
