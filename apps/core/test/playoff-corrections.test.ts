/**
 * A playoff result committed with the wrong winner, corrected through the real
 * API: the bracket, the later matches, and every screen and export follow it
 * while no later match that depends on it is loaded or has started.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AnyEnvelope } from '@openarena/event-log';
import { bracketView, initialState, playoffWrites, publicPlayoffs, selectionView } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { DEMO_EVENT_KEY, runDemo } from '../src/demo.js';
import { replay, stateDigestInput } from '../src/state/reduce.js';
import { Device } from './device.js';
import { everyoneHere } from './roll-call.js';

const CODE = 'pc-admin-k7q';
const REASON = 'The scores were swapped.';

let root: string;
let core: RunningCore;
let desk: Device;
let ref: Device;
const tablets = new Map<string, Device>();
let seq = 0;

const start = (name = 'four'): Promise<RunningCore> =>
  startCore({ dataDir: join(root, name, 'event'), settingsDir: join(root, name, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: DEMO_EVENT_KEY, program: 'ftc', version: 'test' }, { loopbackIsDesk: false });

/** Signs every device in: the same ones after a restart, since a scorer station belongs to its tablet. */
async function signIn(): Promise<void> {
  const device = async (role: string, x = new Device(() => `http://127.0.0.1:${core.port}`)) => {
    expect((await x.post('/api/session/sign-in', { role, code: CODE })).status).toBe(200);
    return x;
  };
  desk = await device('desk', desk);
  ref = await device('official', ref);
  for (const st of core.engine.stations()) tablets.set(st.stationId, await device('scorer', tablets.get(st.stationId)));
}
const state = () => core.state();
const since = (mark: number): AnyEnvelope[] => core.log.events.filter((e) => e.seq > mark && e.type !== 'score.realtime');
const alliances = (key: string) => {
  const s = state().playoffs.bracket.matchSeries[key]!;
  return [s.red, s.blue];
};
const teams = (key: string) => state().matches.byKey[key]!.match.sides.map((s) => s.teams);
const lineups = (key: string) => alliances(key).map((n) => selectionView(state().playoffs)!.alliances.find((a) => a.alliance === n)!.lineup);
const pub = async () => (await new Device(() => `http://127.0.0.1:${core.port}`).get('/api/public-state')).body;
/** The kinds of events since `mark` that a viewer with no sign-in reads from the feed, or only those of one match. */
const heard = async (mark: number, matchKey?: string): Promise<string[]> => {
  const r = await new Device(() => `http://127.0.0.1:${core.port}`).get(`/api/feed?stream=${encodeURIComponent(state().meta.stream!)}&afterSeq=${mark}`);
  expect(r.body.ok, JSON.stringify(r.body)).toBe(true);
  return r.body.events.filter((e: AnyEnvelope) => !matchKey || (e.data as { matchKey?: string }).matchKey === matchKey).map((e: AnyEnvelope) => e.type);
};
const text = async (name: string): Promise<string> => (await desk.get(`/api/export/${name}`)).text;
const ok = (r: { status: number; body: any }) => expect(r.status, JSON.stringify(r.body)).toBe(200);
const gears = (red: number, blue: number) => ({ 's.red.teleopGears': red, 's.blue.teleopGears': blue });
const correct = (matchKey: string, values: Record<string, unknown>, more: Record<string, unknown> = { confirm: true }) => ref.post('/api/correction', { matchKey, values, reason: REASON, ...more });

/** Loads and starts a match. */
async function run(matchKey: string): Promise<void> {
  ok(await desk.post('/api/match/load', { matchKey }));
  for (const [stationId, t] of tablets) await t.post('/api/score/presence', { stationId });
  ok(await desk.post('/api/match/start', { matchKey }));
}

/** Plays a match up to its commit. */
async function commit(matchKey: string, red: number, blue: number): Promise<void> {
  await run(matchKey);
  ok(await desk.post('/api/match/end', { matchKey }));
  seq += 1;
  const values: Record<string, Record<string, unknown>> = { red: { 's.red.teleopGears': red }, blue: { 's.blue.teleopGears': blue }, field: { 'f.planterOwner.0': 'none', 'f.planterGears.0': 0 } };
  for (const [stationId, t] of tablets) ok(await t.post('/api/score/entry', { matchKey, stationId, device: `pc-${stationId}`, seq, values: values[stationId] ?? {}, final: true }));
  ok(await ref.post('/api/review/commit', { matchKey }));
}

