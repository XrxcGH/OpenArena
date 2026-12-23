/**
 * A small X.509 writer for OpenArena's self-signed local TLS. No third-party
 * code: DER by hand, keys and signatures from node:crypto (ECDSA P-256 with
 * SHA-256).
 *
 * Three levels. Each tablet or screen installs the root once. The root's key
 * signs one working authority, in memory, and is then dropped: it is never
 * written anywhere. The working authority signs the server certificate for the
 * addresses OpenArena serves on, so a new address needs no new device setup.
 *
 * The limits (private, link-local, and loopback IPv4 addresses and localhost
 * only, server use only, an end date, no authority below it) are on the working
 * authority because Android ignores name constraints and the end date on an
 * installed root. Tested on an Android 17 emulator with Chrome 145: it took a
 * public-style name from a limited root, and refused it from a limited second
 * level. iPad, iPhone, Fire tablets, and physical devices were not tested. The
 * root carries the limits too, for clients that do check them there.
 *
 * What a copied working key can still do, until the end date: pose as a device
 * on a private address, such as a router's page, to a tablet with this root.
 */

import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

// ---------------------------------------------------------------------------
// DER
// ---------------------------------------------------------------------------

function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n = Math.floor(n / 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function tlv(tag: number, value: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), len(value.length), value]);
}

const seq = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items));
const set = (...items: Buffer[]) => tlv(0x31, Buffer.concat(items));
const octets = (b: Buffer) => tlv(0x04, b);
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0x00]));
const explicit = (n: number, inner: Buffer) => tlv(0xa0 + n, inner);

function integer(b: Buffer): Buffer {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i += 1;
  let v = b.subarray(i);
  if (v[0]! & 0x80) v = Buffer.concat([Buffer.from([0]), v]);
  return tlv(0x02, v);
}

const smallInt = (n: number) => integer(Buffer.from([n]));

function bitString(b: Buffer, unusedBits = 0): Buffer {
  return tlv(0x03, Buffer.concat([Buffer.from([unusedBits]), b]));
}

