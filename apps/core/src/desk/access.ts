/**
 * Codes, sessions, and lockouts.
 *
 * - OpenArena ships with no codes. Each is set by a person: the admin code in
 *   the first-run wizard, the rest on the Roles and access page.
 * - Codes are stored as salted scrypt hashes in the machine folder, never in
 *   an event folder, and are never logged.
 * - Codes arrive only in POST bodies. Sessions are HttpOnly, SameSite=Lax
 *   cookies that end at midnight in the event's time zone (this computer's
 *   when the event has none) or after 16 hours, whichever is first. A session
 *   that ends while a match is on a field is held for up to 2 more hours.
 * - A codes file that cannot be read fails closed: no one signs in with a
 *   code, and nothing is reset, until it is fixed. Every change also writes
 *   codes.json.bak, which is used when codes.json is damaged.
 * - Five wrong codes from one device at one door lock that device at that
 *   door for 60 seconds, doubling on each repeat to a 15 minute cap, with a
 *   250 ms delay on every miss. The device is a server-issued token, never an
 *   address. A correct code clears only its own door.
 * - Fifteen wrong codes in 10 minutes from one network address lock that
 *   address at that door, and thirty from the whole network close the door to
 *   the network. This computer has its own count (thirty) and its own check
 *   slots, so the network can never lock it out. The admin can clear any of
 *   these, and the desk can clear the network ones.
 */

import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { CODED_ROLES, ROLE_LABELS, codeProblems, type Role, type LockoutInfo, type RoleStatus, type SessionInfo } from '@openarena/domain';
import type { MachineStore } from './machine.js';

type CodedRole = Exclude<Role, 'viewer'>;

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
  /** Every role this session holds; a device may sign in with more than one code. Absent in older files. */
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
/** Wrong codes one door takes from every device on the network together in DOOR_WINDOW_MS. */
export const DOOR_MISS_LIMIT = 30;
/** Wrong codes one door takes from one network address in DOOR_WINDOW_MS. */
export const ADDRESS_MISS_LIMIT = 15;
/** Wrong codes one door takes from this computer in DOOR_WINDOW_MS. */
export const LOOPBACK_MISS_LIMIT = 30;
export const DOOR_WINDOW_MS = 10 * 60_000;
/** Codes one door checks at the same time, for the network and for this computer separately. */
export const DOOR_CONCURRENT_CHECKS = 4;
/** The device reference a lock on the door for the whole network shows on the Roles and access page. */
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
    'OpenArena cannot read its codes file, so no one can sign in with a code until it is fixed. Nothing was reset, and signed-in devices stay signed in. Copy codes.json.bak over codes.json in the machine folder, or delete codes.json to set every code again, then restart OpenArena.',
  codesFromCopy: 'OpenArena could not read its codes file and used the copy saved with the last change.',
  addressLocked: (role: Role, addr: string, time: string) =>
    `Too many wrong codes came from ${addr} at the ${ROLE_LABELS[role]} door. Devices at that address can try again at ${time}, or the admin clears it on Roles and access.`,
  networkLocked: (role: Role, time: string) =>
    `The ${ROLE_LABELS[role]} door is closed to devices on the network until ${time}, after too many wrong codes. This computer can still sign in. The admin clears it on Roles and access.`,
  thisComputerLocked: (role: Role, time: string) => `This computer has had too many wrong codes at the ${ROLE_LABELS[role]} door. Try again at ${time}.`,
};

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