const post = async (matchKey: string) => ok(await desk.post('/api/match/post', { matchKey }));

/** Every match on the schedule has the lineups of its alliances, nothing is left to write, and the log replays to this state. */
function sound(): void {
  for (const k of state().matches.order) {
    if (!state().playoffs.bracket.matchSeries[k]) continue;
    expect(teams(k), k).toEqual(lineups(k));
  }
  expect(playoffWrites(state())).toEqual([]);
  expect(stateDigestInput(replay([...core.log.previous, ...core.log.events, ...core.log.waiting], initialState()))).toBe(stateDigestInput(state()));
}

/** The demo event with every qualification played and a bracket of this many alliances. */
async function open(allianceCount: number, name?: string): Promise<void> {
  core = await start(name);
  await runDemo(core, { adminCode: CODE, playMatches: Number.MAX_SAFE_INTEGER, startAt: '2027-03-06T09:00:00.000-08:00', timeZone: 'America/Los_Angeles', seed: 'playoffs' });
  await signIn();
  await everyoneHere(desk, state);
  ok(await desk.post('/api/playoffs/selection/start', { allianceCount }));
  for (let i = 0; i < allianceCount; i += 1) {
    const view = selectionView(state().playoffs)!;
    ok(await desk.post('/api/playoffs/selection/answer', { alliance: view.onClock!.alliance, team: view.available[0], response: 'accepted' }));
  }
  ok(await desk.post('/api/playoffs/selection/finish'));
  ok(await desk.post('/api/playoffs/bracket/publish'));
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'openarena-playoff-corrections-'));
  await open(4);
}, 120_000);

afterAll(async () => {
  await core.close();
  rmSync(root, { recursive: true, force: true });
});

