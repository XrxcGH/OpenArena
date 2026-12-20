/**
 * Self-signed local TLS for the LAN pages. One local certificate authority per
 * computer (installed once on each tablet or screen), and a server
 * certificate for the addresses Fieldside serves on, remade when an address
 * changes or within 30 days of expiry. Keys stay in the machine folder.
 */

import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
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
}

const RENEW_BEFORE_MS = 30 * 86_400_000;

function writeFile(file: string, content: string | Buffer): void {
  atomicWrite(file, content);
}

/** The stored authority, or null when it is missing, unreadable, near its end, or from before name constraints (then it is remade). */
function loadAuthority(dir: string, now: Date): Authority | null {
  const certFile = join(dir, 'ca.der');
  const keyFile = join(dir, 'ca-key.pem');
  if (!existsSync(certFile) || !existsSync(keyFile)) return null;
  try {
    const certDer = readFileSync(certFile);
    const keyPem = readFileSync(keyFile, 'utf8');
    const cert = new X509Certificate(certDer);
    const privateKey = createPrivateKey(keyPem);
    const publicKey = createPublicKey(privateKey);
    if (!cert.verify(publicKey) || !hasNameConstraints(certDer)) return null;
    const notAfter = new Date(cert.validTo);
    if (notAfter.getTime() - now.getTime() <= RENEW_BEFORE_MS) return null;
    const cn = /CN=([^\n]+)/.exec(cert.subject)?.[1] ?? 'Fieldside local authority';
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
  if (!authority) {
    authority = makeAuthority(now, now.toISOString().slice(0, 10));
    atomicWriteBinary(join(dir, 'ca.der'), authority.certDer);
    writeFile(join(dir, 'ca-key.pem'), authority.keyPem);
    newAuthority = true;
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
      const fresh = new Date(cert.validTo).getTime() - now.getTime() > RENEW_BEFORE_MS;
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
  };
}

function atomicWriteBinary(file: string, data: Buffer): void {
  writeFile(file, data);
}
