import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../src/core.js';
import { publicState } from '../src/http.js';
import { Device } from './device.js';

const CODE = 'gw-admin-71x';
const SETTINGS = {
  eventKey: 'hold-scrimmage', name: 'Hold scrimmage', shortName: 'Hold scrim', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles',
  programId: 'ftc', seasonPackId: 'demo-fictional-ftc', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'teamHostedPractice', hostName: 'Fixture host',
  fields: [{ fieldId: '1', label: 'Field 1' }],
};

describe('HOLD EVENT', () => {
  let root: string;
  let core: RunningCore;
  let desk: Device;
  let head: Device;
  let keys: string[];

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-hold-'));
    core = await startCore(
      { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'hold-scrimmage', program: 'ftc', version: 'test' },
      { loopbackIsDesk: false },
    );
    const device = () => new Device(() => `http://127.0.0.1:${core.port}`);
    const admin = device();
    await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE });
    await admin.post('/api/event/settings', { settings: SETTINGS });
    await admin.post('/api/wizard/finish');
    await admin.post('/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n') });
    const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: 3, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 5000 });
    expect((await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);
    keys = [...core.state().matches.order];
    desk = device();
    head = device();
    await desk.post('/api/session/sign-in', { role: 'desk', code: CODE });
    await head.post('/api/session/sign-in', { role: 'official', code: CODE });
  });
  afterAll(async () => {
    await core.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('has no hold in the state of an event that never used it', () => {
    expect(JSON.stringify(core.state())).not.toContain('"hold"');
  });

  it('refuses a load, a start, and a practice match, and never a stop or the end of a running match', async () => {
    expect((await desk.post('/api/match/load', { matchKey: keys[0] })).status).toBe(200);
    expect((await head.post('/api/hold/start')).body.hold).toMatchObject({ heldBy: 'headReferee', reason: null });
    const start = await desk.post('/api/match/start', { matchKey: keys[0], override: true });
    expect([start.status, start.body.says]).toEqual([409, 'The event is held. End the hold before a match loads or starts.']);
    expect((await desk.get(`/api/match/console?match=${encodeURIComponent(keys[0]!)}`)).body.start.blockers).toContain(start.body.says);
    expect((await desk.post('/api/practice/open', { fieldId: '1' })).status).not.toBe(200);
    expect((await head.post('/api/hold/end')).status).toBe(200);

    expect((await desk.post('/api/match/start', { matchKey: keys[0], override: true })).status).toBe(200);
    expect((await desk.post('/api/hold/start')).status).toBe(200);
    expect(core.state().matches.byKey[keys[0]!]!.state).toBe('running');
    expect((await desk.post('/api/match/end', { matchKey: keys[0] })).status).toBe(200);
    expect((await desk.post('/api/hold/end')).status).toBe(200);
  });

  it('is ended by the job that set it; the other one needs a second press, and a late press never ends a newer hold', async () => {
    const first = (await head.post('/api/hold/start')).body.hold;
    // The desk pressing HOLD EVENT too keeps the hold, its owner, and its time.
    expect((await desk.post('/api/hold/start')).body.hold).toEqual(first);
    expect((await desk.post('/api/hold/why', { reason: 'other' })).status).toBe(403);
    expect((await head.post('/api/hold/why', { reason: 'question' })).body.hold).toEqual({ ...first, reason: 'question' });
    expect((await desk.post('/api/hold/end', { at: first.at })).body.code).toBe('confirm');
    expect((await desk.post('/api/hold/end', { at: '2027-02-06T09:00:00.000-08:00', sure: true })).status).toBe(409);
    expect((await desk.post('/api/hold/end', { at: first.at, sure: true })).body.hold).toBeNull();
  });

  it('never tells the audience, and stays through a restart', async () => {
    await head.post('/api/hold/start');
    expect(JSON.stringify(publicState(core.state()))).not.toContain('heldBy');
    const lines = readFileSync(core.log.file, 'utf8').split('\n').filter((l) => l.includes('desk.hold.'));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((l) => l.includes('"visibility":"private"'))).toBe(true);
    const seen = core.state().hold;
    await core.close();
    core = await startCore(
      { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'hold-scrimmage', program: 'ftc', version: 'test' },
      { loopbackIsDesk: false },
    );
    expect(core.state().hold).toEqual(seen);
  });
});
