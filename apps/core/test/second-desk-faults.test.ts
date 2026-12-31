/**
 * The second desk when things go wrong: a disk that refuses or hangs, power that goes, a sign-in sent twice, and a
 * network full of requests. The real core, over its own HTTPS address, on a disk the test holds.
 */

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, request } from 'node:https';
import { connect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../src/core.js';
import { toPem } from '../src/desk/x509.js';
import { ROUTES } from '../src/routes.js';
import { Device } from './device.js';
import { disk, until, useHeldDisk, within } from './held-disk.js';

const CODE = 'gw-admin-71x';
const AWAY = '127.0.0.2';
const SETTINGS = { eventKey: 'second-faults', name: 'Second shop', shortName: 'Second', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] };

let root: string;
let core: RunningCore;
let port: number;
let ca: string;
let putBack: () => void;
const main = new Device(() => `http://127.0.0.1:${core.port}`);

type Reply = { status: number; body: any; text: string };

/** One browser on another computer: HTTPS only, with its own cookies. */
class Away {
  cookies = new Map<string, string>();
  /** `from`: the address it comes from. */
  constructor(readonly from?: string, readonly agent: Agent | false = false) {}
  send(method: string, path: string, data?: unknown): Promise<Reply> {
    return new Promise((done, no) => {
      const text = data === undefined ? '' : JSON.stringify(data);
      const headers = { host: `${AWAY}:${port}`, cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...(data === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) }) };
      const req = request({ host: AWAY, port, path, method, ca, agent: this.agent, headers, ...(this.from ? { localAddress: this.from } : {}) }, (res) => {
        for (const c of res.headers['set-cookie'] ?? []) {
          const [name, value] = c.split(';')[0]!.split('=');
          if (value) this.cookies.set(name!, value);
          else this.cookies.delete(name!);
        }
        let got = '';
        res.on('data', (d) => (got += d));
        res.on('end', () => {
          let body: any = null;
          try {
            body = JSON.parse(got);
          } catch {
            // Not JSON.
          }
          done({ status: res.statusCode!, body, text: got });
        });
      });
      req.on('error', no);
      req.end(text);
    });
  }
  get = (path: string) => this.send('GET', path);
  post = (path: string, data: unknown = {}) => this.send('POST', path, data);
  signIn = (name = 'Field laptop') => this.post('/api/session', { role: 'desk', code: CODE, secondDesk: true, name });
}

