/**
 * The desk on a second computer. Off until a person turns it on at the OpenArena
 * computer with the admin code, and only with a code that is hard to guess.
 *
 * - It opens over the event network's HTTPS only. Plain HTTP never counts, from anywhere.
 * - It signs in with the admin code through the same door as every tablet
 *   (sessionRoutes.ts), with the same limits, and gets a session of its own. The
 *   session of a tablet never opens it, whatever its roles.
 * - Every route that otherwise answers only this computer says in the route
 *   table what the second desk may do with it, and why.
 * - Turning it off ends every one of these sessions at once. A change that was
 *   still on its way is refused; one that was being saved is saved whole.
 * - Stop All and Emergency also go through for a while after the session ended:
 *   a person at a page that just closed must not have to sign in to stop robots.
 */

import type { IncomingMessage } from 'node:http';
import type { TLSSocket } from 'node:tls';
import { MAIN_ONLY_SAYS, says } from '@openarena/domain';
import { codeDevice, rolesOf, type AccessStore } from './access.js';
import type { MachineStore } from './machine.js';
import { sessionToken } from './request.js';

/** What the second desk may do with a route that otherwise answers only this computer. */
export interface SecondDeskChoice {
  /** page: also before a sign-in. yes: signed in. stop: also just after its session ended. no: only on the OpenArena computer. */
  may: 'page' | 'yes' | 'stop' | 'no';
  why: string;
}

const choice = (may: SecondDeskChoice['may']) => (why: string): { loopbackOnly: true; secondDesk: SecondDeskChoice } => ({ loopbackOnly: true, secondDesk: { may, why } });
export const secondPage = choice('page');
export const secondMay = choice('yes');
export const secondStops = choice('stop');
export const secondNever = choice('no');

/** Who else may use a route: every device by its roles, or this computer and what is said of the second desk. */
export type RouteReach = { loopbackOnly: false; secondDesk?: undefined } | { loopbackOnly: true; secondDesk: SecondDeskChoice };

/** How long after its last answer a second desk that was signed in may still stop robots and raise the emergency. */
export const STOP_PASS_MS = 10 * 60_000;

/** Each device's last moment as a second desk, on the disk, so its pass to stop outlives a restart of the core. */
const SEEN_FILE = 'second-desk-seen.json';
/** How far the file may lag behind while a second desk is in use: it asks every second. */
const SEEN_SAVE_MS = 30_000;

export const HERE_ONLY = 'This page opens only on the OpenArena computer.';

export interface SecondRefusal {
  status: number;
  says: string;
  /** Absent for a signed-in second desk. Else whether Stop All and Emergency still go through from here. */
  mayStop?: boolean;
}

export const MAIN_ONLY: SecondRefusal = { status: 403, says: MAIN_ONLY_SAYS };

export class SecondDesk {
  /** Each device's last moment as a signed-in second desk, by its cookie, and its network address then. */
  readonly #seen = new Map<string, { at: number; address: string | undefined }>();
  /** Turned off, also while the settings file is still on its way to the disk. */
  #shut = false;
  /** The disk refused a turn-off, so the file still says on. */
  #owed = false;
  #saving = false;
  #seenSavedAt = -Infinity;

  constructor(private readonly deps: { access: AccessStore; machine: Pick<MachineStore, 'settings' | 'update' | 'readJson' | 'writeLater'>; now: () => number }) {
    const now = deps.now();
    for (const [device, s] of Object.entries(deps.machine.readJson<Record<string, { at: number; address?: string }>>(SEEN_FILE) ?? {})) {
      if (typeof s?.at === 'number' && s.at <= now && now < s.at + STOP_PASS_MS) this.#seen.set(device, { at: s.at, address: s.address });
    }
  }

  isOpen(): boolean {
    return !this.#shut && this.deps.machine.settings.secondDesk && this.deps.access.hasCode() && !this.deps.access.codeTooEasy();
  }

