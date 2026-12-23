/**
 * Local TLS for the LAN pages. Each tablet or screen installs one root
 * certificate per computer. A working authority under it signs the server
 * certificate for the addresses OpenArena serves on, which is remade when an
 * address changes, within 30 days of expiry, or when it was made while the
 * clock was ahead. The root's key is never written (see x509.ts). The working
 * authority's key and the server key stay in the machine folder.
 *
 * A new root means setting up every device again, so it is made only when:
 * - there is none yet;
 * - it ends within 30 days, except that a root still good is kept for an event
 *   that is on or starts within a week;
 * - it and its copy are both missing or damaged. One of the two is enough, and
 *   a file that is there but cannot be read now is an error, never a new root;
 * - the clock says it is not valid.
 *
 * A wrong clock can make a good authority look expired or not yet valid. The
 * one that was replaced is kept aside, and comes back when it fits the clock
 * again, so the devices that trust it need nothing. One made while the clock
 * was behind still looks good once the clock is right, so it gives way too,
 * unless a device took it or it was in use long enough that devices were set up on it.
 *
 * Up to beta 7, devices installed an authority whose own key was on disk
 * (ca-key.pem). That key goes at the first start of a newer version. For an
 * event that is on or starts within a week, it first signs one last server
 * certificate, so the crew's tablets work until the event is over.
 */

import { execFileSync } from 'node:child_process';
import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CertificateWhy } from '@openarena/domain';
import { atomicWrite } from '../folder.js';
import { fingerprint256, hasNameConstraints, makeAuthority, makeServerCert, toPem, type Authority } from './x509.js';

export interface TlsMaterial {
  /** What the server sends: its certificate, then the working authority's. Devices have the root. */
  certPem: string;
  keyPem: string;
  /** The root that devices install. */
  caDer: Buffer;
  caPem: string;
  serverFingerprint: string;
  /** The root's fingerprint. */
  caFingerprint: string;
  /** The root's name, as a device lists it. */
  authorityName: string;
  createdAt: string;
  expiresAt: string;
  /** True when the authority was made just now (devices must set it up again). */
  newAuthority: boolean;
  authorityExpiresAt: string;
  /** The first start after this makes a new authority. */
  authorityRenewsAt: string;
  /** True when the authority is due for renewal but kept for an event. */
  authorityHeld: boolean;
  /** When this authority took the place of another one, while that is news; null otherwise. */
  authorityReplacedAt: string | null;
  /** Why it did, when nobody was told before. */
  authorityWhy: CertificateWhy | null;
  /** Set while the certificate from beta 7 or older still serves an event: when that ends. */
  oldAuthorityUntil: string | null;
  /** True when an old authority key could not be removed from this computer. */
  oldKeyLeft: boolean;
}

/** The days of an event, as YYYY-MM-DD. */
export interface EventDays {
  startDate: string;
  endDate: string;
}

const DAY = 86_400_000;
const RENEW_BEFORE_MS = 30 * DAY;
/** How long the desk says the authority is new, across restarts, when it had notice of it. */
const REPLACED_NOTICE_MS = 14 * DAY;
/** An event this close keeps the certificate its devices are set up with. */
const NEAR_EVENT_MS = 7 * DAY;
/** The longest the certificate from beta 7 or older may go on, for an event of many weeks. */
const OLD_CHAIN_MAX_MS = 21 * DAY;

/** The root, the working authority, and the working authority's key, in one file so they never part. */
const CHAIN = 'chain.pem';
const CHAIN_COPY = 'chain-copy.pem';
const CHAIN_PREVIOUS = 'chain-previous.pem';
const REPLACED_FILE = 'ca-replaced.json';
const OLD_CHAIN = 'old-chain.json';
/** The authority key of beta 7 and older, its previous copy, and what an interrupted write of either left. */
const OLD_KEY = /^ca(-previous)?-key\.pem/;

/** When the authority in use took the place of another one, and the last start before the one it replaced was valid. */
interface Replaced {
  at: string;
  caFingerprint: string;
  usedAt?: string;
  /** A device took this authority's certificate to install, so it stays. */
  taken?: boolean;
  why?: CertificateWhy;
  /** The desk said every device is set up again. */
  done?: boolean;
}

