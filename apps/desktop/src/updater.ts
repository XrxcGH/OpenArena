/**
 * Finds, downloads, checks, and starts updates of OpenArena. The decisions
 * are in updatePlan.ts. No Electron imports: main.ts gives it the folder, the
 * version, and what the core says. Being offline is normal at an event, so a
 * check that fails is one quiet line on the Settings page and never a box.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, stat, statfs } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { UpdateHold } from './supervisor.js';
import { LOG_ROOM_BYTES, MOST_BYTES, ROOM_BYTES, SUMS_FILE, closeInstalls, installerArgs, installerName, isBeta, isNewer, parseVersion, pickRelease, startInstalls, sumOf, type Update, type UpdateSource } from './updatePlan.js';

export const FIRST_CHECK_MS = 30_000;
export const CHECK_EVERY_MS = 6 * 60 * 60_000;
/** After a check with no answer: the network of a laptop may come up a minute after its start. */
export const CHECK_RETRY_MS = 15 * 60_000;
/** After a download that broke off. */
export const LOAD_RETRY_MS = 10 * 60_000;
const ANSWER_MS = 15_000;
/** How long an install waits to hear that its release is still there. */
const STILL_THERE_MS = 5_000;
/** A download with no data for this long has stopped. */
const SILENT_MS = 60_000;
const MOST_API_BYTES = 8 * 1024 * 1024;
const MOST_SUMS_BYTES = 64 * 1024;
/** An installer that still runs this long after it started is stuck, and is ended. A virus scanner can hold one for minutes. */
export const INSTALLER_MS = 10 * 60_000;
/** Downloads of one version that did not match its checksum, before this run stops trying. */
const MOST_WRONG = 2;

interface Saved {
  byItself: boolean;
  /** Null: betas for a beta, full releases for a full release. */
  betas: boolean | null;
  checkedAt: string | null;
  newest: Update | null;
  ready: Update | null;
  attempt: { version: string; at: number; pid: number | null } | null;
  /** The version whose install did not happen. It never installs by itself again. */
  failed: { version: string; says: string } | null;
  /** Why the loaded version did not install by itself the last time. */
  refused: string | null;
  startOk: boolean;
  /** `startOk` holds only until then: another event may begin. */
  startUntil: number | null;
}

const FRESH: Saved = { byItself: true, betas: null, checkedAt: null, newest: null, ready: null, attempt: null, failed: null, refused: null, startOk: false, startUntil: null };

export interface UpdateView {
  version: string;
  newest: string | null;
  checkedAt: string | null;
  state: 'notHere' | 'notChecked' | 'checking' | 'upToDate' | 'available' | 'loading' | 'ready' | 'waits' | 'failed';
  percent: number | null;
  /** A match holds the download. */
  paused: boolean;
  /** Why it waits, with state `waits`. */
  waitsFor: string | null;
  /** One line about the last check, download, or install, when there is something to say. */
  says: string | null;
  /** This version installs by itself when OpenArena closes. */
  auto: boolean;
  byItself: boolean;
  betas: boolean;
  /** Update now makes a backup of the open event first. */
  backsUp: boolean;
}

export interface UpdaterDeps {
  version: string;
  /** Private to this user. */
  dir: string;
  stateFile: string;
  source: UpdateSource;
  /** Null when this run can update itself; otherwise why it cannot. */
  notHere: string | null;
  /** Installed for every user, so Windows asks for permission: only a person starts it. */
  allUsers: boolean;
  /** Copies of the installer that Windows keeps, removed after an update. */
  leftovers: string[];
  hold(): UpdateHold | null;
  /** This version cannot run its core. A newer one may be the cure, so it is still found and loaded. */
  coreBroken?: () => boolean;
  /** Windows is shutting down or signing out. */
  ending(): boolean;
  changed(view: UpdateView): void;
  fetch?: typeof fetch;
  now?: () => number;
  launch?: (file: string, args: string[], cwd: string) => Promise<number | null>;
  /** Whether this installer runs. */
  alive?: (file: string) => boolean;
  /** Ends it. False when it goes on. */
  end?: (file: string) => boolean;
  /** The folders an install writes to, beside `dir`. */
  places?: string[];
  /** Free bytes on the drive of a folder. */
  room?: (path: string) => Promise<number>;
}

class WrongFile extends Error {}
class DiskFull extends Error {}
/** Why a download was stopped on purpose: a match, or a switch on the Settings page. */
const HELD = 'held';
const FROM_API = { Accept: 'application/vnd.github+json' };

