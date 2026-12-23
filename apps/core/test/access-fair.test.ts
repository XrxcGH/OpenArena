// Wrong codes from the network slow new devices down and never lock the whole crew out (F16, access-4),
// and a code is the same code with or without spaces at its ends (access-5).
import { scryptSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AccessStore, DOOR_CONCURRENT_CHECKS, DOOR_MISS_LIMIT, FIRST_TRY_LIMIT, NETWORK_DEVICES, SLOW_GAP_MS } from '../src/desk/access.js';
import { MachineStore } from '../src/desk/machine.js';

const dir = mkdtempSync(join(tmpdir(), 'openarena-access-fair-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const CODE = 'Kestrel-Harbor-42';
const HOUR = 3600_000;
const lan = (address: string) => ({ address, loopback: false });

/** A store on its own clock: every wait passes at once and moves the clock by its length. */
async function door(name: string, code = CODE) {
  const clock = { t: new Date(2027, 0, 16, 9, 0, 0).getTime() };
  const machine = new MachineStore(join(dir, name));
  const make = () => new AccessStore(machine, () => new Date(clock.t), async (ms) => void (clock.t += ms));
  const store = make();
  expect(await store.setCode(code)).toEqual({ ok: true });
  return { store, clock, machine, make };
}

let fresh = 0;
/** One wrong code, with a new device cookie as a script would send. True when OpenArena checked it. */
async function guess(store: AccessStore, address: string): Promise<boolean> {
  const r = await store.check(`script-${(fresh += 1)}-xxxxxxxxxxxxxx`, `wrong-${fresh}`, lan(address));
  return !r.ok && /That code is not right/.test(r.says);
}

describe('wrong codes from a few addresses', () => {
  it('never lock out a new tablet, which goes ahead of the addresses that missed', async () => {
    const { store, clock } = await door('few');
    for (const a of ['192.0.2.20', '192.0.2.21', '192.0.2.22']) for (let i = 0; i < 12; i += 1) await guess(store, a);
    expect(store.lockouts()).toContainEqual(expect.objectContaining({ device: NETWORK_DEVICES }));
    const from = clock.t;
    const order: string[] = [];
    const attack = ['192.0.2.20', '192.0.2.21', '192.0.2.22'].flatMap((a) => [0, 1].map(() => guess(store, a).then(() => order.push('guess'))));
    const tablet = store.check('new-tablet-xxxxxxxxxxxx', CODE, lan('192.0.2.99')).then((r) => {
      order.push('tablet');
      return r;
    });
    expect(await tablet).toEqual({ ok: true });
    // At most the one check that was already next.
    expect(order.indexOf('tablet')).toBeLessThanOrEqual(1);
    expect(clock.t - from).toBeLessThanOrEqual(2 * SLOW_GAP_MS + 1000);
    await Promise.all(attack);
  }, 30_000);

  it('never reach a device that is signed in, or this computer', async () => {
    const { store, clock, make } = await door('signed-in');
    store.startSession('scorer', 'signed-tablet-xxxxxxxxx', '192.0.2.20');
    for (let i = 0; i < 15; i += 1) await guess(store, '192.0.2.20');
    for (let i = 0; i < 15; i += 1) await guess(store, '192.0.2.21');
    const from = clock.t;
    // It shares the address that is locked, and still goes straight in.
    expect(await store.check('signed-tablet-xxxxxxxxx', CODE, lan('192.0.2.20'))).toEqual({ ok: true });
    expect(await store.check('desk-window-xxxxxxxxxx', CODE, { address: '127.0.0.1', loopback: true })).toEqual({ ok: true });
    expect(clock.t).toBe(from);
    // A restart keeps it: the session is on disk.
    const again = make();
    for (let i = 0; i < 15; i += 1) await guess(again, '192.0.2.20');
    expect(await again.check('signed-tablet-xxxxxxxxx', CODE, lan('192.0.2.20'))).toEqual({ ok: true });
  }, 30_000);

  it('a device that only claims to be another one gets nothing from it, and a code change makes every device new', async () => {
    const { store } = await door('claims');
    store.startSession('scorer', 'signed-tablet-xxxxxxxxx', '192.0.2.20');
    for (let i = 0; i < 15; i += 1) await guess(store, '192.0.2.30');
    expect(await store.check('signed-tablet', CODE, lan('192.0.2.30'))).toMatchObject({ ok: false });
    await store.setCode('Otter-Pine-5');
    expect(await store.check('signed-tablet-xxxxxxxxx', 'Otter-Pine-5', lan('192.0.2.30'))).toMatchObject({ ok: false, says: expect.stringMatching(/192\.0\.2\.30/) });
  }, 30_000);
});

describe('guessing from many addresses', () => {
  it('gets at most 30 quick checks, 50 first ones, and then one each 45 seconds, whatever addresses and cookies it uses', async () => {
    const { store, clock } = await door('many');
    const end = clock.t + HOUR;
    let checked = 0;
    let n = 0;
    const worker = async () => {
      while (clock.t < end) {
        if (await guess(store, `198.51.100.${(n += 1) % 250}`)) {
          if (clock.t <= end) checked += 1;
        } else {
          // Refused at once: a script tries again straight away.
          clock.t += 5;
          await new Promise((r) => setImmediate(r));
        }
      }
    };
    await Promise.all(Array.from({ length: 12 }, worker));
    expect(checked).toBeGreaterThanOrEqual(DOOR_MISS_LIMIT);
    expect(checked).toBeLessThanOrEqual(DOOR_MISS_LIMIT + FIRST_TRY_LIMIT + HOUR / SLOW_GAP_MS + 2);
    expect(DOOR_MISS_LIMIT + FIRST_TRY_LIMIT + HOUR / SLOW_GAP_MS + 2).toBeLessThanOrEqual(162);
  }, 60_000);

  it('one address cannot hold every check slot', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const store = new AccessStore(new MachineStore(join(dir, 'slots')), () => new Date(2027, 0, 16, 9), () => gate);
    expect(await store.setCode(CODE)).toEqual({ ok: true });
    const held = Array.from({ length: DOOR_CONCURRENT_CHECKS * 3 }, (_, i) => store.check(`held-${i}-xxxxxxxxxxxxx`, 'wrong', lan('192.0.2.50')));
    expect(await store.check('other-tablet-xxxxxxxxx', CODE, lan('192.0.2.51'))).toEqual({ ok: true });
    release();
    await Promise.all(held);
  });

  it('ends every waiting check when the core closes, and saves nothing after that', async () => {
    const machine = new MachineStore(join(dir, 'closing'));
    const store = new AccessStore(machine, () => new Date(2027, 0, 16, 9), () => new Promise(() => {}));
    expect(await store.setCode(CODE)).toEqual({ ok: true });
    for (let i = 0; i < DOOR_CONCURRENT_CHECKS; i += 1) void store.check(`c-${i}-xxxxxxxxxxxxxxxxx`, 'wrong', lan(`192.0.2.${60 + i}`));
    await new Promise((r) => setTimeout(r, 400));
    const waiting = store.check('late-tablet-xxxxxxxxxx', CODE, lan('192.0.2.70'));
    store.close();
    expect(await waiting).toMatchObject({ ok: false });
    store.startSession('scorer', 'late-tablet-xxxxxxxxxx', '192.0.2.70');
    expect(machine.readJson('sessions.json')).toBeNull();
  });
});

describe('one code, however it is typed', () => {
  const forms = ['2027', '2027 ', ' 2027', '\t2027\u00a0', '２０２７', '2027\u200b'];

  it('2027 with spaces, wide digits, or an invisible character is the default', async () => {
    for (const [i, form] of forms.entries()) {
      const { store, make } = await door(`form-${i}`, form);
      expect(store.usesDefaultCode(), JSON.stringify(form)).toBe(true);
      expect(make().usesDefaultCode(), JSON.stringify(form)).toBe(true);
      for (const typed of forms) expect(await store.check('device-form-xxxxxxxxxx', typed), JSON.stringify([form, typed])).toEqual({ ok: true });
    }
  }, 30_000);

  /** codes.json as beta 7 wrote it: the code as it was typed, spaces and all. */
  const spaced = (code: string) => [`${code}  `, `  ${code}`, `${code}   `, `   ${code}`, `${code}\u00a0`, `\u00a0${code}`, `${code}\t`, `\t${code}`];

  const beta7 = (name: string, code: string) => {
    const machine = new MachineStore(join(dir, name));
    const salt = Buffer.alloc(16, 7);
    const hash = scryptSync(code.normalize('NFC'), salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    machine.writeJson('codes.json', { admin: { salt: salt.toString('base64'), hash: hash.toString('base64'), N: 16384, r: 8, p: 1, setAt: '2026-12-20T10:00:00.000Z' } }, { mirror: true });
    return machine;
  };

  it('a code beta 7 saved with a space signs in both ways, and is known as the default', async () => {
    for (const [i, saved] of forms.entries()) {
      const machine = beta7(`old-default-${i}`, saved);
      const store = new AccessStore(machine, undefined, async () => {});
      if (saved !== '2027\u200b' && saved !== '\t2027\u00a0') expect(store.usesDefaultCode(), JSON.stringify(saved)).toBe(true);
      expect(await store.check('device-old-xxxxxxxxxxx', saved), JSON.stringify(saved)).toEqual({ ok: true });
      expect(await store.check('device-old-xxxxxxxxxxx', '2027'), JSON.stringify(saved)).toEqual({ ok: true });
      expect(store.usesDefaultCode()).toBe(true);
    }
    for (const [i, saved] of ['Shop-Code-9 ', ' Shop-Code-9'].entries()) {
      const machine = beta7(`old-own-${i}`, saved);
      const store = new AccessStore(machine, undefined, async () => {});
      expect(store.usesDefaultCode()).toBe(false);
      expect(await store.check('device-old-xxxxxxxxxxx', 'Shop-Code-9')).toEqual({ ok: true });
      expect(await new AccessStore(machine, undefined, async () => {}).check('device-old-xxxxxxxxxxx', 'Shop-Code-9')).toEqual({ ok: true });
      expect(await store.check('device-old-xxxxxxxxxxx', saved)).toEqual({ ok: true });
      expect((await store.check('device-old-xxxxxxxxxxx', 'Shop-Code-8')).ok).toBe(false);
    }
  }, 30_000);

  it('a code beta 7 saved with more spaces, a tab, or a space that does not break signs in without them', async () => {
    for (const [i, saved] of spaced('2027').entries()) {
      const store = new AccessStore(beta7(`old-spaced-default-${i}`, saved), undefined, async () => {});
      expect(store.usesDefaultCode(), JSON.stringify(saved)).toBe(true);
      expect(await store.check('device-old-xxxxxxxxxxx', '2027'), JSON.stringify(saved)).toEqual({ ok: true });
    }
    for (const [i, saved] of spaced('Shop-9').entries()) {
      const store = new AccessStore(beta7(`old-spaced-own-${i}`, saved), undefined, async () => {});
      expect(store.usesDefaultCode()).toBe(false);
      expect(await store.check('device-old-xxxxxxxxxxx', 'Shop-9'), JSON.stringify(saved)).toEqual({ ok: true });
    }
  }, 60_000);

  it('knows whether the code is too easy for robot control, and says so until it has seen the code', async () => {
    const { store } = await door('easy', '2026');
    expect(store.codeTooEasy()).toBe(true);
    await store.setCode(CODE);
    expect(store.codeTooEasy()).toBe(false);
    const old = new AccessStore(beta7('old-unseen', CODE), undefined, async () => {});
    expect(old.codeTooEasy()).toBe(true);
    expect(await old.check('device-old-xxxxxxxxxxx', CODE)).toEqual({ ok: true });
    expect(old.codeTooEasy()).toBe(false);
  }, 30_000);
});
