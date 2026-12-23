/**
 * Machine settings: kept on this computer, outside every event folder, so
 * they never travel in an event pack or a backup. Network bindings, the
 * port, experimental switches, code hashes, sessions, and the local TLS
 * authority live here.
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_PORT, defaultAppSettings, type AppSettings, type NetworkBinding } from '@openarena/domain';
import { atomicWrite } from '../folder.js';
import { SetupWriteError } from './eventStore.js';

export interface MachineSettings extends AppSettings {
  /** When an operator last changed the network settings; the core serves them after a restart. */
  networkChangedAt: string | null;
  /** Every plain browser on this computer acts as the desk, not only the OpenArena window. */
  trustBrowsersOnThisComputer: boolean;
}

/**
 * Browsers on the core computer are the desk until the desk sign-in card and
 * the desktop window header land together. The OpenArena window is the desk
 * either way.
 */
export const TRUST_BROWSERS_DEFAULT = true;

export type JsonRead<T> = { state: 'missing' } | { state: 'ok'; value: T } | { state: 'unreadable' };

export class MachineStore {
  #settings: MachineSettings;

  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.#settings = this.#read();
  }

  path(name: string): string {
    return join(this.dir, name);
  }

  /** A file that is missing is told apart from one that cannot be read or parsed. */
  readJsonResult<T>(name: string): JsonRead<T> {
    const file = this.path(name);
    if (!existsSync(file)) return { state: 'missing' };
    try {
      const value = JSON.parse(readFileSync(file, 'utf8')) as T;
      return value !== null && typeof value === 'object' ? { state: 'ok', value } : { state: 'unreadable' };
    } catch {
      return { state: 'unreadable' };
    }
  }

  readJson<T>(name: string): T | null {
    const r = this.readJsonResult<T>(name);
    return r.state === 'ok' ? r.value : null;
  }

  /** With mirror, `${name}.bak` gets the same text, so the copy always equals the last good write. */
  writeJson(name: string, value: unknown, opts: { mirror?: boolean } = {}): void {
    const text = `${JSON.stringify(value, null, 2)}\n`;
    atomicWrite(this.path(name), text);
    if (opts.mirror) atomicWrite(this.path(`${name}.bak`), text);
  }

  #read(): MachineSettings {
    const base: MachineSettings = { ...defaultAppSettings(), networkChangedAt: null, trustBrowsersOnThisComputer: TRUST_BROWSERS_DEFAULT };
    const stored = this.readJson<Partial<MachineSettings>>('settings.json');
    if (!stored) return base;
    return {
      bindings: Array.isArray(stored.bindings) && stored.bindings.length > 0 ? (stored.bindings as NetworkBinding[]) : base.bindings,
      port: typeof stored.port === 'number' ? stored.port : DEFAULT_PORT,
      experimental: { ftcRobotControlUnverified: stored.experimental?.ftcRobotControlUnverified === true },
      networkChangedAt: typeof stored.networkChangedAt === 'string' ? stored.networkChangedAt : null,
      trustBrowsersOnThisComputer: typeof stored.trustBrowsersOnThisComputer === 'boolean' ? stored.trustBrowsersOnThisComputer : TRUST_BROWSERS_DEFAULT,
    };
  }

  get settings(): MachineSettings {
    return this.#settings;
  }

  update(patch: Partial<MachineSettings>): MachineSettings {
    // The file first, as in EventStore: a change the disk refuses is not in force either.
    const next = { ...this.#settings, ...patch };
    try {
      this.writeJson('settings.json', next);
    } catch (err) {
      throw new SetupWriteError(err);
    }
    this.#settings = next;
    return next;
  }
}
