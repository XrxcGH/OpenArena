/**
 * The head referee PIN and the join links of the crew. Both are kept as hashes
 * in a folder of this event inside the machine folder, never in the event
 * folder, a log, or a backup. The PIN has the rules and the lockouts of the
 * admin code (desk/access.ts), counted apart from it.
 */

import { createHash, randomBytes } from 'node:crypto';
import { cleanCode, crewRefusal, type LockoutInfo } from '@openarena/domain';
import { AccessStore, type CodeSource } from '../desk/access.js';
import { MachineStore } from '../desk/machine.js';

const JOIN_FILE = 'crew-join.json';
/** A join link that nobody used stops working after a day. */
const JOIN_LIVE_MS = 24 * 3600_000;

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
/** The short name of a device in the log. Its cookie never goes there. */
export const deviceRef = (device: string): string => hash(`crew:${device}`).slice(0, 12);

interface Join {
  hash: string;
  at: number;
  /** The device that used it. Only that one may use it again. */
  usedBy?: string;
}

export interface CrewAccessDeps {
  machineDir: string;
  eventKey: () => string;
  now: () => Date;
}

interface Open {
  event: string;
  store: MachineStore;
  pin: AccessStore;
  joins: Record<string, Join>;
}

export class CrewAccess {
  #open: Open | null = null;
  #later = false;

  constructor(private readonly d: CrewAccessDeps) {}

  /** The files of the event that is open now: its key may still change in the first-run wizard. */
  #event(): Open {
    const event = this.d.eventKey();
    if (this.#open?.event !== event) {
      this.#open?.pin.close();
      const store = new MachineStore(`${this.d.machineDir}/crew-${hash(event).slice(0, 12)}`);
      if (this.#later) store.runLater();
      this.#open = { event, store, pin: new AccessStore(store, this.d.now), joins: store.readJson(JOIN_FILE) ?? {} };
    }
    return this.#open;
  }

  /** From here on no save holds up the core's thread (machine.ts). */
  runLater(): void {
    this.#later = true;
    this.#open?.store.runLater();
  }

  /** Resolves once its files are on the disk. */
  async close(): Promise<void> {
    this.#open?.pin.close();
    await this.#open?.store.line.empty();
  }

  pinSet(): boolean {
    return this.#event().pin.hasCode();
  }

  async setPin(typed: string): Promise<{ ok: true } | { ok: false; problems: string[] }> {
    const { pin } = this.#event();
    const r = await pin.setCode(typed);
    // An admin who sets it again also opens it for a device that is locked out.
    if (r.ok) pin.clearLockouts();
    return r.ok ? r : { ok: false, problems: r.problems.map((p) => p.replace(/^The admin code/, 'The PIN').replace(/^(That|A) code/, '$1 PIN').replace('list of codes', 'list of PINs')) };
  }

  /** The locks of this event's PIN. They live in memory, so with nothing open yet there are none. */
  lockouts(): LockoutInfo[] {
    return this.#open?.event === this.d.eventKey() ? this.#open.pin.lockouts() : [];
  }

  clearLockouts(deviceRef?: string): number {
    return this.#open?.event === this.d.eventKey() ? this.#open.pin.clearLockouts(deviceRef) : 0;
  }

  /** Null when the PIN is right. */
  async pinRefusal(device: string, pin: unknown, source: CodeSource): Promise<ReturnType<typeof crewRefusal> | null> {
    if (!this.pinSet()) return crewRefusal('pinNotSet');
    // A page that did not ask yet: that is no wrong try.
    if (typeof pin !== 'string' || cleanCode(pin) === '') return crewRefusal('pinNeeded');
    const r = await this.#event().pin.check(device, cleanCode(pin.slice(0, 256)), source);
    if (r.ok) return null;
    // A lock says how long it lasts, and a busy door never reads as a wrong PIN.
    const plain = r.says.startsWith('That code is not right. Check');
    return { ...crewRefusal('pinWrong'), ...(plain ? {} : { says: r.says.replace('That code', 'That PIN').replace('wrong codes', 'wrong PINs').replace('other codes', 'other PINs') }) };
  }

  #joins(): Record<string, Join> {
    return this.#event().joins;
  }

  #saveJoins(joins: Record<string, Join>): void {
    const open = this.#event();
    open.joins = joins;
    // The answer waits for it. What the disk refuses is not in force either, so the old link still works.
    open.store.writeLater(JOIN_FILE, joins, { claimed: true }).catch(() => {
      if (open.joins === joins) open.joins = open.store.readJson(JOIN_FILE) ?? {};
    });
  }

  /** A new token for one seat. The one before it stops working. */
  newJoin(seatId: string): string {
    const token = randomBytes(18).toString('base64url');
    this.#saveJoins({ ...this.#joins(), [seatId]: { hash: hash(token), at: this.d.now().getTime() } });
    return token;
  }

  cancelJoin(seatId: string): void {
    const { [seatId]: gone, ...rest } = this.#joins();
    if (gone) this.#saveJoins(rest);
  }

  /** The link that a tablet joined with stops working. One that waits for its tablet still works. */
  endJoin(seatId: string): void {
    if (this.#joins()[seatId]?.usedBy !== undefined) this.cancelJoin(seatId);
  }

  #live = (j: Join): boolean => this.d.now().getTime() - j.at < JOIN_LIVE_MS;

  joinOpen(seatId: string): boolean {
    const j = this.#joins()[seatId];
    return j !== undefined && j.usedBy === undefined && this.#live(j);
  }

  /** The seat a token is for, or null when it does not work on this device. */
  joinSeat(token: unknown, device: string): string | null {
    if (typeof token !== 'string' || token.length > 100) return null;
    const h = hash(token);
    const found = Object.entries(this.#joins()).find(([, j]) => j.hash === h && this.#live(j) && (j.usedBy === undefined || j.usedBy === deviceRef(device)));
    return found?.[0] ?? null;
  }

  useJoin(seatId: string, device: string): void {
    const joins = this.#joins();
    if (joins[seatId]) this.#saveJoins({ ...joins, [seatId]: { ...joins[seatId]!, usedBy: deviceRef(device) } });
  }
}
