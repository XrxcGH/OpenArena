import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import type { UpdateHold } from '../src/supervisor.js';
import { APP_GUID, GITHUB, RELEASES_API, closeInstalls, compareVersions, devPage, forAllUsers, installerArgs, isNewer, isOperatorPage, parseVersion, pickRelease, startInstalls, sumOf } from '../src/updatePlan.js';

const SHA = 'a'.repeat(64);
const release = (version: string, over: Record<string, unknown> = {}) => ({
  tag_name: `v${version}`,
  draft: false,
  prerelease: version.includes('-'),
  published_at: '2026-12-23T14:42:53Z',
  assets: [
    { name: `OpenArena-${version}-win-x64.exe`, state: 'uploaded', size: 100, digest: `sha256:${SHA}` },
    { name: 'SHA256SUMS.txt', state: 'uploaded', size: 101, digest: `sha256:${SHA}` },
  ],
  ...over,
});
const hold = (over: Partial<UpdateHold> = {}): UpdateHold => ({ match: false, emergency: false, restore: false, waits: null, event: 'none', backedUp: true, backsUp: true, lastDayOver: true, nextStart: null, ...over });

describe('versions', () => {
  it('puts them in order, with numbers as numbers and a full release after its betas', () => {
    const order = ['0.1.0-alpha', '0.1.0-alpha.1', '0.1.0-beta', '0.1.0-beta.2', '0.1.0-beta.9', '0.1.0-beta.10', '0.1.0-beta.10.1', '0.1.0-rc.1', '0.1.0', '0.1.1-beta.1', '0.2.0', '0.10.0', '1.0.0'];
    for (let i = 0; i < order.length; i += 1) for (let j = 0; j < order.length; j += 1) expect(Math.sign(compareVersions(parseVersion(order[i]!)!, parseVersion(order[j]!)!)), `${order[i]} and ${order[j]}`).toBe(Math.sign(i - j));
  });

  it('reads nothing that is not a version', () => {
    for (const bad of ['', '1', '1.2', '01.2.3', '1.2.3-', '1.2.3-beta.01', '1.2.3-beta..1', '1.2.3+build', 'v1.2.3', '1.2.3 ', '../1.2.3', '1.2.3-a/b', `1.2.3-${'a'.repeat(80)}`]) expect(parseVersion(bad), bad).toBeNull();
    expect(isNewer('nonsense', '0.1.0')).toBe(false);
    expect(isNewer('0.1.0', 'nonsense')).toBe(false);
  });
});

describe('the release that counts', () => {
  const RUN = '0.1.0-beta.11';
  const pick = (list: unknown, running = RUN, betas = true) => pickRelease(list, running, betas)?.version ?? null;

  it('is the highest one, in any order, and never the running one or an older one', () => {
    expect(pick([release('0.1.0-beta.12'), release('0.1.0-beta.13'), release('0.1.0-beta.9')])).toBe('0.1.0-beta.13');
    expect(pick([release('0.1.0-beta.11'), release('0.1.0-beta.9'), release('0.0.9')])).toBeNull();
    expect(pickRelease([release('0.1.0-beta.12')], RUN, true)).toEqual({ version: '0.1.0-beta.12', tag: 'v0.1.0-beta.12', name: 'OpenArena-0.1.0-beta.12-win-x64.exe', size: 100, sha256: SHA });
  });

  it('is a beta only for a version that follows betas', () => {
    const list = [release('0.2.0-beta.1'), release('0.1.0')];
    expect(pick(list)).toBe('0.2.0-beta.1');
    expect(pick(list, RUN, false)).toBe('0.1.0');
    expect(pick(list, '0.1.0', false)).toBeNull();
    // Marked as a prerelease on GitHub, whatever its tag says.
    expect(pick([release('0.3.0', { prerelease: true })], '0.1.0', false)).toBeNull();
  });

  it('is published, with the exact installer, a digest, and the checksum file', () => {
    const v = '0.1.0-beta.12';
    const [exe, sums] = release(v).assets;
    for (const [why, over] of Object.entries({
      draft: { draft: true },
      'not published': { published_at: null },
      'no v in the tag': { tag_name: v },
      'no version': { tag_name: 'vnext' },
      'no files': { assets: [] },
      'no checksum file': { assets: [exe] },
      'another name': { assets: [{ ...exe, name: 'OpenArena-0.1.0-beta.9-win-x64.exe' }, sums] },
      'no digest': { assets: [{ ...exe, digest: null }, sums] },
      'another digest': { assets: [{ ...exe, digest: 'md5:abc' }, sums] },
      'half uploaded': { assets: [{ ...exe, state: 'starter' }, sums] },
      'too large': { assets: [{ ...exe, size: 10 ** 10 }, sums] },
      empty: { assets: [{ ...exe, size: 0 }, sums] },
    })) expect(pick([release(v, over)]), why).toBeNull();
    expect(pick({ message: 'API rate limit exceeded' })).toBeNull();
    expect(pick([null, 7, {}, release(v)])).toBe(v);
  });
});

