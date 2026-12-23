/**
 * What the desk meets around the playoffs, through the real API: a team
 * withdrawn by mistake and put back, and plain reasons for a team that is out.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initialState, selectionView, withdrawnTeams, type OpenArenaState } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { replay, stateDigestInput } from '../src/state/reduce.js';
import { Device } from './device.js';

const CODE = 'pd-admin-k7q';

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'openarena-playoff-desk-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

interface Desk {
  core: RunningCore;
  admin: Device;
  desk: Device;
  ref: Device;
  tablets: Map<string, Device>;
  seq: number;
  /** The clock the core reads. */
  clock: { ms: number };
}

/** An event with a published qualification schedule, on a clock the test moves. */
async function open(name: string, o: { teams: number; matchesPerTeam: number; pack?: string; program?: string; fields?: number }): Promise<Desk> {
  const clock = { ms: Date.parse('2027-02-06T17:00:00.000Z') };
  const core = await startCore(
    { dataDir: join(root, name, 'data'), settingsDir: join(root, name, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: `desk-${name}`, program: 'ftc', version: 'test' },
    { loopbackIsDesk: false, now: () => new Date(clock.ms) },
  );
  const device = () => new Device(() => `http://127.0.0.1:${core.port}`);
  const admin = device();
  expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
  const settings = {
    eventKey: `desk-${name}`,
    name: 'Shop scrimmage',
    shortName: 'Shop scrim',
    startDate: '2027-02-06',
    endDate: '2027-02-06',
    timeZone: 'America/Los_Angeles',
    programId: o.program ?? 'ftc',
    seasonPackId: o.pack ?? 'demo-fictional-ftc',
    eventTier: 'standard',
    fieldSystemMode: 'allInOne',
    official: false,
    hostKind: 'groundworkInHouse',
    hostName: 'Groundwork Robotics',
    fields: Array.from({ length: o.fields ?? 1 }, (_, i) => ({ fieldId: String(i + 1), label: `Field ${i + 1}` })),
  };
  const set = await admin.post('/api/event/settings', { settings });
  expect(set.status, JSON.stringify(set.body)).toBe(200);
  expect((await admin.post('/api/wizard/finish')).status).toBe(200);
  const csv = ['number,displayName', ...Array.from({ length: o.teams }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n');
  expect((await admin.post('/api/teams/import', { csv })).status).toBe(200);
  const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: o.matchesPerTeam, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
  const pub = await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true });
  expect(pub.status, JSON.stringify(pub.body)).toBe(200);
  const signIn = async (role: string) => {
    const d = device();
    expect((await d.post('/api/session/sign-in', { role, code: CODE })).status).toBe(200);
    return d;
  };
  const tablets = new Map<string, Device>();
  for (const st of core.engine.stations()) tablets.set(st.stationId, await signIn('scorer'));
  return { core, admin, desk: await signIn('desk'), ref: await signIn('official'), tablets, seq: 0, clock };
}

async function ok(d: Device, path: string, body?: Record<string, unknown>): Promise<string> {
  const r = await d.post(path, body);
  expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(200);
  return r.body.says as string;
}

async function start(d: Desk, matchKey: string, more: Record<string, unknown> = {}): Promise<void> {
  await ok(d.desk, '/api/match/load', { matchKey, ...more });
  for (const [stationId, t] of d.tablets) await ok(t, '/api/score/presence', { stationId });
  await ok(d.desk, '/api/match/start', { matchKey });
}

async function finish(d: Desk, matchKey: string, winner: 'red' | 'blue' | 'tie', field: string): Promise<void> {
  if (d.core.state().matches.byKey[matchKey]!.state === 'running') await ok(d.desk, '/api/match/end', { matchKey });
  d.seq += 1;
  const n = (side: string) => (winner === 'tie' ? 3 : winner === side ? 6 : 2);
  const values: Record<string, Record<string, unknown>> = { red: { [`s.red.${field}`]: n('red') }, blue: { [`s.blue.${field}`]: n('blue') }, field: { 'f.planterOwner.0': 'none', 'f.planterGears.0': 0 } };
  for (const st of d.core.engine.stations()) await ok(d.tablets.get(st.stationId)!, '/api/score/entry', { matchKey, stationId: st.stationId, device: `pd-${st.stationId}`, seq: d.seq, values: values[st.stationId] ?? {}, final: true });
  await ok(d.ref, '/api/review/commit', { matchKey });
}

async function play(d: Desk, matchKey: string, winner: 'red' | 'blue' | 'tie' = 'red', field = 'teleopGears'): Promise<void> {
  await start(d, matchKey);
  await finish(d, matchKey, winner, field);
  await ok(d.desk, '/api/match/post', { matchKey });
}

const quals = (s: OpenArenaState, team?: string) => s.matches.order.filter((k) => s.matches.byKey[k]!.match.level === 'qualification' && (!team || s.matches.byKey[k]!.match.sides.some((x) => x.teams.includes(team))));
const openQuals = (s: OpenArenaState) => quals(s).filter((k) => s.matches.byKey[k]!.state === 'scheduled');
const rebuilt = (core: RunningCore) => stateDigestInput(replay([...core.log.previous, ...core.log.events], initialState()));

let d: Desk;
afterEach(async () => {
  await d.core.close();
});

describe('a team withdrawn by mistake', () => {
  const edit = (body: Record<string, unknown>) => ok(d.admin, '/api/schedule/edit', { reason: 'Shop test', ...body });
  const last = () => quals(d.core.state()).at(-1)!;
  const inLast = () => d.core.state().matches.byKey[last()]!.match.sides.flatMap((s) => s.teams);

  it('is in alliance selection again once its no-show is cleared, and a team that left stays out', async () => {
    d = await open('cleared', { teams: 8, matchesPerTeam: 3 });
    for (const k of quals(d.core.state()).slice(0, -1)) await play(d, k);
    const [back, gone] = inLast();
    await edit({ kind: 'withdraw', team: back });
    await edit({ kind: 'withdraw', team: gone });
    await edit({ kind: 'clearNoShow', matchKey: last(), team: back });
    await play(d, last());
    await ok(d.desk, '/api/playoffs/selection/start', {});
    const { seedOrder } = d.core.state().playoffs.selection;
    expect(seedOrder).toContain(back);
    expect(seedOrder).not.toContain(gone);
    expect(seedOrder).toHaveLength(7);
    expect(rebuilt(d.core)).toBe(stateDigestInput(d.core.state()));
  }, 60_000);

  it('comes back as a late team, in its own places', async () => {
    d = await open('late', { teams: 8, matchesPerTeam: 3 });
    const team = inLast()[0]!;
    const before = quals(d.core.state(), team).map((k) => d.core.state().matches.byKey[k]!.match.sides);
    await edit({ kind: 'withdraw', team });
    expect(await edit({ kind: 'lateTeam', team })).toContain(`Team ${team} plays 3 matches`);
    expect(quals(d.core.state(), team).map((k) => d.core.state().matches.byKey[k]!.match.sides)).toEqual(before);
  }, 60_000);

  it('is put back in one step, after selection has started too', async () => {
    d = await open('putback', { teams: 8, matchesPerTeam: 3 });
    const all = quals(d.core.state());
    const team = inLast()[0]!;
    const sides = () => all.map((k) => d.core.state().matches.byKey[k]!.match.sides);
    const before = sides();
    await edit({ kind: 'withdraw', team, replacement: inLast()[3] });
    expect(sides()).not.toEqual(before);
    expect(await edit({ kind: 'putBack', team })).toContain(`Team ${team} is back and plays 3 matches`);
    expect(sides()).toEqual(before);
    const twice = await d.admin.post('/api/schedule/edit', { kind: 'putBack', team, reason: 'Shop test' });
    expect(twice.status).toBe(409);
    expect(twice.body.says).toBe(`Team ${team} is not withdrawn, so there is nothing to put back.`);

    for (const k of all.slice(0, -1)) await play(d, k);
    await edit({ kind: 'withdraw', team });
    await play(d, last());
    await ok(d.desk, '/api/playoffs/selection/start', {});
    expect(d.core.state().playoffs.selection.seedOrder).not.toContain(team);
    const pick = await d.desk.post('/api/playoffs/selection/answer', { alliance: 1, team, response: 'accepted' });
    expect(pick.status).toBe(409);
    expect(pick.body.says).toContain(`Team ${team} is withdrawn on Schedule`);
    // Everything else about the schedule stays closed.
    expect((await d.admin.post('/api/schedule/edit', { kind: 'lateTeam', team, reason: 'Shop test' })).status).toBe(409);
    expect(await edit({ kind: 'putBack', team })).toBe(`Team ${team} is back. No match changes. Restart alliance selection so it can take part.`);
    await ok(d.desk, '/api/playoffs/selection/start', { restart: true });
    expect(d.core.state().playoffs.selection.seedOrder).toContain(team);
    expect(withdrawnTeams(d.core.state().schedule.edits)).toEqual([]);
    expect(rebuilt(d.core)).toBe(stateDigestInput(d.core.state()));
  }, 60_000);
});

describe('a team that is out of the playoffs', () => {
  it('is refused as a backup and a pick for the reason it is out', async () => {
    d = await open('reasons', { teams: 13, matchesPerTeam: 4, program: 'frc', pack: 'frc-2026-alliance-score' });
    for (const k of quals(d.core.state()).slice(0, -1)) await play(d, k, 'red', 'allianceScore');
    const withdrawn = d.core.state().matches.byKey[openQuals(d.core.state())[0]!]!.match.sides[0]!.teams[0]!;
    await ok(d.admin, '/api/schedule/edit', { kind: 'withdraw', team: withdrawn, reason: 'Left early' });
    const marked = await d.desk.post('/api/playoffs/selection/taking-part', { team: withdrawn, takingPart: false });
    expect(marked.body.says).toContain(`Team ${withdrawn} is withdrawn on Schedule`);
    await ok(d.desk, '/api/playoffs/selection/start', { allianceCount: 2, confirmOpenMatches: true });
    const out = selectionView(d.core.state().playoffs)!.available.at(-1)!;
    await ok(d.desk, '/api/playoffs/selection/taking-part', { team: out, takingPart: false });
    for (let i = 0; i < 4; i += 1) {
      const view = selectionView(d.core.state().playoffs)!;
      await ok(d.desk, '/api/playoffs/selection/answer', { alliance: view.onClock!.alliance, team: view.available[0], response: 'accepted' });
    }
    await ok(d.desk, '/api/playoffs/selection/finish');
    await ok(d.desk, '/api/playoffs/bracket/publish');
    const replaced = selectionView(d.core.state().playoffs)!.alliances[0]!.picks[0]!;
    const call = async (backup: string) => {
      const r = await d.desk.post('/api/playoffs/backup', { alliance: 1, replaced, backup });
      expect(r.status).toBe(409);
      return r.body.says;
    };
    expect(await call(out)).toBe(`Team ${out} is marked not taking part in the playoffs, so it cannot be a backup. Choose another team.`);
    expect(await call(withdrawn)).toBe(`Team ${withdrawn} is withdrawn on Schedule, so it cannot be a backup. Choose another team.`);
    expect(await call('1')).toBe('Team 1 is not in the qualification rankings.');
  }, 60_000);
});