describe('a correction that changes who won a playoff match', () => {
  it('takes back the replay of a tie in a match played before its turn, and the public never hears of it', async () => {
    const mark = core.log.lastSeq;
    await commit('sf2m1', 4, 4);
    const before = await pub();
    expect(before.matches.byKey.sf2m2).toBeUndefined();
    expect(alliances('sf2m2')).toEqual([2, 3]);
    sound();
    ok(await correct('sf2m1', gears(6, 2)));
    expect(state().matches.byKey.sf2m2).toBeUndefined();
    expect((await pub()).playoffs).toEqual(before.playoffs);
    // The replay's own event would say that the match was first committed as a tie.
    // A waiting match may get a new time meanwhile, and that is public.
    expect(since(mark).map((e) => e.type)).toContain('match.scheduled');
    expect(await heard(mark, 'sf2m2')).toEqual([]);
    sound();
  });

  it('asks first, then is taken before the match is posted, and the public sees nothing until the post', async () => {
    const before = await pub();
    expect(state().playoffs.bracket.advanced).toMatchObject([{ seriesId: 'M2', winner: 2, loser: 3 }]);
    const asked = await correct('sf2m1', gears(2, 6), {});
    expect(asked.status).toBe(409);
    expect(asked.body.code).toBe('confirm');
    expect(asked.body.says).toBe('This correction changes who won Playoff match 2: Alliance 3 instead of Alliance 2. The bracket and the matches after it follow the corrected result. Confirm to apply the correction.');
    const mark = core.log.lastSeq;
    const r = await correct('sf2m1', gears(2, 6));
    ok(r);
    expect(r.body.says).toBe('Score corrected. Alliance 3 wins Playoff match 2.');
    expect(since(mark).map((e) => [e.type, e.by])).toEqual([['score.corrected', 'official'], ['playoff.bracket.advanced', 'official']]);
    expect(state().playoffs.bracket.advanced).toMatchObject([{ seriesId: 'M2', winner: 3, loser: 2 }]);
    expect((await pub()).playoffs).toEqual(before.playoffs);
    expect((await pub()).results.sf2m1).toBeUndefined();
    await post('sf2m1');
    expect((await pub()).playoffs).toEqual(publicPlayoffs(state()));
    sound();
  });

  it('gives the next matches the right alliances after the post, twice in a row, under the same keys and never earlier', async () => {
    await commit('sf1m1', 6, 2);
    await post('sf1m1');
    expect([alliances('sf3m1'), alliances('sf4m1')]).toEqual([[4, 2], [1, 3]]);
    const order = [...state().matches.order];
    const starts = () => ['sf3m1', 'sf4m1'].map((k) => Date.parse(state().matches.byKey[k]!.match.scheduledStart));
    const planned = starts();
    const r = await correct('sf1m1', gears(2, 6));
    ok(r);
    expect(r.body.says).toBe('Score corrected. Alliance 4 wins Playoff match 1. The alliances changed in Playoff match 3 and Playoff match 4.');
    expect([alliances('sf3m1'), alliances('sf4m1')]).toEqual([[1, 2], [4, 3]]);
    expect(state().matches.order).toEqual(order);
    starts().forEach((at, i) => expect(at).toBeGreaterThanOrEqual(planned[i]!));
    sound();
    // The desk, the screens, and the exports all read it.
    const seen = await pub();
    expect(seen.playoffs).toEqual(publicPlayoffs(state()));
    expect(seen.playoffs.byMatch.sf4m1).toEqual({ red: 4, blue: 3 });
    expect(seen.matches.byKey.sf4m1.match.sides.map((s: { teams: string[] }) => s.teams)).toEqual(lineups('sf4m1'));
    const row = (await text('schedule.csv')).split(/\r?\n/).find((l) => l.includes('sf4m1'))!;
    for (const t of lineups('sf4m1').flat()) expect(row).toContain(t);
    expect(state().scoring.corrections.at(-1)).toMatchObject({ matchKey: 'sf1m1', reason: REASON, byRole: 'official', secondConfirmation: true });
    expect(await text('corrections.csv')).toContain(REASON);

    ok(await correct('sf1m1', gears(6, 2)));
    expect([alliances('sf3m1'), alliances('sf4m1')]).toEqual([[4, 2], [1, 3]]);
    sound();
  });

  it('replays a win that becomes a tie, and takes the replay off when it is a win after all', async () => {
    expect((await correct('sf1m1', gears(6, 6), {})).body.says).toContain('who won Playoff match 1: a tie instead of Alliance 1.');
    const tie = await correct('sf1m1', gears(6, 6));
    ok(tie);
    expect(tie.body.says).toBe('Score corrected. Playoff match 3 is off the schedule until the matches before it are decided. Playoff match 4 is off the schedule until the matches before it are decided. Playoff match 1 is replayed.');
    expect(state().matches.byKey.sf3m1).toBeUndefined();
    expect(state().matches.byKey.sf4m1).toBeUndefined();
    expect(alliances('sf1m2')).toEqual([1, 4]);
    expect(bracketView(state())!.series.find((s) => s.seriesId === 'M1')).toMatchObject({ status: 'scheduled', winner: null });
    sound();
    expect((await correct('sf1m1', gears(7, 7))).body.says).toBe('Score corrected. The match is still a tie, and the bracket stays the same.');
    expect((await correct('sf1m1', gears(2, 6), {})).body.says).toContain('who won Playoff match 1: Alliance 4 instead of a tie.');
    const win = await correct('sf1m1', gears(2, 6));
    ok(win);
    expect(win.body.says).toBe('Score corrected. Alliance 4 wins Playoff match 1. Playoff match 1 (tie replay) is not needed, so it is off the schedule. Playoff match 3 and Playoff match 4 are scheduled.');
    expect(state().matches.byKey.sf1m2).toBeUndefined();
    expect([alliances('sf3m1'), alliances('sf4m1')]).toEqual([[1, 2], [4, 3]]);
    sound();
  });

  it('follows a disqualification added and taken back', async () => {
    const blue = teams('sf1m1')[1]![0]!;
    ok(await correct('sf1m1', {}, { dq: [blue], confirm: true }));
    expect(state().scoring.results.sf1m1!.outcome).toEqual({ winner: 'red', tie: false, reason: 'disqualification' });
    expect(alliances('sf4m1')).toEqual([1, 3]);
    expect(await text('playoffs.csv')).toContain('(Red wins by disqualification)');
    sound();
    ok(await correct('sf1m1', {}, { dq: [], confirm: true }));
    expect(alliances('sf4m1')).toEqual([4, 3]);
    expect(state().scoring.corrections.at(-1)!.changes).toEqual([{ path: 'blue.disqualified', before: blue, after: '' }]);
    sound();
  });

  it('gives the same after a restart', async () => {
    const digest = stateDigestInput(state());
    await core.close();
    core = await start();
    await signIn();
    expect(stateDigestInput(replay([...core.log.previous, ...core.log.events, ...core.log.waiting], initialState()))).toBe(stateDigestInput(state()));
    expect(JSON.parse(stateDigestInput(state())).playoffs).toEqual(JSON.parse(digest).playoffs);
    ok(await correct('sf1m1', gears(6, 2)));
    expect(alliances('sf4m1')).toEqual([1, 3]);
    sound();
  });

  it('brings the bracket up to date when a write after the corrected score failed', async () => {
    const real = core.log.queue.bind(core.log);
    let n = 0;
    core.log.queue = ((input: Parameters<typeof real>[0]) => {
      n += 1;
      if (n === 2) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      return real(input);
    }) as typeof core.log.queue;
    const cut = await correct('sf1m1', gears(2, 6));
    core.log.queue = real as typeof core.log.queue;
    ok(cut);
    expect(cut.body.says).toContain('The bracket did not update');
    expect(alliances('sf4m1')).toEqual([1, 3]);
    const early = await desk.post('/api/match/load', { matchKey: 'sf4m1' });
    expect(early.status).toBe(409);
    expect(early.body.says).toContain('press Update the bracket, then load the match.');
    const again = await correct('sf1m1', gears(2, 6));
    ok(again);
    expect(again.body.says).toContain('The bracket is up to date.');
    expect(alliances('sf4m1')).toEqual([4, 3]);
    expect((await correct('sf1m1', gears(2, 6))).body.says).toBe('The correction changes nothing.');
    sound();
  });

  it('says to unload a loaded match first, and is taken after that', async () => {
    ok(await desk.post('/api/match/load', { matchKey: 'sf3m1' }));
    const mark = core.log.lastSeq;
    const r = await correct('sf1m1', gears(6, 2));
    expect(r.status).toBe(409);
    expect(r.body.code).toBeUndefined();
    expect(r.body.says).toBe('This correction changes who won Playoff match 1, and Playoff match 3 is loaded because of the old result. Unload first, then correct the score again.');
    expect(since(mark)).toEqual([]);
    // One that keeps the winner does not wait, and says so. The qualification rankings are not part of it.
    const same = await correct('sf1m1', gears(1, 6));
    ok(same);
    expect(same.body.says).toBe('Score corrected. The winner and the bracket stay the same.');
    // Stopped before it started, it still only has to come off the field.
    ok(await ref.post('/api/match/abort', { matchKey: 'sf3m1' }));
    expect((await correct('sf1m1', gears(6, 2))).body.says).toBe(r.body.says);
    ok(await desk.post('/api/session/sign-in', { role: 'official', code: CODE }));
    ok(await desk.post('/api/match/unload', { matchKey: 'sf3m1' }));
    ok(await correct('sf1m1', gears(6, 2)));
    expect(alliances('sf3m1')).toEqual([4, 2]);
    sound();
  });

  it('is refused once a match that depends on it has started, and names the match and the next step', async () => {
    await run('sf3m1');
    const says = 'This correction changes who won Playoff match 1, and Playoff match 3 has already started because of the old result. OpenArena cannot apply it, and the committed score stays. Write down the correct score, record a request for review on Results and rankings, and tell the event lead. The backup OpenArena keeps already has this commit, so restoring it does not undo it.';
    expect((await correct('sf1m1', gears(2, 6))).body.says).toBe(says);
    // Stopped and taken off the field, it has still started.
    ok(await desk.post('/api/session/sign-in', { role: 'official', code: CODE }));
    ok(await desk.post('/api/match/abort', { matchKey: 'sf3m1' }));
    ok(await desk.post('/api/match/unload', { matchKey: 'sf3m1' }));
    expect((await correct('sf1m1', gears(2, 6))).body.says).toBe(says);
    await commit('sf3m1', 6, 2);
    await post('sf3m1');
    const played = await correct('sf1m1', gears(2, 6));
    expect(played.status).toBe(409);
    expect(played.body.says).toBe(says);
    // Its own winner is still open to a correction: nothing after it has been on the field.
    ok(await correct('sf3m1', gears(2, 6)));
    sound();
  });

  it('takes the champion back when the last final is corrected, and names the new one', async () => {
    await commit('sf4m1', 6, 2);
    await post('sf4m1');
    await commit('sf5m1', 6, 2);
    await post('sf5m1');
    await commit('f1m1', 6, 2);
    await post('f1m1');
    const champion = bracketView(state())!.champion!;
    expect(champion).toBe(alliances('f1m1')[0]);
    expect((await pub()).playoffs.bracket.champion).toBe(champion);
    // The other alliance wins Final 1, so each has one loss and Final 2 decides.
    const r = await correct('f1m1', gears(2, 6));
    ok(r);
    expect(r.body.says).toContain('Final 2 is scheduled.');
    expect((await pub()).playoffs.bracket.champion).toBeNull();
    sound();
    const back = await correct('f1m1', gears(6, 2));
    ok(back);
    expect(back.body.says).toContain('Final 2 is not needed, so it is off the schedule.');
    expect(back.body.says).toContain(`Alliance ${champion} wins the playoffs.`);
    ok(await correct('f1m1', gears(2, 6)));
    await commit('f2m1', 2, 6);
    await post('f2m1');
    expect(bracketView(state())!.places.slice(0, 2).map((p) => p.alliance)).toEqual([alliances('f2m1')[1], champion]);
    ok(await correct('f2m1', gears(6, 2)));
    expect(bracketView(state())!.places.slice(0, 2).map((p) => p.alliance)).toEqual([champion, alliances('f2m1')[1]]);
    expect((await pub()).playoffs.bracket.champion).toBe(champion);
    sound();
  });

  it('takes a disqualification in a qualification match, gives that team 0 ranking points, and leaves the bracket alone', async () => {
    const team = teams('qm1')[0]![0]!;
    const row = () => state().rankings.standings!.rows.find((r) => r.team === team)!;
    const before = row();
    const bracket = JSON.stringify(state().playoffs);
    expect(before.rankingScore).toBeGreaterThan(0);
    ok(await correct('qm1', {}, { dq: [team], confirm: true }));
    expect(row().rankingScore).toBeLessThan(before.rankingScore);
    ok(await correct('qm1', {}, { dq: [], confirm: true }));
    expect(row()).toEqual(before);
    expect(JSON.stringify(state().playoffs)).toBe(bracket);
  });
});

