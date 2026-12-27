import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ACCESS_SAYS, AccessStore, DOOR_CONCURRENT_CHECKS, DOOR_MISS_LIMIT, DOOR_WINDOW_MS, FIRST_LOCK_MS, LOCK_CAP_MS, NETWORK_DEVICES, SESSION_HOLD_MS, SLOW_GAP_MS, THIS_COMPUTER } from '../src/desk/access.js';
import { MachineStore } from '../src/desk/machine.js';
import { nextLocalMidnight, sessionExpiry } from '../src/desk/sessionEnd.js';

const dir = mkdtempSync(join(tmpdir(), 'openarena-access-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let t = new Date(2027, 0, 16, 9, 0, 0).getTime();
const now = () => new Date(t);
const slept: number[] = [];
const store = new AccessStore(new MachineStore(join(dir, 'm')), now, async (ms) => {
  slept.push(ms);
});

describe('the admin code and lockouts', () => {
  it('sets a code and checks it', async () => {
    expect(await store.setCode('Otter-Pine-5')).toEqual({ ok: true });
    expect((await store.check('deviceAAAAAAAAAAAAAA', 'Otter-Pine-5')).ok).toBe(true);
  });

  it('locks one device after five misses, with a delay on each miss', async () => {
    slept.length = 0;
    for (let i = 0; i < 4; i += 1) expect((await store.check('deviceAAAAAAAAAAAAAA', 'wrong')).ok).toBe(false);
    const fifth = await store.check('deviceAAAAAAAAAAAAAA', 'wrong');
    expect(fifth.ok).toBe(false);
    expect(slept).toEqual([250, 250, 250, 250, 250]);
    // Even the right code is refused while locked.
    const locked = await store.check('deviceAAAAAAAAAAAAAA', 'Otter-Pine-5');
    expect(locked.ok).toBe(false);
    if (!locked.ok) expect(locked.says).toMatch(/This device is locked out until/);
    // A second device behind the same address keeps working.
    expect((await store.check('deviceBBBBBBBBBBBBBB', 'Otter-Pine-5')).ok).toBe(true);
    expect(store.lockouts()).toHaveLength(1);
  });

  it('gives the end of a lock on the clock of the event, not of this computer', async () => {
    const at = (timeZone: string) => new AccessStore(new MachineStore(join(dir, `tz-${timeZone.slice(-5)}`)), () => new Date('2027-02-06T19:20:00Z'), async () => undefined, { timeZone: () => timeZone });
    for (const [zone, time] of [['America/New_York', '2:'], ['Asia/Tokyo', '4:']] as const) {
      const s = at(zone);
      await s.setCode('Otter-Pine-5');
      for (let i = 0; i < 5; i += 1) await s.check('deviceAAAAAAAAAAAAAA', 'wrong');
      const locked = await s.check('deviceAAAAAAAAAAAAAA', 'Otter-Pine-5');
      expect(locked).toMatchObject({ ok: false, says: expect.stringContaining(`locked out until ${time}`) });
    }
  });

  it('doubles the lock on repeat, up to the cap', async () => {
    t += FIRST_LOCK_MS + 1;
    for (let i = 0; i < 5; i += 1) await store.check('deviceAAAAAAAAAAAAAA', 'wrong');
    const until = Date.parse(store.lockouts()[0]!.until);
    expect(until - t).toBe(2 * FIRST_LOCK_MS);
    for (let round = 0; round < 6; round += 1) {
      t = Date.parse(store.lockouts()[0]!.until) + 1;
      for (let i = 0; i < 5; i += 1) await store.check('deviceAAAAAAAAAAAAAA', 'wrong');
    }
    expect(Date.parse(store.lockouts()[0]!.until) - t).toBe(LOCK_CAP_MS);
  });

  it('lets the admin clear a lock at once', () => {
    expect(store.clearLockouts('deviceAA')).toBe(1);
    expect(store.lockouts()).toHaveLength(0);
  });
});

it("says when a lock ends by the event's clock, wherever this computer thinks it is", async () => {
  const a = new AccessStore(new MachineStore(join(dir, 'zone')), now, async () => {}, { timeZone: () => 'Asia/Kolkata' });
  await a.setCode(CODE);
  for (let i = 0; i < 5; i += 1) await a.check('deviceZZZZZZZZZZZZZZ', 'wrong');
  const r = await a.check('deviceZZZZZZZZZZZZZZ', 'wrong');
  expect(!r.ok && r.says).toContain(new Date(a.lockouts()[0]!.until).toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata' }));
});

describe('limits across devices', () => {
  it('slows sign-in for the whole network after too many misses from many devices, until the admin clears it', async () => {
    const waits: number[] = [];
    const door = new AccessStore(new MachineStore(join(dir, 'door')), now, async (ms) => void waits.push(ms));
    expect(await door.setCode('Heron-Maple-8')).toEqual({ ok: true });
    // A client that drops its cookie looks like a new device each time; only four misses each, so no device lock.
    // Ten addresses, three misses each, so no address lock either.
    for (let i = 0; i < DOOR_MISS_LIMIT; i += 1) expect((await door.check(`fresh-device-${Math.floor(i / 4)}-xxxxxxxx`, `guess-${i}`, { address: `192.0.2.${20 + Math.floor(i / 3)}`, loopback: false })).ok).toBe(false);
    waits.length = 0;
    expect((await door.check('another-device-xxxxxxxx', 'Heron-Maple-8', { address: '192.0.2.20', loopback: false })).ok).toBe(true);
    expect(waits).toEqual([SLOW_GAP_MS]);
    // An address with no wrong code does not wait for its first one, and waits after it.
    waits.length = 0;
    expect((await door.check('fourth-device-xxxxxxxxx', 'Heron-Maple-8', { address: '192.0.2.98', loopback: false })).ok).toBe(true);
    expect(waits).toEqual([]);
    expect(door.lockouts()).toContainEqual(expect.objectContaining({ device: NETWORK_DEVICES }));
    expect(door.clearLockouts()).toBeGreaterThan(0);
    waits.length = 0;
    expect((await door.check('third-device-xxxxxxxxxx', 'Heron-Maple-8', { address: '192.0.2.99', loopback: false })).ok).toBe(true);
    expect(waits).toEqual([]);
  });

  it('opens again once the window passes, and forgets idle devices', async () => {
    const door = new AccessStore(new MachineStore(join(dir, 'window')), now, async () => {});
    expect(await door.setCode('Heron-Maple-8')).toEqual({ ok: true });
    for (let i = 0; i < DOOR_MISS_LIMIT; i += 1) await door.check(`dev-${i}-xxxxxxxxxxxxxx`, 'wrong');
    const refused = await door.check('dev-ok-xxxxxxxxxxxxxx', 'Heron-Maple-8');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.says).toMatch(/This computer has had too many wrong codes/);
    t += Math.max(DOOR_WINDOW_MS, LOCK_CAP_MS) + 1;
    expect((await door.check('dev-ok-xxxxxxxxxxxxxx', 'Heron-Maple-8')).ok).toBe(true);
    expect(door.lockouts()).toEqual([]);
  });

  it('checks only a few codes at once', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const door = new AccessStore(new MachineStore(join(dir, 'busy')), now, () => gate);
    expect(await door.setCode('Heron-Maple-8')).toEqual({ ok: true });
    const pending = Array.from({ length: DOOR_CONCURRENT_CHECKS }, (_, i) => door.check(`busy-${i}-xxxxxxxxxxxxx`, 'wrong'));
    // The four checks count as started at once, before any scrypt finishes.
    const extra = await door.check('busy-extra-xxxxxxxxxx', 'Heron-Maple-8');
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.says).toMatch(/checking other codes/);
    release();
    await Promise.all(pending);
    expect((await door.check('busy-extra-xxxxxxxxxx', 'Heron-Maple-8')).ok).toBe(true);
  });
});

