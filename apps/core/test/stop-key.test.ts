/**
 * The desktop Stop All key against a real core that is busy or restarting, sent by the app's own code
 * (apps/desktop/src/stopSend.ts) in its own thread. A press is never lost, and it never stops a later match.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvelopeInput } from '@openarena/event-log';
import type { RunningCore } from '../src/core.js';
import { openCore } from '../src/open.js';
import { stopWords } from '../src/stop-words.js';
import { logged } from './logged.js';

const KEY = 'shop-a';
// One free port for the whole file: a restarted core must come back on the same one.
let PORT = 0;
const base = { program: 'ftc', eventKey: KEY, source: 'openarena', confidence: 'authoritative', visibility: 'public' } as const;
type Said = { ok: boolean; says: string; afterMs: number };

let app = '';
beforeAll(async () => {
  PORT = await new Promise<number>((done) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });
  const out = await build({ entryPoints: [resolve(import.meta.dirname, '../../desktop/src/stopSend.ts')], bundle: true, write: false, platform: 'node', format: 'cjs' });
  app = `${out.outputFiles[0]!.text}
const { parentPort } = require('node:worker_threads');
parentPort.on('message', ({ port }) => {
  const from = performance.now();
  const said = (kind, r) => parentPort.postMessage({ kind, ...r, afterMs: performance.now() - from });
  sendStopAll('F13', { origin: () => 'http://127.0.0.1:' + port, gone: () => performance.now() - from > 20000, now: () => Date.now(), id: () => require('node:crypto').randomUUID() }, (r) => said('waiting', r)).then((r) => said('done', r));
});
parentPort.postMessage({ kind: 'up' });`;
});

let dir: string;
let core: RunningCore | null = null;
let worker: Worker | null = null;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-stop-key-'));
});
afterEach(async () => {
  await worker?.terminate();
  await core?.close();
  worker = core = null;
  rmSync(dir, { recursive: true, force: true });
});

const boot = async () => (core = await openCore({ dataDir: join(dir, 'unused'), settingsDir: join(dir, 'machine'), eventsDir: join(dir, 'events'), pinned: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: PORT, portExplicit: true, eventKey: KEY, program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true }));
function start(n: number, fieldId = 'f1'): void {
  const matchKey = `Q${n}`;
  core!.append({ ...base, type: 'match.scheduled', data: { matchKey, level: 'qualification', number: n, fieldId, scheduledStart: '2027-01-16T09:00:00.000-06:00', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99903'] }] } } as EnvelopeInput);
  core!.append({ ...base, type: 'match.loaded', data: { matchKey, fieldId, sides: [], isReplay: false } } as EnvelopeInput);
  core!.append({ ...base, type: 'match.started', data: { matchKey, fieldId } } as EnvelopeInput);
}
const stateOf = (n: number) => core!.state().matches.byKey[`Q${n}`]?.state;
const count = (type: string) => core!.log.events.filter((e) => e.type === type).length;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function presser() {
  const said: Array<Said & { kind: string }> = [];
  worker = new Worker(app, { eval: true });
  worker.on('message', (m: Said & { kind: string }) => said.push(m));
  const heard = async (kind: string) => {
    for (const end = Date.now() + 20_000; Date.now() < end; await wait(20)) {
      const m = said.find((s) => s.kind === kind);
      if (m) return m;
    }
    throw new Error(`The app never said ${kind}.`);
  };
  await heard('up');
  return { press: () => worker!.postMessage({ port: PORT }), heard };
}
const send = (press: object) => fetch(`http://127.0.0.1:${PORT}/api/robot/stop-all`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ via: 'desktopKey', press }) });
// A connection kept from an earlier core on this port fails once. A second copy of a press counts once.
const post = async (press: object) => (await send(press).catch(() => send(press))).json() as Promise<{ ok: boolean; aborted: string[]; later?: boolean }>;

describe('the desktop Stop All key', () => {
  it('stops the match once when the core was busy for 5 seconds, and leaves the next match alone', async () => {
    await boot();
    start(1);
    const app = await presser();
    app.press();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
    const done = await app.heard('done');
    const waiting = await app.heard('waiting');
    expect(waiting.says).toContain('Stop the robots by hand now');
    expect(waiting.afterMs).toBeLessThan(3000);
    expect(done).toMatchObject({ ok: true });
    expect(done.afterMs).toBeGreaterThan(4000);
    expect(stateOf(1)).toBe('aborted');
    start(2);
    await wait(2500);
    expect(stateOf(2)).toBe('running');
    expect([count('match.aborted'), count('desk.robot.stopAll')]).toEqual([1, 1]);
  }, 30_000);

  it('reaches a core that restarts, and stops the match that ran at the press', async () => {
    await boot();
    start(1);
    // As after a crash: the core is gone, and its match still runs in the log.
    const app = await presser();
    await core!.close();
    expect(stateOf(1)).toBe('running');
    app.press();
    expect((await app.heard('waiting')).afterMs).toBeLessThan(3000);
    await boot();
    expect(await app.heard('done')).toMatchObject({ ok: true });
    expect(stateOf(1)).toBe('aborted');
    expect(count('match.aborted')).toBe(1);
  }, 30_000);

  it('acts on one press once, and a late copy after a restart stops only what ran at the press', async () => {
    await boot();
    start(1);
    const before = Date.now() - 60_000;
    // The core started after this press, and so did the match.
    expect(await post({ id: 'a', at: before, copy: 2 })).toMatchObject({ ok: true, aborted: [], later: true });
    expect(stateOf(1)).toBe('running');
    // A first copy never looks at the time: a clock that was set must not lose a stop.
    expect(await post({ id: 'b', at: before, copy: 1 })).toMatchObject({ aborted: ['Q1'] });
    start(2);
    expect(await post({ id: 'b', at: before, copy: 2 })).toMatchObject({ aborted: ['Q1'] });
    expect(stateOf(2)).toBe('running');
    // A copy of a press this core was up for stops what runs.
    expect(await post({ id: 'c', at: Date.now(), copy: 2 })).toMatchObject({ aborted: ['Q2'] });
    // So does a copy from a page that does not know the core's time yet.
    start(3);
    expect(await post({ id: 'd', at: null, copy: 2 })).toMatchObject({ aborted: ['Q3'] });
  });

  it('stops a match an earlier core left running, also when the clock was set back after its start', async () => {
    await boot();
    start(1);
    // The clock was set back a minute after the start, so this press is earlier than the start in the log.
    const at = Date.parse(core!.state().matches.byKey.Q1!.startedAt!) - 60_000;
    await core!.close();
    await boot();
    expect(await post({ id: 'a', at, copy: 2 })).toMatchObject({ aborted: ['Q1'] });
    expect(stateOf(1)).toBe('aborted');
  });

  it('stops the match after the clock was set back, also when only a later copy arrives', async () => {
    await boot();
    start(1);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 3_600_000 });
    try {
      expect(await post({ id: 'a', at: Date.now(), copy: 2 })).toMatchObject({ aborted: ['Q1'] });
    } finally {
      vi.useRealTimers();
    }
    expect(stateOf(1)).toBe('aborted');
  });

  it('names the match it stopped, and says when that one started after the press', async () => {
    await boot();
    start(1);
    expect(await post({ id: 'a', at: Date.now(), copy: 1 })).toMatchObject({ stopped: 'Qualification 1' });
    start(2);
    expect(await post({ id: 'b', at: Date.now() - 5000, copy: 1 })).toMatchObject({ stopped: 'Qualification 2', note: 'Qualification 2 started after the press and was stopped too.' });
  });

  it('says when the match of the press was over before Stop All arrived', () => {
    const r = (state: string, startedAt: number) => ({ q1: { state, startedAt: new Date(startedAt).toISOString(), match: { matchKey: 'q1', level: 'qualification', number: 1 } } }) as unknown as Parameters<typeof stopWords>[0];
    const at = 1_000_000;
    expect(stopWords(r('scoring', at - 157_000), [], at, at + 5000, 158_000).note).toContain('Qualification 1 still ran at the press, but was over');
    expect(stopWords(r('scoring', at - 200_000), [], at, at + 5000, 158_000)).toEqual({});
    expect(stopWords(r('scoring', at - 157_000), [], at, at + 5000, null)).toEqual({});
  });

  it('says that a later match still runs when a late copy stopped only the earlier one', async () => {
    await boot();
    start(1);
    await core!.close();
    const at = Date.now();
    await wait(20);
    await boot();
    start(2, 'f2');
    expect(await post({ id: 'a', at, copy: 2 })).toMatchObject({ aborted: ['Q1'], later: true });
    expect([stateOf(1), stateOf(2)]).toEqual(['aborted', 'running']);
  });

  it('acts once on a press of the button too, however many copies the page and the app send', async () => {
    await boot();
    const page = (press: object) => fetch(`http://127.0.0.1:${PORT}/api/robot/stop-all`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ press }) }).then((r) => r.json());
    start(1);
    const at = Date.now();
    expect(await page({ id: 'p', at, copy: 1 }).catch(() => page({ id: 'p', at, copy: 1 }))).toMatchObject({ aborted: ['Q1'] });
    start(2);
    expect(await page({ id: 'p', at, copy: 2 })).toMatchObject({ aborted: ['Q1'] });
    expect(stateOf(2)).toBe('running');
    const stop = logged(core!).filter((e) => e.type === 'desk.robot.stopAll');
    expect(stop).toHaveLength(1);
    expect(stop[0]!.data).not.toHaveProperty('via');
  });
});
