// Signing in while someone on the network guesses: whose code is checked next, and for how long a tablet waits.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCESS_SAYS, AccessStore, CHECK_WAIT_MS } from '../src/desk/access.js';
import { MachineStore } from '../src/desk/machine.js';

/** The line takes the next code at random; here the same draws every run. */
const draws = vi.hoisted(() => ({ seed: 1 }));

// The hash is made cheap and answers at once, so many sign-ins run on a fake clock.
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>();
  const scrypt = (code: string, salt: Buffer, len: number, _o: unknown, done: (err: Error | null, key: Buffer) => void) => done(null, crypto.scryptSync(code, salt, len, { N: 2, r: 1, p: 1 }));
  const scryptSync = (code: string, salt: Buffer, len: number) => crypto.scryptSync(code, salt, len, { N: 2, r: 1, p: 1 });
  const randomInt = (max: number) => (draws.seed = (draws.seed * 48271) % 2147483647) % max;
  return { ...crypto, scrypt, scryptSync, randomInt };
});

const dir = mkdtempSync(join(tmpdir(), 'openarena-access-queue-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  draws.seed = 1;
  vi.useFakeTimers({ now: new Date(2027, 0, 16, 9), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => void vi.useRealTimers());

const CODE = 'Kestrel-Harbor-42';
const lan = (address: string) => ({ address, loopback: false });
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let stores = 0;
let cookies = 0;

async function newStore(sleep?: (ms: number) => Promise<void>): Promise<AccessStore> {
  const store = new AccessStore(new MachineStore(join(dir, `store-${(stores += 1)}`)), undefined, sleep);
  expect(await store.setCode(CODE)).toEqual({ ok: true });
  return store;
}

/** `n` addresses that each always have two guesses being checked or waiting. */
async function underAttack(n: number) {
  const store = await newStore();
  const attack = { on: true };
  for (let i = 0; i < n * 2; i += 1) {
    void (async () => {
      while (attack.on) {
        await store.check(`script-${(cookies += 1)}-xxxxxxxxxxxxxx`, 'wrong', lan(`198.51.100.${(i % n) + 1}`));
        await wait(5);
      }
    })();
  }
  await vi.advanceTimersByTimeAsync(10_000);
  return { store, attack };
}

/** Moves the fake clock on until `done`, for `seconds` at most: a long line is slow to run. */
async function until(done: () => boolean, seconds: number): Promise<void> {
  for (let i = 0; i < seconds && !done(); i += 1) await vi.advanceTimersByTimeAsync(1000);
}

/** A tablet that types the right code until it is in: how long that took, in seconds. */
async function signIn(store: AccessStore, address: string): Promise<number> {
  const from = Date.now();
  while (!(await store.check(`tablet-${address}-xxxxxxxxxx`, CODE, lan(address))).ok) await wait(2000);
  return (Date.now() - from) / 1000;
}

describe('wrong codes, one after another', () => {
  it.each([
    ['a new device on the network', lan('192.0.2.10'), false],
    ['this computer', { address: '127.0.0.1', loopback: true }, false],
    ['a device that signed in before', lan('192.0.2.11'), true],
  ])('are each answered "not right", and the right code then works at once: %s', async (_name, source, signedIn) => {
    const store = await newStore(async () => {});
    const device = 'one-person-xxxxxxxxxxxxx';
    if (signedIn) store.startSession('scorer', device, source.address);
    const says = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const r = await store.check(device, `wrong-${i}`, source);
      says.add(r.ok ? 'in' : r.says);
    }
    expect([...says]).toEqual(['That code is not right. Check the code and try again.']);
    expect(await store.check(device, CODE, source)).toEqual({ ok: true });
    store.close();
  });
});

describe('a new tablet with the right code, while one laptop guesses from many addresses', () => {
  it.each([[3, 1], [40, 30], [254, 180]])('with %i addresses it is in within %i seconds, also after a wrong code', async (n, seconds) => {
    const { store, attack } = await underAttack(n);
    const took: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      void signIn(store, `203.0.113.${i + 1}`).then((s) => took.push(s));
      await vi.advanceTimersByTimeAsync(4000);
    }
    await until(() => took.length === 12, seconds);
    expect(took).toHaveLength(12);
    expect(Math.max(...took)).toBeLessThanOrEqual(seconds);
    void store.check('tablet-wrong-xxxxxxxxxxxx', 'typo', lan('203.0.113.50'));
    await until(() => false, 1);
    let typo = -1;
    void signIn(store, '203.0.113.50').then((s) => (typo = s));
    await until(() => typo >= 0, seconds);
    expect(typo).toBeGreaterThanOrEqual(0);
    expect(typo).toBeLessThanOrEqual(seconds);
    attack.on = false;
    store.close();
  }, 120_000);
});

describe('a line longer than a code may wait', () => {
  // 900 codes in line at about 16 checks a second is about 55 seconds, past CHECK_WAIT_MS.
  it('still lets new tablets in, which try again after each "busy"', async () => {
    const { store, attack } = await underAttack(450);
    const took: number[] = [];
    let busy = 0;
    const from = Date.now();
    for (let i = 0; i < 3; i += 1) {
      void (async () => {
        while (!(await store.check(`tablet-long-${i}-xxxxxxxxxx`, CODE, lan(`203.0.113.${i + 1}`))).ok) {
          busy += 1;
          await wait(2000);
        }
        took.push((Date.now() - from) / 1000);
      })();
    }
    for (let i = 0; i < 40 && took.length < 3; i += 1) await vi.advanceTimersByTimeAsync(10_000);
    expect(took).toHaveLength(3);
    expect(busy).toBeGreaterThan(0);
    expect(Math.max(...took)).toBeLessThanOrEqual(300);
    attack.on = false;
    store.close();
  }, 180_000);
});

describe('a code that waits for its turn', () => {
  /** A store whose four check slots are taken by guesses that stay until let go. */
  async function full() {
    const waiting: Array<() => void> = [];
    const store = await newStore(() => new Promise<void>((r) => void waiting.push(r)));
    for (const a of ['192.0.2.1', '192.0.2.2']) for (const i of [0, 1]) void store.check(`held-${a}-${i}-xxxxxxxxxxxx`, 'wrong', lan(a));
    await vi.advanceTimersByTimeAsync(0);
    return { store, waiting };
  }

  it('is answered in time, to try again, and never later', async () => {
    const { store } = await full();
    let answer: unknown = null;
    void store.check('late-tablet-xxxxxxxxxxxx', CODE, lan('192.0.2.60')).then((r) => (answer = r));
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS - 1);
    expect(answer).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toEqual({ ok: false, says: ACCESS_SAYS.busy });
    expect(CHECK_WAIT_MS).toBeLessThan(60_000);
    store.close();
  });

  it('leaves the line when its page goes, so a page loaded again is not refused', async () => {
    const { store, waiting } = await full();
    for (let i = 0; i < 4; i += 1) {
      const page = new AbortController();
      const r = store.check('typo-other-xxxxxxxxxxxxx', CODE, { ...lan('192.0.2.61'), gone: page.signal });
      page.abort();
      expect(await r).toMatchObject({ ok: false });
    }
    const last = store.check('typo-other-xxxxxxxxxxxxx', CODE, lan('192.0.2.61'));
    waiting.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(await last).toEqual({ ok: true });
    store.close();
  });
});