describe('sessions', () => {
  it('end at local midnight or after 16 hours, whichever is first', () => {
    const morning = new Date(2027, 0, 16, 9, 0, 0);
    expect(sessionExpiry(morning).getTime()).toBe(nextLocalMidnight(morning).getTime());
    const late = new Date(2027, 0, 16, 23, 30, 0);
    expect(sessionExpiry(late).getTime()).toBe(new Date(2027, 0, 17, 0, 0, 0).getTime());
  });

  it('expire, and changing the code signs out every device but the one that changed it', async () => {
    const s = store.startSession('scorer', 'deviceCCCCCCCCCCCCCC', '192.168.1.40');
    expect(store.session(s.token)?.role).toBe('scorer');
    const official = store.startSession('official', 'deviceDDDDDDDDDDDDDD', '192.168.1.41');
    const admin = store.startSession('admin', 'deviceEEEEEEEEEEEEEE', '127.0.0.1');
    await store.setCode('Badger-Fern-8', admin.token);
    expect(store.session(s.token)).toBeNull();
    expect(store.session(official.token)).toBeNull();
    expect(store.session(admin.token)?.role).toBe('admin');
    const s2 = store.startSession('scorer', 'deviceCCCCCCCCCCCCCC', '192.168.1.40');
    t = s2.expiresAt.getTime();
    expect(store.session(s2.token)).toBeNull();
  });
});

