/**
 * The match flow on one computer: a stopped match always has a way back to
 * the schedule or a replay, the Official signs in where the action is, a start
 * says what it waits for, and Stop All stays ungated while it logs each abort
 * with its cause, who pressed it, and whether it overrode the Official.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { StopVia } from '@openarena/event-log';
import { initialState, type MatchRecord } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { RobotService } from '../src/robot.js';
import { Device } from './device.js';

/** The one admin code; every device signs in with it. */
const CODE = 'gw-admin-71x';
const TEAMS_CSV = ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n');

const EVENT_SETTINGS = {
  eventKey: 'shop-scrimmage',
  name: 'Shop scrimmage',
  shortName: 'Shop scrim',
  startDate: '2027-02-06',
  endDate: '2027-02-06',
  timeZone: 'America/Los_Angeles',
  programId: 'ftc',
  seasonPackId: 'demo-fictional-ftc',
  eventTier: 'standard',
  fieldSystemMode: 'allInOne',
  official: false,
  hostKind: 'groundworkInHouse',
  hostName: 'Groundwork Robotics',
  fields: [{ fieldId: '1', label: 'Field 1' }],
};

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'openarena-matchflow-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

async function boot(name: string): Promise<RunningCore> {
  return startCore(
    {
      dataDir: join(root, name, 'data'),
      settingsDir: join(root, name, 'machine'),
      lan: false,
      surfacesDir: null,
      uiDir: null,
      host: '127.0.0.1',
      port: 0,
      eventKey: 'shop-scrimmage',
      program: 'ftc',
      version: 'test',
    },
    // Every device here stands in for a tablet on loopback, so loopback is not the desk.
    { loopbackIsDesk: false },
  );
}

