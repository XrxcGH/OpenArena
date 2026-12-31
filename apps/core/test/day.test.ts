/** The day plan through the real API: questions to a published schedule, a late day, and the playoffs after lunch. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dayFacts, firstDayPlan, runDay, setFunCount, setPlayoffs, solveDay, type DayPlan } from '@openarena/domain';
import { canonicalize } from '@openarena/event-log';
import { plannedPace, seasonOf } from '../src/allinone/day.js';
import { startCore, type RunningCore } from '../src/core.js';
import { DEMO_EVENT_KEY, runDemo } from '../src/demo.js';
import { replay } from '../src/state/reduce.js';
import { Device } from './device.js';
import { everyoneHere } from './roll-call.js';

const CODE = 'day-admin-k7q';
const TZ = 'America/Los_Angeles';
const csv = (n: number) => ['number,displayName', ...Array.from({ length: n }, (_, i) => `${25501 + i},Fixture Team ${i + 1}`)].join('\n');
let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'openarena-day-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const start = (name: string, eventKey: string, program: 'frc' | 'ftc', now: () => Date) =>
  startCore({ dataDir: join(root, name, 'data'), settingsDir: join(root, name, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey, program, version: 'test' }, { loopbackIsDesk: false, now });
const same = (core: RunningCore) => expect(canonicalize(replay(core.log.events).schedule)).toBe(canonicalize(core.state().schedule));

describe('from the plan to the schedule and through a late day', () => {
  let core: RunningCore;
  let admin: Device;
  let desk: Device;
  let clock = new Date('2027-03-13T07:30:00-08:00');
  const day = () => core.state().schedule.day!;
  const matches = () => core.state().matches.order.map((k) => core.state().matches.byKey[k]!);
  const save = (plan: unknown, rev: number, who = desk) => who.post('/api/day/save', { plan, rev, change: 'A change' });

  beforeAll(async () => {
    core = await start('frc', 'day-scrimmage', 'frc', () => clock);
    const base = () => `http://127.0.0.1:${core.port}`;
    [admin, desk] = [new Device(base), new Device(base)];
    expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
    const settings = { eventKey: 'day-scrimmage', name: 'Day scrimmage', shortName: 'Day scrim', startDate: '2027-03-13', endDate: '2027-03-13', timeZone: TZ, programId: 'frc', seasonPackId: 'frc-2026-rebuilt', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] };
    const set = await admin.post('/api/event/settings', { settings });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect((await admin.post('/api/wizard/finish')).status).toBe(200);
    expect((await admin.post('/api/teams/import', { csv: csv(24) })).status).toBe(200);
    expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
  }, 60_000);
  afterAll(() => core.close());

  const plan = (): DayPlan => {
    const s = seasonOf(core.engine)!;
    const p = firstDayPlan(s, { startDate: '2027-03-13', endDate: '2027-03-13', teams: 24 });
    return setFunCount({ ...p, funInLunch: false }, s, 'robots', 2);
  };

  it('saves only a plan that holds, and never over a newer one', async () => {
    expect((await new Device(() => `http://127.0.0.1:${core.port}`).post('/api/day/save', { plan: plan(), rev: 0 })).status).toBe(401);
    expect((await desk.post('/api/day/schedule')).status).toBe(403);
    expect((await save({ ...plan(), teams: 'many' }, 0)).status).toBe(422);
    expect((await save(plan(), 0)).status).toBe(200);
    expect(day().rev).toBe(1);
    const other = await save({ ...plan(), teams: 30 }, 0);
    expect([other.status, other.body.says]).toEqual([409, 'The plan was changed in another window. Look at it and make your change again.']);
    // The plan stays off the public state.
    expect(JSON.stringify((await desk.get('/api/public-state')).body)).not.toContain('crewLunchMin');
  });

  it('makes the schedule the plan promised, and publishes it only while it is current', async () => {
    expect((await save({ ...plan(), teams: 30 }, 1)).status).toBe(200);
    const wrong = await admin.post('/api/day/schedule');
    expect(wrong.body.says).toBe('The plan is for 30 teams and the team list has 24. Set the plan to 24 teams first.');
    expect((await save(plan(), 2)).status).toBe(200);
    expect((await admin.post('/api/day/publish', { rev: 3 })).body.says).toBe('The schedule is old. Make it again.');
    const made = await admin.post('/api/day/schedule');
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const solved = solveDay(day().plan, seasonOf(core.engine)!);
    const draft = core.state().schedule.drafts[day().draftId!]!;
    expect(draft.matches.map((m) => Date.parse(m.scheduledStart))).toEqual(solved.starts);
    expect(draft.fit!.matchesPerTeam).toBe(solved.each);
    // A change after it makes it old. Undo by saving the plan before.
    expect((await save({ ...plan(), awards: [] }, 3)).status).toBe(200);
    expect(day().draftId).toBeUndefined();
    expect(day().previous).toEqual(plan());
    expect((await admin.post('/api/day/publish', { rev: 4 })).status).toBe(409);
    expect((await save(plan(), 4)).status).toBe(200);
    expect((await admin.post('/api/day/schedule')).status).toBe(200);
    const done = await admin.post('/api/day/publish', { rev: 5, acceptFailedChecks: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(matches()).toHaveLength(solved.matches);
    same(core);
  }, 60_000);

  it('tells the desk the fun matches that are still to come, and nobody else', async () => {
    const { planned } = (await desk.get('/api/fun')).body;
    expect(planned.reduce((n: number, p: { count: number }) => n + p.count, 0)).toBe(2);
    expect(planned[0]).toMatchObject({ title: 'Mentor matches' });
    expect(planned[0].from).toBeGreaterThan(clock.getTime());
    expect(planned[0].to).toBeGreaterThan(planned[0].from);
    const shown = (await desk.get('/api/public-state')).body;
    expect(JSON.stringify(shown)).not.toContain('Mentor matches');
    // The desk works out the next times with the same breaks as the screens.
    const { breaks } = (await desk.get('/api/state')).body;
    expect(breaks.length).toBeGreaterThan(0);
    expect(breaks).toEqual(shown.screens.crowd.breaks);
  });

  it('after publishing the numbers of the schedule stay, and a finished block too', async () => {
    expect((await save({ ...plan(), cycleSec: 500 }, 5)).body.says).toContain('The schedule is published.');
    const lunch = { ...plan(), blocks: plan().blocks.map((b) => (b.kind === 'lunch' ? { ...b, min: 90 } : b)) };
    clock = new Date('2027-03-13T12:20:00-08:00');
    // Nothing was played, so lunch really began at noon.
    expect((await save(lunch, 5)).body.says).toContain('has started. It can no longer change.');
  });

  it('a late day gives later times in one line, keeps every match, and never an earlier time', async () => {
    const given = matches().map((m) => m.match.scheduledStart);
    clock = new Date(Date.parse(given[0]!) + 40 * 60_000);
    expect((await desk.post('/api/day/times', { rev: 4, way: 'fun' })).status).toBe(409);
    expect((await desk.post('/api/day/times', { rev: 5, way: 'nope' })).status).toBe(409);
    const before = core.log.lastSeq;
    const r = await desk.post('/api/day/times', { rev: 5, way: 'fun' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(core.log.events.filter((e) => e.seq > before).map((e) => e.type)).toEqual(['desk.day.saved', 'desk.day.times']);
    const now = matches().map((m) => m.match.scheduledStart);
    expect(now).toHaveLength(given.length);
    expect(now.every((t, i) => Date.parse(t) >= Date.parse(given[i]!))).toBe(true);
    expect(Date.parse(now[0]!)).toBe(clock.getTime());
    expect(day().plan.blocks.reduce((n, b) => n + (b.fun?.count ?? 0), 0)).toBeLessThan(2);
    expect((await desk.get('/api/public-state')).body.matches.byKey[matches()[0]!.match.matchKey].match.scheduledStart).toBe(now[0]);
    expect(day().rev).toBe(6);
    same(core);
  });

  it('new times without a change to the plan get a higher plan number, because it is printed', async () => {
    const saved = day().plan;
    clock = new Date(clock.getTime() + 20 * 60_000);
    const before = core.log.lastSeq;
    const r = await desk.post('/api/day/times', { rev: 6, way: 'plan' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(core.log.events.filter((e) => e.seq > before).map((e) => e.type)).toEqual(['desk.day.times']);
    expect([r.body.day.rev, day().rev, day().plan]).toEqual([7, 7, saved]);
    same(core);
  });

  it('takes a playoff break that was changed on the Event page', async () => {
    const { formatId, breaks } = day().plan.playoffs!;
    const id = Object.keys(breaks)[0]!;
    const rev = day().rev;
    const set = (value: number) => admin.post('/api/event/rules', { changes: [{ key: `playoffs.break.${formatId}.${id}`, value }] });
    expect((await set(25)).status).toBe(200);
    expect(day()).toMatchObject({ rev: rev + 1, change: 'Playoff break', plan: { playoffs: { breaks: { ...breaks, [id]: 25 } } } });
    expect((await set(breaks[id]!)).status).toBe(200);
    expect(day().plan.playoffs!.breaks).toEqual(breaks);
    same(core);
  });

  it('starts a break with one press, makes it longer, and ends it, with every given time as it was', async () => {
    const given = matches().map((m) => m.match.scheduledStart);
    const press = (body: object) => desk.post('/api/day/break', body);
    const shown = async () => (await desk.get('/api/public-state')).body.screens.break;
    expect(await shown()).toBeUndefined();
    expect((await press({ action: 'end' })).body.says).toBe('NO BREAK IS ON');
    expect((await press({ action: 'start', min: 0 })).status).toBe(400);
    const { rev } = day();
    const r = await press({ action: 'start', min: 10 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(day().rev).toBe(rev + 1);
    const on = await shown();
    expect(on).toMatchObject({ kind: 'break', title: 'Break' });
    expect(on.to - on.from).toBe(10 * 60_000);
    expect((await press({ action: 'start', min: 10 })).body.says).toBe('BREAK IS ON ALREADY');
    clock = new Date(clock.getTime() + 5 * 60_000);
    expect((await press({ action: 'more', min: 5 })).status).toBe(200);
    expect((await shown()).to).toBe(on.to + 5 * 60_000);
    expect((await press({ action: 'more', min: 7 })).status).toBe(400);
    expect((await press({ action: 'end' })).status).toBe(200);
    expect(await shown()).toBeUndefined();
    // One that ends in its first minute is gone at once too.
    expect((await press({ action: 'start', min: 10 })).status).toBe(200);
    expect((await press({ action: 'end' })).status).toBe(200);
    expect(await shown()).toBeUndefined();
    expect(matches().map((m) => m.match.scheduledStart)).toEqual(given);
    same(core);
  });
});

describe('a fun match of the plan on the screens', () => {
  let core: RunningCore;
  let desk: Device;
  let clock = new Date('2027-03-13T07:30:00-08:00');

  beforeAll(async () => {
    core = await start('fun-near', 'fun-scrimmage', 'frc', () => clock);
    const base = () => `http://127.0.0.1:${core.port}`;
    const admin = new Device(base);
    desk = new Device(base);
    expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
    const settings = { eventKey: 'fun-scrimmage', name: 'Fun scrimmage', shortName: 'Fun scrim', startDate: '2027-03-13', endDate: '2027-03-13', timeZone: TZ, programId: 'frc', seasonPackId: 'frc-2026-rebuilt', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] };
    expect((await admin.post('/api/event/settings', { settings })).status).toBe(200);
    expect((await admin.post('/api/wizard/finish')).status).toBe(200);
    expect((await admin.post('/api/teams/import', { csv: csv(24) })).status).toBe(200);
    expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
    // One fun match at a time of its own, early in the day.
    const s = seasonOf(core.engine)!;
    const made = setFunCount({ ...firstDayPlan(s, { startDate: '2027-03-13', endDate: '2027-03-13', teams: 24 }), funInLunch: false }, s, 'robots', 1);
    const plan: DayPlan = { ...made, blocks: made.blocks.map((b) => (b.fun ? { ...b, place: { at: 'time', day: 0, time: '10:30' } } : b)) };
    expect((await desk.post('/api/day/save', { plan, rev: 0, change: 'First' })).status).toBe(200);
    expect((await admin.post('/api/day/schedule')).status).toBe(200);
    const done = await admin.post('/api/day/publish', { rev: 1, acceptFailedChecks: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
  }, 60_000);
  afterAll(() => core.close());

  it('is told from an hour before until it is over, while a format is on, and never with a team', async () => {
    const shown = async () => (await desk.get('/api/public-state')).body.screens.fun;
    const format = async (on: boolean) => expect((await desk.post('/api/event/crowd', { change: { fun: { mentor: on } } })).status).toBe(200);
    const [{ title, from, to }] = (await desk.get('/api/fun')).body.planned;
    expect((await desk.post('/api/fun/lends', { team: String(core.state().teams.order[0]), lends: true })).status).toBe(200);
    await format(true);
    clock = new Date(from - 61 * 60_000);
    expect(await shown()).toBeUndefined();
    expect(JSON.stringify((await desk.get('/api/public-state')).body)).not.toContain(title);
    clock = new Date(from - 60 * 60_000);
    expect(await shown()).toEqual({ title, from, to });
    await format(false);
    expect(await shown()).toBeUndefined();
    await format(true);
    clock = new Date(to - 1000);
    expect(await shown()).toMatchObject({ title });
    // Nothing was played, so the day moves: the block is over only when the plan says so.
    const now = (await desk.get('/api/fun')).body.planned[0];
    clock = new Date(now.to + 8 * 3_600_000);
    expect((await shown()) ?? null).toEqual(null);
  });
});

describe.each([['frc', 'frc-2026-rebuilt'], ['ftc', 'ftc-2026-27-biobuzz']] as const)('a break of one press on two fields, %s', (program, seasonPackId) => {
  let core: RunningCore;
  let clock: Date;
  let name = '';
  const base = () => `http://127.0.0.1:${core.port}`;
  const [admin, desk, official] = [new Device(base), new Device(base), new Device(base)];
  const later = (sec: number) => (clock = new Date(clock.getTime() + sec * 1000));
  const good = (r: { status: number; body: any }) => {
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  const signIn = async () => {
    for (const [who, role] of [[admin, 'admin'], [desk, 'desk'], [official, 'desk'], [official, 'official']] as const) good(await who.post('/api/session/sign-in', { role, code: CODE }));
  };
  const again = async () => {
    await core.close();
    core = await start(name, 'press-scrimmage', program, () => clock);
    await signIn();
  };
  const run = () => {
    const r = runDay(core.state().schedule.day!.plan, seasonOf(core.engine)!, dayFacts(core.state(), clock.getTime()));
    if ('problem' in r) throw new Error(r.problem);
    return r;
  };
  const next = () => Math.min(...Object.values(run().expected));
  const shown = async () => (await desk.get('/api/public-state')).body.screens.break;
  const press = (body: object) => desk.post('/api/day/break', body);
  const keys = (field: string) => core.state().matches.order.filter((k) => core.state().matches.byKey[k]!.match.fieldId === field);
  const play = async (matchKey: string) => {
    good(await desk.post('/api/match/load', { matchKey }));
    good(await official.post('/api/match/start', { matchKey, override: true }));
  };
  const stop = async (matchKey: string) => good(await official.post('/api/match/abort', { matchKey }));
  let n = 0;
  beforeEach(async () => {
    clock = new Date('2027-03-13T07:30:00-08:00');
    name = `press-${program}-${(n += 1)}`;
    core = await start(name, 'press-scrimmage', program, () => clock);
    for (const d of [admin, desk, official]) d.cookies.clear();
    good(await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
    good(await admin.post('/api/event/settings', { settings: { eventKey: 'press-scrimmage', name: 'Press scrimmage', shortName: 'Press', startDate: '2027-03-13', endDate: '2027-03-13', timeZone: TZ, programId: program, seasonPackId, eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'Field 2' }] } }));
    good(await admin.post('/api/wizard/finish'));
    good(await admin.post('/api/teams/import', { csv: csv(24) }));
    await signIn();
    good(await desk.post('/api/day/save', { plan: { ...firstDayPlan(seasonOf(core.engine)!, { startDate: '2027-03-13', endDate: '2027-03-13', teams: 24 }), blocks: [], awards: [] }, rev: 0, change: 'First' }));
    good(await admin.post('/api/day/schedule'));
    good(await admin.post('/api/day/publish', { rev: 1, acceptFailedChecks: true }));
    clock = new Date(core.state().matches.byKey[keys('1')[0]!]!.match.scheduledStart);
  }, 60_000);
  afterEach(() => core.close());

  it('begins at the press soon after a match, and the desk can change it at once', async () => {
    const cycle = core.state().schedule.day!.plan.cycleSec * 1000;
    const matchMs = seasonOf(core.engine)!.matchSec * 1000;
    const [q1, q3] = keys('1');
    const q2 = keys('2')[0]!;
    /** On at once, its minutes from the press, and one break only. `started`: the match before it. */
    const pressed = async (started: number) => {
      const from = clock.getTime();
      const had = core.state().schedule.day!.plan.blocks.length;
      good(await press({ action: 'start', min: 10 }));
      expect(await shown()).toEqual({ kind: 'break', title: 'Break', from, to: from + 10 * 60_000 });
      expect((await press({ action: 'start', min: 10 })).body.says).toBe('BREAK IS ON ALREADY');
      expect(core.state().schedule.day!.plan.blocks).toHaveLength(had + 1);
      for (const [min, all] of [[2, 12], [5, 17]] as const) {
        good(await press({ action: 'more', min }));
        expect((await shown()).to).toBe(from + all * 60_000);
      }
      expect(next()).toBeGreaterThanOrEqual(from + 17 * 60_000);
      await again();
      expect((await shown()).to).toBe(from + 17 * 60_000);
      later(5);
      good(await press({ action: 'end' }));
      expect(await shown()).toBeUndefined();
      // The field is not clear any earlier for it.
      expect(run().expected[q3!]).toBeGreaterThanOrEqual(started + cycle);
    };

    // Stopped after 20 seconds, and pressed 10 seconds later.
    let started = clock.getTime();
    await play(q1!);
    later(20);
    await stop(q1!);
    later(10);
    await pressed(started);

    // Two fields: while one still plays there is no break, and right after it there is.
    later(20 * 60);
    started = clock.getTime();
    good(await official.post('/api/match/replay', { matchKey: q1, cause: 'fieldFault', text: 'The field stopped.' }));
    await play(q1!);
    later(15);
    await play(q2);
    await stop(q1!);
    const rev = core.state().schedule.day!.rev;
    expect((await press({ action: 'start', min: 10 })).body.says).toBe('A MATCH IS RUNNING. START THE BREAK AFTER IT');
    expect(core.state().schedule.day!.rev).toBe(rev);
    // This one goes on to its end.
    later(matchMs / 1000);
    good(await desk.post('/api/match/end', { matchKey: q2 }));
    later(10);
    await pressed(started);
    same(core);
  }, 120_000);

  it('is over for good at the first start on either field, also after more minutes, for a replay, and after a restart', async () => {
    const two = keys('2')[0]!;
    const replayed = async (matchKey: string) => good(await official.post('/api/match/replay', { matchKey, cause: 'fieldFault', text: 'The field stopped.' }));
    /** Over, and no match waits for the end it had. */
    const over = async (end: number, why: string) => {
      expect(await shown(), why).toBeUndefined();
      expect(next(), why).toBeLessThan(end);
    };

    // Made longer, then a start on the second field.
    good(await press({ action: 'start', min: 10 }));
    later(60);
    good(await press({ action: 'more', min: 5 }));
    const { to } = await shown();
    later(60);
    await play(two);
    await over(to, 'started');
    expect((await press({ action: 'more', min: 5 })).body.says).toBe('NO BREAK IS ON');
    later(20);
    await stop(two);
    await over(to, 'stopped');
    await replayed(two);
    await over(to, 'waits for its replay');

    // A second one, and the replay starts in it.
    later(15 * 60);
    good(await press({ action: 'start', min: 10 }));
    const second = (await shown()).to;
    later(60);
    expect(await shown()).toBeDefined();
    await play(two);
    await over(second, 'the replay started');
    later(20);
    await stop(two);
    await replayed(two);
    good(await desk.post('/api/match/load', { matchKey: two }));
    await over(second, 'loaded again');
    await again();
    later(5);
    await over(second, 'after a restart');
    same(core);
  }, 120_000);
});

