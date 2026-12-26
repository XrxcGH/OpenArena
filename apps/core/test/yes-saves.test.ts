/**
 * What two people say yes to, and what two desks change at once, on a disk that stands still or refuses. A yes counts
 * only once it is saved, a recount is there whole or not at all, and no save takes out what another desk saved.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgreeView, LogDamage } from '@openarena/domain';
import { CODE, Event, PIN, no, ok, root, useRoot } from './crew-event.js';
import type { Device } from './device.js';
import { disk, until, untilFile, useHeldDisk, wait, within } from './held-disk.js';

useRoot();
let undo: () => void;
beforeAll(() => {
  undo = useHeldDisk();
});
afterEach(() => disk.reset());
afterAll(() => undo());

const lead = (d: Device, q: object) => d.post('/api/agree/yes', { ...q, who: 'eventLead', adminCode: CODE });
const head = (d: Device, q: object) => d.post('/api/agree/yes', { ...q, who: 'headReferee', pin: PIN });
const level = { kind: 'recount', change: { key: 'event.tier', value: 'districtChampionship' }, reason: 'This is a district championship' };
const yeses = async (d: Device) => Object.keys((ok(await d.get('/api/agree')) as AgreeView).questions.find((q) => q.kind === 'recount')?.yes ?? {});
const file = (e: Event, name: string) => join(root, e.name, 'data', name);
const eventFile = (e: Event) => JSON.parse(readFileSync(file(e, 'event.json'), 'utf8'));
const logName = `${encodeURIComponent('openarena:crew-shop')}.ndjson`;

/** An event with two saved results; 120 FUEL give a point that a district championship does not. */
async function played(e: Event): Promise<void> {
  await e.setUp('frc', 'frc-2026-rebuilt', 8, 6);
  ok(await e.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
  await e.signIn('scorer', 'scorer');
  await e.signIn('ref', 'official');
  for (const matchKey of e.state.matches.order.slice(0, 2)) await play(e, matchKey);
}
async function play(e: Event, matchKey: string): Promise<void> {
  const stations = e.core.engine.stations().map((s) => s.stationId);
  ok(await e.on('desk').post('/api/match/load', { matchKey }));
  for (const stationId of stations) await e.on('scorer').post('/api/score/presence', { stationId });
  ok(await e.on('desk').post('/api/match/start', { matchKey }));
  await e.end(matchKey);
  for (const s of stations) ok(await e.score('scorer', matchKey, s, s === 'red' ? { 's.red.teleopFuel': 120 } : {}));
  ok(await e.on('ref').post('/api/review/commit', { matchKey }));
  ok(await e.on('desk').post('/api/match/post', { matchKey }));
}
const points = (e: Event) => Object.values(e.state.scoring.results).map((r) => r.sides[0]!.rankingPoints);
const OLD = [{ win: 3, energized: 1 }, { win: 3, energized: 1 }];
const NEW = [{ win: 3 }, { win: 3 }];

describe('a yes', () => {
  const e = new Event('yes');
  beforeAll(() => played(e), 60_000);
  afterAll(() => e.core.close());
  afterEach(async () => {
    disk.reset();
    await e.on('desk').post('/api/agree/no', { kind: 'recount' });
  });

  it('that the disk refused does not count, also not after a restart', async () => {
    disk.refuse = () => true;
    expect((await lead(e.on('desk'), level)).status).toBe(500);
    disk.reset();
    expect(await yeses(e.on('desk'))).toEqual([]);
    expect(ok(await head(e.on('ref'), level))).toMatchObject({ decided: false });
    expect(e.state.scoring.recounts).toBeUndefined();
    ok(await e.on('desk').post('/api/agree/no', { kind: 'recount' }));
    disk.refuse = () => true;
    expect((await lead(e.on('desk'), level)).status).toBe(500);
    disk.reset();
    await e.core.close();
    await e.open('frc', 'crew-shop');
    expect(ok(await head(e.on('ref'), level))).toMatchObject({ decided: false });
  }, 30_000);

  it('that waits for the disk is shown to nobody, and falls together with what the other one decides on it', async () => {
    disk.hold = true;
    const first = lead(e.on('desk'), level);
    await until(() => e.core.log.waiting.length > 0);
    expect(await yeses(e.on('ref'))).toEqual([]);
    const second = head(e.on('ref'), level);
    expect(await within(Promise.race([first, second]), 300)).toBe('pending');
    disk.refuse = () => true;
    disk.release();
    expect([(await first).status, (await second).status]).toEqual([500, 500]);
    disk.reset();
    expect(points(e)).toEqual(OLD);
    expect(await yeses(e.on('desk'))).toEqual([]);
    expect(ok(await head(e.on('ref'), level))).toMatchObject({ decided: false });
  });

  it('stays when the disk refuses the no, or the decision', async () => {
    ok(await lead(e.on('desk'), level));
    disk.refuse = () => true;
    expect((await e.on('desk').post('/api/agree/no', { kind: 'recount' })).status).toBe(500);
    expect(await yeses(e.on('desk'))).toEqual(['eventLead']);
    expect((await head(e.on('ref'), level)).status).toBe(500);
    disk.reset();
    await wait(50);
    // Nothing of the decision is left: not the points, and not the level in the event's file.
    expect(points(e)).toEqual(OLD);
    expect(eventFile(e).eventTier).toBe('standard');
    expect(ok(await e.on('desk').get('/api/desk')).event.eventTier).toBe('standard');
    expect(await yeses(e.on('desk'))).toEqual(['eventLead']);
  });

  it('that decides says how the backup went, and the event file follows only behind the log', async () => {
    ok(await lead(e.on('desk'), level));
    disk.hold = true;
    const second = head(e.on('ref'), level);
    await until(() => e.state.scoring.recounts);
    await wait(200);
    expect(eventFile(e).eventTier).toBe('standard');
    disk.release();
    const r = ok(await second);
    expect(r).toMatchObject({ decided: true, says: 'The ranking points are counted again.' });
    expect(r).toHaveProperty('backup');
    expect(r.backup).not.toEqual({});
    await untilFile(() => eventFile(e).eventTier === 'districtChampionship');
    expect(points(e)).toEqual(NEW);
    e.sound();
  });

  it('is in force also when the event file does not follow, without a word about a lost entry at the next start', async () => {
    const back = { ...level, change: { key: 'event.tier', value: 'standard' } };
    const stray = vi.fn();
    process.on('unhandledRejection', stray);
    ok(await lead(e.on('desk'), back));
    disk.refusePlace = (f) => f.endsWith('event.json');
    ok(await head(e.on('ref'), back));
    await wait(100);
    process.off('unhandledRejection', stray);
    expect(stray).not.toHaveBeenCalled();
    expect(eventFile(e).eventTier).toBe('districtChampionship');
    expect(ok(await e.on('desk').get('/api/desk')).event.eventTier).toBe('standard');
    await e.core.close();
    disk.reset();
    await e.open('frc', 'crew-shop');
    await untilFile(() => eventFile(e).eventTier === 'standard');
    expect(points(e)).toEqual(OLD);
    expect(ok(await e.on('desk').get('/api/desk')).health.setupRepairs).toEqual([]);
  }, 30_000);

  it('to a new level takes out nothing of a save of the event that is on its way', async () => {
    ok(await lead(e.on('desk'), level));
    disk.only = /event\.json/;
    disk.hold = true;
    const saved = e.on('admin').post('/api/event/settings', { settings: { shortName: 'Shop' } });
    await wait(150);
    ok(await head(e.on('ref'), level));
    disk.release();
    ok(await saved);
    await untilFile(() => eventFile(e).eventTier === 'districtChampionship');
    expect(eventFile(e).shortName).toBe('Shop');
    expect(e.state.event.settings).toMatchObject({ eventTier: 'districtChampionship', shortName: 'Shop' });
    expect(points(e)).toEqual(NEW);
    e.sound();
  });
});

describe('two desks on a slow disk', () => {
  const e = new Event('desks');
  let a: Device;
  let b: Device;
  beforeAll(async () => {
    await e.setUp('frc', 'frc-2026-rebuilt', 8, 6);
    await e.crew(undefined, { ref1: 'Old Name' });
    [a, b] = [e.on('admin'), e.on('second')];
    ok(await b.post('/api/session/sign-in', { role: 'admin', code: CODE }));
  }, 60_000);
  afterAll(() => e.core.close());

  it('a referee gets the name of one desk, and the other desk is told', async () => {
    const { setup } = e.state.crew!;
    const name = (d: Device, ref1: string) => () => d.post('/api/crew/setup', { setup, from: setup, names: { ref1 }, namesFrom: { ref1: 'Old Name' } });
    disk.only = /crew-names/;
    disk.hold = true;
    const one = name(a, 'Name A')();
    await wait(150);
    const two = name(b, 'Name B')();
    await wait(150);
    disk.release();
    ok(await one);
    no(await two, 'crewChanged');
  });

  it('new names, a free seat and a new PIN when the log refuses its line', async () => {
    const seats = async () => ok(await a.get('/api/crew')).fields[0].seats.find((s: { seatId: string }) => s.seatId === 'ref1');
    const { setup } = e.state.crew!;
    const was = (await seats()).name;
    const more = { ...setup!, missingTablet: setup!.missingTablet === 'askDesk' ? 'doNotStart' : 'askDesk' };
    disk.refuse = () => true;
    expect((await a.post('/api/crew/setup', { setup: more, names: { ref1: 'Never' } })).body.says).toContain('Nothing was changed');
    expect((await seats()).name).toBe(was);
    disk.reset();
    await e.join('ref1');
    ok(await e.on('ref1').get('/api/referee/context'));
    disk.refuse = () => true;
    expect((await a.post('/api/crew/free', { seatId: 'ref1' })).body.says).toContain('Nothing was changed');
    disk.refuse = null;
    ok(await e.on('ref1').get('/api/referee/context'));
    disk.refuse = () => true;
    // The PIN is in its own file by then.
    expect((await a.post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE })).body.says).toContain('could not add it to the event log');
  });
});

