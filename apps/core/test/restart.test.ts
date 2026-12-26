// F60: a browser on this computer can finish what needs a restart, and nothing leaves the core half switched.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { blankEvent } from '@openarena/domain';
import { startCore, type RunningCore, type StartOptions } from '../src/core.js';
import { EventLibrary } from '../src/desk/library.js';
import { matchRoute } from '../src/routes.js';
import { endsWithin } from '../src/watchdog.js';
import { Device } from './device.js';

const CODE = 'Kestrel-Harbor-42';
let dir: string;
let root: string;
let core: RunningCore | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-restart-'));
  root = join(dir, 'events');
  for (const id of ['shop-a', 'shop-b']) {
    mkdirSync(join(root, id), { recursive: true });
    writeFileSync(join(root, id, 'event.json'), JSON.stringify({ ...blankEvent(), eventKey: id, name: id, programId: 'ftc', seasonPackId: 'demo-fictional-ftc', fieldSystemMode: 'allInOne', timeZone: 'America/Chicago', wizardCompletedAt: '2026-12-20T12:00:00.000Z' }));
  }
});
afterEach(async () => {
  await core?.close();
  core = null;
  rmSync(dir, { recursive: true, force: true });
});

async function boot(options: StartOptions = {}) {
  const library = new EventLibrary({ root, machineDir: join(dir, 'machine') });
  await library.setCurrent('shop-a', null);
  core = await startCore({ dataDir: join(root, 'shop-a'), settingsDir: join(dir, 'machine'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'shop-a', program: 'ftc', version: 'test', lan: false }, { library, currentId: 'shop-a', ...options });
  const admin = new Device(() => `http://127.0.0.1:${core!.port}`);
  expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
  return admin;
}
const until = async (done: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
  return done();
};

describe('restarting the core from a browser on this computer', () => {
  it('needs the admin, answers only on this computer, and asks for the restart after it answers', async () => {
    let asked = 0;
    const admin = await boot({ requestRestart: () => (asked += 1) });
    expect(matchRoute('POST', '/api/core/restart')).toMatchObject({ role: 'admin', loopbackOnly: true });
    const stranger = new Device(() => `http://127.0.0.1:${core!.port}`);
    expect((await stranger.post('/api/core/restart', {})).status).toBe(401);
    expect((await stranger.post('/api/session/sign-in', { role: 'scorer', code: CODE })).status).toBe(200);
    expect((await stranger.post('/api/core/restart', {})).status).toBe(401);
    expect(asked).toBe(0);
    expect((await admin.post('/api/core/restart', {})).body).toMatchObject({ ok: true });
    expect(await until(() => asked === 1)).toBe(true);
  });

  it('waits while a match runs, and says so when this run cannot restart itself', async () => {
    let asked = 0;
    const admin = await boot({ requestRestart: () => (asked += 1) });
    expect(await admin.post('/api/practice/open', { sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: [] }] })).toMatchObject({ status: 200 });
    expect(await admin.post('/api/match/start', { matchKey: 'pm1' })).toMatchObject({ status: 200 });
    expect(core!.state().matches.byKey.pm1?.state).toBe('running');
    expect(await admin.post('/api/core/restart', {})).toMatchObject({ status: 409, body: { says: expect.stringMatching(/after this match ends/) } });
    expect(asked).toBe(0);
    await core!.close();
    rmSync(join(dir, 'machine'), { recursive: true, force: true });
    const plain = await boot();
    expect(await plain.post('/api/core/restart', {})).toMatchObject({ status: 409, body: { says: expect.stringMatching(/Close OpenArena and start it again/) } });
  });

  it('a switch nobody follows up restarts on its own, and one with an unconfirmed STOP waits for a person', async () => {
    let asked = 0;
    await boot({ requestRestart: () => (asked += 1), switchRestartMs: 100 });
    expect(await core!.switchEvent({ kind: 'open', id: 'shop-b' }, 'admin')).toMatchObject({ ok: true });
    expect(await until(() => asked === 1)).toBe(true);
    await core!.close();
    rmSync(join(dir, 'machine'), { recursive: true, force: true });
    asked = 0;
    await boot({ requestRestart: () => (asked += 1), switchRestartMs: 100 });
    core!.robot.stopForClose = async () => ({ robotStop: 'unconfirmed', matchesAborted: [] });
    expect(await core!.switchEvent({ kind: 'open', id: 'shop-b' }, 'admin')).toMatchObject({ ok: true, robotStop: 'unconfirmed' });
    await new Promise((r) => setTimeout(r, 400));
    expect(asked).toBe(0);
  });
});

