/** Fun matches with robots on a real core: a label from the first log line on, and no way to count. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FUN_FORMATS, changeCrowd, funTeamProblems, initialState, matchShort, readCrowd } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { replay } from '../src/state/reduce.js';
import { buildExport } from '../src/allinone/exports-writer.js';
import { Device } from './device.js';

const CODE = 'gw-admin-71x';
const SETTINGS = {
  eventKey: 'shop-fun', name: 'Shop fun', shortName: 'Shop fun', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'ftc', seasonPackId: 'demo-fictional-ftc',
  eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'Field 2' }, { fieldId: '3', label: 'Field 3' }],
};
const sides = (red: string[], blue: string[]) => [{ id: 'red', teams: red }, { id: 'blue', teams: blue }];
const lineup = sides(['99901', '99902'], ['99903', '99904']);

describe('a fun match with robots', () => {
  let root: string;
  let core: RunningCore;
  let desk: Device;
  let aheadMs = 0;
  const post = async (path: string, body: object = {}) => {
    const r = await desk.post(path, body);
    return { status: r.status, says: r.body.says as string, problems: r.body.problems as string[] | undefined, key: r.body.result?.matchKey as string };
  };
  const record = (key: string) => core.state().matches.byKey[key];

  const start = () =>
    startCore(
      { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'shop-fun', program: 'ftc', version: 'test' },
      { loopbackIsDesk: false, now: () => new Date(Date.now() + aheadMs) },
    );

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-fun-'));
    core = await start();
    desk = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
    expect((await post('/api/event/settings', { settings: SETTINGS })).status).toBe(200);
    expect((await post('/api/wizard/finish')).status).toBe(200);
    await post('/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n') });
    expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
  }, 60_000);
  afterAll(async () => {
    await core.close();
    rmSync(root, { recursive: true, force: true });
  }, 60_000);

  /** Ticks the driver of every robot, one by one. */
  const drivers = async (key: string) => {
    for (const team of record(key)!.match.sides.flatMap((x) => x.teams)) expect((await post('/api/fun/drivers', { matchKey: key, team, there: true })).status).toBe(200);
  };

  it('is off until the host turns its format on', async () => {
    const before = core.log.lastSeq;
    expect(await post('/api/fun/open', { format: 'mentor', sides: lineup })).toMatchObject({ status: 409, says: 'Mentor match is turned off for this event.' });
    expect((await post('/api/fun/open', { format: 'race', sides: lineup })).status).toBe(422);
    expect(core.log.lastSeq).toBe(before);
    expect((await post('/api/event/crowd', { change: { fun: { mentor: true } } })).status).toBe(200);
    expect(readCrowd(core.state().event.settings?.crowd).fun).toEqual(['mentor']);
    expect((await post('/api/fun/open', { format: 'alumni', sides: lineup })).says).toBe('Alumni match is turned off for this event.');
  });

  it('takes only teams of the event, and a robot on each side', async () => {
    // No sheet is a no, and a yes stays when the team list is imported again.
    expect((await post('/api/fun/open', { format: 'mentor', sides: lineup })).problems).toContain('Team 99901 did not say yes to lending its robot.');
    expect((await post('/api/fun/lends', { team: '12345', lends: true })).status).toBe(404);
    for (const t of core.state().teams.order) expect((await post('/api/fun/lends', { team: t, lends: true })).status).toBe(200);
    expect((await post('/api/fun/lends', { team: '99908', lends: false })).status).toBe(200);
    expect(core.state().teams.lends).toEqual(core.state().teams.order.filter((t) => t !== '99908'));
    await post('/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n') });
    expect((await post('/api/fun/lends', { team: '99908', lends: true })).status).toBe(200);
    expect(core.state().teams.lends).toEqual(core.state().teams.order);
    expect(JSON.stringify((await desk.get('/api/public-state')).body)).not.toContain('lends');
    expect((await post('/api/fun/open', { format: 'mentor', sides: sides(['99901'], ['12345']) })).problems).toEqual(['Team 12345 is not on the team list. Only a team of this event lends its robot.']);
    expect((await post('/api/fun/open', { format: 'mentor', sides: sides(['99901'], []) })).problems).toEqual(['Each side needs at least one robot.']);
  });

  it('has its label from the first line on, also after a restart, and a name without a number', async () => {
    const { key } = await post('/api/fun/open', { format: 'mentor', sides: lineup });
    expect(core.log.events.find((e) => e.type === 'match.scheduled' && e.matchKey === key)!.data).toMatchObject({ level: 'practice', fun: { format: 'mentor', title: 'Mentor match', sideNames: { red: 'MENTORS RED', blue: 'MENTORS BLUE' } } });
    expect(record(key)).toMatchObject({ state: 'loaded', match: { fun: { format: 'mentor' } } });
    expect(matchShort(record(key)!.match)).toBe('Mentor match');
    expect(replay(core.log.events).matches.byKey[key]!.match.fun).toEqual(record(key)!.match.fun);
    expect((await post('/api/fun/open', { format: 'mentor', sides: lineup })).says).toBe('Mentor match is still on Field 1. End it, then discard it first.');

    await drivers(key);
    // It gets a score, and there is no way to keep it, run it again, correct it, or ask for a review.
    expect((await post('/api/match/start', { matchKey: key, stops: core.state().stops })).status).toBe(200);
    expect((await post('/api/match/end', { matchKey: key })).status).toBe(200);
    expect((await post('/api/review/commit', { matchKey: key })).status).toBe(200);
    expect(core.state().scoring.results[key]).toMatchObject({ official: false });
    for (const path of ['/api/practice/keep', '/api/practice/again']) expect((await post(path, { matchKey: key })).status, path).toBe(409);
    expect((await desk.post('/api/session/sign-in', { role: 'official', code: CODE })).status).toBe(200);
    expect((await post('/api/dispute', { matchKey: key, team: '99901', state: 'disputed' })).says).toContain('does not count');
    expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
    expect(core.state().rankings.standings?.asOfMatch ?? null).toBeNull();
    for (const name of ['schedule.csv', 'results.csv'] as const) expect(buildExport(core.engine, name, () => core.log.events)!.body, name).not.toContain(key);
    expect((await post('/api/practice/discard', { matchKey: key })).status).toBe(200);
    expect(record(key)).toBeUndefined();
  });

  it('gets no score after a stop', async () => {
    const { key } = await post('/api/fun/open', { format: 'mentor', sides: lineup });
    await drivers(key);
    await post('/api/match/start', { matchKey: key, stops: core.state().stops });
    expect((await post('/api/match/abort', { matchKey: key })).says).toBe('Mentor match is stopped. Next: discard it, or load the next match.');
    expect((await post('/api/match/resume', { matchKey: key })).says).toBe('A stopped fun match gets no score. Discard it instead.');
    expect((await post('/api/practice/discard', { matchKey: key })).status).toBe(200);
  });

  /** Loads one and plays it to the end of its clock. */
  const played = async () => {
    const { key } = await post('/api/fun/open', { format: 'mentor', sides: lineup });
    await drivers(key);
    expect((await post('/api/match/start', { matchKey: key, stops: core.state().stops })).status).toBe(200);
    expect((await post('/api/match/end', { matchKey: key })).status).toBe(200);
    return key;
  };

  it('shows a score with no scorer and names no winner, and the next load clears the field', async () => {
    const { key: early } = await post('/api/fun/open', { format: 'mentor', sides: lineup });
    expect((await post('/api/fun/score', { matchKey: early })).says).toMatch(/^Mentor match is .*End it first\.$/);
    await post('/api/practice/discard', { matchKey: early });
    const key = await played();
    const team = record(key)!.match.sides[0]!.teams[0];
    expect((await post('/api/review/disqualify', { matchKey: key, team, marked: true })).says).toBe('A fun match has no cards. Stop the match and talk to the team.');
    const lines = core.log.events.length;
    expect((await post('/api/review/fouls-checked', { matchKey: key })).status).toBe(200);
    expect(core.log.events.length).toBe(lines);
    expect((await post('/api/fun/score', { matchKey: key })).status).toBe(200);
    expect(core.state().scoring.results[key]).toMatchObject({ official: false });
    expect(core.state().scoring.results[key]!.result ?? null).toBeNull();
    const next = await post('/api/practice/open', { sides: lineup });
    expect(next.status, next.says).toBe(200);
    expect(record(key)).toBeUndefined();
    expect(record(next.key)).toMatchObject({ state: 'loaded' });
    expect((await post('/api/fun/score', { matchKey: next.key })).says).toBe('Only a fun match ends here.');
    await post('/api/practice/discard', { matchKey: next.key });
  });

  it('starts only when the desk saw a driver beside each robot, and asks again after a hold or a lunch card', async () => {
    const { key } = await post('/api/fun/open', { format: 'mentor', sides: lineup });
    const teams = lineup.flatMap((x) => x.teams);
    const start = () => post('/api/match/start', { matchKey: key, stops: core.state().stops });
    const tick = (team: string, there: unknown = true) => post('/api/fun/drivers', { matchKey: key, team, there });
    expect((await start()).says).toContain(`Not ticked yet: ${teams.join(', ')}.`);
    expect(core.engine.startCheck(key).blockers.join(' ')).toContain('own trained driver');
    expect((await tick('1')).status).toBe(422);
    expect((await tick(teams[0]!, 'yes')).status).toBe(400);
    for (const t of teams) await tick(t);
    await tick(teams[1]!, false);
    expect((await start()).says).toContain(`Not ticked yet: ${teams[1]}.`);
    await tick(teams[1]!);
    core.engine.writeDesk('desk.hold.set', { heldBy: 'desk', reason: null }, 'desk');
    core.engine.writeDesk('desk.hold.ended', { byRole: 'desk' }, 'desk');
    expect(record(key)!.drivers).toEqual([]);
    await drivers(key);
    expect((await post('/api/status-card', { kind: 'technicalDelay' })).status).toBe(200);
    expect(record(key)!.drivers).toEqual(teams);
    expect((await post('/api/status-card', { kind: 'lunch' })).status).toBe(200);
    expect(record(key)!.drivers).toEqual([]);
    expect((await post('/api/status-card', { kind: 'cleared' })).status).toBe(200);
    await drivers(key);
    expect((await start()).status).toBe(200);
    expect((await tick(teams[0]!, false)).status).toBe(409);
    await post('/api/match/abort', { matchKey: key });
    await post('/api/practice/discard', { matchKey: key });
    const practice = await post('/api/practice/open', { sides: lineup });
    expect((await post('/api/fun/drivers', { matchKey: practice.key, team: teams[0], there: true })).status).toBe(422);
    await post('/api/practice/discard', { matchKey: practice.key });
  });

  it('ends without a score once, and OpenArena takes it away after the result time', async () => {
    const key = await played();
    expect((await post('/api/fun/end', { matchKey: key })).status).toBe(200);
    expect(record(key)!.endedAt).toBeDefined();
    expect((await post('/api/fun/end', { matchKey: key })).says).toBe('Mentor match is over already.');
    expect((await post('/api/fun/score', { matchKey: key })).status).toBe(409);
    expect((await post('/api/review/commit', { matchKey: key })).status).toBe(409);
    expect(core.state().scoring.results[key]).toBeUndefined();
    core.engine.tickFun();
    expect(record(key)).toBeDefined();
    aheadMs += 31_000;
    core.engine.tickFun();
    expect(record(key)).toBeUndefined();
    await expect.poll(() => core.log.events.filter((e) => e.type === 'desk.practice.closed').at(-1)).toMatchObject({ data: { matchKey: key, outcome: 'discarded', byRole: 'openarena' } });
  });

  it('leaves the field by itself when nobody starts it, and waits while the event is on hold', async () => {
    const { key, says } = await post('/api/fun/open', { format: 'mentor', sides: lineup });
    expect(record(key), says).toBeDefined();
    core.engine.writeDesk('desk.hold.set', { heldBy: 'desk', reason: null }, 'desk');
    aheadMs += 20 * 60_000;
    core.engine.tickFun();
    expect(record(key)).toBeDefined();
    core.engine.writeDesk('desk.hold.ended', { byRole: 'desk' }, 'desk');
    aheadMs += 14 * 60_000;
    core.engine.tickFun();
    expect(record(key)).toBeDefined();
    aheadMs += 2 * 60_000;
    core.engine.tickFun();
    expect(record(key)).toBeUndefined();
  });

  it('is over with an emergency, and a practice match is not', async () => {
    const { key } = await post('/api/fun/open', { format: 'mentor', sides: lineup });
    await drivers(key);
    await post('/api/match/start', { matchKey: key, stops: core.state().stops });
    const raise = async () => expect((await post('/api/emergency/raise', { kind: 'medical', confirm: true })).status).toBe(200);
    const clear = async () => {
      const r = await post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency!.eventId });
      expect(r.status, r.says).toBe(200);
    };
    await raise();
    // The robot OpenArena drives stops first, before the log has the end of the match.
    const robot = vi.spyOn(core.robot, 'stopMatch').mockImplementation(() => expect(record(key)!.state).toBe('running'));
    core.engine.tickFun();
    expect(robot).toHaveBeenCalledWith(key, 'openarena');
    robot.mockRestore();
    expect(record(key)).toMatchObject({ state: 'aborted', stopped: { role: 'openarena', device: 'EMERGENCY' } });
    await clear();
    aheadMs += 61_000;
    core.engine.tickFun();
    expect(record(key)).toBeUndefined();
    const practice = await post('/api/practice/open', { sides: lineup });
    await raise();
    core.engine.tickFun();
    expect(record(practice.key)).toMatchObject({ state: 'loaded' });
    await clear();
    await post('/api/practice/discard', { matchKey: practice.key });
  });

  it('counts a side that has only robot values, and says so when a side has none', async () => {
    const tablet = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await tablet.post('/api/session/sign-in', { role: 'scorer', code: CODE })).status).toBe(200);
    const score = async (blue: object) => {
      const key = await played();
      for (const [stationId, values] of [['red', { 's.red.autoGears': 1 }], ['blue', blue]] as const) {
        const r = await tablet.post('/api/score/entry', { matchKey: key, stationId, device: 'tablet-fun', seq: ++seq, values });
        expect(r.status, r.body.says).toBe(200);
      }
      const { says } = await post('/api/fun/score', { matchKey: key });
      const { result } = core.state().scoring.results[key]!;
      await post('/api/practice/discard', { matchKey: key });
      return { says, winner: result?.winner };
    };
    let seq = 0;
    const robots = await score({ 'r.blue.blue1.autoLeave': true, 'r.blue.blue2.autoLeave': true });
    expect(robots.winner, robots.says).toBe('blue');
    const none = await score({});
    expect(none.winner).toBeUndefined();
    expect(none.says).toContain('A side has no numbers, so no winner is shown.');
    expect(none.says).not.toContain('wins');
  });

  it('keeps the whole hold when the head referee takes it over', async () => {
    const { key } = await post('/api/fun/open', { format: 'mentor', sides: lineup });
    core.engine.writeDesk('desk.hold.set', { heldBy: 'desk', reason: null }, 'desk');
    aheadMs += 20 * 60_000;
    core.engine.writeDesk('desk.hold.set', { heldBy: 'headReferee', reason: null }, 'desk');
    core.engine.tickFun();
    expect(record(key)).toBeDefined();
    core.engine.writeDesk('desk.hold.ended', { byRole: 'desk' }, 'desk');
    expect(record(key)!.heldMs).toBeGreaterThanOrEqual(20 * 60_000);
    core.engine.tickFun();
    expect(record(key)).toBeDefined();
    await post('/api/practice/discard', { matchKey: key });
  });

  it('keeps robot control off until its robots are off the field', async () => {
    await core.machine.update({ experimental: { ...core.machine.settings.experimental, ftcRobotControlUnverified: true } });
    const on = () => post('/api/robot/setting', { value: 'test', transport: 'sim', reason: 'Bench run', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true });
    expect((await on()).says).toBe('The robots of the last fun match (Mentor match) may still be on Field 1. Press Robots are off the field first.');
    expect((await post('/api/fun/cleared', { fieldId: '1' })).status).toBe(200);
    expect((await post('/api/fun/cleared', { fieldId: '1' })).status).toBe(409);
    expect(await on()).toMatchObject({ status: 200 });
    expect((await post('/api/fun/open', { format: 'mentor', sides: lineup })).says).toContain('Turn robot control off first.');
    expect((await post('/api/robot/setting', { value: 'off' })).status).toBe(200);
    let key = '';
    await expect.poll(async () => (key = (await post('/api/fun/open', { format: 'mentor', sides: lineup })).key), { timeout: 5000 }).toBeTruthy();
    expect((await post('/api/fun/cleared', { fieldId: '1' })).says).toBe('Mentor match is still on Field 1. End it first.');
    expect((await on()).says).toContain('is on a field');
    await post('/api/practice/discard', { matchKey: key });
    expect((await on()).status).toBe(409);
  });

  it('does not start with a team that took its yes back', async () => {
    const { key } = await post('/api/fun/open', { format: 'mentor', sides: lineup });
    await drivers(key);
    const go = () => post('/api/match/start', { matchKey: key, stops: core.state().stops });
    await post('/api/fun/lends', { team: '99901', lends: false });
    expect(await go()).toMatchObject({ status: 409, says: 'Team 99901 does not lend its robot any more. Cancel the fun match, and load one without it.' });
    await post('/api/fun/lends', { team: '99902', lends: false });
    expect((await go()).says).toBe('Teams 99901, 99902 do not lend their robots any more. Cancel the fun match, and load one without them.');
    for (const team of ['99901', '99902']) await post('/api/fun/lends', { team, lends: true });
    expect((await go()).status).toBe(200);
    await post('/api/match/abort', { matchKey: key });
    await post('/api/practice/discard', { matchKey: key });
  });

  it('takes no robot that is in a match on another field', async () => {
    const { key } = await post('/api/practice/open', { fieldId: '2', sides: lineup });
    const r = await post('/api/fun/open', { format: 'mentor', fieldId: '1', sides: lineup });
    expect(r.status).toBe(422);
    expect(r.problems).toHaveLength(4);
    expect(r.problems![0]).toMatch(/^Team \d+ is in Practice \d+ on Field 2\.$/);
    await post('/api/practice/discard', { matchKey: key });
  });

  it('asks for the drivers again after a restart of the core', async () => {
    const { key } = await post('/api/fun/open', { format: 'mentor', sides: lineup });
    await drivers(key);
    await core.close();
    core = await start();
    // At once, before the first look each second.
    const early = core.engine.startMatch({ roles: ['desk'] } as never, { matchKey: key, stops: core.state().stops });
    expect(early).toMatchObject({ ok: false, says: expect.stringContaining('Not ticked yet') });
    expect(record(key)!.drivers).toEqual([]);
    // Only once: a tick given after it stays.
    core.engine.funDriver({ roles: ['desk'] } as never, { matchKey: key, team: '99901', there: true });
    core.engine.tickFun();
    expect(record(key)!.drivers).toEqual(['99901']);
  });

  it('takes no team that plays again before it had its rest', async () => {
    aheadMs = Date.parse('2027-02-06T14:00:00.000Z') - Date.now();
    expect((await desk.post('/api/session/sign-in', { role: 'admin', code: CODE })).status).toBe(200);
    const gen = await desk.post('/api/schedule/generate', { matchesPerTeam: 1, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
    expect((await desk.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);
    expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
    const [first] = core.state().matches.order.map((k) => record(k)!.match).filter((m) => m.level === 'qualification');
    const teams = (m: typeof first) => m!.sides.map((x) => ({ id: x.id, teams: [...x.teams] }));
    const open = (fieldId: string) => post('/api/fun/open', { format: 'mentor', fieldId, sides: teams(first) });
    for (const { matchKey } of Object.values(core.state().matches.byKey).map((r) => r.match).filter((m) => m.fun)) await post('/api/practice/discard', { matchKey });
    const at = Date.parse(first!.scheduledStart);
    const goTo = (ms: number) => void (aheadMs = ms - Date.now());

    // 0:30 for the result, 1:00 to clear, 5:00 to spare, 4:00 to set up, and the match itself.
    const latest = core.engine.funLatest(first!.fieldId)!;
    expect(latest).toMatchObject({ name: 'Qualification 1', at });
    expect(at - latest.load).toBe((158 + 30 + 10 * 60) * 1000);
    expect(latest.start - latest.load).toBe(4 * 60_000);

    expect((await desk.get('/api/fun')).body.fields[first!.fieldId]).toEqual({ latest: { name: 'Qualification 1', load: latest.load, start: latest.start }, endsAt: null });

    goTo(latest.load - 60_000);
    const early = await open(first!.fieldId);
    expect(early.status, early.says).toBe(200);
    // Loaded in time, never started: the start is refused, and a minute later the field is free.
    await drivers(early.key);
    goTo(latest.start + 5000);
    expect((await post('/api/match/start', { matchKey: early.key, stops: core.state().stops })).says).toBe('It is too late for a fun match on Field 1. Qualification 1 is next, and a fun match could start until 8:50 AM.');
    core.engine.tickFun();
    expect(record(early.key)).toBeDefined();
    // LOAD of the next match offers to cancel it.
    expect((await post('/api/match/load', { matchKey: first!.matchKey })).status).toBe(409);
    expect((await post('/api/match/load', { matchKey: first!.matchKey, cancelFun: true })).status).toBe(200);
    expect(record(early.key)).toBeUndefined();
    expect(record(first!.matchKey)).toMatchObject({ state: 'loaded' });
    expect((await desk.post('/api/session/sign-in', { role: 'official', code: CODE })).status).toBe(200);
    expect((await post('/api/match/unload', { matchKey: first!.matchKey })).status).toBe(200);
    expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
    expect((await open(first!.fieldId)).says).toContain('a fun match could load until 8:46 AM.');

    // Where there is time, a team that plays soon on another field is still refused.
    expect(core.engine.funLatest('3')).toBeNull();
    goTo(at - 4 * 60_000);
    const rest = await open('3');
    expect(rest.status).toBe(422);
    expect(rest.problems).toContain(`Team ${first!.sides[0]!.teams[0]} plays in Q1 before it had its rest.`);
    expect(rest.problems).toHaveLength(4);

    // One that loads in time can start as long as its robots still get their rest, and not after that. LOAD of their match says where they are.
    goTo(at - (158 + (5 + 4) * 60 + 5) * 1000);
    const far = await open('3');
    expect(far.status, far.says).toBe(200);
    await drivers(far.key);
    goTo(at - 60_000);
    const [one] = first!.sides[0]!.teams;
    expect((await post('/api/match/start', { matchKey: far.key, stops: core.state().stops })).says).toMatch(new RegExp(`^Team ${one} plays in Q1 before it had its rest\\..* Cancel the fun match, and load one without them\\.$`));
    expect((await post('/api/match/load', { matchKey: first!.matchKey })).says).toContain(`Qualification 1 is loaded on Field 1. Team ${one} is still in Mentor match on Field 3.`);
    expect((await post('/api/match/start', { matchKey: far.key, stops: core.state().stops })).says).toContain(`Team ${one} is in Qualification 1 on Field 1.`);
    expect((await desk.post('/api/session/sign-in', { role: 'official', code: CODE })).status).toBe(200);
    expect((await post('/api/match/unload', { matchKey: first!.matchKey })).status).toBe(200);
    expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
    goTo(at - (158 + 5 * 60 + 5) * 1000);
    await drivers(far.key);
    expect((await post('/api/match/start', { matchKey: far.key, stops: core.state().stops })).status).toBe(200);
    await post('/api/match/abort', { matchKey: far.key });
    await post('/api/practice/discard', { matchKey: far.key });

    // Nobody came back to it: a minute after the latest start OpenArena takes it off, but not during a hold.
    goTo(latest.load - 60_000);
    const { key } = await open(first!.fieldId);
    core.engine.writeDesk('desk.hold.set', { heldBy: 'desk', reason: null }, 'desk');
    goTo(latest.start + 61_000);
    core.engine.tickFun();
    expect(record(key)).toBeDefined();
    core.engine.writeDesk('desk.hold.ended', { byRole: 'desk' }, 'desk');
    core.engine.tickFun();
    expect(record(key)).toBeUndefined();
  });
});

describe('the formats', () => {
  it('are switched one by one, and an unknown one is refused', () => {
    const on = changeCrowd({}, { fun: { mentor: true, alumni: true } });
    expect(on.ok && on.next.fun).toEqual(['mentor', 'alumni']);
    const off = changeCrowd(on.ok ? on.next : {}, { fun: { mentor: false } });
    expect(off.ok && off.next.fun).toEqual(['alumni']);
    expect(changeCrowd({}, { fun: { race: true } }).ok).toBe(false);
    expect(readCrowd({ fun: ['alumni', 'race', 7] }).fun).toEqual(['alumni']);
    expect(new Set(FUN_FORMATS.map((f) => f.id)).size).toBe(FUN_FORMATS.length);
  });
  it('take any team that lends before there is a bracket', () => {
    const s = initialState();
    s.teams.order = ['99901'];
    expect(funTeamProblems(s, ['99901'])).toEqual(['Team 99901 did not say yes to lending its robot.']);
    s.teams.lends = ['99901'];
    expect(funTeamProblems(s, ['99901'])).toEqual([]);
  });
});
