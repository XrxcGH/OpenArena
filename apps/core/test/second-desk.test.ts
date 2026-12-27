/**
 * The desk on a second computer, over a real HTTPS address of another network
 * interface (127.0.0.2), with the core's own certificate. The main desk is a
 * browser on plain loopback.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../src/core.js';
import { AccessStore } from '../src/desk/access.js';
import { SecondDesk, cleanDeskName } from '../src/desk/second-desk.js';
import { toPem } from '../src/desk/x509.js';
import { ROUTES, matchRoute } from '../src/routes.js';
import { Device } from './device.js';

const CODE = 'gw-admin-71x';
const EASY = 'robot2027';
const MAIN_ONLY = 'Do this on the OpenArena computer.';
const AWAY = '127.0.0.2';

/**
 * Every route that answers only this computer, and what a second desk may do with it. A new one goes in here only
 * after somebody thought about it: "no" when in doubt.
 */
const CHOICES: Record<string, 'page' | 'yes' | 'stop' | 'no'> = {
  'GET /app/*': 'page',
  'GET /api/state': 'yes',
  'GET /api/desk': 'yes',
  'GET /api/robot': 'no',
  'POST /api/robot/stop-all': 'stop',
  'POST /api/robot/disable': 'stop',
  'POST /api/robot/team-stop': 'stop',
  'POST /api/robot/bench-abort': 'stop',
  'POST /api/robot/setting': 'yes',
  'POST /api/robot/*': 'no',
  'GET /api/interfaces': 'no',
  'POST /api/wizard/admin-code': 'no',
  'POST /api/wizard/finish': 'no',
  'POST /api/event/settings': 'yes',
  'GET /api/event/rules': 'yes',
  'POST /api/event/rules': 'yes',
  'POST /api/event/rules/fix': 'yes',
  'POST /api/event/mode': 'yes',
  'POST /api/teams/import': 'yes',
  'POST /api/teams/save': 'yes',
  'GET /api/events': 'no',
  'POST /api/events/new': 'no',
  'POST /api/events/open': 'no',
  'POST /api/events/close': 'no',
  'POST /api/events/delete': 'no',
  'GET /api/events/details': 'no',
  'POST /api/core/restart': 'no',
  'POST /api/update/check': 'no',
  'POST /api/codes/change': 'no',
  'POST /api/codes/sign-out': 'yes',
  'POST /api/codes/clear-lockouts': 'yes',
  'POST /api/settings/network': 'no',
  'POST /api/settings/devices-set-up': 'no',
  'POST /api/settings/desk-trust': 'no',
  'POST /api/settings/second-desk': 'no',
  'POST /api/settings/second-desk/end': 'no',
  'POST /api/settings/experimental': 'yes',
  'POST /api/crew/pin': 'no',
  'POST /api/backup/location': 'no',
  'POST /api/backup/restore/check': 'no',
  'POST /api/backup/restore': 'no',
  'POST /api/backup/restore/cancel': 'no',
  'GET /api/readiness': 'yes',
  'GET /api/pits': 'yes',
  'POST /api/pits/layout': 'yes',
  'POST /api/pits/shuffle': 'yes',
  'POST /api/pits/place': 'yes',
  'POST /api/pits/swap': 'yes',
  'POST /api/pits/remove': 'yes',
  'POST /api/pits/lock': 'yes',
};

type Reply = { status: number; body: any; text: string };

let root: string;
let core: RunningCore;
let skew = 0;
let ca: string;
let port: number;
/** The browser of the OpenArena computer, signed in as admin. */
const main = new Device(() => `http://127.0.0.1:${core.port}`);

