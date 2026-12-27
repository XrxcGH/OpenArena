/** A playoff match that was started keeps its teams and its place in the bracket, whatever happens to it after that. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initialState, planScheduleEdit, selectionView } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { replay, stateDigestInput } from '../src/state/reduce.js';
import { Device } from './device.js';
import { everyoneHere } from './roll-call.js';

const CODE = 'st-admin-k7q';
const S = '/api/playoffs/selection/';
let root: string;
let core: RunningCore;
let admin: Device;
let desk: Device;
let ref: Device;
const tablets = new Map<string, Device>();
let seq = 0;
const clock = { ms: Date.parse('2027-02-06T17:00:00.000Z') };

const boot = async (port = 0) =>
  startCore(
    { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port, eventKey: 'started', program: 'ftc', version: 'test' },
    { loopbackIsDesk: false, now: () => new Date(clock.ms) },
  );
const ok = async (d: Device, path: string, body: Record<string, unknown> = {}): Promise<any> => {
  const r = await d.post(path, body);
  expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(200);
  return r.body;
};
const start = async (matchKey: string) => {
  await ok(desk, '/api/match/load', { matchKey });
  for (const [stationId, t] of tablets) await ok(t, '/api/score/presence', { stationId });
  await ok(desk, '/api/match/start', { matchKey });
};
const play = async (matchKey: string) => {
  await start(matchKey);
  await ok(desk, '/api/match/end', { matchKey });
  seq += 1;
  for (const st of core.engine.stations()) await ok(tablets.get(st.stationId)!, '/api/score/entry', { matchKey, stationId: st.stationId, device: `st-${st.stationId}`, seq, values: { [`s.${st.stationId}.allianceScore`]: st.stationId === 'red' ? 9 : 2 }, final: true });
  await ok(ref, '/api/review/commit', { matchKey });
  await ok(desk, '/api/match/post', { matchKey });
};
const record = (k: string) => core.state().matches.byKey[k]!;
const teams = (k: string) => record(k).match.sides.map((s) => s.teams);
const logFile = () => join(root, 'data', 'logs', `${encodeURIComponent('openarena:started')}.ndjson`);
const reopen = async (change: (lines: string[]) => string[] = (l) => l) => {
  const { port } = core;
  await core.close();
  writeFileSync(logFile(), `${change(readFileSync(logFile(), 'utf8').trimEnd().split('\n')).join('\n')}\n`);
  rmSync(join(root, 'data', 'snapshots'), { recursive: true, force: true });
  core = await boot(port);
};
const same = () => expect(stateDigestInput(replay([...core.log.previous, ...core.log.events, ...core.log.waiting], initialState()))).toBe(stateDigestInput(core.state()));
/** A correction that gives match 1 to the other alliance, so match 3 would get other teams. */
const swapWinner = () => ref.post('/api/correction', { matchKey: 'sf1m1', values: { 's.red.allianceScore': 1 }, reason: 'Typed wrong.', confirm: true });

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'openarena-started-'));
  core = await boot();
  const device = () => new Device(() => `http://127.0.0.1:${core.port}`);
  admin = device();
  await ok(admin, '/api/wizard/admin-code', { code: CODE, confirm: CODE });
  await ok(admin, '/api/event/settings', {
    settings: { eventKey: 'started', name: 'Shop scrimmage', shortName: 'Shop', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'frc', seasonPackId: 'frc-2026-alliance-score', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] },
  });
  await ok(admin, '/api/wizard/finish');
  await ok(admin, '/api/teams/import', { csv: ['number', ...Array.from({ length: 18 }, (_, i) => `${25501 + i}`)].join('\n') });
  const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: 1, minGapMatches: 0, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 200 });
  await ok(admin, '/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true });
  const signIn = async (role: string) => {
    const d = device();
    await ok(d, '/api/session/sign-in', { role, code: CODE });
    return d;
  };
  desk = await signIn('desk');
  ref = await signIn('official');
  for (const st of core.engine.stations()) tablets.set(st.stationId, await signIn('scorer'));
  for (const k of core.state().matches.order.slice()) await play(k);
  await ok(admin, '/api/event/rules', { changes: [{ key: 'selection.allianceCount', value: 4 }, { key: 'selection.teamsPerAlliance', value: 4 }, { key: 'selection.clock', value: 'off' }] });
  await everyoneHere(desk, () => core.state());
  await ok(desk, `${S}start`);
  for (let guard = 0; guard < 40; guard += 1) {
    const view = selectionView(core.state().playoffs)!;
    if (view.complete) break;
    if (core.state().playoffs.selection.run!.clock.mode === 'break') await ok(desk, `${S}clock`, { action: 'endBreak' });
    const captains = view.alliances.map((a) => a.captain);
    await ok(desk, `${S}answer`, { alliance: view.onClock!.alliance, team: view.available.find((t) => !captains.includes(t)), response: 'accepted' });
  }
  await ok(desk, `${S}finish`);
  await ok(desk, '/api/playoffs/bracket/publish');
  await play('sf1m1');
  await play('sf2m1');
}, 180_000);
afterAll(async () => {
  await core?.close();
  rmSync(root, { recursive: true, force: true });
});