  /** Off at once, before any disk. Every second desk is signed out. */
  shut(): number {
    this.#shut = true;
    return this.deps.access.endSecondDesks().ended;
  }

  /** Saves the switch. A turn-off that the disk refuses is still owed. */
  async save(on: boolean): Promise<void> {
    const was = this.#owed;
    if (on) this.#owed = false;
    try {
      await this.deps.machine.update({ secondDesk: on });
      if (!on) this.#owed = false;
    } catch (err) {
      this.#owed = on ? was : true;
      throw err;
    }
  }

  /** Saves a turn-off that is still owed. Never after someone turned it on again. */
  retrySave(): void {
    if (!this.#owed || this.#saving) return;
    this.#saving = true;
    this.deps.machine
      .update(() => (this.#owed ? { secondDesk: false } : {}))
      .then(() => (this.#owed = false), () => undefined)
      .finally(() => (this.#saving = false));
  }

  unshut(): void {
    this.#shut = false;
  }

  /** The signed-in second desk that sent this, or null. */
  of(req: IncomingMessage): { name: string } | null {
    if (!(req.socket as TLSSocket).encrypted || !this.isOpen()) return null;
    const s = this.deps.access.session(sessionToken(req.headers.cookie));
    if (!s?.secondDesk || !rolesOf(s).includes('desk')) return null;
    const now = this.deps.now();
    for (const [device, { at }] of this.#seen) if (at + STOP_PASS_MS <= now) this.#seen.delete(device);
    const isNew = this.#seen.get(s.device)?.address !== req.socket.remoteAddress;
    this.#seen.set(s.device, { at: now, address: req.socket.remoteAddress });
    if (isNew || Math.abs(now - this.#seenSavedAt) >= SEEN_SAVE_MS) {
      this.#seenSavedAt = now;
      // Nobody waits for it, and without it only a restart ends the pass sooner.
      void this.deps.machine.writeLater(SEEN_FILE, Object.fromEntries(this.#seen)).catch(() => undefined);
    }
    return s.secondDesk;
  }

  /** Stop All and Emergency: a second desk, or one whose session ended a moment ago. */
  mayStop(req: IncomingMessage): boolean {
    if (!(req.socket as TLSSocket).encrypted) return false;
    // A live session counts also while the door is shut for another reason, such as a codes file that cannot be read.
    if (this.of(req) || this.deps.access.session(sessionToken(req.headers.cookie))?.secondDesk) return true;
    const at = this.#seen.get(codeDevice(req))?.at;
    return at !== undefined && this.deps.now() < at + STOP_PASS_MS;
  }

  /** An address that a second desk used a moment ago: it gets a connection for its stops also when strangers took them all. */
  usedFrom(address: string): boolean {
    return [...this.#seen.values()].some((s) => s.address === address && this.deps.now() < s.at + STOP_PASS_MS);
  }

  /** Why a request over the network may not use a route that otherwise answers only this computer, or null. */
  refusal(req: IncomingMessage, { may }: SecondDeskChoice): SecondRefusal | null {
    const open = Boolean((req.socket as TLSSocket).encrypted) && this.isOpen();
    if (may === 'page' && open) return null;
    if (may === 'stop' && this.mayStop(req)) return null;
    if (!open) return { status: 403, says: HERE_ONLY, mayStop: this.mayStop(req) };
    if (!this.of(req)) return { status: 401, says: says('second.signIn'), mayStop: this.mayStop(req) };
    return may === 'yes' ? null : MAIN_ONLY;
  }
}

const NAME_MOST = 30;

/** The name a second desk gives itself, as the main desk lists it. */
export function cleanDeskName(typed: unknown, taken: readonly string[]): string {
  const name = (typeof typed === 'string' ? typed.slice(0, 200) : '').replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, NAME_MOST).replace(/\p{Cs}$/u, '').trim() || 'Second desk';
  for (let n = 1; ; n += 1) {
    const full = n === 1 ? name : `${name} ${n}`;
    if (!taken.some((t) => t.toLowerCase() === full.toLowerCase())) return full;
  }
}
