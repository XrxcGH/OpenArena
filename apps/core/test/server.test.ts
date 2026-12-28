import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AnyEnvelope } from '@openarena/event-log';
import { initialState, type OpenArenaState } from '@openarena/domain';
import WebSocket from 'ws';
import { startCore, type RunningCore } from '../src/core.js';
import { EventBus } from '../src/bus.js';
import { CSP, CSP_FRAMEABLE, createOpenArenaServer, frameableByDesk, hostAllowed } from '../src/http.js';
import { resolveInside } from '../src/static.js';
import { matchRoute } from '../src/routes.js';

let dir: string;
let core: RunningCore;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-core-'));
  const surfaces = join(dir, 'surfaces');
  mkdirSync(join(surfaces, 'front'), { recursive: true });
  mkdirSync(join(surfaces, 'shared'), { recursive: true });
  writeFileSync(join(surfaces, 'front', 'index.html'), '<!doctype html><title>front</title>');
  writeFileSync(join(surfaces, 'shared', 'client.js'), '// client');
  writeFileSync(join(dir, 'secret.txt'), 'outside');
  core = await startCore({
    dataDir: join(dir, 'data'),
    surfacesDir: surfaces,
    uiDir: null,
    host: '127.0.0.1',
    port: 0,
    eventKey: 'demo-event',
    program: 'ftc',
    version: 'test',
  });
});