export function oid(dotted: string): Buffer {
  const parts = dotted.split('.').map(Number);
  const out: number[] = [parts[0]! * 40 + parts[1]!];
  for (const p of parts.slice(2)) {
    const chunk: number[] = [p & 0x7f];
    let v = Math.floor(p / 128);
    while (v > 0) {
      chunk.unshift((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

function time(d: Date): Buffer {
  const iso = d.toISOString(); // 2026-12-20T12:00:00.000Z
  const y = d.getUTCFullYear();
  const compact = iso.slice(2, 4) + iso.slice(5, 7) + iso.slice(8, 10) + iso.slice(11, 13) + iso.slice(14, 16) + iso.slice(17, 19) + 'Z';
  if (y < 2050) return tlv(0x17, Buffer.from(compact, 'ascii'));
  return tlv(0x18, Buffer.from(String(y) + compact.slice(2), 'ascii'));
}

const OID = {
  ecdsaWithSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  organization: '2.5.4.10',
  basicConstraints: '2.5.29.19',
  keyUsage: '2.5.29.15',
  extKeyUsage: '2.5.29.37',
  subjectAltName: '2.5.29.17',
  subjectKeyId: '2.5.29.14',
  authorityKeyId: '2.5.29.35',
  nameConstraints: '2.5.29.30',
  serverAuth: '1.3.6.1.5.5.7.3.1',
};

function name(commonName: string): Buffer {
  return seq(set(seq(oid(OID.organization), utf8('OpenArena'))), set(seq(oid(OID.commonName), utf8(commonName))));
}

function extension(id: string, critical: boolean, value: Buffer): Buffer {
  return critical ? seq(oid(id), bool(true), octets(value)) : seq(oid(id), octets(value));
}

function ipBytes(address: string): Buffer | null {
  const parts = address.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return null;
  return Buffer.from(parts.map(Number));
}

/** The key identifier: SHA-1 of the public key bits, as RFC 5280 method 1 suggests. */
function keyId(publicKey: KeyObject): Buffer {
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  // For P-256 the last 65 bytes of the SPKI are the uncompressed point (the BIT STRING contents after the unused-bits byte).
  return createHash('sha1').update(spki.subarray(spki.length - 65)).digest();
}

// ---------------------------------------------------------------------------
// Certificates
// ---------------------------------------------------------------------------

export interface CertOptions {
  commonName: string;
  publicKey: KeyObject;
  signingKey: KeyObject;
  issuerName: string;
  issuerPublicKey: KeyObject;
  notBefore: Date;
  notAfter: Date;
  ca: boolean;
  /** For an authority: how many levels of authority may sit below it. */
  pathLength?: number;
  /** IPv4 addresses for the server certificate. */
  ips?: string[];
  /** DNS names for the server certificate. */
  dnsNames?: string[];
}

/** The only names the working authority may vouch for. */
export const PERMITTED_RANGES: ReadonlyArray<readonly [string, string]> = [
  ['10.0.0.0', '255.0.0.0'],
  ['172.16.0.0', '255.240.0.0'],
  ['192.168.0.0', '255.255.0.0'],
  ['169.254.0.0', '255.255.0.0'],
  ['127.0.0.0', '255.0.0.0'],
];
export const PERMITTED_DNS = 'localhost';

/** NameConstraints: permitted subtrees only. DNS names must sit under localhost, and IP names in the ranges above. */
function nameConstraints(): Buffer {
  const subtrees = [
    seq(tlv(0x82, Buffer.from(PERMITTED_DNS, 'ascii'))),
    ...PERMITTED_RANGES.map(([address, mask]) => seq(tlv(0x87, Buffer.concat([ipBytes(address)!, ipBytes(mask)!])))),
  ];
  return seq(tlv(0xa0, Buffer.concat(subtrees)));
}

/** True when a certificate carries the name constraints extension. */
export function hasNameConstraints(der: Buffer): boolean {
  return der.includes(oid(OID.nameConstraints));
}

export function makeCertificateDer(o: CertOptions): Buffer {
  const serial = randomBytes(16);
  serial[0] = serial[0]! & 0x7f;
  const algorithm = seq(oid(OID.ecdsaWithSha256));
  const exts: Buffer[] = [];
  if (o.ca) {
    exts.push(extension(OID.basicConstraints, true, seq(bool(true), smallInt(o.pathLength ?? 0))));
    // digitalSignature, keyCertSign, cRLSign
    exts.push(extension(OID.keyUsage, true, bitString(Buffer.from([0x86]), 1)));
    exts.push(extension(OID.nameConstraints, true, nameConstraints()));
    // An authority under a root is for servers only.
    if (o.issuerName !== o.commonName) {
      exts.push(extension(OID.extKeyUsage, false, seq(oid(OID.serverAuth))));
      exts.push(extension(OID.authorityKeyId, false, seq(tlv(0x80, keyId(o.issuerPublicKey)))));
    }
  } else {
    exts.push(extension(OID.basicConstraints, true, seq()));
    exts.push(extension(OID.keyUsage, true, bitString(Buffer.from([0x80]), 7)));
    exts.push(extension(OID.extKeyUsage, false, seq(oid(OID.serverAuth))));
    const names: Buffer[] = [];
    for (const dns of o.dnsNames ?? []) names.push(tlv(0x82, Buffer.from(dns, 'ascii')));
    for (const ip of o.ips ?? []) {
      const b = ipBytes(ip);
      if (b) names.push(tlv(0x87, b));
    }
    exts.push(extension(OID.subjectAltName, false, seq(...names)));
    exts.push(extension(OID.authorityKeyId, false, seq(tlv(0x80, keyId(o.issuerPublicKey)))));
  }
  exts.push(extension(OID.subjectKeyId, false, octets(keyId(o.publicKey))));

  const spki = o.publicKey.export({ type: 'spki', format: 'der' });
  const tbs = seq(
    explicit(0, smallInt(2)),
    integer(serial),
    algorithm,
    name(o.issuerName),
    seq(time(o.notBefore), time(o.notAfter)),
    name(o.commonName),
    spki,
    explicit(3, seq(...exts)),
  );
  const signature = sign('sha256', tbs, o.signingKey);
  return seq(tbs, algorithm, bitString(signature));
}

export function toPem(der: Buffer, label = 'CERTIFICATE'): string {
  const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '');
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
}

/** SHA-256 fingerprint as colon-separated uppercase hex, the way browsers show it. */
export function fingerprint256(der: Buffer): string {
  return createHash('sha256')
    .update(der)
    .digest('hex')
    .toUpperCase()
    .replace(/(..)(?!$)/g, '$1:');
}

/** The working authority, with its key, and the root that devices install, which has no key any more. */
export interface Authority {
  /** The root certificate that devices install. */
  rootDer: Buffer;
  /** The working authority's certificate, signed by the root. */
  certDer: Buffer;
  /** The working authority's key. */
  keyPem: string;
  commonName: string;
  publicKey: KeyObject;
  privateKey: KeyObject;
  notAfter: Date;
}

const DAY = 86_400_000;
/** About one season. */
export const AUTHORITY_DAYS = 400;

/**
 * A new root and the working authority under it, both valid for about one season. The root's key signs twice here
 * and goes out of scope when this returns, so nothing can sign with it again.
 */
export function makeAuthority(now: Date, label: string): Authority {
  const root = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const working = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  // The mark tells two roots made on one day apart in a device's list.
  const mark = `${label} ${keyId(root.publicKey).toString('hex').slice(0, 4).toUpperCase()}`;
  const rootName = `OpenArena local root (${mark})`;
  const commonName = `OpenArena working authority (${mark})`;
  const notAfter = new Date(now.getTime() + AUTHORITY_DAYS * DAY);
  const signedByRoot = { signingKey: root.privateKey, issuerName: rootName, issuerPublicKey: root.publicKey, notBefore: new Date(now.getTime() - DAY), notAfter, ca: true };
  return {
    rootDer: makeCertificateDer({ ...signedByRoot, commonName: rootName, publicKey: root.publicKey, pathLength: 1 }),
    certDer: makeCertificateDer({ ...signedByRoot, commonName, publicKey: working.publicKey, pathLength: 0 }),
    keyPem: working.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    commonName,
    publicKey: working.publicKey,
    privateKey: working.privateKey,
    notAfter,
  };
}

export interface ServerCert {
  certDer: Buffer;
  keyPem: string;
  notAfter: Date;
}

/**
 * A server certificate for the given addresses, signed by the working authority.
 * Valid for 397 days, inside the limit Apple devices enforce for TLS server
 * certificates, and never past the authority's own end.
 */
export function makeServerCert(authority: Omit<Authority, 'rootDer' | 'certDer' | 'keyPem'>, ips: string[], now: Date): ServerCert {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const notAfter = new Date(Math.min(now.getTime() + 397 * DAY, authority.notAfter.getTime()));
  const certDer = makeCertificateDer({
    commonName: ips[0] ?? 'localhost',
    publicKey,
    signingKey: authority.privateKey,
    issuerName: authority.commonName,
    issuerPublicKey: authority.publicKey,
    notBefore: new Date(now.getTime() - DAY),
    notAfter,
    ca: false,
    ips,
    dnsNames: ['localhost'],
  });
  return { certDer, keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), notAfter };
}
