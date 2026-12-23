/**
 * A committed result waits for the desk to post it. Until then the public
 * state and the public events keep the last posted results, rankings, and
 * bracket, while the desk and the head referee work with the new ones.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { AnyEnvelope } from '@openarena/event-log';
import { initialState, type OpenArenaState } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { publicState } from '../src/http.js';
import { Device } from './device.js';

const CODE = 'gw-admin-71x';
const TEAMS_CSV = ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n');
const SETTINGS = {
  eventKey: 'shop-unposted',
  name: 'Shop unposted',
  shortName: 'Unposted',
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
  fields: [{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'Field 2' }],
};
const STATIONS = ['red', 'blue', 'field'] as const;

describe('a committed result that is not posted yet', () => {
  let root: string;
  let core: RunningCore;
  let desk: Device;
  let ref: Device;
  let viewer: Device;
  let tablets: Record<(typeof STATIONS)[number], Device>;
  let seq = 0;
  /** Every event a screen that is not signed in got. */
  const heard: AnyEnvelope[] = [];

  const good = async (p: Promise<{ status: number; body: any }>) => {
    const r = await p;
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  const boot = () =>
    startCore(
      { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'shop-unposted', program: 'ftc', version: 'test' },
      { loopbackIsDesk: false },
    );
  /** What anyone on the network gets. */
  const pub = async () => good(viewer.get('/api/public-state'));
  const feed = async () => (await good(viewer.get('/api/feed?afterSeq=0'))).events as AnyEnvelope[];
  const score = async (k: string, gears: number) => {
    for (const st of STATIONS) await good(tablets[st].post('/api/score/presence', { stationId: st }));
    await good(desk.post('/api/match/load', { matchKey: k, fieldId: '1' }));
    await good(desk.post('/api/match/start', { matchKey: k }));
    await good(desk.post('/api/match/end', { matchKey: k }));
    for (const st of STATIONS) {
      await good(tablets[st].post('/api/score/entry', { matchKey: k, stationId: st, device: `tablet-${st}`, seq: ++seq, values: st === 'red' ? { 's.red.teleopGears': gears } : {}, final: true, returns: 0 }));
    }
    await good(ref.post('/api/review/commit', { matchKey: k, screen: 'headReferee', dq: [] }));
  };
  /** Public state as a device on the network gets it: an address that is not this computer's own. */
  const fromAway = (path: string, who?: Device) =>
    new Promise<any>((done, no) => {
      get({ host: '127.0.0.1', port: core.port, path, localAddress: '127.0.0.9', headers: { cookie: [...(who?.cookies ?? [])].map(([k, v]) => `${k}=${v}`).join('; ') } }, (res) => {
        let text = '';
        res.on('data', (d) => (text += d));
        res.on('end', () => done(JSON.parse(text)));
      }).on('error', no);
    });
  const post = (k: string) => good(desk.post('/api/match/post', { matchKey: k }));
  const ofMatch = (events: AnyEnvelope[], type: string, k: string) => events.filter((e) => e.type === type && (e.data as { matchKey?: string }).matchKey === k);

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-unposted-'));
    core = await boot();
    const base = () => `http://127.0.0.1:${core.port}`;
    const admin = new Device(base);
    await good(admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
    await good(admin.post('/api/event/settings', { settings: SETTINGS }));
    await good(admin.post('/api/wizard/finish'));
    await good(admin.post('/api/teams/import', { csv: TEAMS_CSV }));
    const gen = await good(admin.post('/api/schedule/generate', { matchesPerTeam: 4, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 }));
    await good(admin.post('/api/schedule/publish', { draftId: gen.result.draftId, acceptFailedChecks: true }));
    const signedIn = async (role: string) => {
      const x = new Device(base);
      await good(x.post('/api/session/sign-in', { role, code: CODE }));
      return x;
    };
    desk = await signedIn('desk');
    ref = await signedIn('official');
    tablets = { red: await signedIn('scorer'), blue: await signedIn('scorer'), field: await signedIn('scorer') };
    viewer = new Device(base);
    const ws = new WebSocket(`ws://127.0.0.1:${core.port}/ws?surface=pit`);
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.t === 'hello') ws.send(JSON.stringify({ t: 'resume', stream: msg.stream, afterSeq: msg.lastSeq }));
      if (msg.t === 'event') heard.push(msg.event);
      if (msg.t === 'events') heard.push(...msg.events);
    });
    await new Promise((done) => ws.once('open', done));
  }, 60_000);
  afterAll(async () => {
    await core.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('the first match changes nothing public until it is posted, though it reads as committed', async () => {
    await score('qm1', 5);
    const before = await pub();
    expect(before.matches.byKey.qm1.state).toBe('committed');
    expect(before.results).toEqual({});
    expect(before.rankings.standings).toBeNull();
    expect((await feed()).map((e) => e.type)).not.toContain('score.final');
    expect((await feed()).map((e) => e.type)).not.toContain('rankings.updated');
    // The desk and the head referee have it all.
    expect(core.state().rankings.standings!.asOfMatch).toBe('qm1');
    expect((await good(ref.get('/api/review?match=qm1'))).view.result.sides[0].score).toBeGreaterThan(0);
    await post('qm1');
    const after = await pub();
    expect(after.results.qm1.sides[0].score).toBeGreaterThan(0);
    expect(after.rankings).toEqual(core.state().rankings);
    expect(ofMatch(await feed(), 'score.final', 'qm1')).toHaveLength(1);
    expect((await feed()).map((e) => e.type)).toContain('rankings.updated');
  });

  it('keeps the last posted rankings through a commit, a correction before the post, and a restart', async () => {
    const posted = (await pub()).rankings;
    await score('qm2', 9);
    expect((await pub()).rankings).toEqual(posted);
    expect((await pub()).results.qm2).toBeUndefined();
    await good(ref.post('/api/correction', { matchKey: 'qm2', values: { 's.red.teleopGears': 11 }, reason: 'Recounted the gears.', confirm: true }));
    expect((await pub()).rankings).toEqual(posted);
    expect(ofMatch(await feed(), 'score.corrected', 'qm2')).toEqual([]);
    // A correction to a result already posted shows at once, without the one that waits.
    await good(ref.post('/api/correction', { matchKey: 'qm1', values: { 's.red.teleopGears': 7 }, reason: 'Recounted the gears.', confirm: true }));
    const corrected = await pub();
    expect(corrected.results.qm1).toMatchObject({ sides: core.state().scoring.results.qm1!.sides });
    expect(corrected.results.qm2).toBeUndefined();
    expect(corrected.rankings.standings.asOfMatch).toBe('qm1');
    expect(corrected.rankings).not.toEqual(posted);
    expect(ofMatch(await feed(), 'score.corrected', 'qm1')).toHaveLength(1);
    // Nothing a live screen heard gave qm2 away.
    expect(ofMatch(heard, 'match.committed', 'qm2')).toHaveLength(1);
    expect(ofMatch(heard, 'score.final', 'qm2')).toEqual([]);
    expect(ofMatch(heard, 'score.corrected', 'qm2')).toEqual([]);
    expect(heard.filter((e) => e.type === 'rankings.updated')).toEqual([]);

    await core.close();
    core = await boot();
    expect((await pub()).rankings).toEqual(corrected.rankings);
    expect((await pub()).results.qm2).toBeUndefined();
    await post('qm2');
    expect((await pub()).rankings).toEqual(core.state().rankings);
    expect((await pub()).results.qm2.sides).toHaveLength(2);
  }, 60_000);

  it('gives the desk preview the unposted result, and nobody else', async () => {
    await score('qm3', 4);
    const path = '/api/public-state?unposted=1';
    expect((await fromAway(path, desk)).results.qm3).toBeDefined();
    expect((await fromAway(path, ref)).rankings).toEqual(core.state().rankings);
    expect((await fromAway(path)).results.qm3).toBeUndefined();
    expect((await fromAway(path, tablets.red)).results.qm3).toBeUndefined();
    expect((await good(desk.get('/api/public-state'))).results.qm3).toBeUndefined();
  });

  it('holds only a match waiting on its field: linked mode, practice, and one passed by never wait', () => {
    const state = core.state();
    const pack = core.engine.pack();
    const with3 = (patch: (s: OpenArenaState) => OpenArenaState) => publicState(patch(state), {}, pack);
    expect(with3((s) => s).results.qm3).toBeUndefined();
    expect(with3((s) => ({ ...s, mode: { ...s.mode, fieldMode: 'linked' } })).results.qm3).toBeDefined();
    // An older version could leave a match committed for good and go on with the next one.
    const passed = with3((s) => ({ ...s, matches: { ...s.matches, onField: { '1': 'qm4' } } }));
    expect(passed.results.qm3).toBeDefined();
    expect(passed.rankings).toEqual(state.rankings);
    const record = state.matches.byKey.qm3!;
    const practice = with3((s) => ({ ...s, matches: { ...s.matches, byKey: { ...s.matches.byKey, qm3: { ...record, match: { ...record.match, level: 'practice' } } } } }));
    expect(practice.results.qm3).toBeDefined();
    expect(publicState(initialState()).rankings).toEqual({ standings: null });
  });
});