/** Starts the installer on its own, so it goes on after OpenArena is gone. Throws when Windows does not start it, or it ends at once with an error. */
function launchInstaller(file: string, args: string[], cwd: string): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? undefined : reject(new Error(`The installer ended with code ${code}.`))));
    child.once('spawn', () => {
      child.unref();
      setTimeout(() => resolve(child.pid ?? null), 700);
    });
  });
}

/** Windows lets nobody write to a program that runs. Asked of the file, since a list of processes takes long on a busy computer. */
export function isRunning(file: string): boolean {
  try {
    closeSync(openSync(file, 'r+'));
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EBUSY';
  }
}

/** Ends the installer. False only when Windows still lists it, as with one that an administrator allowed. */
export function endInstaller(file: string): boolean {
  const name = basename(file);
  const tool = (exe: string, args: string[]) => spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', exe), args, { encoding: 'utf8', windowsHide: true, timeout: 30_000 }).stdout ?? '';
  tool('taskkill.exe', ['/F', '/T', '/IM', name]);
  return !tool('tasklist.exe', ['/FI', `IMAGENAME eq ${name}`, '/FO', 'CSV', '/NH']).includes(name);
}

const freeRoom = (path: string): Promise<number> => statfs(path).then((s) => s.bavail * s.bsize);

/** update.json with every field checked, so a damaged one never stops OpenArena from opening. */
function readSaved(stateFile: string, running: string): Saved {
  let read: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (typeof parsed === 'object' && parsed !== null) read = parsed as Record<string, unknown>;
  } catch {
    // The first start, or a damaged file: the switches are as at first.
  }
  const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});
  const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
  const update = (v: unknown): Update | null => {
    const { version, size, sha256 } = obj(v);
    if (typeof version !== 'string' || !isNewer(version, running) || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
    if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0 || size > MOST_BYTES) return null;
    return { version, tag: `v${version}`, name: installerName(version), size, sha256 };
  };
  const { version: tried, at, pid } = obj(read.attempt);
  const { version: bad, says } = obj(read.failed);
  const checkedAt = text(read.checkedAt);
  return {
    byItself: bool(read.byItself) ?? FRESH.byItself,
    betas: bool(read.betas),
    checkedAt: checkedAt !== null && Number.isFinite(Date.parse(checkedAt)) ? checkedAt : null,
    newest: update(read.newest),
    ready: update(read.ready),
    attempt: typeof tried === 'string' && parseVersion(tried) && typeof at === 'number' ? { version: tried, at, pid: typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : null } : null,
    failed: typeof bad === 'string' && typeof says === 'string' ? { version: bad, says } : null,
    refused: text(read.refused),
    startOk: read.startOk === true && (read.startUntil === null || typeof read.startUntil === 'number'),
    startUntil: typeof read.startUntil === 'number' ? read.startUntil : null,
  };
}

export class Updater {
  #saved: Saved;
  #busy: 'checking' | 'loading' | null = null;
  #load: AbortController | null = null;
  #percent = 0;
  #says: string | null = null;
  #nextCheck: number;
  #nextLoad = 0;
  /** A person asked for this download, so it runs with updates by itself off, and after a failed install. */
  #wanted = false;
  #wrong = 0;
  /** The last download found too little disk space. */
  #full = false;
  #installing = false;
  #sweep: string[] = [];
  #sweepTries = 0;
  readonly #now: () => number;
  readonly #fetch: typeof fetch;

  constructor(private readonly deps: UpdaterDeps) {
    this.#now = deps.now ?? Date.now;
    this.#fetch = deps.fetch ?? fetch;
    this.#nextCheck = this.#now() + FIRST_CHECK_MS;
    // Some computers have this set for good, behind a proxy. Node then takes any certificate, so anyone on the network
    // could answer as GitHub. No switch of Electron covers it.
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    this.#saved = readSaved(deps.stateFile, deps.version);
  }

