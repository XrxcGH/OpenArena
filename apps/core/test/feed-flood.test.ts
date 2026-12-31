/**
 * A device on the event network (its own address) that floods the core, with no sign-in: it asks
 * for the whole feed over and over, never reads the answers, opens links
 * without end, or sends frames that are not allowed. The flood runs in its own
 * thread against a real core with a match running and a simulated robot linked.
 * The match timer, the robot loop, and Stop All stay quick, memory stays
 * small, and real screens get every event.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { connect as dial, type AddressInfo, type Socket } from 'node:net';
import { connect as tlsDial } from 'node:tls';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import WebSocket from 'ws';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ServerResponse, request } from 'node:http';
import { ensureTls } from '../src/desk/tls.js';
import { startCore, type RunningCore } from '../src/core.js';
import { ADDRESS_CONNECTIONS, ADDRESS_LINKS, createOpenArenaServer, FLOOD_MESSAGES, keptFiles } from '../src/http.js';
import { Device } from './device.js';

const CODE = 'gw-admin-71x';
const SETTINGS = {
  eventKey: 'shop-flood',
  name: 'Shop flood',
  shortName: 'Shop flood',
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

/** The attacker, in its own thread. Every link reopens as soon as it is closed. */
const ATTACK = `
const { workerData, parentPort } = require('node:worker_threads');
const { WebSocket } = require('ws');
const http = require('node:http');
const net = require('node:net');
const { port, mode, links, from } = workerData;
const url = 'ws://127.0.0.1:' + port + '/ws';
const ask = JSON.stringify({ t: 'resume', afterSeq: 0 });
let sent = 0;
const open = () => {
  const ws = new WebSocket(url, { localAddress: from });
  let timer;
  const burst = () => {
    if (ws.readyState !== 1) return;
    if (mode === 'deaf') ws._socket.pause();
    for (let i = 0; i < (mode === 'steady' ? 1 : 200); i += 1) {
      if (mode === 'ping') ws.ping('x'.repeat(100));
      else ws.send(ask);
      sent += 1;
    }
  };
  ws.on('error', () => undefined);
  ws.on('open', () => { burst(); timer = setInterval(burst, mode === 'steady' ? 100 : 20); });
  ws.on('close', () => { clearInterval(timer); setTimeout(open, 20); });
};
const agent = new http.Agent({ keepAlive: true, maxSockets: links, localAddress: from });
const read = () => {
  const req = http.get({ port, host: '127.0.0.1', path: sent % 2 ? '/api/feed?afterSeq=0' : '/api/public-state', agent }, (res) => { res.resume(); res.on('end', read); });
  req.on('error', () => setTimeout(read, 20));
  sent += 1;
};
// Thousands of requests on one connection, with no answer read; the same with no Host; and one request in thousands of tiny parts.
const host = 'Host: 127.0.0.1:' + port + '\\r\\n';
const PILES = {
  pile: ('GET /api/public-state HTTP/1.1\\r\\n' + host + '\\r\\n').repeat(2000),
  bare: 'GET / HTTP/1.1\\r\\n\\r\\n'.repeat(6000),
  parts: 'POST /api/session/sign-in HTTP/1.1\\r\\n' + host + 'Content-Type: application/json\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n' + '1\\r\\n \\r\\n'.repeat(14000),
};
const pile = () => {
  const s = net.connect({ port, host: '127.0.0.1', localAddress: from });
  s.on('error', () => undefined);
  s.on('close', () => setTimeout(pile, 20));
  s.on('connect', () => { s.pause(); s.write(PILES[mode]); sent += 1; });
};
for (let i = 0; i < links; i += 1) mode === 'http' ? read() : PILES[mode] ? pile() : open();
setInterval(() => parentPort.postMessage(sent), 200);
`;

let root: string;
let core: RunningCore;
let desk: Device;
const base = () => `http://127.0.0.1:${core.port}`;
const EVENTS = 5000;
/** The attacker's own address, where the platform gives this computer more than one loopback address. */
const ATTACKER = process.platform === 'darwin' ? '127.0.0.1' : '127.0.0.2';
const attackers = new Set<Worker>();