/** One browser on another computer: HTTPS only, with its own cookies. */
class Away {
  cookies = new Map<string, string>();
  /** Every cookie line it got. */
  readonly set: string[] = [];
  #headers(more: Record<string, string>) {
    return { host: `${AWAY}:${port}`, cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...more };
  }
  /** Sends the headers and a first part, and the rest once `meanwhile` is done. */
  send(method: string, path: string, data?: unknown, more: Record<string, string> = {}, meanwhile?: () => Promise<unknown>): Promise<Reply> {
    return new Promise((done, no) => {
      const text = data === undefined ? '' : JSON.stringify(data);
      const req = request(
        { host: AWAY, port, path, method, ca, agent: false, ...(more.host ? { checkServerIdentity: () => undefined } : {}), headers: this.#headers({ ...(data === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) }), ...more }) },
        (res) => {
          for (const c of res.headers['set-cookie'] ?? []) {
            const [name, value] = c.split(';')[0]!.split('=');
            if (value) this.cookies.set(name!, value);
            else this.cookies.delete(name!);
            if (value) expect(c).toMatch(/HttpOnly/);
            this.set.push(c);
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
        },
      );
      req.on('error', no);
      if (!meanwhile) return void req.end(text);
      req.write(text.slice(0, 5));
      setTimeout(() => void meanwhile().then(() => req.end(text.slice(5)), no), 100);
    });
  }
  get = (path: string) => this.send('GET', path);
  post = (path: string, data: unknown = {}, more: Record<string, string> = {}) => this.send('POST', path, data, more);
  signIn = (name?: string, code = CODE) => this.post('/api/session', { role: 'desk', code, secondDesk: true, ...(name ? { name } : {}) });
}

const good = (r: { status: number; body: any }) => {
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const turn = (on: boolean, adminCode: string | undefined = CODE) => main.post('/api/settings/second-desk', { on, ...(on ? { adminCode } : {}) });
const desks = async () => (good(await main.get('/api/desk')).sessions as Array<{ ref: string; desk?: string }>).filter((s) => s.desk);
const settingsFile = () => JSON.parse(readFileSync(join(root, 'machine', 'settings.json'), 'utf8'));
const lastOf = (type: string) => core.log.events.filter((e) => e.type === type).at(-1)!;
/** A new second desk that is signed in. */
const deskAway = async (name = 'Field laptop') => {
  const d = new Away();
  good(await d.signIn(name));
  return d;
};

const boot = async (lan: boolean) => {
  core = await startCore(
    { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan, surfacesDir: null, uiDir: join(root, 'ui'), host: '127.0.0.1', port: 0, eventKey: 'second-shop', program: 'ftc', version: 'test' },
    { now: () => new Date(Date.now() + skew), lanHooks: { interfaces: () => [{ name: 'test', address: AWAY, looksLikeField: false }], teamTools: () => [] } },
  );
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'openarena-second-'));
  mkdirSync(join(root, 'ui'));
  writeFileSync(join(root, 'ui', 'index.html'), '<!doctype html><title>desk</title>');
  await boot(false);
  good(await main.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
  good(
    await main.post('/api/event/settings', {
      settings: {
        eventKey: 'second-shop', name: 'Second shop', shortName: 'Second', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'ftc', seasonPackId: 'demo-fictional-ftc',
        eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }],
      },
    }),
  );
  good(await main.post('/api/wizard/finish'));
  good(await main.post('/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n') }));
  const gen = good(await main.post('/api/schedule/generate', { matchesPerTeam: 4, minGapMatches: 0, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 500 }));
  good(await main.post('/api/schedule/publish', { draftId: gen.result.draftId, acceptFailedChecks: true }));
  good(await main.post('/api/settings/network', { bindings: [{ address: AWAY, category: 'production' }] }));
  await core.close();
  await boot(true);
  const { lan } = good(await main.get('/api/desk'));
  expect(lan.endpoints[0].problem ?? null).toBeNull();
  port = Number(new URL(lan.endpoints[0].url).port);
  ca = toPem(core.lan().tls!.caDer);
}, 60_000);
afterAll(async () => {
  await core.close();
  rmSync(root, { recursive: true, force: true });
});

describe('the choice for every route', () => {
  it('is made for each route that answers only this computer, with a reason', () => {
    const made = Object.fromEntries(ROUTES.flatMap((r) => (r.loopbackOnly ? [[`${r.method} ${r.path}`, r.secondDesk.may]] : [])));
    expect(made).toEqual(CHOICES);
    for (const r of ROUTES) if (r.loopbackOnly) expect(r.secondDesk.why.length, r.path).toBeGreaterThan(15);
  });

  it('puts the stops before the row for every other robot action', () => {
    for (const a of ['stop-all', 'disable', 'team-stop', 'bench-abort']) expect(matchRoute('POST', `/api/robot/${a}`)?.secondDesk?.may).toBe('stop');
    for (const a of ['go', 'init-auto', 'bench-start']) expect(matchRoute('POST', `/api/robot/${a}`)?.secondDesk?.may).toBe('no');
  });
});

