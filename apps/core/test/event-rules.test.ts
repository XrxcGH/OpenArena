import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { canonicalize } from '@openarena/event-log';
import { startCore, type RunningCore } from '../src/core.js';
import { says } from '@openarena/domain';
import { Device } from './device.js';
import { LOGS, disk, useHeldDisk, within } from './held-disk.js';

const CODE = 'gw-admin-71x';
/** Fixture teams from the FRC profile's fixture range, never real team numbers. */
const teamsCsv = (count: number) => ['number,displayName', ...Array.from({ length: count }, (_, i) => `${25500 + i},Fixture Team ${i + 1}`)].join('\n');

let root: string;
let core: RunningCore;
let admin: Device;
let desk: Device;
let ref: Device;
const tablets: Record<string, Device> = {};
const boot = () =>
  startCore({ dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'frc-rules', program: 'ftc', version: 'test' }, { loopbackIsDesk: false });
const signIn = async () => {
  const base = () => `http://127.0.0.1:${core.port}`;
  admin = new Device(base);
  desk = new Device(base);
  ref = new Device(base);
  tablets.red = new Device(base);
  tablets.blue = new Device(base);
  for (const [d, role] of [[admin, 'admin'], [desk, 'desk'], [ref, 'official'], [tablets.red, 'scorer'], [tablets.blue, 'scorer']] as const) await d.post('/api/session/sign-in', { role, code: CODE });
};
const ok = async (d: Device, path: string, body: unknown = {}) => {
  const r = await d.post(path, body);
  expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBe(200);
  return r.body;
};
const change = (changes: Record<string, unknown>, more = {}) => admin.post('/api/event/rules', { changes: Object.entries(changes).map(([key, value]) => ({ key, value })), ...more });
const fix = (key: string, value: unknown, more: Record<string, unknown> = {}) => admin.post('/api/event/rules/fix', { change: { key, value }, reason: 'Typed it wrong', headRefereeAgreed: true, adminCode: CODE, ...more });
const row = async (key: string) => (await desk.get('/api/event/rules')).body.settings.find((r: { key: string }) => r.key === key);

let undo: () => void;
beforeAll(async () => {
  undo = useHeldDisk();
  root = mkdtempSync(join(tmpdir(), 'openarena-rules-'));
  core = await boot();
  admin = new Device(() => `http://127.0.0.1:${core.port}`);
  await ok(admin, '/api/wizard/admin-code', { code: CODE, confirm: CODE });
  await ok(admin, '/api/event/settings', {
    settings: { eventKey: 'frc-rules', name: 'FRC rules', shortName: 'Rules', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'frc', seasonPackId: 'frc-2026-rebuilt', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] },
  });
  await ok(admin, '/api/wizard/finish');
  await ok(admin, '/api/teams/import', { csv: teamsCsv(12) });
  await signIn();
}, 60_000);
afterAll(async () => {
  await core.close();
  undo();
  rmSync(root, { recursive: true, force: true });
});