/** Starts a flood, and waits until it is under way. */
async function flood(mode: string, links: number): Promise<Worker> {
  const w = new Worker(ATTACK, { eval: true, workerData: { port: core.port, mode, links, from: ATTACKER } });
  attackers.add(w);
  await new Promise<void>((done, fail) => {
    w.on('message', (n: number) => void (n > 0 && done()));
    w.on('error', fail);
  });
  return w;
}

/** The longest gaps, in ms, between turns of a 10 ms timer on the core's thread, and memory, while `during` runs. */
async function worst<T>(during: () => Promise<T>): Promise<{ stall: number; grewMb: number; value: T }> {
  let last = performance.now();
  let stall = 0;
  const before = process.memoryUsage();
  let grew = 0;
  const timer = setInterval(() => {
    const at = performance.now();
    stall = Math.max(stall, at - last - 10);
    last = at;
    const m = process.memoryUsage();
    grew = Math.max(grew, m.heapUsed + m.external - before.heapUsed - before.external);
  }, 10);
  try {
    const value = await during();
    await new Promise((r) => setTimeout(r, 20));
    return { stall, grewMb: grew / 1048576, value };
  } finally {
    clearInterval(timer);
  }
}

const lastPublic = () => core.log.events.filter((e) => e.visibility === 'public').at(-1)!.seq;

/** Opens a link as a screen does: says where it is, and collects every event. */
function screen(afterSeq: number): { ws: WebSocket; seqs: number[]; ready: Promise<number> } {
  const from = performance.now();
  const ws = new WebSocket(`ws://127.0.0.1:${core.port}/ws?surface=display`);
  const seqs: number[] = [];
  const ready = new Promise<number>((done, fail) => {
    ws.on('error', fail);
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.t === 'hello') {
        ws.send(JSON.stringify({ t: 'resume', stream: msg.stream, afterSeq: Math.min(afterSeq, msg.lastSeq) }));
        if (afterSeq >= msg.lastSeq) done(performance.now() - from);
      }
      for (const e of msg.t === 'events' ? msg.events : msg.t === 'event' ? [msg.event] : []) seqs.push(e.seq);
      if (seqs.at(-1)! >= lastPublic()) done(performance.now() - from);
    });
  });
  return { ws, seqs, ready };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const liveScore = (score: number) =>
  core.append({ program: 'ftc', eventKey: 'shop-flood', source: 'openarena', confidence: 'authoritative', visibility: 'public', type: 'score.realtime', data: { matchKey: 'pm1', sides: [{ id: 'red', score }, { id: 'blue', score: 0 }] } } as never);

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'openarena-flood-'));
  core = await startCore({ dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'shop-flood', program: 'ftc', version: 'test' }, { loopbackIsDesk: false });
  const admin = new Device(base);
  expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
  expect((await admin.post('/api/event/settings', { settings: SETTINGS })).status).toBe(200);
  expect((await admin.post('/api/wizard/finish')).status).toBe(200);
  await core.machine.update({ experimental: { ...core.machine.settings.experimental, ftcRobotControlUnverified: true } });
  const on = await admin.post('/api/robot/setting', { value: 'test', transport: 'sim', reason: 'Bench run', acknowledgeUnverified: true, adminCode: CODE, team: '99901', fieldLeadConfirmed: true });
  expect(on.status, JSON.stringify(on.body)).toBe(200);
  desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
  for (let i = 1; i <= EVENTS; i += 1) {
    liveScore(i);
    // The loop turns now and then. If it stood still for seconds, the next request could go out on a connection the core is just closing.
    if (i % 100 === 0) await wait(0);
  }
  await core.saved();
}, 120_000);

afterEach(async () => {
  for (const w of attackers) await w.terminate();
  attackers.clear();
  await wait(100);
});