describe('closing the core', () => {
  it('never waits for a screen, a tablet on the network, or a connection that says nothing', async () => {
    const lanHooks = { interfaces: () => [{ name: 'test', address: '127.0.0.2', looksLikeField: false }], teamTools: () => [] };
    const config = { dataDir: join(root, 'shop-a'), settingsDir: join(dir, 'machine'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'shop-a', program: 'ftc', version: 'test', lan: true };
    core = await startCore(config, { lanHooks });
    await core.machine.update({ bindings: [{ address: '127.0.0.2', category: 'production' }] });
    await core.close();
    core = await startCore(config, { lanHooks });
    expect(core.lan().endpoints[0]).toMatchObject({ listening: true });
    const screens = [new WebSocket(`ws://127.0.0.1:${core.port}/ws`), new WebSocket(`ws://127.0.0.1:${core.port}/ws?preview=1`), new WebSocket(`wss://127.0.0.2:${core.port}/ws`, { rejectUnauthorized: false })];
    const silent = [connect(core.port, '127.0.0.1'), connect(core.port, '127.0.0.2')];
    for (const s of [...screens, ...silent]) s.on('error', () => undefined);
    const ended = screens.map((s) => once(s, 'close'));
    await Promise.all([...screens.map((s) => once(s, 'open')), ...silent.map((s) => once(s, 'connect'))]);
    let closed = false;
    const closing = core.close().then(() => (closed = true));
    try {
      expect(await until(() => closed, 4000)).toBe(true);
      await Promise.all(ended);
      expect(readFileSync(core.log.file, 'utf8').trim().split('\n').at(-1)).toContain('log.closed');
    } finally {
      for (const s of screens) s.terminate();
      for (const s of silent) s.destroy();
      await closing;
    }
  }, 30_000);

  it('gives up on a close that does not end', async () => {
    expect(await endsWithin(Promise.resolve(), 1000)).toBe(true);
    expect(await endsWithin(new Promise(() => undefined), 50)).toBe(false);
    await expect(endsWithin(Promise.reject(new Error('no')), 1000)).rejects.toThrow('no');
  });
});

describe('the core process', () => {
  const freePort = async () => {
    const s = createServer().listen(0, '127.0.0.1');
    await once(s, 'listening');
    const { port } = s.address() as AddressInfo;
    await new Promise((r) => s.close(r));
    return port;
  };

  it.each(['alone', 'with a parent that does not answer'])('opens the chosen event after a switch from a plain browser, %s', async (how) => {
    const entry = join(dir, 'core.cjs');
    await build({ entryPoints: [resolve('apps/core/src/main.ts')], outfile: entry, bundle: true, platform: 'node', format: 'cjs', target: 'node20', conditions: ['openarena-source'], external: ['bufferutil', 'utf-8-validate'], logLevel: 'silent' });
    await new EventLibrary({ root, machineDir: join(dir, 'machine') }).setCurrent('shop-a', null);
    const port = await freePort();
    const env = { ...process.env, OPENARENA_EVENTS_DIR: root, OPENARENA_SETTINGS_DIR: join(dir, 'machine'), OPENARENA_PORT: String(port), OPENARENA_DATA_DIR: '' };
    const child: ChildProcess = spawn(process.execPath, [entry], { env, stdio: how === 'alone' ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe', 'ipc'] });
    let out = '';
    child.stdout!.on('data', (b) => (out += b));
    child.stderr!.on('data', (b) => (out += b));
    const gone = once(child, 'exit');
    let screen: WebSocket | null = null;
    try {
      expect(await until(() => out.includes('is serving'), 15_000), out).toBe(true);
      const admin = new Device(() => `http://127.0.0.1:${port}`);
      expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
      expect((await admin.post('/api/events/open', { id: 'shop-b' })).body).toMatchObject({ ok: true, id: 'shop-b' });
      const { startedAt } = (await admin.get('/api/desk')).body.health;
      // Every open screen holds one of these.
      screen = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      screen.on('error', () => undefined);
      await once(screen, 'open');
      expect((await admin.post('/api/core/restart', {})).body).toMatchObject({ ok: true });
      expect(await until(() => out.split('is serving').length === 3, 20_000), out).toBe(true);
      const desk = (await admin.get('/api/desk')).body;
      expect(desk.health.startedAt).not.toBe(startedAt);
      expect(desk.library).toMatchObject({ currentId: 'shop-b', restartPending: false });
      // Still signed in, so the page goes on where it was.
      expect(desk.session.roles).toContain('admin');
      expect(readFileSync(join(root, 'shop-a', 'logs', 'openarena%3Ashop-a.ndjson'), 'utf8').trim().split('\n').at(-1)).toContain('log.closed');
    } finally {
      screen?.terminate();
      child.kill();
      await gone;
    }
  }, 60_000);
});
