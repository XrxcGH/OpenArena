#!/usr/bin/env node
// Proves that a published release updates itself to the newest one, on a throwaway Windows machine: installs the older
// installer from its release page, and lets OpenArena find, load, and install the newer one from GitHub. Run it after
// each release. FROM and TO name the versions; without them, the two newest releases. It installs OpenArena for this
// user and writes to Documents/OpenArena, so it runs only on GitHub's machines, or with OPENARENA_UPDATE_TEST_HERE=1.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apps, check, closeByHand, contents, cores, installed, makeEvent, processes, ps, until } from './installed-app.mjs';
import { HOOK } from './update-hook.mjs';

if (process.platform !== 'win32' || (process.env.GITHUB_ACTIONS !== 'true' && process.env.OPENARENA_UPDATE_TEST_HERE !== '1')) {
  console.error('This test installs OpenArena on this computer. It runs on a GitHub Windows machine.');
  process.exit(1);
}

const userData = join(process.env.APPDATA, 'OpenArena');
const settings = join(userData, 'machine');
const events = join(ps("[Environment]::GetFolderPath('MyDocuments')"), 'OpenArena', 'events');
const stateFile = join(userData, 'update.json');
const work = process.env.RUNNER_TEMP ?? tmpdir();
const appLog = join(work, 'openarena-desktop.log');
const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'));

// The token only keeps this list clear of the API limit of a shared machine. OpenArena gets none.
const { GH_TOKEN: token, ...appEnv } = process.env;