describe('a best of three finals', () => {
  beforeAll(async () => {
    await core.close();
    // The devices of the first event are no longer signed in.
    tablets.clear();
    [desk, ref] = [undefined, undefined] as unknown as [Device, Device];
    await open(2, 'two');
  }, 120_000);

  it('takes Final 2 off the schedule when it is unloaded after Final 1 became a tie', async () => {
    await commit('f1m1', 6, 2);
    await post('f1m1');
    ok(await desk.post('/api/match/load', { matchKey: 'f2m1' }));
    const tie = await correct('f1m1', gears(6, 6));
    ok(tie);
    expect(tie.body.says).toBe('Score corrected. Final 1 is replayed.');
    const r = await desk.post('/api/match/unload', { matchKey: 'f2m1' });
    ok(r);
    expect(r.body.says).toBe('Final 2 is unloaded. Final 2 is off the schedule until the matches before it are decided.');
    expect(state().matches.byKey.f2m1).toBeUndefined();
    sound();
    await commit('f1m2', 6, 2);
    await post('f1m2');
    expect(state().matches.byKey.f2m1).toBeDefined();
    // One that stays on the schedule reads as before.
    ok(await desk.post('/api/match/load', { matchKey: 'f2m1' }));
    expect((await desk.post('/api/match/unload', { matchKey: 'f2m1' })).body.says).toBe('Final 2 is unloaded and back in the schedule.');
    sound();
  }, 60_000);

  it('never starts Final 2 while Final 1 waits for its replay, and takes it off after a replay is set', async () => {
    // Final 1 (its replay) is won by now. A correction to a tie opens it again while Final 2 is on the field.
    ok(await desk.post('/api/match/load', { matchKey: 'f2m1' }));
    ok(await correct('f1m2', gears(6, 6)));
    for (const [stationId, t] of tablets) await t.post('/api/score/presence', { stationId });
    const start = await desk.post('/api/match/start', { matchKey: 'f2m1' });
    expect(start.status, JSON.stringify(start.body)).toBe(409);
    expect(start.body.says).toBe('Final 2 cannot start: the matches before it are not all decided. Unload it, and play those first.');
    // Stopped before it started, and set for a replay: the same as an unload.
    ok(await ref.post('/api/match/abort', { matchKey: 'f2m1' }));
    const r = await ref.post('/api/match/replay', { matchKey: 'f2m1' });
    ok(r);
    expect(r.body.says).toContain('Final 2 is off the schedule until the matches before it are decided.');
    expect(state().matches.byKey.f2m1).toBeUndefined();
    expect(playoffWrites(state())).toEqual([]);
    sound();
  }, 60_000);
});
