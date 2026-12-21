/**
 * Alliance selection and playoffs through the real API: the demo scrimmage
 * plays every qualification, the desk runs selection and publishes the
 * bracket, and playoff matches run on the ordinary match commands until one
 * alliance wins. Stop All stays ungated, a correction cannot flip a winner the
 * bracket already followed, and the log replays to the same state.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AnyEnvelope } from '@openarena/event-log';
import { bracketView, initialState, matchName, selectionView } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { DEMO_EVENT_KEY, runDemo, type DemoCodes } from '../src/demo.js';
import { replay, stateDigestInput } from '../src/state/reduce.js';
import { playoffsSlice } from '../src/state/slices/playoffs.js';
import { Device } from './device.js';

const SURFACES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'surfaces');
const CODES: DemoCodes = { admin: 'po-admin-k7q', desk: 'po-desk-m4r', official: 'po-ref-p2w', scorer: 'po-scr-t9v' };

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

async function crew(core: RunningCore, codes: { desk: string; official: string; scorer: string }): Promise<Crew> {
  const base = () => `http://127.0.0.1:${core.port}`;
  const desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code: codes.desk })).status).toBe(200);
  const ref = new Device(base);
  expect((await ref.post('/api/session/sign-in', { role: 'official', code: codes.official })).status).toBe(200);
  const tablets = new Map<string, Device>();
  for (const st of core.engine.stations()) {
    const t = new Device(base);
    expect((await t.post('/api/session/sign-in', { role: 'scorer', code: codes.scorer })).status).toBe(200);
    tablets.set(st.stationId, t);
  }
  return { desk, ref, tablets, seq: 0 };
}

/** Plays a match to a forced outcome: equal counts on both sides give a tie. Returns the commit reply. */
async function play(core: RunningCore, c: Crew, matchKey: string, outcome: 'red' | 'blue' | 'tie', field: string): Promise<{ status: number; body: any }> {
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
  const committed = await c.ref.post('/api/review/commit', { matchKey });
  expect(committed.status, JSON.stringify(committed.body)).toBe(200);
  expect((await c.desk.post('/api/match/post', { matchKey })).status).toBe(200);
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
    await runDemo(core, { codes: CODES, playMatches: Number.MAX_SAFE_INTEGER, startAt: '2027-03-06T09:00:00.000-08:00', timeZone: 'America/Los_Angeles', seed: 'playoffs' });
    c = await crew(core, CODES);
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
    expect((await c.desk.post('/api/session/sign-in', { role: 'official', code: CODES.official })).status).toBe(200);
    expect((await c.desk.post('/api/match/unload', { matchKey: 'sf4m1' })).status).toBe(200);
    const reload = await c.desk.post('/api/match/load', { matchKey: 'sf4m1' });
    expect(reload.body.says).toContain('It is a replay, so scorer entries start fresh.');
    expect(core.state().matches.byKey.sf4m1!.isReplay).toBe(true);
    expect((await c.desk.post('/api/match/unload', { matchKey: 'sf4m1' })).status).toBe(200);
    expect(core.state().playoffs.bracket.advanced.map((a) => a.seriesId)).toEqual(['M1', 'M2', 'M3']);
    await play(core, c, 'sf4m1', 'red', 'teleopGears');

    await play(core, c, 'sf5m1', 'blue', 'teleopGears');
    // Finals are first to 2 wins: one win is not the playoffs.
    const first = await play(core, c, 'f1m1', 'red', 'teleopGears');
    expect(first.body.says).toContain('Final 2 is scheduled.');
    expect(first.body.says).not.toContain('wins the playoffs');
    const final = await play(core, c, 'f2m1', 'red', 'teleopGears');
    expect(final.body.says).toContain('Alliance 1 wins the playoffs.');
    const view = bracketView(core.state())!;
    expect(view.champion).toBe(1);
    expect(view.series.find((s) => s.seriesId === 'F3')!.status).toBe('notNeeded');
    expect(core.state().matches.byKey.f3m1).toBeUndefined();
    expect(core.log.events.filter((e) => e.type === 'rankings.updated').length).toBe(rankings);
  }, 60_000);

  it('refuses a correction that flips a playoff winner, and takes one that keeps it', async () => {
    const flip = await c.ref.post('/api/correction', { matchKey: 'sf1m1', values: { 's.blue.teleopGears': 30 }, reason: 'Recount of blue gears.', confirm: true });
    expect(flip.status).toBe(409);
    expect(flip.body.says).toBe('This correction changes who won Playoff match 1. The bracket has already moved, so OpenArena cannot apply it. Note the correct score on the match record and tell the event lead.');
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

describe('FRC alliances of three, with a backup team', () => {
  const FRC = { admin: 'po-frc-admin-71x', desk: 'po-frc-desk-k3', official: 'po-frc-ref-q8', scorer: 'po-frc-scr-5t' };
  let core: RunningCore;
  let c: Crew;

  beforeAll(async () => {
    core = await startCore(
      { dataDir: join(root, 'frc', 'data'), settingsDir: join(root, 'frc', 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'frc-playoff-scrim', program: 'ftc', version: 'test' },
      { loopbackIsDesk: false },
    );
    const admin = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await admin.post('/api/wizard/admin-code', { code: FRC.admin, confirm: FRC.admin })).status).toBe(200);
    for (const role of ['desk', 'official', 'scorer'] as const) await admin.post('/api/codes/set', { role, code: FRC[role], confirm: FRC[role], adminCode: FRC.admin });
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
    c = await crew(core, FRC);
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
    expect((await c.desk.post('/api/match/load', { matchKey: 'sf2m1' })).status).toBe(200);
    const busy = await c.desk.post('/api/playoffs/backup', { alliance: 2, replaced, backup: pool });
    expect(busy.status).toBe(409);
    expect(busy.body.says).toBe('Alliance 2 is on the field. Call in the backup before its next match is loaded.');
    expect((await c.desk.post('/api/match/unload', { matchKey: 'sf2m1' })).status).toBe(200);
    const mark = core.log.lastSeq;
    const ok = await c.desk.post('/api/playoffs/backup', { alliance: 2, replaced, backup: pool });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.says).toBe(`Team ${pool} replaces team ${replaced} on alliance 2 for the rest of the playoffs.`);
    const events = since(core, mark);
    expect(events.map((e) => e.type)).toEqual(['alliances.final', 'match.scheduled']);
    expect((events[0]!.data as { backup: unknown }).backup).toEqual({ alliance: 2, replaced, backup: pool });
    const red = core.state().matches.byKey.sf2m1!.match.sides[0]!.teams;
    expect(red).toContain(pool);
    expect(red).not.toContain(replaced);
    const twice = await c.desk.post('/api/playoffs/backup', { alliance: 2, replaced: red[0], backup: pool });
    expect(twice.body.says).toBe('Alliance 2 has already called in a backup.');
  });
});