const good = (r: { status: number; body: any }) => {
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const turn = (on: boolean) => main.post('/api/settings/second-desk', { on, ...(on ? { adminCode: CODE } : {}) });
const desks = async () => (good(await main.get('/api/desk')).sessions as Array<{ ref: string; desk?: string }>).filter((s) => s.desk);
const machineFile = (name: string) => JSON.parse(readFileSync(join(root, 'machine', name), 'utf8'));
const deskAway = async (from?: string) => {
  const d = new Away(from);
  good(await d.signIn());
  good(await d.get('/api/desk'));
  return d;
};
const boot = async (dir: string, lan = true) => {
  core = await startCore(
    { dataDir: join(dir, 'data'), settingsDir: join(dir, 'machine'), lan, surfacesDir: null, uiDir: join(root, 'ui'), host: '127.0.0.1', port: 0, eventKey: 'second-faults', program: 'ftc', version: 'test' },
    { saveRetryMs: 50, defaultBackupDir: null, lanHooks: { interfaces: () => [{ name: 'test', address: AWAY, looksLikeField: false }], teamTools: () => [] } },
  );
  if (lan) {
    port = Number(new URL(core.lan().endpoints[0]!.url).port);
    ca = toPem(core.lan().tls!.caDer);
  }
};
/** The power goes: a core starts on what the disk has at this moment. */
const powerLoss = async () => {
  const kept = join(root, `kept-${Math.random().toString(36).slice(2)}`);
  for (const d of ['data', 'machine']) cpSync(join(root, d), join(kept, d), { recursive: true, filter: (f) => !/\.lock$/.test(f) });
  disk.reset();
  await core.close();
  for (const d of ['data', 'machine']) {
    rmSync(join(root, d), { recursive: true, force: true });
    cpSync(join(kept, d), join(root, d), { recursive: true });
  }
  await boot(root);
};

beforeAll(async () => {
  putBack = useHeldDisk();
  root = mkdtempSync(join(tmpdir(), 'openarena-second-faults-'));
  mkdirSync(join(root, 'ui'));
  writeFileSync(join(root, 'ui', 'index.html'), '<!doctype html><title>desk</title>');
  await boot(root, false);
  good(await main.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
  good(await main.post('/api/event/settings', { settings: SETTINGS }));
  good(await main.post('/api/wizard/finish'));
  good(await main.post('/api/settings/network', { bindings: [{ address: AWAY, category: 'production' }] }));
  await core.close();
  await boot(root);
}, 60_000);
beforeEach(async () => void good(await turn(true)));
afterEach(() => disk.reset());
afterAll(async () => {
  disk.reset();
  await core.close();
  putBack();
  rmSync(root, { recursive: true, force: true });
});

const refuseFile = (name: string) => (disk.refusePlace = (file) => file.endsWith(name));

describe('a disk that refuses', () => {
  it('off is saved as soon as the disk takes it, with nobody asking again', async () => {
    await deskAway();
    refuseFile('settings.json');
    const r = await turn(false);
    expect(r.status).toBe(500);
    expect(good(await main.get('/api/desk')).secondDesk.on).toBe(false);
    expect(machineFile('settings.json').secondDesk).toBe(true);
    disk.reset();
    await until(() => machineFile('settings.json').secondDesk === false, 2000);
  });

  it('that late save never undoes a later turn on', async () => {
    refuseFile('settings.json');
    expect((await turn(false)).status).toBe(500);
    disk.reset();
    good(await turn(true));
    await new Promise((r) => setTimeout(r, 300));
    expect(good(await main.get('/api/desk')).secondDesk.on).toBe(true);
    expect(machineFile('settings.json').secondDesk).toBe(true);
  });

  it('a second desk that was signed out stays out after a restart, once the disk is back', async () => {
    const d = await deskAway();
    refuseFile('sessions.json');
    const r = await main.post('/api/settings/second-desk/end', { ref: (await desks()).at(-1)!.ref });
    expect(r).toMatchObject({ status: 500, body: { says: expect.stringContaining('signed out now, but OpenArena could not save that') } });
    expect((await d.get('/api/desk')).status).toBe(401);
    disk.reset();
    await new Promise((done) => setTimeout(done, 400));
    await powerLoss();
    expect((await d.get('/api/desk')).status).toBe(401);
  }, 30_000);

  it('an old sign-in the disk never lost is worth nothing once the switch is on again', async () => {
    const d = await deskAway();
    refuseFile('sessions.json');
    // The switch itself was saved.
    good(await turn(false));
    await powerLoss();
    expect(good(await main.get('/api/desk')).secondDesk.on).toBe(false);
    good(await turn(true));
    expect((await d.get('/api/desk')).status).toBe(401);
  }, 30_000);
});

describe('power that goes', () => {
  it('right after an answer: the sign-in, the sign-out, and off are all as they were told', async () => {
    const [a, b] = [await deskAway(), new Away()];
    good(await b.signIn('Second laptop'));
    await powerLoss();
    good(await a.get('/api/desk'));
    good(await b.get('/api/desk'));
    good(await main.post('/api/settings/second-desk/end', { ref: (await desks()).find((s) => s.desk === 'Second laptop')!.ref }));
    await powerLoss();
    good(await a.get('/api/desk'));
    expect((await b.get('/api/desk')).status).toBe(401);
    good(await turn(false));
    await powerLoss();
    expect((await a.get('/api/desk')).status).toBe(403);
    expect(await desks()).toEqual([]);
  }, 60_000);

  it('while the turn off or a sign-in is still being saved: the core starts, and nobody is in who was not', async () => {
    const d = await deskAway();
    disk.only = /machine[\\/]/;
    disk.hold = true;
    const off = turn(false).catch(() => null);
    const late = new Away();
    const signIn = late.signIn('Late').catch(() => null);
    await new Promise((r) => setTimeout(r, 400));
    await powerLoss();
    await Promise.all([off, signIn]);
    expect((await late.get('/api/desk')).status).not.toBe(200);
    // The answer never came, so the desk may still be on. Off again ends it.
    good(await turn(false));
    expect((await d.get('/api/desk')).status).toBe(403);
  }, 30_000);
});

describe('a disk that hangs', () => {
  it('a turn on that is still being saved wins over an older turn off that is still owed', async () => {
    refuseFile('settings.json');
    expect((await turn(false)).status).toBe(500);
    disk.reset();
    disk.only = /settings\.json/;
    disk.hold = true;
    const on = turn(true);
    await new Promise((r) => setTimeout(r, 400));
    disk.release();
    good(await on);
    await new Promise((r) => setTimeout(r, 300));
    expect(good(await main.get('/api/desk')).secondDesk.on).toBe(true);
    expect(machineFile('settings.json').secondDesk).toBe(true);
  });

  it('off counts while the turn on is still being saved, and stays', async () => {
    good(await turn(false));
    disk.only = /settings\.json/;
    disk.hold = true;
    const on = turn(true);
    await new Promise((r) => setTimeout(r, 300));
    const off = turn(false);
    await new Promise((r) => setTimeout(r, 100));
    expect(good(await main.get('/api/desk')).secondDesk.on).toBe(false);
    disk.release();
    expect((await on).status).toBe(409);
    good(await off);
    expect(good(await main.get('/api/desk')).secondDesk.on).toBe(false);
    expect(machineFile('settings.json').secondDesk).toBe(false);
  });

  it('Stop All and Emergency from a second desk act and answer, also when it was just turned off', async () => {
    const d = await deskAway();
    const running = good(await main.post('/api/practice/open', { fieldId: '1', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] })).result.matchKey;
    good(await main.post('/api/match/start', { matchKey: running }));
    disk.only = /./;
    disk.hold = true;
    const off = turn(false);
    await until(async () => (await within(d.get('/api/desk'), 1000)) !== 'pending');
    const stop = await within(d.post('/api/robot/stop-all', { press: { id: 'p1', at: Date.now(), copy: 1 } }), 3000);
    expect(stop).toMatchObject({ status: 200, body: { aborted: [running], saved: false } });
    const raise = await within(d.post('/api/emergency/raise', { confirm: true, kind: 'hold' }), 3000);
    expect(raise).toMatchObject({ status: 200 });
    disk.release();
    good(await off);
    good(await main.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId }));
  }, 20_000);

  it('a change of a second desk that waits behind another save is refused once it is turned off', async () => {
    const d = await deskAway();
    good(await d.post('/api/session', { role: 'admin', code: CODE }));
    disk.only = /teams\.json/;
    disk.hold = true;
    const first = main.post('/api/teams/import', { csv: 'number,displayName\n99901,Fixture A' });
    await new Promise((r) => setTimeout(r, 100));
    const late = d.post('/api/teams/import', { csv: 'number,displayName\n99977,Fixture Late' });
    await new Promise((r) => setTimeout(r, 200));
    good(await turn(false));
    disk.release();
    good(await first);
    expect((await late).status).toBe(401);
    expect(core.state().teams.order).not.toContain('99977');
  });

  it('a switch it turned off is on again when that change is refused, and works after it', async () => {
    const turnTo = (rankings: boolean) => main.post('/api/event/crowd', { change: { on: { rankings } } });
    const on = async () => {
      const { live, settings } = good(await main.get('/api/crowd'));
      return { off: live.off, page: settings.on.rankings, screens: good(await main.get('/api/public-state')).screens.crowd.on.rankings };
    };
    good(await turnTo(true));
    const d = await deskAway();
    disk.only = /teams\.json/;
    disk.hold = true;
    const first = main.post('/api/teams/import', { csv: 'number,displayName\n99901,Fixture A' });
    await new Promise((r) => setTimeout(r, 100));
    const late = d.post('/api/event/crowd', { change: { on: { rankings: false } } });
    // Off leaves the screens at once, before the change has its turn.
    await until(async () => (await on()).off.includes('rankings'));
    good(await turn(false));
    disk.release();
    good(await first);
    expect((await late).status).toBe(401);
    expect(await on()).toEqual({ off: [], page: true, screens: true });
    good(await turnTo(false));
    expect((await on()).page).toBe(false);
    good(await turnTo(true));
    expect(await on()).toEqual({ off: [], page: true, screens: true });
  });
});