describe('the settings of one event', () => {
  it('starts with the official values, and only the admin may change them', async () => {
    expect(await row('match.autoSec')).toMatchObject({ value: 20, words: '0:20', official: '0:20', changed: false, lockState: { open: true } });
    expect((await desk.post('/api/event/rules', { changes: [{ key: 'match.autoSec', value: 15 }] })).status).toBe(401);
    expect(core.state().event).not.toHaveProperty('rules');
  });

  it('saves a list as one: a bad value leaves all of it as it was', async () => {
    expect((await change({ 'match.autoSec': 15, 'points.teleopFuel': 101 })).body.says).toBe('FUEL IN TELEOP: 0 TO 100');
    expect(core.state().event).not.toHaveProperty('rules');
  });

  describe('on a disk that refuses or hangs', () => {
    afterEach(() => disk.reset());
    const now = () => [core.state().event.settings!.eventTier, core.events.event!.eventTier, core.state().event.rules?.['points.teleopFuel'] ?? null];
    const both = { 'event.tier': 'districtChampionship', 'points.teleopFuel': 2 };

    it('changes nothing when event.json is refused, and says what is saved when the log is', async () => {
      disk.only = /event\.json/;
      disk.refuse = () => true;
      expect((await change(both)).status).toBe(500);
      expect(now()).toEqual(['standard', 'standard', null]);
      disk.only = LOGS;
      const r = await change(both);
      expect([r.status, r.body.says]).toEqual([500, says('log.partlySaved')]);
      expect(now()).toEqual(['standard', 'districtChampionship', null]);
      disk.reset();
      expect((await change(both)).status).toBe(200);
      expect(now()).toEqual(['districtChampionship', 'districtChampionship', 2]);
      expect((await change({ 'event.tier': 'standard', 'points.teleopFuel': 1 })).status).toBe(200);
      expect(now()).toEqual(['standard', 'standard', null]);
    });

    it('takes two changes that were sent together one after the other', async () => {
      disk.only = /event\.json/;
      disk.hold = true;
      const [level, name] = [change({ 'event.tier': 'districtChampionship' }), admin.post('/api/event/settings', { settings: { name: 'New name' } })];
      expect(await within(Promise.race([level, name]), 300)).toBe('pending');
      expect(now()).toEqual(['standard', 'standard', null]);
      expect(disk.stood).toEqual([]);
      disk.release();
      expect([(await level).status, (await name).status]).toEqual([200, 200]);
      expect(core.events.event).toMatchObject({ eventTier: 'districtChampionship', name: 'New name' });
      expect((await change({ 'event.tier': 'standard' })).status).toBe(200);
    });

    it('takes the values of the old season back together with the season', async () => {
      const season = (seasonPackId: string) => admin.post('/api/event/settings', { settings: { seasonPackId } });
      expect((await change({ 'points.teleopFuel': 2 })).status).toBe(200);
      const from = core.log.lastSeq;
      disk.refuse = (text) => text.includes('"type":"desk.event.set"');
      expect((await season('frc-2026-alliance-score')).status).toBe(500);
      expect([core.state().event.settings!.seasonPackId, core.state().event.rules]).toEqual(['frc-2026-rebuilt', { 'points.teleopFuel': 2 }]);
      disk.reset();
      expect((await season('frc-2026-alliance-score')).status).toBe(200);
      expect([core.state().event.settings!.seasonPackId, core.state().event.rules?.['points.teleopFuel']]).toEqual(['frc-2026-alliance-score', undefined]);
      expect(core.log.events.filter((e) => e.seq > from && e.type === 'desk.settings.applied')).toHaveLength(1);
      expect((await season('frc-2026-rebuilt')).status).toBe(200);
    });
  });

  it('gives the clock, the screens, and the schedule the new values', async () => {
    const r = await change({ 'match.autoSec': 15, 'points.teleopFuel': 2, 'goal.energized': 60, 'goal.traversal': 'off', 'schedule.matchesPerTeam': 3, 'selection.teamsPerAlliance': 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const season = (await desk.get('/api/public-season')).body;
    expect(season.pack.periods[0]).toMatchObject({ id: 'auto', endSec: 15 });
    expect(season.pack.scoringFields.find((f: { id: string }) => f.id === 'teleopFuel').points).toBe(2);
    const pub = (await new Device(() => `http://127.0.0.1:${core.port}`).get('/api/public-state')).body;
    expect(pub.event.rulesSeq).toBe(core.state().event.rulesSeq);
    expect(JSON.stringify(pub)).not.toContain('goal.energized');
    expect(core.engine.pack()!.alliances).toMatchObject({ size: 4, picksPerAlliance: 3, backups: false });
    // Back to the season's own value leaves nothing in the list.
    expect((await change({ 'match.autoSec': 20 })).status).toBe(200);
    expect(core.state().event.rules).not.toHaveProperty('match.autoSec');
  });

  it('locks the points when Q1 is loaded, and fixes a mistake only with the code, a reason, and the head referee', async () => {
    const gen = await ok(admin, '/api/schedule/generate', { minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 5000 });
    // A draft made with other settings is not published, because the page would then say something else than the schedule.
    await ok(admin, '/api/event/rules', { changes: [{ key: 'schedule.matchesPerTeam', value: 4 }, { key: 'schedule.restMin', value: 30 }] });
    const old = await admin.post('/api/schedule/publish', { draftId: gen.result.draftId, acceptFailedChecks: true });
    expect([old.status, old.body.says]).toEqual([409, 'The settings changed after this schedule was made: matches for each team from 3 to 4, rest from 5 to 30 minutes. Make the schedule again.']);
    await ok(admin, '/api/event/rules', { changes: [{ key: 'schedule.matchesPerTeam', value: 3 }, { key: 'schedule.restMin', value: 5 }] });
    await ok(admin, '/api/schedule/publish', { draftId: gen.result.draftId, acceptFailedChecks: true });
    expect(core.state().matches.order).toHaveLength(6);
    // The schedule is made for this season and these fields. A name may still change.
    for (const [settings, says] of [[{ fields: [{ fieldId: '2', label: 'Field 2' }] }, 'FIELDS'], [{ fields: [{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'Field 2' }] }, 'FIELDS'], [{ seasonPackId: 'frc-2026-alliance-score' }, 'SEASON']] as const) {
      const r = await admin.post('/api/event/settings', { settings });
      expect([r.status, r.body.says]).toEqual([409, `${says}: LOCKED SINCE THE SCHEDULE WAS PUBLISHED`]);
    }
    await ok(admin, '/api/event/settings', { settings: { fields: [{ fieldId: '1', label: 'Main field' }] } });
    await ok(admin, '/api/event/settings', { settings: { fields: [{ fieldId: '1', label: 'Field 1' }] } });
    // The published matches start 5:43 apart. Longer matches do not fit, so the core asks first.
    const long = { 'match.autoSec': 60, 'match.pauseSec': 30 };
    const asked = await change(long);
    expect([asked.status, asked.body.ask]).toEqual([409, 'keepTimes']);
    expect(asked.body.says).toBe('A MATCH AND ITS FIELD RESET WOULD TAKE 6:50. THE PUBLISHED MATCHES START 5:43 APART, SO EACH ONE WOULD RUN LATER');
    expect(core.state().event.rules).not.toHaveProperty('match.autoSec');
    expect((await change(long, { keepTimes: true })).status).toBe(200);
    expect((await change({ 'match.autoSec': 20, 'match.pauseSec': 3 })).status).toBe(200);
    expect((await change({ 'schedule.matchesPerTeam': 6 })).body.says).toContain('LOCKED SINCE THE SCHEDULE WAS PUBLISHED');

    await ok(desk, '/api/match/load', { matchKey: 'qm1' });
    expect((await change({ 'points.teleopFuel': 3 })).body.says).toBe('FUEL IN TELEOP: UNLOAD Q1, OR FIX A MISTAKE');
    expect((await change({ 'match.autoSec': 10 })).body.says).toBe('AUTO: UNLOAD Q1 TO CHANGE THIS');
    expect((await admin.post('/api/event/settings', { settings: { eventTier: 'districtChampionship' } })).body.says).toContain('EVENT LEVEL: UNLOAD Q1');
    expect((await fix('points.teleopFuel', 3, { headRefereeAgreed: false })).status).toBe(409);
    expect((await fix('points.teleopFuel', 3, { reason: '' })).status).toBe(409);
    expect((await fix('points.teleopFuel', 3, { adminCode: 'wrong-code' })).status).toBe(403);
    expect(core.state().event.rules!['points.teleopFuel']).toBe(2);
    expect((await fix('points.teleopFuel', 3)).status).toBe(200);
    expect(core.log.events.at(-1)).toMatchObject({ type: 'desk.settings.applied', visibility: 'private', data: { changes: [{ key: 'points.teleopFuel', from: 2, to: 3 }], fix: true, headRefereeAgreed: true, reason: 'Typed it wrong' } });
    // The event level is fixed the same way, and its reason is on record too.
    const level = { type: 'desk.settings.applied', data: { event: [{ key: 'event.tier', from: 'standard', to: 'districtChampionship' }], fix: true, headRefereeAgreed: true, reason: 'Typed it wrong' } };
    expect((await fix('event.tier', 'districtChampionship')).status).toBe(200);
    expect(core.log.events.at(-1)).toMatchObject(level);
    expect(core.state().event.settings!.eventTier).toBe('districtChampionship');
    expect((await fix('event.tier', 'standard')).status).toBe(200);
    expect((await fix('goal.energized', 60)).status).toBe(200);
    expect((await fix('goal.traversal', 'off')).status).toBe(200);
    expect(JSON.stringify(core.log.events)).not.toContain(CODE);
  });

  it('scores the match by the values of the event, then locks for good', async () => {
    for (const st of ['red', 'blue']) await ok(tablets[st]!, '/api/score/presence', { stationId: st });
    await ok(desk, '/api/match/start', { matchKey: 'qm1' });
    expect((await fix('points.teleopFuel', 5)).body.says).toBe('FUEL IN TELEOP: LOCKED WHILE Q1 RUNS');
    await ok(desk, '/api/match/end', { matchKey: 'qm1' });
    // 60 FUEL at 3 points reaches the lowered goal; 50 climb points would have been a bonus, and is not one here.
    const red = { 's.red.teleopFuel': 60, 'r.red.red1.towerLevel': 3, 'r.red.red2.towerLevel': 2 };
    await ok(tablets.red!, '/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-red', seq: 1, values: red, final: true });
    await ok(tablets.blue!, '/api/score/entry', { matchKey: 'qm1', stationId: 'blue', device: 'tablet-blue', seq: 1, values: { 's.blue.teleopFuel': 1 }, final: true });
    // The live score follows a fix at once, without another entry.
    const live = async (blue: number) => expect.poll(() => core.log.events.filter((e) => e.type === 'score.realtime').at(-1)?.data, { timeout: 5000 }).toMatchObject({ sides: [{ id: 'red' }, { id: 'blue', score: blue }] });
    await live(3);
    await ok(admin, '/api/event/rules/fix', { change: { key: 'points.teleopFuel', value: 5 }, reason: 'Typed it wrong', headRefereeAgreed: true, adminCode: CODE });
    await live(5);
    await ok(admin, '/api/event/rules/fix', { change: { key: 'points.teleopFuel', value: 3 }, reason: 'Typed it wrong', headRefereeAgreed: true, adminCode: CODE });
    await ok(ref, '/api/review/commit', { matchKey: 'qm1' });
    await ok(desk, '/api/match/post', { matchKey: 'qm1' });
    expect(core.state().scoring.results.qm1!.sides.map((x) => x.score)).toEqual([230, 3]);
    expect(core.state().rankings.standings!.rows[0]!.rankingScore).toBe(4);
    expect((await fix('points.teleopFuel', 1)).body.says).toBe('FUEL IN TELEOP: LOCKED SINCE THE FIRST RESULT WAS SAVED');
  });

  it('has the same event after a restart', async () => {
    const before = canonicalize(core.state().event);
    await core.close();
    core = await boot();
    await signIn();
    expect(canonicalize(core.state().event)).toBe(before);
    expect(core.engine.pack()!.scoringSchema.fields.find((f) => f.id === 'teleopFuel')!.points).toBe(3);
  });

  it('starts alliance selection with 4 teams in an alliance', async () => {
    const started = await desk.post('/api/playoffs/selection/start', { allianceCount: 2, confirmOpenMatches: true });
    // Only the six teams of Q1 are ranked, and two alliances of 4 need eight.
    expect(started.body.says).toContain('8');
  });
});
