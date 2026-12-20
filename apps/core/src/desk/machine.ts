/**
 * Machine settings: kept on this computer, outside every event folder, so
 * they never travel in an event pack or a backup. Network bindings, the
 * port, experimental switches, code hashes, sessions, and the local TLS
 * authority live here.
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_PORT, defaultAppSettings, type AppSettings, type NetworkBinding } from '@fieldside/domain';
import { atomicWrite } from '../folder.js';

export interface MachineSettings extends AppSettings {
  /** When an operator last changed the network settings; the core serves them after a restart. */
  networkChangedAt: string | null;
}

export class MachineStore {
  #settings: MachineSettings;

  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.#settings = this.#read();
  }

  path(name: string): string {
    return join(this.dir, name);
  }

  readJson<T>(name: string): T | null {
    const file = this.path(name);
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as T;
    } catch {
      return null;
    }
  }

  writeJson(name: string, value: unknown): void {
    atomicWrite(this.path(name), `${JSON.stringify(value, null, 2)}\n`);
  }

  #read(): MachineSettings {
    const base: MachineSettings = { ...defaultAppSettings(), networkChangedAt: null };
    const stored = this.readJson<Partial<MachineSettings>>('settings.json');
    if (!stored) return base;
    return {
      bindings: Array.isArray(stored.bindings) && stored.bindings.length > 0 ? (stored.bindings as NetworkBinding[]) : base.bindings,
      port: typeof stored.port === 'number' ? stored.port : DEFAULT_PORT,
      experimental: { ftcRobotControlUnverified: stored.experimental?.ftcRobotControlUnverified === true },
      networkChangedAt: typeof stored.networkChangedAt === 'string' ? stored.networkChangedAt : null,
    };
  }

  get settings(): MachineSettings {
    return this.#settings;
  }

  update(patch: Partial<MachineSettings>): MachineSettings {
    this.#settings = { ...this.#settings, ...patch };
    this.writeJson('settings.json', this.#settings);
    return this.#settings;
  }
}