afterAll(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = (path: string) => fetch(`http://127.0.0.1:${core.port}${path}`);

describe('core server', () => {
  it('answers health and time', async () => {
    const health = await (await get('/api/health')).json();
    expect(health).toMatchObject({ ok: true, version: 'test', stream: 'openarena:demo-event' });
    const time = (await (await get('/api/time')).json()) as { now: unknown };
    expect(typeof time.now).toBe('number');
  });

  it("gives each beat the core's time", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${core.port}/ws`);
    const beat = await new Promise<{ now: number }>((done) => ws.on('message', (m) => { const msg = JSON.parse(String(m)); if (msg.t === 'beat') done(msg); }));
    ws.close();
    expect(Math.abs(beat.now - Date.now())).toBeLessThan(1000);
  });

  it('numbers each beat, and says what the fields and the emergency are', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${core.port}/ws`);
    const beats: Array<{ n: number; emergency: unknown; fields: unknown }> = [];
    await new Promise<void>((done) => ws.on('message', (m) => { const msg = JSON.parse(String(m)); if (msg.t === 'beat' && beats.push(msg) === 2) done(); }));
    ws.close();
    expect(beats[0]).toMatchObject({ n: 1, emergency: null, fields: [] });
    expect(beats[1]!.n).toBe(2);
  });

  it('serves the front page with a strict CSP', async () => {
    const res = await get('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(await res.text()).toContain('front');
  });

  it('lets only the audience display sit in a frame, and only on this core', async () => {
    expect(frameableByDesk('/s/display/')).toBe(true);
    expect(frameableByDesk('/s/display/index.html')).toBe(true);
    for (const p of ['/', '/app/', '/s/pit/', '/s/timer/', '/s/score/', '/s/ref/', '/s/display/display.js', '/api/state']) expect(frameableByDesk(p), p).toBe(false);
    expect(CSP_FRAMEABLE).toContain("frame-ancestors 'self'");
    expect(CSP_FRAMEABLE.replace("frame-ancestors 'self'", "frame-ancestors 'none'")).toBe(CSP);
    expect((await get('/')).headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect((await get('/s/display/')).headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
  });

  it('answers only allowlisted routes, with a sentence', async () => {
    const res = await get('/etc/passwd');
    expect(res.status).toBe(404);
    expect(await res.text()).toMatch(/nothing at this address/);
    expect(matchRoute('POST', '/api/state')).toBeNull();
  });

  it('never serves a file outside its folder', async () => {
    expect((await get('/s/shared/..%2f..%2fsecret.txt')).status).toBe(404);
    expect(resolveInside(join(dir, 'surfaces'), '/../secret.txt')).toBeNull();
    expect(resolveInside(join(dir, 'surfaces'), '/shared/client.js')).not.toBeNull();
  });

  it('feeds public events only, and resumes over WebSocket', async () => {
    core.append({ program: 'ftc', eventKey: 'demo-event', source: 'openarena', confidence: 'authoritative', visibility: 'public', type: 'emergency.raised', data: { kind: 'hold', message: 'Matches are on hold.', raisedBy: 'desk' } });
    await core.saved();
    const feed = (await (await get('/api/feed?afterSeq=0')).json()) as { ok: boolean; events: Array<{ type: string }> };
    expect(feed.ok).toBe(true);
    expect(feed.events.map((e) => e.type)).toEqual(['emergency.raised']);

    const ws = new WebSocket(`ws://127.0.0.1:${core.port}/ws`);
    const messages: Array<{ t: string; events?: unknown[]; event?: { type: string } }> = [];
    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject);
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        messages.push(msg);
        if (msg.t === 'hello') ws.send(JSON.stringify({ t: 'resume', stream: msg.stream, afterSeq: msg.lastSeq }));
        if (msg.t === 'events') {
          core.append({ program: 'ftc', eventKey: 'demo-event', source: 'openarena', confidence: 'authoritative', visibility: 'public', type: 'emergency.cleared', data: { kind: 'hold', clearedBy: 'desk' } });
        }
        if (msg.t === 'event') resolve();
      });
    });
    ws.close();
    expect(messages.map((m) => m.t)).toEqual(['hello', 'events', 'event']);
    expect(messages[2]!.event!.type).toBe('emergency.cleared');
    expect(core.state().alerts.emergency).toBeNull();
  });

  it('refuses a request that names this computer by another name (DNS rebinding)', async () => {
    const send = (method: string, path: string, host: string) =>
      new Promise<number>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port: core.port, method, path, headers: { Host: host, Origin: `http://${host}`, 'Content-Type': 'application/json' } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on('error', reject);
        req.end(method === 'POST' ? '{}' : undefined);
      });
    const evil = `evil.example:${core.port}`;
    expect(await send('GET', '/api/state', evil)).toBe(403);
    expect(await send('GET', '/api/desk', evil)).toBe(403);
    expect(await send('POST', '/api/emergency/raise', evil)).toBe(403);
    expect(await send('POST', '/api/robot/go', evil)).toBe(403);
    expect(await send('GET', '/api/state', `127.0.0.1:${core.port}`)).toBe(200);
    expect(await send('GET', '/api/state', `localhost:${core.port}`)).toBe(200);
    const ws = new WebSocket(`ws://127.0.0.1:${core.port}/ws`, { headers: { Host: evil } });
    const error = await new Promise<Error>((resolve) => ws.on('error', resolve));
    expect(error.message).toMatch(/403/);
  });

  it('answers a LAN server only at its own address and port', () => {
    expect(hostAllowed('192.168.1.20:8443', '192.168.1.20', 8443, true)).toBe(true);
    expect(hostAllowed('192.168.1.20:8444', '192.168.1.20', 8443, true)).toBe(false);
    expect(hostAllowed('localhost:8443', '192.168.1.20', 8443, true)).toBe(false);
    expect(hostAllowed('evil.example:8443', '192.168.1.20', 8443, true)).toBe(false);
    expect(hostAllowed(undefined, '127.0.0.1', 8720, false)).toBe(false);
    expect(hostAllowed('127.0.0.1:5173', '127.0.0.1', 8720, false)).toBe(true);
    expect(hostAllowed('[::1]:8720', '::1', 8720, false)).toBe(true);
  });

  it('refuses a WebSocket from another site', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${core.port}/ws`, { headers: { Origin: 'http://elsewhere.example' } });
    const error = await new Promise<Error>((resolve) => ws.on('error', resolve));
    expect(error.message).toMatch(/403/);
  });
});

describe('a private event that changes what screens show', () => {
  const stream = 'openarena:any';
  const bus = new EventBus();
  let state: OpenArenaState = { ...initialState(), meta: { ...initialState().meta, stream } };
  const server = createOpenArenaServer({ version: 'test', surfacesDir: null, uiDir: null, bus, getState: () => state, getStream: () => stream });
  beforeAll(() => new Promise<void>((done) => void server.listen(0, '127.0.0.1', done)));
  afterAll(() => new Promise<void>((done) => void server.close(() => done())));

  /** An event of a type nobody listed, with what its reducer made of the state. */
  const log = (patch: Partial<OpenArenaState> = {}) => {
    const seq = state.meta.lastSeq + 1;
    state = { ...state, ...patch, meta: { ...state.meta, lastSeq: seq } };
    bus.publish({ stream, seq, id: `e${seq}`, type: 'desk.brand.new', visibility: 'private', data: {} } as unknown as AnyEnvelope);
  };
  const teams = (name: string) => ({ teams: { order: ['99901'], byNumber: { '99901': { number: '99901', displayName: name } } } }) as unknown as Partial<OpenArenaState>;
  /** A page that sends its resume only once `beforeResume` ran. */
  const page = async (beforeResume: () => void = () => undefined) => {
    const got: Array<{ t: string }> = [];
    const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as { port: number }).port}/ws?surface=display`);
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.t === 'beat') return;
      got.push(m);
      if (m.t !== 'hello') return;
      beforeResume();
      ws.send(JSON.stringify({ t: 'resume', stream, afterSeq: m.lastSeq }));
    });
    await expect.poll(() => got.some((m) => m.t === 'events')).toBe(true);
    return { got: () => got.map((m) => m.t), close: () => ws.close() };
  };

  it('of any type, tells them to load again, and one that changes nothing they show does not', async () => {
    const p = await page();
    log();
    log({ ops: { ...state.ops } });
    log(teams('Same'));
    await expect.poll(p.got).toEqual(['hello', 'events', 'reload']);
    log({ teams: structuredClone(state.teams) });
    log(teams('Other'));
    await expect.poll(p.got).toEqual(['hello', 'events', 'reload', 'reload']);
    p.close();
  });

  it('is not lost between the hello and the resume, also when more came after it', async () => {
    const quiet = await page(() => log());
    expect(quiet.got()).toEqual(['hello', 'events']);
    quiet.close();
    const p = await page(() => {
      log(teams('Between'));
      for (let i = 0; i < 250; i += 1) log();
    });
    // The first lot, the empty last one, and then the reload.
    await expect.poll(p.got).toEqual(['hello', 'events', 'events', 'reload']);
    p.close();
  });
});