const rootPrint = (a: Authority) => fingerprint256(a.rootDer);

function readReplaced(dir: string, caFingerprint: string): Replaced | null {
  try {
    const r = JSON.parse(readFileSync(join(dir, REPLACED_FILE), 'utf8')) as Replaced;
    return r.caFingerprint === caFingerprint ? r : null;
  } catch {
    return null;
  }
}

const writeReplaced = (dir: string, r: Replaced) => atomicWrite(join(dir, REPLACED_FILE), `${JSON.stringify(r)}\n`);

/** Notes that a device took the certificate of the authority in use, when that authority took the place of another one. */
export function noteAuthorityTaken(machineDir: string, caFingerprint: string): void {
  const dir = join(machineDir, 'tls');
  const r = readReplaced(dir, caFingerprint);
  if (r && !r.taken) writeReplaced(dir, { ...r, taken: true });
}

/** The desk said every device has the authority in use, so its notice goes. */
export function noteDevicesSetUp(machineDir: string, caFingerprint: string): void {
  const dir = join(machineDir, 'tls');
  const r = readReplaced(dir, caFingerprint);
  if (r) writeReplaced(dir, { ...r, taken: true, done: true });
}

/**
 * True when the authority was made by a clock that was behind: before the start of the one it replaced, which the
 * clock has now passed, used for less than the notice, and taken by no device. Until then each start is noted. A clock
 * that was ahead and then put right looks the same, so a device that took the certificate settles it.
 */
function madeBehind(dir: string, authority: Authority, now: Date): boolean {
  const r = readReplaced(dir, rootPrint(authority));
  if (!r || r.taken) return false;
  const previous = readChain(dir, CHAIN_PREVIOUS).authority;
  if (!previous) return false;
  const previousFrom = new Date(new X509Certificate(previous.rootDer).validFrom).getTime();
  if (Date.parse(r.at) >= previousFrom) return false;
  const used = Date.parse(r.usedAt ?? r.at);
  if (now.getTime() >= previousFrom) return used - Date.parse(r.at) < REPLACED_NOTICE_MS;
  if (now.getTime() > used) writeReplaced(dir, { ...r, usedAt: now.toISOString() });
  return false;
}

/** The change of authority, while that is news: two weeks for a planned one, until the desk is done for any other. */
function news(dir: string, authority: Authority, now: Date): Replaced | null {
  const r = readReplaced(dir, rootPrint(authority));
  return r && !r.done && (r.why || now.getTime() - Date.parse(r.at) < REPLACED_NOTICE_MS) ? r : null;
}

interface ChainRead {
  state: 'ok' | 'missing' | 'damaged' | 'unreadable';
  authority: Authority | null;
}

const chainText = (a: Authority) => `${toPem(a.rootDer)}${toPem(a.certDer)}${a.keyPem}`;

