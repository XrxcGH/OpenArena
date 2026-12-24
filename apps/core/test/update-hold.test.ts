/** What an update of OpenArena waits for: a match, the banner, and an event in progress. Not sure counts as in progress. */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blankEvent, initialState, says, type OpenArenaState } from '@openarena/domain';
import type { RunningCore } from '../src/core.js';
import { EventLibrary } from '../src/desk/library.js';
import { openCore } from '../src/open.js';
import { updateHold, updateRefusal, type HoldFacts } from '../src/update-hold.js';
import { Device } from './device.js';

const EVENT = { startDate: '2027-01-16', endDate: '2027-01-17', timeZone: 'America/Los_Angeles' };
const facts = (over: Partial<HoldFacts> = {}): HoldFacts => ({ home: false, event: EVENT, benchRunning: false, backedUp: true, now: new Date('2027-01-10T18:00:00Z'), ...over });
/** A state with these matches, as level:state. */
function withMatches(...list: string[]): OpenArenaState {
  const s = initialState();
  list.forEach((m, i) => {
    const [level, state] = m.split(':');
    s.matches.byKey[`m${i}`] = { match: { matchKey: `m${i}`, level, number: i + 1 }, state } as never;
  });
  return s;
}
const eventIs = (s: OpenArenaState, over: Partial<HoldFacts> = {}) => updateHold(s, facts(over)).event;

describe('whether an event is in progress', () => {
  it('is no event on the Events home', () => {
    expect(eventIs(initialState(), { home: true, event: null })).toBe('none');
  });

  it('starts with a published schedule, a match, or its first day', () => {
    const s = initialState();
    expect(eventIs(s)).toBe('before');
    expect(eventIs(s, { event: null })).toBe('before');
    expect(eventIs(s, { now: new Date('2027-01-16T07:59:00Z') })).toBe('before');
    expect(eventIs(s, { now: new Date('2027-01-16T08:01:00Z') })).toBe('inProgress');
    expect(eventIs(withMatches('qualification:scheduled'))).toBe('inProgress');
    expect(eventIs(withMatches('qualification:scheduled'), { event: null })).toBe('inProgress');
    s.schedule.publishedLevels.push('qualification');
    expect(eventIs(s)).toBe('inProgress');
    // A practice match weeks ahead is not the event.
    expect(eventIs(withMatches('practice:posted'))).toBe('before');
  });

  it('ends a whole day after its last day, and only with every match posted or stopped', () => {
    const played = withMatches('qualification:posted', 'qualification:aborted');
    const late = { now: new Date('2027-01-19T08:01:00Z') };
    expect(eventIs(played, { now: new Date('2027-01-19T07:59:00Z') })).toBe('inProgress');
    expect(eventIs(played, late)).toBe('finished');
    for (const left of ['scheduled', 'loaded', 'running', 'scoring', 'underReview', 'committed', 'replayPending']) expect(eventIs(withMatches('qualification:posted', `playoff:${left}`), late), left).toBe('inProgress');
  });

  it('counts a date it cannot read as in progress', () => {
    expect(eventIs(initialState(), { event: { ...EVENT, startDate: '', endDate: '' } })).toBe('inProgress');
  });
});

describe('what stops an update', () => {
  it('is a match loaded or running, a bench test, or the banner, also when an admin asks', () => {
    for (const s of ['practice:loaded', 'qualification:running']) {
      const hold = updateHold(withMatches(s), facts());
      expect(hold.match).toBe(true);
      expect(updateRefusal(hold, true)).toBe(says('update.match'));
    }
    expect(updateHold(initialState(), facts({ benchRunning: true })).match).toBe(true);
    const s = initialState();
    s.alerts.emergency = { message: 'x' } as never;
    expect(updateRefusal(updateHold(s, facts()), true)).toBe(says('update.emergency'));
  });

  it('is an event in progress only when nobody asked', () => {
    const hold = updateHold(withMatches('qualification:scheduled'), facts());
    expect(updateRefusal(hold, false)).toBe(says('update.event'));
    expect(updateRefusal(hold, true)).toBeNull();
  });
});

describe('a running core', () => {
  let dir: string;
  let core: RunningCore;
  const now = new Date('2027-01-10T18:00:00Z');
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openarena-update-'));
    const root = join(dir, 'events');
    mkdirSync(join(root, 'shop-a', 'logs'), { recursive: true });
    writeFileSync(join(root, 'shop-a', 'event.json'), JSON.stringify({ ...blankEvent(), ...EVENT, eventKey: 'shop-a', name: 'Practice A', shortName: 'A', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', fieldSystemMode: 'allInOne', wizardCompletedAt: '2026-12-20T12:00:00.000Z' }));
    new EventLibrary({ root, machineDir: join(dir, 'machine') }).setCurrent('shop-a', null);
    core = await openCore({ dataDir: join(dir, 'unused'), settingsDir: join(dir, 'machine'), eventsDir: root, pinned: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'unconfigured', program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true, now: () => now });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await core.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const device = () => new Device(() => `http://127.0.0.1:${core.port}`);

  it('backs up the open event before it says yes', () => {
    expect(core.updateHold()).toEqual({ match: false, emergency: false, event: 'before', backedUp: false });
    expect(core.prepareUpdate(false)).toBeNull();
    expect(core.state().ops.lastBackup).toMatchObject({ ok: true });
    expect(core.updateHold().backedUp).toBe(true);
    expect(existsSync(join(dir, 'events', 'shop-a', 'event.json'))).toBe(true);
  });

  it('answers only an admin on this computer, and refuses under the banner', async () => {
    const admin = device();
    expect((await admin.post('/api/wizard/admin-code', { code: 'Kestrel-Harbor-42', confirm: 'Kestrel-Harbor-42' })).status).toBe(200);
    expect(await device().post('/api/update/check', {})).toMatchObject({ status: 401, body: { signIn: 'admin' } });
    expect((await admin.post('/api/update/check', {})).status).toBe(200);
    expect((await admin.post('/api/emergency/raise', { kind: 'evacuate', confirm: true })).status).toBe(200);
    expect(await admin.post('/api/update/check', {})).toMatchObject({ status: 409, body: { says: says('update.emergency') } });
    const backup = core.state().ops.lastBackup;
    expect(core.prepareUpdate(true)).toBe(says('update.emergency'));
    expect(core.state().ops.lastBackup).toBe(backup);
  });
});
