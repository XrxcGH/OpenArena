import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../src/core.js';
import { Device } from './device.js';

const CODES = { admin: 'gw-admin-71x', desk: 'desk-k3y9', scorer: 'scr-5t7u' };

/** Fixture teams from the FRC profile's fixture range, never real team numbers. */
const TEAMS = Array.from({ length: 12 }, (_, i) => String(25500 + i));
const teamsCsv = ['number,displayName', ...TEAMS.map((t, i) => `${t},Fixture Team ${i + 1}`)].join('\n');

const sides = (red: string[], blue: string[]) => [
  { id: 'red', teams: red },
  { id: 'blue', teams: blue },
];

let root: string;
let core: RunningCore;
let desk: Device;
let tablets: { red: Device; blue: Device };
const types = () => core.log.events.map((e) => e.type);

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'openarena-frc-practice-'));
  // Boots with the FTC default, as the desktop app does; the wizard's FRC choice must win.
  core = await startCore(
    { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'frc-shop-scrimmage', program: 'ftc', version: 'test' },
    { loopbackIsDesk: false },
  );
  const base = () => `http://127.0.0.1:${core.port}`;
  const admin = new Device(base);
  expect((await admin.post('/api/wizard/admin-code', { code: CODES.admin, confirm: CODES.admin })).status).toBe(200);
  for (const role of ['desk', 'scorer'] as const) {
    expect((await admin.post('/api/codes/set', { role, code: CODES[role], confirm: CODES[role], adminCode: CODES.admin })).status).toBe(200);
  }
  const settings = await admin.post('/api/event/settings', {
    settings: {
      eventKey: 'frc-shop-scrimmage',
      name: 'FRC shop scrimmage',
      shortName: 'FRC scrim',
      startDate: '2027-02-06',
      endDate: '2027-02-06',
      timeZone: 'America/Los_Angeles',
      programId: 'frc',
      seasonPackId: 'frc-2026-rebuilt',
      eventTier: 'standard',
      fieldSystemMode: 'allInOne',
      official: false,
      hostKind: 'groundworkInHouse',
      hostName: 'Groundwork Robotics',
      fields: [{ fieldId: '1', label: 'Field 1' }],
    },
  });
  expect(settings.status, JSON.stringify(settings.body)).toBe(200);
  expect((await admin.post('/api/wizard/finish')).status).toBe(200);
  expect((await admin.post('/api/teams/import', { csv: teamsCsv })).body.imported).toBe(12);
  desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODES.desk })).status).toBe(200);
  tablets = { red: new Device(base), blue: new Device(base) };
  for (const t of Object.values(tablets)) expect((await t.post('/api/session/sign-in', { role: 'scorer', code: CODES.scorer })).status).toBe(200);
}, 60_000);

afterAll(async () => {
  await core.close();
  rmSync(root, { recursive: true, force: true });
});

/** Open, start, end, the desk shows the final score, then keeps it. Returns the match key. */
async function runPractice(red: string[], blue: string[], seq: number, values?: { red: Record<string, unknown>; blue: Record<string, unknown> }): Promise<string> {
  const opened = await desk.post('/api/practice/open', { sides: sides(red, blue) });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  const matchKey = opened.body.result.matchKey as string;
  expect((await desk.post('/api/match/start', { matchKey })).status).toBe(200);
  if (values) {
    for (const st of ['red', 'blue'] as const) {
      const r = await tablets[st].post('/api/score/entry', { matchKey, stationId: st, device: `tablet-${st}`, seq, values: values[st] });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
  }
  expect((await desk.post('/api/match/end', { matchKey })).status).toBe(200);
  const c = await desk.post('/api/review/commit', { matchKey });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  const kept = await desk.post('/api/practice/keep', { matchKey });
  expect(kept.status, JSON.stringify(kept.body)).toBe(200);
  return matchKey;
}

describe('FRC practice matches', () => {
  it('sizes the picker from the profile: 2 sides x 3 teams gives 6', async () => {
    const r = await desk.get('/api/pack');
    expect(r.body.practiceShape).toEqual({ sides: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }], teamsPerSide: 3 });
  });

  it('creates, loads, runs, and commits a practice match with 6 FRC teams (keys pm1, pm2)', async () => {
    const red = { 's.red.autoFuel': 20, 's.red.teleopFuel': 90 };
    const blue = { 's.blue.autoFuel': 5, 's.blue.teleopFuel': 30 };
    const key = await runPractice(TEAMS.slice(0, 3), TEAMS.slice(3, 6), 1, { red, blue });
    expect(key).toBe('pm1');
    const scheduled = core.log.events.find((e) => e.type === 'match.scheduled' && e.data.matchKey === 'pm1')!;
    expect(scheduled.data).toMatchObject({ level: 'practice', number: 1, sides: sides(TEAMS.slice(0, 3), TEAMS.slice(3, 6)) });
    const final = core.log.events.filter((e) => e.type === 'score.final').at(-1)!;
    expect(final.data).toMatchObject({ matchKey: 'pm1', official: false });
    expect(core.state().scoring.results.pm1!.sides.map((s) => s.score)).toEqual([110, 35]);
  });

  it('runs a practice match with 4 teams and 2 empty stations', async () => {
    const key = await runPractice(TEAMS.slice(6, 8), TEAMS.slice(8, 10), 2);
    expect(key).toBe('pm2');
    expect(core.state().matches.byKey.pm2!.match.sides.map((s) => s.teams)).toEqual([TEAMS.slice(6, 8), TEAMS.slice(8, 10)]);
    expect(core.log.events.filter((e) => e.type === 'score.final').at(-1)!.data).toMatchObject({ matchKey: 'pm2', official: false });
  });

  it('never changes rankings after a practice commit (every team stays at 0 played)', () => {
    expect(types()).not.toContain('rankings.updated');
    expect(core.engine.standings().rows.every((r) => r.matchesCounted === 0)).toBe(true);
  });
});
