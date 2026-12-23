/**
 * The admin code, sessions, and lockouts.
 *
 * - One admin code opens every door; the role a device signs in as decides
 *   what it may do. A person sets the code in the first-run wizard, and until
 *   then no code is accepted, the default (2027) included.
 * - The code is stored as a salted scrypt hash in the machine folder, never in
 *   an event folder, and is never logged. Role codes from an older version are
 *   dropped when the file is read.
 * - Codes arrive only in POST bodies. Sessions are HttpOnly, SameSite=Lax
 *   cookies that end at midnight in the event's time zone (this computer's
 *   when the event has none) or after 16 hours, whichever is first. A session
 *   that ends while a match is on a field is held for up to 2 more hours.
 * - A codes file that cannot be read fails closed: no one signs in with a
 *   code, and nothing is reset, until it is fixed. Every change also writes
 *   codes.json.bak, which is used when codes.json is damaged.
 * - Every wrong code counts once, whichever role it was typed for, so seven
 *   doors never give seven times the guesses.
 * - Five wrong codes from one device lock that device for 60 seconds,
 *   doubling on each repeat to a 15 minute cap, with a 250 ms delay on every
 *   miss. The device is a server-issued token, never an address.
 * - Fifteen wrong codes in 10 minutes from one network address lock that
 *   address, and thirty from the whole network close sign-in to the network.
 *   This computer has its own count (thirty) and its own check slots, so the
 *   network can never lock it out. The admin can clear any of these, and the
 *   desk can clear the network ones.
 */