const CODE = 'Kestrel-Harbor-42';
async function withCode(name: string, opts: ConstructorParameters<typeof AccessStore>[3] = {}): Promise<AccessStore> {
  const a = new AccessStore(new MachineStore(join(dir, name)), now, async () => {}, opts);
  expect(await a.setCode(CODE)).toEqual({ ok: true });
  return a;
}

describe('roles on one session', () => {
  it('addRole puts admin first', async () => {
    const roles = await withCode('roles-first');
    const s = roles.startSession('official', 'deviceDDDDDDDDDDDDDD', '127.0.0.1');
    expect(roles.addRole(s.token, 'admin')).toBe(true);
    expect(roles.session(s.token)?.role).toBe('admin');
    expect(roles.session(s.token)?.roles).toEqual(['official', 'admin']);
  });

  it('dropRole leaves the other roles and ends an empty session', async () => {
    const roles = await withCode('roles-drop');
    expect(roles.dropRole(undefined, 'official')).toBeNull();
    const s = roles.startSession('official', 'deviceEEEEEEEEEEEEEE', '127.0.0.1');
    roles.addRole(s.token, 'desk');
    roles.addRole(s.token, 'admin');
    expect(roles.dropRole(s.token, 'official')).toEqual(['desk', 'admin']);
    expect(roles.session(s.token)?.role).toBe('admin');
    expect(roles.dropRole(s.token, 'admin')).toEqual(['desk']);
    expect(roles.session(s.token)?.role).toBe('desk');
    expect(roles.dropRole(s.token, 'desk')).toEqual([]);
    expect(roles.session(s.token)).toBeNull();
    expect(roles.dropRole(s.token, 'desk')).toBeNull();
  });

  it('ends a session once no admin code is set', async () => {
    const a = new AccessStore(new MachineStore(join(dir, 'stripped')), now, async () => {});
    const s = a.startSession('desk', 'deviceFFFFFFFFFFFFFF', '127.0.0.1');
    expect(a.session(s.token)).toBeNull();
  });
});

describe('lockouts by device, address, network, and this computer', () => {
  const lan = (address: string) => ({ address, loopback: false });

  it('locks one address after fifteen misses, and leaves other addresses alone', async () => {
    const a = await withCode('by-address');
    for (let i = 0; i < 15; i += 1) expect((await a.check(`cookie-${Math.floor(i / 3)}-xxxxxxxxxx`, 'wrong', lan('192.0.2.10'))).ok).toBe(false);
    const refused = await a.check('cookie-new-xxxxxxxxxxx', CODE, lan('::ffff:192.0.2.10'));
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.says).toMatch(/Too many wrong codes came from 192.0.2.10/);
    expect((await a.check('cookie-new-xxxxxxxxxxx', CODE, lan('192.0.2.11'))).ok).toBe(true);
  });

  it('slows the network after thirty, and this computer still signs in at once', async () => {
    const a = await withCode('by-network');
    for (let i = 0; i < 30; i += 1) await a.check(`net-${Math.floor(i / 3)}-xxxxxxxxxxxx`, 'wrong', lan(`192.0.2.${30 + Math.floor(i / 10)}`));
    expect(a.lockouts().map((l) => l.device)).toContain(NETWORK_DEVICES);
    expect((await a.check('net-new-xxxxxxxxxxxx', CODE, lan('192.0.2.77'))).ok).toBe(true);
    expect((await a.check('desk-window-xxxxxxxxxx', CODE, { address: '127.0.0.1', loopback: true })).ok).toBe(true);
  });

  it('keeps separate check slots for this computer', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const a = new AccessStore(new MachineStore(join(dir, 'slots')), now, () => gate);
    expect(await a.setCode(CODE)).toEqual({ ok: true });
    const pending = Array.from({ length: DOOR_CONCURRENT_CHECKS }, (_, i) => a.check(`slot-${i}-xxxxxxxxxxxx`, 'wrong', lan(`192.0.2.${50 + i}`)));
    expect((await a.check('slot-desk-xxxxxxxxxxx', CODE, { address: '127.0.0.1', loopback: true })).ok).toBe(true);
    release();
    await Promise.all(pending);
  });

  it('lists address, network, and this-computer rows, and the desk clears only network ones', async () => {
    const a = await withCode('rows');
    for (let i = 0; i < 15; i += 1) await a.check(`row-a-${i}-xxxxxxxxxx`, 'wrong', lan('192.0.2.60'));
    for (let i = 0; i < 15; i += 1) await a.check(`row-b-${i}-xxxxxxxxxx`, 'wrong', lan('192.0.2.61'));
    for (let i = 0; i < 5; i += 1) await a.check('row-dev-xxxxxxxxxxxx', 'wrong');
    for (let i = 0; i < 25; i += 1) await a.check(`row-c-${Math.floor(i / 4)}-xxxxxxxx`, 'wrong');
    const devices = a.lockouts().map((l) => l.device);
    expect(devices).toEqual(expect.arrayContaining(['192.0.2.60', '192.0.2.61', NETWORK_DEVICES, THIS_COMPUTER, 'row-dev-']));
    a.clearLockouts(undefined, { lanOnly: true });
    expect(a.lockouts().map((l) => l.device).sort()).toEqual(['row-dev-', THIS_COMPUTER].sort());
    expect(a.clearLockouts(THIS_COMPUTER)).toBe(1);
    expect(a.lockouts().map((l) => l.device)).toEqual(['row-dev-']);
  });
});

