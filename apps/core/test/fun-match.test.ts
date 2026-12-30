/** Fun matches with robots on a real core: a label from the first log line on, and no way to count. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FUN_FORMATS, changeCrowd, funTeamProblems, initialState, matchShort, readCrowd } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { replay } from '../src/state/reduce.js';
import { buildExport } from '../src/allinone/exports-writer.js';
import { Device } from './device.js';

const CODE = 'gw-admin-71x';
const SETTINGS = {
  eventKey: 'shop-fun', name: 'Shop fun', shortName: 'Shop fun', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'ftc', seasonPackId: 'demo-fictional-ftc',
  eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }],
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

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-fun-'));
    core = await startCore(
      { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'shop-fun', program: 'ftc', version: 'test' },
      { loopbackIsDesk: false, now: () => new Date(Date.now() + aheadMs) },
    );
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
    await post('/api/match/start', { matchKey: key, stops: core.state().stops });
    expect((await post('/api/match/abort', { matchKey: key })).status).toBe(200);
    expect((await post('/api/match/resume', { matchKey: key })).says).toBe('A stopped fun match gets no score. Discard it instead.');
    expect((await post('/api/practice/discard', { matchKey: key })).status).toBe(200);
  });

  /** Loads one and plays it to the end of its clock. */
  const played = async () => {
    const { key } = await post('/api/fun/open', { format: 'mentor', sides: lineup });
    expect((await post('/api/match/start', { matchKey: key, stops: core.state().stops })).status).toBe(200);
    expect((await post('/api/match/end', { matchKey: key })).status).toBe(200);
    return key;
  };

  it('shows a score with no scorer and names no winner, and the next load clears the field', async () => {
    const { key: early } = await post('/api/fun/open', { format: 'mentor', sides: lineup });
    expect((await post('/api/fun/score', { matchKey: early })).says).toMatch(/^Mentor match is .*End it first\.$/);
    await post('/api/practice/discard', { matchKey: early });
    const key = await played();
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
    await post('/api/match/start', { matchKey: key, stops: core.state().stops });
    const raise = async () => expect((await post('/api/emergency/raise', { kind: 'medical', confirm: true })).status).toBe(200);
    const clear = async () => {
      const r = await post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency!.eventId });
      expect(r.status, r.says).toBe(200);
    };
    await raise();
    core.engine.tickFun();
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
  it('take any listed team before there is a bracket', () => {
    const s = initialState();
    s.teams.order = ['99901'];
    expect(funTeamProblems(s, ['99901'])).toEqual([]);
  });
});
