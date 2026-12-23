/**
 * Self-signed local TLS for the LAN pages. One local certificate authority per
 * computer (installed once on each tablet or screen), and a server
 * certificate for the addresses OpenArena serves on, remade when an address
 * changes, within 30 days of expiry, or when it was made while the clock was
 * ahead. Keys stay in the machine folder.
 *
 * A wrong clock can make a good authority look expired or not yet valid. The
 * one that was replaced is kept aside, and comes back when it fits the clock
 * again, so the devices that trust it need nothing. One made while the clock
 * was behind still looks good once the clock is right, so it gives way too,
 * unless a device took it or it was in use long enough that devices were set up on it.
 */

import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '../folder.js';
import { fingerprint256, hasNameConstraints, makeAuthority, makeServerCert, toPem, type Authority } from './x509.js';

export interface TlsMaterial {
  certPem: string;
  keyPem: string;
  caDer: Buffer;
  caPem: string;
  serverFingerprint: string;
  caFingerprint: string;
  createdAt: string;
  expiresAt: string;
  /** True when the authority was made just now (devices must set it up again). */
  newAuthority: boolean;
  authorityExpiresAt: string;
  /** The first start after this makes a new authority. */
  authorityRenewsAt: string;
  /** When this authority took the place of another one, for REPLACED_NOTICE_MS after; null otherwise. */
  authorityReplacedAt: string | null;
}

const RENEW_BEFORE_MS = 30 * 86_400_000;
/** How long the desk says the authority is new, across restarts. */
const REPLACED_NOTICE_MS = 14 * 86_400_000;

const REPLACED_FILE = 'ca-replaced.json';

/** When the authority in use took the place of another one, and the last start before the one it replaced was valid. */
interface Replaced {
  at: string;
  caFingerprint: string;
  usedAt?: string;
  /** A device took this authority's certificate to install, so it stays. */
  taken?: boolean;
}

function readReplaced(dir: string, caFingerprint: string): Replaced | null {
  try {
    const r = JSON.parse(readFileSync(join(dir, REPLACED_FILE), 'utf8')) as Replaced;
    return r.caFingerprint === caFingerprint ? r : null;
  } catch {
    return null;
  }
}

const writeReplaced = (dir: string, r: Replaced) => writeFile(join(dir, REPLACED_FILE), `${JSON.stringify(r)}\n`);

/** Notes that a device took the certificate of the authority in use, when that authority took the place of another one. */
export function noteAuthorityTaken(machineDir: string, caFingerprint: string): void {
  const dir = join(machineDir, 'tls');
  const r = readReplaced(dir, caFingerprint);
  if (r && !r.taken) writeReplaced(dir, { ...r, taken: true });
}

/**
 * True when the authority was made by a clock that was behind: before the start of the one it replaced, which the
 * clock has now passed, used for less than the notice, and taken by no device. Until then each start is noted. A clock
 * that was ahead and then put right looks the same, so a device that took the certificate settles it.
 */
function madeBehind(dir: string, authority: Authority, now: Date): boolean {
  const r = readReplaced(dir, fingerprint256(authority.certDer));
  if (!r || r.taken) return false;
  let previousFrom: number;
  try {
    previousFrom = new Date(new X509Certificate(readFileSync(join(dir, 'ca-previous.der'))).validFrom).getTime();
  } catch {
    return false;
  }
  if (Date.parse(r.at) >= previousFrom) return false;
  const used = Date.parse(r.usedAt ?? r.at);
  if (now.getTime() >= previousFrom) return used - Date.parse(r.at) < REPLACED_NOTICE_MS;
  if (now.getTime() > used) writeReplaced(dir, { ...r, usedAt: now.toISOString() });
  return false;
}

/** When the authority in use took the place of another one, while that is news. */
function replacedAt(dir: string, authority: Authority, now: Date): string | null {
  const r = readReplaced(dir, fingerprint256(authority.certDer));
  return r && now.getTime() - Date.parse(r.at) < REPLACED_NOTICE_MS ? r.at : null;
}

function writeFile(file: string, content: string | Buffer): void {
  atomicWrite(file, content);
}