  #save(): void {
    const next = `${this.deps.stateFile}.new`;
    writeFileSync(next, `${JSON.stringify(this.#saved, null, 2)}\n`);
    renameSync(next, this.deps.stateFile);
  }

  /** Keeps a change. A disk that refuses it costs a second download at most; an install checks that it can be kept. */
  #keep(patch: Partial<Saved>): void {
    Object.assign(this.#saved, patch);
    try {
      this.#save();
    } catch {
      // Said when it matters: run() refuses to install.
    }
    this.#tell();
  }

  #tell(): void {
    this.deps.changed(this.view());
  }

  get #betas(): boolean {
    return this.#saved.betas ?? isBeta(this.deps.version);
  }

  /** The loaded version may install with nobody asking. */
  get #auto(): boolean {
    const { ready, failed, byItself } = this.#saved;
    return this.deps.notHere === null && !this.deps.allUsers && byItself && ready !== null && failed?.version !== ready.version;
  }

  view(): UpdateView {
    const { newest, ready, failed, refused, checkedAt, byItself } = this.#saved;
    const hold = this.deps.hold();
    const state = this.deps.notHere !== null ? 'notHere'
      : this.#busy === 'checking' ? 'checking'
      : this.#busy === 'loading' ? 'loading'
      : ready ? (hold?.event === 'inProgress' || hold?.waits ? 'waits' : 'ready')
      : newest && (failed?.version === newest.version || this.#wrong > 0) ? 'failed'
      : newest ? ((byItself && !this.#full) || this.#wanted ? 'loading' : 'available')
      : checkedAt ? 'upToDate' : 'notChecked';
    return {
      version: this.deps.version,
      newest: newest?.version ?? null,
      checkedAt,
      state,
      percent: state === 'loading' ? this.#percent : null,
      paused: state === 'loading' && hold?.match === true,
      waitsFor: hold?.waits ?? null,
      says: this.deps.notHere ?? this.#says ?? (state === 'failed' ? (failed?.says ?? null) : ready ? refused : null),
      auto: this.#auto,
      byItself,
      betas: this.#betas,
      backsUp: hold?.backsUp === true,
    };
  }

  /** There while an install was tried and nobody was told how it went. A full disk can still delete it. */
  get #untold(): string {
    return `${this.deps.stateFile}.untold`;
  }

  /**
   * At a start, before anything else. updating: an installer still runs and needs this version gone. failed: the last
   * update did not happen, said once.
   */
  settle(): 'updating' | 'failed' | null {
    const { attempt } = this.#saved;
    if (this.deps.notHere !== null || !attempt) return null;
    if (!isNewer(attempt.version, this.deps.version)) {
      this.#sweep = [this.deps.dir, ...this.deps.leftovers];
      rmSync(this.#untold, { force: true });
      this.#keep({ attempt: null, failed: null, ready: null });
      return null;
    }
    const file = join(this.deps.dir, installerName(attempt.version));
    if ((this.deps.alive ?? isRunning)(file)) {
      // It ends every OpenArena it finds, so no event opens beside it. One that is stuck is ended first.
      if (this.#now() - attempt.at < INSTALLER_MS || !(this.deps.end ?? endInstaller)(file)) return 'updating';
    }
    this.#installFailed(attempt.version);
    try {
      unlinkSync(this.#untold);
      return 'failed';
    } catch {
      return null;
    }
  }

  #installFailed(version: string): void {
    this.#sweep = [this.deps.dir];
    this.#wanted = false;
    this.#keep({ attempt: null, ready: null, refused: null, failed: { version, says: `OpenArena ${version} did not install. Windows or a virus scanner may have blocked it, or the disk may be full. OpenArena does not try this version again by itself. You can install it by hand from its release page.` } });
  }

  /** Every second: stops a download for a match, keeps what the next start may do, and starts what is due. */
  tick(): void {
    if (this.deps.notHere !== null || this.#installing) return;
    const hold = this.deps.hold();
    const startOk = startInstalls(hold);
    const startUntil = hold?.nextStart ?? null;
    if (this.#saved.startOk !== startOk || this.#saved.startUntil !== startUntil) this.#keep({ startOk, startUntil });
    if (hold === null ? !this.deps.coreBroken?.() : hold.match) {
      this.#load?.abort(HELD);
      return;
    }
    if (this.#busy) return;
    if (this.#sweep.length > 0) return void this.#sweepNow();
    if (this.#saved.byItself && this.#now() >= this.#nextCheck) return void this.check();
    const { newest, ready, failed } = this.#saved;
    // The disk belongs to the event while there is one.
    const spare = !this.#full || (hold !== null && hold.event !== 'inProgress');
    const mayLoad = this.#wanted || (spare && this.#saved.byItself && failed?.version !== newest?.version && this.#wrong < MOST_WRONG);
    if (newest && !ready && mayLoad && this.#now() >= this.#nextLoad) void this.#download(newest);
  }

  /** Removes the installer that ran. It may still be ending, so this is tried again. */
  async #sweepNow(): Promise<void> {
    this.#busy = 'checking';
    const left: string[] = [];
    for (const path of this.#sweep) await rm(path, { recursive: true, force: true }).catch(() => left.push(path));
    this.#sweepTries += 1;
    this.#sweep = this.#sweepTries < 120 ? left : [];
    this.#busy = null;
  }

  async #get(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
    let next = new URL(url);
    for (let hop = 0; hop < 6; hop += 1) {
      if (!this.deps.source.allowed(next)) throw new Error(`Refused the address ${next.origin}.`);
      const res = await this.#fetch(next, { headers: { 'User-Agent': 'OpenArena', ...headers }, redirect: 'manual', signal, credentials: 'omit' });
      if (res.status < 300 || res.status > 399 || res.status === 304) return res;
      await res.body?.cancel();
      next = new URL(res.headers.get('location') ?? '', next);
    }
    throw new Error('Too many redirects.');
  }

  /** Null when there is no such page. */
  async #text(url: string, headers: Record<string, string>, most: number, ms = ANSWER_MS): Promise<string | null> {
    const res = await this.#get(url, headers, AbortSignal.timeout(ms));
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      if (res.status === 404) return null;
      throw new Error(`GitHub answered ${res.status}.`);
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > most) throw new Error('The answer is too long.');
      parts.push(chunk);
    }
    return Buffer.concat(parts).toString('utf8');
  }

  /** Asks GitHub for the newest release now. */
  async check(byPerson = false): Promise<void> {
    if (this.deps.notHere !== null || this.#busy || this.#installing) return;
    this.#busy = 'checking';
    this.#says = null;
    this.#nextCheck = this.#now() + CHECK_EVERY_MS;
    if (byPerson) {
      this.#wrong = 0;
      this.#full = false;
      this.#nextLoad = 0;
      this.#percent = 0;
    }
    this.#tell();
    try {
      const releases: unknown = JSON.parse((await this.#text(this.deps.source.api, FROM_API, MOST_API_BYTES)) ?? 'null');
      if (!Array.isArray(releases)) throw new Error('GitHub sent no list.');
      const newest = pickRelease(releases, this.deps.version, this.#betas);
      const same = newest !== null && newest.sha256 === this.#saved.newest?.sha256;
      if (!same) {
        this.#wrong = 0;
        this.#percent = 0;
        this.#nextLoad = 0;
      }
      // A release that was taken back is never installed.
      const ready = this.#saved.ready?.sha256 === newest?.sha256 && this.#saved.ready?.version === newest?.version ? this.#saved.ready : null;
      await this.#clear(newest);
      this.#keep({ newest, ready, checkedAt: new Date(this.#now()).toISOString(), ...(ready ? {} : { refused: null }) });
    } catch {
      this.#nextCheck = this.#now() + CHECK_RETRY_MS;
      this.#says = 'OpenArena could not ask GitHub for a new version. That is normal with no internet. It asks again later by itself.';
      if (!this.#saved.byItself) this.#says = 'OpenArena could not ask GitHub for a new version. That is normal with no internet. Try again later.';
    } finally {
      this.#busy = null;
      this.#tell();
    }
  }

  /** Removes every file but the ones of this version. */
  async #clear(keep: Update | null): Promise<void> {
    const names = keep ? [keep.name, this.#part(keep)] : [];
    for (const f of await readdir(this.deps.dir).catch(() => [])) if (!names.includes(f)) await rm(join(this.deps.dir, f), { recursive: true, force: true }).catch(() => undefined);
  }

  #part(u: Update): string {
    return `${u.sha256}.part`;
  }

  async #download(u: Update): Promise<void> {
    this.#busy = 'loading';
    this.#says = null;
    const stop = (this.#load = new AbortController());
    const part = join(this.deps.dir, this.#part(u));
    this.#tell();
    try {
      await mkdir(this.deps.dir, { recursive: true });
      const have = await stat(part).then((s) => s.size, () => 0);
      if ((await (this.deps.room ?? freeRoom)(this.deps.dir).catch(() => Infinity)) < u.size - have + LOG_ROOM_BYTES) throw new DiskFull();
      await this.#fill(u, part, stop);
      this.#full = false;
      const sums = sumOf((await this.#text(this.deps.source.file(u.tag, SUMS_FILE), {}, MOST_SUMS_BYTES)) ?? '', u.name);
      if (sums !== u.sha256 || !(await this.#isRight(part, u))) throw new WrongFile();
      if (this.#saved.newest?.sha256 !== u.sha256) return;
      await rename(part, join(this.deps.dir, u.name));
      this.#wanted = false;
      this.#wrong = 0;
      this.#keep({ ready: u, refused: null });
    } catch (err) {
      this.#nextLoad = this.#now() + LOAD_RETRY_MS;
      if (err instanceof WrongFile) {
        this.#wrong += 1;
        this.#wanted = false;
        await rm(part, { force: true }).catch(() => undefined);
        this.#says = `The download of OpenArena ${u.version} did not match its checksum, so OpenArena deleted it. Press Check now to try again.`;
      } else if (stop.signal.reason === HELD) {
        // It goes on when the field is free.
        this.#nextLoad = 0;
      } else if (err instanceof DiskFull || (err as NodeJS.ErrnoException).code === 'ENOSPC') {
        this.#full = true;
        this.#wanted = false;
        await rm(part, { force: true }).catch(() => undefined);
        this.#says = 'The disk has too little free space for the update and the event log, so the update is not loaded. Free disk space, then press Load the update. OpenArena also tries again by itself when no event is in progress.';
      } else this.#says = 'The download stopped. That is normal with a weak connection. It goes on by itself later.';
    } finally {
      this.#busy = null;
      this.#load = null;
      this.#tell();
    }
  }

  /** Fills the temporary file, from where an earlier try stopped. */
  async #fill(u: Update, part: string, stop: AbortController): Promise<void> {
    let have = await stat(part).then((s) => s.size, () => 0);
    if (have > u.size) have = 0;
    if (have === u.size) return;
    let silent = setTimeout(() => stop.abort(), SILENT_MS);
    const file = await open(part, have > 0 ? 'r+' : 'w');
    try {
      const res = await this.#get(this.deps.source.file(u.tag, u.name), have > 0 ? { Range: `bytes=${have}-` } : {}, stop.signal);
      if (!res.ok || !res.body) {
        await res.body?.cancel();
        throw new Error(`GitHub answered ${res.status}.`);
      }
      if (res.status !== 206 || !res.headers.get('content-range')?.startsWith(`bytes ${have}-`)) have = 0;
      await file.truncate(have);
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(silent);
        silent = setTimeout(() => stop.abort(), SILENT_MS);
        if (have + chunk.length > u.size) throw new WrongFile();
        for (let at = 0; at < chunk.length; ) at += (await file.write(chunk, at, chunk.length - at, have + at)).bytesWritten;
        have += chunk.length;
        const percent = Math.floor((have / u.size) * 100);
        if (percent !== this.#percent) {
          this.#percent = percent;
          this.#tell();
        }
      }
      if (have !== u.size) throw new Error('The download is not complete.');
      await file.sync();
    } finally {
      clearTimeout(silent);
      await file.close();
    }
  }

  async #isRight(path: string, u: Update): Promise<boolean> {
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.size !== u.size) return false;
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
      return hash.digest('hex') === u.sha256;
    } catch {
      return false;
    }
  }

  set(patch: { byItself?: boolean; betas?: boolean }): void {
    if (typeof patch.byItself === 'boolean') {
      if (!patch.byItself && !this.#wanted) this.#load?.abort(HELD);
      this.#keep({ byItself: patch.byItself });
    }
    if (typeof patch.betas === 'boolean' && patch.betas !== this.#betas) {
      // What was found under the other choice does not count any more.
      this.#load?.abort(HELD);
      this.#wanted = false;
      this.#says = null;
      this.#keep({ betas: patch.betas, newest: null, ready: null, checkedAt: null });
      this.#nextCheck = 0;
    }
  }

  /** A person asked for the version that is not loaded yet. */
  want(): void {
    if (this.deps.notHere !== null || !this.#saved.newest || this.#saved.ready) return;
    this.#wanted = true;
    this.#full = false;
    this.#wrong = 0;
    this.#nextLoad = 0;
    this.tick();
    this.#tell();
  }

  get readyVersion(): string | null {
    return this.#saved.ready?.version ?? null;
  }

  /** The version that installs when OpenArena closes now, or null. */
  onClose(): string | null {
    return this.#auto && !this.deps.ending() && closeInstalls(this.deps.hold()) ? this.readyVersion : null;
  }

  /** The version that installs before this start opens an event, or null. */
  onStart(): string | null {
    return this.#auto && !this.deps.ending() && this.#startHolds ? this.readyVersion : null;
  }

  get #startHolds(): boolean {
    const { startOk, startUntil } = this.#saved;
    return startOk && (startUntil === null || this.#now() < startUntil);
  }

  /** Whether the release is still there with the same file. Taking a release back is the only way to stop a bad one. */
  async #stillThere(u: Update): Promise<'yes' | 'gone' | 'unknown'> {
    try {
      const text = await this.#text(this.deps.source.one(u.tag), FROM_API, MOST_API_BYTES, STILL_THERE_MS);
      const now = text === null ? null : pickRelease([JSON.parse(text)], this.deps.version, this.#betas);
      return now?.sha256 === u.sha256 && now.version === u.version ? 'yes' : 'gone';
    } catch {
      return 'unknown';
    }
  }

  /** An install cannot be taken back once the old version is gone, so a full disk is found before. */
  async #hasRoom(): Promise<boolean> {
    for (const path of [this.deps.dir, ...(this.deps.places ?? [])]) if ((await (this.deps.room ?? freeRoom)(path).catch(() => Infinity)) < ROOM_BYTES) return false;
    return true;
  }

  /**
   * Asks GitHub whether the release is still there, checks the file, lets `stop` end the core (it backs up the event,
   * or says why not), checks the file again, and starts the installer. `stopped` tells whether the core is gone.
   */
  async run(stop: () => Promise<string | null>, byPerson = false): Promise<{ ok: boolean; says: string; stopped: boolean }> {
    if (!this.#saved.ready || this.#installing || this.deps.notHere !== null) return { ok: false, says: 'No update is ready.', stopped: false };
    this.#installing = true;
    try {
      const r = await this.#install(this.#saved.ready, stop, byPerson);
      if (!byPerson && !r.stopped) this.#keep({ refused: `OpenArena did not install it the last time. ${r.says}` });
      return r;
    } finally {
      this.#installing = false;
    }
  }

  async #install(u: Update, stop: () => Promise<string | null>, byPerson: boolean): Promise<{ ok: boolean; says: string; stopped: boolean }> {
    const no = (says: string, stopped = false) => ({ ok: false, says, stopped });
    const file = join(this.deps.dir, u.name);
    const wrong = async (stopped = false) => {
      await rm(file, { force: true }).catch(() => undefined);
      this.#nextLoad = 0;
      this.#keep({ ready: null });
      return no('The update file changed after its download, so OpenArena deleted it. It loads it again.', stopped);
    };
    // Never an older version, whatever the saved file says.
    if (!isNewer(u.version, this.deps.version)) return no('That version is not newer.');
    const there = await this.#stillThere(u);
    if (there === 'gone') {
      await this.#clear(null);
      this.#nextCheck = 0;
      this.#keep({ newest: null, ready: null });
      return no(`OpenArena ${u.version} was taken back or changed on GitHub, so OpenArena deleted it and looks for another one.`);
    }
    // A person who asks may install with no internet.
    if (there === 'unknown' && !byPerson) return no('It could not ask GitHub whether this version is still good. That needs the internet.');
    if (!(await this.#isRight(file, u))) return wrong();
    if (!(await this.#hasRoom())) return no('The update needs 1.5 GB of free disk space. Free some, then try again.');
    // Nothing else lies beside the installer when it runs.
    await this.#clear(u);
    try {
      this.#save();
    } catch {
      return no('OpenArena could not write to its folder, so it did not update. Free disk space, then try again.');
    }
    const refusal = await stop();
    if (refusal !== null) return no(refusal);
    const attempt = (pid: number | null) => ({ version: u.version, at: this.#now(), pid });
    try {
      // Kept before the last check, so nothing comes between that and the start of the installer.
      this.#saved.attempt = attempt(null);
      this.#save();
      writeFileSync(this.#untold, '');
      const right = await this.#isRight(file, u);
      if (!right || this.deps.ending()) {
        rmSync(this.#untold, { force: true });
        this.#keep({ attempt: null });
        return right ? no('Windows is shutting down, so OpenArena did not update.', true) : await wrong(true);
      }
      const pid = await (this.deps.launch ?? launchInstaller)(file, installerArgs(this.deps.allUsers), join(this.deps.dir, '..'));
      this.#keep({ attempt: attempt(pid), refused: null });
    } catch {
      this.#installFailed(u.version);
      // Kept, so the next settle() says it once.
      this.#keep({ attempt: attempt(null) });
      return no(this.#saved.failed!.says, true);
    }
    return { ok: true, says: '', stopped: true };
  }
}