const get = async (url, headers = {}, ms = 30_000) => {
  const r = await fetch(url, { headers: { 'User-Agent': 'OpenArena-test', ...headers }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${url} answered ${r.status}.`);
  return r;
};

/** The two releases of this run, and the installer and checksum of each. */
async function releases() {
  const list = (await (await get('https://api.github.com/repos/XrxcGH/OpenArena/releases?per_page=100', token ? { Authorization: `Bearer ${token}` } : {})).json())
    .filter((r) => !r.draft)
    .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
  const at = (name, otherwise) => {
    const wanted = name?.trim().replace(/^v/, '');
    const i = wanted ? list.findIndex((r) => r.tag_name === `v${wanted}`) : otherwise;
    if (!list[i]) throw new Error(wanted ? `There is no published release v${wanted}.` : 'There are not two published releases.');
    return i;
  };
  const toAt = at(process.env.TO, 0);
  // OpenArena always takes the newest, so no other target can be tested.
  if (toAt !== 0) throw new Error(`OpenArena updates to the newest release, ${list[0].tag_name}, so \`to\` must be that one.`);
  const fromAt = at(process.env.FROM, 1);
  if (fromAt <= toAt) throw new Error('`from` must be older than `to`.');
  return Promise.all([fromAt, toAt].map(async (i) => {
    const release = list[i];
    const version = release.tag_name.slice(1);
    const name = `OpenArena-${version}-win-x64.exe`;
    const url = (n) => {
      const a = release.assets.find((x) => x.name === n);
      if (!a) throw new Error(`${release.tag_name} has no ${n}.`);
      return a.browser_download_url;
    };
    const sums = await (await get(url('SHA256SUMS.txt'))).text();
    const sha256 = sums.split(/\r?\n/).map((l) => l.trim().split(/ [ *]/)).find(([, n]) => n === name)?.[0]?.toLowerCase();
    if (!sha256) throw new Error(`SHA256SUMS.txt of ${release.tag_name} does not list ${name}.`);
    return { version, name, sha256, url: url(name) };
  }));
}

const api = (path) => `http://127.0.0.1:8720${path}`;
const health = async () => (await get(api('/api/health'), {}, 2000)).json();
let cookie = '';
const call = async (path, body) => {
  const r = await fetch(api(path), { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  // Quiet when it works: one of these is asked again and again.
  if (!r.ok) throw new Error(`${path} answered ${r.status}.`);
  const set = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  if (set) cookie = set;
  return r.json();
};

let here = null;
try {
  check(!existsSync(userData) && !existsSync(events) && !installed(), 'no OpenArena was on this computer');
  const [from, to] = await releases();
  console.log(`From ${from.version} to ${to.version}.`);

  const setup = join(work, from.name);
  writeFileSync(setup, Buffer.from(await (await get(from.url, {}, 300_000)).arrayBuffer()));
  check(createHash('sha256').update(readFileSync(setup)).digest('hex') === from.sha256, `${from.name} matches SHA256SUMS.txt`);
  check(spawnSync(setup, ['/S', '/currentuser'], { timeout: 300_000 }).status === 0, 'the installer ended well');
  here = await until(`${from.version} is installed`, 120, () => (installed()?.version === from.version ? installed() : null));
  check(!readFileSync(join(here.dir, 'resources', 'app.asar')).includes(HOOK), 'the published build has no test hook');

  const id = 'update-test';
  makeEvent(events, settings, id);
  const log = openSync(appLog, 'a');
  spawn(join(here.dir, 'OpenArena.exe'), [], { detached: true, stdio: ['ignore', log, log], env: appEnv }).unref();
  closeSync(log);
  await until(`${from.version} runs, with its core`, 120, async () => (await health()).version === from.version);

  const code = 'Kestrel-Harbor-42';
  await call('/api/wizard/admin-code', { code, confirm: code });
  await call('/api/events/close', {});
  await until('the Events home is open', 60, async () => (await call('/api/desk')).library?.home === true);
  const before = contents(events);
  check([...before].some(([f, bytes]) => f.endsWith('.ndjson') && bytes.includes('"desk.event.closed"')), 'the event has a log, and is closed');

  // The first check is half a minute after the start. One that gets no answer is made again 15 minutes later.
  await until(`${from.version} found and loaded ${to.version} from GitHub`, 1200, () => readState().ready?.version === to.version);
  const loaded = readState();
  console.log(JSON.stringify(loaded));
  check(loaded.ready.sha256 === to.sha256, 'what it loaded has the checksum of the release');
  check(loaded.byItself === true && loaded.betas === null, 'the update settings are as installed');
  check(processes(here.dir).length > 0 && installed().version === from.version, 'nothing installs while OpenArena is open');

  closeByHand(apps(processes(here.dir))[0].pid);
  await until(`${to.version} is installed`, 300, () => installed()?.version === to.version);
  await until(`${to.version} opens by itself, with its core`, 180, async () => processes(here.dir).length > 0 && (await health()).version === to.version);
  await until('update.json shows the update as done, with no failure', 60, () => {
    const s = readState();
    return s.attempt === null && s.failed === null && s.refused === null;
  });
  const done = readState();
  console.log(JSON.stringify(done));
  check(done.byItself === true && done.betas === null, 'the update settings are still as installed');
  check(installed().dir === here.dir, 'it is in the same folder');
  const list = processes(here.dir);
  check(apps(list).length === 1 && cores(list).length === 1, `one app and one core run (${apps(list).length} and ${cores(list).length})`);

  await call('/api/session/sign-in', { role: 'admin', code });
  check((await call('/api/events')).events.some((e) => e.id === id), 'the event is still in the list');
  const after = contents(events);
  check(['event.json', 'teams.json'].every((f) => after.get(join(id, f))?.equals(before.get(join(id, f)))), 'the settings and the teams of the event are the same');
  check([...before].filter(([f]) => f.endsWith('.ndjson')).every(([f, bytes]) => after.get(f)?.subarray(0, bytes.length).equals(bytes)), 'every old entry of the event log is unchanged');
  console.log(`\nOpenArena ${from.version} updated itself to ${to.version}.`);
} catch (err) {
  console.error(err);
  for (const f of [stateFile, appLog]) if (existsSync(f)) console.error(`${f}:\n${readFileSync(f, 'utf8').split('\n').slice(-100).join('\n')}`);
  process.exitCode = 1;
} finally {
  if (here) for (const p of apps(processes(here.dir))) spawnSync('taskkill', ['/F', '/T', '/PID', String(p.pid)]);
}
