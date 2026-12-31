import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SeasonPack } from '@openarena/schemas';
import { initialState, isPracticeMatch, matchName, matchShort, newestStart } from '@openarena/domain';
import { canonicalize } from '@openarena/event-log';
import { startCore, type RunningCore } from '../src/core.js';
import { replay, stateDigestInput } from '../src/state/reduce.js';
import { buildExport } from '../src/allinone/exports-writer.js';
import { PackRegistry, BUILTIN_PACKS } from '../src/allinone/packs.js';
import { matchesSlice } from '../src/state/slices/matches.js';
import { Device } from './device.js';

/** The one admin code; every device signs in with it. */
const CODE = 'gw-admin-71x';
const TEAMS_CSV = ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n');

const EVENT_SETTINGS = {
  eventKey: 'shop-practice',
  name: 'Shop practice',
  shortName: 'Shop prac',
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
  root = mkdtempSync(join(tmpdir(), 'openarena-practice-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function boot(name: string, packs?: PackRegistry): Promise<RunningCore> {
  return startCore(
    { dataDir: join(root, name, 'data'), settingsDir: join(root, name, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'shop-practice', program: 'ftc', version: 'test' },
    { loopbackIsDesk: false, ...(packs ? { packs } : {}) },
  );
}

/** Codes, the event, all-in-one mode, and teams. No schedule is published. */
async function setUp(core: RunningCore) {
  const base = () => `http://127.0.0.1:${core.port}`;
  const admin = new Device(base);
  expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
  expect((await admin.post('/api/event/settings', { settings: EVENT_SETTINGS })).status).toBe(200);
  const fin = await admin.post('/api/wizard/finish');
  expect(fin.status, JSON.stringify(fin.body)).toBe(200);
  expect((await admin.post('/api/teams/import', { csv: TEAMS_CSV })).body.imported).toBe(8);
  const desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
  const red = new Device(base);
  expect((await red.post('/api/session/sign-in', { role: 'scorer', code: CODE })).status).toBe(200);
  return { admin, desk, red, base };
}

const sides = (red: string[], blue: string[]) => [
  { id: 'red', teams: red },
  { id: 'blue', teams: blue },
];

describe('practice matches', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  const types = () => core.log.events.map((e) => e.type);
  let redSeq = 0;

  beforeAll(async () => {
    core = await boot('main');
    d = await setUp(core);
  });
  afterAll(async () => {
    await core.close();
  }, 60_000);

  it('the domain helpers name a practice match', () => {
    expect(isPracticeMatch({ level: 'practice' })).toBe(true);
    expect(isPracticeMatch({ level: 'qualification' })).toBe(false);
    expect(matchName({ matchKey: 'pm3', level: 'practice', number: 3 })).toBe('Practice 3');
    expect(matchName({ matchKey: 'qm3', level: 'qualification', number: 3 })).toBe('Qualification 3');
    expect(matchShort({ matchKey: 'qm3', level: 'qualification', number: 3 })).toBe('Q3');
  });

  it('reports the alliance shape from the profile: 2 per side for FTC', async () => {
    const r = await d.desk.get('/api/pack');
    expect(r.body.practiceShape).toEqual({ sides: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }], teamsPerSide: 2 });
  });

  it('refuses bad requests with plain sentences and writes nothing', async () => {
    const before = core.log.lastSeq;
    const three = await d.desk.post('/api/practice/open', { sides: sides(['99901', '99902', '99903'], []) });
    expect(three.status).toBe(422);
    expect(three.body.problems).toContain('Red has 3 teams. A side holds at most 2.');
    const bad = await d.desk.post('/api/practice/open', { sides: sides(['12a'], []) });
    expect(bad.body.problems).toContain('"12a" is not a team number here. An FTC team number is 1 to 5 digits with no leading zero.');
    const dup = await d.desk.post('/api/practice/open', { sides: sides(['99901'], ['99901']) });
    expect(dup.body.problems).toContain('Team 99901 is in two slots.');
    const side = await d.desk.post('/api/practice/open', { sides: [{ id: 'green', teams: [] }] });
    expect(side.body.problems).toContain('"green" is not a side here. Use red or blue.');
    const field = await d.desk.post('/api/practice/open', { fieldId: '9', sides: [] });
    expect(field.status).toBe(422);
    expect(field.body.says).toBe('Field "9" is not in the event settings.');
    const scorer = await d.red.post('/api/practice/open', { sides: [] });
    expect(scorer.status).toBe(403);
    expect(core.log.lastSeq).toBe(before);
  });

  it('opens with no teams, then with an unlisted team, and starts with no scorer tablet', async () => {
    const empty = await d.desk.post('/api/practice/open', {});
    expect(empty.status, JSON.stringify(empty.body)).toBe(200);
    expect(empty.body.result.matchKey).toBe('pm1');
    expect(core.state().matches.onField['1']).toBe('pm1');
    // The field is busy: a second practice is refused with the practice sentence.
    const busy = await d.desk.post('/api/practice/open', { sides: [] });
    expect(busy.body.says).toBe('Practice 1 is still on Field 1. Keep it, discard it, or run it again first.');
    // Run again before it ran is refused; discard from loaded works.
    expect((await d.desk.post('/api/practice/again', { matchKey: 'pm1' })).body.says).toBe('Practice 1 has not run yet. Start it, or discard it.');
    expect((await d.desk.post('/api/practice/discard', { matchKey: 'pm1' })).status).toBe(200);
    expect(core.state().matches.byKey.pm1).toBeUndefined();
    expect(core.state().matches.onField['1']).toBeNull();

    const r = await d.desk.post('/api/practice/open', { sides: sides(['88801', ''], [' ']) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.result.matchKey).toBe('pm2');
    const scheduled = core.log.events.filter((e) => e.type === 'match.scheduled').at(-1)!;
    expect(scheduled.visibility).toBe('public');
    expect(scheduled.data).toMatchObject({ matchKey: 'pm2', level: 'practice', number: 2, fieldId: '1', sides: sides(['88801'], []) });
    const opened = core.log.events.filter((e) => e.type === 'desk.practice.opened').at(-1)!;
    expect(opened.visibility).toBe('private');
    expect(opened.data).toEqual({ matchKey: 'pm2', byRole: 'desk', unlisted: ['88801'], repeatOf: null });
    expect(types().at(-1)).toBe('match.loaded');

    const start = await d.desk.post('/api/match/start', { matchKey: 'pm2' });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    expect(types()).not.toContain('desk.match.startOverride');
    expect((await d.desk.post('/api/practice/discard', { matchKey: 'pm2' })).body.says).toBe('Practice 2 is running. End it or stop it first.');
    const entry = await d.red.post('/api/score/entry', { matchKey: 'pm2', stationId: 'red', device: 'tablet-red', seq: ++redSeq, values: {} });
    expect(entry.status, JSON.stringify(entry.body)).toBe(200);
    expect((await d.desk.post('/api/match/end', { matchKey: 'pm2' })).status).toBe(200);
    expect(core.state().matches.byKey.pm2!.state).toBe('scoring');
    const ctx = await d.red.get('/api/score/context?station=red');
    expect(ctx.body.matches[0]).toMatchObject({ matchKey: 'pm2', level: 'practice', number: 2 });
  });

  it('shows the final score with missing stations as zero, official false, and no rankings', async () => {
    expect((await d.desk.post('/api/practice/keep', { matchKey: 'pm2' })).body.says).toBe('Practice 2 has no final score yet. Show the final score first, or discard it.');
    const review = await d.desk.get('/api/review?match=pm2');
    expect(review.body.view.practice).toBe(true);
    expect(review.body.view.blockers).toEqual([]);
    const rankingsBefore = core.state().rankings;
    const c = await d.desk.post('/api/review/commit', { matchKey: 'pm2' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const final = core.log.events.filter((e) => e.type === 'score.final').at(-1)!;
    expect((final.data as { official: boolean }).official).toBe(false);
    expect(types()).not.toContain('rankings.updated');
    expect(core.state().rankings).toEqual(rankingsBefore);
    expect(core.engine.standings().rows.every((r) => r.matchesCounted === 0)).toBe(true);
    for (const name of ['results.csv', 'schedule.csv', 'bundle.json'] as const) {
      expect(buildExport(core.engine, name, () => core.log.events)!.body.split('"log"')[0]).not.toContain('pm2');
    }
  });

  it('refuses unload, replay, and correction for practice', async () => {
    expect((await d.desk.post('/api/match/unload', { matchKey: 'pm2' })).body.says).toBe('A practice match is not unloaded. Discard it instead.');
    expect((await d.desk.post('/api/match/replay', { matchKey: 'pm2' })).body.says).toBe('A practice match is not replayed. Use Run again.');
    const official = new Device(d.base);
    expect((await official.post('/api/session/sign-in', { role: 'official', code: CODE })).status).toBe(200);
    const fix = await official.post('/api/correction', { matchKey: 'pm2', values: {}, reason: 'test reason' });
    expect(fix.body.says).toBe('Practice results are not corrected. Run the match again instead.');
  });

  it('runs again from a final score: keeps it, then loads the same teams', async () => {
    const again = await d.desk.post('/api/practice/again', { matchKey: 'pm2' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.result.matchKey).toBe('pm3');
    const tail = types().slice(-5);
    expect(tail).toEqual(['match.posted', 'desk.practice.closed', 'match.scheduled', 'desk.practice.opened', 'match.loaded']);
    expect(core.log.events.filter((e) => e.type === 'desk.practice.closed').at(-1)!.data).toMatchObject({ matchKey: 'pm2', outcome: 'kept' });
    expect(core.state().matches.byKey.pm3!.match.sides).toEqual(sides(['88801'], []));
    expect(core.log.events.filter((e) => e.type === 'desk.practice.opened').at(-1)!.data).toMatchObject({ repeatOf: 'pm2' });
    expect(core.state().matches.byKey.pm2!.state).toBe('posted');
  });

  it('the desk stops a practice match without the Official, and Run again discards it', async () => {
    expect((await d.desk.post('/api/match/start', { matchKey: 'pm3' })).status).toBe(200);
    expect((await d.desk.post('/api/practice/again', { matchKey: 'pm3' })).body.says).toBe('Practice 3 is running. End it or stop it first.');
    const abort = await d.desk.post('/api/match/abort', { matchKey: 'pm3' });
    expect(abort.status, JSON.stringify(abort.body)).toBe(200);
    expect(core.state().matches.byKey.pm3!.state).toBe('aborted');
    const seqBefore = { ...core.state().scoring.stationSeq };
    const again = await d.desk.post('/api/practice/again', { matchKey: 'pm3' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.result.matchKey).toBe('pm4');
    expect(core.log.events.filter((e) => e.type === 'desk.practice.closed').at(-1)!.data).toMatchObject({ matchKey: 'pm3', outcome: 'discarded' });
    expect(core.state().matches.byKey.pm3).toBeUndefined();
    // Discard from loaded: gone from every list and screen, and the number is never reused.
    expect((await d.desk.post('/api/practice/discard', { matchKey: 'pm4' })).status).toBe(200);
    const s = core.state();
    expect(s.matches.byKey.pm4).toBeUndefined();
    expect(s.matches.order).not.toContain('pm4');
    expect(s.matches.onField['1']).toBeNull();
    expect(s.scoring.stationSeq).toEqual(seqBefore);
    expect(s.practice).toEqual({ lastNumber: 4, discarded: 3 });
    const pub = await new Device(d.base).get('/api/public-state');
    expect(Object.keys(pub.body.matches.byKey)).toEqual(['pm2']);
    expect((await d.desk.post('/api/practice/open', { sides: [] })).body.result.matchKey).toBe('pm5');
    expect((await d.desk.post('/api/practice/discard', { matchKey: 'pm5' })).status).toBe(200);
  });

  it('a non-practice key is refused by discard', async () => {
    const r = await d.desk.post('/api/practice/discard', { matchKey: 'nope' });
    expect(r.status).toBe(404);
  });

  it('saves a team list without the free-typed practice team', async () => {
    const r = await d.admin.post('/api/teams/import', { csv: TEAMS_CSV });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(core.engine.teamListProblems(['99901'])).toEqual([]);
  });

  it('the public feed carries practice closes but never the private opens or entries', async () => {
    const feed = (await (await fetch(`http://127.0.0.1:${core.port}/api/feed?afterSeq=0`)).json()) as { events: Array<{ type: string }> };
    const t = feed.events.map((e) => e.type);
    expect(t).toContain('desk.practice.closed');
    expect(t).not.toContain('desk.practice.opened');
    expect(t).not.toContain('score.scorer.committed');
  });

  it('replays to the same state, and a snapshot with no practice key still folds', () => {
    const events = [...core.log.previous, ...core.log.events];
    expect(stateDigestInput(replay(events, initialState()))).toBe(stateDigestInput(replay(events, initialState())));
    expect(canonicalize(replay(events, initialState()))).toBe(canonicalize(core.state()));
    const old = initialState() as unknown as Record<string, unknown>;
    delete old.practice;
    const from = events.map((e) => e.type).lastIndexOf('match.scheduled');
    const after = replay(events.slice(from), old as never);
    expect(after.practice.lastNumber).toBeGreaterThan(0);
  });

  it('never gives a start number out again, and a match scheduled again keeps its number', () => {
    const ev = (type: string, data: object) => ({ type, data, at: '2027-02-06T17:00:00.000Z' }) as never;
    const m = (matchKey: string, level: string) => ({ matchKey, level, number: 1, fieldId: '1', scheduledStart: '2027-02-06T09:00:00.000-08:00', sides: [] });
    const played = (s: ReturnType<typeof initialState>['matches'], key: string, level: string) =>
      [ev('match.scheduled', m(key, level)), ev('match.loaded', { matchKey: key, fieldId: '1', sides: [], isReplay: false }), ev('match.started', { matchKey: key })].reduce((x, e) => matchesSlice(x, e), s);
    const gone = matchesSlice(played(initialState().matches, 'pm1', 'practice'), ev('desk.practice.closed', { matchKey: 'pm1', outcome: 'discarded' }));
    const next = played(gone, 'qm1', 'qualification');
    expect(next.byKey.qm1!.startedSeq).toBe(2);
    expect(matchesSlice(next, ev('match.scheduled', m('qm1', 'qualification'))).byKey.qm1!.startedSeq).toBe(2);
    // A snapshot from before the counter begins at the highest number in the list.
    const { starts: _starts, ...old } = next;
    expect(played(old, 'qm2', 'qualification').starts).toEqual({ 1: 3 });
    // What a practice match ended stays ended once that match is discarded.
    expect(newestStart(gone)).toBe(1);
  });

  it('a qualification match still needs every station', async () => {
    const gen = await d.admin.post('/api/schedule/generate', { matchesPerTeam: 1, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
    expect(gen.status, JSON.stringify(gen.body)).toBe(200);
    expect((await d.admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    const start = await d.desk.post('/api/match/start', { matchKey: 'qm1' });
    expect(start.status).toBe(409);
    expect(start.body.says).toContain('A start needs every scorer station signed in.');
  });
});

describe('practice across a core restart', () => {
  it('keeps the clock: the match timer resumes and ends a practice match on time', async () => {
    const demo = BUILTIN_PACKS.find((p) => p.packId === 'demo-fictional-ftc')!;
    const quick: SeasonPack = {
      ...demo,
      periods: [
        { id: 'auto', label: 'AUTO', startSec: 0, endSec: 0.6, robotPhase: 'auto' },
        { id: 'teleop', label: 'TELEOP', startSec: 0.6, endSec: 1.5, robotPhase: 'teleop' },
      ],
    };
    const packs = new PackRegistry([quick]);
    const core = await boot('restart', packs);
    const d = await setUp(core);
    expect((await d.desk.post('/api/practice/open', { sides: sides(['99901'], []) })).status).toBe(200);
    expect((await d.desk.post('/api/match/start', { matchKey: 'pm1' })).status).toBe(200);
    await core.close();
    const again = await boot('restart', packs);
    try {
      await new Promise((r) => setTimeout(r, 1900));
      const started = Date.parse(again.log.events.find((e) => e.type === 'match.started')!.at);
      const ended = again.log.events.find((e) => e.type === 'match.ended');
      expect(ended).toBeDefined();
      expect(Math.abs(Date.parse(ended!.at) - (started + 1500))).toBeLessThan(300);
      expect(again.state().matches.byKey.pm1!.state).toBe('scoring');
    } finally {
      await again.close();
    }
  }, 30_000);
});

describe('practice beside qualification corrections', () => {
  it('a practice match run since a qualification does not ask a correction for the second confirmation', async () => {
    const core = await boot('correction');
    try {
      const d = await setUp(core);
      const gen = await d.admin.post('/api/schedule/generate', { matchesPerTeam: 1, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
      expect(gen.status, JSON.stringify(gen.body)).toBe(200);
      expect((await d.admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);
      const tablets: Record<string, Device> = { red: d.red };
      for (const st of ['blue', 'field']) {
        const t = new Device(d.base);
        expect((await t.post('/api/session/sign-in', { role: 'scorer', code: CODE })).status).toBe(200);
        tablets[st] = t;
      }
      for (const [st, t] of Object.entries(tablets)) expect((await t.post('/api/score/presence', { stationId: st })).status).toBe(200);
      const official = new Device(d.base);
      expect((await official.post('/api/session/sign-in', { role: 'official', code: CODE })).status).toBe(200);

      // qm1: played, committed, and posted.
      expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
      expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
      expect((await d.desk.post('/api/match/end', { matchKey: 'qm1' })).status).toBe(200);
      for (const st of ['red', 'blue', 'field']) {
        const r = await tablets[st]!.post('/api/score/entry', { matchKey: 'qm1', stationId: st, device: `tablet-${st}`, seq: 1, values: st === 'red' ? { 's.red.autoGears': 1 } : {}, final: true });
        expect(r.status, JSON.stringify(r.body)).toBe(200);
      }
      const commit = await official.post('/api/review/commit', { matchKey: 'qm1' });
      expect(commit.status, JSON.stringify(commit.body)).toBe(200);
      expect((await d.desk.post('/api/match/post', { matchKey: 'qm1' })).status).toBe(200);

      // A match that is only loaded has not started.
      expect((await d.desk.post('/api/match/load', { matchKey: 'qm2' })).status).toBe(200);
      const early = await official.post('/api/correction', { matchKey: 'qm1', values: { 's.red.autoGears': 2 }, reason: 'Counted one short.' });
      expect(early.status, JSON.stringify(early.body)).toBe(200);
      expect((await d.desk.post('/api/match/unload', { matchKey: 'qm2' })).status).toBe(200);

      // A practice match between quals: run and kept.
      const pm = await d.desk.post('/api/practice/open', { sides: sides(['99901'], []) });
      expect(pm.status, JSON.stringify(pm.body)).toBe(200);
      const pmKey = pm.body.result.matchKey as string;
      expect((await d.desk.post('/api/match/start', { matchKey: pmKey })).status).toBe(200);
      expect((await d.desk.post('/api/match/end', { matchKey: pmKey })).status).toBe(200);
      expect((await d.desk.post('/api/review/commit', { matchKey: pmKey })).status).toBe(200);
      expect((await d.desk.post('/api/practice/keep', { matchKey: pmKey })).status).toBe(200);
      expect(core.state().matches.byKey[pmKey]!.state).not.toBe('scheduled');

      // Practice never affects rankings, so the correction applies with no second confirmation.
      const fix = await official.post('/api/correction', { matchKey: 'qm1', values: { 's.red.autoGears': 3 }, reason: 'Video showed a third red gear.' });
      expect(fix.status, JSON.stringify(fix.body)).toBe(200);
      const corrected = core.log.events.filter((e) => e.type === 'score.corrected').at(-1)!;
      expect((corrected.data as { secondConfirmation: boolean }).secondConfirmation).toBe(false);
    } finally {
      await core.close();
    }
  }, 30_000);
});
