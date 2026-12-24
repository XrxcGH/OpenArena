import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateHold } from '../src/supervisor.js';
import { GITHUB, RELEASES_API, SUMS_FILE } from '../src/updatePlan.js';
import { CHECK_EVERY_MS, FIRST_CHECK_MS, LOAD_RETRY_MS, Updater, type UpdaterDeps } from '../src/updater.js';

const V = '0.1.0-beta.12';
const NAME = `OpenArena-${V}-win-x64.exe`;
const BYTES = Buffer.from('an installer '.repeat(5000));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const STORE = 'https://release-assets.githubusercontent.com/store/';

let root: string;
let now: number;
let hold: UpdateHold | null;
let ending: boolean;
/** Each address asked for, with its headers. */
let asked: Array<{ url: string; headers: Record<string, string> }>;
let launched: Array<{ file: string; args: string[] }>;
/** What the fake GitHub has. */
let site: { online: boolean; status: number; releases: unknown[]; bytes: Buffer; sums: string; redirect: string };

const release = (version = V, digest = sha(BYTES)) => ({ tag_name: `v${version}`, draft: false, prerelease: true, published_at: 'x', assets: [{ name: `OpenArena-${version}-win-x64.exe`, state: 'uploaded', size: BYTES.length, digest: `sha256:${digest}` }, { name: SUMS_FILE, state: 'uploaded', size: 9 }] });

const github: typeof fetch = async (input, init) => {
  const url = String(input);
  const headers = (init?.headers ?? {}) as Record<string, string>;
  asked.push({ url, headers });
  init?.signal?.throwIfAborted();
  if (!site.online) throw new TypeError('fetch failed');
  if (url === RELEASES_API) return new Response(JSON.stringify(site.status === 200 ? site.releases : { message: 'rate limit' }), { status: site.status });
  if (url.startsWith('https://github.com/')) return new Response(null, { status: 302, headers: { location: `${site.redirect}${url.split('/').at(-1)}` } });
  if (url.endsWith(SUMS_FILE)) return new Response(site.sums);
  const from = Number(/^bytes=(\d+)-$/.exec(headers.Range ?? '')?.[1] ?? 0);
  return new Response(new Uint8Array(site.bytes.subarray(from)), from ? { status: 206, headers: { 'content-range': `bytes ${from}-${site.bytes.length - 1}/${site.bytes.length}` } } : {});
};

const make = (over: Partial<UpdaterDeps> = {}) =>
  new Updater({
    version: '0.1.0-beta.11',
    dir: join(root, 'updates'),
    stateFile: join(root, 'update.json'),
    source: GITHUB,
    notHere: null,
    allUsers: false,
    leftovers: [join(root, 'left')],
    hold: () => hold,
    ending: () => ending,
    changed: () => undefined,
    fetch: github,
    now: () => now,
    launch: async (file, args) => (launched.push({ file, args }), 4242),
    alive: () => false,
    ...over,
  });
const HOME: UpdateHold = { match: false, emergency: false, event: 'none', backedUp: true };
const saved = () => JSON.parse(readFileSync(join(root, 'update.json'), 'utf8'));
const settled = (u: Updater) => vi.waitFor(() => expect(['checking', 'loading']).not.toContain(u.view().state));
/** An updater that has found and loaded the new version. */
async function ready(over: Partial<UpdaterDeps> = {}): Promise<Updater> {
  const u = make(over);
  await u.check();
  u.tick();
  await settled(u);
  expect(u.readyVersion).toBe(V);
  return u;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'openarena-updater-'));
  now = Date.parse('2027-01-10T10:00:00Z');
  hold = HOME;
  ending = false;
  asked = [];
  launched = [];
  site = { online: true, status: 200, releases: [release()], bytes: BYTES, sums: `${sha(BYTES)}  ${NAME}\n`, redirect: STORE };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('finding an update', () => {
  it('asks a little after start and then every 6 hours, and says nothing about this computer', async () => {
    site.releases = [];
    const u = make();
    u.tick();
    expect(asked).toHaveLength(0);
    now += FIRST_CHECK_MS;
    u.tick();
    await settled(u);
    expect(u.view()).toMatchObject({ state: 'upToDate', newest: null, says: null, checkedAt: new Date(now).toISOString() });
    now += CHECK_EVERY_MS - 1;
    u.tick();
    expect(asked).toHaveLength(1);
    now += 1;
    u.tick();
    await settled(u);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toEqual({ url: RELEASES_API, headers: { 'User-Agent': 'OpenArena', Accept: 'application/vnd.github+json' } });
  });

  it('stays quiet with no internet or too many questions, and keeps what it knew', async () => {
    const u = make();
    site.online = false;
    await u.check();
    expect(u.view()).toMatchObject({ state: 'notChecked', says: expect.stringContaining('normal with no internet') });
    site.online = true;
    site.status = 403;
    await u.check();
    expect(u.view()).toMatchObject({ state: 'notChecked', checkedAt: null });
    site.status = 200;
    await u.check();
    expect(u.view()).toMatchObject({ newest: V, says: null });
  });

  it('does nothing by itself when that is off, and still answers a person', async () => {
    const u = make();
    u.set({ byItself: false });
    now += CHECK_EVERY_MS * 2;
    u.tick();
    expect(asked).toHaveLength(0);
    await u.check(true);
    u.tick();
    expect(u.view().state).toBe('available');
    u.want();
    await settled(u);
    expect(u.view()).toMatchObject({ state: 'ready', auto: false });
    expect(u.onClose()).toBeNull();
    // The switches are kept.
    expect(make().view()).toMatchObject({ byItself: false, betas: true });
  });

  it('forgets a beta when betas are turned off, and a release that was taken back', async () => {
    const u = await ready();
    u.set({ betas: false });
    expect(u.view()).toMatchObject({ newest: null, betas: false });
    u.tick();
    await settled(u);
    expect(u.view().state).toBe('upToDate');
    const again = await ready({ stateFile: join(root, 'other.json') });
    site.releases = [];
    await again.check();
    expect(again.onClose()).toBeNull();
    expect(readdirSync(join(root, 'updates'))).toEqual([]);
  });

  it('never asks anywhere on a run that cannot update itself', async () => {
    const u = make({ notHere: 'Not here.' });
    now += CHECK_EVERY_MS;
    u.tick();
    await u.check(true);
    u.want();
    expect(asked).toHaveLength(0);
    expect(u.view()).toMatchObject({ state: 'notHere', says: 'Not here.' });
  });
});