describe('the switch', () => {
  it('is off at first, and nothing opens over the network', async () => {
    expect(good(await main.get('/api/desk')).secondDesk).toEqual({ on: false, here: null });
    const d = new Away();
    for (const path of ['/app/', '/api/state', '/api/desk']) expect((await d.get(path)).status).toBe(403);
    const r = await d.signIn();
    expect(r.status).toBe(403);
    expect(r.body.says).toContain('The second desk is turned off.');
    expect((await d.post('/api/robot/stop-all')).status).toBe(403);
    expect((await d.post('/api/emergency/raise', { confirm: true, kind: 'hold' })).status).toBe(401);
  });

  it('asks for the admin code, and stays off with a wrong one', async () => {
    expect((await turn(true, '')).body.says).toContain('needs the admin code');
    expect((await turn(true, 'not-the-code')).status).toBe(403);
    expect(good(await main.get('/api/desk')).secondDesk.on).toBe(false);
  });

  it('is refused while the admin code is 2027 or another easy one, and the code stays hard while it is on', async () => {
    const change = (from: string, to: string) => main.post('/api/codes/change', { adminCode: from, code: to, confirm: to });
    good(await change(CODE, '2027'));
    const byDefault = await turn(true, '2027');
    expect(byDefault.status).toBe(409);
    expect(byDefault.body.says).toContain('while the admin code is the default, 2027');
    good(await change('2027', EASY));
    const easy = await turn(true, EASY);
    expect(easy.status).toBe(409);
    expect(easy.body.says).toContain('hard to guess');
    expect(settingsFile().secondDesk).toBe(false);
    good(await change(EASY, CODE));
    good(await turn(true));
    expect(settingsFile().secondDesk).toBe(true);
    expect((await change(CODE, '2027')).body.says).toContain('while the second desk is on');
    expect((await change(CODE, EASY)).body.says).toContain('too easy to guess while the second desk is on');
  });
});

