/**
 * Wrong-code counts and locks.
 *
 * - Every wrong code counts once, whichever role it was typed for, so seven
 *   doors never give seven times the guesses.
 * - Five wrong codes from one device lock it for 60 seconds, doubling on each
 *   repeat to a 15 minute cap, with a 250 ms delay on every miss. The device
 *   is a server-issued token, never an address.
 * - Wrong codes also count by network address and for the whole network. This
 *   computer has its own count and check slots, so the network can never lock
 *   it out.
 */

import type { LockoutInfo } from '@openarena/domain';

/** Where a code came from. */
export interface CodeSource {
  address: string;
  loopback: boolean;
}

export type CheckResult = { ok: true } | { ok: false; says: string; lockedUntil?: string };

interface DoorState {
  misses: number;
  locks: number;
  lockedUntil: number;
  lastMissAt: number;
}

const LOCK_AFTER_MISSES = 5;
export const FIRST_LOCK_MS = 60_000;
export const LOCK_CAP_MS = 15 * 60_000;
const MISS_DELAY_MS = 250;
/** Wrong codes taken in DOOR_WINDOW_MS from the whole network, one network address, and this computer. */
export const DOOR_MISS_LIMIT = 30;
const ADDRESS_MISS_LIMIT = 15;
const LOOPBACK_MISS_LIMIT = 30;
export const DOOR_WINDOW_MS = 10 * 60_000;
/** Codes checked at the same time, for the network and for this computer separately. */
export const DOOR_CONCURRENT_CHECKS = 4;
/** The device references the whole network's lock and this computer's lock show on Roles and access. */
export const NETWORK_DEVICES = 'network';
export const THIS_COMPUTER = 'this-computer';

const timeLabel = (t: number | Date) => new Date(t).toLocaleTimeString('en-US');

const SAYS = {
  deviceLocked: (time: string) => `This device is locked out until ${time}, after too many wrong codes. Wait, or ask the admin to clear it.`,
  addressLocked: (addr: string, time: string) =>
    `Too many wrong codes came from ${addr}. Devices at that address can try again at ${time}, or the admin clears it on Roles and access.`,
  networkLocked: (time: string) =>
    `Devices on the network cannot sign in until ${time}, after too many wrong codes. This computer can still sign in. The admin clears it on Roles and access.`,
  thisComputerLocked: (time: string) => `This computer has had too many wrong codes. Try again at ${time}.`,
  busy: 'OpenArena is checking other codes. Try again in a moment.',
  nowLocked: (minutes: number) => `That code is not right. This device is now locked out for ${minutes} minute${minutes === 1 ? '' : 's'}.`,
  wrong: 'That code is not right. Check the code and try again. Five wrong tries lock this device for a while.',
};

const missLimit = (source: string) => (source === NETWORK_DEVICES ? DOOR_MISS_LIMIT : source === THIS_COMPUTER ? LOOPBACK_MISS_LIMIT : ADDRESS_MISS_LIMIT);

const sourceLocked = (source: string, time: string) =>
  source === THIS_COMPUTER ? SAYS.thisComputerLocked(time) : source === NETWORK_DEVICES ? SAYS.networkLocked(time) : SAYS.addressLocked(source, time);

export class Lockouts {
  /** Only devices that have missed, so signing in never grows the map. */
  #doors = new Map<string, DoorState>();
  /** Times of recent wrong codes from each network address, this computer, and the whole network. */
  #misses = new Map<string, number[]>();
  /** Checks running now, for the network and for this computer. */
  #checking = new Map<string, number>();

  constructor(
    private readonly now: () => Date,
    private readonly sleep: (ms: number) => Promise<void>,
  ) {}

  /** Runs one code check for a device, unless it, its address, or the network is locked. */
  async check(device: string, source: CodeSource, matches: () => Promise<boolean>): Promise<CheckResult> {
    const t = this.now().getTime();
    this.#pruneDoors(t);
    const lockedUntil = this.#doors.get(device)?.lockedUntil ?? 0;
    if (lockedUntil > t) return { ok: false, says: SAYS.deviceLocked(timeLabel(lockedUntil)), lockedUntil: new Date(lockedUntil).toISOString() };
    const sources = source.loopback ? [THIS_COMPUTER] : [source.address.replace(/^::ffff:/, ''), NETWORK_DEVICES];
    const slotKey = source.loopback ? 'loopback' : 'lan';
    const checking = this.#checking.get(slotKey) ?? 0;
    for (const s of sources) {
      const recent = this.#recent(s, t);
      if (recent.length + checking < missLimit(s)) continue;
      const until = new Date((recent[0] ?? t) + DOOR_WINDOW_MS);
      return { ok: false, says: sourceLocked(s, timeLabel(until)), lockedUntil: until.toISOString() };
    }
    if (checking >= DOOR_CONCURRENT_CHECKS) return { ok: false, says: SAYS.busy };
    this.#checking.set(slotKey, checking + 1);
    try {
      if (await matches()) {
        this.#doors.delete(device);
        return { ok: true };
      }
      return await this.#miss(device, sources);
    } finally {
      const left = (this.#checking.get(slotKey) ?? 1) - 1;
      if (left > 0) this.#checking.set(slotKey, left);
      else this.#checking.delete(slotKey);
    }
  }

  async #miss(device: string, sources: string[]): Promise<CheckResult> {
    await this.sleep(MISS_DELAY_MS);
    const missAt = this.now().getTime();
    for (const s of sources) this.#misses.set(s, [...this.#recent(s, missAt), missAt]);
    const door = this.#doors.get(device) ?? { misses: 0, locks: 0, lockedUntil: 0, lastMissAt: 0 };
    this.#doors.set(device, door);
    door.lastMissAt = missAt;
    door.misses += 1;
    if (door.misses < LOCK_AFTER_MISSES) return { ok: false, says: SAYS.wrong };
    const ms = Math.min(FIRST_LOCK_MS * 2 ** door.locks, LOCK_CAP_MS);
    door.locks += 1;
    door.misses = 0;
    door.lockedUntil = missAt + ms;
    return { ok: false, says: SAYS.nowLocked(Math.round(ms / 60_000)), lockedUntil: new Date(door.lockedUntil).toISOString() };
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

  list(): LockoutInfo[] {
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
   * Clears every lock, or the one `ref` names: 'network', 'this-computer', an
   * address, or a device's short reference. With lanOnly, only the network and
   * address ones. Returns how many it cleared.
   */
  clear(ref?: string, opts: { lanOnly?: boolean } = {}): number {
    const t = this.now().getTime();
    let n = 0;
    for (const source of [...this.#misses.keys()]) {
      if ((ref && source !== ref) || (opts.lanOnly && source === THIS_COMPUTER)) continue;
      if (this.#recent(source, t).length >= missLimit(source)) n += 1;
      this.#misses.delete(source);
    }
    if (opts.lanOnly) return n;
    for (const [k, d] of this.#doors) {
      if (ref && !k.startsWith(ref)) continue;
      if (d.lockedUntil > 0 || d.misses > 0) n += 1;
      this.#doors.delete(k);
    }
    return n;
  }
}
