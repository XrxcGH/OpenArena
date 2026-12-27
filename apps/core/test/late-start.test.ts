/** A start pressed before a stop and handled after it: slow link, busy core, or a page with an old state. It never starts anything. */

import { request } from 'node:http';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HeldEvent, disk, until, useHeldDisk } from './held-disk.js';

const SIDES = [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }];
const STOPPED = 'Stop All was pressed after this start. Start again if the field is clear.';

describe('a start that arrives after a stop', () => {
  let e: HeldEvent;
  let key: string;
  beforeAll(() => useHeldDisk());
  beforeEach(async () => {
    e = await new HeldEvent().setUp();
    key = (await e.ok('/api/practice/open', { fieldId: '1', sides: SIDES })).result.matchKey;
  });
  afterEach(() => e.end());

  const shown = async (): Promise<string> => (await e.admin.get('/api/state')).body.stops;
  const start = (stops?: string, matchKey = key) => e.admin.post('/api/match/start', { matchKey, ...(stops === undefined ? {} : { stops }) });
  const matchState = (matchKey = key) => e.core.state().matches.byKey[matchKey]!.state;
  const refused = async (stops: string | undefined, why: string): Promise<void> => {
    const r = await start(stops);
    expect([r.status, r.body.says, matchState()]).toEqual([409, why, 'loaded']);
  };

  it('is refused when the request was on its way at the Stop All', async () => {
    const body = JSON.stringify({ matchKey: key, stops: await shown() });
    const answer = new Promise<{ status: number; says: string }>((done, no) => {
      const req = request(`${e.base}/api/match/start`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': body.length, cookie: [...e.admin.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } }, (res) => {
        let text = '';
        res.on('data', (d) => (text += d)).on('end', () => done({ status: res.statusCode!, says: JSON.parse(text).says }));
      });
      req.on('error', no);
      req.write(body.slice(0, 10));
      void e.ok('/api/robot/stop-all').then(() => req.end(body.slice(10)), no);
    });
    expect(await answer).toEqual({ status: 409, says: STOPPED });
    expect(matchState()).toBe('loaded');
  });

  it('starts at the first press once the page shows the stop, also with override', async () => {
    const old = await shown();
    await e.ok('/api/robot/stop-all');
    expect((await e.admin.post('/api/match/start', { matchKey: key, override: true, stops: old })).body.says).toBe(STOPPED);
    expect((await start(await shown())).status).toBe(200);
  });

  it('is refused after an emergency that is over again', async () => {
    const old = await shown();
    await e.ok('/api/emergency/raise', { kind: 'medical', confirm: true });
    await e.ok('/api/emergency/clear', { confirm: true, id: e.core.state().alerts.emergency?.eventId });
    await refused(old, 'The emergency banner went up after this start. Start again if the field is clear.');
    expect((await start(await shown())).status).toBe(200);
  });

  it('is refused after a match was stopped from the desk or the head referee, and loaded again', async () => {
    const old = await shown();
    await e.ok('/api/match/abort', { matchKey: key });
    key = (await e.ok('/api/practice/again', { matchKey: key })).result.matchKey;
    await refused(old, 'A match was stopped after this start. Start again if the field is clear.');
    expect((await start(await shown())).status).toBe(200);
  });

  it('is refused after a hold that is over again', async () => {
    const old = await shown();
    await e.ok('/api/hold/start');
    await e.ok('/api/hold/end');
    await refused(old, 'The event was held after this start. Start again if the field is clear.');
  });

  it('is refused while the Stop All still waits for the disk, and the new value is there at once', async () => {
    const old = await shown();
    disk.hold = true;
    expect(await e.ok('/api/robot/stop-all')).toMatchObject({ ok: true });
    const now = await shown();
    expect(now).not.toBe(old);
    const late = start(old);
    const good = start(now);
    await until(() => matchState() === 'running');
    disk.release();
    expect((await late).body.says).toBe(STOPPED);
    expect((await good).status).toBe(200);
  });

  it('is refused after a restart of the core', async () => {
    const old = await shown();
    await e.ok('/api/robot/stop-all');
    const later = await shown();
    await e.core.close();
    await e.start();
    for (const value of [old, later, '', 'x.9']) await refused(value, 'OpenArena restarted after this start. Start again if the field is clear.');
    // Nor does one with no value forget the Stop All from before the restart.
    await refused(undefined, 'Stop All or an emergency came after this match was loaded. If the field is clear, unload the match, load it again, and start it.');
    expect((await start(await shown())).status).toBe(200);
  });

  it('with no value starts a match loaded since the last Stop All, and no other', async () => {
    await e.ok('/api/robot/stop-all');
    await refused(undefined, 'Stop All or an emergency came after this match was loaded. If the field is clear, unload the match, load it again, and start it.');
    await e.ok('/api/practice/discard', { matchKey: key });
    key = (await e.ok('/api/practice/open', { fieldId: '1', sides: SIDES })).result.matchKey;
    expect((await start()).status).toBe(200);
  });

  it('starts no robot either, and holds up no stop', async () => {
    const old = (await e.admin.get('/api/robot')).body.stops;
    expect(old).toBe(await shown());
    await e.ok('/api/robot/stop-all', { stops: old });
    for (const [action, body] of [['go', {}], ['init-auto', { name: 'A' }], ['new-match', { matchKey: 'P1' }], ['bench-start', { test: 'B0' }], ['setting', { value: 'test' }]] as const) {
      await e.ok('/api/session/sign-in', { role: 'admin', code: 'Kestrel-Harbor-42' });
      const r = await e.admin.post(`/api/robot/${action}`, { ...body, stops: old });
      expect([action, r.status, r.body.says]).toEqual([action, 409, STOPPED]);
      expect((await e.admin.post(`/api/robot/${action}`, { ...body, stops: await shown() })).body.says).not.toBe(STOPPED);
    }
    expect((await e.admin.post('/api/robot/setting', { value: 'off', stops: old })).status).toBe(200);
    expect((await e.admin.post('/api/robot/stop-all', { stops: old })).status).toBe(200);
  });

  it('is refused after a stop of every match that found none running', async () => {
    const old = await shown();
    expect((await e.ok('/api/match/abort')).says).toBe('No match is running.');
    await refused(old, 'A match was stopped after this start. Start again if the field is clear.');
    expect((await start(await shown())).status).toBe(200);
  });

  it('starts no robot after a robot was stopped, and still starts a match', async () => {
    const say = 'A robot was stopped after this was pressed. Press it again if the field is clear.';
    await e.ok('/api/session/sign-in', { role: 'admin', code: 'Kestrel-Harbor-42' });
    const old = await shown();
    let last = old;
    // Also with nothing to stop yet: the press that would start it is still on its way.
    for (const [action, body] of [['team-stop', {}], ['disable', {}], ['bench-abort', {}], ['setting', { value: 'off' }]] as const) {
      await e.admin.post(`/api/robot/${action}`, body);
      for (const go of ['go', 'team-init', 'bench-start']) expect([action, go, (await e.admin.post(`/api/robot/${go}`, { stops: last })).body.says]).toEqual([action, go, say]);
      last = await shown();
      expect((await e.admin.post('/api/robot/go', { stops: last })).body.says).not.toBe(say);
    }
    expect((await start(old)).status).toBe(200);
  });

  it('leaves the state a log gives as it was', async () => {
    await e.ok('/api/robot/stop-all');
    expect(e.core.state()).not.toHaveProperty('stops');
  });
});
