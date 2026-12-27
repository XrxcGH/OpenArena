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
 *   address. Thirty in an hour from the whole network never close sign-in:
 *   they slow it, to one check at a time and one every 45 seconds after a wrong
 *   code. The address with the fewest wrong codes in 16 hours goes first; of
 *   equal ones, the latest to miss, then by chance. A right code costs nothing.
 * - While it is slowed, the first code from an address with no wrong code in 16
 *   hours does not wait, until 50 of those were wrong in 4 hours. So a new
 *   tablet with the right code signs in at once, and a script uses each of its
 *   addresses up with one guess. Someone with more than about 50 addresses can
 *   still make a new tablet wait, for as long as addresses last.
 * - So the network gets at most about 160 wrong codes in its first hour, and
 *   about 95 an hour after it, however many addresses and cookies it uses.
 * - A code that waits is answered within 50 seconds, and leaves the line when
 *   its page goes.
 * - A device that is signed in, or that signed in with the current code, skips
 *   the address and network limits, and keeps its own. OpenArena keeps that
 *   list; nothing a device says about itself puts it there.
 * - This computer has its own count (thirty) and its own check slots, so the
 *   network can never lock it out. The admin can clear any of these, and the
 *   desk can clear the network ones.
 * - A code is the same with or without spaces at its ends (cleanCode). A code
 *   that beta 7 or older saved with them still signs in, and is saved again
 *   without them the first time it does.
 */

