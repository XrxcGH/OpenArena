/**
 * Roles and codes. Fieldside ships with no codes: the admin code is set first,
 * on the Fieldside computer, and the admin sets the others.
 *
 * - Codes are stored as salted scrypt hashes in the machine folder, never in
 *   the event folder, a backup, an export, or the log.
 * - Codes arrive only in POST bodies.
 * - Sessions end at local midnight or after 16 hours, whichever is sooner.
 *   Changing a code signs out every session that used it.
 * - Five wrong codes from one device at one door lock that device at that door
 *   for 60 seconds, doubling to a 15-minute cap, with a 250 ms delay on every
 *   miss. The device is a server-issued token, never an address.
 */

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { CODED_ROLES, ROLE_LABELS, codeProblems, type Role } from '@fieldside/domain';
import { atomicWrite } from '../folder.js';

export type CodedRole = (typeof CODED_ROLES)[number];

interface StoredCode {
  salt: string;
  hash: string;
  n: number;
  setAt: string;
}

interface CodeFile {
  version: 1;
  codes: Partial<Record<CodedRole, StoredCode>>;
}

const KEY_LENGTH = 32;
export const SCRYPT_N = 16384;

export function isCodedRole(role: unknown): role is CodedRole {
  return typeof role === 'string' && (CODED_ROLES as readonly string[]).includes(role);
}

export class CodeStore {
  #codes: CodeFile;

  constructor(
    private readonly file: string,
    private readonly n: number = SCRYPT_N,
  ) {
    this.#codes = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as CodeFile) : { version: 1, codes: {} };
  }

  has(role: CodedRole): boolean {
    return this.#codes.codes[role] !== undefined;
  }

  /** Roles that have a code. */
  roles(): CodedRole[] {
    return CODED_ROLES.filter((r) => this.has(r));
  }

  verify(role: CodedRole, code: string): boolean {
    const stored = this.#codes.codes[role];
    if (!stored || typeof code !== 'string') return false;
    const hash = scryptSync(code, Buffer.from(stored.salt, 'base64'), KEY_LENGTH, { N: stored.n });
    return timingSafeEqual(hash, Buffer.from(stored.hash, 'base64'));
  }

  /** Plain sentences for why this code cannot be set; empty when it can. */
  problems(role: CodedRole, code: string): string[] {
    const problems = codeProblems(role, code);
    for (const other of this.roles()) {
      if (other === role) continue;
      // The announcer code may equal the desk code when the admin chooses; no other two roles may share a code.
      const sharedOk = (role === 'talent' && other === 'desk') || (role === 'desk' && other === 'talent');
      if (!sharedOk && this.verify(other, code)) problems.push(`That code is already the ${ROLE_LABELS[other]} code. Each role needs its own code.`);
    }
    return problems;
  }

  set(role: CodedRole, code: string, now: Date): string[] {
    const problems = this.problems(role, code);
    if (problems.length > 0) return problems;
    const salt = randomBytes(16);
    const hash = scryptSync(code, salt, KEY_LENGTH, { N: this.n });
    this.#codes.codes[role] = { salt: salt.toString('base64'), hash: hash.toString('base64'), n: this.n, setAt: now.toISOString() };
    atomicWrite(this.file, `${JSON.stringify(this.#codes, null, 2)}\n`);
    return [];
  }
}

export interface Session {
  token: string;
  roles: Role[];
  createdAt: number;
  expiresAt: number;
}

export const SESSION_MAX_MS = 16 * 60 * 60 * 1000;

/** Next local midnight after `ms`. */
export function nextLocalMidnight(ms: number): number {
  const d = new Date(ms);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

export class Sessions {
  #byToken = new Map<string, Session>();

  constructor(private readonly now: () => number = Date.now) {}

  get(token: string | undefined): Session | null {
    if (!token) return null;
    const s = this.#byToken.get(token);
    if (!s) return null;
    if (this.now() >= s.expiresAt) {
      this.#byToken.delete(token);
      return null;
    }
    return s;
  }

  /** Adds a role to the session (creating one when needed) and returns it. */
  grant(token: string | undefined, role: Role): Session {
    const existing = this.get(token);
    if (existing) {
      if (!existing.roles.includes(role)) existing.roles.push(role);
      return existing;
    }
    const t = this.now();
    const session: Session = { token: randomBytes(24).toString('base64url'), roles: [role], createdAt: t, expiresAt: Math.min(t + SESSION_MAX_MS, nextLocalMidnight(t)) };
    this.#byToken.set(session.token, session);
    return session;
  }

  end(token: string | undefined): void {
    if (token) this.#byToken.delete(token);
  }

  /** Signs out every session holding `role` (its code changed). */
  revokeRole(role: Role): void {
    for (const s of this.#byToken.values()) s.roles = s.roles.filter((r) => r !== role);
  }
}

export const LOCK_AFTER_MISSES = 5;
export const LOCK_FIRST_MS = 60_000;
export const LOCK_CAP_MS = 15 * 60_000;
export const MISS_DELAY_MS = 250;

interface LockState {
  misses: number;
  locks: number;
  until: number;
}

export interface LockoutRow {
  device: string;
  door: string;
  until: number;
  misses: number;
}

export class Lockouts {
  #byKey = new Map<string, LockState>();

  constructor(private readonly now: () => number = Date.now) {}

  #key(device: string, door: string): string {
    return `${device}|${door}`;
  }

  /** Milliseconds left on a lock, or 0. */
  lockedFor(device: string, door: string): number {
    const s = this.#byKey.get(this.#key(device, door));
    return s ? Math.max(0, s.until - this.now()) : 0;
  }

  /** Records a miss; returns the lock length started by it, or 0. */
  miss(device: string, door: string): number {
    const key = this.#key(device, door);
    const s = this.#byKey.get(key) ?? { misses: 0, locks: 0, until: 0 };
    s.misses += 1;
    let lock = 0;
    if (s.misses >= LOCK_AFTER_MISSES) {
      lock = Math.min(LOCK_CAP_MS, LOCK_FIRST_MS * 2 ** s.locks);
      s.locks += 1;
      s.misses = 0;
      s.until = this.now() + lock;
    }
    this.#byKey.set(key, s);
    return lock;
  }

  /** A correct code clears only its own door. */
  succeed(device: string, door: string): void {
    this.#byKey.delete(this.#key(device, door));
  }

  clear(device: string, door: string): boolean {
    return this.#byKey.delete(this.#key(device, door));
  }

  list(): LockoutRow[] {
    const t = this.now();
    return [...this.#byKey.entries()]
      .filter(([, s]) => s.until > t || s.misses > 0)
      .map(([key, s]) => {
        const [device, door] = key.split('|') as [string, string];
        return { device, door, until: s.until, misses: s.misses };
      });
  }
}