describe('sent again, or in a crowd', () => {
  it('a sign-in sent twice is one desk', async () => {
    good(await turn(false));
    good(await turn(true));
    const d = new Away();
    await d.signIn('x'.repeat(29) + '\u{1F916}');
    d.cookies.delete('fs_session');
    good(await d.signIn('Lost answer'));
    d.cookies.delete('fs_session');
    good(await d.signIn('Lost answer'));
    expect((await desks()).map((s) => s.desk)).toEqual(['Lost answer']);
  });

  it('Stop All gets a connection when strangers took every one there is', async () => {
    const d = await deskAway('127.0.0.5');
    const all: Socket[] = [];
    // Each address gets 300, so it takes seven of them.
    for (const localAddress of Array.from({ length: 7 }, (_, i) => `127.0.0.${i + 7}`)) {
      // Each batch connects before the next is dialed, as in feed-flood.test.ts.
      for (let i = 0; i < 300; i += 20) {
        const batch = Array.from({ length: 20 }, () => connect({ port, host: AWAY, localAddress }).on('error', () => undefined).resume());
        all.push(...batch);
        await Promise.all(batch.map((s) => new Promise((r) => s.once('connect', r).once('close', r))));
      }
    }
    await until(() => all.some((s) => s.destroyed));
    const stop = await d.post('/api/robot/stop-all').then((r) => r.status, (err) => err.code);
    const stranger = await new Away('127.0.0.6').get('/api/health').then((r) => r.status, () => 'refused');
    for (const s of all) s.destroy();
    expect([stop, stranger]).toEqual([200, 'refused']);
  }, 60_000);

  it('Stop All and Emergency go through when the address has used up its reads', async () => {
    const d = await deskAway('127.0.0.5');
    const crowd = new Away('127.0.0.5', new Agent({ keepAlive: true, maxSockets: 60 }));
    let busy = false;
    let over = false;
    const all = Array.from({ length: 60 }, async () => {
      while (!over) if ((await crowd.get('/api/health').catch(() => null))?.status === 429) busy = true;
    });
    await until(() => busy, 40_000);
    const codes: number[] = [];
    for (let i = 0; i < 30; i += 1) codes.push((await d.post('/api/robot/stop-all')).status, (await d.post('/api/emergency/raise', { confirm: true, kind: 'hold' })).status);
    over = true;
    await Promise.all(all);
    expect(codes.filter((c) => c !== 200)).toEqual([]);
    good(await main.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId }));
  }, 60_000);
});

