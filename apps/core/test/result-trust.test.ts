/**
 * What makes a committed result trustworthy: disqualification marks and the
 * fouls check are private facts in the log, either screen commits them, a
 * desk commit asks when the fouls were not checked, and while a match runs
 * only the head referee's own values change.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { canonicalize } from '@openarena/event-log';
import { startCore, type RunningCore } from '../src/core.js';
import { replay } from '../src/state/reduce.js';
import { Device } from './device.js';

const CODE = 'gw-admin-71x';
const TEAMS_CSV = ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n');

const SETTINGS = {
  eventKey: 'shop-trust',
  name: 'Shop trust',
  shortName: 'Shop trust',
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
  root = mkdtempSync(join(tmpdir(), 'openarena-trust-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const boot = (name: string): Promise<RunningCore> =>
  startCore(
    { dataDir: join(root, name, 'data'), settingsDir: join(root, name, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'shop-trust', program: 'ftc', version: 'test' },
    { loopbackIsDesk: false, liveScoreGapMs: 50 },
  );

type Station = 'red' | 'blue' | 'field';
const STATIONS: Station[] = ['red', 'blue', 'field'];

async function setUp(core: RunningCore) {
  const base = () => `http://127.0.0.1:${core.port}`;
  const admin = new Device(base);
  expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
  expect((await admin.post('/api/event/settings', { settings: SETTINGS })).status).toBe(200);
  expect((await admin.post('/api/wizard/finish')).status).toBe(200);
  expect((await admin.post('/api/teams/import', { csv: TEAMS_CSV })).body.imported).toBe(8);
  const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: 4, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
  expect((await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);
  const signedIn = async (role: string) => {
    const x = new Device(base);
    expect((await x.post('/api/session/sign-in', { role, code: CODE })).status).toBe(200);
    return x;
  };
  const tablets = { red: await signedIn('scorer'), blue: await signedIn('scorer'), field: await signedIn('scorer') };
  return { admin, desk: await signedIn('desk'), ref: await signedIn('official'), tablets, viewer: new Device(base) };
}

describe('a trustworthy committed result', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  let seq = 0;

  const good = async (p: Promise<{ status: number; body: any }>) => {
    const r = await p;
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  const view = async (k: string) => (await good(d.ref.get(`/api/review?match=${k}`))).view;
  const start = async (k: string) => {
    for (const st of STATIONS) await good(d.tablets[st].post('/api/score/presence', { stationId: st }));
    await good(d.desk.post('/api/match/load', { matchKey: k }));
    await good(d.desk.post('/api/match/start', { matchKey: k }));
  };
  const send = (k: string, st: Station, values: Record<string, unknown> = {}, final = true) =>
    d.tablets[st].post('/api/score/entry', { matchKey: k, stationId: st, device: `tablet-${st}`, seq: ++seq, values, ...(final ? { final: true, returns: core.state().scoring.returns?.[k] ?? 0 } : {}) });
  const finish = async (k: string) => {
    await good(d.desk.post('/api/match/end', { matchKey: k }));
    for (const st of STATIONS) await good(send(k, st));
  };
  const redTeam = (k: string, i = 0) => core.state().matches.byKey[k]!.match.sides[0]!.teams[i]!;
  const mark = (who: Device, k: string, team: string, marked = true) => who.post('/api/review/disqualify', { matchKey: k, team, marked });
  const check = (k: string, checked = true) => d.ref.post('/api/review/fouls-checked', { matchKey: k, checked });

  beforeAll(async () => {
    core = await boot('main');
    d = await setUp(core);
  }, 60_000);
  afterAll(async () => {
    await core.close();
  });

  it('while a match runs, changes fouls only, and gives a true reason for the rest', async () => {
    await start('qm1');
    expect((await good(d.ref.get('/api/review'))).matchKey).toBe('qm1');
    await good(d.ref.post('/api/review/adjust', { matchKey: 'qm1', values: { 's.blue.minorFouls': 2 }, reason: 'Blue pinned twice.' }));
    // The audience's live score moves at once.
    await vi.waitFor(async () => expect((await d.viewer.get('/api/public-state')).body.live.qm1).toEqual([{ id: 'red', score: 10, pieces: 0 }, { id: 'blue', score: 0, pieces: 0 }]));
    const closed = [
      await d.ref.post('/api/review/adjust', { matchKey: 'qm1', values: { 's.red.autoGears': 1 }, reason: 'Saw one.' }),
      await d.ref.post('/api/review/adjust', { matchKey: 'qm1', values: { 's.red.autoGears': 1, 's.red.minorFouls': 1 }, reason: 'Saw one.' }),
      await d.desk.post('/api/review/lost', { matchKey: 'qm1', stationId: 'red', reason: 'Battery died.' }),
      await d.ref.post('/api/review/commit', { matchKey: 'qm1' }),
      await mark(d.ref, 'qm1', redTeam('qm1')),
      await check('qm1'),
    ];
    for (const r of closed) {
      expect(r.status).toBe(409);
      expect(r.body.says).toMatch(/^Qualification 1 is still running\. .+ after the match ends\.$/);
      expect(r.body.says).not.toMatch(/correction/);
    }
    expect(core.state().scoring.entries.qm1!.headReferee!.flat).toEqual({ 's.blue.minorFouls': 2 });
  });

  it('counts the same foul added on two panels at once twice, and a tap sent again once', async () => {
    const flat = () => core.state().scoring.entries.qm1!.headReferee!.flat!;
    const tap = (who: Device, id: string, by = 1, path = 's.red.minorFouls') => who.post('/api/review/adjust', { matchKey: 'qm1', add: { [path]: by }, tap: id, reason: 'Minor fouls.' });
    await Promise.all([good(tap(d.ref, 'panel-a-0001')), good(tap(d.desk, 'panel-b-0001'))]);
    expect(flat()['s.red.minorFouls']).toBe(2);
    // The live score follows a foul on its own timer, so only the other entries tell whether the tap was written again.
    const written = () => core.log.events.filter((e) => e.type !== 'score.realtime').length;
    const before = written();
    await new Promise((r) => setTimeout(r, 120));
    await good(tap(d.ref, 'panel-a-0001'));
    expect(written()).toBe(before);
    expect(flat()['s.red.minorFouls']).toBe(2);
    // The log holds the taps, so one sent again after a restart counts once too.
    expect(replay(core.log.events).scoring.entries.qm1!.headReferee!.taps).toEqual(expect.arrayContaining(['panel-a-0001', 'panel-b-0001']));
    await good(tap(d.ref, 'panel-a-0002', -5));
    expect(flat()).toEqual({ 's.blue.minorFouls': 2, 's.red.minorFouls': 0 });
    for (const body of [{ add: { 's.red.minorFouls': 1 } }, { add: { 's.red.minorFouls': 0.5 }, tap: 'panel-a-0003' }, { add: { 's.red.autoGears': 1 }, tap: 'panel-a-0003' }, { add: { 's.green.minorFouls': 1 }, tap: 'panel-a-0003' }, { add: {}, tap: 'panel-a-0003' }]) {
      expect((await d.ref.post('/api/review/adjust', { matchKey: 'qm1', reason: 'Minor fouls.', ...body })).status, JSON.stringify(body)).toBe(422);
    }
    expect(flat()['s.red.minorFouls']).toBe(0);
  });

  it('keeps a disqualification mark as a private fact until the commit', async () => {
    await finish('qm1');
    const team = redTeam('qm1');
    expect((await mark(d.tablets.red, 'qm1', team)).status).toBe(403);
    expect((await mark(d.ref, 'qm1', '12345')).status).toBe(422);
    await good(mark(d.ref, 'qm1', team));
    expect((await view('qm1')).dqMarks).toEqual([team]);
    expect((await good(d.desk.get('/api/review?match=qm1'))).view.dqMarks).toEqual([team]);
    const ev = core.log.events.filter((e) => e.type === 'desk.score.dqMarked').at(-1)!;
    expect(ev).toMatchObject({ type: 'desk.score.dqMarked', visibility: 'private', data: { matchKey: 'qm1', team, marked: true, byRole: 'official' } });
    const shown = JSON.stringify([(await d.viewer.get('/api/public-state')).body, (await d.viewer.get('/api/feed?afterSeq=0')).body, (await d.tablets.red.get('/api/score/context?station=red')).body]);
    expect(shown).not.toMatch(/dqMark|foulsChecked/);
    await good(mark(d.desk, 'qm1', team, false));
    expect((await view('qm1')).dqMarks).toEqual([]);
    await good(mark(d.ref, 'qm1', team));
  });

  it('stores Fouls checked, and clears it when a foul or a disqualification changes, not when another value does', async () => {
    expect((await view('qm1')).foulsChecked).toBeNull();
    await good(check('qm1'));
    expect((await view('qm1')).foulsChecked).toMatchObject({ byRole: 'official' });
    await good(d.ref.post('/api/review/adjust', { matchKey: 'qm1', values: { 's.red.autoGears': 3 }, reason: 'Recounted gears.' }));
    // The same foul count again is no change.
    await good(d.ref.post('/api/review/adjust', { matchKey: 'qm1', values: { 's.blue.minorFouls': 2, 's.red.minorFouls': 0 }, reason: 'Counted again.' }));
    expect((await view('qm1')).foulsChecked).not.toBeNull();
    await good(d.ref.post('/api/review/adjust', { matchKey: 'qm1', values: { 's.blue.minorFouls': 1 }, reason: 'Only one pin.' }));
    expect((await view('qm1')).foulsChecked).toBeNull();
    await good(check('qm1'));
    await good(mark(d.ref, 'qm1', redTeam('qm1', 1)));
    expect((await view('qm1')).foulsChecked).toBeNull();
    await good(check('qm1'));
    await good(check('qm1', false));
    expect((await view('qm1')).foulsChecked).toBeNull();
    await good(mark(d.ref, 'qm1', redTeam('qm1', 1), false));
  });

  it('a send back keeps the marks and clears Fouls checked', async () => {
    await good(check('qm1'));
    await good(d.desk.post('/api/review/return', { matchKey: 'qm1', reason: 'Recount.' }));
    const v = await view('qm1');
    expect(v.dqMarks).toEqual([redTeam('qm1')]);
    expect(v.foulsChecked).toBeNull();
    // Pressed twice, it goes back once: no second pair of entries in the log.
    const seq = core.state().meta.lastSeq;
    for (const reason of ['Recount.', '']) {
      const twice = await d.desk.post('/api/review/return', { matchKey: 'qm1', reason });
      expect([twice.status, twice.body.says]).toEqual([200, 'Qualification 1 is with the scorers.']);
    }
    // The live score follows on its own timer and writes a line of its own.
    expect(core.log.events.filter((ev) => ev.seq > seq && ev.type !== 'score.realtime').map((ev) => ev.type)).toEqual([]);
    expect(core.state().scoring.returns?.qm1).toBe(1);
    for (const st of STATIONS) await good(send('qm1', st));
  });

  it('a desk commit asks when the fouls were not checked, then commits the marks, and the log names the desk', async () => {
    const team = redTeam('qm1');
    // A list that is not the one on record is never committed.
    const stale = await d.desk.post('/api/review/commit', { matchKey: 'qm1', screen: 'desk', dq: [] });
    expect(stale.status).toBe(409);
    expect(stale.body.says).toMatch(/disqualified teams changed/i);
    // The same for the scores, and then nothing of it is saved.
    const { totals } = (await d.ref.get('/api/review?match=qm1')).body.view;
    const older = await d.ref.post('/api/review/commit', { matchKey: 'qm1', screen: 'headReferee', dq: [team], totals: { ...totals, red: totals.red + 1 } });
    expect([older.status, older.body.says]).toEqual([409, 'The score changed since this screen showed it. Check it, then commit again.']);
    const asked = await d.desk.post('/api/review/commit', { matchKey: 'qm1', screen: 'desk', dq: [team], totals });
    expect(asked.status).toBe(409);
    expect(asked.body).toMatchObject({ code: 'confirm', says: 'The fouls for this match are not marked as checked. Ask the head referee to mark them, or commit anyway.' });
    expect(core.state().scoring.results.qm1).toBeUndefined();
    // Even with an Official signed in on the desk computer, the desk committed it.
    await good(d.desk.post('/api/session/sign-in', { role: 'official', code: CODE }));
    await good(d.desk.post('/api/review/commit', { matchKey: 'qm1', screen: 'desk', dq: [team], confirm: true }));
    await good(d.desk.post('/api/session/end', { role: 'official' }));
    expect(core.state().scoring.results.qm1!.sides[0]!.disqualified).toEqual([team]);
    expect(core.state().scoring.committedBy).toEqual({ qm1: 'desk' });
    expect(core.state().scoring.dqMarks).toEqual({});
    expect(core.state().scoring.foulsChecked ?? {}).toEqual({});
    const late = await d.ref.post('/api/review/adjust', { matchKey: 'qm1', values: { 's.red.minorFouls': 1 }, reason: 'Too late.' });
    expect(late.body.says).toMatch(/only through a correction/);
  });

  it("the head referee's own commit counts as checked, and is named", async () => {
    await good(d.desk.post('/api/match/post', { matchKey: 'qm1' }));
    await start('qm2');
    await finish('qm2');
    await good(d.ref.post('/api/review/commit', { matchKey: 'qm2', screen: 'headReferee', dq: [] }));
    expect(core.state().scoring.committedBy!.qm2).toBe('official');
  });

  it('a replay clears the marks and Fouls checked', async () => {
    await good(d.desk.post('/api/match/post', { matchKey: 'qm2' }));
    await start('qm3');
    await finish('qm3');
    await good(mark(d.ref, 'qm3', redTeam('qm3')));
    await good(check('qm3'));
    await good(d.ref.post('/api/match/replay', { matchKey: 'qm3' }));
    expect(core.state().scoring.dqMarks!.qm3).toBeUndefined();
    expect(core.state().scoring.foulsChecked!.qm3).toBeUndefined();
    await start('qm3');
    await good(d.desk.post('/api/match/end', { matchKey: 'qm3' }));
    expect(await view('qm3')).toMatchObject({ dqMarks: [], foulsChecked: null });
  });

  it('lists the values nobody touched from what the tablets sent, and the stations whose part will stand', async () => {
    // Zero sent on purpose is touched; a value left out is not.
    await good(send('qm3', 'red', { 's.red.autoGears': 0, 's.red.teleopGears': 4 }));
    await good(send('qm3', 'blue', { 's.blue.autoGears': 1 }, false));
    const said = await good(d.desk.post('/api/review/lost', { matchKey: 'qm3', stationId: 'blue', reason: 'Battery died.' }));
    expect(said.says).toBe('Blue scorer is marked lost for Qualification 3. What it sent, 1 of 6 values, stays in the score. The rest count as zero.');
    const v = await view('qm3');
    const red = v.entered.find((x: { stationId: string }) => x.stationId === 'red');
    expect(red).toEqual({ stationId: 'red', entered: 2, total: 6, refereeSet: 0, refereeChanged: 0, untouched: ['r.red.red1.autoLeave', 'r.red.red2.autoLeave', 'r.red.red1.park', 'r.red.red2.park'] });
    // One the head referee set is no longer open, but the tablet still sent 2 of 6.
    await good(d.ref.post('/api/review/adjust', { matchKey: 'qm3', values: { 'r.red.red1.park': true }, reason: 'Saw it park.' }));
    const after = (await view('qm3')).entered.find((x: { stationId: string }) => x.stationId === 'red');
    expect(after).toMatchObject({ entered: 2, total: 6 });
    expect(after.untouched).not.toContain('r.red.red1.park');
    // Once the head referee set or changed them, a lost station's values no longer count as zero.
    const blue = Object.fromEntries(Object.keys(v.paths).filter((p) => p.includes('.blue.') && v.paths[p].entry !== 'headReferee').map((p) => [p, v.paths[p].kind === 'boolean' ? true : 7]));
    expect(Object.keys(blue)).toHaveLength(6);
    await good(d.ref.post('/api/review/adjust', { matchKey: 'qm3', values: blue, reason: 'Counted Blue by hand.' }));
    expect((await view('qm3')).entered.find((x: { stationId: string }) => x.stationId === 'blue')).toEqual({ stationId: 'blue', entered: 1, total: 6, refereeSet: 5, refereeChanged: 1, untouched: [] });
    const again = await good(d.desk.post('/api/review/lost', { matchKey: 'qm3', stationId: 'blue', reason: 'Still dead.' }));
    expect(again.says).toBe('Blue scorer is marked lost for Qualification 3. It sent 1 of 6 values, and the head referee changed 1 of them. The head referee set the rest.');
    expect(v.paths['r.red.red1.park'].team).toBe(redTeam('qm3'));
    expect(v.paths['s.red.autoGears'].team).toBeNull();
  });

  it('survives a restart, and the state replays the same from the log', async () => {
    const team = redTeam('qm3');
    await good(mark(d.ref, 'qm3', team));
    await good(check('qm3'));
    // A live score line can still be on its way to the disk.
    const events = [...core.log.previous, ...core.log.events, ...core.log.waiting];
    expect(canonicalize(replay(events))).toBe(canonicalize(core.state()));
    await core.close();
    core = await boot('main');
    expect(core.state().scoring.dqMarks!.qm3).toEqual([team]);
    expect(core.state().scoring.foulsChecked!.qm3).toMatchObject({ byRole: 'official' });
  }, 60_000);
});

describe('a recount against the head referee\'s own value', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  let seq = 0;
  const GEARS = 's.red.autoGears';

  const good = async (p: Promise<{ status: number; body: any }>) => {
    const r = await p;
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  const view = async (k: string) => (await good(d.ref.get(`/api/review?match=${k}`))).view;
  const send = (k: string, st: Station, values: Record<string, unknown> = {}, final = true) =>
    good(d.tablets[st].post('/api/score/entry', { matchKey: k, stationId: st, device: `tablet-${st}`, seq: ++seq, values, ...(final ? { final: true, returns: core.state().scoring.returns?.[k] ?? 0 } : {}) }));
  const set = (k: string, values: Record<string, unknown>, who = d.ref, more: Record<string, unknown> = {}) => who.post('/api/review/adjust', { matchKey: k, values, reason: 'Counted it myself.', ...more });
  const back = (k: string) => good(d.ref.post('/api/review/return', { matchKey: k, reason: 'Recount Red.' }));
  const commit = (k: string) => d.ref.post('/api/review/commit', { matchKey: k, screen: 'headReferee', dq: [] });
  /** Plays a match to the review, with Red's gears as sent. */
  const play = async (k: string, gears?: number) => {
    for (const st of STATIONS) await good(d.tablets[st].post('/api/score/presence', { stationId: st }));
    await good(d.desk.post('/api/match/load', { matchKey: k }));
    await good(d.desk.post('/api/match/start', { matchKey: k }));
    await good(d.desk.post('/api/match/end', { matchKey: k }));
    for (const st of STATIONS) await send(k, st, st === 'red' && gears !== undefined ? { [GEARS]: gears } : {});
  };
  const done = async (k: string) => {
    await good(commit(k));
    await good(d.desk.post('/api/match/post', { matchKey: k }));
  };

  beforeAll(async () => {
    core = await boot('recount');
    d = await setUp(core);
  }, 60_000);
  afterAll(async () => {
    await core.close();
  });

  it('asks when the scorer sends another value after a send back, and one value settles it', async () => {
    await play('qm1', 3);
    await good(set('qm1', { [GEARS]: 4, 's.blue.minorFouls': 1 }));
    expect((await view('qm1')).blockers).toEqual([]);
    await back('qm1');
    await send('qm1', 'blue');
    await send('qm1', 'field');
    await send('qm1', 'red', { [GEARS]: 6 });
    const v = await view('qm1');
    expect(v.differences).toEqual([{ path: GEARS, label: 'Red: Gears scored in AUTO', settled: false, values: [{ stationId: 'headReferee', value: 4 }, { stationId: 'red', value: 6 }] }]);
    expect(v.blockers).toEqual(['The head referee and a scorer differ on Red: Gears scored in AUTO (Head referee: 4, Red scorer: 6). Choose the value on the head referee panel.']);
    expect((await commit('qm1')).status).toBe(409);
    // The question follows from the log alone.
    expect(canonicalize(replay([...core.log.previous, ...core.log.events, ...core.log.waiting]))).toBe(canonicalize(core.state()));
    // The same value again is an answer too.
    await good(set('qm1', { [GEARS]: 4 }));
    expect(await view('qm1')).toMatchObject({ differences: [], blockers: [], flat: { [GEARS]: 4 } });
    // A foul never answers it, and never asks.
    await back('qm1');
    for (const st of STATIONS) await send('qm1', st, st === 'red' ? { [GEARS]: 6 } : {});
    await good(set('qm1', { 's.blue.minorFouls': 2 }));
    expect((await view('qm1')).differences.map((x: { path: string }) => x.path)).toEqual([GEARS]);
    await good(set('qm1', { [GEARS]: 6 }));
    expect((await view('qm1')).refereeValues).toEqual([{ path: GEARS, label: 'Red: Gears scored in AUTO', value: 6, said: [{ stationId: 'red', value: 6 }] }]);
    await done('qm1');
    expect((await view('qm1')).differences).toEqual([]);
  }, 60_000);

  it('does not ask for the same value, and asks again when the scorer changes a value after the head referee chose', async () => {
    await play('qm2', 3);
    await good(set('qm2', { [GEARS]: 4 }));
    // Sent again as it was when the head referee set 4, with no send back: nothing new.
    await send('qm2', 'red', { [GEARS]: 3 });
    expect((await view('qm2')).differences).toEqual([]);
    await back('qm2');
    for (const st of STATIONS) await send('qm2', st, st === 'red' ? { [GEARS]: 4 } : {});
    expect(await view('qm2')).toMatchObject({ differences: [], blockers: [] });
    await send('qm2', 'red', { [GEARS]: 7 });
    expect((await view('qm2')).differences).toHaveLength(1);
    // Dropped: the scorer's value counts, and the fouls stay.
    await good(set('qm2', { 's.red.majorFouls': 1 }));
    await good(set('qm2', { [GEARS]: null }, d.desk));
    const v = await view('qm2');
    expect(v).toMatchObject({ differences: [], blockers: [], refereeValues: [], flat: { [GEARS]: 7, 's.red.majorFouls': 1 } });
    await done('qm2');
  }, 60_000);

  it('refuses a value set from a panel that has not shown the scorer\'s newest one', async () => {
    await play('qm3', 3);
    await send('qm3', 'red', { [GEARS]: 6 });
    const stale = await set('qm3', { [GEARS]: 4 }, d.ref, { saw: { [GEARS]: { red: 3 } } });
    expect(stale.status).toBe(409);
    expect(stale.body.says).toBe('There is a newer value for Red: Gears scored in AUTO. Check it, then set the value again.');
    expect((await view('qm3')).flat[GEARS]).toBe(6);
    expect(stale.body.code).toBe('newerValue');
    await good(set('qm3', { [GEARS]: 4 }, d.ref, { saw: { [GEARS]: { red: 6 } } }));
    // Another head referee page set 4 since: its value is never replaced unseen either.
    const second = await set('qm3', { [GEARS]: 8 }, d.desk, { saw: { [GEARS]: { red: 6 } } });
    expect([second.status, second.body.code]).toEqual([409, 'newerValue']);
    expect((await view('qm3')).flat[GEARS]).toBe(4);
    // A drop has the same check: another panel's newer value, or a scorer's, is never dropped or let in unseen.
    const drop = (headReferee: number, red: number) => set('qm3', { [GEARS]: null }, d.desk, { saw: { [GEARS]: { headReferee, red } } });
    await good(set('qm3', { [GEARS]: 5 }));
    for (const [hr, red] of [[4, 6], [5, 3]] as const) {
      const old = await drop(hr, red);
      expect(old.status).toBe(409);
      expect(old.body.says).toBe('The value for Red: Gears scored in AUTO changed after this screen showed it. Check it, then press Drop again.');
    }
    expect((await view('qm3')).flat[GEARS]).toBe(5);
    await good(drop(5, 6));
    expect((await view('qm3')).flat[GEARS]).toBe(6);
    // Dropped already on another panel: nothing is left to refuse.
    await good(drop(5, 6));
    await good(set('qm3', { [GEARS]: 4 }));
    expect((await view('qm3')).blockers).toEqual([]);
    await back('qm3');
    await send('qm3', 'red', { [GEARS]: 6 });
    // A restart keeps the open question.
    const before = canonicalize(core.state().scoring);
    await core.close();
    core = await boot('recount');
    expect(canonicalize(core.state().scoring)).toBe(before);
    expect(core.state().scoring.entries.qm3!.headReferee!.over![GEARS]).toEqual({ said: { red: 6 }, returns: {} });
    expect(core.state().scoring.entries.qm3!.red!.returns).toBe(1);
  }, 60_000);
});
