/**
 * A game nothing in the code knows, from setup to the champion: proof that a
 * new season goes in as one file. Points and ranking points are worked out by hand here.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bracketView, crewSetupProblems, initialState, selectionView, startingCrew } from '@openarena/domain';
import { validatePack } from '@openarena/schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startCore, type RunningCore } from '../src/core.js';
import { BUILTIN } from '../src/packs.js';
import { replay, stateDigestInput } from '../src/state/reduce.js';
import { Device } from './device.js';
import pack from './made-up-game.js';
import { everyoneHere } from './roll-call.js';

vi.mock('@openarena/schemas/data/packs/frc-2026-alliance-score.json', async () => ({ default: (await import('./made-up-game.js')).default }));

const CODE = 'gw-admin-71x';
let root: string;
let core: RunningCore;
let admin: Device;
let desk: Device;
let ref: Device;
const tablets = new Map<string, Device>();
let seq = 0;
const ok = async (d: Device, path: string, body: unknown = {}) => {
  const r = await d.post(path, body);
  expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(200);
  return r.body;
};
const record = (k: string) => core.state().matches.byKey[k]!;
const teamsOf = (k: string, side: string) => record(k).match.sides.find((s) => s.id === side)!.teams;

/** `values` by station, as the scorer page sends them; `fouls` from the head referee. */
async function play(k: string, values: Record<string, Record<string, unknown>>, fouls: Record<string, number> = {}): Promise<void> {
  await ok(desk, '/api/match/load', { matchKey: k });
  for (const [stationId, t] of tablets) await ok(t, '/api/score/presence', { stationId });
  await ok(desk, '/api/match/start', { matchKey: k });
  await ok(desk, '/api/match/end', { matchKey: k });
  seq += 1;
  for (const [stationId, t] of tablets) await ok(t, '/api/score/entry', { matchKey: k, stationId, device: `t-${stationId}`, seq, values: values[stationId] ?? {}, final: true });
  if (Object.keys(fouls).length) await ok(ref, '/api/review/adjust', { matchKey: k, values: fouls, reason: 'Fouls' });
  await ok(ref, '/api/review/commit', { matchKey: k });
  await ok(desk, '/api/match/post', { matchKey: k });
}
const sideOf = (k: string, id: string) => core.state().scoring.results[k]!.sides.find((s) => s.id === id)!;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'openarena-made-up-'));
  core = await startCore(
    { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'harbor', program: 'ftc', version: 'test' },
    { loopbackIsDesk: false },
  );
  const device = () => new Device(() => `http://127.0.0.1:${core.port}`);
  admin = device();
  await ok(admin, '/api/wizard/admin-code', { code: CODE, confirm: CODE });
  await ok(admin, '/api/event/settings', {
    settings: {
      eventKey: 'harbor', name: 'Harbor test', shortName: 'Harbor', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'frc', seasonPackId: 'frc-made-up', eventTier: 'standard',
      fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }],
    },
  });
  await ok(admin, '/api/wizard/finish');
  await ok(admin, '/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: 6 }, (_, i) => `${25501 + i},Fixture Team ${i + 1}`)].join('\n') });
  const draft = await ok(admin, '/api/schedule/generate', { matchesPerTeam: 2, minGapMatches: 0, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 200 });
  await ok(admin, '/api/schedule/publish', { draftId: draft.result.draftId, acceptFailedChecks: true });
  const signIn = async (role: string) => {
    const d = device();
    await ok(d, '/api/session/sign-in', { role, code: CODE });
    return d;
  };
  desk = await signIn('desk');
  ref = await signIn('official');
  for (const s of core.engine.stations()) tablets.set(s.stationId, await signIn('scorer'));
}, 60_000);
afterAll(async () => {
  await core?.close();
  rmSync(root, { recursive: true, force: true });
});