function scrypt(code: string, salt: Buffer, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(code.normalize('NFC'), salt, SCRYPT.keylen, { N, r, p, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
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

type CodeFile = Partial<Record<CodedRole, StoredCode>>;

export class AccessStore {
  #codes: CodeFile;
  /** Set when codes.json and its copy cannot be read: no code is accepted until it is fixed. */
  #codesFault: string | null = null;
  /** Set when codes.json could not be read and its copy was used. */
  #codesNote: string | null = null;
  #sessions: Map<string, StoredSession>;
  #doors = new Map<string, DoorState>();
  /** Times of recent wrong codes at each door from each network address, and from this computer. */
  #sourceMisses = new Map<string, number[]>();
  /** Times of recent wrong codes at each door from every device on the network together. */
  #lanMisses = new Map<CodedRole, number[]>();
  /** Checks running now, for each door and for the network or this computer. */
  #checking = new Map<string, number>();
  readonly #opts: AccessOptions;

  constructor(
    private readonly machine: MachineStore,
    private readonly now: () => Date = () => new Date(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    opts: AccessOptions = {},
  ) {
    this.#opts = opts;
    this.#codes = this.#loadCodes();
    const stored = machine.readJson<Record<string, StoredSession>>('sessions.json') ?? {};
    this.#sessions = new Map(Object.entries(stored));
    // No prune here: a restart while a match is on a field keeps held sessions. Expired ones go as they are read.
  }

  #loadCodes(): CodeFile {
    const r = this.machine.readJsonResult<CodeFile>('codes.json');
    if (r.state === 'ok') return r.value;
    if (r.state === 'missing') return {};
    const bak = this.machine.readJsonResult<CodeFile>('codes.json.bak');
    if (bak.state === 'ok') {
      this.#codesNote = ACCESS_SAYS.codesFromCopy;
      console.warn(ACCESS_SAYS.codesFromCopy);
      return bak.value;
    }
    this.#codesFault = ACCESS_SAYS.codesUnreadable;
    console.error(ACCESS_SAYS.codesUnreadable);
    return {};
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
  hasCode(role: CodedRole): boolean {
    return this.#codesFault !== null || Boolean(this.#codes[role]);
  }

  /** Sets a code after the shared rules check it. Signs out every session of that role. */
  async setCode(role: CodedRole, code: string): Promise<{ ok: true } | { ok: false; problems: string[] }> {
    if (this.#codesFault) return { ok: false, problems: [this.#codesFault] };
    const problems = codeProblems(role, code);
    // The same code for two roles would let one sign in as the other.
    for (const other of CODED_ROLES) {
      if (other === role || !this.#codes[other]) continue;
      if (await this.#matches(other, code)) problems.push(`That code is already the ${ROLE_LABELS[other]} code. Each role needs its own code.`);
    }
    if (problems.length > 0) return { ok: false, problems };
    const salt = randomBytes(16);
    const hash = await scrypt(code, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p);
    this.#codes[role] = { salt: salt.toString('base64'), hash: hash.toString('base64'), N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, setAt: this.now().toISOString() };
    this.machine.writeJson('codes.json', this.#codes, { mirror: true });
    this.endSessionsOf(role);
    return { ok: true };
  }

  async #matches(role: CodedRole, code: string): Promise<boolean> {
    const stored = this.#codes[role];
    if (!stored) return false;
    const key = await scrypt(code, Buffer.from(stored.salt, 'base64'), stored.N, stored.r, stored.p);
    const want = Buffer.from(stored.hash, 'base64');
    return key.length === want.length && timingSafeEqual(key, want);
  }

  /** A device's door. It is kept only once the device misses, so signing in never grows the map. */
  #door(device: string, role: Role): DoorState {
    return this.#doors.get(`${device}|${role}`) ?? { misses: 0, locks: 0, lockedUntil: 0, lastMissAt: 0 };
  }

  /** Recent times in one miss list within the window; the list is dropped once empty. */
  #recent<K>(map: Map<K, number[]>, key: K, t: number): number[] {
    const recent = (map.get(key) ?? []).filter((at) => at > t - DOOR_WINDOW_MS);
    if (recent.length > 0) map.set(key, recent);
    else map.delete(key);
    return recent;
  }

  /** Forgets device doors with no lock and no miss in the last 15 minutes. */
  #pruneDoors(t: number): void {
    for (const [k, d] of this.#doors) {
      if (d.lockedUntil + LOCK_CAP_MS <= t && d.lastMissAt + LOCK_CAP_MS <= t) this.#doors.delete(k);
    }
  }

  /** Checks a code at one door for one device, with the lockout schedule. A check with no source counts as this computer. */
  async check(device: string, role: CodedRole, code: string, source: CodeSource = { address: 'loopback', loopback: true }): Promise<CheckResult> {
    if (this.#codesFault) return { ok: false, says: this.#codesFault };
    const t = this.now().getTime();
    this.#pruneDoors(t);
    const door = this.#door(device, role);
    if (door.lockedUntil > t) {
      return { ok: false, says: `This device is locked out of the ${ROLE_LABELS[role]} door until ${timeLabel(door.lockedUntil)}, after too many wrong codes. Wait, or ask the admin to clear it.`, lockedUntil: new Date(door.lockedUntil).toISOString() };
    }
    if (!this.#codes[role]) return { ok: false, says: `No ${ROLE_LABELS[role]} code is set yet. The admin sets it on the Roles and access page.` };
    const address = source.address.replace(/^::ffff:/, '');
    const sourceKey = `${role}|${source.loopback ? THIS_COMPUTER : address}`;
    const slotKey = `${role}|${source.loopback ? 'loopback' : 'lan'}`;
    const checking = this.#checking.get(slotKey) ?? 0;
    const fromSource = this.#recent(this.#sourceMisses, sourceKey, t);
    if (fromSource.length + checking >= (source.loopback ? LOOPBACK_MISS_LIMIT : ADDRESS_MISS_LIMIT)) {
      const until = new Date((fromSource[0] ?? t) + DOOR_WINDOW_MS);
      return { ok: false, says: source.loopback ? ACCESS_SAYS.thisComputerLocked(role, timeLabel(until)) : ACCESS_SAYS.addressLocked(role, address, timeLabel(until)), lockedUntil: until.toISOString() };
    }
    if (!source.loopback) {
      const fromLan = this.#recent(this.#lanMisses, role, t);
      if (fromLan.length + checking >= DOOR_MISS_LIMIT) {
        const until = new Date((fromLan[0] ?? t) + DOOR_WINDOW_MS);
        return { ok: false, says: ACCESS_SAYS.networkLocked(role, timeLabel(until)), lockedUntil: until.toISOString() };
      }
    }
    if (checking >= DOOR_CONCURRENT_CHECKS) return { ok: false, says: `OpenArena is checking other codes at the ${ROLE_LABELS[role]} door. Try again in a moment.` };
    this.#checking.set(slotKey, checking + 1);
    try {
      return await this.#checkOne(device, role, code, sourceKey, source.loopback);
    } finally {
      const left = (this.#checking.get(slotKey) ?? 1) - 1;
      if (left > 0) this.#checking.set(slotKey, left);
      else this.#checking.delete(slotKey);
    }
  }

  async #checkOne(device: string, role: CodedRole, code: string, sourceKey: string, loopback: boolean): Promise<CheckResult> {
    if (typeof code === 'string' && code.length > 0 && code.length <= 256 && (await this.#matches(role, code))) {
      this.#doors.delete(`${device}|${role}`);
      return { ok: true };
    }
    await this.sleep(MISS_DELAY_MS);
    const missAt = this.now().getTime();
    this.#sourceMisses.set(sourceKey, [...this.#recent(this.#sourceMisses, sourceKey, missAt), missAt]);
    if (!loopback) this.#lanMisses.set(role, [...this.#recent(this.#lanMisses, role, missAt), missAt]);
    const door = this.#door(device, role);
    this.#doors.set(`${device}|${role}`, door);
    door.lastMissAt = missAt;
    door.misses += 1;
    if (door.misses >= LOCK_AFTER_MISSES) {
      const ms = Math.min(FIRST_LOCK_MS * 2 ** door.locks, LOCK_CAP_MS);
      door.locks += 1;
      door.misses = 0;
      door.lockedUntil = this.now().getTime() + ms;
      return { ok: false, says: `That code is not right. This device is now locked out of the ${ROLE_LABELS[role]} door for ${Math.round(ms / 60_000)} minute${ms === 60_000 ? '' : 's'}.`, lockedUntil: new Date(door.lockedUntil).toISOString() };
    }
    return { ok: false, says: 'That code is not right. Check the code and try again. Five wrong tries lock this device for a while.' };
  }

  lockouts(): LockoutInfo[] {
    const t = this.now().getTime();
    const out: LockoutInfo[] = [];
    for (const [k, d] of this.#doors) {
      if (d.lockedUntil > t) {
        const [device, door] = k.split('|') as [string, Role];
        out.push({ device: device.slice(0, 8), door, until: new Date(d.lockedUntil).toISOString(), misses: d.misses });
      }
    }
    for (const key of [...this.#sourceMisses.keys()]) {
      const recent = this.#recent(this.#sourceMisses, key, t);
      const [door, device] = key.split('|') as [Role, string];
      const limit = device === THIS_COMPUTER ? LOOPBACK_MISS_LIMIT : ADDRESS_MISS_LIMIT;
      if (recent.length >= limit) out.push({ device, door, until: new Date(recent[0]! + DOOR_WINDOW_MS).toISOString(), misses: recent.length });
    }
    for (const role of [...this.#lanMisses.keys()]) {
      const recent = this.#recent(this.#lanMisses, role, t);
      if (recent.length >= DOOR_MISS_LIMIT) out.push({ device: NETWORK_DEVICES, door: role, until: new Date(recent[0]! + DOOR_WINDOW_MS).toISOString(), misses: recent.length });
    }
    return out;
  }

  /**
   * Clears locks. No reference clears every lock (with lanOnly, only the
   * network and address ones). 'network' clears the door-wide network count,
   * an address clears that address, 'this-computer' clears this computer's
   * count, and anything else is a device's short reference.
   */
  clearLockouts(deviceRef?: string, opts: { lanOnly?: boolean } = {}): number {
    const t = this.now().getTime();
    const lanOnly = opts.lanOnly === true;
    let n = 0;
    const clearSources = (match: (device: string) => boolean) => {
      for (const key of [...this.#sourceMisses.keys()]) {
        const device = key.slice(key.indexOf('|') + 1);
        if (!match(device)) continue;
        if (this.#recent(this.#sourceMisses, key, t).length >= (device === THIS_COMPUTER ? LOOPBACK_MISS_LIMIT : ADDRESS_MISS_LIMIT)) n += 1;
        this.#sourceMisses.delete(key);
      }
    };
    const clearLan = () => {
      n += [...this.#lanMisses.keys()].filter((role) => this.#recent(this.#lanMisses, role, t).length >= DOOR_MISS_LIMIT).length;
      this.#lanMisses.clear();
    };
    if (!deviceRef) {
      clearLan();
      clearSources((device) => !lanOnly || device !== THIS_COMPUTER);
      if (lanOnly) return n;
    } else if (deviceRef === NETWORK_DEVICES) {
      clearLan();
      return n;
    } else if (deviceRef === THIS_COMPUTER) {
      if (!lanOnly) clearSources((device) => device === THIS_COMPUTER);
      return n;
    } else if ([...this.#sourceMisses.keys()].some((k) => k.endsWith(`|${deviceRef}`))) {
      clearSources((device) => device === deviceRef);
      return n;
    } else if (lanOnly) return n;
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
    // A role whose code is gone (codes.json deleted to set every code again) is no longer held.
    if (!this.#codesFault) {
      const roles = rolesOf(s);
      const kept = roles.filter((r) => r === 'viewer' || this.#codes[r as CodedRole]);
      if (kept.length !== roles.length) {
        if (kept.length === 0) {
          this.#sessions.delete(key);
          this.#save();
          return null;
        }
        s.roles = kept;
        if (!kept.includes(s.role)) s.role = kept.includes('admin') ? 'admin' : kept[0]!;
        this.#save();
      }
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
    return CODED_ROLES.map((role) => ({ role, label: ROLE_LABELS[role], codeSet: this.hasCode(role), sessions: sessions.filter((s) => s.role === role).length }));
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
