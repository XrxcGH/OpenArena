import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ACCESS_SAYS, AccessStore, DOOR_CONCURRENT_CHECKS, SESSION_HOLD_MS, WrongCodes } from '../src/desk/access.js';
import { isEasyCode } from '@openarena/domain';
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

describe('the admin code', () => {
  it('sets a code and checks it', async () => {
    expect(await store.setCode('Otter-Pine-5')).toEqual({ ok: true });
    expect((await store.check('deviceAAAAAAAAAAAAAA', 'Otter-Pine-5')).ok).toBe(true);
  });

  it('answers each wrong code a little late', async () => {
    slept.length = 0;
    expect(await store.check('deviceAAAAAAAAAAAAAA', 'wrong')).toEqual({ ok: false, says: 'That code is not right. Check the code and try again.' });
    expect(slept).toEqual([250]);
  });
});

describe('checks at once', () => {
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

describe('the count of wrong codes', () => {
  it('counts two stores and every address, forgets after 10 minutes, and tells once each time it reaches 30', async () => {
    const saved = t;
    const told: unknown[] = [];
    const wrong = new WrongCodes(now, (seen) => told.push(seen));
    const make = async (name: string) => {
      const s = new AccessStore(new MachineStore(join(dir, name)), now, async () => {}, { wrong });
      expect(await s.setCode(CODE)).toEqual({ ok: true });
      return s;
    };
    const admin = await make('count-admin');
    const pin = await make('count-pin');
    const miss = (s: AccessStore, address: string) => s.check('deviceWWWWWWWWWWWWWW', 'wrong', { address, loopback: false });
    expect(admin.wrongCodes()).toBeNull();
    expect((await admin.check('deviceWWWWWWWWWWWWWW', CODE)).ok).toBe(true);
    expect(admin.wrongCodes()).toBeNull();
    for (let i = 0; i < 29; i += 1) await miss(i % 2 ? admin : pin, i % 3 ? '192.0.2.1' : '::ffff:192.0.2.2');
    expect(told).toEqual([]);
    await pin.check('deviceWWWWWWWWWWWWWW', 'wrong');
    expect(told).toEqual([{ count: 30, addresses: 3 }]);
    await miss(admin, '192.0.2.1');
    expect(admin.wrongCodes()).toEqual({ count: 31, addresses: 3, ...(isEasyCode(CODE) ? {} : { strong: true }) });
    expect(told).toHaveLength(1);
    t += 10 * 60_000;
    expect(admin.wrongCodes()).toBeNull();
    for (let i = 0; i < 30; i += 1) await miss(admin, '192.0.2.1');
    expect(told).toEqual([{ count: 30, addresses: 3 }, { count: 30, addresses: 1 }]);
    t = saved;
  }, 30_000);
});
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

describe('this computer and the network', () => {
  const lan = (address: string) => ({ address, loopback: false });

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
