/**
 * Playoffs by the official manuals, through the real API: an FRC tie decided
 * by Table 10-3, tied finals and overtime, a team that takes no part in the
 * playoffs, and a bracket an earlier version published.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bracketView, initialState, matchName, selectionView } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { DEMO_EVENT_KEY, runDemo } from '../src/demo.js';
import { replay, stateDigestInput } from '../src/state/reduce.js';
import { Device } from './device.js';
import { everyoneHere } from './roll-call.js';

const CODE = 'pr-admin-k7q';

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'openarena-playoff-rules-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

interface Crew {
  desk: Device;
  ref: Device;
  tablets: Map<string, Device>;
  seq: number;
}

async function crew(core: RunningCore): Promise<Crew> {
  const signIn = async (role: string) => {
    const d = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await d.post('/api/session/sign-in', { role, code: CODE })).status).toBe(200);
    return d;
  };
  const tablets = new Map<string, Device>();
  for (const st of core.engine.stations()) tablets.set(st.stationId, await signIn('scorer'));
  return { desk: await signIn('desk'), ref: await signIn('official'), tablets, seq: 0 };
}

/** Runs a match to its final entries, with these values from each station. */
async function toReview(core: RunningCore, c: Crew, matchKey: string, values: Record<string, Record<string, unknown>>): Promise<void> {
  const loaded = await c.desk.post('/api/match/load', { matchKey });
  expect(loaded.status, JSON.stringify(loaded.body)).toBe(200);
  for (const [stationId, t] of c.tablets) expect((await t.post('/api/score/presence', { stationId })).status).toBe(200);
  expect((await c.desk.post('/api/match/start', { matchKey })).status).toBe(200);
  expect((await c.desk.post('/api/match/end', { matchKey })).status).toBe(200);
  c.seq += 1;
  for (const st of core.engine.stations()) {
    const r = await c.tablets.get(st.stationId)!.post('/api/score/entry', { matchKey, stationId: st.stationId, device: `pr-${st.stationId}`, seq: c.seq, values: values[st.stationId] ?? {}, final: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
}

/** Commits and posts a match. Returns what the head referee was told. */
async function commit(c: Crew, matchKey: string): Promise<string> {
  const r = await c.ref.post('/api/review/commit', { matchKey });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect((await c.desk.post('/api/match/post', { matchKey })).status).toBe(200);
  return r.body.says as string;
}

const demoCore = async (name: string): Promise<RunningCore> => {
  const core = await startCore(
    { dataDir: join(root, name, 'event'), settingsDir: join(root, name, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: DEMO_EVENT_KEY, program: 'ftc', version: 'test' },
    { loopbackIsDesk: false },
  );
  return core;
};

const playDemo = (core: RunningCore) => runDemo(core, { adminCode: CODE, playMatches: Number.MAX_SAFE_INTEGER, startAt: '2027-03-06T09:00:00.000-08:00', timeZone: 'America/Los_Angeles', seed: 'playoffs' });

/** Each open pick goes to the best team that is not a captain, or the last captain. */
async function pickAll(core: RunningCore, c: Crew): Promise<void> {
  for (let guard = 0; guard < 40; guard += 1) {
    const view = selectionView(core.state().playoffs)!;
    if (!view.onClock || view.complete || view.stuck) return;
    const captains = view.alliances.map((a) => a.captain);
    const team = view.available.find((t) => !captains.includes(t))!;
    const r = await c.desk.post('/api/playoffs/selection/answer', { alliance: view.onClock.alliance, team, response: 'accepted' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
}

describe('FRC playoff ties by the manual', () => {
  let core: RunningCore;
  let c: Crew;
  const open = () => core.state().matches.order.find((k) => core.state().playoffs.bracket.matchSeries[k] && core.state().matches.byKey[k]!.state === 'scheduled');
  const fuel = (red: number, blue: number, auto = { red: 0, blue: 0 }) => ({
    red: { 's.red.teleopFuel': red, 's.red.autoFuel': auto.red },
    blue: { 's.blue.teleopFuel': blue, 's.blue.autoFuel': auto.blue },
  });

  beforeAll(async () => {
    core = await startCore(
      { dataDir: join(root, 'frc', 'data'), settingsDir: join(root, 'frc', 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'frc-tie-scrim', program: 'ftc', version: 'test' },
      { loopbackIsDesk: false },
    );
    const admin = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
    const settings = {
      eventKey: 'frc-tie-scrim',
      name: 'FRC tie scrimmage',
      shortName: 'FRC ties',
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
    };
    expect((await admin.post('/api/event/settings', { settings })).status).toBe(200);
    expect((await admin.post('/api/wizard/finish')).status).toBe(200);
    const csv = ['number,displayName', ...Array.from({ length: 13 }, (_, i) => `${25501 + i},Fixture Team ${i + 1}`)].join('\n');
    expect((await admin.post('/api/teams/import', { csv })).status).toBe(200);
    const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: 4, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
    expect((await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);
    c = await crew(core);
    for (const key of [...core.state().matches.order]) {
      const rows = core.state().rankings.standings?.rows ?? [];
      if (rows.length === 13 && rows.every((r) => r.matchesCounted > 0)) break;
      await toReview(core, c, key, fuel(20, 10));
      await commit(c, key);
    }
    await everyoneHere(c.desk, () => core.state());
    expect((await c.desk.post('/api/playoffs/selection/start', { confirmOpenMatches: true })).status).toBe(200);
    await pickAll(core, c);
    expect((await c.desk.post('/api/playoffs/selection/finish')).status).toBe(200);
    expect((await c.desk.post('/api/playoffs/bracket/publish')).status).toBe(200);
  }, 60_000);

  afterAll(async () => {
    await core.close();
  });

  it('decides a tie on major foul points before the commit is made, and says so everywhere (Table 10-3)', async () => {
    // Red scores 30. Blue scores 15 and gets 15 from red's major foul.
    await toReview(core, c, 'sf1m1', fuel(30, 15));
    expect((await c.ref.post('/api/review/start', { matchKey: 'sf1m1' })).status).toBeLessThan(500);
    const fouls = await c.ref.post('/api/review/adjust', { matchKey: 'sf1m1', values: { 's.red.majorFouls': 1 }, reason: 'Major foul on red.' });
    expect(fouls.status, JSON.stringify(fouls.body)).toBe(200);
    expect((await c.ref.get('/api/review')).body.view.tiebreak).toEqual({ winner: 'blue', criterion: 'major foul points' });
    const says = await commit(c, 'sf1m1');
    expect(says).toContain('Blue wins on major foul points.');
    expect(says).toContain('Alliance 4 wins Playoff match 1.');
    expect(says).not.toContain('replayed');

    const outcome = { winner: 'blue', tie: false, reason: 'tiebreak', criterion: 'major foul points' };
    expect(core.state().scoring.results.sf1m1!.outcome).toEqual(outcome);
    expect(core.state().scoring.results.sf1m1!.result).toEqual({ winner: null, tie: true });
    expect(core.state().matches.byKey.sf1m2).toBeUndefined();
    const pub = await new Device(() => `http://127.0.0.1:${core.port}`).get('/api/public-state');
    expect(pub.body.results.sf1m1.outcome).toEqual(outcome);
    const text = async (name: string) => (await c.desk.get(`/api/export/${name}`)).text;
    const rows = (await text('results.csv')).split(/\r?\n/).map((l) => l.split(','));
    const head = rows.find((x) => x[0] === 'match')!;
    const row = rows.find((x) => x[0] === 'sf1m1')!;
    expect([row[head.indexOf('winner')], row[head.indexOf('tie')], row[head.indexOf('decidedBy')]]).toEqual(['blue', 'no', 'tiebreak: major foul points']);
    expect(await text('playoffs.csv')).toContain('(Blue wins on major foul points)');
  });

  it('takes a correction after a tiebreak, and moves the bracket when it changes the winner', async () => {
    const flip = await c.ref.post('/api/correction', { matchKey: 'sf1m1', values: { 's.red.majorFouls': 0 }, reason: 'The foul was not a major foul.', confirm: true });
    expect(flip.status, JSON.stringify(flip.body)).toBe(200);
    expect(flip.body.says).toBe('Score corrected. Alliance 1 wins Playoff match 1.');
    const again = await c.ref.post('/api/correction', { matchKey: 'sf1m1', values: { 's.red.majorFouls': 1 }, reason: 'It was a major foul.', confirm: true });
    expect(again.body.says).toBe('Score corrected. Alliance 4 wins Playoff match 1.');
    const keep = await c.ref.post('/api/correction', { matchKey: 'sf1m1', values: { 's.blue.teleopFuel': 16 }, reason: 'Recount of blue fuel.', confirm: true });
    expect(keep.status, JSON.stringify(keep.body)).toBe(200);
    // Blue now wins on the score, so no tiebreaker decided it.
    expect(core.state().scoring.results.sf1m1!.outcome).toBeUndefined();
    const back = await c.ref.post('/api/correction', { matchKey: 'sf1m1', values: { 's.blue.teleopFuel': 15 }, reason: 'The first count was right.', confirm: true });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(core.state().scoring.results.sf1m1!.outcome).toMatchObject({ winner: 'blue', reason: 'tiebreak', criterion: 'major foul points' });
  });

  it('decides on auto fuel next, and replays only when every criterion is level', async () => {
    await toReview(core, c, 'sf2m1', fuel(20, 10, { red: 5, blue: 15 }));
    expect(await commit(c, 'sf2m1')).toContain('Blue wins on auto fuel points.');
    await toReview(core, c, 'sf3m1', fuel(20, 20));
    expect(await commit(c, 'sf3m1')).toContain('Tie. Playoff match 3 is replayed.');
    expect(core.state().matches.byKey.sf3m2).toBeDefined();
  });

  it('takes a correction that keeps a tie an earlier version already replayed', async () => {
    // Beta 7 wrote no outcome for this tie, though blue has more auto fuel, and scheduled the replay.
    const append = core.log.queue.bind(core.log);
    core.log.queue = ((input: Parameters<typeof append>[0]) => {
      if (input.type !== 'score.final') return append(input);
      const { outcome: _outcome, ...data } = input.data as unknown as Record<string, unknown>;
      return append({ ...input, data } as never);
    }) as typeof core.log.queue;
    await toReview(core, c, 'sf4m1', fuel(20, 10, { red: 5, blue: 15 }));
    await commit(c, 'sf4m1');
    core.log.queue = append as typeof core.log.queue;
    expect(core.state().matches.byKey.sf4m2).toBeDefined();

    const both = await c.ref.post('/api/correction', { matchKey: 'sf4m1', values: { 's.red.minorFouls': 1, 's.blue.minorFouls': 1 }, reason: 'One minor foul each was missed.', confirm: true });
    expect(both.status, JSON.stringify(both.body)).toBe(200);
    expect(core.state().scoring.results.sf4m1!.outcome).toBeUndefined();
    expect(core.state().scoring.results.sf4m1!.result).toEqual({ winner: null, tie: true });
    const breaks = await c.ref.post('/api/correction', { matchKey: 'sf4m1', values: { 's.blue.teleopFuel': 11 }, reason: 'Recount of blue fuel.', confirm: true });
    expect(breaks.status, JSON.stringify(breaks.body)).toBe(200);
    expect(breaks.body.says).toContain('Playoff match 4 (tie replay) is not needed, so it is off the schedule.');
    // Match 3 was level on every tiebreaker, so breaking that decides it.
    const level = await c.ref.post('/api/correction', { matchKey: 'sf3m1', values: { 's.blue.teleopFuel': 15, 's.blue.autoFuel': 5 }, reason: 'Some of the blue fuel was in auto.', confirm: true });
    expect(level.status, JSON.stringify(level.body)).toBe(200);
    expect(core.state().scoring.results.sf3m1!.outcome).toMatchObject({ reason: 'tiebreak' });
    expect(core.state().matches.byKey.sf3m2).toBeUndefined();
  });

  it('lets a tied final stand, then plays overtime, where a tie is decided (10.6.2.2)', async () => {
    for (let key = open(); key && !key.startsWith('f'); key = open()) {
      await toReview(core, c, key, fuel(20, 10));
      await commit(c, key);
    }
    // Final 1 is level on points, and blue has more auto fuel: it still stays a tie.
    await toReview(core, c, 'f1m1', fuel(20, 10, { red: 5, blue: 15 }));
    expect((await c.ref.get('/api/review')).body.view.tiebreak).toBeNull();
    expect(await commit(c, 'f1m1')).toContain('Final 2 is scheduled.');
    expect(core.state().scoring.results.f1m1!.outcome).toBeUndefined();
    expect(core.state().matches.byKey.f1m2).toBeUndefined();
    await toReview(core, c, 'f2m1', fuel(20, 10));
    await commit(c, 'f2m1');
    await toReview(core, c, 'f3m1', fuel(10, 20));
    expect(await commit(c, 'f3m1')).toContain('Overtime 1 is scheduled.');
    expect(matchName(core.state().matches.byKey.f4m1!.match)).toBe('Overtime 1');
    await toReview(core, c, 'f4m1', fuel(20, 10, { red: 5, blue: 15 }));
    const says = await commit(c, 'f4m1');
    expect(says).toContain('Blue wins on auto fuel points.');
    expect(says).toContain('wins the playoffs.');
    expect(open()).toBeUndefined();
    expect(bracketView(core.state())!.series.find((s) => s.seriesId === 'F1')!.status).toBe('tied');
  });

  it('replays the log to the same state', () => {
    expect(stateDigestInput(replay([...core.log.previous, ...core.log.events, ...core.log.waiting], initialState()))).toBe(stateDigestInput(core.state()));
  });
});

describe('the bracket size', () => {
  it('leaves out a team that never came and was then withdrawn (FTC 13.7.2)', async () => {
    const core = await startCore(
      { dataDir: join(root, 'size', 'data'), settingsDir: join(root, 'size', 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'ftc-size-scrim', program: 'ftc', version: 'test' },
      { loopbackIsDesk: false },
    );
    try {
      const admin = new Device(() => `http://127.0.0.1:${core.port}`);
      expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
      const settings = {
        eventKey: 'ftc-size-scrim',
        name: 'FTC size scrimmage',
        shortName: 'FTC size',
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
      const set = await admin.post('/api/event/settings', { settings });
      expect(set.status, JSON.stringify(set.body)).toBe(200);
      expect((await admin.post('/api/wizard/finish')).status).toBe(200);
      const csv = ['number,displayName', ...Array.from({ length: 11 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n');
      expect((await admin.post('/api/teams/import', { csv })).status).toBe(200);
      const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: 4, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
      const pub = await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true });
      expect(pub.status, JSON.stringify(pub.body)).toBe(200);
      const c = await crew(core);
      const keys = [...core.state().matches.order];
      const first = keys.find((k) => core.state().matches.byKey[k]!.match.sides.some((s) => s.teams.includes('99911')))!;
      const edit = async (body: Record<string, unknown>) => {
        const r = await admin.post('/api/schedule/edit', body);
        expect(r.status, JSON.stringify(r.body)).toBe(200);
      };
      await edit({ kind: 'noShow', matchKey: first, team: '99911', counts: 'zero', reason: 'Robot not here' });
      const gears = { red: { 's.red.teleopGears': 6 }, blue: { 's.blue.teleopGears': 2 }, field: { 'f.planterOwner.0': 'none', 'f.planterGears.0': 0 } };
      for (const key of keys) {
        await toReview(core, c, key, gears);
        await commit(c, key);
        if (key === first) await edit({ kind: 'withdraw', team: '99911', reason: 'Never came' });
      }
      expect(core.state().rankings.standings!.rows.find((r) => r.team === '99911')!.matchesCounted).toBe(1);
      await everyoneHere(c.desk, () => core.state());
    expect((await c.desk.post('/api/playoffs/selection/start', {})).body.says).toBe('Alliance selection started with 2 alliances.');
    } finally {
      await core.close();
    }
  }, 60_000);
});

describe('teams not taking part in the playoffs', () => {
  let core: RunningCore;
  let c: Crew;
  let seeds: string[];
  const mark = (team: string, takingPart: boolean) => c.desk.post('/api/playoffs/selection/taking-part', { team, takingPart, ...(takingPart ? {} : { confirm: true }) });
  const captains = () => selectionView(core.state().playoffs)!.alliances.map((a) => a.captain);

  beforeAll(async () => {
    core = await demoCore('absent');
    await playDemo(core);
    c = await crew(core);
    seeds = core.state().rankings.standings!.rows.map((r) => r.team);
  }, 120_000);
  afterAll(async () => {
    await core.close();
  });

  it('is for the desk only, and says which team', async () => {
    expect((await c.tablets.get('red')!.post('/api/playoffs/selection/taking-part', { team: seeds[0], takingPart: false })).status).toBe(403);
    expect((await c.desk.post('/api/playoffs/selection/taking-part', { team: seeds[0] })).status).toBe(422);
    expect((await mark('1', false)).status).toBe(409);
  });

  it('says the real least number of teams, and to bring one back, when too few take part', async () => {
    for (const t of seeds.slice(1)) expect((await mark(t, false)).status).toBe(200);
    const r = await c.desk.post('/api/playoffs/selection/start', {});
    expect(r.status).toBe(409);
    expect(r.body.says).toBe("1 ranked team is too few for this season's playoffs. The smallest playoff needs 2. Bring back a team that is marked not taking part, or run the event without playoffs.");
    for (const t of seeds.slice(1)) expect((await mark(t, true)).status).toBe(200);
  });

  it('leaves an absent captain out, moves the lower captains up, and keeps the bracket size and the ranks', async () => {
    const standings = JSON.stringify(core.state().rankings.standings);
    const r = await mark(seeds[1]!, false);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.says).toBe(`Team ${seeds[1]} is not taking part in the playoffs. Its results and rank stay.`);
    // Twelve teams played, so there are still 4 alliances (FTC manual Table 13-2).
    await everyoneHere(c.desk, () => core.state());
    expect((await c.desk.post('/api/playoffs/selection/start', {})).body.says).toBe('Alliance selection started with 4 alliances.');
    expect(captains()).toEqual([seeds[0], seeds[2], seeds[3], seeds[4]]);
    // It can come late, but then it is last in line for captain: nobody already seated moves down.
    expect((await mark(seeds[1]!, true)).status).toBe(200);
    expect(captains()).toEqual([seeds[0], seeds[2], seeds[3], seeds[4]]);
    expect((await mark(seeds[1]!, false)).status).toBe(200);
    expect(JSON.stringify(core.state().rankings.standings)).toBe(standings);
  });

  it('takes a captain out during selection, and refuses once its alliance has chosen', async () => {
    const pick = await c.desk.post('/api/playoffs/selection/answer', { alliance: 1, team: seeds[11], response: 'accepted' });
    expect(pick.status, JSON.stringify(pick.body)).toBe(200);
    expect((await mark(seeds[2]!, false)).status).toBe(200);
    expect(captains()).toEqual([seeds[0], seeds[3], seeds[4], seeds[5]]);
    const chose = await mark(seeds[0]!, false);
    expect(chose.status).toBe(409);
    expect(chose.body.says).toContain('Alliance 1 has already chosen, so its captain stays.');
    expect((await c.desk.post('/api/playoffs/selection/answer', { alliance: 2, team: seeds[1], response: 'accepted' })).body.says).toBe(`Team ${seeds[1]} is not taking part in the playoffs.`);
    expect((await c.desk.post('/api/playoffs/selection/finish')).status).toBe(409);
  });

  it('plays on with an incomplete alliance when no team is left to pick (13.7.1)', async () => {
    for (const t of [seeds[8]!, seeds[9]!, seeds[10]!]) expect((await mark(t, false)).status).toBe(200);
    await pickAll(core, c);
    const view = selectionView(core.state().playoffs)!;
    expect(view.stuck).toBe(true);
    expect((await c.desk.post('/api/playoffs/selection/finish')).status).toBe(200);
    expect((await mark(seeds[8]!, true)).body.says).toBe('The alliances are set. Reopen alliance selection first.');
    expect((await c.desk.post('/api/playoffs/bracket/publish')).status).toBe(200);
    expect(core.state().matches.byKey.sf1m1!.match.sides.map((s) => s.teams.length)).toEqual([2, 1]);
    await toReview(core, c, 'sf1m1', { red: { 's.red.teleopGears': 2 }, blue: { 's.blue.teleopGears': 6 }, field: { 'f.planterOwner.0': 'none', 'f.planterGears.0': 0 } });
    expect(await commit(c, 'sf1m1')).toContain('Alliance 4 wins Playoff match 1.');
    expect(stateDigestInput(replay([...core.log.previous, ...core.log.events, ...core.log.waiting], initialState()))).toBe(stateDigestInput(core.state()));
  });
});

describe('a double elimination bracket an earlier version published', () => {
  it('opens in play, ends at the second loss, and takes the extra final off the schedule', async () => {
    let core = await demoCore('old');
    await playDemo(core);
    let c = await crew(core);
    await everyoneHere(c.desk, () => core.state());
    expect((await c.desk.post('/api/playoffs/selection/start', { allianceCount: 4 })).status).toBe(200);
    await pickAll(core, c);
    expect((await c.desk.post('/api/playoffs/selection/finish')).status).toBe(200);
    // Beta 7 wrote no finals rule, and three finals played to two wins.
    const append = core.log.queue.bind(core.log);
    core.log.queue = ((input: Parameters<typeof append>[0]) => {
      if (input.type !== 'playoff.bracket.published') return append(input);
      const { finals: _finals, ...data } = input.data as unknown as { finals?: unknown; matches: Array<{ id: string; ifNeeded?: boolean }> };
      const f1 = data.matches.find((m) => m.id === 'F1')!;
      const matches = [...data.matches.filter((m) => m.id !== 'F2'), { ...f1, id: 'F2', label: 'Final 2' }, { ...f1, id: 'F3', label: 'Final 3', ifNeeded: true }];
      return append({ ...input, data: { ...data, matches } } as never);
    }) as typeof core.log.queue;
    expect((await c.desk.post('/api/playoffs/bracket/publish')).status).toBe(200);
    core.log.queue = append as typeof core.log.queue;
    expect(core.state().playoffs.bracket.format!.finals).toEqual({ endsWhen: 'secondLoss' });
    const gears = { red: { 's.red.teleopGears': 6 }, blue: { 's.blue.teleopGears': 2 }, field: { 'f.planterOwner.0': 'none', 'f.planterGears.0': 0 } };
    for (const key of ['sf1m1', 'sf2m1', 'sf3m1', 'sf4m1', 'sf5m1', 'f1m1']) {
      await toReview(core, c, key, gears);
      await commit(c, key);
    }
    // Beta 7 then scheduled Final 2 at once.
    const f1 = core.log.events.find((e) => e.type === 'match.scheduled' && e.matchKey === 'f1m1')!;
    core.append({ program: f1.program, eventKey: f1.eventKey, source: f1.source, visibility: f1.visibility, confidence: f1.confidence, by: 'official', type: 'match.scheduled', matchKey: 'f2m1', data: { ...(f1.data as unknown as Record<string, unknown>), matchKey: 'f2m1', set: 2, seriesId: 'F2' } } as never);
    await core.close();

    core = await demoCore('old');
    try {
      c = await crew(core);
      expect(core.state().matches.byKey.f2m1!.state).toBe('scheduled');
      expect(bracketView(core.state())!.champion).toBe(1);
      const r = await c.desk.post('/api/playoffs/bracket/publish');
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.says).toBe('Final 2 is not needed, so it is off the schedule.');
      expect(core.state().matches.byKey.f2m1).toBeUndefined();
      expect(core.state().matches.order).not.toContain('f2m1');
      expect(bracketView(core.state())!.champion).toBe(1);
      expect((await c.desk.post('/api/playoffs/bracket/publish')).status).toBe(409);
      expect(stateDigestInput(replay([...core.log.previous, ...core.log.events, ...core.log.waiting], initialState()))).toBe(stateDigestInput(core.state()));
    } finally {
      await core.close();
    }
  }, 60_000);
});