describe('while it is on', () => {
  beforeEach(async () => void good(await turn(true)));

  it('gives the page to anyone, and nothing else without a sign-in', async () => {
    const d = new Away();
    expect((await d.get('/app/')).status).toBe(200);
    for (const [k, may] of Object.entries(CHOICES)) {
      if (may === 'page') continue;
      const [method, path] = k.replace('/*', '/go').split(' ') as [string, string];
      const r = await d.send(method, path, method === 'POST' ? {} : undefined);
      expect(r.status, k).toBe(401);
      expect(r.body, k).toMatchObject({ ok: false, mayStop: false });
    }
    expect((await d.post('/api/emergency/raise', { confirm: true, kind: 'hold' })).status).toBe(401);
  });

  it('never opens over plain http', async () => {
    const d = await deskAway();
    expect((await main.post('/api/session', { role: 'desk', code: CODE, secondDesk: true })).status).toBe(403);
    // The address answers a browser that comes without HTTPS with nothing.
    const plain = await new Promise<number | null>((done) => {
      httpRequest({ host: AWAY, port, path: '/app/' }, (res) => (res.resume(), done(res.statusCode!))).on('error', () => done(null)).end();
    });
    expect(plain).not.toBe(200);
    // Its own cookie, sent without HTTPS from an address of the network.
    const door = new SecondDesk({ access: new AccessStore(core.machine), machine: { settings: { ...core.machine.settings, secondDesk: true }, update: core.machine.update.bind(core.machine), readJson: () => null, writeLater: async () => undefined }, now: () => Date.now() });
    const from = (encrypted: boolean) => ({ headers: { cookie: `fs_session=${d.cookies.get('fs_session')}; fs_device=${d.cookies.get('fs_device')}` }, socket: { remoteAddress: '192.168.1.40', encrypted } }) as unknown as IncomingMessage;
    expect(door.of(from(true))).toEqual({ name: 'Field laptop' });
    expect(door.of(from(false))).toBeNull();
    for (const may of ['page', 'yes', 'stop', 'no'] as const) expect(door.refusal(from(false), { may, why: '' }), may).toMatchObject({ status: 403, mayStop: false });
  });

  it('refuses wrong codes with the same limits as every tablet', async () => {
    const d = new Away();
    // The first try had no cookie yet, and counts with the ones after it.
    for (let i = 0; i < 4; i += 1) expect((await d.signIn('Guess', `wrong-code-${i}`)).body.lockedUntil).toBeUndefined();
    expect((await d.signIn('Guess', 'wrong-code-4')).body.lockedUntil).toBeTruthy();
    expect((await d.signIn('Guess')).status).toBe(403);
    expect((await d.get('/api/desk')).status).toBe(401);
    good(await main.post('/api/codes/clear-lockouts'));
  }, 30_000);

  it('refuses the sign-in of a tablet, whatever its roles', async () => {
    const tablet = new Away();
    for (const role of ['desk', 'admin']) good(await tablet.post('/api/session', { role, code: CODE }));
    for (const path of ['/api/state', '/api/desk', '/api/pits', '/api/event/rules']) expect((await tablet.get(path)).status, path).toBe(401);
    expect((await tablet.post('/api/event/settings', { settings: { name: 'x' } })).status).toBe(401);
    expect((await tablet.post('/api/robot/stop-all')).status).toBe(401);
    // Signing in as the second desk starts over, with the desk role only.
    good(await tablet.signIn('Was a tablet'));
    expect(good(await tablet.get('/api/desk')).session.roles).toEqual(['desk']);
  });

  it('refuses a page from another site', async () => {
    const d = await deskAway();
    const evil = { origin: 'https://other.example' };
    const { name } = core.state().event.settings!;
    for (const [path, body] of [
      ['/api/session', { role: 'desk', code: CODE, secondDesk: true }],
      ['/api/teams/import', { csv: 'number,displayName\n99950,Fixture X' }],
      ['/api/event/settings', { settings: { name: 'Stolen' } }],
      ['/api/pits/shuffle', {}],
      ['/api/robot/stop-all', {}],
      ['/api/robot/setting', { value: 'off', reason: 'x' }],
      ['/api/emergency/raise', { confirm: true, kind: 'hold' }],
    ] as const) expect((await d.post(path, body, evil)).status, path).toBe(403);
    expect((await d.send('GET', '/api/desk', undefined, { host: 'other.example' })).status).toBe(403);
    expect(core.state().event.settings!.name).toBe(name);
    expect(core.state().alerts.emergency).toBeNull();
  });

  it('is a desk: it reads all, and changes the setup once it is signed in as admin too', async () => {
    const d = await deskAway();
    expect(good(await d.get('/api/state')).event.settings.eventKey).toBe('second-shop');
    expect((await d.post('/api/teams/import', { csv: 'number,displayName\n99950,Fixture X' })).body.signIn).toBe('admin');
    good(await d.post('/api/session', { role: 'admin', code: CODE }));
    good(await d.post('/api/teams/import', { csv: 'number,displayName\n99950,Fixture X' }));
    expect(core.state().teams.order).toContain('99950');
    good(await d.get('/api/pits'));
    good(await d.get('/api/readiness'));
    good(await d.get('/api/event/rules'));
  });

  it('leaves to the OpenArena computer what belongs there, with one sentence', async () => {
    const d = await deskAway();
    good(await d.post('/api/session', { role: 'admin', code: CODE }));
    for (const [k, may] of Object.entries(CHOICES)) {
      if (may !== 'no') continue;
      const [method, path] = k.replace('/*', '/go').split(' ') as [string, string];
      const r = await d.send(method, path, method === 'POST' ? { adminCode: CODE } : undefined);
      expect([r.status, r.body?.says], k).toEqual([403, MAIN_ONLY]);
    }
    const on = { ftcRobotControlUnverified: true, acknowledgeUnverified: true, adminCode: CODE };
    expect((await d.post('/api/settings/experimental', on)).body.says).toBe(MAIN_ONLY);
    expect((await d.post('/api/robot/setting', { value: 'experimental', reason: 'x', adminCode: CODE })).body.says).toBe(MAIN_ONLY);
    good(await d.post('/api/settings/experimental', { ftcRobotControlUnverified: false }));
  });

  it('gets no folder path', async () => {
    const d = await deskAway();
    good(await d.post('/api/session', { role: 'admin', code: CODE }));
    const folder = JSON.stringify(root).slice(1, -1);
    expect((await main.get('/api/desk')).text).toContain(folder);
    for (const path of ['/api/desk', '/api/state', '/api/backup', '/api/readiness']) {
      const r = await d.get(path);
      expect(r.status, path).toBe(200);
      expect(r.text, path).not.toContain(folder);
    }
  });

  it('is listed by its name, and the main desk ends one at once', async () => {
    good(await turn(false));
    good(await turn(true));
    const [a, b] = [await deskAway('Field laptop'), await deskAway('Field laptop')];
    const list = await desks();
    expect(list.map((s) => s.desk)).toEqual(['Field laptop', 'Field laptop 2']);
    expect(good(await b.get('/api/desk')).secondDesk).toEqual({ on: true, here: 'Field laptop 2' });
    good(await main.post('/api/settings/second-desk/end', { ref: list[0]!.ref }));
    expect((await a.get('/api/desk')).status).toBe(401);
    good(await b.get('/api/desk'));
    expect((await main.post('/api/settings/second-desk/end', { ref: list[0]!.ref })).status).toBe(409);
  });

  it('stays signed in when the core restarts', async () => {
    const d = await deskAway('Restart laptop');
    await core.close();
    await boot(true);
    port = Number(new URL(core.lan().endpoints[0]!.url).port);
    expect(good(await d.get('/api/desk')).secondDesk).toEqual({ on: true, here: 'Restart laptop' });
  }, 30_000);

  it('takes a plain name only', () => {
    expect(cleanDeskName('  Field\n\tlaptop \u202e ', [])).toBe('Field laptop');
    expect(cleanDeskName(7, ['second desk'])).toBe('Second desk 2');
    expect(cleanDeskName('x'.repeat(500), [])).toHaveLength(30);
  });

  it('signs every one out when it goes off, and its cookie is worth nothing after it is on again', async () => {
    const d = await deskAway();
    good(await d.get('/api/desk'));
    good(await turn(false));
    expect((await d.get('/api/desk')).body).toMatchObject({ ok: false, mayStop: true });
    expect((await d.get('/app/')).status).toBe(403);
    expect(await desks()).toEqual([]);
    good(await turn(true));
    expect((await d.get('/api/desk')).status).toBe(401);
    // A route that every signed-in desk may use, also a tablet.
    expect((await d.post('/api/status-card', { kind: 'lunch' })).status).toBe(401);
  });

  it('gives every cookie only for https, whichever route a new device asks first', async () => {
    for (const path of ['/api/desk', '/api/pack']) {
      const d = new Away();
      await d.get(path);
      await d.signIn();
      expect(d.set.join('\n'), path).toMatch(/^fs_device=/m);
      for (const c of d.set.filter((x) => !/=;/.test(x))) expect(c, path).toMatch(/; Secure/);
    }
    const plain = await fetch(`http://127.0.0.1:${core.port}/api/pack`);
    expect(plain.headers.getSetCookie().join()).toMatch(/^fs_device=(?!.*Secure)/);
  });

  it('goes on after a cookie that cannot be read', async () => {
    for (const path of ['/api/desk', '/api/state']) expect((await new Away().send('GET', path, undefined, { cookie: 'fs_session=%; fs_device=%' })).status).toBe(401);
    good(await main.get('/api/desk'));
  });

  it('refuses a sign-in that has run out', async () => {
    const d = await deskAway();
    good(await d.get('/api/desk'));
    skew = 3 * 86_400_000;
    try {
      const r = await d.get('/api/desk');
      expect(r.status).toBe(401);
      expect(r.body.mayStop).toBe(false);
      expect((await d.post('/api/robot/stop-all')).status).toBe(401);
    } finally {
      skew = 0;
      good(await main.post('/api/session', { role: 'admin', code: CODE }));
    }
  });
});

