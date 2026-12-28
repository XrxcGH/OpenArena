// Signing in while someone on the network guesses: whose code is checked next, and for how long a tablet waits.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCESS_SAYS, AccessStore, CHECK_WAIT_MS, NETWORK_DEVICES } from '../src/desk/access.js';
import { MachineStore } from '../src/desk/machine.js';

// The hash is made cheap and answers at once, so half an hour of sign-ins runs on a fake clock.
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>();
  const scrypt = (code: string, salt: Buffer, len: number, _o: unknown, done: (err: Error | null, key: Buffer) => void) => done(null, crypto.scryptSync(code, salt, len, { N: 2, r: 1, p: 1 }));
  const scryptSync = (code: string, salt: Buffer, len: number) => crypto.scryptSync(code, salt, len, { N: 2, r: 1, p: 1 });
  return { ...crypto, scrypt, scryptSync };
});

const dir = mkdtempSync(join(tmpdir(), 'openarena-access-queue-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => void vi.useFakeTimers({ now: new Date(2027, 0, 16, 9), toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
afterEach(() => void vi.useRealTimers());

const CODE = 'Kestrel-Harbor-42';
const lan = (address: string) => ({ address, loopback: false });
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let stores = 0;
let cookies = 0;

/** A store whose network is slowed by 30 wrong codes from two addresses, then `n` more addresses that each always have a guess waiting. */
async function underAttack(n: number) {
  const store = new AccessStore(new MachineStore(join(dir, `store-${(stores += 1)}`)));
  expect(await store.setCode(CODE)).toEqual({ ok: true });
  const guess = (address: string) => store.check(`script-${(cookies += 1)}-xxxxxxxxxxxxxx`, 'wrong', lan(address));
  const attack = { on: true, checked: 0 };
  const first = Promise.all(['192.0.2.1', '192.0.2.2'].map(async (a) => { for (let i = 0; i < 15; i += 1) await guess(a); }));
  await vi.advanceTimersByTimeAsync(60_000);
  await first;
  expect(store.lockouts()).toContainEqual(expect.objectContaining({ device: NETWORK_DEVICES }));
  for (let i = 0; i < n; i += 1) {
    void (async () => {
      while (attack.on) {
        const r = await guess(`198.51.100.${i + 1}`);
        if (!r.ok && /not right/.test(r.says)) attack.checked += 1;
        await wait(5);
      }
    })();
  }
  return { store, attack };
}

/** A tablet that types the right code until it is in: how long that took, in seconds. */
async function signIn(store: AccessStore, address: string): Promise<number> {
  const from = Date.now();
  while (!(await store.check(`tablet-${address}-xxxxxxxxxx`, CODE, lan(address))).ok) await wait(2000);
  return (Date.now() - from) / 1000;
}

describe('a new tablet with the right code, while one laptop guesses from many addresses', () => {
  it.each([3, 20, 40])('is in within 30 seconds with %i addresses', async (n) => {
    const { store, attack } = await underAttack(n);
    const took: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      void signIn(store, `203.0.113.${i + 1}`).then((s) => took.push(s));
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(took).toHaveLength(12);
    expect(Math.max(...took)).toBeLessThanOrEqual(30);
    // One that typed it wrong first waits for its turn, and is still ahead of the script.
    void store.check('tablet-wrong-xxxxxxxxxxxx', 'typo', lan('203.0.113.50'));
    await vi.advanceTimersByTimeAsync(1000);
    let typo = 0;
    void signIn(store, '203.0.113.50').then((s) => (typo = s));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(typo).toBeGreaterThan(0);
    expect(typo).toBeLessThanOrEqual(60);
    attack.on = false;
    store.close();
  }, 30_000);

  it('gives the script no more guesses than before: about 150 in the first hour, and fewer later', async () => {
    const { store, attack } = await underAttack(250);
    await vi.advanceTimersByTimeAsync(59 * 60_000);
    expect(30 + attack.checked).toBeLessThanOrEqual(162);
    const first = attack.checked;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(attack.checked - first).toBeLessThanOrEqual(120);
    attack.on = false;
    store.close();
  }, 180_000);
});

describe('a code that waits for its turn', () => {
  it('is answered in time, with how long to wait, and never later', async () => {
    const { store, attack } = await underAttack(0);
    const from = Date.now();
    const waits: number[] = [];
    const says = new Set<string>();
    // Both addresses are used up for now, so these come from ten that missed once.
    const late = Array.from({ length: 10 }, (_, i) => `192.0.2.${100 + i}`);
    for (const a of late) void store.check(`late-${a}-xxxxxxxxxxxxxx`, 'wrong', lan(a));
    await vi.advanceTimersByTimeAsync(5000);
    for (const a of late) {
      void store.check(`again-${a}-xxxxxxxxxxxxx`, CODE, lan(a)).then((r) => {
        waits.push(Date.now() - from - 5000);
        if (!r.ok) says.add(r.says);
      });
    }
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS + 10);
    expect(waits).toHaveLength(10);
    expect(Math.max(...waits)).toBeLessThanOrEqual(CHECK_WAIT_MS);
    expect(CHECK_WAIT_MS).toBeLessThan(60_000);
    for (const s of says) expect(s).toBe(ACCESS_SAYS.networkSlow);
    expect(ACCESS_SAYS.networkSlow).toMatch(/Try again in a minute/);
    attack.on = false;
    store.close();
  });

  it('leaves the line when its page goes, so a page loaded again is not refused', async () => {
    const { store } = await underAttack(0);
    void store.check('typo-tablet-xxxxxxxxxxxx', 'typo', lan('192.0.2.60'));
    void store.check('typo-other-xxxxxxxxxxxxx', 'typo', lan('192.0.2.61'));
    await vi.advanceTimersByTimeAsync(1000);
    // Another miss holds the next turn.
    let missed = false;
    void store.check('typo-tablet-xxxxxxxxxxxx', 'typo', lan('192.0.2.60')).then(() => (missed = true));
    while (!missed) await vi.advanceTimersByTimeAsync(100);
    for (let i = 0; i < 4; i += 1) {
      const page = new AbortController();
      const r = store.check('typo-other-xxxxxxxxxxxxx', CODE, { ...lan('192.0.2.61'), gone: page.signal });
      page.abort();
      expect(await r).toMatchObject({ ok: false });
    }
    const last = store.check('typo-other-xxxxxxxxxxxxx', CODE, lan('192.0.2.61'));
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    expect(await last).toEqual({ ok: true });
    store.close();
  });
});