const loadFun = async (core: RunningCore, desk: Device) => {
  const teams = core.state().teams.order;
  for (const team of teams.slice(0, 4)) await desk.post('/api/fun/lends', { team, lends: true });
  return desk.post('/api/fun/open', { format: 'mentor', fieldId: '1', sides: [{ id: 'red', teams: teams.slice(0, 2) }, { id: 'blue', teams: teams.slice(2, 4) }] });
};

describe('playoffs of an event with a day plan', () => {
  it('begin with a selection that takes a fun match off when the desk says so, without a plan', async () => {
    let clock = new Date('2027-03-06T12:00:00-08:00');
    const core = await start('ftc-fun', DEMO_EVENT_KEY, 'ftc', () => clock);
    try {
      await runDemo(core, { adminCode: CODE, playMatches: Number.MAX_SAFE_INTEGER, startAt: '2027-03-06T09:00:00.000-08:00', timeZone: TZ, seed: 'day' });
      const desk = new Device(() => `http://127.0.0.1:${core.port}`);
      expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
      expect((await desk.post('/api/event/crowd', { change: { fun: { mentor: true } } })).status).toBe(200);
      expect(core.engine.funLatest('1')).toBeNull();
      const shown = async () => (await desk.get('/api/public-state')).body.screens.fun ?? null;
      expect((await loadFun(core, desk)).status).toBe(200);
      expect(await shown()).toBeNull();
      // The screens say that a canceled one is not now, until another one is loaded.
      expect((await desk.post('/api/practice/discard', { matchKey: core.state().matches.onField['1'] })).status).toBe(200);
      expect(await shown()).toMatchObject({ title: 'Mentor match', notNow: true });
      const fun = await loadFun(core, desk);
      expect(await shown()).toBeNull();
      expect(fun.status, JSON.stringify(fun.body)).toBe(200);
      await everyoneHere(desk, () => core.state());
      const refused = await desk.post('/api/playoffs/selection/start', { allianceCount: 4 });
      expect([refused.status, refused.body.says]).toEqual([409, expect.stringContaining('Mentor match is still on')]);
      expect((await desk.post('/api/playoffs/selection/start', { allianceCount: 4, cancelFun: true })).status).toBe(200);
      expect(Object.values(core.state().matches.byKey).filter((r) => r.match.fun)).toEqual([]);
      expect(await shown()).toMatchObject({ notNow: true });
      expect((await loadFun(core, desk)).body.says).toBe('Alliance selection is on. A fun match can load after the bracket is out.');
      clock = new Date(clock.getTime() + 10 * 60_000);
      expect(await shown()).toBeNull();
    } finally {
      await core.close();
    }
  });

  it('start after the lunch that follows selection, with the breaks of the plan', async () => {
    let clock = new Date('2027-03-06T09:00:00-08:00');
    const core = await start('ftc', DEMO_EVENT_KEY, 'ftc', () => clock);
    try {
      await runDemo(core, { adminCode: CODE, playMatches: Number.MAX_SAFE_INTEGER, startAt: '2027-03-06T09:00:00.000-08:00', timeZone: TZ, seed: 'day' });
      const desk = new Device(() => `http://127.0.0.1:${core.port}`);
      expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
      const s = seasonOf(core.engine)!;
      const format = s.formats.find((f) => f.alliances === 4)!;
      const pause = format.matches.at(-1)!.id;
      const base = setPlayoffs({ ...firstDayPlan(s, { startDate: '2027-03-06', endDate: '2027-03-06', teams: core.state().teams.order.length }) }, s, format.id, 0, 0);
      const plan: DayPlan = { ...base, blocks: [{ id: 'lunch1', kind: 'lunch', title: 'Lunch', min: 40, place: { at: 'selection' } }], playoffs: { ...base.playoffs!, breaks: { [pause]: 25 } } };
      const saved = await desk.post('/api/day/save', { plan, rev: 0, change: 'First' });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      clock = new Date('2027-03-06T12:00:00-08:00');
      await everyoneHere(desk, () => core.state());
      // It is due, and stays due until somebody starts it: no fun match before it.
      expect((await desk.post('/api/event/crowd', { change: { fun: { mentor: true } } })).status).toBe(200);
      expect((await loadFun(core, desk)).body.says).toBe('The alliance selection is due now, and a fun match has to wait for it. If there is none today, take it out of the day plan.');
      expect((await desk.post('/api/playoffs/selection/start', { allianceCount: 4 })).status).toBe(200);
      clock = new Date('2027-03-06T12:10:00-08:00');
      const { seedOrder } = core.state().playoffs.selection;
      for (let i = 0; i < 4; i += 1) expect((await desk.post('/api/playoffs/selection/answer', { alliance: i + 1, team: seedOrder[4 + i], response: 'accepted' })).status).toBe(200);
      expect((await desk.post('/api/playoffs/selection/finish')).status).toBe(200);
      expect((await desk.post('/api/playoffs/bracket/publish')).status).toBe(200);
      const starts = core.state().matches.order.map((k) => core.state().matches.byKey[k]!.match).filter((m) => m.level === 'playoff' || m.level === 'final').map((m) => Date.parse(m.scheduledStart));
      expect(new Date(starts[0]!).toISOString()).toBe('2027-03-06T20:50:00.000Z');
      expect(starts[1]! - starts[0]!).toBe(plan.playoffs!.cycleSec * 1000);
      expect(plannedPace(core.engine)!.breaksMs[pause]).toBe(25 * 60_000);
      // Every screen hears of the lunch that is on, and nothing else of the plan.
      const shown = async () => (await desk.get('/api/public-state')).body.screens.break;
      const noon = Date.parse('2027-03-06T12:00:00-08:00');
      expect(await shown()).toEqual({ kind: 'lunch', title: 'Lunch', from: noon + 10 * 60_000, to: noon + 50 * 60_000 });
      clock = new Date(noon + 50 * 60_000);
      expect(await shown()).toBeUndefined();
    } finally {
      await core.close();
    }
  }, 120_000);
});
