import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initialState, withdrawnTeams, type OpenArenaState, type ScheduleSlice } from '@openarena/domain';
import { canonicalize, type AnyEnvelope } from '@openarena/event-log';
import { startCore, type RunningCore } from '../src/core.js';
import { replay } from '../src/state/reduce.js';
import { scheduleSlice } from '../src/state/slices/schedule.js';
import { Engine } from '../src/allinone/engine.js';
import { PackRegistry } from '../src/allinone/packs.js';
import { Device } from './device.js';

/** The one admin code; every device signs in with it. */
const CODE = 'gw-admin-71x';
const TEAMS_CSV = ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n');
const LATE_CSV = ['number,displayName', '99909,Shop Late Team', '99910,Shop Late Team 2'].join('\n');

/** What the first-run wizard saves for a fictional shop scrimmage. */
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

async function setCodes(admin: Device): Promise<void> {
  const first = await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE });
  expect(first.status, JSON.stringify(first.body)).toBe(200);
}

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'openarena-edit-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

async function boot(name: string, eventKey = 'shop-scrimmage'): Promise<RunningCore> {
  return startCore(
    { dataDir: join(root, name, 'data'), settingsDir: join(root, name, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey, program: 'ftc', version: 'test' },
    { loopbackIsDesk: false },
  );
}

/** Codes, the event, all-in-one mode, and 8 teams. Publishes a schedule unless told not to. */
async function setUp(core: RunningCore, publish = true) {
  const base = () => `http://127.0.0.1:${core.port}`;
  const admin = new Device(base);
  await setCodes(admin);
  expect((await admin.post('/api/event/settings', { settings: EVENT_SETTINGS })).status).toBe(200);
  expect((await admin.post('/api/wizard/finish')).status).toBe(200);
  expect((await admin.post('/api/teams/import', { csv: TEAMS_CSV })).body.imported).toBe(8);
  if (publish) {
    const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: 3, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 20000 });
    expect(gen.status).toBe(200);
    expect((await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);
  }
  const desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
  const ref = new Device(base);
  expect((await ref.post('/api/session/sign-in', { role: 'official', code: CODE })).status).toBe(200);
  const tablets = Object.fromEntries(
    await Promise.all(
      ['red', 'blue', 'field'].map(async (st) => {
        const t = new Device(base);
        expect((await t.post('/api/session/sign-in', { role: 'scorer', code: CODE })).status).toBe(200);
        return [st, t] as const;
      }),
    ),
  ) as Record<'red' | 'blue' | 'field', Device>;
  return { admin, desk, ref, tablets, base };
}

/** The log without live score ticks, which another lane appends from a timer. */
const logged = (core: RunningCore): AnyEnvelope[] => core.log.events.filter((e) => e.type !== 'score.realtime');
const qual = (s: OpenArenaState) => s.matches.order.map((k) => s.matches.byKey[k]!).filter((r) => r.match.level === 'qualification');
const teamsOf = (s: OpenArenaState, key: string) => s.matches.byKey[key]!.match.sides.flatMap((x) => x.teams);

