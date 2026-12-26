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
 * - it ends within 30 days, except that a root still good is kept while an
 *   event is on, and for the events that start within a week if it outlasts them;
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
 * event that is on, it first signs one last server certificate, so the crew's
 * tablets work until the event is over. Nothing can sign for a new address
 * after that, so for an event still ahead the new root takes over at once,
 * while there is time to set the tablets up.
 */

import { execFileSync } from 'node:child_process';
import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CertificateWhy } from '@openarena/domain';
import { Line, atomicWrite, atomicWriteLater } from '../folder.js';
import { fingerprint256, hasNameConstraints, makeAuthority, makeServerCert, toPem, type Authority } from './x509.js';

export interface TlsMaterial {
  /** What the server sends: its certificate, then the working authority's. Devices have the root. */
  certPem: string;
  keyPem: string;
  /** The root that devices install. */
  caDer: Buffer;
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
  /** When this authority took the place of another one, until the desk says every device is set up; null otherwise. */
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
/** An authority in use this long was not made by a passing fault of the clock. */
const SETTLED_MS = 14 * DAY;
/** An event this close keeps the certificate its devices are set up with, if that outlasts it. */
const NEAR_EVENT_MS = 7 * DAY;
/** The longest the certificate from beta 7 or older may go on, for an event of many weeks. */
const OLD_CHAIN_MAX_MS = 21 * DAY;
/** How long it stays aside after its end, in case the clock was wrong. */
const OLD_CHAIN_ASIDE_MS = 14 * DAY;

/** The root, the working authority, and the working authority's key, in one file so they never part. */
const CHAIN = 'chain.pem';
const CHAIN_COPY = 'chain-copy.pem';
const CHAIN_PREVIOUS = 'chain-previous.pem';
const REPLACED_FILE = 'ca-replaced.json';
/** The old authority's certificate, and the last server certificate it signed with that one's key. */
const OLD_CHAIN = 'old-chain.pem';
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
  /** The note of the authority it replaced, for when that one comes back. */
  before?: Replaced;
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

const replacedText = (r: Replaced): string => `${JSON.stringify(r)}\n`;
const writeReplaced = (dir: string, r: Replaced) => atomicWrite(join(dir, REPLACED_FILE), replacedText(r));
/** The notes a running core makes, one after another. */
const notes = new Line();
const noteReplaced = (dir: string, caFingerprint: string, change: (r: Replaced) => Replaced | null): Promise<void> =>
  notes.add(async () => {
    const r = readReplaced(dir, caFingerprint);
    const next = r && change(r);
    if (next) await atomicWriteLater(join(dir, REPLACED_FILE), replacedText(next));
  });

/** Notes that a device took the certificate of the authority in use, when that authority took the place of another one. */
export function noteAuthorityTaken(machineDir: string, caFingerprint: string): Promise<void> {
  return noteReplaced(join(machineDir, 'tls'), caFingerprint, (r) => (r.taken ? null : { ...r, taken: true }));
}

/** The desk said every device has the authority in use, so its notice goes. */
export function noteDevicesSetUp(machineDir: string, caFingerprint: string): Promise<void> {
  return noteReplaced(join(machineDir, 'tls'), caFingerprint, (r) => ({ ...r, taken: true, done: true }));
}

/**
 * True when the authority was made by a clock that was behind: before the start of the one it replaced, which the
 * clock has now passed, used for less than two weeks, and taken by no device. Until then each start is noted. A clock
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
  if (now.getTime() >= previousFrom) return used - Date.parse(r.at) < SETTLED_MS;
  if (now.getTime() > used) writeReplaced(dir, { ...r, usedAt: now.toISOString() });
  return false;
}

/** The change of authority, until the desk is done with it. The warnings before a planned one may have gone unseen. */
function news(dir: string, authority: Authority): Replaced | null {
  const r = readReplaced(dir, rootPrint(authority));
  return r && !r.done ? r : null;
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

const span = (e: EventDays) => ({ start: Date.parse(`${e.startDate}T00:00:00`), end: Date.parse(`${e.endDate}T23:59:59`) });

/** The end of the event that is on; the last one when there are several. */
function eventOnUntil(events: EventDays[], now: Date): number | null {
  const ends = events.map(span).filter((e) => now.getTime() >= e.start && now.getTime() <= e.end).map((e) => e.end);
  return ends.length > 0 ? Math.max(...ends) : null;
}

/** True when an authority near its end stays: while an event is on, or for the events within a week when it outlasts them all. */
function keptForEvent(a: Authority, events: EventDays[], now: Date): boolean {
  if (eventOnUntil(events, now) !== null) return true;
  const near = events.map(span).filter((e) => now.getTime() >= e.start - NEAR_EVENT_MS && now.getTime() <= e.end);
  return near.length > 0 && near.every((e) => a.notAfter.getTime() > e.end);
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
    // These three first (this user, the system, administrators), so dropping what the parent grants never locks OpenArena out.
    run('icacls.exe', [dir, '/grant', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F']);
    run('icacls.exe', [dir, '/inheritance:r']);
    const probe = join(dir, 'probe.tmp');
    try {
      writeFileSync(probe, '');
      rmSync(probe);
    } catch {
      run('icacls.exe', [dir, '/reset']);
    }
  } catch (err) {
    // The folder keeps the protection it had.
    console.warn(`OpenArena could not limit who can open ${dir}: ${(err as Error).message}`);
  }
}

/** The authority to serve with: the stored one, the one a wrong clock displaced, or a new one. */
function currentAuthority(dir: string, now: Date, events: EventDays[]): { authority: Authority; made: boolean } {
  const stored = loadChain(dir);
  const current = stored.authority;
  const previousRead = readChain(dir, CHAIN_PREVIOUS).authority;
  const previous = previousRead && validAt(previousRead, now) && !ending(previousRead, now) ? previousRead : null;
  if (current && validAt(current, now) && (!ending(current, now) || keptForEvent(current, events, now)) && !(madeBehind(dir, current, now) && previous)) return { authority: current, made: false };
  const upgraded = readdirSync(dir).some((n) => n === 'ca.der' || n === OLD_CHAIN || OLD_KEY.test(n));
  const lost = !current && (stored.state === 'damaged' || previousRead !== null || existsSync(join(dir, 'server.der')) || existsSync(join(dir, REPLACED_FILE)));
  protect(dir);
  if (current) atomicWrite(join(dir, CHAIN_PREVIOUS), chainText(current));
  const authority = previous ?? makeAuthority(now, now.toISOString().slice(0, 10));
  // The note goes first: a crash in between must not leave a new root that nobody hears about.
  const note = current ? readReplaced(dir, rootPrint(current)) : null;
  // The other one's note stays with it, so a wrong clock never hides a change.
  const before = note ? { ...note, before: undefined } : undefined;
  if (!current ? previous || upgraded || lost : !previous) {
    const why = upgraded ? 'upgraded' : lost ? 'lost' : note?.done ? undefined : note?.why;
    writeReplaced(dir, { at: now.toISOString(), caFingerprint: rootPrint(authority), ...(why ? { why } : {}), ...(before ? { before } : {}) });
  } else if (note?.before?.caFingerprint === rootPrint(authority)) {
    writeReplaced(dir, { ...note.before, ...(before ? { before } : {}) });
  }
  atomicWrite(join(dir, CHAIN), chainText(authority));
  atomicWrite(join(dir, CHAIN_COPY), chainText(authority));
  return { authority, made: !previous };
}

// ---------------------------------------------------------------------------
// The one-level authority of beta 7 and older
// ---------------------------------------------------------------------------

interface OldChain {
  root: X509Certificate;
  server: ServerFiles;
  until: Date;
  /** The first start after its end, which a clock that was ahead can bring early. */
  endedAt: number | null;
}

/** The old certificate and what it last signed. One that is there but cannot be read is an error, never a reason for a new root. */
function readOldChain(dir: string): OldChain | null {
  let text: string;
  try {
    text = readFileSync(join(dir, OLD_CHAIN), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    const [root, cert] = (text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []).map((pem) => new X509Certificate(pem));
    const keyPem = /-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----\n?/.exec(text)?.[0];
    if (!root || !cert || !keyPem || !cert.verify(root.publicKey) || !cert.checkPrivateKey(createPrivateKey(keyPem))) return null;
    const ended = /^ended (\S+)/.exec(text)?.[1];
    return { root, server: { cert, keyPem }, until: new Date(cert.validTo), endedAt: ended ? Date.parse(ended) : null };
  } catch {
    return null;
  }
}

const oldChainText = (root: Buffer, server: { certDer: Buffer; keyPem: string }) => `${toPem(root)}${toPem(server.certDer)}${server.keyPem}`;

/** The old chain while it serves: before its end, unless the clock ended it early and a device took the new root since. */
function oldInUse(dir: string, now: Date): OldChain | null {
  const old = readOldChain(dir);
  if (!old || old.until.getTime() <= now.getTime()) return null;
  const next = readChain(dir, CHAIN).authority;
  return next && validAt(next, now) && readReplaced(dir, rootPrint(next))?.taken ? null : old;
}

/** Keeps an old chain that ended aside for two weeks. A clock that was ahead can then be put right with no tablet setup. */
function setOldAside(dir: string, now: Date): void {
  const old = readOldChain(dir);
  const n = now.getTime();
  if (!old || old.until.getTime() > n || (old.endedAt !== null && n - old.endedAt > OLD_CHAIN_ASIDE_MS)) return remove(dir, OLD_CHAIN);
  if (old.endedAt === null || old.endedAt > n) atomicWrite(join(dir, OLD_CHAIN), `ended ${now.toISOString()}\n${oldChainText(old.root.raw, { certDer: old.server.cert.raw, keyPem: old.server.keyPem })}`);
}

/** Signs the last server certificate with the old key, for an event that is on. False when it cannot, or none is. */
function keepOldForEvent(dir: string, ips: string[], now: Date, events: EventDays[]): boolean {
  const eventEnds = eventOnUntil(events, now);
  // A newer version ran here before, so devices were set up on its root.
  if (eventEnds === null || existsSync(join(dir, CHAIN)) || existsSync(join(dir, CHAIN_COPY))) return false;
  try {
    const ca = new X509Certificate(readFileSync(join(dir, 'ca.der')));
    const privateKey = createPrivateKey(readFileSync(join(dir, 'ca-key.pem'), 'utf8'));
    const caEnds = new Date(ca.validTo).getTime();
    if (!ca.checkPrivateKey(privateKey) || caEnds <= now.getTime() || new Date(ca.validFrom).getTime() > now.getTime()) return false;
    const until = new Date(Math.min(eventEnds + DAY, now.getTime() + OLD_CHAIN_MAX_MS, caEnds));
    const served = [...((readServer(dir)?.cert.subjectAltName ?? '').matchAll(/IP Address:([\d.]+)/g))].map((m) => m[1]!);
    protect(dir);
    const last = makeServerCert({ commonName: commonName(ca), publicKey: ca.publicKey, privateKey, notAfter: until }, addresses([...served, ...ips]), now);
    atomicWrite(join(dir, OLD_CHAIN), oldChainText(ca.raw, last));
    return true;
  } catch {
    return false;
  }
}

function remove(dir: string, name: string): void {
  try {
    rmSync(join(dir, name), { force: true });
  } catch (err) {
    console.warn(`OpenArena could not remove ${name}, and tries again at the next start: ${(err as Error).message}`);
  }
}

/**
 * Takes the authority key of beta 7 and older off this computer, whether or not OpenArena serves the network now. The
 * new chain is saved first, or the last server certificate for an event that is on.
 */
export function retireOldAuthority(machineDir: string, ips: string[], now: Date = new Date(), events: EventDays[] = []): void {
  const dir = join(machineDir, 'tls');
  if (!existsSync(dir)) return;
  const names = readdirSync(dir);
  const keys = names.some((n) => OLD_KEY.test(n));
  const kept = (keys && keepOldForEvent(dir, ips, now, events)) || oldInUse(dir, now) !== null;
  if (!kept && (keys || names.includes('ca.der') || names.includes(OLD_CHAIN))) {
    const { authority } = currentAuthority(dir, now, events);
    const note = readReplaced(dir, rootPrint(authority));
    // An older version ran again after this one, so some devices may have its certificate. A key alone is one that could not be removed.
    if (!note || (keys && names.includes('ca.der'))) writeReplaced(dir, { ...note, at: now.toISOString(), caFingerprint: rootPrint(authority), why: 'upgraded', done: undefined, usedAt: undefined });
    if (names.includes(OLD_CHAIN)) setOldAside(dir, now);
  }
  for (const name of names.filter((n) => OLD_KEY.test(n) || n.endsWith('.tmp') || n === 'ca.der' || n === 'ca-previous.der')) remove(dir, name);
}

// ---------------------------------------------------------------------------
// The server certificate
// ---------------------------------------------------------------------------

const addresses = (ips: string[]) => [...new Set(['127.0.0.1', ...ips])].sort();

interface ServerFiles {
  cert: X509Certificate;
  keyPem: string;
}

/** The stored server certificate, when its key fits it. */
function readServer(dir: string): ServerFiles | null {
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
  const old = oldInUse(dir, now);
  if (old && covers(old.server.cert, want)) {
    const until = old.until.toISOString();
    return {
      ...common(old.server, old.root, oldKeyLeft),
      certPem: toPem(old.server.cert.raw),
      newAuthority: false,
      authorityExpiresAt: until,
      authorityRenewsAt: until,
      authorityHeld: false,
      authorityReplacedAt: null,
      authorityWhy: null,
      oldAuthorityUntil: until,
    };
  }

  const { authority, made } = currentAuthority(dir, now, events);
  // An address the old certificate does not cover: nothing can sign for it any more, so the new root takes over early.
  if (old) remove(dir, OLD_CHAIN);
  let server = readServer(dir);
  const fresh = server && new Date(server.cert.validTo).getTime() - now.getTime() > RENEW_BEFORE_MS && new Date(server.cert.validFrom).getTime() <= now.getTime();
  if (!server || !fresh || !covers(server.cert, want) || !server.cert.verify(authority.publicKey)) {
    const next = makeServerCert(authority, want, now);
    writeServer(dir, next);
    server = { cert: new X509Certificate(next.certDer), keyPem: next.keyPem };
  }
  const replaced = news(dir, authority);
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
function common(server: ServerFiles, root: X509Certificate, oldKeyLeft: boolean) {
  return {
    keyPem: server.keyPem,
    caDer: root.raw,
    serverFingerprint: fingerprint256(server.cert.raw),
    caFingerprint: fingerprint256(root.raw),
    authorityName: commonName(root),
    createdAt: new Date(server.cert.validFrom).toISOString(),
    expiresAt: new Date(server.cert.validTo).toISOString(),
    oldKeyLeft,
  };
}