import { createHash, randomBytes, randomInt, scrypt as scryptCb, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { CODED_ROLES, DEFAULT_ADMIN_CODE, ROLE_LABELS, cleanCode, codeProblems, isEasyCode, type Role, type LockoutInfo, type RoleStatus, type SessionInfo } from '@openarena/domain';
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

/** Where a code came from. Loopback has its own count and check slots. */
export interface CodeSource {
  address: string;
  loopback: boolean;
  /** Aborts when the request is gone, so its code no longer waits for a turn. */
  gone?: AbortSignal;
  /** The cookie the answer gives a device that had none. A wrong code it sent without one counts there too. */
  issued?: string;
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
/** Wrong codes OpenArena takes from new devices on the network together in NETWORK_WINDOW_MS before it slows them all. */
export const DOOR_MISS_LIMIT = 30;
export const NETWORK_WINDOW_MS = 3600_000;
/** While the network is slowed: how long after a wrong code the next code from a new device is checked. */
export const SLOW_GAP_MS = 45_000;
/** While the network is slowed: wrong codes that were the first from their address, checked with no gap, in FIRST_TRY_WINDOW_MS. */
export const FIRST_TRY_LIMIT = 50;
export const FIRST_TRY_WINDOW_MS = 4 * 3600_000;
/** How long an address's wrong codes count for whose turn is next. */
export const ADDRESS_MEMORY_MS = 16 * 3600_000;
/** How long a new device's code waits for its turn before OpenArena asks for it again. A little longer than the gap, so a code never misses its turn. */
export const CHECK_WAIT_MS = 50_000;
/** Codes from one address that are checked at the same time, and that wait at the same time. */
export const ADDRESS_CONCURRENT_CHECKS = 2;
/** Devices OpenArena remembers as having signed in with the current code. */
const KNOWN_DEVICES_MAX = 500;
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
/** How long past its end a session is held while a match is on a field. */
export const SESSION_HOLD_MS = 2 * 3600_000;

export const ACCESS_SAYS = {
  codesUnreadable:
    'OpenArena cannot read its codes file, so no one can sign in with the admin code until it is fixed. Nothing was reset, and signed-in devices stay signed in. Copy codes.json.bak over codes.json in the machine folder, or delete codes.json to set the admin code again, then restart OpenArena.',
  codesFromCopy: 'OpenArena could not read its codes file and used the copy saved with the last change.',
  noCode: 'No admin code is set yet. Set it in setup on the OpenArena computer.',
  deviceLocked: (time: string) => `This device is locked out until ${time}, after too many wrong codes. Wait, or ask the admin to clear it.`,
  addressLocked: (addr: string, time: string) =>
    `Too many wrong codes came from ${addr}. Devices at that address can try again at ${time}, or the admin clears it on Roles and access.`,
  networkSlow: 'Sign-in is slow right now, after many wrong codes on the network. Try again in a minute, or ask the desk to clear it on Roles and access.',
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

export type CheckResult = { ok: true } | { ok: false; says: string; lockedUntil?: string };

export interface AccessOptions {
  /** The open event's time zone; sessions end at its midnight. */
  timeZone?: () => string | null;
  /** True while a match is on a field, so a session that ends then is held. */
  holdOpen?: () => boolean;
}

/** codes.json. An older version also kept a code for each role here; those are dropped. */
type CodeFile = { admin?: StoredCode };

/** A code from a new device on the network, waiting for its turn. */
interface Waiting {
  device: string;
  address: string;
  /** Refused, or whether it goes with no gap, as the first code from its address. */
  go: (turn: { refused: CheckResult } | { first: boolean }) => void;
}

const windowOf = (source: string) => (source === NETWORK_DEVICES ? NETWORK_WINDOW_MS : DOOR_WINDOW_MS);
const missLimit = (source: string) => (source === NETWORK_DEVICES ? DOOR_MISS_LIMIT : source === THIS_COMPUTER ? LOOPBACK_MISS_LIMIT : ADDRESS_MISS_LIMIT);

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
  /** Each device's wrong codes and lock. */
  #doors = new Map<string, DoorState>();
  /** Times of recent wrong codes from each network address, from this computer, and from the whole network together. */
  #misses = new Map<string, number[]>();
  /** Checks running now, for this computer and for devices that signed in before. */
  #checking = new Map<string, number>();
  /** Devices that signed in with the current code. Server-held, so a device cannot claim it. */
  #known = new Set<string>();
  /** Codes from new devices on the network: the addresses being checked now, and those that wait. */
  #running: Array<{ address: string; first: boolean }> = [];
  #waiting: Waiting[] = [];
  /** Each network address's wrong codes in ADDRESS_MEMORY_MS, for whose turn is next. Clearing the network's count keeps them. */
  #record = new Map<string, { misses: number; lastAt: number }>();
  /** Times of the wrong codes that went with no gap. */
  #firstMisses: number[] = [];
  /** While the network is slowed, no new device's code is checked before this. */
  #slowUntil = 0;
  #slowTimer = false;
  #closed = false;
  /** The disk refused the last save of the sessions. */
  #unsaved = false;
  /** New codes on their way to the disk. The clean form of the old one never goes over them. */
  #setting = 0;

  constructor(
    private readonly machine: MachineStore,
    private readonly now: () => Date = () => new Date(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    private readonly opts: AccessOptions = {},
  ) {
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

  /** A device's wrong codes. They are kept only once the device misses, so signing in never grows the map. */
  #door(device: string): DoorState {
    return this.#doors.get(device) ?? { misses: 0, locks: 0, lockedUntil: 0, lastMissAt: 0 };
  }

  /** One source's wrong codes within the window; the list is dropped once empty. */
  #recent(source: string, t: number): number[] {
    const recent = (this.#misses.get(source) ?? []).filter((at) => at > t - windowOf(source));
    if (recent.length > 0) this.#misses.set(source, recent);
    else this.#misses.delete(source);
    return recent;
  }

  /** Forgets devices with no lock and no miss in the last 15 minutes. */
  #pruneDoors(t: number): void {
    for (const [k, d] of this.#doors) {
      if (d.lockedUntil + LOCK_CAP_MS <= t && d.lastMissAt + LOCK_CAP_MS <= t) this.#doors.delete(k);
    }
    for (const [k, r] of this.#record) if (r.lastAt + ADDRESS_MEMORY_MS <= t) this.#record.delete(k);
  }

  /** The time of day at the event, not where this computer thinks it is. */
  #timeLabel(t: number | Date): string {
    return new Date(t).toLocaleTimeString('en-US', { timeZone: this.opts.timeZone?.() ?? undefined });
  }

  /** Checks the admin code for one device, with the lockout schedule. A check with no source counts as this computer. */
  async check(device: string, code: string, source: CodeSource = { address: 'loopback', loopback: true }): Promise<CheckResult> {
    if (this.#codesFault) return { ok: false, says: this.#codesFault };
    const t = this.now().getTime();
    this.#pruneDoors(t);
    const door = this.#door(device);
    if (door.lockedUntil > t) return { ok: false, says: ACCESS_SAYS.deviceLocked(this.#timeLabel(door.lockedUntil)), lockedUntil: new Date(door.lockedUntil).toISOString() };
    if (!this.#code) return { ok: false, says: ACCESS_SAYS.noCode };
    if (this.#closed) return { ok: false, says: ACCESS_SAYS.busy };
    const known = !source.loopback && this.#known.has(device);
    if (!source.loopback && !known) return this.#checkNew(device, code, source.address.replace(/^::ffff:/, ''), t, source);
    const slotKey = source.loopback ? 'loopback' : 'known';
    const checking = this.#checking.get(slotKey) ?? 0;
    if (source.loopback) {
      const recent = this.#recent(THIS_COMPUTER, t);
      if (recent.length + checking >= LOOPBACK_MISS_LIMIT) {
        const until = new Date((recent[0] ?? t) + DOOR_WINDOW_MS);
        return { ok: false, says: ACCESS_SAYS.thisComputerLocked(this.#timeLabel(until)), lockedUntil: until.toISOString() };
      }
    }
    if (checking >= DOOR_CONCURRENT_CHECKS) return { ok: false, says: ACCESS_SAYS.busy };
    this.#checking.set(slotKey, checking + 1);
    try {
      return await this.#checkOne(device, code, source.loopback ? [THIS_COMPUTER] : [], false, source.issued);
    } finally {
      const left = (this.#checking.get(slotKey) ?? 1) - 1;
      if (left > 0) this.#checking.set(slotKey, left);
      else this.#checking.delete(slotKey);
    }
  }

  /** The refusal for an address with too many wrong codes, counting the ones being checked now, or null. */
  #addressLocked(address: string, t: number): CheckResult | null {
    const recent = this.#recent(address, t);
    if (recent.length + this.#runningFrom(address) < ADDRESS_MISS_LIMIT) return null;
    const until = new Date((recent[0] ?? t) + DOOR_WINDOW_MS);
    return { ok: false, says: ACCESS_SAYS.addressLocked(address, this.#timeLabel(until)), lockedUntil: until.toISOString() };
  }

  /** A code from a device on the network that has not signed in with the current code: it takes its turn. */
  async #checkNew(device: string, code: string, address: string, t: number, { gone, issued }: CodeSource): Promise<CheckResult> {
    const locked = this.#addressLocked(address, t);
    if (locked) return locked;
    const later = (): CheckResult => ({ ok: false, says: this.#slow(this.now().getTime()) ? ACCESS_SAYS.networkSlow : ACCESS_SAYS.busy });
    if (gone?.aborted || this.#waiting.filter((w) => w.address === address).length >= ADDRESS_CONCURRENT_CHECKS) return later();
    const turn = await new Promise<Parameters<Waiting['go']>[0]>((resolve) => {
      const leave = () => {
        const at = this.#waiting.indexOf(waiting);
        if (at >= 0) this.#waiting.splice(at, 1);
        waiting.go({ refused: later() });
      };
      const limit = setTimeout(leave, CHECK_WAIT_MS);
      limit.unref?.();
      gone?.addEventListener('abort', leave, { once: true });
      const waiting: Waiting = {
        device,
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
    if ('refused' in turn) return turn.refused;
    try {
      const r = await this.#checkOne(device, code, [address, NETWORK_DEVICES], turn.first, issued);
      if (r.ok) this.#record.delete(address);
      return r;
    } finally {
      this.#running.splice(this.#running.findIndex((x) => x.address === address && x.first === turn.first), 1);
      this.#next();
    }
  }

  #runningFrom(address: string): number {
    return this.#running.filter((r) => r.address === address).length;
  }

  #slow(t: number): boolean {
    return this.#recent(NETWORK_DEVICES, t).length >= DOOR_MISS_LIMIT;
  }

  /** Starts as many waiting checks as the limits allow, the address with the fewest wrong codes first. */
  #next(): void {
    while (this.#waiting.length > 0 && !this.#closed) {
      const t = this.now().getTime();
      const slow = this.#slow(t);
      const misses = (w: Waiting) => this.#record.get(w.address)?.misses ?? 0;
      let free = this.#waiting.filter((w) => this.#runningFrom(w.address) < ADDRESS_CONCURRENT_CHECKS);
      let first = false;
      if (slow) {
        const firsts = this.#firstTriesLeft(t) > 0 ? free.filter((w) => misses(w) === 0 && this.#runningFrom(w.address) === 0) : [];
        first = firsts.length > 0;
        if (first) free = firsts;
        else if (this.#running.some((r) => !r.first)) return;
        else if (this.#slowUntil > t) return this.#wake(this.#slowUntil - t);
      } else if (this.#running.length >= DOOR_CONCURRENT_CHECKS || this.#recent(NETWORK_DEVICES, t).length + this.#running.length >= DOOR_MISS_LIMIT) return;
      if (free.length === 0) return;
      const fewest = Math.min(...free.map(misses));
      const lastMiss = (w: Waiting) => this.#record.get(w.address)?.lastAt ?? 0;
      const latest = Math.max(...free.filter((w) => misses(w) === fewest).map(lastMiss));
      // Of equal ones, the latest to miss: a person who just mistyped, not an address a script used up before. Then by
      // chance, so a script that is always in line first gains nothing from it.
      const equal = free.filter((w) => misses(w) === fewest && lastMiss(w) === latest);
      const pick = equal[randomInt(equal.length)]!;
      this.#waiting.splice(this.#waiting.indexOf(pick), 1);
      const door = this.#door(pick.device);
      const refused: CheckResult | null =
        door.lockedUntil > t ? { ok: false, says: ACCESS_SAYS.deviceLocked(this.#timeLabel(door.lockedUntil)), lockedUntil: new Date(door.lockedUntil).toISOString() } : this.#addressLocked(pick.address, t);
      if (!refused) this.#running.push({ address: pick.address, first });
      pick.go(refused ? { refused } : { first });
    }
  }

  /** How many more first codes may go with no gap now. */
  #firstTriesLeft(t: number): number {
    this.#firstMisses = this.#firstMisses.filter((at) => at > t - FIRST_TRY_WINDOW_MS);
    const running = this.#running.filter((r) => r.first).length;
    return Math.min(FIRST_TRY_LIMIT - this.#firstMisses.length - running, DOOR_CONCURRENT_CHECKS - running);
  }

  /** Looks at the waiting checks again after the gap. */
  #wake(ms: number): void {
    if (this.#slowTimer) return;
    this.#slowTimer = true;
    const until = this.#slowUntil;
    void this.sleep(ms).then(() => {
      this.#slowTimer = false;
      if (this.#slowUntil === until) this.#slowUntil = 0;
      this.#next();
    });
  }

  /** The core is closing: every waiting check ends, and nothing more is written. */
  close(): void {
    this.#closed = true;
    for (const w of this.#waiting.splice(0)) w.go({ refused: { ok: false, says: ACCESS_SAYS.busy } });
  }

  async #checkOne(device: string, code: string, sources: string[], first = false, issued?: string): Promise<CheckResult> {
    const setting = this.#codeSets;
    // A code that was changed while this one was being checked is not the code anymore.
    if (typeof code === 'string' && code.length > 0 && code.length <= 256 && (await this.#matches(code)) && setting === this.#codeSets) {
      this.#doors.delete(device);
      this.#know(device);
      return { ok: true };
    }
    await this.sleep(MISS_DELAY_MS);
    const missAt = this.now().getTime();
    for (const s of sources) this.#misses.set(s, [...this.#recent(s, missAt), missAt]);
    if (sources.includes(NETWORK_DEVICES)) {
      const address = sources[0]!;
      this.#record.set(address, { misses: (this.#record.get(address)?.misses ?? 0) + 1, lastAt: missAt });
      if (first) this.#firstMisses.push(missAt);
      else this.#slowUntil = missAt + SLOW_GAP_MS;
    }
    const door = this.#door(device);
    this.#doors.set(device, door);
    door.lastMissAt = missAt;
    door.misses += 1;
    if (issued && device.startsWith('no-cookie:')) this.#doors.set(issued, { ...this.#door(issued), misses: 1, lastMissAt: missAt });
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
      if (recent.length >= missLimit(device)) out.push({ device, until: new Date(recent[recent.length - missLimit(device)]! + windowOf(device)).toISOString(), misses: recent.length });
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
    if (deviceRef) this.#record.delete(deviceRef);
    this.#next();
    if (lanOnly) return n;
    for (const [k, d] of this.#doors) {
      if (!deviceRef || k.startsWith(deviceRef)) {
        if (d.lockedUntil > 0 || d.misses > 0) n += 1;
        this.#doors.delete(k);
      }
    }
    return n;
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