describe('an address that is turned away for too many requests', () => {
  /** Requests sent all at once on one connection, as a page gone wrong does. Done once the core drops it. */
  const pile = (localAddress: string) =>
    new Promise<void>((done) => {
      const s = tlsConnect({ host: AWAY, port, ca, localAddress, checkServerIdentity: () => undefined } as object, () => void s.write(`GET /api/health HTTP/1.1\r\nHost: ${AWAY}:${port}\r\n\r\n`.repeat(400)));
      s.on('error', () => undefined).on('close', () => done()).resume();
    });
  const answer = (d: Away, method: string, path: string, data?: unknown) => d.send(method, path, data).then((r) => r.status, () => 'dropped');

  it('still gets Stop All and Emergency through from its second desk, and nothing else', async () => {
    const d = await deskAway('127.0.0.5');
    await pile('127.0.0.5');
    expect(await answer(d, 'GET', '/api/health')).toBe('dropped');
    expect(await answer(d, 'POST', '/api/robot/stop-all', {})).toBe(200);
    expect(await answer(d, 'POST', '/api/emergency/raise', { confirm: true, kind: 'hold' })).toBe(200);
    expect(await answer(d, 'GET', '/api/desk')).toBe('dropped');
    good(await main.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId }));
    // An address without a second desk gets no connection at all.
    await pile('127.0.0.6');
    expect(await answer(new Away('127.0.0.6'), 'POST', '/api/robot/stop-all', {})).toBe('dropped');
  }, 30_000);

  it('gets a stop through while the pages open there keep asking', async () => {
    const d = await deskAway('127.0.0.11');
    await pile('127.0.0.11');
    let on = true;
    const pages = Array.from({ length: 5 }, async () => {
      while (on) {
        await answer(d, 'GET', '/api/state');
        await new Promise((r) => setTimeout(r, 400));
      }
    });
    await new Promise((r) => setTimeout(r, 4000));
    const got = [];
    for (let i = 0; i < 4; i += 1) got.push(await answer(d, 'POST', '/api/robot/stop-all', {}));
    on = false;
    await Promise.all(pages);
    expect(got).toEqual([200, 200, 200, 200]);
  }, 30_000);

  it('gets only so many connections for its stops, so a flood of them costs the core no more than before', async () => {
    const d = await deskAway('127.0.0.10');
    await pile('127.0.0.10');
    const from = performance.now();
    let open = 0;
    await Promise.all(
      Array.from({ length: 200 }, () => new Promise<void>((done) => {
        const s = tlsConnect({ host: AWAY, port, ca, localAddress: '127.0.0.10', checkServerIdentity: () => undefined } as object, () => {
          open += 1;
          s.write(`GET /api/health HTTP/1.1\r\nHost: ${AWAY}:${port}\r\n\r\n`);
        });
        s.on('error', () => undefined).on('close', () => done()).resume();
      })),
    );
    // 20, then 20 a second.
    expect(open).toBeLessThanOrEqual(21 + ((performance.now() - from) / 1000) * 20);
    // The allowance fills up again while the address stays away.
    await new Promise((r) => setTimeout(r, 1000));
    expect(await answer(d, 'POST', '/api/robot/stop-all', {})).toBe(200);
    expect(await answer(d, 'GET', '/api/health')).toBe('dropped');
  }, 30_000);
});

describe('what stays on the OpenArena computer', () => {
  it('no folder path in any answer, also with a backup folder of its own', async () => {
    const d = await deskAway();
    good(await d.post('/api/session', { role: 'admin', code: CODE }));
    const folder = mkdtempSync(join(tmpdir(), 'openarena-usb-'));
    good(await main.post('/api/backup/location', { path: folder, label: 'USB' }));
    good(await main.post('/api/backup/now'));
    const paths = [root, folder].map((f) => JSON.stringify(f).slice(1, -1).toLowerCase());
    for (const r of ROUTES.filter((x) => x.method === 'GET' && !x.path.includes('*'))) {
      const { text } = await d.get(r.path);
      expect(paths.filter((p) => text.toLowerCase().includes(p)), r.path).toEqual([]);
    }
    rmSync(folder, { recursive: true, force: true });
  }, 30_000);
});

describe('a codes file that cannot be read', () => {
  it('Stop All still goes through from a desk that is signed in', async () => {
    const d = await deskAway();
    await core.close();
    for (const f of ['codes.json', 'codes.json.bak']) writeFileSync(join(root, 'machine', f), '{');
    await boot(root);
    const r = await d.post('/api/robot/stop-all');
    expect(r.status).toBe(200);
  }, 30_000);
});