describe('switched off in the middle of a save', () => {
  beforeEach(async () => void good(await turn(true)));

  it.each([
    ['/api/teams/import', { csv: 'number,displayName\n99960,Fixture Y' }],
    ['/api/pits/layout', { columns: 3, rows: 3 }],
    ['/api/robot/setting', { value: 'off', reason: 'Fixture' }],
  ])('%s: a change still on its way is refused whole', async (path, body) => {
    const d = await deskAway();
    good(await d.post('/api/session', { role: 'admin', code: CODE }));
    const mine = () => core.log.events.filter((e) => e.type !== 'desk.config.changed').length;
    const before = mine();
    const r = await d.send('POST', path, body, {}, async () => good(await turn(false)));
    expect([401, 403]).toContain(r.status);
    expect(r.body.ok).toBe(false);
    expect(mine()).toBe(before);
  });

  it('a change that is being saved is saved whole or not at all, and the switch does not wait for it', async () => {
    const d = await deskAway();
    good(await d.post('/api/session', { role: 'admin', code: CODE }));
    const [saved] = await Promise.all([d.post('/api/teams/import', { csv: 'number,displayName\n99970,Fixture Z' }), turn(false)]);
    expect(core.state().teams.order.includes('99970')).toBe(saved.status === 200);
    expect((await d.get('/api/desk')).status).toBe(403);
  });
});

