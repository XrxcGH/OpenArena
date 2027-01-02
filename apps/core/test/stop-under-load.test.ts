/**
 * Stop All at the desk while a device that is not signed in floods the core with large, deeply nested posts.
 * Only the public HTTP API, so the same file gives a before and an after number on an older build.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../src/core.js';

/** The flood, in its own thread so that it does not slow the measuring. From 127.0.0.2, which is no desk and has no session. */
const FLOOD = `
const { workerData, parentPort } = require('node:worker_threads');
const http = require('node:http');
const body = Buffer.from('{"role":"desk","code":"x","token":"x","a":' + '['.repeat(524000) + ']'.repeat(524000) + '}');
let open = 0;
let sent = 0;
const post = () => {
  open += 1;
  sent += 1;
  const req = http.request({ host: '127.0.0.1', port: workerData.port, path: workerData.path, method: 'POST', localAddress: '127.0.0.2', agent: false, headers: { 'Content-Type': 'application/json', 'Content-Length': body.length } }, (res) => res.resume());
  req.on('error', () => {});
  req.on('close', () => (open -= 1));
  req.end(body);
};
const wave = () => {
  for (let i = 0; i < 30 && open < 150; i += 1) post();
  parentPort.postMessage(sent);
};
wave();
setInterval(wave, 200);
`;

let dir: string;
let core: RunningCore;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-load-'));
  core = await startCore({ dataDir: join(dir, 'data'), settingsDir: join(dir, 'machine'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'load', program: 'ftc', version: 'test', lan: false });
});
afterAll(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

/** One press of Stop All at the desk, in ms until its answer. */
async function press(): Promise<number> {
  const from = performance.now();
  const res = await fetch(`http://127.0.0.1:${core.port}/api/robot/stop-all`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(8000) });
  await res.arrayBuffer();
  expect(res.status).toBe(200);
  return performance.now() - from;
}

/** Up to ten presses, and no more once they have taken 8 s. */
async function presses(): Promise<{ middle: number; slowest: number }> {
  const took: number[] = [];
  const until = performance.now() + 8000;
  while (took.length < 10 && performance.now() < until) {
    took.push(await press());
    await new Promise((r) => setTimeout(r, 100));
  }
  took.sort((a, b) => a - b);
  return { middle: Math.round(took[Math.floor(took.length / 2)]!), slowest: Math.round(took.at(-1)!) };
}

describe('Stop All under a flood from a device that is not signed in', () => {
  it.each(['/api/session/sign-in', '/api/crew/join'])('answers soon with posts to %s', { timeout: 28_000 }, async (path) => {
    const quiet = await presses();
    const flood = new Worker(FLOOD, { eval: true, workerData: { port: core.port, path } });
    try {
      await new Promise<void>((done, fail) => {
        flood.once('message', () => done());
        flood.once('error', fail);
      });
      await new Promise((r) => setTimeout(r, 1000));
      const loaded = await presses();
      console.log(`Stop All with posts to ${path}: quiet middle ${quiet.middle} ms, slowest ${quiet.slowest} ms. Under load middle ${loaded.middle} ms, slowest ${loaded.slowest} ms.`);
      // On GitHub the middle was about 600 ms before the size limit, and 4 ms with it.
      // On a slow disk every answer waits SAFETY_ANSWER_MS (250 ms) for the save, also with no load, and it can turn slow at any time.
      expect(loaded.middle).toBeLessThan(Math.max(300, quiet.middle + 150));
      expect(loaded.slowest).toBeLessThan(1500);
    } finally {
      await flood.terminate();
    }
  });
});