describe('codes file', () => {
  it('fails closed on a damaged file with no copy, and keeps sessions', async () => {
    const m = new MachineStore(join(dir, 'garbage'));
    const first = new AccessStore(m, now, async () => {});
    expect(await first.setCode(CODE)).toEqual({ ok: true });
    const s = first.startSession('admin', 'deviceGGGGGGGGGGGGGG', '127.0.0.1');
    writeFileSync(m.path('codes.json'), '{ not json');
    rmSync(m.path('codes.json.bak'));
    const a = new AccessStore(m, now, async () => {});
    expect(a.codesFault()).toBe(ACCESS_SAYS.codesUnreadable);
    expect(a.hasCode()).toBe(true);
    const r = await a.check('deviceGGGGGGGGGGGGGG', CODE);
    expect(r).toEqual({ ok: false, says: ACCESS_SAYS.codesUnreadable });
    expect(a.lockouts()).toEqual([]);
    expect(await a.setCode(CODE)).toEqual({ ok: false, problems: [ACCESS_SAYS.codesUnreadable] });
    expect(a.session(s.token)?.role).toBe('admin');
  });

  it('uses the copy saved with the last change', async () => {
    const m = new MachineStore(join(dir, 'from-copy'));
    expect(await new AccessStore(m, now, async () => {}).setCode(CODE)).toEqual({ ok: true });
    writeFileSync(m.path('codes.json'), '');
    const a = new AccessStore(m, now, async () => {});
    expect(a.codesFault()).toBeNull();
    expect(a.codesNote()).toBe(ACCESS_SAYS.codesFromCopy);
    expect((await a.check('deviceHHHHHHHHHHHHHH', CODE)).ok).toBe(true);
  });

  it('keeps the admin code of an older file, drops its role codes, and keeps old sessions', async () => {
    const m = new MachineStore(join(dir, 'upgrade'));
    // An older version kept one hash for each role, all in this shape.
    const hashOf = async (code: string) => {
      const tmp = new MachineStore(join(dir, `upgrade-${code}`));
      expect(await new AccessStore(tmp, now, async () => {}).setCode(code)).toEqual({ ok: true });
      return tmp.readJson<{ admin: object }>('codes.json')!.admin;
    };
    const old = { admin: await hashOf(CODE), scorer: await hashOf('Otter-Pine-5'), official: await hashOf('Heron-Maple-8') };
    m.writeJson('codes.json', old, { mirror: true });
    const tablet = new AccessStore(new MachineStore(join(dir, 'upgrade')), now, async () => {}).startSession('scorer', 'deviceKKKKKKKKKKKKKK', '192.0.2.5');
    const a = new AccessStore(m, now, async () => {});
    expect(m.readJson('codes.json')).toEqual({ admin: old.admin });
    expect(m.readJson('codes.json.bak')).toEqual({ admin: old.admin });
    expect((await a.check('deviceLLLLLLLLLLLLLL', 'Otter-Pine-5')).ok).toBe(false);
    expect((await a.check('deviceLLLLLLLLLLLLLL', CODE)).ok).toBe(true);
    expect(a.session(tablet.token)?.role).toBe('scorer');
  });

  it('is a first run when an older file has role codes and no admin code', async () => {
    const m = new MachineStore(join(dir, 'roles-only'));
    expect(await new AccessStore(m, now, async () => {}).setCode('Otter-Pine-5')).toEqual({ ok: true });
    m.writeJson('codes.json', { scorer: m.readJson<{ admin: object }>('codes.json')!.admin }, { mirror: true });
    const a = new AccessStore(m, now, async () => {});
    expect(a.hasCode()).toBe(false);
    expect((await a.check('deviceMMMMMMMMMMMMMM', 'Otter-Pine-5')).ok).toBe(false);
  });

  it('accepts 2027 only once a person sets it, and knows it is the default after a restart', async () => {
    const m = new MachineStore(join(dir, 'default'));
    const a = new AccessStore(m, now, async () => {});
    expect(await a.check('deviceNNNNNNNNNNNNNN', '2027')).toEqual({ ok: false, says: ACCESS_SAYS.noCode });
    expect(a.usesDefaultCode()).toBe(false);
    expect(await a.setCode('2027')).toEqual({ ok: true });
    expect(a.usesDefaultCode()).toBe(true);
    const again = new AccessStore(m, now, async () => {});
    expect(again.usesDefaultCode()).toBe(true);
    expect((await again.check('deviceNNNNNNNNNNNNNN', '2027')).ok).toBe(true);
    expect(await again.setCode(CODE)).toEqual({ ok: true });
    expect(again.usesDefaultCode()).toBe(false);
    expect(new AccessStore(m, now, async () => {}).usesDefaultCode()).toBe(false);
  });

  it('is a first run when there is no file and no copy', () => {
    const m = new MachineStore(join(dir, 'fresh'));
    const a = new AccessStore(m, now, async () => {});
    expect(existsSync(m.path('codes.json'))).toBe(false);
    expect(a.hasCode()).toBe(false);
    expect(a.codesFault()).toBeNull();
  });
});

