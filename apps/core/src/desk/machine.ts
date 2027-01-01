/**
 * Machine settings: network, codes, sessions, and TLS keys. Kept outside every
 * event folder, so they never travel in an event pack or a backup.
 */

import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_PORT, defaultAppSettings, type AppSettings, type NetworkBinding, type SetupRepair } from '@openarena/domain';
import { atomicWrite, atomicWriteLater, jsonText, Line } from '../folder.js';
import { asking } from '../answers.js';
import { SetupWriteError, isSettings } from './eventStore.js';

export interface MachineSettings extends AppSettings {
  /** When an operator last changed the network settings; the core serves them after a restart. */
  networkChangedAt: string | null;
  /** Every plain browser on this computer acts as the desk, not only the OpenArena window. */
  trustBrowsersOnThisComputer: boolean;
  /** The desk opens on a second computer too (second-desk.ts). */
  secondDesk: boolean;
}

const TRUST_BROWSERS_DEFAULT = true;

type JsonRead<T> = { state: 'missing' } | { state: 'ok'; value: T } | { state: 'unreadable' };

/** A file that is there and cannot be read. Its message says what to do, and stops the start. */
export class UnreadableFileError extends Error {}

const READ_TRIES = 5;
const READ_WAIT_MS = 100;

/** The text of a file, or null when there is none. Never taken for missing when it is only held by another program for a moment. */
export function readIfThere(file: string): string | null {
  for (let tries = 1; ; tries += 1) {
    try {
      return readFileSync(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      if (tries === READ_TRIES) throw new UnreadableFileError(`OpenArena cannot read ${file}, so it did not go on with empty settings. Close any program that has the file open, or restart this computer, then start OpenArena again.`, { cause: err });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, READ_WAIT_MS);
    }
  }
}

/** The object in a file's text, or null when the file is damaged. */
export function parseObject<T>(text: string): T | null {
  try {
    const value = JSON.parse(text) as unknown;
    return isSettings(value) ? (value as T) : null;
  } catch {
    return null;
  }
}

/** The damaged files of this start, by folder. An event that cannot open starts a second core, which has them too. */
const damaged = new Map<string, SetupRepair[]>();
export const damagedFiles = (dir: string): SetupRepair[] => damaged.get(dir) ?? [];
export const newStart = (): void => damaged.clear();

/** Keeps a damaged file under another name, and for the desk to say so. Throws when the disk refuses that: nothing starts on empty settings unsaid. */
export function keepDamaged(dir: string, name: string): void {
  const keptAs = name.replace('.json', `-damaged-${Date.now()}.json`);
  renameSync(join(dir, name), join(dir, keptAs));
  damaged.set(dir, [...damagedFiles(dir), { file: name, keptAs, fromLog: false }]);
}

export class MachineStore {
  #settings: MachineSettings;
  /** Files on their way to the disk, by name: the newest text of each, its number, the last number the disk took, and how many saves wait. */
  readonly #going = new Map<string, { text: string; n: number; saved: number; waiting: number }>();
  #later = false;
  /** Every write that must not hold up the core's thread, one after another. */
  readonly line = new Line();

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
    const going = this.#going.get(name);
    if (going === undefined && !existsSync(file)) return { state: 'missing' };
    try {
      const value = JSON.parse(going?.text ?? readFileSync(file, 'utf8')) as T;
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
    const text = jsonText(value);
    atomicWrite(this.path(name), text);
    if (opts.mirror) atomicWrite(this.path(`${name}.bak`), text);
  }

  /** writeJson for what is in force only once it is on the disk: rejects when the disk refuses it, and the core goes on meanwhile. */
  async saveJson(name: string, value: unknown, opts: { mirror?: boolean } = {}): Promise<void> {
    if (!this.#later) return this.writeJson(name, value, opts);
    const text = jsonText(value);
    await this.line.add(async () => {
      await atomicWriteLater(this.path(name), text);
      if (opts.mirror) await atomicWriteLater(this.path(`${name}.bak`), text);
    });
  }

  /** From here on writeLater and saveJson do not hold up this thread. */
  runLater(): void {
    this.#later = true;
  }

  /**
   * writeJson for the files that change while matches run. `claimed`: the page that asked is told it is done, so its
   * answer waits for it. Reads get the new value at once. A write that fails is not tried again by itself, but each save
   * that waits behind it writes the newest text: none counts as done unless the disk took its text or a newer one.
   */
  writeLater(name: string, value: unknown, opts: { claimed?: boolean } = {}): Promise<void> {
    if (!this.#later) {
      this.writeJson(name, value);
      return Promise.resolve();
    }
    const text = jsonText(value);
    const going = this.#going.get(name) ?? { text, n: 0, saved: 0, waiting: 0 };
    this.#going.set(name, going);
    going.text = text;
    going.waiting += 1;
    const mine = (going.n += 1);
    const done = this.line.add(async () => {
      try {
        if (going.saved >= mine) return;
        const { n } = going;
        await atomicWriteLater(this.path(name), going.text);
        going.saved = n;
      } finally {
        going.waiting -= 1;
        if (going.waiting === 0) this.#going.delete(name);
      }
    });
    if (opts.claimed) asking.getStore()?.saves.push(done);
    done.catch(() => undefined);
    return done;
  }

  #read(): MachineSettings {
    const base: MachineSettings = { ...defaultAppSettings(), networkChangedAt: null, trustBrowsersOnThisComputer: TRUST_BROWSERS_DEFAULT, secondDesk: false };
    const text = readIfThere(this.path('settings.json'));
    const stored = text === null ? null : parseObject<Partial<MachineSettings>>(text);
    if (text !== null && !stored) keepDamaged(this.dir, 'settings.json');
    if (!stored) return base;
    return {
      bindings: Array.isArray(stored.bindings) && stored.bindings.length > 0 ? (stored.bindings as NetworkBinding[]) : base.bindings,
      port: typeof stored.port === 'number' ? stored.port : DEFAULT_PORT,
      experimental: { ftcRobotControlUnverified: stored.experimental?.ftcRobotControlUnverified === true },
      networkChangedAt: typeof stored.networkChangedAt === 'string' ? stored.networkChangedAt : null,
      trustBrowsersOnThisComputer: typeof stored.trustBrowsersOnThisComputer === 'boolean' ? stored.trustBrowsersOnThisComputer : TRUST_BROWSERS_DEFAULT,
      secondDesk: stored.secondDesk === true,
    };
  }

  get settings(): MachineSettings {
    return this.#settings;
  }

  /** The file first, as in EventStore: a change the disk refuses is not in force either. A function is asked when its turn comes. */
  update(patch: Partial<MachineSettings> | (() => Partial<MachineSettings>)): Promise<MachineSettings> {
    return this.line.add(async () => {
      const next = { ...this.#settings, ...(typeof patch === 'function' ? patch() : patch) };
      try {
        await atomicWriteLater(this.path('settings.json'), jsonText(next));
      } catch (err) {
        throw new SetupWriteError(err);
      }
      this.#settings = next;
      return next;
    });
  }
}