describe('a game nobody wrote code for', () => {
  it('is a valid pack, and setup offers it', async () => {
    expect(BUILTIN.refused).toEqual([]);
    expect((await admin.get('/api/desk')).body.packs).toContainEqual(expect.objectContaining({ packId: 'frc-made-up', programId: 'frc', rankedBy: 'rankingPoints' }));
  });

  it('scores a match, its fouls, and every ranking point by the file alone', async () => {
    const [k] = core.state().matches.order as [string];
    const left = Object.fromEntries(teamsOf(k, 'red').map((_t, i) => [`r.red.red${i + 1}.undocked`, true]));
    await play(
      k,
      {
        red: { ...left, 'r.red.red2.flagUp': true, 's.red.earlyCrates': 2, 's.red.crates': 20, 's.red.tideCrates': 3, 's.red.pier2': 1, 's.red.pier3': 1 },
        blue: { 'r.blue.blue1.undocked': true, 's.blue.earlyCrates': 5, 's.blue.crates': 4, 's.blue.pier1': 3 },
        field: { 'f.buoy.0': 'blue', 'f.buoy.1': 'none' },
      },
      { 's.red.minorFouls': 2, 's.blue.majorFouls': 1 },
    );
    // Red: left 12, flag 9, crates 12 + 60 + 21, pier 7 + 13, a major foul by blue 10.
    expect(sideOf(k, 'red')).toMatchObject({ score: 144, rankingPoints: { win: 2, earlyBird: 1, fullHold: 2, allAshore: 1 } });
    // Blue: left 4, crates 30 + 12, pier 6, a buoy 11, two minor fouls by red 8. 5 early crates, but only one robot left.
    expect(sideOf(k, 'blue')).toMatchObject({ score: 71, rankingPoints: {} });
  });

  it('gives the screens its own words, and cards that add up to the score', async () => {
    const [k] = core.state().matches.order as [string];
    const season = (await desk.get('/api/public-season')).body.pack;
    expect(season.cards.map((c: { label: string }) => c.label)).toEqual(['LEAVE', 'CRATES', 'PIER', 'BUOYS', 'FOUL PTS']);
    expect(season.pieces).toMatchObject({ label: 'CRATES', fields: ['earlyCrates', 'crates', 'tideCrates'] });
    expect(season.rpGoals.map((g: { need: number; label: string }) => `${g.need} ${g.label}`)).toEqual(['1 EARLY CRATES', '25 CRATES', '16 PIER PTS']);
    const red = (await desk.get('/api/public-state')).body.results[k].sides[0];
    expect(red.cardPoints).toEqual([21, 93, 20, 0, 10]);
  });

  it('ranks by its own points, then runs the playoffs to a champion', async () => {
    const [, second] = core.state().matches.order as [string, string];
    await play(second, { red: { 's.red.crates': 1 }, blue: { 's.blue.crates': 1 } });
    expect(sideOf(second, 'red').rankingPoints).toEqual({ tie: 1 });
    const rows = core.engine.standings().rows;
    expect(rows[0]!.rankingScore).toBe(3.5);
    await everyoneHere(desk, () => core.state());
    await ok(desk, '/api/playoffs/selection/start', { allianceCount: 2 });
    for (let view = selectionView(core.state().playoffs)!; view.onClock; view = selectionView(core.state().playoffs)!) {
      await ok(desk, '/api/playoffs/selection/answer', { alliance: view.onClock.alliance, team: view.available[0], response: 'accepted' });
    }
    await ok(desk, '/api/playoffs/selection/finish');
    await ok(desk, '/api/playoffs/bracket/publish');
    for (let n = 0; n < 2; n += 1) {
      const next = core.state().matches.order.find((k) => core.state().playoffs.bracket.matchSeries[k] && record(k).state === 'scheduled')!;
      await play(next, { red: { 's.red.tideCrates': 2 } });
    }
    expect(bracketView(core.state())!.champion).toBe(1);
    expect(stateDigestInput(replay([...core.log.previous, ...core.log.events, ...core.log.waiting], initialState()))).toBe(stateDigestInput(core.state()));
  }, 60_000);

  it('leaves no value without a tablet in a full crew', () => {
    const setup = startingCrew('frc', pack, ['1']);
    expect(crewSetupProblems(setup, { programId: 'frc', pack, sideIds: ['red', 'blue'], fieldIds: ['1'] })).toEqual([]);
    // The referee tablets draw the climb boxes of 2026 only, so the scorers have everything.
    expect(setup.fields[0]!.places.flatMap((p) => p.boxes)).toEqual([]);
    expect(setup.fields[0]!.scorers[0]!.boxes).toEqual(expect.arrayContaining(['undocked', 'flagUp', 'crates', 'buoy']));
  });

  it('says what is wrong with a file that does not fit together', () => {
    const wrong = structuredClone(pack) as any;
    wrong.screenWords.pieces.tag = 'boats';
    wrong.screenWords.cards.pier.icon = 'ship';
    wrong.ranking.rankingPointRules[2].also[0].aggregate = 'left';
    wrong.foulRules[1].code = 'H7';
    wrong.scoringSchema.fields[2].maxRobots = 2;
    expect(validatePack(wrong).map((p) => p.path).sort()).toEqual(['foulRules[1].code', 'ranking.rankingPointRules[2].also[0].aggregate', 'scoringSchema.fields[2].maxRobots', 'screenWords.cards.pier.icon', 'screenWords.pieces.tag']);
  });

  it('names the foul fields that a file lacks', () => {
    const wrong = structuredClone(pack) as any;
    wrong.scoringSchema.fields.find((f: { id: string }) => f.id === 'minorFouls').id = 'minors';
    expect(validatePack(wrong)).toEqual([expect.objectContaining({ path: 'scoringSchema.fields', message: expect.stringContaining('Missing: minorFouls.') })]);
  });

  it('refuses fouls that give no points to the other alliance', () => {
    const wrong = structuredClone(pack) as any;
    const foul = (id: string) => wrong.scoringSchema.fields.find((f: { id: string }) => f.id === id);
    foul('minorFouls').credit = { to: 'self' };
    foul('majorFouls').points = 0;
    expect(validatePack(wrong).map((p) => p.path)).toEqual(['scoringSchema.fields.minorFouls', 'scoringSchema.fields.majorFouls']);
  });
});