function readChain(dir: string, name: string): ChainRead {
  let text: string;
  try {
    text = readFileSync(join(dir, name), 'utf8');
  } catch (err) {
    return { state: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable', authority: null };
  }
  const damaged: ChainRead = { state: 'damaged', authority: null };
  try {
    const [rootPem, workingPem] = text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
    const keyPem = /-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----\n?/.exec(text)?.[0];
    if (!rootPem || !workingPem || !keyPem) return damaged;
    const root = new X509Certificate(rootPem);
    const working = new X509Certificate(workingPem);
    const privateKey = createPrivateKey(keyPem);
    if (!root.verify(root.publicKey) || !working.verify(root.publicKey) || !working.checkPrivateKey(privateKey) || !hasNameConstraints(working.raw)) return damaged;
    const authority: Authority = { rootDer: root.raw, certDer: working.raw, keyPem, commonName: commonName(working), publicKey: createPublicKey(privateKey), privateKey, notAfter: new Date(working.validTo) };
    return { state: 'ok', authority };
  } catch {
    return damaged;
  }
}

const commonName = (cert: X509Certificate) => /CN=([^\n]+)/.exec(cert.subject)?.[1] ?? '';

/** The authority in use, from its file or the copy. Whichever is good repairs the other. */
function loadChain(dir: string): ChainRead {
  const main = readChain(dir, CHAIN);
  const copy = readChain(dir, CHAIN_COPY);
  const good = main.authority ?? copy.authority;
  if (!good) {
    if (main.state === 'unreadable' || copy.state === 'unreadable') throw new Error('The certificate files are there but cannot be read.');
    return main.state === 'missing' ? copy : main;
  }
  for (const [name, read] of [[CHAIN, main], [CHAIN_COPY, copy]] as const) {
    if (read.state === 'unreadable' || (read.authority && rootPrint(read.authority) === rootPrint(good))) continue;
    try {
      atomicWrite(join(dir, name), chainText(good));
    } catch {
      // The good one still serves. The next start tries again.
    }
  }
  return { state: 'ok', authority: good };
}

const validAt = (a: Authority, now: Date) => a.notAfter.getTime() > now.getTime() && new Date(new X509Certificate(a.certDer).validFrom).getTime() <= now.getTime();
const ending = (a: Authority, now: Date) => a.notAfter.getTime() - now.getTime() <= RENEW_BEFORE_MS;

/** The start and end of the event that is on or starts within a week; the one that ends last when there are several. */
function nearEvent(events: EventDays[], now: Date): { start: number; end: number } | null {
  const near = events
    .map((e) => ({ start: Date.parse(`${e.startDate}T00:00:00`), end: Date.parse(`${e.endDate}T23:59:59`) }))
    .filter((e) => now.getTime() >= e.start - NEAR_EVENT_MS && now.getTime() <= e.end);
  return near.sort((a, b) => b.end - a.end)[0] ?? null;
}

/** True when an authority near its end stays for an event: one that is on, or one it will outlast. */
function keptForEvent(a: Authority, events: EventDays[], now: Date): boolean {
  const e = nearEvent(events, now);
  return e !== null && (now.getTime() >= e.start || a.notAfter.getTime() > e.end);
}

/**
 * Leaves the folder to this user, the system, and administrators. On Windows the app's own settings folder is like that
 * already; this matters for a folder chosen elsewhere. The files inside inherit it.
 */
function protect(dir: string): void {
  try {
    if (process.platform !== 'win32') return chmodSync(dir, 0o700);
    const run = (exe: string, args: string[]) => execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', exe), args, { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const sid = /S-1-[\d-]+/.exec(run('whoami.exe', ['/user', '/fo', 'csv', '/nh']))?.[0];
    if (!sid) return;
    // This user first, so taking the wide groups out (Everyone, Authenticated Users, Users) never locks OpenArena out.
    run('icacls.exe', [dir, '/grant', `*${sid}:(OI)(CI)F`]);
    run('icacls.exe', [dir, '/inheritance:d']);
    run('icacls.exe', [dir, '/remove:g', '*S-1-1-0', '*S-1-5-11', '*S-1-5-32-545']);
    const probe = join(dir, 'probe.tmp');
    try {
      writeFileSync(probe, '');
      rmSync(probe);
    } catch {
      run('icacls.exe', [dir, '/reset']);
    }
  } catch {
    // The folder keeps the protection it had.
  }
}

/** The authority to serve with: the stored one, the one a wrong clock displaced, or a new one. */
function currentAuthority(dir: string, now: Date, events: EventDays[]): { authority: Authority; made: boolean } {
  const stored = loadChain(dir);
  const current = stored.authority;
  const previousRead = readChain(dir, CHAIN_PREVIOUS).authority;
  const previous = previousRead && validAt(previousRead, now) && !ending(previousRead, now) ? previousRead : null;
  if (current && validAt(current, now) && (!ending(current, now) || keptForEvent(current, events, now)) && !(madeBehind(dir, current, now) && previous)) return { authority: current, made: false };
  const upgraded = readdirSync(dir).some((n) => n === 'ca.der' || OLD_KEY.test(n));
  const lost = !current && (stored.state === 'damaged' || existsSync(join(dir, 'server.der')) || existsSync(join(dir, REPLACED_FILE)));
  protect(dir);
  if (current) atomicWrite(join(dir, CHAIN_PREVIOUS), chainText(current));
  const authority = previous ?? makeAuthority(now, now.toISOString().slice(0, 10));
  // The note goes first: a crash in between must not leave a new root that nobody hears about.
  if (!previous && (current || upgraded || lost)) {
    writeReplaced(dir, { at: now.toISOString(), caFingerprint: rootPrint(authority), ...(upgraded ? { why: 'upgraded' } : lost ? { why: 'lost' } : {}) });
  }
  atomicWrite(join(dir, CHAIN), chainText(authority));
  atomicWrite(join(dir, CHAIN_COPY), chainText(authority));
  return { authority, made: !previous };
}

// ---------------------------------------------------------------------------
// The one-level authority of beta 7 and older
// ---------------------------------------------------------------------------

interface OldChain {
  until: string;
  caFingerprint: string;
}

function readOldChain(dir: string): OldChain | null {
  try {
    const o = JSON.parse(readFileSync(join(dir, OLD_CHAIN), 'utf8')) as OldChain;
    return o.caFingerprint === fingerprint256(readFileSync(join(dir, 'ca.der'))) ? o : null;
  } catch {
    return null;
  }
}

/** Signs the last server certificate with the old key, for an event that is near. False when it cannot, or none is. */
function keepOldForEvent(dir: string, ips: string[], now: Date, events: EventDays[]): boolean {
  const event = nearEvent(events, now);
  // A newer version ran here before, so devices were set up on its root.
  if (!event || existsSync(join(dir, CHAIN)) || existsSync(join(dir, CHAIN_COPY))) return false;
  try {
    const ca = new X509Certificate(readFileSync(join(dir, 'ca.der')));
    const privateKey = createPrivateKey(readFileSync(join(dir, 'ca-key.pem'), 'utf8'));
    const caEnds = new Date(ca.validTo).getTime();
    if (!ca.checkPrivateKey(privateKey) || caEnds <= now.getTime() || new Date(ca.validFrom).getTime() > now.getTime()) return false;
    const until = new Date(Math.min(event.end + DAY, now.getTime() + OLD_CHAIN_MAX_MS, caEnds));
    const served = [...((readServer(dir)?.cert.subjectAltName ?? '').matchAll(/IP Address:([\d.]+)/g))].map((m) => m[1]!);
    writeServer(dir, makeServerCert({ commonName: commonName(ca), publicKey: ca.publicKey, privateKey, notAfter: until }, addresses([...served, ...ips]), now));
    atomicWrite(join(dir, OLD_CHAIN), `${JSON.stringify({ until: until.toISOString(), caFingerprint: ca.fingerprint256 } satisfies OldChain)}\n`);
    return true;
  } catch {
    return false;
  }
}

/** Removes the old authority's keys, and its certificate once nothing uses it. */
function removeOld(dir: string, keepCertificate: boolean): void {
  const gone = (n: string) => OLD_KEY.test(n) || n.endsWith('.tmp') || n === 'ca-previous.der' || (!keepCertificate && (n === 'ca.der' || n === OLD_CHAIN));
  for (const name of readdirSync(dir).filter(gone)) {
    try {
      rmSync(join(dir, name), { force: true });
    } catch (err) {
      console.warn(`OpenArena could not remove ${name}, and tries again at the next start: ${(err as Error).message}`);
    }
  }
}

/**
 * Takes the authority key of beta 7 and older off this computer, whether or not OpenArena serves the network now. The
 * new chain is saved first, or the last server certificate for an event that is near.
 */
export function retireOldAuthority(machineDir: string, ips: string[], now: Date = new Date(), events: EventDays[] = []): void {
  const dir = join(machineDir, 'tls');
  if (!existsSync(dir)) return;
  const names = readdirSync(dir);
  if (names.some((n) => OLD_KEY.test(n))) {
    const kept = keepOldForEvent(dir, ips, now, events);
    if (!kept) {
      const { authority } = currentAuthority(dir, now, events);
      // An older version ran again after this one, so some devices may have its certificate.
      if (!readReplaced(dir, rootPrint(authority))) writeReplaced(dir, { at: now.toISOString(), caFingerprint: rootPrint(authority), why: 'upgraded' });
    }
    removeOld(dir, kept);
  } else {
    const o = readOldChain(dir);
    const kept = o !== null && Date.parse(o.until) > now.getTime();
    if (!kept && names.includes('ca.der')) currentAuthority(dir, now, events);
    removeOld(dir, kept);
  }
}

// ---------------------------------------------------------------------------
// The server certificate
// ---------------------------------------------------------------------------

const addresses = (ips: string[]) => [...new Set(['127.0.0.1', ...ips])].sort();

/** The stored server certificate, when its key fits it. */
function readServer(dir: string): { cert: X509Certificate; keyPem: string } | null {
  try {
    const cert = new X509Certificate(readFileSync(join(dir, 'server.der')));
    const keyPem = readFileSync(join(dir, 'server-key.pem'), 'utf8');
    return cert.checkPrivateKey(createPrivateKey(keyPem)) ? { cert, keyPem } : null;
  } catch {
    return null;
  }
}

function writeServer(dir: string, made: { certDer: Buffer; keyPem: string }): void {
  atomicWrite(join(dir, 'server.der'), made.certDer);
  atomicWrite(join(dir, 'server-key.pem'), made.keyPem);
}

const covers = (cert: X509Certificate, want: string[]) => want.every((ip) => cert.checkIP(ip) !== undefined);

/** Loads or makes the TLS material for `ips`. `events` are the events on this computer, so a change of root can wait for one. */
export function ensureTls(machineDir: string, ips: string[], now: Date = new Date(), events: EventDays[] = []): TlsMaterial {
  const dir = join(machineDir, 'tls');
  mkdirSync(dir, { recursive: true });
  retireOldAuthority(machineDir, ips, now, events);
  const want = addresses(ips);
  const oldKeyLeft = readdirSync(dir).some((n) => OLD_KEY.test(n));
  let server = readServer(dir);

  const old = readOldChain(dir);
  if (old) {
    const ca = new X509Certificate(readFileSync(join(dir, 'ca.der')));
    if (server?.cert.verify(ca.publicKey) && covers(server.cert, want)) {
      return {
        ...common(server, ca, oldKeyLeft),
        certPem: toPem(server.cert.raw),
        newAuthority: false,
        authorityExpiresAt: old.until,
        authorityRenewsAt: old.until,
        authorityHeld: false,
        authorityReplacedAt: null,
        authorityWhy: null,
        oldAuthorityUntil: old.until,
      };
    }
  }

  const { authority, made } = currentAuthority(dir, now, events);
  // An address the old certificate does not cover: nothing can sign for it any more, so the new root takes over early.
  if (old) removeOld(dir, false);
  const fresh = server && new Date(server.cert.validTo).getTime() - now.getTime() > RENEW_BEFORE_MS && new Date(server.cert.validFrom).getTime() <= now.getTime();
  if (!server || !fresh || !covers(server.cert, want) || !server.cert.verify(authority.publicKey)) {
    const next = makeServerCert(authority, want, now);
    writeServer(dir, next);
    server = { cert: new X509Certificate(next.certDer), keyPem: next.keyPem };
  }
  const replaced = news(dir, authority, now);
  return {
    ...common(server, new X509Certificate(authority.rootDer), oldKeyLeft),
    certPem: `${toPem(server.cert.raw)}${toPem(authority.certDer)}`,
    newAuthority: made,
    authorityExpiresAt: authority.notAfter.toISOString(),
    authorityRenewsAt: new Date(authority.notAfter.getTime() - RENEW_BEFORE_MS).toISOString(),
    authorityHeld: ending(authority, now),
    authorityReplacedAt: replaced?.at ?? null,
    authorityWhy: replaced?.why ?? null,
    oldAuthorityUntil: null,
  };
}

/** What both kinds of chain say about the server certificate and the root devices install. */
function common(server: { cert: X509Certificate; keyPem: string }, root: X509Certificate, oldKeyLeft: boolean) {
  return {
    keyPem: server.keyPem,
    caDer: root.raw,
    caPem: toPem(root.raw),
    serverFingerprint: fingerprint256(server.cert.raw),
    caFingerprint: fingerprint256(root.raw),
    authorityName: commonName(root),
    createdAt: new Date(server.cert.validFrom).toISOString(),
    expiresAt: new Date(server.cert.validTo).toISOString(),
    oldKeyLeft,
  };
}
