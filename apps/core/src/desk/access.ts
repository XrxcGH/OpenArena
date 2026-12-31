/**
 * The admin code and sessions.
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
 * - Nothing locks anyone out: tries are unlimited, and a code is never refused
 *   for the wrong ones before it. A wrong code is answered a little late, and
 *   only a few codes are checked at a time, so that the slow hash cannot be
 *   used to flood the computer. Then the answer is to try again in a moment.
 * - The next code is taken at random among those that wait, and one address has
 *   at most two in line, so a script cannot keep out a person at another
 *   address, also one who mistyped, however long the line is. Devices behind one
 *   router share its two places, so a script there can keep a new one waiting.
 * - The wrong codes of the last 10 minutes are counted for the desk, in memory.
 *   The count slows and locks nobody.
 * - A code is the same with or without spaces at its ends (cleanCode). A code
 *   that beta 7 or older saved with them still signs in, and is saved again
 *   without them the first time it does.
 */

import { createHash, randomBytes, randomInt, scrypt as scryptCb, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { CODED_ROLES, DEFAULT_ADMIN_CODE, ROLE_LABELS, WRONG_CODES_ALARM, WRONG_CODES_MS, cleanCode, codeProblems, isEasyCode, type Role, type RoleStatus, type SessionInfo, type WrongCodesInfo } from '@openarena/domain';
import type { MachineStore } from './machine.js';
import { sessionExpiry } from './sessionEnd.js';

interface StoredCode {
  salt: string;
  hash: string;
  N: number;
  r: number;
  p: number;
  setAt: string;
  /** 2 when the hash is of the clean code. Absent from beta 7 and older, which kept the code as it was typed. */
  v?: 2;
  /** Whether the code is one a stranger would try early (isEasyCode). Absent until OpenArena has seen the code. */
  easy?: boolean;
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
  /** The tablet of the crew this device is, at one event (allinone/crew-access.ts). */
  seat?: { event: string; seatId: string };
  /** Started by a join link, so this device never typed the code. */
  joined?: true;
  /** The fields whose head referee PIN was typed in this session, at one event. It ends with the session, and with the role. */
  head?: { event: string; fieldIds: string[] };
  /** The desk on a second computer (second-desk.ts), and what it calls itself. */
  secondDesk?: { name: string };
}

/** Where a code came from. Loopback has its own check slots. */
export interface CodeSource {
  address: string;
  loopback: boolean;
  /** Aborts when the request is gone, so its code no longer waits for a turn. */
  gone?: AbortSignal;
}

/**
 * The device a code check is for, the same at every door: the device cookie,
 * or for a request with none, its address, which is never remembered as a
 * device that signed in.
 */
export function codeDevice(req: IncomingMessage): string {
  const cookie = /(?:^|;)\s*fs_device=([A-Za-z0-9_-]{16,64})\s*(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
  return cookie ?? `no-cookie:${(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '')}`;
}

export const MISS_DELAY_MS = 250;
/** How long a new device's code waits for its turn before OpenArena asks for it again. */
export const CHECK_WAIT_MS = 50_000;
/** Codes from one address that are checked at the same time, and that wait at the same time. */
export const ADDRESS_CONCURRENT_CHECKS = 2;
/** Devices OpenArena remembers as having signed in with the current code. */
const KNOWN_DEVICES_MAX = 500;
/** Codes checked at the same time, for the network and for this computer separately. */
export const DOOR_CONCURRENT_CHECKS = 4;
/** How long past its end a session is held while a match is on a field. */
export const SESSION_HOLD_MS = 2 * 3600_000;

export const ACCESS_SAYS = {
  codesUnreadable:
    'OpenArena cannot read its codes file, so no one can sign in with the admin code until it is fixed. Nothing was reset, and signed-in devices stay signed in. Delete codes.json in the machine folder to set the admin code again, then restart OpenArena.',
  codesFromCopy: 'OpenArena could not read its codes file and used the copy saved with the last change.',
  noCode: 'No admin code is set yet. Set it in setup on the OpenArena computer.',
  busy: 'OpenArena is checking other codes. Try again in a moment.',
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

/** The ways beta 7 may have saved a code with something at its ends that nobody sees. Each one costs a slow hash, so the list is short. */
const oldForms = (code: string) => [code, ...[' ', '  ', '   ', '\t', '\u00a0'].flatMap((s) => [code + s, s + code]), ` ${code} `];

/** The default as beta 7 may have saved it. The last one is typed on a keyboard with wide digits. */
const OLD_DEFAULTS = [...oldForms(DEFAULT_ADMIN_CODE), '２０２７'];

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

export type CheckResult = { ok: true } | { ok: false; says: string };

const BUSY: CheckResult = { ok: false, says: ACCESS_SAYS.busy };

export interface AccessOptions {
  /** The open event's time zone; sessions end at its midnight. */
  timeZone?: () => string | null;
  /** True while a match is on a field, so a session that ends then is held. */
  holdOpen?: () => boolean;
  /** Where wrong codes are counted, to count them with another store's. */
  wrong?: WrongCodes;
}

/** codes.json. An older version also kept a code for each role here; those are dropped. */
type CodeFile = { admin?: StoredCode };

/** A code from a new device on the network, waiting for its turn. */
interface Waiting {
  address: string;
  /** Refused, or with null its turn. */
  go: (refused: CheckResult | null) => void;
}

/** The wrong codes of the last WRONG_CODES_MS. The admin code and the head referee PIN share one. */
export class WrongCodes {
  #list: Array<{ at: number; address: string }> = [];
  /** `onMany` ran, and the count has not been below WRONG_CODES_ALARM since. */
  #many = false;

  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly onMany: (seen: WrongCodesInfo) => void = () => {},
  ) {}

  add(address: string): void {
    const at = this.#dropOld();
    this.#list.push({ at, address });
    if (this.#many || this.#list.length < WRONG_CODES_ALARM) return;
    this.#many = true;
    this.onMany(this.recent()!);
  }

  recent(): WrongCodesInfo | null {
    this.#dropOld();
    if (this.#list.length === 0) return null;
    return { count: this.#list.length, addresses: new Set(this.#list.map((w) => w.address)).size };
  }

  #dropOld(): number {
    const t = this.now().getTime();
    const keep = this.#list.findIndex((w) => w.at > t - WRONG_CODES_MS);
    this.#list.splice(0, keep < 0 ? this.#list.length : keep);
    if (this.#list.length < WRONG_CODES_ALARM) this.#many = false;
    return t;
  }
}

export class AccessStore {
  #code: StoredCode | null;
  /** The code is the public default, so robot control stays off. */
  #isDefault: boolean;
  /** Counts the times the code was set. */
  #codeSets = 0;
  /** Set when codes.json and its copy cannot be read: no code is accepted until it is fixed. */
  #codesFault: string | null = null;
  /** Set when codes.json could not be read and its copy was used. */
  #codesNote: string | null = null;
  #sessions: Map<string, StoredSession>;
  /** Checks running now, for this computer and for devices that signed in before. */
  #checking = new Map<string, number>();
  /** Devices that signed in with the current code. Server-held, so a device cannot claim it. */
  #known = new Set<string>();
  /** Codes from new devices on the network: the addresses being checked now, and those that wait. */
  #running: string[] = [];
  #waiting: Waiting[] = [];
  #closed = false;
  /** The disk refused the last save of the sessions. */
  #unsaved = false;
  /** New codes on their way to the disk. The clean form of the old one never goes over them. */
  #setting = 0;
  #wrong: WrongCodes;

  constructor(
    private readonly machine: MachineStore,
    private readonly now: () => Date = () => new Date(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    private readonly opts: AccessOptions = {},
  ) {
    this.#wrong = opts.wrong ?? new WrongCodes(now);
    this.#code = this.#loadCode();
    this.#isDefault = this.#code !== null && this.#loadDefault(this.#code);
    const stored = machine.readJson<Record<string, StoredSession>>('sessions.json') ?? {};
    this.#sessions = new Map(Object.entries(stored));
    for (const s of this.#sessions.values()) if (!s.joined) this.#know(s.device);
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

  /** True when the stored code is the default. One that beta 7 saved with a space is saved again without it. */
  #loadDefault(stored: StoredCode): boolean {
    if (stored.v === 2) return matchesSync(stored, DEFAULT_ADMIN_CODE);
    const form = OLD_DEFAULTS.find((f) => matchesSync(stored, f));
    if (form === undefined) return false;
    const salt = randomBytes(16);
    this.#keepClean(stored, salt, scryptSync(DEFAULT_ADMIN_CODE, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 }), true);
    return true;
  }

  /** Puts the clean form of an older code in its place. The code itself does not change, so every session stays. */
  #keepClean(old: StoredCode, salt: Buffer, hash: Buffer, easy: boolean): void {
    this.#code = { salt: salt.toString('base64'), hash: hash.toString('base64'), N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, setAt: old.setAt, v: 2, easy };
    // A full disk: the older form stays in the file and is read the same way at the next start.
    if (!this.#setting) this.machine.saveJson('codes.json', { admin: this.#code }, { mirror: true }).catch(() => undefined);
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

  /** Changes with every change of the admin code. */
  codeStamp(): string {
    return this.#code?.setAt ?? '';
  }

  /** True while the code is one a stranger would try early, or OpenArena has not seen it yet. Robot control needs false. */
  codeTooEasy(): boolean {
    return this.#isDefault || this.#code?.easy !== false;
  }

  /** Sets the admin code after the shared rules check it. Signs out every session except the one for `keepToken`. */
  async setCode(typed: string, keepToken?: string): Promise<{ ok: true } | { ok: false; problems: string[] }> {
    if (this.#codesFault) return { ok: false, problems: [this.#codesFault] };
    const code = cleanCode(typed);
    const problems = codeProblems(code);
    if (problems.length > 0) return { ok: false, problems };
    const salt = randomBytes(16);
    const hash = await scrypt(code, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p);
    const admin: StoredCode = { salt: salt.toString('base64'), hash: hash.toString('base64'), N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, setAt: this.now().toISOString(), v: 2, easy: isEasyCode(code) };
    this.#setting += 1;
    try {
      await this.machine.saveJson('codes.json', { admin }, { mirror: true });
    } finally {
      this.#setting -= 1;
    }
    this.#code = admin;
    this.#codeSets += 1;
    this.#isDefault = code === DEFAULT_ADMIN_CODE;
    this.endAllExcept(keepToken);
    this.#known.clear();
    for (const s of this.#sessions.values()) if (!s.joined) this.#know(s.device);
    return { ok: true };
  }

  async #matches(typed: string): Promise<boolean> {
    const stored = this.#code;
    if (!stored) return false;
    const code = cleanCode(typed);
    const is = async (form: string) => sameHash(stored, await scrypt(form, Buffer.from(stored.salt, 'base64'), stored.N, stored.r, stored.p));
    if (stored.v === 2) return is(code);
    // An older code, kept as it was typed: with a space at an end, perhaps.
    for (const form of new Set([typed, ...oldForms(code)])) {
      if (!(await is(form))) continue;
      if (code) {
        const salt = randomBytes(16);
        const hash = await scrypt(code, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p);
        if (this.#code === stored) {
          this.#keepClean(stored, salt, hash, isEasyCode(code));
          this.#isDefault = code === DEFAULT_ADMIN_CODE;
        }
      }
      return true;
    }
    return false;
  }

  /** Remembers a device that signed in with the current code. A device with no cookie has no identity to remember. */
  #know(device: string): void {
    if (device.startsWith('no-cookie:')) return;
    this.#known.delete(device);
    this.#known.add(device);
    if (this.#known.size > KNOWN_DEVICES_MAX) this.#known.delete(this.#known.values().next().value!);
  }

  /** Checks the admin code for one device. A check with no source counts as this computer. */
  async check(device: string, code: string, source: CodeSource = { address: 'loopback', loopback: true }): Promise<CheckResult> {
    if (this.#codesFault) return { ok: false, says: this.#codesFault };
    if (!this.#code) return { ok: false, says: ACCESS_SAYS.noCode };
    if (this.#closed) return BUSY;
    const known = !source.loopback && this.#known.has(device);
    if (!source.loopback && !known) return this.#checkNew(device, code, source.address.replace(/^::ffff:/, ''), source.gone);
    const slotKey = source.loopback ? 'loopback' : 'known';
    const checking = this.#checking.get(slotKey) ?? 0;
    if (checking >= DOOR_CONCURRENT_CHECKS) return BUSY;
    this.#checking.set(slotKey, checking + 1);
    try {
      return await this.#checkOne(device, code, source.loopback ? 'loopback' : source.address.replace(/^::ffff:/, ''));
    } finally {
      const left = (this.#checking.get(slotKey) ?? 1) - 1;
      if (left > 0) this.#checking.set(slotKey, left);
      else this.#checking.delete(slotKey);
    }
  }

  /** A code from a device on the network that has not signed in with the current code: it takes its turn. */
  async #checkNew(device: string, code: string, address: string, gone?: AbortSignal): Promise<CheckResult> {
    if (gone?.aborted || this.#waiting.filter((w) => w.address === address).length >= ADDRESS_CONCURRENT_CHECKS) return BUSY;
    const refused = await new Promise<CheckResult | null>((resolve) => {
      const leave = () => {
        const at = this.#waiting.indexOf(waiting);
        if (at >= 0) this.#waiting.splice(at, 1);
        waiting.go(BUSY);
      };
      const limit = setTimeout(leave, CHECK_WAIT_MS);
      limit.unref?.();
      gone?.addEventListener('abort', leave, { once: true });
      const waiting: Waiting = {
        address,
        go: (result) => {
          clearTimeout(limit);
          gone?.removeEventListener('abort', leave);
          resolve(result);
        },
      };
      this.#waiting.push(waiting);
      this.#next();
    });
    if (refused) return refused;
    try {
      return await this.#checkOne(device, code, address);
    } finally {
      this.#running.splice(this.#running.indexOf(address), 1);
      this.#next();
    }
  }

  #runningFrom(address: string): number {
    return this.#running.filter((a) => a === address).length;
  }

  /** Starts as many waiting checks as the limits allow, each taken at random among those whose address has a free slot. */
  #next(): void {
    while (this.#waiting.length > 0 && this.#running.length < DOOR_CONCURRENT_CHECKS && !this.#closed) {
      const free = this.#waiting.filter((w) => this.#runningFrom(w.address) < ADDRESS_CONCURRENT_CHECKS);
      if (free.length === 0) return;
      const pick = free[randomInt(free.length)]!;
      this.#waiting.splice(this.#waiting.indexOf(pick), 1);
      this.#running.push(pick.address);
      pick.go(null);
    }
  }

  /** The core is closing: every waiting check ends, and nothing more is written. */
  close(): void {
    this.#closed = true;
    for (const w of this.#waiting.splice(0)) w.go(BUSY);
  }

  async #checkOne(device: string, code: string, from: string): Promise<CheckResult> {
    const setting = this.#codeSets;
    // A code that was changed while this one was being checked is not the code anymore.
    if (typeof code === 'string' && code.length > 0 && code.length <= 256 && (await this.#matches(code)) && setting === this.#codeSets) {
      this.#know(device);
      return { ok: true };
    }
    await this.sleep(MISS_DELAY_MS);
    this.#wrong.add(from);
    return { ok: false, says: 'That code is not right. Check the code and try again.' };
  }

  /** The wrong codes of the last 10 minutes, or null when there are none. */
  wrongCodes(): WrongCodesInfo | null {
    const recent = this.#wrong.recent();
    return recent && !this.codeTooEasy() ? { ...recent, strong: true } : recent;
  }

  /** `joined`: with a join link and no code, so the device does not count as one that knows the code. */
  startSession(role: Role, device: string, address: string, joined = false, secondDesk?: { name: string }): { token: string; expiresAt: Date } {
    const token = randomBytes(32).toString('base64url');
    const start = this.now();
    const expiresAt = sessionExpiry(start, this.opts.timeZone?.() ?? null);
    this.#sessions.set(sha256(token), { ref: randomBytes(4).toString('hex'), role, roles: [role], device, address, startedAt: start.toISOString(), expiresAt: expiresAt.toISOString(), ...(joined ? { joined } : {}), ...(secondDesk ? { secondDesk } : {}) });
    if (!joined) this.#know(device);
    this.#save();
    return { token, expiresAt };
  }

  /** Adds a role to a live session; false when there is no live session for the token. `typed`: with the admin code. */
  addRole(token: string | undefined, role: Role, typed = false): boolean {
    const s = this.session(token);
    if (!s) return false;
    if (typed) {
      delete s.joined;
      this.#know(s.device);
    }
    const roles = rolesOf(s);
    if (!roles.includes(role)) s.roles = [...roles, role];
    // The admin role reads first, so a device that signed in as Official first still opens the admin-gated pages.
    if (role === 'admin') s.role = 'admin';
    this.#save();
    return true;
  }

  /** Takes a role from a session that keeps another one. */
  dropOther(token: string | undefined, role: Role): void {
    if ((this.session(token)?.roles?.length ?? 0) > 1) this.dropRole(token, role);
  }

  /** Makes this session one tablet of the crew, or with null none. No other session keeps that seat. */
  setSeat(token: string | undefined, seat: { event: string; seatId: string } | null): void {
    const s = this.session(token);
    if (seat) this.freeSeat(seat);
    if (s && seat) s.seat = seat;
    else if (s) delete s.seat;
    this.#save();
  }

  /** Takes a seat from every session that has it. */
  freeSeat(seat: { event: string; seatId: string }): void {
    for (const s of this.#sessions.values()) if (s.seat?.event === seat.event && s.seat.seatId === seat.seatId) delete s.seat;
    this.#save();
  }

  /** This session typed the head referee PIN of a field, or with `on` false gave the job back. */
  setHead(token: string | undefined, event: string, fieldId: string, on: boolean): void {
    const s = this.session(token);
    if (!s) return;
    const fieldIds = (s.head?.event === event ? s.head.fieldIds : []).filter((f) => f !== fieldId);
    s.head = { event, fieldIds: on ? [...fieldIds, fieldId] : fieldIds };
    this.#save();
  }

  /** The device in each seat of an event. */
  seats(event: string): Map<string, string> {
    return new Map([...this.#sessions.values()].filter((s) => s.seat?.event === event).map((s) => [s.seat!.seatId, s.device]));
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
    if (role === 'official' || role === 'desk') delete s.head;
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
        if (role === 'official' || role === 'desk') delete s.head;
      }
      n += 1;
    }
    if (n > 0) this.#save();
    return n;
  }

  /** How many sessions endAllExcept would end. */
  countExcept(keepToken: string | undefined): number {
    return this.#sessions.size - (keepToken && this.#sessions.has(sha256(keepToken)) ? 1 : 0);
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

  secondDeskNames(): string[] {
    this.#prune();
    return [...this.#sessions.values()].flatMap((s) => (s.secondDesk ? [s.secondDesk.name] : []));
  }

  /** Signs out every second desk, or the one with this reference or on this device. `saved`: whether the disk has it. */
  endSecondDesks(only: { ref?: string; device?: string } = {}): { ended: number; saved: Promise<boolean> } {
    let n = 0;
    for (const [k, s] of this.#sessions) {
      if (!s.secondDesk || (only.ref !== undefined && s.ref !== only.ref) || (only.device !== undefined && s.device !== only.device)) continue;
      this.#sessions.delete(k);
      this.#known.delete(s.device);
      n += 1;
    }
    return { ended: n, saved: n > 0 ? this.#save(false) : Promise.resolve(true) };
  }

  endSessionByRef(ref: string): boolean {
    for (const [k, s] of this.#sessions) {
      if (s.ref === ref) {
        this.#sessions.delete(k);
        this.#known.delete(s.device);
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
      rolesOf(s).map((role) => ({ ref: s.ref, role, device: s.device.slice(0, 8), address: s.address, startedAt: s.startedAt, expiresAt: s.expiresAt, ...(s.secondDesk ? { desk: s.secondDesk.name } : {}) })),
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

  /** `claimed` false: whoever asked waits for the disk itself. False when the disk refused it; retrySave then tries again. */
  #save(claimed = true): Promise<boolean> {
    if (this.#closed) return Promise.resolve(false);
    this.#unsaved = false;
    return this.machine.writeLater('sessions.json', Object.fromEntries(this.#sessions), { claimed }).then(
      () => true,
      () => {
        this.#unsaved = true;
        return false;
      },
    );
  }

  /** Saves the sessions the disk refused, so a device that was signed out does not come back with a restart. */
  retrySave(): void {
    if (this.#unsaved) void this.#save(false);
  }
}
