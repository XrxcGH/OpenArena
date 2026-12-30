import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../src/core.js';
import { publicSeason } from '../src/season.js';
import type { PackChoiceOut, ProgramChoiceOut } from '../src/desk/catalog.js';
import { Device } from './device.js';

/** The one admin code; every device signs in with it. */
const CODE = 'gw-admin-71x';

/** Fixture teams from the FRC profile's fixture range, never real team numbers. */
const teamsCsv = (count: number) => ['number,displayName', ...Array.from({ length: count }, (_, i) => `${25500 + i},Fixture Team ${i + 1}`)].join('\n');

/** What the first-run wizard saves for a fictional FRC shop scrimmage. */
const eventSettings = (seasonPackId: string) => ({
  eventKey: 'frc-shop-scrimmage',
  name: 'FRC shop scrimmage',
  shortName: 'FRC scrim',
  startDate: '2027-02-06',
  endDate: '2027-02-06',
  timeZone: 'America/Los_Angeles',
  programId: 'frc',
  seasonPackId,
  eventTier: 'standard',
  fieldSystemMode: 'allInOne',
  official: false,
  hostKind: 'groundworkInHouse',
  hostName: 'Groundwork Robotics',
  fields: [{ fieldId: '1', label: 'Field 1' }],
});

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'openarena-frc-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Boots with the FTC default, as the desktop app does; the wizard's FRC choice must win. */
async function boot(name: string): Promise<RunningCore> {
  return startCore(
    { dataDir: join(root, name, 'data'), settingsDir: join(root, name, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'frc-shop-scrimmage', program: 'ftc', version: 'test' },
    { loopbackIsDesk: false },
  );
}

/** Codes, the FRC event, teams, and a published schedule. Returns signed-in devices. */
async function setUp(core: RunningCore, packId: string, teams: number, matchesPerTeam: number) {
  const base = () => `http://127.0.0.1:${core.port}`;
  const admin = new Device(base);
  const first = await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE });
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  const settings = await admin.post('/api/event/settings', { settings: eventSettings(packId) });
  expect(settings.status, JSON.stringify(settings.body)).toBe(200);
  const finish = await admin.post('/api/wizard/finish');
  expect(finish.status, JSON.stringify(finish.body)).toBe(200);
  const imported = await admin.post('/api/teams/import', { csv: teamsCsv(teams) });
  expect(imported.body.imported, JSON.stringify(imported.body)).toBe(teams);
  const gen = await admin.post('/api/schedule/generate', { matchesPerTeam, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 5000 });
  expect(gen.status, JSON.stringify(gen.body)).toBe(200);
  const pub = await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true });
  expect(pub.status, JSON.stringify(pub.body)).toBe(200);

  const desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
  const ref = new Device(base);
  expect((await ref.post('/api/session/sign-in', { role: 'official', code: CODE })).status).toBe(200);
  const tablets = { red: new Device(base), blue: new Device(base) };
  for (const t of Object.values(tablets)) expect((await t.post('/api/session/sign-in', { role: 'scorer', code: CODE })).status).toBe(200);
  return { admin, desk, ref, tablets };
}

type Devices = Awaited<ReturnType<typeof setUp>>;

