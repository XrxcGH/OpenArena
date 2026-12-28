/**
 * A disk that hangs. The real core runs as its own process, and every write and flush of the disk it uses stands still
 * for 0.2, 2 or 10 s at a random moment: before the bytes are written, halfway, or after them. In that time a stop
 * acts at once, the screens go on, and no other answer goes out. Then the process is killed, often in the middle of a
 * hang, and the next start has everything a page was told is saved. SLOW_DISK_SEED repeats a run.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { readStreamFile } from '../src/log.js';
import { replay } from '../src/state/reduce.js';
import { Device } from './device.js';

const CODE = 'Kestrel-Harbor-42';
const EVENT = 'shop-slow';
const SETTINGS = { eventKey: EVENT, name: 'Shop slow', shortName: 'Shop slow', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Shop', fields: [{ fieldId: '1', label: 'Field 1' }] };

/**
 * The disk of the child. {hang: ms, only: 'log' | null}: from now on nothing on it, or on the log alone, moves for that
 * long. A call of node:fs that waits holds up the whole process, as a real one does. What the disk was already doing
 * ends first, and nothing new begins meanwhile: the hang starts, and 'hung' goes out, once nothing is on its way. So
 * nothing saved before the hang can be answered in it.
 */
const DISK = `
{
  const fs = require('node:fs');
  const { open, openSync, write, fsync, writeSync, fsyncSync, existsSync, statSync, readFileSync } = fs;
  const names = new Map();
  let until = 0, only = null, at = 0, busy = 0, next = null, queue = [];
  const begin = () => {
    if (!next || busy > 0) return;
    ({ only, at } = next);
    const from = Date.now();
    until = performance.now() + next.hang;
    next = null;
    process.send({ t: 'hung', from });
    for (const go of queue.splice(0)) go();
  };
  process.on('message', (m) => { if (m && m.hang) { next = m; begin(); } });
  const run = (call, done) => {
    busy += 1;
    call((...r) => { busy -= 1; try { done(...r); } finally { begin(); } });
  };
  const left = (fd) => (only === 'log' && !/[\\\\/]logs[\\\\/]/.test(typeof fd === 'string' ? fd : names.get(fd) || '') ? 0 : Math.max(0, until - performance.now()));
  fs.openSync = (p, ...r) => { const fd = openSync(p, ...r); names.set(fd, String(p)); return fd; };
  fs.open = (p, ...r) => { const done = r.pop(); open(p, ...r, (e, fd) => { if (!e) names.set(fd, String(p)); done(e, fd); }); };
  const stand = (fd) => { const ms = next ? 1 : left(fd); if (ms > 0) { process.send({ t: 'stood', ms, file: names.get(fd) || fd, by: new Error().stack.split('\\n').slice(3, 7).map((l) => l.trim().split(' ')[1]).join(' < ') }); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } };
  fs.writeSync = (fd, ...r) => { stand(fd); return writeSync(fd, ...r); };
  fs.fsyncSync = (fd) => { stand(fd); return fsyncSync(fd); };
  // Looking at a file of the event or of the computer waits for its disk too.
  const OURS = [process.env.OPENARENA_DATA_DIR, process.env.OPENARENA_SETTINGS_DIR];
  for (const [name, call] of Object.entries({ existsSync, statSync, readFileSync })) fs[name] = (p, ...r) => { if (typeof p === 'string' && OURS.some((d) => p.startsWith(d))) stand(p); return call(p, ...r); };
  fs.write = (fd, data, offset, length, position, done) => {
    if (next) return void queue.push(() => fs.write(fd, data, offset, length, position, done));
    const ms = left(fd);
    if (ms <= 0) return run((d) => write(fd, data, offset, length, position, d), done);
    if (at === 0) return setTimeout(() => write(fd, data, offset, length, position, done), ms);
    const now = at === 1 ? Math.ceil(length / 2) : length;
    write(fd, data, offset, now, position, (e, n) => setTimeout(() => done(e, n, data), ms));
  };
  fs.fsync = (fd, done) => { if (next) return void queue.push(() => fs.fsync(fd, done)); const ms = left(fd); ms > 0 ? setTimeout(() => fsync(fd, done), ms) : run((d) => fsync(fd, d), done); };
}
`;

