import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ALL_DEVICES, AccessStore, DOOR_CONCURRENT_CHECKS, DOOR_MISS_LIMIT, DOOR_WINDOW_MS, FIRST_LOCK_MS, LOCK_CAP_MS, nextLocalMidnight, sessionExpiry } from '../src/desk/access.js';
import { MachineStore } from '../src/desk/machine.js';

const dir = mkdtempSync(join(tmpdir(), 'fieldside-access-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let t = new Date(2027, 0, 16, 9, 0, 0).getTime();
const now = () => new Date(t);
const slept: number[] = [];
const store = new AccessStore(new MachineStore(join(dir, 'm')), now, async (ms) => {
  slept.push(ms);
});

describe('codes and lockouts', () => {
  it('sets a code and checks it', async () => {
    expect(await store.setCode('scorer', 'Otter-Pine-5')).toEqual({ ok: true });
    expect((await store.check('deviceAAAAAAAAAAAAAA', 'scorer', 'Otter-Pine-5')).ok).toBe(true);
  });

  it('locks one device at one door after five misses, with a delay on each miss', async () => {
    slept.length = 0;
    for (let i = 0; i < 4; i += 1) expect((await store.check('deviceAAAAAAAAAAAAAA', 'scorer', 'wrong')).ok).toBe(false);
    const fifth = await store.check('deviceAAAAAAAAAAAAAA', 'scorer', 'wrong');
    expect(fifth.ok).toBe(false);
    expect(slept).toEqual([250, 250, 250, 250, 250]);
    // Even the right code is refused while locked.
    const locked = await store.check('deviceAAAAAAAAAAAAAA', 'scorer', 'Otter-Pine-5');
    expect(locked.ok).toBe(false);
    if (!locked.ok) expect(locked.says).toMatch(/locked out of the Scorer door/);
    // A second device behind the same address keeps working.
    expect((await store.check('deviceBBBBBBBBBBBBBB', 'scorer', 'Otter-Pine-5')).ok).toBe(true);
    expect(store.lockouts()).toHaveLength(1);
  });

  it('doubles the lock on repeat, up to the cap', async () => {
    t += FIRST_LOCK_MS + 1;
    for (let i = 0; i < 5; i += 1) await store.check('deviceAAAAAAAAAAAAAA', 'scorer', 'wrong');
    const until = Date.parse(store.lockouts()[0]!.until);
    expect(until - t).toBe(2 * FIRST_LOCK_MS);
    for (let round = 0; round < 6; round += 1) {
      t = Date.parse(store.lockouts()[0]!.until) + 1;
      for (let i = 0; i < 5; i += 1) await store.check('deviceAAAAAAAAAAAAAA', 'scorer', 'wrong');
    }
    expect(Date.parse(store.lockouts()[0]!.until) - t).toBe(LOCK_CAP_MS);
  });

  it('lets the admin clear a lock at once', () => {
    expect(store.clearLockouts('deviceAA')).toBe(1);
    expect(store.lockouts()).toHaveLength(0);
  });
});

describe('door-wide limits', () => {
  it('locks a door for every device after too many misses from many devices, until the admin clears it', async () => {
    const door = new AccessStore(new MachineStore(join(dir, 'door')), now, async () => {});
    expect(await door.setCode('official', 'Heron-Maple-8')).toEqual({ ok: true });
    // A client that drops its cookie looks like a new device each time; only four misses each, so no device lock.
    for (let i = 0; i < DOOR_MISS_LIMIT; i += 1) expect((await door.check(`fresh-device-${Math.floor(i / 4)}-xxxxxxxx`, 'official', `guess-${i}`)).ok).toBe(false);
    const refused = await door.check('another-device-xxxxxxxx', 'official', 'Heron-Maple-8');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.says).toMatch(/Official door is locked for every device/);
    expect(door.lockouts()).toContainEqual(expect.objectContaining({ device: ALL_DEVICES, door: 'official' }));
    // Other doors are not affected.
    expect(await door.setCode('scorer', 'Otter-Pine-5')).toEqual({ ok: true });
    expect((await door.check('another-device-xxxxxxxx', 'scorer', 'Otter-Pine-5')).ok).toBe(true);
    expect(door.clearLockouts()).toBeGreaterThan(0);
    expect((await door.check('another-device-xxxxxxxx', 'official', 'Heron-Maple-8')).ok).toBe(true);
  });

  it('opens again once the window passes, and forgets idle device doors', async () => {
    const door = new AccessStore(new MachineStore(join(dir, 'window')), now, async () => {});
    expect(await door.setCode('official', 'Heron-Maple-8')).toEqual({ ok: true });
    for (let i = 0; i < DOOR_MISS_LIMIT; i += 1) await door.check(`dev-${i}-xxxxxxxxxxxxxx`, 'official', 'wrong');
    expect((await door.check('dev-ok-xxxxxxxxxxxxxx', 'official', 'Heron-Maple-8')).ok).toBe(false);
    t += Math.max(DOOR_WINDOW_MS, LOCK_CAP_MS) + 1;
    expect((await door.check('dev-ok-xxxxxxxxxxxxxx', 'official', 'Heron-Maple-8')).ok).toBe(true);
    expect(door.lockouts()).toEqual([]);
  });

  it('checks only a few codes at once at one door', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const door = new AccessStore(new MachineStore(join(dir, 'busy')), now, () => gate);
    expect(await door.setCode('official', 'Heron-Maple-8')).toEqual({ ok: true });
    const pending = Array.from({ length: DOOR_CONCURRENT_CHECKS }, (_, i) => door.check(`busy-${i}-xxxxxxxxxxxxx`, 'official', 'wrong'));
    // The four checks count as started at once, before any scrypt finishes.
    const extra = await door.check('busy-extra-xxxxxxxxxx', 'official', 'Heron-Maple-8');
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.says).toMatch(/checking other codes/);
    release();
    await Promise.all(pending);
    expect((await door.check('busy-extra-xxxxxxxxxx', 'official', 'Heron-Maple-8')).ok).toBe(true);
  });
});

describe('sessions', () => {
  it('end at local midnight or after 16 hours, whichever is first', () => {
    const morning = new Date(2027, 0, 16, 9, 0, 0);
    expect(sessionExpiry(morning).getTime()).toBe(nextLocalMidnight(morning).getTime());
    const late = new Date(2027, 0, 16, 23, 30, 0);
    expect(sessionExpiry(late).getTime()).toBe(new Date(2027, 0, 17, 0, 0, 0).getTime());
  });

  it('expire, and changing a code signs out that role', async () => {
    const s = store.startSession('scorer', 'deviceCCCCCCCCCCCCCC', '192.168.1.40');
    expect(store.session(s.token)?.role).toBe('scorer');
    await store.setCode('scorer', 'Badger-Fern-8');
    expect(store.session(s.token)).toBeNull();
    const s2 = store.startSession('scorer', 'deviceCCCCCCCCCCCCCC', '192.168.1.40');
    t = s2.expiresAt.getTime();
    expect(store.session(s2.token)).toBeNull();
  });
});