describe('the download', () => {
  it('lands under its own name only when both checksums match', async () => {
    const u = await ready();
    expect(readdirSync(join(root, 'updates'))).toEqual([NAME]);
    expect(u.view()).toMatchObject({ state: 'ready', auto: true });
    expect(make().readyVersion).toBe(V);
  });

  it.each([
    ['the file is another one', () => void (site.bytes = Buffer.from(BYTES.map((b) => b ^ 1)))],
    ['the file is longer', () => void (site.bytes = Buffer.concat([BYTES, BYTES]))],
    ['SHA256SUMS.txt says another sum', () => void (site.sums = `${'0'.repeat(64)}  ${NAME}\n`)],
    ['SHA256SUMS.txt does not name it', () => void (site.sums = `${sha(BYTES)}  other.exe\n`)],
    ['the API says another sum', () => void (site.releases = [release(V, '0'.repeat(64))])],
  ])('is deleted when %s, and is not tried without end', async (_why, spoil) => {
    spoil();
    const u = make();
    await u.check();
    for (let i = 0; i < 5; i += 1) {
      u.tick();
      await settled(u);
      now += LOAD_RETRY_MS;
    }
    expect(u.view()).toMatchObject({ state: 'failed', says: expect.stringContaining('did not match its checksum') });
    expect(readdirSync(join(root, 'updates'))).toEqual([]);
    expect(asked.filter((a) => a.url === `https://github.com/XrxcGH/OpenArena/releases/download/v${V}/${NAME}`)).toHaveLength(2);
    expect(u.onClose()).toBeNull();
  });

  it('does not follow a redirect to another host', async () => {
    site.redirect = 'https://evil.example/';
    const u = make();
    await u.check();
    u.tick();
    await vi.waitFor(() => expect(u.view().says).toContain('The download stopped.'));
    expect(asked.some((a) => a.url.includes('evil'))).toBe(false);
    expect(u.readyVersion).toBeNull();
  });

  it('never runs with a match loaded or no word from the core, stops for one, and goes on where it was', async () => {
    const u = make();
    await u.check();
    hold = { ...HOME, match: true };
    u.tick();
    hold = null;
    u.tick();
    expect(asked).toHaveLength(1);

    // Half of the file arrives, then a match is loaded.
    hold = HOME;
    const half = Math.floor(BYTES.length / 2);
    const slow: typeof fetch = async (input, init) => {
      if (!String(input).startsWith(STORE) || String(input).endsWith(SUMS_FILE)) return github(input, init);
      asked.push({ url: String(input), headers: init?.headers as Record<string, string> });
      return new Response(new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(BYTES.subarray(0, half)));
          init!.signal!.addEventListener('abort', () => c.error(new Error('aborted')));
        },
      }));
    };
    let line: typeof fetch = slow;
    const paused = make({ fetch: (i, o) => line(i, o) });
    await paused.check();
    paused.tick();
    await vi.waitFor(() => expect(paused.view().percent).toBe(50));
    hold = { ...HOME, match: true };
    paused.tick();
    await vi.waitFor(() => expect(readFileSync(join(root, 'updates', `${sha(BYTES)}.part`))).toHaveLength(half));
    expect(paused.view()).toMatchObject({ state: 'loading', paused: true, says: null });
    line = github;
    hold = HOME;
    await vi.waitFor(() => {
      paused.tick();
      expect(paused.readyVersion).toBe(V);
    });
    expect(asked.some((a) => a.headers.Range === `bytes=${half}-`)).toBe(true);
  });
});