let dir: string;
let port = 0;
let child: ChildProcess;
let out = '';
let stood: unknown[] = [];
/** When each heartbeat came. The desktop app ends a core that sends none for 10 s. */
let beats: number[] = [];
let sent = 0;
let admin: Device;
let tablet: Device;
let seed = Number(process.env.SLOW_DISK_SEED ?? Date.now() % 1_000_000);
const random = (n: number): number => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return Math.floor((seed / 2147483648) * n);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = () => `http://127.0.0.1:${port}`;
const logEvents = () => readStreamFile(join(dir, 'data', 'logs', `${encodeURIComponent(`openarena:${EVENT}`)}.ndjson`), `openarena:${EVENT}`);

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port: free } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return free;
}

async function start(): Promise<void> {
  out = '';
  port = await freePort();
  child = spawn(process.execPath, [join(dir, 'core.cjs')], {
    env: { ...process.env, OPENARENA_DATA_DIR: join(dir, 'data'), OPENARENA_SETTINGS_DIR: join(dir, 'machine'), OPENARENA_EVENT_KEY: EVENT, OPENARENA_PORT: String(port), OPENARENA_LAN: '0', OPENARENA_EVENTS_DIR: '' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  child.stdout!.on('data', (b) => (out += b));
  child.stderr!.on('data', (b) => (out += b));
  child.on('message', (m: { t?: string }) => void (m.t === 'stood' ? stood.push(m) : m.t === 'heartbeat' && beats.push(performance.now())));
  for (const end = Date.now() + 20_000; !out.includes('is serving'); await wait(20)) {
    if (Date.now() > end || child.exitCode !== null) throw new Error(`The core did not start. ${out}`);
  }
}

async function kill(): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = once(child, 'exit');
  child.kill('SIGKILL');
  await gone;
}

/** When the hang began. A busy computer hears of it later. */
async function hang(ms: number, only: 'log' | null): Promise<number> {
  const heard = new Promise<number>((done) => {
    const on = (m: { t?: string; from?: number }) => {
      if (m.t !== 'hung') return;
      child.off('message', on);
      done(performance.now() - (Date.now() - m.from!));
    };
    child.on('message', on);
  });
  child.send({ hang: ms, only, at: random(3) });
  return heard;
}

/** A screen. `aborted` has the time each match was seen to stop. */
async function screen() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?surface=display`);
  const aborted = new Map<string, number>();
  ws.on('error', () => undefined);
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m.t === 'hello') ws.send(JSON.stringify({ t: 'resume', stream: m.stream, afterSeq: m.lastSeq }));
    if (m.t === 'event' && m.event.type === 'match.aborted') aborted.set(m.event.data.matchKey, performance.now());
  });
  await once(ws, 'open');
  return { ws, aborted };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-slow-'));
  await build({ entryPoints: [resolve('apps/core/src/main.ts')], outfile: join(dir, 'core.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node20', conditions: ['openarena-source'], external: ['bufferutil', 'utf-8-validate'], logLevel: 'silent', banner: { js: DISK } });
  await start();
  admin = new Device(url);
  const ok = async (path: string, body: object) => {
    const r = await admin.post(path, body);
    expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(200);
  };
  await ok('/api/wizard/admin-code', { code: CODE, confirm: CODE });
  await ok('/api/event/settings', { settings: SETTINGS });
  await ok('/api/wizard/finish', {});
  await ok('/api/settings/experimental', { ftcRobotControlUnverified: true, acknowledgeUnverified: true, adminCode: CODE });
  tablet = new Device(url);
  expect((await tablet.post('/api/session/sign-in', { role: 'scorer', code: CODE })).status).toBe(200);
}, 60_000);

afterAll(async () => {
  await kill();
  rmSync(dir, { recursive: true, force: true });
}, 30_000);

describe('a disk that hangs', () => {
  const rounds = [
    { ms: 200, only: null, abort: false, kill: false },
    { ms: 200, only: null, abort: true, kill: true },
    { ms: 2000, only: null, abort: false, kill: false },
    { ms: 2000, only: 'log', abort: true, kill: true },
    { ms: 2000, only: null, abort: false, kill: true },
    { ms: 10_000, only: 'log', abort: false, kill: true },
    { ms: 10_000, only: null, abort: true, kill: true },
    { ms: 10_000, only: null, abort: false, kill: false },
  ] as const;

  it.each(rounds)('for $ms ms (only: $only, abort: $abort, killed: $kill): stops act at once, and nothing confirmed is lost', { timeout: 60_000 }, async (round) => {
    const from = seed;
    const say = `seed ${from}`;
    const on = await admin.post('/api/robot/setting', { value: 'test', transport: 'sim', reason: 'Bench run', acknowledgeUnverified: true, adminCode: CODE, team: '99901', fieldLeadConfirmed: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    const opened = await admin.post('/api/practice/open', { fieldId: '1', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const matchKey = opened.body.result.matchKey as string;
    expect((await admin.post('/api/match/start', { matchKey })).status).toBe(200);
    // The simulated robot drives.
    const robot = async () => (await admin.get('/api/robot')).body.stations[0];
    const until = async (ok: (s: any) => boolean, ms = 5000) => {
      const at = performance.now();
      while (!ok(await robot())) {
        if (performance.now() - at > ms) throw new Error(`The robot did not get there: ${JSON.stringify(await robot())}`);
        await wait(10);
      }
      return performance.now() - at;
    };
    await until((s) => s.link === 'paired');
    for (const [action, body] of [['new-match', { matchKey }], ['on-field', {}]] as const) expect((await admin.post(`/api/robot/${action}`, body)).status, action).toBe(200);
    // A link that is paired just now blocks INIT for a moment longer, and the person presses it again.
    for (let tries = 1; ; tries += 1) {
      expect((await admin.post('/api/robot/init-auto', { name: 'Auto Near' })).status, 'init-auto').toBe(200);
      const inited = await until((s) => s.opMode?.state === 'init', 1000).then(() => true, (err) => { if (tries === 10) throw err; });
      if (inited) break;
    }
    await admin.post('/api/robot/go', {});
    await until((s) => s.opMode?.state === 'running');
    const tv = await screen();
    stood = [];
    beats = [performance.now()];

    // Scores go in all the time, and each answer is kept with the moment it came.
    const entries: Array<{ seq: number; status: number; at: number; says: string }> = [];
    let going = true;
    const scorer = (async () => {
      while (going) {
        // A tablet counts on from one match to the next.
        const seq = (sent += 1);
        try {
          const r = await tablet.post('/api/score/entry', { matchKey, stationId: 'red', device: 'tablet-red', seq, values: { 's.red.autoGears': seq % 5 } });
          entries.push({ seq, status: r.status, at: performance.now(), says: r.body.says });
        } catch {
          return;
        }
        await wait(random(15));
      }
    })();
    await wait(100 + random(300));
    const hungAt = await hang(round.ms, round.only);
    const heardAt = performance.now();
    // The slowest answer to a page that only reads.
    let slowest = 0;
    const reader = (async () => {
      while (going) {
        const at = performance.now();
        try {
          await admin.get('/api/public-state');
        } catch {
          return;
        }
        slowest = Math.max(slowest, performance.now() - at);
        await wait(20);
      }
    })();
    // A backup is asked for meanwhile, so it reads from the disk that hangs.
    void admin.post('/api/backup/now', {}).catch(() => undefined);
    await wait(random(Math.min(round.ms / 2, 1000)));

    const byAbort = round.abort;
    const pressed = performance.now();
    const stop = admin.post(byAbort ? '/api/match/abort' : '/api/robot/stop-all', byAbort ? { matchKey } : {}).then((r) => ({ ...r, at: performance.now() }));
    while (!tv.aborted.has(matchKey) && performance.now() - pressed < 5000) await wait(1);
    const acted = tv.aborted.get(matchKey)! - pressed;
    const ended = byAbort ? null : await until((s) => s.latch === 'match' && s.stopReceived && s.opModeEnded, 1000);
    const answer = await stop;
    expect(acted, `the stop in ms, ${say}`).toBeLessThan(100);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.at - pressed, `the answer to the stop in ms, ${say}, ${JSON.stringify(stood)}`).toBeLessThan(600);
    // The hub reports the end of its OpMode a moment after it gets the STOP.
    if (ended !== null) expect(ended, `the robot's end in ms, ${say}`).toBeLessThan(500);
    const inHang = answer.at < hungAt + round.ms;
    if (inHang) expect(answer.body.saved, say).toBe(false);
    expect((await admin.get('/api/public-state')).body.matches.byKey[matchKey].state).toBe('aborted');

    // It never goes quiet, so the desktop app never restarts a core that only waits for the disk.
    const quiet = () => Math.max(...[...beats, performance.now()].map((at, i, all) => (i === 0 ? 0 : at - all[i - 1]!)));
    const stopLogged = () => logEvents().events.some((e) => e.type === 'match.aborted' && (e.data as { matchKey?: string }).matchKey === matchKey);
    // With only the log hung, the file beside the machine settings has the stop soon, also on a computer with much to do.
    const kept = () => readdirSync(join(dir, 'machine')).some((f) => /^unsaved-\w+\.json$/.test(f) && readFileSync(join(dir, 'machine', f), 'utf8').includes(`"matchKey":"${matchKey}"`));
    if (round.kill && round.only === 'log' && answer.body.saved === false) {
      for (const end = performance.now() + 3000; !kept() && !stopLogged() && performance.now() < end; ) await wait(20);
      expect(kept() || stopLogged(), `the stop is kept beside the log, ${say}`).toBe(true);
    }
    if (round.kill) await wait(random(Math.min(round.ms, 2000)));
    else await wait(Math.max(0, hungAt + round.ms - performance.now()) + 300);
    // Without a kill the stop gets on the disk by itself, however busy the computer is.
    if (!round.kill) for (const end = performance.now() + 5000; !stopLogged() && performance.now() < end; ) await wait(50);
    expect(quiet(), `the longest time without a heartbeat in ms, ${say}`).toBeLessThan(3000);
    if (round.kill) await kill();
    going = false;
    await Promise.all([scorer, reader]);
    tv.ws.terminate();
    expect(slowest, `the slowest page in ms, ${say}`).toBeLessThan(250);
    expect(stood, `the core stood still, ${say}`).toEqual([]);
    // Nothing was called saved while nothing could be: only what was on its way when the hang began.
    const early = entries.filter((e) => e.status === 200 && e.at > heardAt + 50 && e.at < hungAt + round.ms - 50);
    expect(early, `answers during the hang, ${say}`).toEqual([]);

    if (round.kill) await start();
    else if ((await admin.get('/api/desk')).body.health.logOk !== true) throw new Error('The log does not write after the hang.');
    const read = logEvents();
    expect(read).toMatchObject({ damaged: false, tornTail: false });
    const logged = new Set(read.events.filter((e) => e.type === 'score.scorer.committed' && e.matchKey === matchKey).map((e) => (e.data as { pack: { seq: number } }).pack.seq));
    const confirmed = entries.filter((e) => e.status === 200).map((e) => e.seq);
    expect(confirmed.length, entries[0]?.says).toBeGreaterThan(0);
    expect(confirmed.filter((seq) => !logged.has(seq)), `confirmed and lost, ${say}`).toEqual([]);
    const { state } = replay(read.events).matches.byKey[matchKey]!;
    // A kill before every disk caught up, which can be a moment after the hang: then only the answer's `saved: false` told of it.
    if (answer.body.saved !== false || round.only === 'log' || !round.kill) expect(state, `${say}, ${JSON.stringify(answer.body)}`).toBe('aborted');
    const shown = (await admin.get('/api/public-state')).body.matches.byKey[matchKey].state;
    expect(shown).toBe(state);
    if (process.env.SLOW_DISK_LOG) console.log(JSON.stringify({ ...round, acted, ended, slowest, answered: answer.at - pressed }));
    if (state !== 'aborted') expect((await admin.post('/api/match/abort', { matchKey })).status).toBe(200);
    expect((await admin.post('/api/practice/discard', { matchKey })).status).toBe(200);
  });
});