describe('a playoff match that was started', () => {
  const k = 'sf3m1';
  const alliance = () => core.state().playoffs.bracket.matchSeries[k]!.red;
  /** Its red alliance with the team that sits out in place of the first one. */
  const others = () => {
    const plays = teams(k)[0]!;
    return [selectionView(core.state().playoffs)!.alliances[alliance() - 1]!.members!.find((t) => !plays.includes(t))!, ...plays.slice(1)];
  };

  it('keeps its teams when it is stopped and unloaded without a replay, and says so (12-25)', async () => {
    await start(k);
    await ok(ref, '/api/match/abort', { matchKey: k });
    await ok(ref, '/api/session/sign-in', { role: 'desk', code: CODE });
    await ok(ref, '/api/match/unload', { matchKey: k });
    const was = teams(k);
    const set = await ok(desk, '/api/playoffs/lineup', { alliance: alliance(), teams: others() });
    expect(teams(k)).toEqual(was);
    expect(set.says).toMatch(/keeps its teams/);
  });

  it('is still a replay after any number of loads, so what it follows from stays (12-13)', async () => {
    const was = teams(k);
    for (let i = 0; i < 3; i += 1) {
      expect((await ok(desk, '/api/match/load', { matchKey: k })).says).toMatch(/It is a replay/);
      await ok(desk, '/api/match/unload', { matchKey: k });
      expect((await swapWinner()).body.says).toMatch(/started/);
    }
    expect(record(k)).toMatchObject({ isReplay: true, state: 'scheduled' });
    await reopen();
    expect((await swapWinner()).status).toBe(409);
    await ok(desk, '/api/match/load', { matchKey: k });
    await ok(desk, '/api/match/unload', { matchKey: k });
    expect(teams(k)).toEqual(was);
    same();
  });

  it('is one in a log of an earlier version too, which forgot it at the second load', async () => {
    let loads = 0;
    await reopen((lines) =>
      lines.map((l) => {
        const e = JSON.parse(l) as { type: string; data: { matchKey?: string; isReplay?: boolean } };
        if (e.type !== 'match.loaded' || e.data.matchKey !== k || !e.data.isReplay || (loads += 1) === 1) return l;
        return JSON.stringify({ ...e, data: { ...e.data, isReplay: false } });
      }),
    );
    expect(loads).toBeGreaterThan(2);
    expect(record(k).isReplay).toBe(true);
    expect((await swapWinner()).status).toBe(409);
    same();
  });
});

describe('a power cut right after a lineup is set', () => {
  /** Cuts the log right after the last entry of this type. */
  const cutAfter = (type: string) => reopen((lines) => lines.slice(0, lines.map((l) => l.includes(`"type":"${type}"`)).lastIndexOf(true) + 1));
  const next = 'sf4m1';

  it('leaves the new lineup in the next match', async () => {
    const { red } = core.state().playoffs.bracket.matchSeries[next]!;
    const plays = teams(next)[0]!;
    const out = selectionView(core.state().playoffs)!.alliances[red - 1]!.members!.find((t) => !plays.includes(t))!;
    const lineup = [out, ...plays.slice(1)];
    await ok(desk, '/api/playoffs/lineup', { alliance: red, teams: lineup });
    const whole = teams(next);
    await cutAfter('alliances.lineup.set');
    expect(teams(next)).toEqual(whole);
    expect(teams(next)[0]).toEqual(lineup);
  });
});

describe('two desks that set who plays', () => {
  it('refuses the one that saw another lineup, and takes the same press twice (12-27)', async () => {
    const plays = () => core.state().playoffs.lineups?.[4] ?? null;
    const [cap, one, two, three] = selectionView(core.state().playoffs)!.alliances[3]!.members!;
    const before = plays() ?? [one, cap, two];
    const first = { alliance: 4, teams: [three, cap, one], saw: before };
    await ok(desk, '/api/playoffs/lineup', first);
    const second = await desk.post('/api/playoffs/lineup', { alliance: 4, teams: [two, one, cap], saw: before });
    expect([second.status, second.body.says]).toEqual([409, 'The other desk was faster. Look at the screen again, then press.']);
    expect(plays()).toEqual(first.teams);
    await ok(desk, '/api/playoffs/lineup', first);
    await ok(desk, '/api/playoffs/lineup', { alliance: 4, teams: before, saw: first.teams });
  });
});

describe('an FRC team number above the highest one', () => {
  it('is refused in a file and in the table, and nowhere else is the list touched (12-20)', async () => {
    const list = core.state().teams.order.length;
    expect((await admin.post('/api/teams/import', { csv: 'number\n25600' })).body.says).toMatch(/above the highest number this program allows \(25599\)/);
    const teams = [...core.state().teams.order, '99999'].map((number) => ({ number }));
    expect((await admin.post('/api/teams/save', { teams })).body.says).toMatch(/^Team 99999 is above/);
    expect(core.state().teams.order).toHaveLength(list);
  });
});

describe('a qualification match that was stopped and unloaded', () => {
  it('keeps its teams, and takes a no-show', () => {
    const match = { matchKey: 'qm1', level: 'qualification' as const, number: 1, fieldId: '1', scheduledStart: '2027-02-06T17:00:00.000Z', sides: [{ id: 'red', teams: ['1', '2'] }, { id: 'blue', teams: ['3', '4'] }] };
    const ctx = { records: [{ match, state: 'scheduled' as const, isReplay: false, period: null, startedAt: '2027-02-06T17:00:00.000Z' }], teams: ['1', '2', '3', '4', '5'], teamsPerSide: 2, minGapMatches: 0, matchesPerTeam: 1 };
    expect(planScheduleEdit(ctx, { kind: 'swap', matchKey: 'qm1', team: '1', replacement: '5' })).toMatchObject({ ok: false, says: expect.stringContaining('has started, so its teams stay') });
    expect(planScheduleEdit(ctx, { kind: 'noShow', matchKey: 'qm1', team: '1', counts: 'zero' }).ok).toBe(true);
  });
});