afterAll(async () => {
  await core?.close();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

/** A match runs, the robot stays linked, Stop All answers, and a real screen catches up, all under one flood. */
async function holds(mode: string, links: number, floodMs = 1500): Promise<void> {
  const before = core.state().matches.order.at(-1);
  if (before) expect((await desk.post('/api/practice/discard', { matchKey: before })).status).toBe(200);
  const opened = await desk.post('/api/practice/open', { sides: [{ id: 'red', teams: ['99901', '99902'] }, { id: 'blue', teams: ['99903', '99904'] }] });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  const key = opened.body.matchKey ?? core.state().matches.order.at(-1);
  expect((await desk.post('/api/match/start', { matchKey: key })).status).toBe(200);
  const r = await worst(async () => {
    await flood(mode, links);
    await wait(floodMs);
    const s = screen(core.log.lastSeq - 300);
    const caughtUp = await s.ready;
    const link = core.robot.view().stations[0]?.link;
    // Links from the same address may be refused in a storm, so Stop All goes over HTTP as the desk sends it.
    const from = performance.now();
    const stop = await desk.post('/api/robot/stop-all', {});
    const stopMs = performance.now() - from;
    await wait(500);
    s.ws.terminate();
    return { caughtUp, stop: stop.status, stopMs, seqs: s.seqs, link };
  });
  if (process.env.FLOOD_LOG) console.log(mode, JSON.stringify({ stall: r.stall, grewMb: r.grewMb, caughtUp: r.value.caughtUp, stopMs: r.value.stopMs }));
  expect(r.value.stop).toBe(200);
  expect(core.state().matches.byKey[key]!.state).toBe('aborted');
  expect(r.value.link).toBe('paired');
  expect(r.stall, `${mode}: the core's longest stall in ms`).toBeLessThan(250);
  expect(r.value.stopMs, `${mode}: Stop All in ms`).toBeLessThan(500);
  expect(r.value.caughtUp, `${mode}: a screen catching up in ms`).toBeLessThan(3000);
  expect(r.grewMb, `${mode}: memory in MB`).toBeLessThan(150);
  // Every event once, in order.
  expect(r.value.seqs).toEqual([...new Set(r.value.seqs)].sort((a, b) => a - b));
}

describe('a flood from the event network', () => {
  it('of resumes, from links that reopen', { timeout: 60_000 }, () => holds('resume', 20));
  it('of resumes, from links that never read', { timeout: 60_000 }, () => holds('deaf', 20));
  it('of resumes just under the limit, from many links', { timeout: 60_000 }, () => holds('steady', 100));
  it('of pings', { timeout: 60_000 }, () => holds('ping', 20));
  it('of page reads', { timeout: 60_000 }, () => holds('http', 40));
  // Long enough for the address to be let back in, and to do it again. This computer's own address may send a request in parts.
  it.each(ATTACKER === '127.0.0.1' ? ['pile', 'bare'] : ['pile', 'bare', 'parts'])('of thousands of requests, or parts of one, piled on each connection (%s)', { timeout: 60_000 }, (mode) => holds(mode, 200, 12_000));

  it('ends a link that floods, and merges resumes sent together into one answer', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${core.port}/ws`);
    let events = 0;
    const from = core.log.lastSeq - 200;
    const missed = core.log.events.filter((e) => e.seq > from && e.visibility === 'public').length;
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.t === 'hello') for (let i = 0; i < 10; i += 1) ws.send(JSON.stringify({ t: 'resume', afterSeq: from + i }));
      if (msg.t === 'events') events += msg.events.length;
    });
    await wait(700);
    expect(events).toBeGreaterThanOrEqual(missed);
    // The answer to the first, and at most one more for the rest.
    expect(events).toBeLessThanOrEqual(2 * missed);
    const closed = new Promise((r) => ws.once('close', r));
    for (let i = 0; i <= FLOOD_MESSAGES; i += 1) ws.send('{}');
    await closed;
  });

  it('keeps running, with no error left over, when a link sends what is not allowed', async () => {
    const big = new WebSocket(`ws://127.0.0.1:${core.port}/ws`);
    big.on('error', () => undefined);
    await new Promise((r) => big.once('open', r));
    const closed = new Promise((r) => big.once('close', r));
    big.send('x'.repeat(8 * 1024));
    await closed;
    // An address that is no address, with an upgrade.
    const raw = dial(core.port, '127.0.0.1');
    raw.on('error', () => undefined);
    const done = new Promise((r) => raw.once('close', r));
    raw.write(`GET // HTTP/1.1\r\nHost: 127.0.0.1:${core.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
    raw.resume();
    await done;
    expect((await fetch(`${base()}/api/health`)).status).toBe(200);
  });

  it('caps the open connections from one address, and still answers this computer', { timeout: 30_000 }, async () => {
    if (ATTACKER === '127.0.0.1') return;
    // The piles above came from the attacker's address, so this one is new.
    const all: Socket[] = [];
    let closed = 0;
    // Each batch connects before the next is dialed: a busy system refuses a longer queue before OpenArena sees it.
    const batch: Promise<unknown>[] = [];
    for (let i = 0; i < ADDRESS_CONNECTIONS + 20; i += 1) {
      if (i % 20 === 0) await Promise.all(batch.splice(0));
      const s = dial({ port: core.port, host: '127.0.0.1', localAddress: '127.0.0.3' });
      batch.push(new Promise((r) => s.once('connect', r).once('close', r)));
      all.push(s);
      s.on('error', () => undefined);
      s.on('close', () => (closed += 1));
      s.resume();
    }
    await Promise.all(batch);
    await wait(1500);
    expect(closed).toBe(20);
    expect((await desk.get('/api/health')).status).toBe(200);
    for (const s of all) s.destroy();
  });

  it('does not cut a request from the network that still waits for its answer', async () => {
    if (ATTACKER === '127.0.0.1') return;
    const real = ServerResponse.prototype.setTimeout;
    // The half minute of a reader that stopped reading, here 50 ms: a wrong code is answered after 250 ms.
    const short = vi.spyOn(ServerResponse.prototype, 'setTimeout').mockImplementation(function (this: ServerResponse, _ms, done) {
      return real.call(this, 50, done);
    });
    try {
      const body = JSON.stringify({ role: 'desk', code: 'wrong-code-0000' });
      const status = await new Promise<number | string>((done) => {
        const req = request({ host: '127.0.0.1', port: core.port, path: '/api/session/sign-in', method: 'POST', localAddress: '127.0.0.4', agent: false, headers: { 'Content-Type': 'application/json', 'Content-Length': body.length } }, (res) => {
          res.resume();
          done(res.statusCode!);
        });
        req.on('error', (err) => done(err.message));
        req.end(body);
      });
      expect(status).toBe(403);
    } finally {
      short.mockRestore();
    }
  });

  it('reads a long request that arrives in pieces', async () => {
    const res = await desk.post('/api/session/sign-in', { role: 'desk', code: CODE, more: 'x'.repeat(10_000) });
    expect(res.status).toBe(200);
  });

  it('answers a slow reader in full, and opens a live link, over HTTPS as on the event network', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openarena-https-'));
    writeFileSync(join(dir, 'big.js'), 'x'.repeat(2_000_000));
    const tls = ensureTls(dir, ['127.0.0.1'], new Date());
    const server = createOpenArenaServer({ version: 'test', surfacesDir: dir, uiDir: null, bus: core.bus, getState: () => core.state(), getStream: () => 'test', tls: { cert: tls.certPem, key: tls.keyPem } });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const s = tlsDial({ socket: dial({ port, host: '127.0.0.1', localAddress: ATTACKER }), rejectUnauthorized: false });
    await new Promise((r) => s.once('secureConnect', r));
    s.pause();
    const read = `GET /s/big.js HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nCookie: a=${'c'.repeat(900)}\r\n`;
    s.write(`${read}\r\n${read}Connection: close\r\n\r\n`);
    await wait(300);
    let got = 0;
    s.on('data', (d) => (got += d.length));
    s.resume();
    await new Promise((r) => s.once('close', r));
    expect(got).toBeGreaterThan(4_000_000);
    const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, { rejectUnauthorized: false, localAddress: ATTACKER, headers: { cookie: `a=${'c'.repeat(900)}` } });
    expect(JSON.parse(String(await new Promise((done, fail) => { ws.once('message', done); ws.once('error', fail); }))).t).toBe('hello');
    ws.terminate();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps one copy of a page file, however its name is spelled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openarena-files-'));
    writeFileSync(join(dir, 'model.js'), 'export {};');
    const server = createOpenArenaServer({ version: 'test', surfacesDir: dir, uiDir: null, bus: core.bus, getState: () => core.state(), getStream: () => 'test' });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const before = keptFiles.size;
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/s/`;
    expect(await (await fetch(`${at}model.js`)).text()).toBe('export {};');
    // A disk that tells the spellings apart has no such files.
    for (let i = 1; i < 128; i += 1) await (await fetch(at + [...'modeljs'].map((c, b) => ((i >> b) & 1 ? c.toUpperCase() : c)).join('').replace(/js$/i, '.$&'))).text();
    expect(keptFiles.size - before).toBe(1);
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('caps the links from one address, and takes new ones when old ones close', async () => {
    const all = Array.from({ length: ADDRESS_LINKS + 5 }, () => new WebSocket(`ws://127.0.0.1:${core.port}/ws`));
    const how = await Promise.all(all.map((ws) => new Promise<string>((r) => { ws.once('open', () => r('open')); ws.once('error', (e) => r(e.message)); })));
    expect(how.filter((h) => h === 'open')).toHaveLength(ADDRESS_LINKS);
    expect(how.filter((h) => h.includes('503'))).toHaveLength(5);
    // The desk's pages are plain requests, so they still answer.
    await new Promise<void>((done, fail) => httpGet(`${base()}/api/health`, (res) => { res.resume(); res.statusCode === 200 ? done() : fail(new Error(String(res.statusCode))); }).on('error', fail));
    for (const ws of all) ws.terminate();
    await wait(300);
    const s = screen(core.log.lastSeq);
    await s.ready;
    s.ws.close();
  });
});

describe('real screens', () => {
  it('never hold up a restart: the core closes with screens still connected', async () => {
    const other = await startCore({ dataDir: join(root, 'other'), settingsDir: join(root, 'other-machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'shop-flood', program: 'ftc', version: 'test' });
    const ws = new WebSocket(`ws://127.0.0.1:${other.port}/ws`);
    ws.on('error', () => undefined);
    await new Promise((r) => ws.once('open', r));
    const closed = new Promise((r) => ws.once('close', r));
    const from = performance.now();
    await other.close();
    await closed;
    expect(performance.now() - from).toBeLessThan(3000);
  });

  it('all come back at once from one address after a drop, each with every event it missed', { timeout: 30_000 }, async () => {
    const from = core.log.lastSeq - 1000;
    const missed = core.log.events.filter((e) => e.seq > from && e.visibility === 'public').map((e) => e.seq);
    const r = await worst(async () => {
      const all = Array.from({ length: 80 }, () => screen(from));
      const times = await Promise.all(all.map((s) => s.ready));
      for (const s of all) {
        expect(s.seqs).toEqual(missed);
        s.ws.close();
      }
      return Math.max(...times);
    });
    expect(r.value).toBeLessThan(4000);
    expect(r.stall).toBeLessThan(250);
  });

  it('gets events that happen while it catches up, once each and in order', async () => {
    const s = screen(core.log.lastSeq - 4000);
    const busy = setInterval(() => liveScore(Math.random()), 5);
    await wait(600);
    clearInterval(busy);
    await wait(300);
    s.ws.close();
    expect(s.seqs.at(-1)).toBe(lastPublic());
    const want = core.log.events.filter((e) => e.seq >= s.seqs[0]! && e.visibility === 'public').map((e) => e.seq);
    expect(s.seqs).toEqual(want);
  });
});
