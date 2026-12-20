/**
 * Codes, sessions, and lockouts.
 *
 * - Fieldside ships with no codes. Each is set by a person: the admin code in
 *   the first-run wizard, the rest on the Roles and access page.
 * - Codes are stored as salted scrypt hashes in the machine folder, never in
 *   an event folder, and are never logged.
 * - Codes arrive only in POST bodies. Sessions are HttpOnly, SameSite=Lax
 *   cookies that end at local midnight or after 16 hours, whichever is first.
 * - Five wrong codes from one device at one door lock that device at that
 *   door for 60 seconds, doubling on each repeat to a 15 minute cap, with a
 *   250 ms delay on every miss. The device is a server-issued token, never an
 *   address. A correct code clears only its own door.
 */

import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { CODED_ROLES, ROLE_LABELS, codeProblems, type Role, type LockoutInfo, type RoleStatus, type SessionInfo } from '@fieldside/domain';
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

interface DoorState {
  misses: number;
  locks: number;
  lockedUntil: number;
}

export const LOCK_AFTER_MISSES = 5;
export const FIRST_LOCK_MS = 60_000;
export const LOCK_CAP_MS = 15 * 60_000;
export const MISS_DELAY_MS = 250;
export const SESSION_MAX_MS = 16 * 3600_000;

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

export function sessionExpiry(start: Date): Date {
  return new Date(Math.min(nextLocalMidnight(start).getTime(), start.getTime() + SESSION_MAX_MS));
}

/** Every role a stored session holds. */
export function rolesOf(s: Pick<StoredSession, 'role' | 'roles'>): Role[] {
  return s.roles && s.roles.length > 0 ? s.roles : [s.role];
}

export type CheckResult = { ok: true } | { ok: false; says: string; lockedUntil?: string };

export class AccessStore {
  #codes: Partial<Record<CodedRole, StoredCode>>;
  #sessions: Map<string, StoredSession>;
  #doors = new Map<string, DoorState>();

  constructor(
    private readonly machine: MachineStore,
    private readonly now: () => Date = () => new Date(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    this.#codes = machine.readJson<Partial<Record<CodedRole, StoredCode>>>('codes.json') ?? {};
    const stored = machine.readJson<Record<string, StoredSession>>('sessions.json') ?? {};
    this.#sessions = new Map(Object.entries(stored));
    this.#prune();
  }

  hasCode(role: CodedRole): boolean {
    return Boolean(this.#codes[role]);
  }

  /** Sets a code after the shared rules check it. Signs out every session of that role. */
  async setCode(role: CodedRole, code: string): Promise<{ ok: true } | { ok: false; problems: string[] }> {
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
    this.machine.writeJson('codes.json', this.#codes);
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

  #door(device: string, role: Role): DoorState {
    const k = `${device}|${role}`;
    let d = this.#doors.get(k);
    if (!d) {
      d = { misses: 0, locks: 0, lockedUntil: 0 };
      this.#doors.set(k, d);
    }
    return d;
  }

  /** Checks a code at one door for one device, with the lockout schedule. */
  async check(device: string, role: CodedRole, code: string): Promise<CheckResult> {
    const door = this.#door(device, role);
    const t = this.now().getTime();
    if (door.lockedUntil > t) {
      return { ok: false, says: `This device is locked out of the ${ROLE_LABELS[role]} door until ${new Date(door.lockedUntil).toLocaleTimeString('en-US')}, after too many wrong codes. Wait, or ask the admin to clear it.`, lockedUntil: new Date(door.lockedUntil).toISOString() };
    }
    if (!this.#codes[role]) return { ok: false, says: `No ${ROLE_LABELS[role]} code is set yet. The admin sets it on the Roles and access page.` };
    if (typeof code === 'string' && code.length > 0 && code.length <= 256 && (await this.#matches(role, code))) {
      this.#doors.delete(`${device}|${role}`);
      return { ok: true };
    }
    await this.sleep(MISS_DELAY_MS);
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
    return out;
  }

  /** Clears one device's lock (by its short reference), or every lock. */
  clearLockouts(deviceRef?: string): number {
    let n = 0;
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
    const expiresAt = sessionExpiry(start);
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
    this.#save();
    return true;
  }

  session(token: string | undefined): StoredSession | null {
    if (!token) return null;
    const s = this.#sessions.get(sha256(token));
    if (!s) return null;
    if (new Date(s.expiresAt).getTime() <= this.now().getTime()) {
      this.#sessions.delete(sha256(token));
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
      if (new Date(s.expiresAt).getTime() <= t) {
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