describe('the install', () => {
  it('stops the core first, then runs the checked file once, and the next version cleans up', async () => {
    const u = await ready();
    expect(u.onClose()).toBe(V);
    const stop = vi.fn(async () => (expect(launched).toHaveLength(0), null));
    expect(await u.run(stop)).toEqual({ ok: true, says: '', stopped: true });
    expect(launched).toEqual([{ file: join(root, 'updates', NAME), args: ['--updated', '/S', '--force-run', '/currentuser'] }]);
    expect(saved().attempt).toEqual({ version: V, at: now, pid: 4242 });

    mkdirSync(join(root, 'left'));
    writeFileSync(join(root, 'left', 'installer.exe'), 'x');
    const next = make({ version: V });
    expect(next.settle()).toBeNull();
    await vi.waitFor(() => {
      next.tick();
      expect(existsSync(join(root, 'updates')) || existsSync(join(root, 'left'))).toBe(false);
    });
    expect(next.view().newest).toBeNull();
    expect(saved()).toMatchObject({ attempt: null, failed: null, ready: null });
  });

  it('is left alone when the core refuses', async () => {
    const u = await ready();
    expect(await u.run(async () => 'A match is loaded.')).toEqual({ ok: false, says: 'A match is loaded.', stopped: false });
    expect(launched).toHaveLength(0);
    expect(u.readyVersion).toBe(V);
  });

  it('never runs a file that changed after its download, before or while the core stops', async () => {
    const u = await ready();
    writeFileSync(join(root, 'updates', NAME), Buffer.alloc(BYTES.length));
    const stop = vi.fn(async () => null);
    expect(await u.run(stop)).toMatchObject({ ok: false, stopped: false });
    expect(stop).not.toHaveBeenCalled();
    expect(existsSync(join(root, 'updates', NAME))).toBe(false);

    const late = await ready({ stateFile: join(root, 'late.json') });
    expect(await late.run(async () => (writeFileSync(join(root, 'updates', NAME), Buffer.alloc(BYTES.length)), null))).toMatchObject({ ok: false, stopped: true });
    expect(launched).toHaveLength(0);
  });

  it('does not start while Windows shuts down', async () => {
    const u = await ready();
    expect(await u.run(async () => ((ending = true), null))).toMatchObject({ ok: false, stopped: true });
    expect(launched).toHaveLength(0);
    expect(u.onClose()).toBeNull();
    expect(make().onStart()).toBeNull();
  });

  it('waits for the event to end, and an installation for every user waits for a person', async () => {
    const u = await ready();
    hold = { ...HOME, event: 'inProgress' };
    expect(u.view().state).toBe('waits');
    expect(u.onClose()).toBeNull();
    hold = HOME;
    const shared = await ready({ allUsers: true, stateFile: join(root, 'all.json') });
    expect(shared.onClose()).toBeNull();
    expect(shared.view()).toMatchObject({ state: 'ready', auto: false });
  });

  it('runs at a start only when the last run saw no event in progress', async () => {
    const u = await ready();
    expect(make().onStart()).toBe(V);
    hold = { ...HOME, event: 'inProgress' };
    u.tick();
    expect(make().onStart()).toBeNull();
    hold = HOME;
    u.tick();
    // The core is gone or starts: not known counts as in progress.
    hold = null;
    u.tick();
    expect(make().onStart()).toBeNull();
  });

  it('says once that it did not happen, and does not try that version by itself again', async () => {
    const u = await ready();
    await u.run(async () => null);
    // The old version opens while the installer still runs, and later when it is gone.
    expect(make({ alive: () => true }).settle()).toBe('updating');
    const old = make();
    expect(old.settle()).toBe('failed');
    expect(old.view()).toMatchObject({ state: 'failed', newest: V, says: expect.stringContaining('did not install') });
    expect(old.onStart()).toBeNull();
    const later = make();
    expect(later.settle()).toBeNull();
    await later.check();
    for (let i = 0; i < 3; i += 1) later.tick();
    await settled(later);
    expect(later.view()).toMatchObject({ state: 'failed', auto: false });
    // A person can still try, and a newer version goes by itself.
    later.want();
    await vi.waitFor(() => {
      later.tick();
      expect(later.readyVersion).toBe(V);
    });
    expect(later.onClose()).toBeNull();
    const next = '0.1.0-beta.13';
    site.releases = [release(next), release()];
    site.sums = `${sha(BYTES)}  OpenArena-${next}-win-x64.exe\n`;
    await later.check();
    await vi.waitFor(() => {
      later.tick();
      expect(later.onClose()).toBe(next);
    });
  });

  it('counts an installer that Windows blocks as failed at once', async () => {
    const u = await ready({ launch: () => Promise.reject(new Error('blocked')) });
    expect(await u.run(async () => null)).toMatchObject({ ok: false, stopped: true, says: expect.stringContaining('did not install') });
    expect(u.view().state).toBe('failed');
    expect(saved()).toMatchObject({ ready: null, failed: { version: V } });
    // The next start says it, and the one after that does not.
    expect(make().settle()).toBe('failed');
    expect(make().settle()).toBeNull();
  });
});