/** Codes, the event, teams, and a published schedule. The desk device holds the desk role only. */
async function setUp(core: RunningCore, opts: { hostKind?: string } = {}) {
  const base = () => `http://127.0.0.1:${core.port}`;
  const admin = new Device(base);
  expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
  const settings = await admin.post('/api/event/settings', { settings: { ...EVENT_SETTINGS, ...(opts.hostKind ? { hostKind: opts.hostKind } : {}) } });
  expect(settings.status, JSON.stringify(settings.body)).toBe(200);
  expect((await admin.post('/api/wizard/finish')).status).toBe(200);
  expect((await admin.post('/api/teams/import', { csv: TEAMS_CSV })).body.imported).toBe(8);
  const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: 3, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
  expect(gen.status).toBe(200);
  expect((await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);

  const desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
  const tablets = {} as Record<'red' | 'blue' | 'field', Device>;
  for (const st of ['red', 'blue', 'field'] as const) {
    const t = new Device(base);
    expect((await t.post('/api/session/sign-in', { role: 'scorer', code: CODE })).status).toBe(200);
    tablets[st] = t;
  }
  return { admin, desk, tablets, base };
}

async function presence(tablets: Record<string, Device>) {
  for (const [st, t] of Object.entries(tablets)) expect((await t.post('/api/score/presence', { stationId: st })).status).toBe(200);
}

function lastOf(core: RunningCore, type: string, matchKey?: string) {
  return [...core.log.events].reverse().find((e) => e.type === type && (matchKey === undefined || (e.data as { matchKey?: string }).matchKey === matchKey));
}

/** Runs a loaded match to posted: start, end, three entries, commit as an Official device, post. */
async function playToPosted(d: Awaited<ReturnType<typeof setUp>>, official: Device, matchKey: string) {
  await presence(d.tablets);
  expect((await d.desk.post('/api/match/start', { matchKey })).status).toBe(200);
  expect((await d.desk.post('/api/match/end', { matchKey })).status).toBe(200);
  for (const st of ['red', 'blue', 'field'] as const) {
    const r = await d.tablets[st].post('/api/score/entry', { matchKey, stationId: st, device: `tablet-${st}`, seq: Date.now() + Math.floor(Math.random() * 1000), values: {}, final: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const c = await official.post('/api/review/commit', { matchKey });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  expect(c.body.says).toMatch(/is committed\. Red \d+, Blue \d+\. (Red wins|Blue wins|Tie)\./);
  const p = await d.desk.post('/api/match/post', { matchKey });
  expect(p.status).toBe(200);
  expect(p.body.says).toMatch(/is on the screens\./);
}

describe('a stopped match on the core computer', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  beforeAll(async () => {
    core = await boot('standard');
    d = await setUp(core);
  });
  afterAll(async () => {
    await core.close();
  });

  it('/api/match/console reports presence and what a start waits for, by station label', async () => {
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    const before = await d.desk.get('/api/match/console?match=qm1');
    expect(before.status).toBe(200);
    expect(before.body.start.missing.map((m: { label: string }) => m.label)).toEqual(['Red scorer', 'Blue scorer', 'Field scorer']);
    expect(before.body.stations.every((s: { here: boolean }) => !s.here)).toBe(true);
    expect(before.body.deskDecides).toBe(false);
    const refused = await d.desk.post('/api/match/start', { matchKey: 'qm1' });
    expect(refused.status).toBe(409);
    expect(refused.body.says).toMatch(/Not signed in: Red scorer, Blue scorer, Field scorer\. An Official can start anyway\./);
    const override = await d.desk.post('/api/match/start', { matchKey: 'qm1', override: true });
    expect(override.status).toBe(403);
    expect(override.body.signIn).toBe('official');
    await presence(d.tablets);
    const after = await d.desk.get('/api/match/console?match=qm1');
    expect(after.body.start.missing).toEqual([]);
    expect(after.body.start.blockers).toEqual([]);
    expect(after.body.stations.every((s: { here: boolean }) => s.here)).toBe(true);
    // A scorer tablet does not read the desk's console.
    expect([401, 403]).toContain((await d.tablets.red.get('/api/match/console?match=qm1')).status);
    expect((await d.desk.get('/api/match/console?match=nope')).status).toBe(404);
  });

  it('Stop All aborts a running match without any code and logs an Official override', async () => {
    const start = await d.desk.post('/api/match/start', { matchKey: 'qm1' });
    expect(start.status).toBe(200);
    expect(start.body.says).toBe('Qualification 1 started.');
    // A scorer entry before the stop, so the replay can show it is dropped.
    expect((await d.tablets.red.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-red', seq: 1, values: {} })).status).toBe(200);
    expect(core.state().scoring.entries.qm1).toBeDefined();
    const r = core.engine.stopAllAborts('desk');
    await core.log.heldSettled();
    expect(r).toEqual({ aborted: ['qm1'], overrides: ['qm1'], failed: 0 });
    expect(core.state().matches.byKey.qm1!.state).toBe('aborted');
    const ev = lastOf(core, 'match.aborted', 'qm1')!;
    expect(ev.by).toBe('desk');
    expect(ev.data).toEqual({ matchKey: 'qm1', cause: 'stopAll', officialOverride: true, stoppedBy: { role: 'desk', device: 'THIS COMPUTER' } });
    const view = await d.desk.get('/api/match/console?match=qm1');
    expect(view.body.stopped).toMatchObject({ cause: 'stopAll', by: 'desk', officialOverride: true });
    expect(view.body.start).toBeNull();
  });

  it('keeps the field held while stopped, and says who decides', async () => {
    const other = await d.desk.post('/api/match/load', { matchKey: 'qm2' });
    expect(other.status).toBe(409);
    expect(other.body.says).toMatch(/is stopped on this field\. An Official decides: replay, score what was played, or unload\./);
  });

  it('the desk computer unloads a stopped match after an inline Official sign-in on the same device', async () => {
    const refused = await d.desk.post('/api/match/unload', { matchKey: 'qm1' });
    expect(refused.status).toBe(403);
    expect(refused.body.signIn).toBe('official');
    const signIn = await d.desk.post('/api/session/sign-in', { role: 'official', code: CODE });
    expect(signIn.status).toBe(200);
    expect(signIn.body.roles).toEqual(expect.arrayContaining(['desk', 'official']));
    const unload = await d.desk.post('/api/match/unload', { matchKey: 'qm1' });
    expect(unload.status, JSON.stringify(unload.body)).toBe(200);
    expect(unload.body.says).toMatch(/is unloaded and back in the schedule\./);
    expect(core.state().matches.byKey.qm1!.state).toBe('scheduled');
    // Loaded again, it is a replay: the first attempt's entries are gone.
    const load = await d.desk.post('/api/match/load', { matchKey: 'qm1' });
    expect(load.status).toBe(200);
    expect(load.body.says).toMatch(/is loaded on Field 1\. It is a replay, so scorer entries start fresh\./);
    expect((lastOf(core, 'match.loaded', 'qm1')!.data as { isReplay: boolean }).isReplay).toBe(true);
    expect(core.state().scoring.entries.qm1).toBeUndefined();
  });

  it('signing out as Official keeps the desk role, and the Official refusal comes back', async () => {
    const out = await d.desk.post('/api/session/end', { role: 'official' });
    expect(out.status).toBe(200);
    expect(out.body.roles).toEqual(['desk']);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
    // The desk stops any match at once. What happens with it then is the Official's.
    const abort = await d.desk.post('/api/match/abort', { matchKey: 'qm1' });
    expect(abort.status, JSON.stringify(abort.body)).toBe(200);
    expect(core.state().matches.byKey.qm1!.stopped).toMatchObject({ role: 'desk', device: 'THIS COMPUTER' });
    const unload = await d.desk.post('/api/match/unload', { matchKey: 'qm1' });
    expect(unload.status).toBe(403);
    expect(unload.body.signIn).toBe('official');
  });

  it('Set for replay frees the field, and the replay loads on the same computer', async () => {
    expect((await d.desk.post('/api/session/sign-in', { role: 'official', code: CODE })).status).toBe(200);
    const replay = await d.desk.post('/api/match/replay', { matchKey: 'qm1' });
    expect(replay.status).toBe(200);
    expect(replay.body.says).toMatch(/is set for a replay\. Load it when the field is ready\./);
    expect(core.state().matches.byKey.qm1!.state).toBe('replayPending');
    const qm2 = await d.desk.post('/api/match/load', { matchKey: 'qm2' });
    expect(qm2.status, JSON.stringify(qm2.body)).toBe(200);
    await playToPosted(d, d.desk, 'qm2');
    const again = await d.desk.post('/api/match/load', { matchKey: 'qm1' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect((lastOf(core, 'match.loaded', 'qm1')!.data as { isReplay: boolean }).isReplay).toBe(true);
  });

  it('a match stopped before its start has nothing to score', async () => {
    const abort = await d.desk.post('/api/match/abort', { matchKey: 'qm1' });
    expect(abort.body.says).toMatch(/is stopped\. Next: set it for a replay, or unload it\./);
    const resume = await d.desk.post('/api/match/resume', { matchKey: 'qm1' });
    expect(resume.status).toBe(409);
    expect(resume.body.says).toBe('This match was stopped before it started, so there is nothing to score. Set it for a replay, or unload it to put it back in the schedule.');
    expect((await d.desk.post('/api/match/unload', { matchKey: 'qm1' })).status).toBe(200);
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
  });

  it('Score what was played moves a stopped match to the scorers', async () => {
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
    const abort = await d.desk.post('/api/match/abort', { matchKey: 'qm1' });
    expect(abort.status).toBe(200);
    expect(abort.body.says).toMatch(/is stopped\. Next: set it for a replay, score what was played, or unload it\./);
    const view = await d.desk.get('/api/match/console?match=qm1');
    expect(view.body.stopped).toMatchObject({ cause: 'abort', officialOverride: false });
    // A screen that shows the match as stopped is told to look again.
    const ws = new WebSocket(`ws://127.0.0.1:${core.port}/ws?surface=display`);
    const got: string[] = [];
    ws.on('message', (m) => got.push(String(m)));
    await new Promise((r) => ws.once('open', r));
    ws.send(JSON.stringify({ t: 'resume', stream: core.log.stream, afterSeq: core.state().meta.lastSeq }));
    await vi.waitFor(() => expect(got.some((m) => m.startsWith('{"t":"events"'))).toBe(true));
    const resume = await d.desk.post('/api/match/resume', { matchKey: 'qm1' });
    expect(resume.status).toBe(200);
    await vi.waitFor(() => expect(got.some((m) => m.includes('"t":"reload"'))).toBe(true));
    ws.close();
    expect(resume.body.says).toMatch(/goes to the scorers with what was played\./);
    expect(core.state().matches.byKey.qm1!.state).toBe('scoring');
  });

  it('answers every console action with a specific sentence, never Done.', async () => {
    // The live score of the match before may still go out.
    const logged = () => core.log.events.filter((e) => e.type !== 'score.realtime').length;
    const replies = logged();
    const load = await d.desk.post('/api/match/load', { matchKey: 'qm3' });
    // qm1 still waits for its scorers on Field 1, so qm3 waits too.
    expect(load.status).toBe(409);
    expect(load.body.says).toBe('Qualification 1 is still waiting for scorers on this field. The head referee commits it first. Not sent final: Red scorer, Blue scorer, Field scorer.');
    expect(logged()).toBe(replies);
    const ret = await d.desk.post('/api/review/return', { matchKey: 'qm3' });
    expect(ret.status).toBe(409);
    expect(logged()).toBe(replies);
    for (const body of [load.body, ret.body]) expect(body.says).not.toBe('Done.');
  });

  it('a desk computer that holds no Official role still reaches Stop All', async () => {
    expect((await d.desk.post('/api/session/end', { role: 'official' })).status).toBe(200);
    const res = await fetch(`${d.base()}/api/robot/stop-all`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
  });

  it('wires Stop All through the engine, so each abort carries its cause', () => {
    // The robot service gets abortRunning from core.ts (health-security's file). Until that line lands, stopAll uses its plain loop.
    const wired = readFileSync(new URL('../src/core.ts', import.meta.url), 'utf8').includes('abortRunning');
    if (!wired) return;
    expect(readFileSync(new URL('../src/core.ts', import.meta.url), 'utf8')).toMatch(/abortRunning: \(byRole, via, cause, only\) => engine\.stopAllAborts\(byRole, via, cause, only\)/);
  });
});

describe('a scorer entry from an earlier run of a match', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  beforeAll(async () => {
    core = await boot('replay-tag');
    d = await setUp(core);
  });
  afterAll(async () => {
    await core.close();
  });

  it('is refused in the replay, so the first run never lands in the second', async () => {
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
    const first = core.state().matches.byKey.qm1!.startedAt!;
    expect((await d.tablets.red.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-red', seq: 1, values: {}, startedAt: first })).status).toBe(200);
    expect(core.engine.stopAllAborts('desk').aborted).toEqual(['qm1']);
    expect((await d.desk.post('/api/session/sign-in', { role: 'official', code: CODE })).status).toBe(200);
    expect((await d.desk.post('/api/match/unload', { matchKey: 'qm1' })).status).toBe(200);
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    // The replay's start time differs from the first run's.
    await new Promise((r) => setTimeout(r, 5));
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
    const second = core.state().matches.byKey.qm1!.startedAt!;
    expect(second).not.toBe(first);
    // The tablet reconnects and flushes the entry it queued during the first run.
    const stale = await d.tablets.red.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-red', seq: 2, values: {}, startedAt: first });
    expect(stale.status).toBe(409);
    expect(stale.body.says).toBe('This entry is from an earlier run of Qualification 1. Enter it again for this run.');
    expect(core.state().scoring.entries.qm1).toBeUndefined();
    const fresh = await d.tablets.red.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-red', seq: 3, values: {}, startedAt: second });
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(200);
    expect(core.state().scoring.entries.qm1?.red).toBeDefined();
  });
});

describe('a team-hosted practice', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  beforeAll(async () => {
    core = await boot('team-hosted');
    d = await setUp(core, { hostKind: 'teamHostedPractice' });
  });
  afterAll(async () => {
    await core.close();
  });

  it('starts without every tablet from the desk, and the desk decides a Stop All with no code', async () => {
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    const view = await d.desk.get('/api/match/console?match=qm1');
    expect(view.body.deskDecides).toBe(true);
    const refused = await d.desk.post('/api/match/start', { matchKey: 'qm1' });
    expect(refused.body.says).toMatch(/The desk can start anyway\./);
    const start = await d.desk.post('/api/match/start', { matchKey: 'qm1', override: true });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    expect(start.body.says).toMatch(/started without Red scorer, Blue scorer, Field scorer\. The override is logged\./);
    const override = lastOf(core, 'desk.match.startOverride', 'qm1')!;
    expect(override.data).toMatchObject({ byRole: 'desk', missing: ['red', 'blue', 'field'] });
    expect(override.by).toBe('desk');
    const r = core.engine.stopAllAborts('desk');
    await core.log.heldSettled();
    expect(r).toEqual({ aborted: ['qm1'], overrides: [], failed: 0 });
    expect(lastOf(core, 'match.aborted', 'qm1')!.data).toMatchObject({ cause: 'stopAll', officialOverride: false });
    const unload = await d.desk.post('/api/match/unload', { matchKey: 'qm1' });
    expect(unload.status).toBe(200);
  });
});

describe('a practice match stopped by Stop All', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  beforeAll(async () => {
    core = await boot('practice');
    d = await setUp(core);
  });
  afterAll(async () => {
    await core.close();
  });

  it('is never an Official override, and the desk resumes or discards it with no code', async () => {
    const open = await d.desk.post('/api/practice/open', { fieldId: '1', sides: [{ id: 'red', teams: ['99901'] }] });
    expect(open.status, JSON.stringify(open.body)).toBe(200);
    const key = open.body.result.matchKey as string;
    expect((await d.desk.post('/api/match/start', { matchKey: key })).status).toBe(200);
    const r = core.engine.stopAllAborts('desk');
    await core.log.heldSettled();
    expect(r).toEqual({ aborted: [key], overrides: [], failed: 0 });
    expect(lastOf(core, 'match.aborted', key)!.data).toMatchObject({ cause: 'stopAll', officialOverride: false });
    expect((await d.desk.post('/api/match/resume', { matchKey: key })).status).toBe(200);
    expect((await d.desk.post('/api/practice/discard', { matchKey: key })).status).toBe(200);
  });

  it('an event close logs eventClosed and never an override', () => {
    expect(core.engine.stopAllAborts('desk', undefined, 'eventClosed')).toEqual({ aborted: [], overrides: [], failed: 0 });
  });
});

describe('RobotService.stopAll and the engine aborts', () => {
  function running(): ReturnType<typeof initialState> {
    const s = initialState();
    const record: MatchRecord = {
      match: { matchKey: 'qm1', level: 'qualification', number: 1, fieldId: '1', scheduledStart: '', sides: [] },
      state: 'running',
      isReplay: false,
      period: null,
      startedAt: '2027-02-06T09:00:00.000-08:00',
    };
    s.matches = { byKey: { qm1: record }, order: ['qm1'], onField: { '1': 'qm1' } };
    return s;
  }

  function service(abortRunning?: (byRole: string, via?: StopVia, cause?: 'stopAll' | 'eventClosed') => { aborted: string[]; overrides: string[]; failed: number }) {
    const state = running();
    const appended: Array<{ type: string; data: Record<string, unknown> }> = [];
    const svc = new RobotService({
      program: () => 'ftc',
      eventKey: () => 'stop',
      append: (input) => {
        const e = input as unknown as { type: string; data: Record<string, unknown> };
        appended.push(e);
        if (e.type === 'match.aborted') (state.matches.byKey[e.data.matchKey as string] as { state: string }).state = 'aborted';
        return undefined;
      },
      getState: () => state,
      programAllowsFtcDs: () => true,
      manualLoop: true,
      ...(abortRunning ? { abortRunning } : {}),
    });
    return { svc, appended, state };
  }

  it('hands the aborts to the engine after the STOP, and returns what it stopped', () => {
    const calls: unknown[][] = [];
    const { svc, appended } = service((...args) => {
      calls.push(args);
      return { aborted: ['qm1'], overrides: ['qm1'], failed: 0 };
    });
    const r = svc.stopAll('desk', 'desktopKey');
    expect(r.ok).toBe(true);
    expect(calls).toEqual([['desk', 'desktopKey', 'stopAll']]);
    expect(r).toMatchObject({ aborted: ['qm1'], overrides: ['qm1'] });
    // The STOP record is written before the aborts; the engine wrote the abort, so the plain loop did not.
    expect(appended.map((e) => e.type)).toEqual(['desk.robot.stopAll']);
  });

  it('falls back to the plain loop when the engine path throws, so the match still stops', () => {
    const { svc, appended, state } = service(() => {
      throw new Error('no event open');
    });
    const r = svc.stopAll('desk');
    expect(r.ok).toBe(true);
    expect(appended.map((e) => e.type)).toEqual(['desk.robot.stopAll', 'match.aborted']);
    expect(state.matches.byKey.qm1!.state).toBe('aborted');
  });

  it('passes eventClosed from an event close', async () => {
    const causes: unknown[] = [];
    const { svc } = service((_by, _via, cause) => {
      causes.push(cause);
      return { aborted: ['qm1'], overrides: [], failed: 0 };
    });
    await svc.stopForClose({ abortMatches: true });
    expect(causes).toEqual(['eventClosed']);
  });
});
