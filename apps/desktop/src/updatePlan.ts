/**
 * The decisions of the updater: which release counts, which addresses are
 * allowed, and when an update may install. Pure, so it is tested without a
 * network, a disk, or Electron.
 */

import type { UpdateHold } from './supervisor.js';

/** Where updates come from. No setting and no environment variable changes it. */
export const RELEASES_API = 'https://api.github.com/repos/XrxcGH/OpenArena/releases?per_page=100';
const RELEASE_BY_TAG = 'https://api.github.com/repos/XrxcGH/OpenArena/releases/tags/';
export const RELEASES_PAGE = 'https://github.com/XrxcGH/OpenArena/releases';
/** GitHub's own hosts. A release file is served from one of the last two, after a redirect. */
const GITHUB_HOSTS: readonly string[] = ['api.github.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
export const SUMS_FILE = 'SHA256SUMS.txt';
/** An installer is about 120 MB. */
export const MOST_BYTES = 500 * 1024 * 1024;

/** Where the updater reads from. A test build has another one (updateTestSource.ts). */
export interface UpdateSource {
  api: string;
  /** The address that answers for one release alone. */
  one(tag: string): string;
  /** The address of one file of a release. */
  file(tag: string, name: string): string;
  allowed(url: URL): boolean;
}

export const GITHUB: UpdateSource = {
  api: RELEASES_API,
  one: (tag) => `${RELEASE_BY_TAG}${tag}`,
  file: (tag, name) => `${RELEASES_PAGE}/download/${tag}/${name}`,
  allowed: (url) => url.protocol === 'https:' && url.port === '' && url.username === '' && GITHUB_HOSTS.includes(url.hostname),
};

export interface Version {
  main: [number, number, number];
  /** Empty for a full release. */
  pre: Array<number | string>;
}

const NUM = '(0|[1-9]\\d{0,8})';
const SEMVER = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}(?:-((?:0|[1-9]\\d{0,8}|\\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9]\\d{0,8}|\\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?$`);

/** Semantic versioning without build details, which OpenArena never uses. Null for anything else. */
export function parseVersion(text: string): Version | null {
  const m = text.length <= 64 ? SEMVER.exec(text) : null;
  if (!m) return null;
  return { main: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [] };
}

/** Below 0 when a is older than b, above 0 when it is newer: beta.9, beta.10, then the full release. */
export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i += 1) if (a.main[i] !== b.main[i]) return a.main[i]! - b.main[i]!;
  if (a.pre.length === 0 || b.pre.length === 0) return b.pre.length - a.pre.length;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    if (typeof x !== typeof y) return typeof x === 'number' ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export function isNewer(candidate: string, running: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(running);
  return a !== null && b !== null && compareVersions(a, b) > 0;
}

export const isBeta = (version: string): boolean => (parseVersion(version)?.pre.length ?? 0) > 0;
export const installerName = (version: string): string => `OpenArena-${version}-win-x64.exe`;

export interface Update {
  version: string;
  tag: string;
  name: string;
  size: number;
  /** From the GitHub API. */
  sha256: string;
}

/**
 * The newest release that counts: published, a tag that is v and a higher version, the Windows installer with exactly
 * the name of that version and a digest, and the checksum file. `betas` also takes betas.
 */
export function pickRelease(releases: unknown, running: string, betas: boolean): Update | null {
  let best: Update | null = null;
  for (const r of Array.isArray(releases) ? (releases as Array<Record<string, unknown> | null>) : []) {
    if (!r || r.draft !== false || typeof r.published_at !== 'string' || typeof r.tag_name !== 'string' || !r.tag_name.startsWith('v')) continue;
    const version = r.tag_name.slice(1);
    if (!isNewer(version, best?.version ?? running)) continue;
    if (!betas && (r.prerelease !== false || isBeta(version))) continue;
    const assets = (Array.isArray(r.assets) ? r.assets : []) as Array<Record<string, unknown> | null>;
    const uploaded = (name: string) => assets.find((a) => a?.name === name && a.state === 'uploaded');
    const exe = uploaded(installerName(version));
    const sha256 = /^sha256:([0-9a-f]{64})$/.exec(String(exe?.digest))?.[1];
    if (!exe || !sha256 || !uploaded(SUMS_FILE) || !Number.isInteger(exe.size) || (exe.size as number) <= 0 || (exe.size as number) > MOST_BYTES) continue;
    best = { version, tag: r.tag_name, name: installerName(version), size: exe.size as number, sha256 };
  }
  return best;
}

/** The checksum of one file in SHA256SUMS.txt. Null when it is missing or listed twice. */
export function sumOf(text: string, name: string): string | null {
  const found = text.split(/\r?\n/).flatMap((line) => {
    const m = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line.trim());
    return m && m[2] === name ? [m[1]!.toLowerCase()] : [];
  });
  return found.length === 1 ? found[0]! : null;
}

/** Whether an update may install by itself when OpenArena closes. No word from the core counts as an event in progress. */
export const closeInstalls = (hold: UpdateHold | null): boolean => hold !== null && !hold.match && !hold.emergency && !hold.restore && hold.waits === null && hold.event !== 'inProgress';

/**
 * Whether the next start may install before the core runs, from what this run saw last. Nothing can be backed up then,
 * so only with no event open, or a finished one that is all in its backup and past its last day: the awards come
 * after the last match.
 */
export const startInstalls = (hold: UpdateHold | null): boolean => closeInstalls(hold) && (hold!.event === 'none' || (hold!.event === 'finished' && hold!.backedUp && hold!.lastDayOver));

/** For the installer: silent, in place of the old version, for the same user, and OpenArena opens after it. */
export const installerArgs = (allUsers: boolean): string[] => ['--updated', '/S', '--force-run', allUsers ? '/allusers' : '/currentuser'];

/** Room an update needs on each drive it uses: the packed files, two unpacked copies of about 300 MB, and the old version until it is gone. */
export const ROOM_BYTES = 1.5e9;
/** Room a download leaves on its drive, so the event log can always be written. */
export const LOG_ROOM_BYTES = 1e9;

/** The name the installer uses in the registry: made by electron-builder from the appId in package.json. */
export const APP_GUID = 'bd360011-d19f-5b30-9ed3-dd280c758cab';

/**
 * Whether this copy is installed for every user of the computer. `machine` and `user`: the folders the installer wrote
 * in the registry, or null. A folder that takes files proves nothing: an administrator can write anywhere.
 */
export function forAllUsers(dir: string, writable: boolean, machine: string | null, user: string | null): boolean {
  if (!writable) return true;
  return machine !== null && (user === null || machine.toLowerCase() === dir.toLowerCase());
}

/** The page of the UI dev server, only for a run from source. */
export const devPage = (isPackaged: boolean, env: Record<string, string | undefined>): string | undefined => (isPackaged ? undefined : env.OPENARENA_UI_DEV_URL);

/** Whether this address is the operator page: under /app/ at the core, or anywhere on the dev server. */
export function isOperatorPage(url: string, core: string | null, dev: string | undefined): boolean {
  try {
    const u = new URL(url);
    return (u.origin === core && u.pathname.startsWith('/app/')) || (dev !== undefined && u.origin === new URL(dev).origin);
  } catch {
    return false;
  }
}