import { createHash, randomBytes, scrypt as scryptCb, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { CODED_ROLES, DEFAULT_ADMIN_CODE, ROLE_LABELS, codeProblems, type Role, type LockoutInfo, type RoleStatus, type SessionInfo } from '@openarena/domain';
import type { MachineStore } from './machine.js';

interface StoredCode {
  salt: string;
  hash: string;
  N: number;
  r: number;
  p: number;
  setAt: string;
}

interface StoredSession {
  ref: string;
  /** The first role this session signed in with. */
  role: Role;
  /** Every role this session holds; a device may sign in as more than one. Absent in older files. */
  roles?: Role[];
  device: string;
  address: string;
  startedAt: string;
  expiresAt: string;
}

/** Where a code came from. Loopback has its own count and check slots. */
export interface CodeSource {
  address: string;
  loopback: boolean;
}

/**
 * The device a code check counts against, the same at every door: the device
 * cookie, or one shared count for every request from an address with no
 * cookie, which would otherwise get a fresh count on every try.
 */
export function codeDevice(req: IncomingMessage): string {
  const cookie = /(?:^|;)\s*fs_device=([A-Za-z0-9_-]{16,64})\s*(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
  return cookie ?? `no-cookie:${(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '')}`;
}

interface DoorState {
  misses: number;
  locks: number;
  lockedUntil: number;
  lastMissAt: number;
}

export const LOCK_AFTER_MISSES = 5;
export const FIRST_LOCK_MS = 60_000;
export const LOCK_CAP_MS = 15 * 60_000;
export const MISS_DELAY_MS = 250;
/** Wrong codes OpenArena takes from every device on the network together in DOOR_WINDOW_MS. */
export const DOOR_MISS_LIMIT = 30;
/** Wrong codes OpenArena takes from one network address in DOOR_WINDOW_MS. */
export const ADDRESS_MISS_LIMIT = 15;
/** Wrong codes OpenArena takes from this computer in DOOR_WINDOW_MS. */
export const LOOPBACK_MISS_LIMIT = 30;
export const DOOR_WINDOW_MS = 10 * 60_000;
/** Codes checked at the same time, for the network and for this computer separately. */
export const DOOR_CONCURRENT_CHECKS = 4;
/** The device reference a lock for the whole network shows on the Roles and access page. */
export const NETWORK_DEVICES = 'network';
/** The device reference this computer's own lock shows. */
export const THIS_COMPUTER = 'this-computer';
/** The old name for NETWORK_DEVICES. */
export const ALL_DEVICES = NETWORK_DEVICES;
export const SESSION_MAX_MS = 16 * 3600_000;
/** How long past its end a session is held while a match is on a field. */
export const SESSION_HOLD_MS = 2 * 3600_000;

const timeLabel = (t: number | Date) => new Date(t).toLocaleTimeString('en-US');

export const ACCESS_SAYS = {
  codesUnreadable:
    'OpenArena cannot read its codes file, so no one can sign in with the admin code until it is fixed. Nothing was reset, and signed-in devices stay signed in. Copy codes.json.bak over codes.json in the machine folder, or delete codes.json to set the admin code again, then restart OpenArena.',
  codesFromCopy: 'OpenArena could not read its codes file and used the copy saved with the last change.',
  noCode: 'No admin code is set yet. Set it in setup on the OpenArena computer.',
  deviceLocked: (time: string) => `This device is locked out until ${time}, after too many wrong codes. Wait, or ask the admin to clear it.`,
  addressLocked: (addr: string, time: string) =>
    `Too many wrong codes came from ${addr}. Devices at that address can try again at ${time}, or the admin clears it on Roles and access.`,
  networkLocked: (time: string) =>
    `Devices on the network cannot sign in until ${time}, after too many wrong codes. This computer can still sign in. The admin clears it on Roles and access.`,
  thisComputerLocked: (time: string) => `This computer has had too many wrong codes. Try again at ${time}.`,
  busy: 'OpenArena is checking other codes. Try again in a moment.',
  nowLocked: (minutes: number) => `That code is not right. This device is now locked out for ${minutes} minute${minutes === 1 ? '' : 's'}.`,
};

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

function scrypt(code: string, salt: Buffer, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(code.normalize('NFC'), salt, SCRYPT.keylen, { N, r, p, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

const sameHash = (stored: StoredCode, key: Buffer): boolean => {
  const want = Buffer.from(stored.hash, 'base64');
  return key.length === want.length && timingSafeEqual(key, want);
};

/** One check at start, to know whether the stored code is the default. */
function matchesSync(stored: StoredCode, code: string): boolean {
  try {
    return sameHash(stored, scryptSync(code, Buffer.from(stored.salt, 'base64'), SCRYPT.keylen, { N: stored.N, r: stored.r, p: stored.p, maxmem: 64 * 1024 * 1024 }));
  } catch {
    return false;
  }
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Local midnight after `t`, in this computer's time zone. */
export function nextLocalMidnight(t: Date): Date {
  const d = new Date(t.getTime());
  d.setHours(24, 0, 0, 0);
  return d;
}

/** The wall clock parts of `ms` in time zone `tz`, as if they were UTC. */
function wallAsUtc(fmt: Intl.DateTimeFormat, ms: number): number {
  const parts: Record<string, number> = {};
  for (const p of fmt.formatToParts(new Date(ms))) if (p.type !== 'literal') parts[p.type] = Number(p.value);
  return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
}

/** The next midnight after `t` in the IANA time zone `tz`. Throws a RangeError for an unknown zone. */
export function nextMidnightIn(t: Date, tz: string): Date {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const offset = (ms: number) => wallAsUtc(fmt, ms) - Math.floor(ms / 1000) * 1000;
  const wall = new Date(wallAsUtc(fmt, t.getTime()));
  const wallMidnight = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + 1);
  let utc = wallMidnight - offset(wallMidnight);
  // Once more, for a day that changes its offset (daylight saving time).
  utc = wallMidnight - offset(utc);
  return new Date(utc);
}

/** Midnight in the event's time zone (this computer's when absent or unknown), or 16 hours, whichever is first. */
export function sessionExpiry(start: Date, tz?: string | null): Date {
  let midnight = nextLocalMidnight(start);
  if (tz) {
    try {
      midnight = nextMidnightIn(start, tz);
    } catch {
      // An unknown time zone falls back to this computer's.
    }
  }
  return new Date(Math.min(midnight.getTime(), start.getTime() + SESSION_MAX_MS));
}

/** Every role a stored session holds. */
export function rolesOf(s: Pick<StoredSession, 'role' | 'roles'>): Role[] {
  return s.roles && s.roles.length > 0 ? s.roles : [s.role];
}

export type CheckResult = { ok: true } | { ok: false; says: string; lockedUntil?: string };

export interface AccessOptions {
  /** The open event's time zone; sessions end at its midnight. */
  timeZone?: () => string | null;
  /** True while a match is on a field, so a session that ends then is held. */
  holdOpen?: () => boolean;
}

/** codes.json. An older version also kept a code for each role here; those are dropped. */
type CodeFile = { admin?: StoredCode };

const missLimit = (source: string) => (source === NETWORK_DEVICES ? DOOR_MISS_LIMIT : source === THIS_COMPUTER ? LOOPBACK_MISS_LIMIT : ADDRESS_MISS_LIMIT);

export class AccessStore {
  #code: StoredCode | null;
  /** The code is the public default, so robot control stays off. */
  #isDefault: boolean;
  /** Set when codes.json and its copy cannot be read: no code is accepted until it is fixed. */
  #codesFault: string | null = null;
  /** Set when codes.json could not be read and its copy was used. */
  #codesNote: string | null = null;
  #sessions: Map<string, StoredSession>;
  /** Each device's wrong codes and lock. */
  #doors = new Map<string, DoorState>();
  /** Times of recent wrong codes from each network address, from this computer, and from the whole network together. */
  #misses = new Map<string, number[]>();
  /** Checks running now, for the network and for this computer. */
  #checking = new Map<string, number>();
  readonly #opts: AccessOptions;

  constructor(
    private readonly machine: MachineStore,
    private readonly now: () => Date = () => new Date(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    opts: AccessOptions = {},
  ) {
    this.#opts = opts;
    this.#code = this.#loadCode();
    this.#isDefault = this.#code !== null && matchesSync(this.#code, DEFAULT_ADMIN_CODE);
    const stored = machine.readJson<Record<string, StoredSession>>('sessions.json') ?? {};
    this.#sessions = new Map(Object.entries(stored));
    // No prune here: a restart while a match is on a field keeps held sessions. Expired ones go as they are read.
  }

  #loadCode(): StoredCode | null {
    const r = this.machine.readJsonResult<CodeFile>('codes.json');
    if (r.state === 'ok') {
      const admin = r.value.admin ?? null;
      if (Object.keys(r.value).some((k) => k !== 'admin')) {
        try {
          this.machine.writeJson('codes.json', admin ? { admin } : {}, { mirror: true });
        } catch {
          // A full disk: the role codes stay in the file, and OpenArena never reads them.
        }
      }
      return admin;
    }
    if (r.state === 'missing') return null;
    const bak = this.machine.readJsonResult<CodeFile>('codes.json.bak');
    if (bak.state === 'ok') {
      this.#codesNote = ACCESS_SAYS.codesFromCopy;
      console.warn(ACCESS_SAYS.codesFromCopy);
      return bak.value.admin ?? null;
    }
    this.#codesFault = ACCESS_SAYS.codesUnreadable;
    console.error(ACCESS_SAYS.codesUnreadable);
    return null;
  }

  /** The sentence for a codes file that cannot be read, or null. */
  codesFault(): string | null {
    return this.#codesFault;
  }

  /** The sentence for a codes file read from its copy, or null. */
  codesNote(): string | null {
    return this.#codesNote;
  }

  /** True while the codes file cannot be read, so every first-run path stays closed. */
  hasCode(): boolean {
    return this.#codesFault !== null || this.#code !== null;
  }

  /** True while the admin code is the default that anyone can look up. */
  usesDefaultCode(): boolean {
    return this.#isDefault;
  }

  /** Sets the admin code after the shared rules check it. Signs out every session except the one for `keepToken`. */
  async setCode(code: string, keepToken?: string): Promise<{ ok: true } | { ok: false; problems: string[] }> {
    if (this.#codesFault) return { ok: false, problems: [this.#codesFault] };
    const problems = codeProblems(code);
    if (problems.length > 0) return { ok: false, problems };
    const salt = randomBytes(16);
    const hash = await scrypt(code, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p);
    const admin: StoredCode = { salt: salt.toString('base64'), hash: hash.toString('base64'), N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, setAt: this.now().toISOString() };
    this.machine.writeJson('codes.json', { admin }, { mirror: true });
    this.#code = admin;
    this.#isDefault = code.normalize('NFC') === DEFAULT_ADMIN_CODE;
    this.endAllExcept(keepToken);
    return { ok: true };
  }

  async #matches(code: string): Promise<boolean> {
    const stored = this.#code;
    if (!stored) return false;
    return sameHash(stored, await scrypt(code, Buffer.from(stored.salt, 'base64'), stored.N, stored.r, stored.p));
  }

  /** A device's wrong codes. They are kept only once the device misses, so signing in never grows the map. */
  #door(device: string): DoorState {
    return this.#doors.get(device) ?? { misses: 0, locks: 0, lockedUntil: 0, lastMissAt: 0 };
  }

  /** One source's wrong codes within the window; the list is dropped once empty. */
  #recent(source: string, t: number): number[] {
    const recent = (this.#misses.get(source) ?? []).filter((at) => at > t - DOOR_WINDOW_MS);
    if (recent.length > 0) this.#misses.set(source, recent);
    else this.#misses.delete(source);
    return recent;
  }

  /** Forgets devices with no lock and no miss in the last 15 minutes. */
  #pruneDoors(t: number): void {
    for (const [k, d] of this.#doors) {
      if (d.lockedUntil + LOCK_CAP_MS <= t && d.lastMissAt + LOCK_CAP_MS <= t) this.#doors.delete(k);
    }
  }

  /** Checks the admin code for one device, with the lockout schedule. A check with no source counts as this computer. */
  async check(device: string, code: string, source: CodeSource = { address: 'loopback', loopback: true }): Promise<CheckResult> {
    if (this.#codesFault) return { ok: false, says: this.#codesFault };
    const t = this.now().getTime();
    this.#pruneDoors(t);
    const door = this.#door(device);
    if (door.lockedUntil > t) return { ok: false, says: ACCESS_SAYS.deviceLocked(timeLabel(door.lockedUntil)), lockedUntil: new Date(door.lockedUntil).toISOString() };
    if (!this.#code) return { ok: false, says: ACCESS_SAYS.noCode };
    const address = source.address.replace(/^::ffff:/, '');
    const sources = source.loopback ? [THIS_COMPUTER] : [address, NETWORK_DEVICES];
    const slotKey = source.loopback ? 'loopback' : 'lan';
    const checking = this.#checking.get(slotKey) ?? 0;
    for (const s of sources) {
      const recent = this.#recent(s, t);
      if (recent.length + checking < missLimit(s)) continue;
      const until = new Date((recent[0] ?? t) + DOOR_WINDOW_MS);
      const time = timeLabel(until);
      return { ok: false, says: s === THIS_COMPUTER ? ACCESS_SAYS.thisComputerLocked(time) : s === NETWORK_DEVICES ? ACCESS_SAYS.networkLocked(time) : ACCESS_SAYS.addressLocked(address, time), lockedUntil: until.toISOString() };
    }
    if (checking >= DOOR_CONCURRENT_CHECKS) return { ok: false, says: ACCESS_SAYS.busy };
    this.#checking.set(slotKey, checking + 1);
    try {
      return await this.#checkOne(device, code, sources);
    } finally {
      const left = (this.#checking.get(slotKey) ?? 1) - 1;
      if (left > 0) this.#checking.set(slotKey, left);
      else this.#checking.delete(slotKey);
    }
  }

  async #checkOne(device: string, code: string, sources: string[]): Promise<CheckResult> {
    if (typeof code === 'string' && code.length > 0 && code.length <= 256 && (await this.#matches(code))) {
      this.#doors.delete(device);
      return { ok: true };
    }
    await this.sleep(MISS_DELAY_MS);
    const missAt = this.now().getTime();
    for (const s of sources) this.#misses.set(s, [...this.#recent(s, missAt), missAt]);
    const door = this.#door(device);
    this.#doors.set(device, door);
    door.lastMissAt = missAt;
    door.misses += 1;
    if (door.misses >= LOCK_AFTER_MISSES) {
      const ms = Math.min(FIRST_LOCK_MS * 2 ** door.locks, LOCK_CAP_MS);
      door.locks += 1;
      door.misses = 0;
      door.lockedUntil = this.now().getTime() + ms;
      return { ok: false, says: ACCESS_SAYS.nowLocked(Math.round(ms / 60_000)), lockedUntil: new Date(door.lockedUntil).toISOString() };
    }
    return { ok: false, says: 'That code is not right. Check the code and try again. Five wrong tries lock this device for a while.' };
  }

  lockouts(): LockoutInfo[] {
    const t = this.now().getTime();
    const out: LockoutInfo[] = [];
    for (const [device, d] of this.#doors) {
      if (d.lockedUntil > t) out.push({ device: device.slice(0, 8), until: new Date(d.lockedUntil).toISOString(), misses: d.misses });
    }
    for (const device of [...this.#misses.keys()]) {
      const recent = this.#recent(device, t);
      if (recent.length >= missLimit(device)) out.push({ device, until: new Date(recent[0]! + DOOR_WINDOW_MS).toISOString(), misses: recent.length });
    }
    return out;
  }

  /**
   * Clears locks. No reference clears every lock (with lanOnly, only the
   * network and address ones). 'network' clears the whole network's count,
   * an address clears that address, 'this-computer' clears this computer's
   * count, and anything else is a device's short reference.
   */
  clearLockouts(deviceRef?: string, opts: { lanOnly?: boolean } = {}): number {
    const t = this.now().getTime();
    const lanOnly = opts.lanOnly === true;
    let n = 0;
    for (const source of [...this.#misses.keys()]) {
      if ((deviceRef && source !== deviceRef) || (lanOnly && source === THIS_COMPUTER)) continue;
      if (this.#recent(source, t).length >= missLimit(source)) n += 1;
      this.#misses.delete(source);
    }
    if (lanOnly) return n;
    for (const [k, d] of this.#doors) {
      if (!deviceRef || k.startsWith(deviceRef)) {
        if (d.lockedUntil > 0 || d.misses > 0) n += 1;
        this.#doors.delete(k);
      }
    }
    return n;
  }

  // -------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------

  startSession(role: Role, device: string, address: string): { token: string; expiresAt: Date } {
    const token = randomBytes(32).toString('base64url');
    const start = this.now();
    const expiresAt = sessionExpiry(start, this.#opts.timeZone?.() ?? null);
    this.#sessions.set(sha256(token), { ref: randomBytes(4).toString('hex'), role, roles: [role], device, address, startedAt: start.toISOString(), expiresAt: expiresAt.toISOString() });
    this.#save();
    return { token, expiresAt };
  }

  /** Adds a role to a live session; false when there is no live session for the token. */
  addRole(token: string | undefined, role: Role): boolean {
    const s = this.session(token);
    if (!s) return false;
    const roles = rolesOf(s);
    if (!roles.includes(role)) s.roles = [...roles, role];
    // The admin role reads first, so a device that signed in as Official first still opens the admin-gated pages.
    if (role === 'admin') s.role = 'admin';
    this.#save();
    return true;
  }

  /**
   * Takes one role from a live session. Returns the roles left, [] when the
   * session ended because none was left, or null when there is no live session.
   */
  dropRole(token: string | undefined, role: Role): Role[] | null {
    const s = this.session(token);
    if (!s) return null;
    const left = rolesOf(s).filter((r) => r !== role);
    if (left.length === 0) {
      this.endSession(token);
      return [];
    }
    s.roles = left;
    s.role = left.includes('admin') ? 'admin' : left[0]!;
    this.#save();
    return left;
  }

  /** An ended session stays while a match is on a field, for up to SESSION_HOLD_MS past its end. */
  #expired(s: StoredSession, t: number): boolean {
    const end = new Date(s.expiresAt).getTime();
    if (end > t) return false;
    return !(this.#opts.holdOpen?.() === true && t < end + SESSION_HOLD_MS);
  }

  session(token: string | undefined): StoredSession | null {
    if (!token) return null;
    const key = sha256(token);
    const s = this.#sessions.get(key);
    if (!s) return null;
    if (this.#expired(s, this.now().getTime())) {
      this.#sessions.delete(key);
      this.#save();
      return null;
    }
    // With no admin code (codes.json deleted to set it again), no session holds.
    if (!this.hasCode()) {
      this.#sessions.delete(key);
      this.#save();
      return null;
    }
    return s;
  }

  endSession(token: string | undefined): void {
    if (!token) return;
    if (this.#sessions.delete(sha256(token))) this.#save();
  }

  /** Takes a role from every session that holds it; a session left with no role ends. */
  endSessionsOf(role: Role): number {
    let n = 0;
    for (const [k, s] of this.#sessions) {
      const roles = rolesOf(s);
      if (roles.includes(role)) {
        const left = roles.filter((r) => r !== role);
        if (left.length === 0) this.#sessions.delete(k);
        else {
          s.roles = left;
          s.role = left[0]!;
        }
        n += 1;
      }
    }
    if (n > 0) this.#save();
    return n;
  }

  /** Ends every session except the one for `keepToken` (an event switch: roles are proven again for the next event). */
  endAllExcept(keepToken: string | undefined): number {
    const keep = keepToken ? sha256(keepToken) : null;
    let n = 0;
    for (const k of [...this.#sessions.keys()]) {
      if (k === keep) continue;
      this.#sessions.delete(k);
      n += 1;
    }
    if (n > 0) this.#save();
    return n;
  }

  endSessionByRef(ref: string): boolean {
    for (const [k, s] of this.#sessions) {
      if (s.ref === ref) {
        this.#sessions.delete(k);
        this.#save();
        return true;
      }
    }
    return false;
  }

  sessions(): SessionInfo[] {
    this.#prune();
    // One row per role a session holds; signing out by reference ends the whole session.
    return [...this.#sessions.values()].flatMap((s) =>
      rolesOf(s).map((role) => ({ ref: s.ref, role, device: s.device.slice(0, 8), address: s.address, startedAt: s.startedAt, expiresAt: s.expiresAt })),
    );
  }

  roleStatus(): RoleStatus[] {
    const sessions = this.sessions();
    return CODED_ROLES.map((role) => ({ role, label: ROLE_LABELS[role], sessions: sessions.filter((s) => s.role === role).length }));
  }

  #prune(): void {
    const t = this.now().getTime();
    let changed = false;
    for (const [k, s] of this.#sessions) {
      if (this.#expired(s, t)) {
        this.#sessions.delete(k);
        changed = true;
      }
    }
    if (changed) this.#save();
  }

  #save(): void {
    this.machine.writeJson('sessions.json', Object.fromEntries(this.#sessions));
  }
}