describe('changing a published schedule', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  let noShowTeam = '';
  beforeAll(async () => {
    core = await boot('edit');
    d = await setUp(core);
    // Teams can still be added after publishing.
    expect((await d.admin.post('/api/teams/import', { csv: LATE_CSV })).body.imported).toBe(2);
  }, 60_000);
  afterAll(async () => {
    await core.close();
  });

  it('needs the admin session and a reason', async () => {
    const desk = await d.desk.post('/api/schedule/edit', { kind: 'swap', matchKey: 'qm1', team: teamsOf(core.state(), 'qm1')[0], replacement: '99909', reason: 'Shop test swap' });
    expect(desk.status).toBe(403);
    const none = await d.admin.post('/api/schedule/edit', { kind: 'swap', matchKey: 'qm1', team: teamsOf(core.state(), 'qm1')[0], replacement: '99909' });
    expect(none.status).toBe(422);
    expect(none.body.says).toMatch(/^Give a reason\./);
  });

  it('swaps a team in a scheduled match, logs who and why, and keeps the reason off the public feed', async () => {
    const before = core.state().matches.byKey.qm1!.match.sides;
    const out = before[0]!.teams[0]!;
    const r = await d.admin.post('/api/schedule/edit', { kind: 'swap', matchKey: 'qm1', team: out, replacement: '99909', reason: 'Shop test swap' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.says).toMatch(new RegExp(`^Qualification 1: 99909 plays in place of ${out}\\.`));
    const s = core.state();
    expect(s.matches.byKey.qm1!.match.sides[0]!.teams).toEqual(['99909', before[0]!.teams[1]]);
    expect(s.matches.byKey.qm1!.match.sides[1]).toEqual(before[1]);
    expect(s.matches.byKey.qm1!.state).toBe('scheduled');
    const [scheduled, edited] = logged(core).slice(-2);
    expect(scheduled).toMatchObject({ type: 'match.scheduled', visibility: 'public', matchKey: 'qm1' });
    expect(edited).toMatchObject({ type: 'desk.schedule.edited', visibility: 'private', by: 'admin' });
    expect(edited!.data).toMatchObject({ kind: 'swap', team: out, replacement: '99909', reason: 'Shop test swap', byRole: 'admin', matchKeys: ['qm1'] });
    expect((edited!.data as { changes: Array<{ before: unknown; after: unknown }> }).changes[0]).toEqual({ matchKey: 'qm1', before, after: s.matches.byKey.qm1!.match.sides });
    expect(s.schedule.edits).toHaveLength(1);

    const pub = await new Device(d.base).get('/api/public-state');
    expect(pub.body.matches.byKey.qm1.match.sides[0].teams).toContain('99909');
    expect(pub.text).not.toContain('Shop test swap');
    const feed = await new Device(d.base).get('/api/feed?afterSeq=0');
    expect(feed.text).not.toContain('Shop test swap');
    expect((feed.body.events as Array<{ type: string }>).some((e) => e.type === 'desk.schedule.edited')).toBe(false);
  });

  it('refuses a swap on a loaded match, but marks a no-show there and keeps it loaded', async () => {
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    const red = core.state().matches.byKey.qm1!.match.sides[0]!.teams;
    const swap = await d.admin.post('/api/schedule/edit', { kind: 'swap', matchKey: 'qm1', team: red[1], replacement: '99910', reason: 'Shop test swap' });
    expect(swap.status).toBe(409);
    expect(swap.body.says).toBe('Qualification 1 is loaded on the field. Unload it first, then change its teams.');
    noShowTeam = red[1]!;
    const ns = await d.admin.post('/api/schedule/edit', { kind: 'noShow', matchKey: 'qm1', team: noShowTeam, counts: 'zero', reason: 'Robot not here' });
    expect(ns.status, JSON.stringify(ns.body)).toBe(200);
    expect(ns.body.says).toContain(`${noShowTeam} is a no-show.`);
    const rec = core.state().matches.byKey.qm1!;
    expect(rec.state).toBe('loaded');
    expect(rec.match.sides[0]!.noShows).toEqual([{ team: noShowTeam, counts: 'zero' }]);
    expect(core.state().matches.onField['1']).toBe('qm1');
  });

  it('commits the zero no-show as a disqualified loss, and tells the head referee', async () => {
    for (const [st, t] of Object.entries(d.tablets)) expect((await t.post('/api/score/presence', { stationId: st })).status).toBe(200);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
    expect((await d.desk.post('/api/match/end', { matchKey: 'qm1' })).status).toBe(200);
    const values = { red: { 's.red.autoGears': 2 }, blue: { 's.blue.teleopGears': 3 }, field: { 'f.planterOwner.0': 'red', 'f.planterGears.0': 4 } } as const;
    for (const st of ['red', 'blue', 'field'] as const) {
      const r = await d.tablets[st].post('/api/score/entry', { matchKey: 'qm1', stationId: st, device: `tablet-${st}`, seq: 1, values: values[st], final: true });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const review = await d.ref.get('/api/review?match=qm1');
    expect(review.body.view.noShows).toEqual([{ side: 'red', team: noShowTeam, counts: 'zero' }]);
    const c = await d.ref.post('/api/review/commit', { matchKey: 'qm1' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body.says).toContain(`Team ${noShowTeam} is a no-show and counts as a zero.`);
    const final = logged(core).find((e) => e.type === 'score.final')!;
    expect((final.data as { pack: { dq: Record<string, string[]> } }).pack.dq.red).toContain(noShowTeam);
    const rankings = logged(core).filter((e) => e.type === 'rankings.updated').at(-1)!;
    const row = (rankings.data as { rows: Array<{ team: string; pack: { matchesCounted: number; rankingScore: number }; record: { losses: number } }> }).rows.find((x) => x.team === noShowTeam)!;
    expect(row.pack).toMatchObject({ matchesCounted: 1, rankingScore: 0 });
    expect(row.record.losses).toBe(1);
    expect((await d.desk.post('/api/match/post', { matchKey: 'qm1' })).status).toBe(200);
  });

  it('lets the Official correct a mistaken zero no-show away', async () => {
    const noShows = async () => (await d.admin.get('/api/export/schedule.csv')).text.split(/\r?\n/).find((l) => l.startsWith('qm1,'))!.split(',').at(-5);
    expect(await noShows()).toBe(noShowTeam);
    const r = await d.ref.post('/api/correction', { matchKey: 'qm1', dq: [], reason: 'The robot was there after all.' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(core.state().scoring.results.qm1!.sides.flatMap((x) => x.disqualified)).toEqual([]);
    expect(await noShows()).toBe('');
    expect((await d.ref.get('/api/review?match=qm1')).body.view.noShows).toEqual([]);
    // It was there, so a disqualification after that is for a card, also once another correction follows.
    for (const more of [{ dq: [noShowTeam] }, { values: { 's.red.teleopGears': 9 } }]) {
      const again = await d.ref.post('/api/correction', { matchKey: 'qm1', ...more, reason: 'Red card.' });
      expect(again.status, JSON.stringify(again.body)).toBe(200);
      expect(core.state().scoring.results.qm1!.sides.flatMap((x) => x.disqualified)).toEqual([noShowTeam]);
      expect(await noShows()).toBe('');
      expect((await d.ref.get('/api/review?match=qm1')).body.view.noShows).toEqual([]);
    }
  });

  it('previews a withdrawal without writing, withdraws, and puts a late team in those places', async () => {
    const s0 = core.state();
    const team = ['99901', '99902', '99903', '99904', '99905', '99906', '99907', '99908'].find((t) => !teamsOf(s0, 'qm1').includes(t) && t !== noShowTeam)!;
    const remaining = qual(s0).filter((r) => r.state === 'scheduled' && teamsOf(s0, r.match.matchKey).includes(team)).map((r) => r.match);
    expect(remaining.length).toBeGreaterThan(0);
    const lastSeq = core.state().meta.lastSeq;
    const dry = await d.admin.post('/api/schedule/edit', { kind: 'withdraw', team, dryRun: true });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    expect(dry.body.says).toContain('Nothing has changed yet.');
    expect(dry.body.result).toMatchObject({ dryRun: true, matchKeys: remaining.map((m) => m.matchKey) });
    expect(core.state().meta.lastSeq).toBe(lastSeq);

    const w = await d.admin.post('/api/schedule/edit', { kind: 'withdraw', team, reason: 'Left early' });
    expect(w.status, JSON.stringify(w.body)).toBe(200);
    for (const m of remaining) {
      const sides = core.state().matches.byKey[m.matchKey]!.match.sides;
      expect(sides.flatMap((x) => x.noShows ?? [])).toEqual([{ team, counts: 'notCounted' }]);
    }

    // The late team takes those places in order, with at least one match between its own.
    const expected: string[] = [];
    let last = -99;
    for (const m of remaining) {
      if (expected.length >= 3 || m.number - last <= 1) continue;
      expected.push(m.matchKey);
      last = m.number;
    }
    const late = await d.admin.post('/api/schedule/edit', { kind: 'lateTeam', team: '99910', reason: 'Arrived late' });
    expect(late.status, JSON.stringify(late.body)).toBe(200);
    expect(late.body.result.matchKeys).toEqual(expected);
    for (const key of expected) {
      expect(late.body.says).toContain(`Qualification ${core.state().matches.byKey[key]!.match.number} in place of ${team}`);
      expect(teamsOf(core.state(), key)).toContain('99910');
      expect(teamsOf(core.state(), key)).not.toContain(team);
    }
    expect(core.state().schedule.edits!.map((e) => e.kind)).toEqual(['swap', 'noShow', 'withdraw', 'lateTeam']);
  });

  it('keeps in the log what a withdrawal took, so a put back restores a no-show', async () => {
    const match = qual(core.state()).find((r) => r.state === 'scheduled' && !r.match.sides.some((s) => s.noShows))!.match;
    const team = match.sides[0]!.teams[0]!;
    const edit = async (body: Record<string, unknown>) => {
      const r = await d.admin.post('/api/schedule/edit', { team, reason: 'Shop test put back', ...body });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.says as string;
    };
    await edit({ kind: 'noShow', matchKey: match.matchKey, counts: 'zero' });
    const marked = core.state().matches.byKey[match.matchKey]!.match.sides;
    await edit({ kind: 'withdraw' });
    expect(core.state().matches.byKey[match.matchKey]!.match.sides[0]!.noShows).toEqual([{ team, counts: 'notCounted' }]);
    expect(await edit({ kind: 'putBack' })).toContain(`is a no-show in Qualification ${match.number} again`);
    expect(core.state().matches.byKey[match.matchKey]!.match.sides).toEqual(marked);
    await edit({ kind: 'clearNoShow', matchKey: match.matchKey });
  });

  it('ranks a team added after a result at once, and writes nothing when the teams are the same', async () => {
    const ranked = () => core.state().rankings.standings!.rows.map((r) => r.team);
    const before = ranked();
    expect(before).toContain('99910');
    expect((await d.admin.post('/api/teams/import', { csv: 'number,displayName\n99911,Shop Late Team 3' })).status).toBe(200);
    expect(ranked().sort()).toEqual([...before, '99911'].sort());
    expect(core.state().rankings.standings!.asOfMatch).toBe('qm1');
    const writes = () => core.log.events.filter((e) => e.type === 'rankings.updated').length;
    const n = writes();
    expect((await d.admin.post('/api/teams/import', { csv: 'number,displayName\n99911,Shop Late Team Three' })).status).toBe(200);
    expect(writes()).toBe(n);
  });

  it('exports every change with its reason, and marks changed matches in schedule.csv', async () => {
    const changes = await d.admin.get('/api/export/schedule-changes.csv');
    expect(changes.status).toBe(200);
    for (const word of ['Team swapped', 'No-show', 'Team withdrawn', 'Late team added', 'Shop test swap', 'Robot not here', 'Left early', 'Arrived late']) expect(changes.text).toContain(word);
    const schedule = await d.admin.get('/api/export/schedule.csv');
    expect(schedule.text).toMatch(/surrogates,noShows,changed,localDate,localTime,timeZone\r?\n/);
    expect(schedule.text).toMatch(/^qm1,.*,yes,\d{4}-\d{2}-\d{2},\d{2}:\d{2},[^,]+\r?$/m);
    const bundle = await d.admin.get('/api/export/bundle.json');
    expect(bundle.body.scheduleChanges).toHaveLength(8);
  });

  it('replays to the same state from the log', () => {
    const rebuilt = replay([...core.log.previous, ...core.log.events], initialState());
    expect(canonicalize(rebuilt)).toBe(canonicalize(core.state()));
  });

  it('refuses once alliance selection has started', () => {
    const engine = new Engine({
      append: () => {
        throw new Error('Nothing may be written.');
      },
      state: () => ({ ...core.state(), playoffs: { selection: { status: 'open' } } }) as unknown as OpenArenaState,
      now: () => new Date(),
      packs: new PackRegistry(),
      program: 'ftc',
      eventKey: 'shop-scrimmage',
    });
    const team = teamsOf(core.state(), 'qm6')[0]!;
    const r = engine.editSchedule({ roles: ['admin'] }, { kind: 'noShow', matchKey: 'qm6', team, reason: 'Robot not here' });
    expect(r).toMatchObject({ ok: false, status: 409, says: 'Alliance selection has started, so the qualification schedule stays.' });
  });
});

describe('a schedule change before anything is published', () => {
  it('refuses until a qualification schedule is published', async () => {
    const core = await boot('unpublished');
    try {
      const d = await setUp(core, false);
      const r = await d.admin.post('/api/schedule/edit', { kind: 'withdraw', team: '99901', reason: 'Left early' });
      expect(r.status).toBe(409);
      expect(r.body.says).toBe('Publish a qualification schedule first.');
    } finally {
      await core.close();
    }
  }, 60_000);
});

describe('a schedule change in an FRC event', () => {
  it('keeps 3 teams a side', async () => {
    const core = await boot('frc', 'frc-shop-scrimmage');
    try {
      const base = () => `http://127.0.0.1:${core.port}`;
      const admin = new Device(base);
      await setCodes(admin);
      const settings = { ...EVENT_SETTINGS, eventKey: 'frc-shop-scrimmage', name: 'FRC shop scrimmage', shortName: 'FRC scrim', programId: 'frc', seasonPackId: 'frc-2026-alliance-score' };
      expect((await admin.post('/api/event/settings', { settings })).status).toBe(200);
      expect((await admin.post('/api/wizard/finish')).status).toBe(200);
      const csv = ['number,displayName', ...Array.from({ length: 7 }, (_, i) => `${25500 + i},Fixture Team ${i + 1}`)].join('\n');
      expect((await admin.post('/api/teams/import', { csv })).body.imported).toBe(7);
      const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: 4, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 5000 });
      expect(gen.status, JSON.stringify(gen.body)).toBe(200);
      expect((await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);
      const s = core.state();
      const key = s.matches.order[0]!;
      const inMatch = teamsOf(s, key);
      const free = s.teams.order.find((t) => !inMatch.includes(t))!;
      const r = await admin.post('/api/schedule/edit', { kind: 'swap', matchKey: key, team: inMatch[4], replacement: free, reason: 'Shop test swap' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const sides = core.state().matches.byKey[key]!.match.sides;
      expect(sides.map((x) => x.teams.length)).toEqual([3, 3]);
      expect(sides[1]!.teams[1]).toBe(free);
    } finally {
      await core.close();
    }
  }, 60_000);
});

it('keeps a withdrawn team withdrawn when a withdrawal names it but gives it no place (L24)', () => {
  const edit = (seq: number, team: string, replacement: string | null, before: string[]) =>
    ({ type: 'desk.schedule.edited', seq, at: '', data: { kind: 'withdraw', team, replacement, matchKeys: ['qm1'], changes: [{ matchKey: 'qm1', before: [{ id: 'red', teams: before }], after: [] }], reason: 'Fixture', byRole: 'admin' } }) as unknown as AnyEnvelope;
  const empty = { drafts: {}, publishedLevels: [] } as unknown as ScheduleSlice;
  // 99902 withdraws, then 99901 withdraws and names it, in a match 99902 is already in.
  const slice = [edit(1, '99902', null, ['99901', '99902']), edit(2, '99901', '99902', ['99901', '99902'])].reduce(scheduleSlice, empty);
  expect(withdrawnTeams(slice.edits).sort()).toEqual(['99901', '99902']);
});
