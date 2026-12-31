#!/usr/bin/env node
// A whole simulated day at 4x with every crowd feature and the autopilot on, watched from the desk.
// node scripts/sim-day.mjs frc|ftc <folder for the logs> [--slow]   after npm run build. About 3 hours.
// --slow makes every look of the autopilot too slow for two minutes, once in the morning and once at lunch.

import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [program, out, extra] = process.argv.slice(2);
if (!['frc', 'ftc'].includes(program) || !out) throw new Error('node scripts/sim-day.mjs frc|ftc <folder for the logs> [--slow]');
const box = resolve(out);
mkdirSync(box, { recursive: true });
const folder = join(box, 'event');
const slowFile = join(box, 'slow');
const PORT = 8890;
const SLOW_MS = 120_000;
/** The autopilot tries again after a minute, and never during a match of about 3 minutes. */
const BACK_MS = 6 * 60_000;

const log = createWriteStream(join(box, 'watch.log'));
const say = (...words) => {
  const line = `${new Date().toISOString().slice(11, 19)}  ${words.join(' ')}`;
  console.log(line);
  log.write(`${line}\n`);
};

const day = spawn(process.execPath, [join(here, 'simulator', 'index.mjs'), '--program', program, '--speed', '4', '--exit', '--no-build', '--port', String(PORT), '--folder', folder], {
  env: { ...process.env, NODE_OPTIONS: `--require "${join(here, 'sim-day-looks.cjs').replaceAll('\\', '/')}"`, SIM_DAY_SLOW: slowFile, SIM_DAY_LOOKS: join(box, 'looks') },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const dayLog = createWriteStream(join(box, 'day.log'));
day.stdout.pipe(dayLog);
let over = null;
day.on('exit', (code) => (over = code ?? 1));

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Through the simulated desk, as its page asks. */
const desk = (method, path, body) =>
  new Promise((done) => {
    const host = `desk.localhost:${PORT + 1}`;
    const q = request({ host: '127.0.0.1', port: PORT + 1, path, method, timeout: 20_000, headers: { host, origin: `http://${host}`, 'content-type': 'application/json' } }, (a) => {
      let text = '';
      a.on('data', (d) => (text += d));
      a.on('end', () => {
        try {
          done({ status: a.statusCode, body: JSON.parse(text) });
        } catch {
          done({ status: a.statusCode, body: text.slice(0, 200) });
        }
      });
    });
    q.on('timeout', () => q.destroy());
    q.on('error', (e) => done({ status: 0, body: e.message }));
    q.end(body && JSON.stringify(body));
  });

const wrong = [];
const fault = (text) => {
  say('FAULT', text);
  wrong.push(text);
};
const count = { looks: 0, stops: 0, back: 0, resumed: 0, slow: 0, fun: 0, notNow: false, shown: {} };
const funSeen = new Set();

async function turnOn() {
  const code = /Admin code of this test event: (\S+)/.exec(readFileSync(join(folder, 'SIMULATION.txt'), 'utf8'))[1];
  await desk('POST', '/api/session', { role: 'admin', code });
  const on = Object.fromEntries(['upNext', 'rankings', 'teamsNext', 'breakClock', 'thanks', 'bestOfDay'].map((id) => [id, true]));
  const features = await desk('POST', '/api/event/crowd', { change: { on } });
  const auto = await desk('POST', '/api/event/crowd', { change: { autopilot: true } });
  return features.status === 200 && auto.status === 200;
}

let on = false;
let failedAt = null;
let slowUntil = 0;
let lastSlow = 0;
let pausedFor = 0;
let overMatch = 0;
let last = '';
const slowed = new Set();
while (over === null) {
  await sleep(3000);
  if (!on) {
    on = await turnOn().catch(() => false);
    if (on) say('autopilot on');
    continue;
  }
  const [crowd, state] = await Promise.all([desk('GET', '/api/crowd'), fetch(`http://127.0.0.1:${PORT}/api/public-state`).then((r) => r.json(), () => null)]);
  if (crowd.status === 401 || crowd.status === 403) on = false;
  if (crowd.status !== 200 || !state) continue;
  const now = Date.now();
  const { strip } = crowd.body;
  count.looks += 1;
  const matches = Object.values(state.matches.byKey);
  const running = matches.some((m) => m.state === 'running');
  for (const m of matches) if (m.match.fun) funSeen.add(m.match.matchKey);
  count.fun = funSeen.size;
  count.notNow ||= state.screens.fun?.notNow === true;

  if (strip.failed && failedAt === null) {
    failedAt = now;
    count.stops += 1;
    say('the autopilot stopped', slowUntil ? '(looks are slow on purpose)' : '');
    if (!slowUntil) fault('The autopilot stopped by itself.');
  }
  if (!strip.failed && failedAt !== null) {
    say('the autopilot is back after', Math.round((now - failedAt) / 1000), 's', running ? 'DURING A MATCH' : '');
    count.back += 1;
    failedAt = null;
  }
  if (failedAt !== null && !slowUntil && now - Math.max(failedAt, lastSlow) > BACK_MS) {
    fault('The autopilot did not come back.');
    failedAt = Infinity;
  }

  // After an emergency the autopilot waits for a person. Here that is this script.
  pausedFor = strip.paused !== null && !state.alerts.emergency ? pausedFor + 1 : 0;
  if (pausedFor === 4) {
    const r = await desk('POST', '/api/event/crowd', { change: { pause: false } });
    count.resumed += 1;
    say('RESUME', r.status);
    pausedFor = 0;
  }

  overMatch = running && strip.on.id ? overMatch + 1 : 0;
  if (overMatch === 2) fault(`Over a running match: ${JSON.stringify(strip.on)}`);
  const shown = `${strip.on.kind} ${strip.on.id ?? ''}`.trim();
  if (shown !== last) count.shown[shown] = (count.shown[shown] ?? 0) + 1;
  last = shown;

  if (slowUntil && now > slowUntil) {
    rmSync(slowFile, { force: true });
    [slowUntil, lastSlow] = [0, now];
    say('looks are normal again');
  }
  const when = [state.alerts.statusCard?.kind, state.screens.break?.kind].includes('lunch') ? 'lunch' : matches.filter((m) => m.postedSeq).length >= 3 ? 'morning' : null;
  if (extra === '--slow' && when && !slowed.has(when) && !slowUntil && failedAt === null && !running && strip.paused === null) {
    slowed.add(when);
    count.slow += 1;
    writeFileSync(slowFile, '');
    slowUntil = now + SLOW_MS;
    say('looks are slow on purpose:', when);
  }
}

await sleep(1000);
if (over !== 0) fault(`The day ended with code ${over}. See day.log.`);
if (count.looks === 0) fault('The autopilot was never watched.');
if (extra === '--slow' && (count.slow !== 2 || count.stops < 2 || count.back !== count.stops)) fault('The two slow spells did not each stop the autopilot and let it come back.');
const looks = readdirSync(box).filter((f) => /^looks-\d+\.json$/.test(f)).flatMap((f) => JSON.parse(readFileSync(join(box, f), 'utf8'))).sort((a, b) => a - b);
if (looks.length === 0) fault('No look was timed.');
say('LOOKS', looks.length, 'middle', looks[looks.length >> 1], 'ms, slowest', looks.slice(-5).reverse().join(', '), 'ms, over 100 ms:', looks.filter((ms) => ms > 100).length, 'over 500 ms:', looks.filter((ms) => ms > 500).length);
say('COUNTS', JSON.stringify(count));
say(wrong.length === 0 ? 'NO FAULT' : `${wrong.length} FAULTS: ${wrong.join(' | ')}`);
log.end(() => process.exit(wrong.length === 0 ? 0 : 1));