/** Load, start, end, one entry from each alliance's scorer tablet, then the head referee commits and the desk posts. */
async function playAndCommit(d: Devices, matchKey: string, red: Record<string, unknown>, blue: Record<string, unknown>, seq: number) {
  const loaded = await d.desk.post('/api/match/load', { matchKey });
  expect(loaded.status, JSON.stringify(loaded.body)).toBe(200);
  for (const [st, t] of Object.entries(d.tablets)) expect((await t.post('/api/score/presence', { stationId: st })).status).toBe(200);
  expect((await d.desk.post('/api/match/start', { matchKey })).status).toBe(200);
  expect((await d.desk.post('/api/match/end', { matchKey })).status).toBe(200);
  for (const [st, values] of [['red', red], ['blue', blue]] as const) {
    const r = await d.tablets[st].post('/api/score/entry', { matchKey, stationId: st, device: `tablet-${st}`, seq, values, final: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const c = await d.ref.post('/api/review/commit', { matchKey });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  expect((await d.desk.post('/api/match/post', { matchKey })).status).toBe(200);
}

describe('an FRC event on the REBUILT pack', () => {
  let core: RunningCore;
  let d: Devices;
  beforeAll(async () => {
    core = await boot('rebuilt');
    d = await setUp(core, 'frc-2026-rebuilt', 12, 6);
  }, 60_000);
  afterAll(async () => {
    await core.close();
  });

  it('schedules every match 3 per side with no team twice in a match', () => {
    const s = core.state();
    expect(s.matches.order.length).toBe(12);
    for (const key of s.matches.order) {
      const sides = s.matches.byKey[key]!.match.sides;
      expect(sides.map((x) => x.teams.length)).toEqual([3, 3]);
      const all = sides.flatMap((x) => x.teams);
      expect(new Set(all).size).toBe(6);
    }
  });

  it('scores a match from the red and blue tablets and ranks by FRC ranking points', async () => {
    // Red: 110 FUEL (ENERGIZED), tower 3 + 2 levels for 50 points (TRAVERSAL), and a win. Blue: 35 FUEL.
    const red = { 's.red.autoFuel': 20, 's.red.teleopFuel': 90, 'r.red.red1.towerLevel': 3, 'r.red.red2.towerLevel': 2 };
    const blue = { 's.blue.autoFuel': 5, 's.blue.teleopFuel': 30 };
    await playAndCommit(d, 'qm1', red, blue, 1);
    const result = core.state().scoring.results.qm1!;
    expect(result.sides.map((x) => x.score)).toEqual([160, 35]);
    expect(result.result).toEqual({ winner: 'red', tie: false });
    const updated = core.log.events.filter((e) => e.type === 'rankings.updated');
    expect(updated.length).toBeGreaterThan(0);
    const rows = core.state().rankings.standings!.rows;
    expect(rows[0]!.rankingScore).toBe(5);
    expect(rows.every((r) => typeof r.rankingScore === 'number')).toBe(true);
    const redTeams = core.state().matches.byKey.qm1!.match.sides[0]!.teams;
    expect(redTeams).toContain(rows[0]!.team);
  });

  it('refuses FRC robot control at the core, and Stop All still answers without a gate', async () => {
    const r = await core.robot.act('setting', { value: 'test', reason: 'Shop test.', acknowledgeUnverified: true, adminCode: CODE });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.says).toMatch(/^Robot control is not available for this program\./);
    const stop = await core.robot.act('stop-all', {});
    expect(stop.ok).toBe(true);
  });

  it('stops both matches when two run, from one press', async () => {
    const two = await boot('two-fields');
    try {
      const desk = new Device(() => `http://127.0.0.1:${two.port}`);
      const ok = async (path: string, body: unknown = {}) => {
        const r = await desk.post(path, body);
        expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBe(200);
        return r.body;
      };
      await ok('/api/wizard/admin-code', { code: CODE, confirm: CODE });
      await ok('/api/event/settings', { settings: { ...eventSettings('frc-2026-rebuilt'), fields: [{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'Field 2' }] } });
      await ok('/api/wizard/finish');
      await ok('/api/teams/import', { csv: teamsCsv(12) });
      for (const role of ['desk', 'official']) await ok('/api/session/sign-in', { role, code: CODE });
      const keys: string[] = [];
      for (const fieldId of ['1', '2']) keys.push((await ok('/api/practice/open', { fieldId })).result.matchKey);
      for (const matchKey of keys) await ok('/api/match/start', { matchKey, override: true });
      expect((await ok('/api/robot/stop-all')).aborted).toEqual(keys);
      expect(keys.map((k) => two.state().matches.byKey[k]!.state)).toEqual(['aborted', 'aborted']);
    } finally {
      await two.close();
    }
  });

  it('tells the UI that FRC robot control is not offered, and how each pack ranks', async () => {
    const desk = await d.desk.get('/api/desk');
    expect(desk.status).toBe(200);
    const programs = desk.body.programs as ProgramChoiceOut[];
    const frc = programs.find((p) => p.programId === 'frc')!;
    expect(frc.robotControl.offered).toBe(false);
    expect(frc.robotControl.notOffered?.title).toBe('FRC robot control is not offered');
    expect(frc.robotControl.notOffered?.body).toHaveLength(2);
    const ftc = programs.find((p) => p.programId === 'ftc')!;
    expect(ftc.robotControl).toEqual({ offered: true, notOffered: null });
    for (const id of ['table-play', 'fictional']) expect(programs.find((p) => p.programId === id)!.robotControl.offered).toBe(false);

    const packs = desk.body.packs as PackChoiceOut[];
    expect(packs.find((p) => p.packId === 'frc-2026-rebuilt')).toMatchObject({ programId: 'frc', gameName: 'REBUILT', fictional: false, rankedBy: 'rankingPoints' });
    expect(packs.find((p) => p.packId === 'frc-2026-alliance-score')).toMatchObject({ programId: 'frc', rankedBy: 'scoreOrder' });
    expect(packs.filter((p) => p.programId === 'ftc').map((p) => p.packId)).toEqual(['ftc-2026-27-biobuzz', 'demo-fictional-ftc']);
  });

  it('serves the FRC season to the timer and scorer pages: 6 stations and 8 periods', () => {
    const season = publicSeason('frc');
    expect(season.pack?.packId).toBe('frc-2026-rebuilt');
    expect(season.pack?.stations).toHaveLength(6);
    expect(season.pack?.periods).toHaveLength(8);
    expect(season.profile?.sides.map((s) => s.id)).toEqual(['red', 'blue']);
  });
});

describe('an FRC event on the alliance score pack', () => {
  let core: RunningCore;
  let d: Devices;
  beforeAll(async () => {
    core = await boot('alliance-score');
    d = await setUp(core, 'frc-2026-alliance-score', 6, 4);
  }, 60_000);
  afterAll(async () => {
    await core.close();
  });

  it('lists teams in plain score order, by average alliance score', async () => {
    await playAndCommit(d, 'qm1', { 's.red.allianceScore': 120 }, { 's.blue.allianceScore': 80 }, 1);
    await playAndCommit(d, 'qm2', { 's.red.allianceScore': 40 }, { 's.blue.allianceScore': 150 }, 2);
    const s = core.state();
    expect(s.scoring.results.qm1!.sides.map((x) => x.score)).toEqual([120, 80]);
    expect(s.scoring.results.qm2!.sides.map((x) => x.score)).toEqual([40, 150]);

    // Each team's average alliance score over the committed matches.
    const sums = new Map<string, { total: number; n: number }>();
    for (const key of ['qm1', 'qm2']) {
      const sides = s.matches.byKey[key]!.match.sides;
      s.scoring.results[key]!.sides.forEach((side, i) => {
        for (const t of sides[i]!.teams) {
          const a = sums.get(t) ?? { total: 0, n: 0 };
          sums.set(t, { total: a.total + side.score, n: a.n + 1 });
        }
      });
    }
    const avg = (t: string) => {
      const a = sums.get(t);
      return a ? a.total / a.n : 0;
    };
    const rows = s.rankings.standings!.rows;
    expect(rows.every((r) => r.rankingScore === 0)).toBe(true);
    for (let i = 1; i < rows.length; i += 1) expect(avg(rows[i - 1]!.team)).toBeGreaterThanOrEqual(avg(rows[i]!.team));
    expect(avg(rows[0]!.team)).toBe(Math.max(...[...sums.keys()].map(avg)));
  });
});