describe('where updates come from', () => {
  it('is GitHub over https, and nothing that only looks like it', () => {
    const ok = (u: string) => GITHUB.allowed(new URL(u));
    expect(ok(RELEASES_API)).toBe(true);
    expect(GITHUB.one('v0.1.0')).toBe('https://api.github.com/repos/XrxcGH/OpenArena/releases/tags/v0.1.0');
    expect(ok(GITHUB.one('v0.1.0'))).toBe(true);
    // The most GitHub gives at once, so many betas never hide a full release.
    expect(new URL(RELEASES_API).searchParams.get('per_page')).toBe('100');
    expect(ok(GITHUB.file('v0.1.0', 'SHA256SUMS.txt'))).toBe(true);
    expect(ok('https://release-assets.githubusercontent.com/x?y=1')).toBe(true);
    for (const bad of ['http://github.com/x', 'https://github.com.evil.example/x', 'https://evil.example/github.com', 'https://github.com@evil.example/x', 'https://user@github.com/x', 'https://github.com:8443/x', 'https://raw.githubusercontent.com/x', 'file:///C:/x.exe', 'http://127.0.0.1/x']) expect(ok(bad), bad).toBe(false);
  });

  it('takes one checksum for one exact name', () => {
    const text = `${SHA}  OpenArena-1.0.0-win-x64.exe\r\n${'B'.repeat(64)} *other.exe\n`;
    expect(sumOf(text, 'OpenArena-1.0.0-win-x64.exe')).toBe(SHA);
    expect(sumOf(text, 'other.exe')).toBe('b'.repeat(64));
    expect(sumOf(text, 'OpenArena-1.0.0')).toBeNull();
    expect(sumOf(`${text}${'c'.repeat(64)}  other.exe`, 'other.exe')).toBeNull();
    expect(sumOf('<html>', 'other.exe')).toBeNull();
  });
});

describe('when an update installs by itself', () => {
  it('on close: never with an event in progress, a match, a banner, or no word from the core', () => {
    expect(closeInstalls(hold())).toBe(true);
    expect(closeInstalls(hold({ event: 'before' }))).toBe(true);
    expect(closeInstalls(hold({ event: 'finished' }))).toBe(true);
    expect(closeInstalls(hold({ event: 'inProgress' }))).toBe(false);
    expect(closeInstalls(hold({ match: true }))).toBe(false);
    expect(closeInstalls(hold({ emergency: true }))).toBe(false);
    expect(closeInstalls(hold({ restore: true }))).toBe(false);
    expect(closeInstalls(hold({ waits: 'A tablet is connected, so the update waits.' }))).toBe(false);
    expect(closeInstalls(null)).toBe(false);
  });

  it('at a start: only with no event open, or a finished one that is all in its backup', () => {
    expect(startInstalls(hold())).toBe(true);
    expect(startInstalls(hold({ event: 'finished' }))).toBe(true);
    expect(startInstalls(hold({ event: 'finished', backedUp: false }))).toBe(false);
    // The awards may still be on.
    expect(startInstalls(hold({ event: 'finished', lastDayOver: false }))).toBe(false);
    expect(startInstalls(hold({ event: 'before' }))).toBe(false);
    expect(startInstalls(hold({ event: 'inProgress' }))).toBe(false);
    expect(startInstalls(hold({ emergency: true }))).toBe(false);
    expect(startInstalls(null)).toBe(false);
  });

  it('runs the installer silent, as an update, for the same user, and opens OpenArena after it', () => {
    expect(installerArgs(false)).toEqual(['--updated', '/S', '--force-run', '/currentuser']);
    expect(installerArgs(true)).toContain('/allusers');
  });
});

describe('the installed copy', () => {
  it('is found in the registry under the name electron-builder makes from the appId', () => {
    const require = createRequire(import.meta.url);
    const { UUID } = createRequire(require.resolve('electron-builder/package.json'))('builder-util-runtime');
    const { build } = require('../package.json') as { build: { appId: string } };
    expect(APP_GUID).toBe(UUID.v5(build.appId, UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3')));
  });

  it('is for every user when the registry says so, also for an administrator who can write there', () => {
    const all = 'C:\\Program Files\\OpenArena';
    const mine = 'C:\\Users\\x\\AppData\\Local\\Programs\\OpenArena';
    expect(forAllUsers(mine, true, null, mine)).toBe(false);
    expect(forAllUsers(all, false, all, null)).toBe(true);
    expect(forAllUsers(all, true, all, null)).toBe(true);
    // Both kinds are installed: the one that runs counts.
    expect(forAllUsers(mine, true, all, mine)).toBe(false);
    expect(forAllUsers(all.toUpperCase(), true, all, mine)).toBe(true);
  });
});

describe('the page that may use the updater', () => {
  const CORE = 'http://127.0.0.1:8720';
  it('is the operator page of the core, never another page', () => {
    expect(isOperatorPage(`${CORE}/app/settings`, CORE, undefined)).toBe(true);
    for (const bad of [`${CORE}/s/score/`, `${CORE}/`, `${CORE}/application`, 'http://127.0.0.1:8903/app/', 'http://192.168.1.5:8720/app/', 'file:///C:/app/', '', 'null']) expect(isOperatorPage(bad, CORE, undefined), bad).toBe(false);
    expect(isOperatorPage('http://127.0.0.1:8720/app/', null, undefined)).toBe(false);
  });

  it('comes from a dev server only in a run from source', () => {
    const env = { OPENARENA_UI_DEV_URL: 'http://localhost:5173/' };
    expect(devPage(true, env)).toBeUndefined();
    expect(devPage(false, env)).toBe(env.OPENARENA_UI_DEV_URL);
    expect(isOperatorPage('http://localhost:5173/', CORE, env.OPENARENA_UI_DEV_URL)).toBe(true);
  });
});