/** The stored authority, or null when it is missing, unreadable, near its end, not valid yet, or from before name constraints (then it is remade). */
function loadAuthority(dir: string, now: Date, name: 'ca' | 'ca-previous' = 'ca'): Authority | null {
  const certFile = join(dir, `${name}.der`);
  const keyFile = join(dir, `${name}-key.pem`);
  if (!existsSync(certFile) || !existsSync(keyFile)) return null;
  try {
    const certDer = readFileSync(certFile);
    const keyPem = readFileSync(keyFile, 'utf8');
    const cert = new X509Certificate(certDer);
    const privateKey = createPrivateKey(keyPem);
    const publicKey = createPublicKey(privateKey);
    if (!cert.verify(publicKey) || !hasNameConstraints(certDer)) return null;
    const notAfter = new Date(cert.validTo);
    if (notAfter.getTime() - now.getTime() <= RENEW_BEFORE_MS || new Date(cert.validFrom).getTime() > now.getTime()) return null;
    const cn = /CN=([^\n]+)/.exec(cert.subject)?.[1] ?? 'OpenArena local authority';
    return { certDer, keyPem, commonName: cn, publicKey, privateKey, notAfter };
  } catch {
    return null;
  }
}

/** Loads or makes the TLS material for `ips`. */
export function ensureTls(machineDir: string, ips: string[], now: Date = new Date()): TlsMaterial {
  const dir = join(machineDir, 'tls');
  mkdirSync(dir, { recursive: true });
  let authority = loadAuthority(dir, now);
  let newAuthority = false;
  if (authority && madeBehind(dir, authority, now) && loadAuthority(dir, now, 'ca-previous')) authority = null;
  if (!authority) {
    const caFile = join(dir, 'ca.der');
    const caKeyFile = join(dir, 'ca-key.pem');
    const previous = loadAuthority(dir, now, 'ca-previous');
    const replaces = existsSync(caFile);
    if (replaces && existsSync(caKeyFile)) {
      copyFileSync(caFile, join(dir, 'ca-previous.der'));
      copyFileSync(caKeyFile, join(dir, 'ca-previous-key.pem'));
    }
    authority = previous ?? makeAuthority(now, now.toISOString().slice(0, 10));
    atomicWriteBinary(caFile, authority.certDer);
    writeFile(caKeyFile, authority.keyPem);
    newAuthority = !previous;
    if (replaces && newAuthority) writeReplaced(dir, { at: now.toISOString(), caFingerprint: fingerprint256(authority.certDer) });
  }
  const want = [...new Set(['127.0.0.1', ...ips])].sort();
  const certFile = join(dir, 'server.der');
  const keyFile = join(dir, 'server-key.pem');
  let certDer: Buffer | null = null;
  let keyPem: string | null = null;
  if (!newAuthority && existsSync(certFile) && existsSync(keyFile)) {
    try {
      const der = readFileSync(certFile);
      const cert = new X509Certificate(der);
      const fresh = new Date(cert.validTo).getTime() - now.getTime() > RENEW_BEFORE_MS && new Date(cert.validFrom).getTime() <= now.getTime();
      const covers = want.every((ip) => cert.checkIP(ip) !== undefined);
      if (fresh && covers && cert.verify(authority.publicKey)) {
        certDer = der;
        keyPem = readFileSync(keyFile, 'utf8');
      }
    } catch {
      certDer = null;
    }
  }
  if (!certDer || !keyPem) {
    const made = makeServerCert(authority, want, now);
    certDer = made.certDer;
    keyPem = made.keyPem;
    atomicWriteBinary(certFile, certDer);
    writeFile(keyFile, keyPem);
  }
  const cert = new X509Certificate(certDer);
  return {
    certPem: toPem(certDer),
    keyPem,
    caDer: authority.certDer,
    caPem: toPem(authority.certDer),
    serverFingerprint: fingerprint256(certDer),
    caFingerprint: fingerprint256(authority.certDer),
    createdAt: new Date(cert.validFrom).toISOString(),
    expiresAt: new Date(cert.validTo).toISOString(),
    newAuthority,
    authorityExpiresAt: authority.notAfter.toISOString(),
    authorityRenewsAt: new Date(authority.notAfter.getTime() - RENEW_BEFORE_MS).toISOString(),
    authorityReplacedAt: replacedAt(dir, authority, now),
  };
}

function atomicWriteBinary(file: string, data: Buffer): void {
  writeFile(file, data);
}