describe('Stop All and Emergency', () => {
  beforeEach(async () => void good(await turn(true)));

  it('stop a running match right after the switch went off, and the screens say it was a second desk', async () => {
    const d = await deskAway();
    good(await d.get('/api/desk'));
    for (const stationId of ['red', 'blue', 'field']) {
      const t = new Device(() => `http://127.0.0.1:${core.port}`);
      good(await t.post('/api/session', { role: 'scorer', code: CODE }));
      good(await t.post('/api/score/presence', { stationId }));
    }
    good(await main.post('/api/match/load', { matchKey: 'qm1', fieldId: '1' }));
    good(await main.post('/api/match/start', { matchKey: 'qm1' }));
    good(await turn(false));
    const r = await d.post('/api/robot/stop-all', { press: { id: 'press-one', at: Date.now(), copy: 1 }, via: 'desktopKey' });
    expect(good(r).aborted).toEqual(['qm1']);
    expect(lastOf('desk.robot.stopAll').data).toMatchObject({ byRole: 'desk', via: 'secondDesk' });
    expect(lastOf('match.aborted').data).toMatchObject({ stoppedBy: { role: 'desk', device: 'SECOND DESK' } });
  });

  it('go through after one was signed out, for ten minutes', async () => {
    const d = await deskAway();
    good(await d.get('/api/desk'));
    good(await main.post('/api/settings/second-desk/end', { ref: (await desks()).at(-1)!.ref }));
    good(await d.post('/api/robot/stop-all'));
    good(await d.post('/api/emergency/raise', { confirm: true, kind: 'hold' }));
    expect(core.state().alerts.emergency?.kind).toBe('hold');
    // Taking the banner down is no emergency.
    expect((await d.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId })).status).toBe(401);
    good(await main.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId }));
    skew = 11 * 60_000;
    try {
      expect((await d.post('/api/robot/stop-all')).status).toBe(401);
      expect((await d.post('/api/emergency/raise', { confirm: true, kind: 'hold' })).status).toBe(401);
    } finally {
      skew = 0;
    }
  });

  it('go through after a restart of the core too, and no longer than the ten minutes', async () => {
    const d = await deskAway();
    good(await d.get('/api/desk'));
    good(await main.post('/api/settings/second-desk/end', { ref: (await desks()).at(-1)!.ref }));
    await core.close();
    await boot(true);
    port = Number(new URL(core.lan().endpoints[0]!.url).port);
    good(await d.post('/api/robot/stop-all'));
    expect((await d.get('/api/desk')).status).toBe(401);
    skew = 11 * 60_000;
    try {
      expect((await d.post('/api/robot/stop-all')).status).toBe(401);
    } finally {
      skew = 0;
    }
  });

  it('go through when the switch goes off while the press is on its way', async () => {
    const d = await deskAway();
    good(await d.send('POST', '/api/robot/stop-all', { press: {} }, {}, async () => good(await turn(false))));
    good(await turn(true));
    const e = await deskAway();
    good(await e.send('POST', '/api/emergency/raise', { confirm: true, kind: 'medical' }, {}, async () => good(await turn(false))));
    good(await main.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId }));
  });
});