describe('the end of the log is gone', () => {
  const damage = async (e: Event) => ok(await e.on('desk').get('/api/desk')).health.logDamage as LogDamage[];
  /** The log as it was before the entry, and what else a power cut may leave: the event file, and no snapshot. */
  const cutBefore = (e: Event, type: string) => {
    const lines = readFileSync(file(e, `logs/${logName}`), 'utf8').split('\n');
    const at = lines.map((l) => l.includes(`"type":"${type}"`)).lastIndexOf(true);
    writeFileSync(file(e, `logs/${logName}`), `${lines.slice(0, at).join('\n')}\n`);
  };

  it('right after a new event level: the results and the level fit again, and the desk is told', async () => {
    const e = new Event('level');
    await played(e);
    ok(await lead(e.on('desk'), level));
    ok(await head(e.on('ref'), level));
    await untilFile(() => eventFile(e).eventTier === 'districtChampionship');
    await e.core.close();
    cutBefore(e, 'desk.settings.applied');
    writeFileSync(file(e, `snapshots/${logName.replace('.ndjson', '.json')}`), '');
    await e.open('frc', 'crew-shop');
    try {
      expect(points(e)).toEqual(OLD);
      expect(e.state.event.settings!.eventTier).toBe('standard');
      const { event, health } = ok(await e.on('desk').get('/api/desk'));
      expect(event.eventTier).toBe('standard');
      expect(health.setupRepairs).toEqual([{ file: 'event.json', keptAs: null, fromLog: true, level: { was: 'DISTRICT CHAMP', now: 'REGIONAL OR DISTRICT' } }]);
      await untilFile(() => eventFile(e).eventTier === 'standard');
      // The two people can count it again.
      expect(ok(await e.on('desk').get('/api/recount')).choices.map((c: { value: unknown }) => c.value)).toContain('districtChampionship');
    } finally {
      await e.core.close();
    }
  }, 60_000);

  it('and a recount since is work that a restore of the older backup would take out', async () => {
    const e = new Event('recounted');
    await played(e);
    ok(await e.on('admin').post('/api/backup/location', { path: join(root, 'backups'), label: 'Fixture' }));
    ok(await e.on('desk').post('/api/backup/now'));
    await e.core.close();
    cutBefore(e, 'match.posted');
    await e.open('frc', 'crew-shop');
    try {
      expect(await damage(e)).toMatchObject([{ backup: { path: expect.any(String) } }]);
      expect((await damage(e))[0]!.onlyLook).toBeUndefined();
      ok(await lead(e.on('desk'), level));
      ok(await head(e.on('ref'), level));
      expect(await damage(e)).toMatchObject([{ onlyLook: true }]);
    } finally {
      await e.core.close();
    }
  }, 60_000);
});