describe('session end on the event time zone', () => {
  it('ends at midnight in the event time zone', () => {
    expect(sessionExpiry(new Date(Date.parse('2027-01-16T23:50:00-08:00')), 'Etc/GMT+8').toISOString()).toBe('2027-01-17T08:00:00.000Z');
    expect(sessionExpiry(new Date(Date.parse('2027-01-16T09:00:00Z')), 'Etc/GMT-13').toISOString()).toBe('2027-01-16T11:00:00.000Z');
    const start = new Date(2027, 0, 16, 9, 0, 0);
    expect(sessionExpiry(start, 'Not/AZone').getTime()).toBe(nextLocalMidnight(start).getTime());
    // The night the clocks move forward.
    expect(sessionExpiry(new Date(Date.parse('2027-03-13T20:00:00-06:00')), 'America/Chicago').toISOString()).toBe('2027-03-14T06:00:00.000Z');
  });

  it('uses the store time zone', async () => {
    const saved = t;
    t = Date.parse('2027-01-16T23:50:00-08:00');
    const a = await withCode('tz', { timeZone: () => 'Etc/GMT+8' });
    expect(a.startSession('desk', 'deviceIIIIIIIIIIIIII', '127.0.0.1').expiresAt.toISOString()).toBe('2027-01-17T08:00:00.000Z');
    t = saved;
  });

  it('holds a session past its end while a match is on a field', async () => {
    let hold = true;
    const a = await withCode('hold', { holdOpen: () => hold });
    const s = a.startSession('desk', 'deviceJJJJJJJJJJJJJJ', '127.0.0.1');
    const saved = t;
    t = s.expiresAt.getTime() + 3600_000;
    expect(a.session(s.token)?.role).toBe('desk');
    // A restart does not drop a held session.
    const again = new AccessStore(new MachineStore(join(dir, 'hold')), now, async () => {}, { holdOpen: () => hold });
    expect(again.session(s.token)?.role).toBe('desk');
    t = s.expiresAt.getTime() + SESSION_HOLD_MS + 1;
    expect(a.session(s.token)).toBeNull();
    const s2 = a.startSession('desk', 'deviceJJJJJJJJJJJJJJ', '127.0.0.1');
    hold = false;
    t = s2.expiresAt.getTime();
    expect(a.session(s2.token)).toBeNull();
    t = saved;
  });
});
