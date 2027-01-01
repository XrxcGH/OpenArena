/**
 * Alliance selection and playoffs through the real API: the demo scrimmage
 * plays every qualification, the desk runs selection and publishes the
 * bracket, and playoff matches run on the ordinary match commands until one
 * alliance wins. Stop All stays ungated, a correction cannot flip a winner once
 * a later match that follows from it has started, and the log replays to the same state.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AnyEnvelope } from '@openarena/event-log';
import { bracketView, initialState, matchName, publicPlayoffs, selectionView } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { DEMO_EVENT_KEY, runDemo } from '../src/demo.js';
import { heldFromViewers } from '../src/http.js';
import { BUILTIN_PACKS } from '../src/allinone/packs.js';
import { reduce, replay, stateDigestInput } from '../src/state/reduce.js';
import { playoffsSlice } from '../src/state/slices/playoffs.js';
import { Device } from './device.js';
import { everyoneHere } from './roll-call.js';

const SURFACES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'surfaces');
/** The one admin code; every device signs in with it. */
const CODE = 'po-admin-k7q';

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'openarena-playoffs-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Events after a point, without the live score feed (another lane writes it on a timer). */
const since = (core: RunningCore, seq: number): AnyEnvelope[] => core.log.events.filter((e) => e.seq > seq && e.type !== 'score.realtime');

interface Crew {
  desk: Device;
  ref: Device;
  tablets: Map<string, Device>;
  seq: number;
}

async function crew(core: RunningCore, code: string): Promise<Crew> {
  const base = () => `http://127.0.0.1:${core.port}`;
  const desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code })).status).toBe(200);
  const ref = new Device(base);
  expect((await ref.post('/api/session/sign-in', { role: 'official', code })).status).toBe(200);
  const tablets = new Map<string, Device>();
  for (const st of core.engine.stations()) {
    const t = new Device(base);
    expect((await t.post('/api/session/sign-in', { role: 'scorer', code })).status).toBe(200);
    tablets.set(st.stationId, t);
  }
  return { desk, ref, tablets, seq: 0 };
}

