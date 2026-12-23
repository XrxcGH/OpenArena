/**
 * The admin code and sessions. Lockouts are in lockouts.ts.
 *
 * - One admin code opens every door; the role a device signs in as decides
 *   what it may do. Until a person sets the code in the first-run wizard, no
 *   code is accepted, the default (2027) included.
 * - The code is stored as a salted scrypt hash in the machine folder, never in
 *   an event folder, and is never logged. It arrives only in POST bodies.
 * - A codes file that cannot be read fails closed: no one signs in with a
 *   code, and nothing is reset, until it is fixed. Every change also writes
 *   codes.json.bak, which is used when codes.json is damaged.
 */

import { createHash, randomBytes, scrypt as scryptCb, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { CODED_ROLES, DEFAULT_ADMIN_CODE, ROLE_LABELS, codeProblems, type Role, type LockoutInfo, type RoleStatus, type SessionInfo } from '@openarena/domain';
import { Lockouts, type CheckResult, type CodeSource } from './lockouts.js';
import type { MachineStore } from './machine.js';
import { sessionExpiry } from './sessionEnd.js';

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
  /** The role that reads first: admin when the session holds it. */
  role: Role;
  /** Every role this session holds; a device may sign in as more than one. Absent in older files. */
  roles?: Role[];
  device: string;
  address: string;
  startedAt: string;
  expiresAt: string;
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

/** How long past its end a session is held while a match is on a field. */
export const SESSION_HOLD_MS = 2 * 3600_000;

export const ACCESS_SAYS = {
  codesUnreadable:
    'OpenArena cannot read its codes file, so no one can sign in with the admin code until it is fixed. Nothing was reset, and signed-in devices stay signed in. Copy codes.json.bak over codes.json in the machine folder, or delete codes.json to set the admin code again, then restart OpenArena.',
  codesFromCopy: 'OpenArena could not read its codes file and used the copy saved with the last change.',
  noCode: 'No admin code is set yet. Set it in setup on the OpenArena computer.',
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

export function rolesOf(s: Pick<StoredSession, 'role' | 'roles'>): Role[] {
  return s.roles && s.roles.length > 0 ? s.roles : [s.role];
}

export interface AccessOptions {
  /** The open event's time zone; sessions end at its midnight. */
  timeZone?: () => string | null;
  /** True while a match is on a field, so a session that ends then is held. */
  holdOpen?: () => boolean;
}

/** codes.json. A code for each role, from an older version, is dropped. */
type CodeFile = { admin?: StoredCode };

export class AccessStore {
  #code: StoredCode | null;
  #isDefault: boolean;
  #codesFault: string | null = null;
  #codesNote: string | null = null;
  #sessions: Map<string, StoredSession>;
  readonly #lockouts: Lockouts;

  constructor(
    private readonly machine: MachineStore,
    private readonly now: () => Date = () => new Date(),
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    private readonly opts: AccessOptions = {},
  ) {
    this.#lockouts = new Lockouts(now, sleep);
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

  /** Checks the admin code for one device, with the lockout schedule. A check with no source counts as this computer. */
  async check(device: string, code: string, source: CodeSource = { address: 'loopback', loopback: true }): Promise<CheckResult> {
    if (this.#codesFault) return { ok: false, says: this.#codesFault };
    if (!this.#code) return { ok: false, says: ACCESS_SAYS.noCode };
    return this.#lockouts.check(device, source, async () => typeof code === 'string' && code.length > 0 && code.length <= 256 && (await this.#matches(code)));
  }

  lockouts(): LockoutInfo[] {
    return this.#lockouts.list();
  }

  clearLockouts(deviceRef?: string, opts: { lanOnly?: boolean } = {}): number {
    return this.#lockouts.clear(deviceRef, opts);
  }

  startSession(role: Role, device: string, address: string): { token: string; expiresAt: Date } {
    const token = randomBytes(32).toString('base64url');
    const start = this.now();
    const expiresAt = sessionExpiry(start, this.opts.timeZone?.() ?? null);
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
    return !(this.opts.holdOpen?.() === true && t < end + SESSION_HOLD_MS);
  }

  session(token: string | undefined): StoredSession | null {
    if (!token) return null;
    const key = sha256(token);
    const s = this.#sessions.get(key);
    if (!s) return null;
    // With no admin code (codes.json deleted to set it again), no session holds.
    if (this.#expired(s, this.now().getTime()) || !this.hasCode()) {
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
      if (!roles.includes(role)) continue;
      const left = roles.filter((r) => r !== role);
      if (left.length === 0) this.#sessions.delete(k);
      else {
        s.roles = left;
        s.role = left[0]!;
      }
      n += 1;
    }
    if (n > 0) this.#save();
    return n;
  }

  /** Ends every session except the one for `keepToken`. */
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