/** Plays a match to a forced outcome: equal counts on both sides give a tie. Returns the commit reply. */
async function play(core: RunningCore, c: Crew, matchKey: string, outcome: 'red' | 'blue' | 'tie', field: string, dq: string[] = []): Promise<{ status: number; body: any }> {
  const loaded = await c.desk.post('/api/match/load', { matchKey });
  expect(loaded.status, JSON.stringify(loaded.body)).toBe(200);
  for (const [stationId, t] of c.tablets) expect((await t.post('/api/score/presence', { stationId })).status).toBe(200);
  expect((await c.desk.post('/api/match/start', { matchKey })).status).toBe(200);
  expect((await c.desk.post('/api/match/end', { matchKey })).status).toBe(200);
  c.seq += 1;
  const gears = (side: string) => (outcome === 'tie' ? 3 : outcome === side ? 6 : 2);
  const values: Record<string, Record<string, unknown>> = {
    red: { [`s.red.${field}`]: gears('red') },
    blue: { [`s.blue.${field}`]: gears('blue') },
    field: { 'f.planterOwner.0': 'none', 'f.planterGears.0': 0 },
  };
  for (const st of core.engine.stations()) {
    const r = await c.tablets.get(st.stationId)!.post('/api/score/entry', { matchKey, stationId: st.stationId, device: `po-${st.stationId}`, seq: c.seq, values: values[st.side] ?? values[st.stationId] ?? {}, final: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const viewer = new Device(() => `http://127.0.0.1:${core.port}`);
  const pub = async () => (await viewer.get('/api/public-state')).body;
  const mark = core.log.lastSeq;
  /** The kinds of events since the commit that viewers get now. */
  const heard = () => [...new Set(since(core, mark).filter((e) => e.visibility === 'public' && !heldFromViewers(e, core.state())).map((e) => e.type))].sort();
  const open = await pub();
  const committed = await c.ref.post('/api/review/commit', { matchKey, ...(dq.length > 0 ? { dq } : {}) });
  expect(committed.status, JSON.stringify(committed.body)).toBe(200);
  // Until the desk posts it, the public bracket, schedule, and events are as they were, with the match still on the field.
  const held = await pub();
  expect(held.playoffs).toEqual(open.playoffs);
  expect(held.matches.order).toEqual(open.matches.order);
  expect(heard()).toEqual(['match.committed', 'score.review.decided', 'score.review.started'].filter((t) => since(core, mark).some((e) => e.type === t)));
  expect((await c.desk.post('/api/match/post', { matchKey })).status).toBe(200);
  expect((await pub()).playoffs).toEqual(publicPlayoffs(core.state()));
  expect(heard()).toContain('score.final');
  return committed;
}

describe('alliance selection and a double elimination bracket on the demo scrimmage', () => {
  let core: RunningCore;
  let c: Crew;
  let seeds: string[];
  const base = () => `http://127.0.0.1:${core.port}`;

  beforeAll(async () => {
    core = await startCore(
      { dataDir: join(root, 'ftc', 'event'), settingsDir: join(root, 'ftc', 'machine'), lan: false, surfacesDir: SURFACES, uiDir: null, host: '127.0.0.1', port: 0, eventKey: DEMO_EVENT_KEY, program: 'ftc', version: 'test' },
      { loopbackIsDesk: false },
    );
    await runDemo(core, { adminCode: CODE, playMatches: Number.MAX_SAFE_INTEGER, startAt: '2027-03-06T09:00:00.000-08:00', timeZone: 'America/Los_Angeles', seed: 'playoffs' });
    c = await crew(core, CODE);
    seeds = core.state().rankings.standings!.rows.map((r) => r.team);
  }, 120_000);

  afterAll(async () => {
    await core.close();
  });

  it('starts selection from the rankings, for the desk only', async () => {
    const quals = core.state().matches.order.filter((k) => core.state().matches.byKey[k]!.match.level === 'qualification');
    expect(quals.every((k) => core.state().matches.byKey[k]!.state === 'posted')).toBe(true);
    expect(seeds).toHaveLength(12);
    const scorer = c.tablets.get('red')!;
    expect((await scorer.post('/api/playoffs/selection/start', { allianceCount: 4 })).status).toBe(403);
    const mark = core.log.lastSeq;
    // Nobody starts as here: roll call is a gate, and the refusal names who is missing.
    expect((await c.desk.post('/api/playoffs/selection/start', { allianceCount: 4 })).body.says).toContain('12 teams have not answered the roll call');
    await everyoneHere(c.desk, () => core.state());
    const r = await c.desk.post('/api/playoffs/selection/start', { allianceCount: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.says).toBe('Alliance selection started with 4 alliances.');
    const started = since(core, mark).find((e) => e.type === 'alliances.selection.started')!;
    expect((started.data as { seedOrder: string[] }).seedOrder).toEqual(seeds);
    expect((await c.desk.post('/api/playoffs/selection/start', { allianceCount: 4 })).body.says).toBe('Alliance selection is already under way. Restart it to start over.');
  });

  it('records answers, refuses a declined team, undoes, and finishes', async () => {
    const [s1, s2, s3, s4, s5, s6, s7, s8, s9] = seeds;
    const answer = (alliance: number, team: string, response = 'accepted') => c.desk.post('/api/playoffs/selection/answer', { alliance, team, response });
    const promoted = await answer(1, s3!);
    expect(promoted.body.says).toBe(`Team ${s3} joined alliance 1.`);
    expect(selectionView(core.state().playoffs)!.alliances.map((a) => a.captain)).toEqual([s1, s2, s4, s5]);
    const declined = await answer(2, s6!, 'declined');
    expect(declined.body.says).toBe(`Team ${s6} declined. Alliance 2 chooses again. Team ${s6} cannot be picked now, but it can still become a captain.`);
    const again = await answer(2, s6!);
    expect(again.status).toBe(409);
    expect(again.body.says).toBe(`Team ${s6} declined an invitation, so it cannot be picked.`);
    const undo = await c.desk.post('/api/playoffs/selection/undo');
    expect(undo.body.says).toBe(`Undone: team ${s6} declined alliance 2.`);
    expect((await answer(2, s7!)).status).toBe(200);
    expect((await answer(3, s8!)).status).toBe(200);
    const early = await c.desk.post('/api/playoffs/selection/finish');
    expect(early.status).toBe(409);
    expect(early.body.says).toBe('Alliance 4 still needs a pick.');
    expect((await answer(4, s9!)).status).toBe(200);
    const mark = core.log.lastSeq;
    const done = await c.desk.post('/api/playoffs/selection/finish');
    expect(done.body.says).toBe('Alliances are set. Publish the bracket next.');
    const final = since(core, mark).find((e) => e.type === 'alliances.final')!;
    expect((final.data as { alliances: Array<{ teams: string[] }> }).alliances.map((a) => a.teams)).toEqual([
      [s1, s3],
      [s2, s7],
      [s4, s8],
      [s5, s9],
    ]);
  });

  it('publishes the bracket and schedules the first round with each alliance', async () => {
    const mark = core.log.lastSeq;
    const r = await c.desk.post('/api/playoffs/bracket/publish');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.says).toBe('The bracket is published. Playoff match 1 is next.');
    const events = since(core, mark);
    expect(events.map((e) => e.type)).toEqual(['playoff.bracket.published', 'match.scheduled', 'match.scheduled']);
    const view = selectionView(core.state().playoffs)!;
    const sf1 = events[1]!.data as { matchKey: string; seriesId: string; alliances: { red: number; blue: number }; sides: Array<{ teams: string[] }> };
    expect(sf1.matchKey).toBe('sf1m1');
    expect(sf1.seriesId).toBe('M1');
    expect(sf1.alliances).toEqual({ red: 1, blue: 4 });
    expect(sf1.sides.map((s) => s.teams)).toEqual([view.alliances[0]!.lineup, view.alliances[3]!.lineup]);
    expect((events[2]!.data as { matchKey: string }).matchKey).toBe('sf2m1');
  });

  it('moves the bracket on commits, replays a tie, keeps Stop All ungated, and crowns a champion', async () => {
    const rankings = core.log.events.filter((e) => e.type === 'rankings.updated').length;
    const one = await play(core, c, 'sf1m1', 'red', 'teleopGears');
    expect(one.body.says).toContain('Alliance 1 wins Playoff match 1.');
    expect(core.log.events.some((e) => e.type === 'playoff.bracket.advanced' && (e.data as { seriesId: string }).seriesId === 'M1')).toBe(true);
    // The head referee's commit moves the bracket, so the log names the Official, not the desk.
    expect(core.log.events.find((e) => e.type === 'playoff.bracket.advanced')!.by).toBe('official');
    expect(core.log.events.find((e) => e.type === 'playoff.bracket.published')!.by).toBe('desk');
    const two = await play(core, c, 'sf2m1', 'blue', 'teleopGears');
    expect(two.body.says).toContain('Alliance 3 wins Playoff match 2. Playoff match 3 and Playoff match 4 are scheduled.');
    expect(core.state().matches.byKey.sf3m1).toBeDefined();
    expect(core.state().matches.byKey.sf4m1).toBeDefined();

    const mark = core.log.lastSeq;
    const tie = await play(core, c, 'sf3m1', 'tie', 'teleopGears');
    expect(tie.body.says).toContain('Tie. Playoff match 3 is replayed.');
    expect(tie.body.says).not.toContain('Tie. Tie.');
    expect(since(core, mark).some((e) => e.type === 'playoff.bracket.advanced')).toBe(false);
    expect(matchName(core.state().matches.byKey.sf3m2!.match)).toBe('Playoff match 3 (tie replay)');
    await play(core, c, 'sf3m2', 'red', 'teleopGears');

    // Stop All during a running playoff match: no code, no confirm, and the bracket waits for a committed result.
    expect((await c.desk.post('/api/match/load', { matchKey: 'sf4m1' })).status).toBe(200);
    for (const [stationId, t] of c.tablets) await t.post('/api/score/presence', { stationId });
    expect((await c.desk.post('/api/match/start', { matchKey: 'sf4m1' })).status).toBe(200);
    const stopMark = core.log.lastSeq;
    const stop = await fetch(`${base()}/api/robot/stop-all`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(stop.status).toBe(200);
    expect(core.state().matches.byKey.sf4m1!.state).toBe('aborted');
    expect(since(core, stopMark).filter((e) => e.type.startsWith('playoff.') || e.type.startsWith('alliances.'))).toEqual([]);
    // What happens to a stopped match is the Official's call: the desk signs in as Official in place.
    expect((await c.desk.post('/api/session/sign-in', { role: 'official', code: CODE })).status).toBe(200);
    expect((await c.desk.post('/api/match/unload', { matchKey: 'sf4m1' })).status).toBe(200);
    const reload = await c.desk.post('/api/match/load', { matchKey: 'sf4m1' });
    expect(reload.body.says).toContain('It is a replay, so scorer entries start fresh.');
    expect(core.state().matches.byKey.sf4m1!.isReplay).toBe(true);
    expect((await c.desk.post('/api/match/unload', { matchKey: 'sf4m1' })).status).toBe(200);
    expect(core.state().playoffs.bracket.advanced.map((a) => a.seriesId)).toEqual(['M1', 'M2', 'M3']);
    await play(core, c, 'sf4m1', 'red', 'teleopGears');

    await play(core, c, 'sf5m1', 'blue', 'teleopGears');
    // Alliance 1 has not lost, so its win in Final 1 is the other alliance's second loss (FTC manual 13.7.2, Table 13-4).
    const final = await play(core, c, 'f1m1', 'red', 'teleopGears');
    expect(final.body.says).toContain('Alliance 1 wins the playoffs.');
    const view = bracketView(core.state())!;
    expect(view.champion).toBe(1);
    expect(view.series.find((s) => s.seriesId === 'F2')!.status).toBe('notNeeded');
    expect(core.state().matches.byKey.f2m1).toBeUndefined();
    expect(core.log.events.filter((e) => e.type === 'rankings.updated').length).toBe(rankings);
  }, 60_000);

  it('refuses a correction that flips a playoff winner once the next matches are played, and takes one that keeps it', async () => {
    const flip = await c.ref.post('/api/correction', { matchKey: 'sf1m1', values: { 's.blue.teleopGears': 30 }, reason: 'Recount of blue gears.', confirm: true });
    expect(flip.status).toBe(409);
    expect(flip.body.says).toBe(
      'This correction changes who won Playoff match 1, and Playoff match 3, Playoff match 3 (tie replay), and Playoff match 4 have already started because of the old result. OpenArena cannot apply it, and the committed score stays. Write down the correct score, record a request for review on Results and rankings, and tell the event lead. The backup OpenArena keeps already has this commit, so restoring it does not undo it.',
    );
    // Nothing to confirm: the page must not offer to correct it anyway.
    expect(flip.body.code).toBeUndefined();
    const keep = await c.ref.post('/api/correction', { matchKey: 'sf1m1', values: { 's.red.teleopGears': 7 }, reason: 'Recount of red gears.', confirm: true });
    expect(keep.status, JSON.stringify(keep.body)).toBe(200);
  });

  it('refuses to restart selection once the bracket is published', async () => {
    const r = await c.desk.post('/api/playoffs/selection/start', { restart: true, allianceCount: 4 });
    expect(r.status).toBe(409);
    expect(r.body.says).toBe('The bracket is published, so the alliances are set.');
  });

  it('replays the log to the same state, and folds a log from before playoffs', () => {
    const all = [...core.log.previous, ...core.log.events];
    const a = stateDigestInput(replay(all, initialState()));
    expect(stateDigestInput(replay(all, initialState()))).toBe(a);
    expect(a).toBe(stateDigestInput(core.state()));
    const old = initialState() as unknown as Record<string, unknown>;
    delete old.playoffs;
    const rebuilt = replay(all, old as never);
    expect(stateDigestInput(rebuilt)).toBe(a);
    expect(playoffsSlice(undefined, all[0]!).selection.status).toBe('none');
  });

  it('shows alliance numbers on the public state', async () => {
    const pub = await new Device(base).get('/api/public-state');
    expect(pub.body.playoffs.byMatch.sf1m1).toEqual({ red: 1, blue: 4 });
    expect(pub.body.playoffs.bracket.champion).toBe(1);
  });
});

describe('a disqualification, a late correction, and a commit that stops partway', () => {
  let core: RunningCore;
  let c: Crew;
  const teamsOf = (key: string, side: 'red' | 'blue') => core.state().matches.byKey[key]!.match.sides.find((s) => s.id === side)!.teams;
  const text = async (name: string) => (await c.desk.get(`/api/export/${name}`)).text;

  /** Makes the nth entry from now fail, once, as a full disk did when each entry was a save of its own. Logs from then are still opened. A live score, which may go before a commit, is not counted. */
  const failWrite = (nth: number): (() => void) => {
    const real = core.log.queue.bind(core.log);
    let n = 0;
    core.log.queue = ((input: Parameters<typeof real>[0]) => {
      if (input.type !== 'score.realtime') n += 1;
      if (n === nth) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      return real(input);
    }) as typeof core.log.queue;
    return () => {
      core.log.queue = real as typeof core.log.queue;
    };
  };

  /** Takes a match to its final entries, ready to commit. */
  const toReview = async (matchKey: string) => {
    expect((await c.desk.post('/api/match/load', { matchKey })).status).toBe(200);
    for (const [stationId, t] of c.tablets) await t.post('/api/score/presence', { stationId });
    expect((await c.desk.post('/api/match/start', { matchKey })).status).toBe(200);
    expect((await c.desk.post('/api/match/end', { matchKey })).status).toBe(200);
    c.seq += 1;
    const values: Record<string, Record<string, unknown>> = { red: { 's.red.teleopGears': 6 }, blue: { 's.blue.teleopGears': 2 }, field: { 'f.planterOwner.0': 'none', 'f.planterGears.0': 0 } };
    for (const [stationId, t] of c.tablets) {
      const r = await t.post('/api/score/entry', { matchKey, stationId, device: `po-${stationId}`, seq: c.seq, values: values[stationId] ?? {}, final: true });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
  };

  beforeAll(async () => {
    core = await startCore(
      { dataDir: join(root, 'dq', 'event'), settingsDir: join(root, 'dq', 'machine'), lan: false, surfacesDir: SURFACES, uiDir: null, host: '127.0.0.1', port: 0, eventKey: DEMO_EVENT_KEY, program: 'ftc', version: 'test' },
      { loopbackIsDesk: false },
    );
    await runDemo(core, { adminCode: CODE, playMatches: Number.MAX_SAFE_INTEGER, startAt: '2027-03-06T09:00:00.000-08:00', timeZone: 'America/Los_Angeles', seed: 'playoffs' });
    c = await crew(core, CODE);
  }, 120_000);

  afterAll(async () => {
    await core.close();
  });

  it('asks again before a correction that changes the ranks once selection has started', async () => {
    await everyoneHere(c.desk, () => core.state());
    expect((await c.desk.post('/api/playoffs/selection/start', { allianceCount: 4 })).status).toBe(200);
    const seeds = [...core.state().playoffs.selection.seedOrder];
    const quals = core.state().matches.order.filter((k) => core.state().matches.byKey[k]!.match.level === 'qualification');
    const last = quals.at(-1)!;
    const r = core.state().scoring.results[last]!;
    // Give the losing side a big score, so the last match changes the ranks and no later match has started.
    const loser = r.result!.winner === 'red' ? 'blue' : 'red';
    const body = { matchKey: last, values: { [`s.${loser}.teleopGears`]: 40 }, reason: 'Recount of the gears.' };
    const mark = core.log.lastSeq;
    const asked = await c.ref.post('/api/correction', body);
    expect(asked.status, JSON.stringify(asked.body)).toBe(409);
    expect(asked.body.says).toMatch(/^Alliance selection has already started\. Confirm to apply the correction\. It changes the ranking order: team /);
    expect(asked.body.says).toContain('Restart alliance selection after it, so the captains match the new rankings.');
    expect(asked.body.code).toBe('confirm');
    expect(since(core, mark)).toEqual([]);
    const done = await c.ref.post('/api/correction', { ...body, confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(core.state().scoring.corrections.at(-1)!.secondConfirmation).toBe(true);
    expect(core.state().playoffs.selection.seedOrder).toEqual(seeds);
  });

  it('says a correction is saved when its rankings write fails, and brings the rankings up to date from the panel', async () => {
    const last = core.state().matches.order.filter((k) => core.state().matches.byKey[k]!.match.level === 'qualification').at(-1)!;
    const stored = () => core.state().rankings.standings!.rows.map((r) => r.team);
    const flip = (n: number) => {
      const loser = core.state().scoring.results[last]!.result!.winner === 'red' ? 'blue' : 'red';
      return { matchKey: last, values: { [`s.${loser}.teleopGears`]: n }, reason: 'Recount of the gears.', confirm: true };
    };
    for (const [n, finish] of [
      [45, (body: object) => c.ref.post('/api/correction', body)],
      [50, () => c.ref.post('/api/review/commit', { matchKey: last })],
      [55, () => c.desk.post('/api/playoffs/selection/start', { allianceCount: 4, restart: true })],
    ] as const) {
      const body = flip(n);
      const restore = failWrite(2);
      const cut = await c.ref.post('/api/correction', body);
      restore();
      expect(cut.status).toBe(500);
      expect(cut.body.says).toBe('The score is corrected, but OpenArena could not update the rankings. Check that the disk is not full, then commit the match again on the head referee panel.');
      expect(stored()).not.toEqual(core.engine.standings().rows.map((r) => r.team));
      expect((await c.ref.get('/api/review')).body).toMatchObject({ matchKey: last, view: { unfinished: true } });
      const done = await finish(body);
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      expect(stored()).toEqual(core.engine.standings().rows.map((r) => r.team));
      expect((await c.ref.get('/api/review')).body.matchKey).toBeNull();
      if (finish.length === 1) expect((await finish(body)).body.says).toBe('The correction changes nothing.');
    }
    expect(core.state().playoffs.selection.seedOrder).toEqual(stored());
  });

  it('names an earlier match in words, and says the alliances stay once the bracket is published', async () => {
    expect((await c.desk.post('/api/playoffs/selection/start', { allianceCount: 4, restart: true })).status).toBe(200);
    for (let i = 0; i < 4; i += 1) {
      const view = selectionView(core.state().playoffs)!;
      const captains = view.alliances.map((a) => a.captain);
      const team = view.available.find((t) => !captains.includes(t))!;
      expect((await c.desk.post('/api/playoffs/selection/answer', { alliance: view.onClock!.alliance, team, response: 'accepted' })).status).toBe(200);
    }
    expect((await c.desk.post('/api/playoffs/selection/finish')).status).toBe(200);
    expect((await c.desk.post('/api/playoffs/bracket/publish')).status).toBe(200);
    const quals = core.state().matches.order.filter((k) => core.state().matches.byKey[k]!.match.level === 'qualification');
    const first = quals[0]!;
    const loser = core.state().scoring.results[first]!.result!.winner === 'red' ? 'blue' : 'red';
    const asked = await c.ref.post('/api/correction', { matchKey: first, values: { [`s.${loser}.teleopGears`]: 40 }, reason: 'Recount of the gears.' });
    expect(asked.status).toBe(409);
    expect(asked.body.says).toMatch(/^Qualification 2 has already started since this match\. Confirm to apply the correction\. It changes the ranking order: /);
    expect(asked.body.says).toContain('The bracket is published, so the alliances stay as they are.');
    expect(asked.body.says).not.toContain('qm');
    expect((await c.ref.post('/api/dispute', { matchKey: first, team: '1', state: 'disputed' })).body.says).toBe('That team is not in Qualification 1.');
    expect((await c.ref.post('/api/correction', { matchKey: 'sf1m1', values: {}, reason: 'Recount.' })).body.says).toBe('Playoff match 1 has no committed result to correct.');
  });

  it('gives a match to the other alliance on a disqualification, and says so everywhere', async () => {
    const red = teamsOf('sf1m1', 'red')[0]!;
    const alliance = core.state().playoffs.bracket.matchSeries.sf1m1!;
    const r = await play(core, c, 'sf1m1', 'red', 'teleopGears', [red]);
    expect(r.body.says).toContain('Blue wins by disqualification.');
    expect(r.body.says).not.toContain('Red wins');
    expect(r.body.says).toContain(`Alliance ${alliance.blue} wins Playoff match 1.`);
    const outcome = { winner: 'blue', tie: false, reason: 'disqualification' };
    expect(core.state().scoring.results.sf1m1!.outcome).toEqual(outcome);
    // The score's own flag stays: red had more points.
    expect(core.state().scoring.results.sf1m1!.result).toEqual({ winner: 'red', tie: false });
    expect((core.log.events.find((e) => e.type === 'score.final' && e.matchKey === 'sf1m1')!.data as { outcome?: unknown }).outcome).toEqual(outcome);
    const pub = await new Device(() => `http://127.0.0.1:${core.port}`).get('/api/public-state');
    expect(pub.body.results.sf1m1.outcome).toEqual(outcome);
    // The score it had stays with the desk: everyone else sees 0 for the disqualified alliance, in the score and in every part.
    const shown = pub.body.results.sf1m1.sides[0];
    expect(core.state().scoring.results.sf1m1!.sides[0]!.score).toBeGreaterThan(0);
    expect(shown.parts.length).toBeGreaterThan(0);
    expect([shown.score, ...shown.parts.map((p: { points: number }) => p.points), ...shown.cardPoints].every((n) => n === 0)).toBe(true);
    expect(pub.body.results.sf1m1.sides[1].score).toBe(core.state().scoring.results.sf1m1!.sides[1]!.score);
    expect(pub.body.playoffs.bracket.series.find((s: { seriesId: string }) => s.seriesId === 'M1').scores.red).toBe(0);
    const results = await text('results.csv');
    const rows = results.split(/\r?\n/).map((l) => l.split(','));
    const head = rows.find((x) => x[0] === 'match')!;
    const row = rows.find((x) => x[0] === 'sf1m1')!;
    expect([row[head.indexOf('winner')], row[head.indexOf('tie')], row[head.indexOf('decidedBy')]]).toEqual(['blue', 'no', 'disqualification']);
    // A playoff match earns no ranking points, so its cells stay empty.
    expect([row[head.indexOf('redRP')], row[head.indexOf('blueRP')]]).toEqual(['', '']);
    expect(rows.find((x) => x[0] === 'qm1')![head.indexOf('redRP')]).toMatch(/^\d+$/);
    expect(await text('playoffs.csv')).toContain('(Blue wins by disqualification)');
    const bundle = JSON.parse(await text('bundle.json'));
    expect(bundle.results.find((x: { matchKey: string }) => x.matchKey === 'sf1m1').outcome).toEqual(outcome);
  });

  it('calls it a tie when both alliances have a disqualified team', async () => {
    const r = await play(core, c, 'sf2m1', 'red', 'teleopGears', [teamsOf('sf2m1', 'red')[0]!, teamsOf('sf2m1', 'blue')[0]!]);
    expect(r.body.says).toContain('Tie, both sides disqualified. Playoff match 2 is replayed.');
    expect(core.state().scoring.results.sf2m1!.outcome).toEqual({ winner: null, tie: true, reason: 'disqualification' });
    expect(core.state().matches.byKey.sf2m2).toBeDefined();
  });

  it('finishes a commit that stopped before the score was saved', async () => {
    await toReview('sf2m2');
    const red = teamsOf('sf2m2', 'red')[0]!;
    // The review started with the last final. The approval is written; the final score is not.
    const restore = failWrite(2);
    const cut = await c.ref.post('/api/review/commit', { matchKey: 'sf2m2', dq: [red] });
    restore();
    expect(cut.status).toBe(500);
    expect(cut.body.says).toBe('OpenArena could not finish saving this score. Check that the disk is not full, then commit the match again on the head referee panel.');
    expect(core.state().matches.byKey.sf2m2!.state).toBe('committed');
    expect(core.state().scoring.results.sf2m2).toBeUndefined();
    // Nobody posts a match with no score, and the panel offers it again.
    const post = await c.desk.post('/api/match/post', { matchKey: 'sf2m2' });
    expect(post.status).toBe(409);
    expect(post.body.says).toContain('Playoff match 2 (tie replay) has no saved score.');
    const view = await c.ref.get('/api/review');
    expect(view.body.matchKey).toBe('sf2m2');
    expect(view.body.view.unfinished).toBe(true);
    const again = await c.ref.post('/api/review/commit', { matchKey: 'sf2m2', dq: [red] });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.says).toContain('Blue wins by disqualification.');
    expect(core.state().scoring.results.sf2m2!.outcome!.winner).toBe('blue');
    expect(core.log.events.filter((e) => e.type === 'score.review.decided' && e.matchKey === 'sf2m2')).toHaveLength(1);
    expect(core.state().playoffs.bracket.advanced.map((a) => a.seriesId)).toEqual(['M1', 'M2']);
    // A finished commit still changes only through a correction.
    const third = await c.ref.post('/api/review/commit', { matchKey: 'sf2m2' });
    expect(third.status).toBe(409);
    expect(third.body.says).toContain('A committed score changes only through a correction.');
    expect((await c.desk.post('/api/match/post', { matchKey: 'sf2m2' })).status).toBe(200);
  });

  it('catches the bracket up when the commit stopped after the score was saved', async () => {
    await toReview('sf3m1');
    // The approval and the final score are written; the committed line is not.
    const restore = failWrite(3);
    const cut = await c.ref.post('/api/review/commit', { matchKey: 'sf3m1' });
    restore();
    expect(cut.status).toBe(500);
    expect(core.state().scoring.results.sf3m1).toBeDefined();
    expect(core.state().playoffs.bracket.advanced.some((a) => a.seriesId === 'M3')).toBe(false);
    const again = await c.ref.post('/api/review/commit', { matchKey: 'sf3m1' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(core.log.events.filter((e) => e.type === 'score.final' && e.matchKey === 'sf3m1')).toHaveLength(1);
    expect(core.state().playoffs.bracket.advanced.some((a) => a.seriesId === 'M3')).toBe(true);
  });

  it('reads a log and a snapshot from before the outcome was stored', () => {
    const all = [...core.log.previous, ...core.log.events];
    const old = all.map((e) => {
      if (e.type !== 'score.final' && e.type !== 'score.corrected') return e;
      const { outcome: _outcome, ...data } = e.data as unknown as Record<string, unknown>;
      return { ...e, data } as unknown as AnyEnvelope;
    });
    expect(old).not.toEqual(all);
    const digest = stateDigestInput(core.state());
    expect(stateDigestInput(replay(all, initialState()))).toBe(digest);
    expect(stateDigestInput(replay(old, initialState()))).toBe(digest);
    const snap = JSON.parse(JSON.stringify(core.state())) as ReturnType<RunningCore['state']>;
    for (const r of Object.values(snap.scoring.results)) delete r.outcome;
    expect(stateDigestInput(replay([], snap))).toBe(digest);
  });
});

describe('the replay of a tie in the last match of a round', () => {
  it('comes before the next round in the match order of the log', () => {
    const format = BUILTIN_PACKS.find((p) => p.packId === 'ftc-2026-27-biobuzz')!.playoffFormats.find((f) => f.id === 'double-8')!;
    let state = initialState();
    state = { ...state, playoffs: { ...state.playoffs, bracket: { ...state.playoffs.bracket, published: true, format, fieldId: '1' } } };
    const add = (set: number, number: number) => {
      const data = { matchKey: `sf${set}m${number}`, level: 'playoff', set, number, fieldId: '1', scheduledStart: '2027-02-06T18:00:00.000Z', sides: [], seriesId: `M${set}`, alliances: { red: 1, blue: 2 } };
      state = reduce(state, { type: 'match.scheduled', source: 'openarena', at: '2027-02-06T18:00:00.000Z', data } as unknown as AnyEnvelope);
    };
    add(5, 1);
    add(7, 1);
    add(4, 2);
    expect(state.matches.order).toEqual(['sf4m2', 'sf5m1', 'sf7m1']);
  });
});

describe('FRC alliances of three, with a backup team', () => {
  const FRC_CODE = 'po-frc-admin-71x';
  let core: RunningCore;
  let c: Crew;

  beforeAll(async () => {
    core = await startCore(
      { dataDir: join(root, 'frc', 'data'), settingsDir: join(root, 'frc', 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'frc-playoff-scrim', program: 'ftc', version: 'test' },
      { loopbackIsDesk: false },
    );
    const admin = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await admin.post('/api/wizard/admin-code', { code: FRC_CODE, confirm: FRC_CODE })).status).toBe(200);
    const settings = {
      eventKey: 'frc-playoff-scrim',
      name: 'FRC playoff scrimmage',
      shortName: 'FRC scrim',
      startDate: '2027-02-06',
      endDate: '2027-02-06',
      timeZone: 'America/Los_Angeles',
      programId: 'frc',
      seasonPackId: 'frc-2026-alliance-score',
      eventTier: 'standard',
      fieldSystemMode: 'allInOne',
      official: false,
      hostKind: 'groundworkInHouse',
      hostName: 'Groundwork Robotics',
      fields: [{ fieldId: '1', label: 'Field 1' }],
    };
    expect((await admin.post('/api/event/settings', { settings })).status).toBe(200);
    expect((await admin.post('/api/wizard/finish')).status).toBe(200);
    const csv = ['number,displayName', ...Array.from({ length: 13 }, (_, i) => `${25501 + i},Fixture Team ${i + 1}`)].join('\n');
    expect((await admin.post('/api/teams/import', { csv })).status).toBe(200);
    const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: 4, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
    expect((await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);
    c = await crew(core, FRC_CODE);
    // Selection seeds only teams with a counted match, so play until every team has one.
    for (const key of core.state().matches.order) {
      const rows = core.state().rankings.standings?.rows ?? [];
      if (rows.length === 13 && rows.every((r) => r.matchesCounted > 0)) break;
      await play(core, c, key, 'red', 'allianceScore');
    }
  }, 60_000);

  afterAll(async () => {
    await core.close();
  });

  it('asks before starting with qualification matches open, then picks serpentine alliances of three', async () => {
    const refused = await c.desk.post('/api/playoffs/selection/start', {});
    expect(refused.status).toBe(409);
    const state = core.state();
    const open = state.matches.order.filter((k) => state.matches.byKey[k]!.state !== 'committed' && state.matches.byKey[k]!.state !== 'posted').length;
    const asOf = matchName(state.matches.byKey[state.rankings.standings!.asOfMatch!]!.match);
    expect(refused.body.says).toBe(`${open} qualification matches have no committed result yet. Commit them first, or start anyway. Captains come from the rankings after ${asOf}.`);
    await everyoneHere(c.desk, () => core.state());
    const r = await c.desk.post('/api/playoffs/selection/start', { confirmOpenMatches: true });
    expect(r.body.says).toBe('Alliance selection started with 4 alliances.');
    const seeds = core.state().playoffs.selection.seedOrder;
    const order = [1, 2, 3, 4, 4, 3, 2, 1];
    for (let i = 0; i < 8; i += 1) {
      const a = await c.desk.post('/api/playoffs/selection/answer', { alliance: order[i], team: seeds[4 + i], response: 'accepted' });
      expect(a.status, JSON.stringify(a.body)).toBe(200);
    }
    expect((await c.desk.post('/api/playoffs/selection/finish')).status).toBe(200);
    const pub = await c.desk.post('/api/playoffs/bracket/publish');
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    expect(core.state().matches.byKey.sf1m1!.match.sides.map((s) => s.teams.length)).toEqual([3, 3]);
  });

  it('calls in the one backup team, never twice, and never while the alliance is on the field', async () => {
    const view = selectionView(core.state().playoffs)!;
    expect(view.available).toHaveLength(1);
    const pool = view.available[0]!;
    const replaced = view.alliances[1]!.picks[0]!;
    const early = await c.desk.post('/api/playoffs/backup', { alliance: 2, replaced, backup: pool });
    expect([early.status, early.body.says]).toEqual([409, 'Alliance 2 has not played its first playoff match yet. Call in the backup after that match.']);
    await play(core, c, 'sf1m1', 'red', 'allianceScore');
    await play(core, c, 'sf2m1', 'red', 'allianceScore');
    expect((await c.desk.post('/api/match/load', { matchKey: 'sf4m1' })).status).toBe(200);
    const busy = await c.desk.post('/api/playoffs/backup', { alliance: 2, replaced, backup: pool });
    expect(busy.status).toBe(409);
    expect(busy.body.says).toBe('Alliance 2 is on the field. Call in the backup before its next match is loaded.');
    expect((await c.desk.post('/api/match/unload', { matchKey: 'sf4m1' })).status).toBe(200);
    const mark = core.log.lastSeq;
    const ok = await c.desk.post('/api/playoffs/backup', { alliance: 2, replaced, backup: pool });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.says).toBe(`Team ${pool} replaces team ${replaced} on alliance 2 for the rest of the playoffs.`);
    const events = since(core, mark);
    expect(events.map((e) => e.type)).toEqual(['alliances.final', 'match.scheduled']);
    expect((events[0]!.data as { backup: unknown }).backup).toEqual({ alliance: 2, replaced, backup: pool });
    const now = core.state().matches.byKey.sf4m1!.match.sides[1]!.teams;
    expect(now).toContain(pool);
    expect(now).not.toContain(replaced);
    // A power cut may leave only the first of the two lines, and the match has the backup all the same.
    const cut = replay([...core.log.previous, ...core.log.events].filter((e) => e.id !== events[1]!.id), initialState());
    expect(cut.matches.byKey.sf4m1!.match.sides).toEqual(core.state().matches.byKey.sf4m1!.match.sides);
    const twice = await c.desk.post('/api/playoffs/backup', { alliance: 2, replaced: now[0], backup: pool });
    expect(twice.body.says).toBe('Alliance 2 has already called in a backup.');
  });

  it('keeps the backup team when a correction gives the next matches other alliances', async () => {
    const lineup = selectionView(core.state().playoffs)!.alliances[1]!;
    const teams = (key: string) => core.state().matches.byKey[key]!.match.sides.map((s) => s.teams);
    // The captain stands in the middle until the desk sets who plays (FRC manual 10.6.4).
    const [captain, first, ...others] = lineup.lineup;
    const stations = [first, captain, ...others];
    // FRC gives an alliance 15 minutes from its last match to the next one.
    const { matches, scoring } = core.state();
    for (const key of ['sf3m1', 'sf4m1']) expect(Date.parse(matches.byKey[key]!.match.scheduledStart) - Date.parse(scoring.results.sf2m1!.committedAt), key).toBeGreaterThanOrEqual(15 * 60_000);
    expect(teams('sf4m1')[1]).toEqual(stations);
    const r = await c.ref.post('/api/correction', { matchKey: 'sf2m1', values: { 's.red.allianceScore': 1, 's.blue.allianceScore': 9 }, reason: 'The scores were swapped.', confirm: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(teams('sf3m1')[1]).toEqual(stations);
    expect(lineup.lineup).toContain(lineup.backup);
    expect(teams('sf4m1')[1]).not.toContain(lineup.backup);
  });
});
