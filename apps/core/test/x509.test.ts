import { X509Certificate, createPrivateKey } from 'node:crypto';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { request } from 'node:https';
import { describe, expect, it } from 'vitest';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { AUTHORITY_DAYS, fingerprint256, hasNameConstraints, makeAuthority, makeCertificateDer, makeServerCert, oid, toPem } from '../src/desk/x509.js';

describe('local TLS certificates', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const ca = makeAuthority(now, 'test');
  const server = makeServerCert(ca, ['127.0.0.1', '192.168.1.20'], now);

  it('encodes object identifiers', () => {
    expect(oid('1.2.840.10045.4.3.2').toString('hex')).toBe('06082a8648ce3d040302');
    expect(oid('2.5.29.17').toString('hex')).toBe('0603551d11');
  });

  it('makes a root that signs itself and one limited working authority under it', () => {
    const cert = new X509Certificate(ca.rootDer);
    expect(cert.ca).toBe(true);
    expect(cert.subject).toMatch(/CN=OpenArena local root \(test [0-9A-F]{4}\)/);
    expect(cert.verify(cert.publicKey)).toBe(true);
    // About one season, not a decade.
    expect((new Date(cert.validTo).getTime() - now.getTime()) / 86_400_000).toBeCloseTo(AUTHORITY_DAYS, 0);
    const working = new X509Certificate(ca.certDer);
    expect(working.ca).toBe(true);
    expect(working.subject).toMatch(/CN=OpenArena working authority/);
    expect(working.checkIssued(cert)).toBe(true);
    expect(working.verify(cert.publicKey)).toBe(true);
    expect(working.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1']);
    expect(working.validTo).toBe(cert.validTo);
    expect(hasNameConstraints(ca.certDer)).toBe(true);
  });

  it('gives out the working key only, never the root key', () => {
    const root = new X509Certificate(ca.rootDer);
    const keys = [ca.privateKey, createPrivateKey(ca.keyPem)];
    for (const k of keys) {
      expect(root.checkPrivateKey(k)).toBe(false);
      expect(new X509Certificate(ca.certDer).checkPrivateKey(k)).toBe(true);
    }
    expect(Object.keys(ca).sort()).toEqual(['certDer', 'commonName', 'keyPem', 'notAfter', 'privateKey', 'publicKey', 'rootDer']);
  });

  it('makes a server certificate for the served addresses, signed by the authority', () => {
    const cert = new X509Certificate(server.certDer);
    expect(cert.ca).toBe(false);
    expect(cert.checkIP('192.168.1.20')).toBe('192.168.1.20');
    expect(cert.checkIP('127.0.0.1')).toBe('127.0.0.1');
    expect(cert.checkIP('10.0.0.9')).toBeUndefined();
    expect(cert.checkHost('localhost')).toBe('localhost');
    expect(cert.checkIssued(new X509Certificate(ca.certDer))).toBe(true);
    expect(cert.verify(ca.publicKey)).toBe(true);
    expect(cert.keyUsage).toContain('1.3.6.1.5.5.7.3.1');
    const days = (new Date(cert.validTo).getTime() - now.getTime()) / 86_400_000;
    expect(days).toBeLessThanOrEqual(398);
  });

  it('formats fingerprints as browsers show them', () => {
    const fp = fingerprint256(ca.rootDer);
    expect(fp).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(fp).toBe(new X509Certificate(ca.rootDer).fingerprint256);
  });

  it('passes a real TLS handshake for a client that trusts only the root', async () => {
    const real = makeServerCert(ca, ['127.0.0.1'], new Date());
    const srv = createServer({ cert: toPem(real.certDer) + toPem(ca.certDer), key: real.keyPem }, (_req, res) => res.end('ok'));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as AddressInfo).port;
    try {
      const body = await new Promise<string>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path: '/', ca: toPem(ca.rootDer), rejectUnauthorized: true }, (res) => {
          let s = '';
          res.on('data', (d) => (s += d));
          res.on('end', () => resolve(s));
        });
        req.on('error', reject);
        req.end();
      });
      expect(body).toBe('ok');
    } finally {
      srv.close();
    }
  });

  describe('a copied working key, on a device that installed the root', () => {
    const DAY = 86_400_000;
    const authority = makeAuthority(new Date(), 'test');
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const keyPem = (k: KeyObject) => k.export({ type: 'pkcs8', format: 'pem' }).toString();

    const handshake = async (chain: Buffer[], root: Buffer, servername: string) => {
      const srv = createServer({ cert: chain.map((c) => toPem(c)).join(''), key: keyPem(privateKey) }, (_req, res) => res.end('ok'));
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
      const port = (srv.address() as AddressInfo).port;
      try {
        return await new Promise<string>((resolve) => {
          const req = request({ host: '127.0.0.1', port, path: '/', servername, ca: toPem(root), rejectUnauthorized: true, checkServerIdentity: () => undefined }, (res) => {
            res.resume();
            res.on('end', () => resolve('ok'));
          });
          req.on('error', (e: NodeJS.ErrnoException) => resolve(`${e.code} ${e.message}`));
          req.end();
        });
      } finally {
        srv.close();
      }
    };
    const signed = (by: typeof authority, names: { dnsNames?: string[]; ips?: string[] }, ca = false) =>
      makeCertificateDer({ commonName: 'forged', publicKey, signingKey: by.privateKey, issuerName: by.commonName, issuerPublicKey: by.publicKey, notBefore: new Date(Date.now() - DAY), notAfter: new Date(Date.now() + DAY), ca, ...names });

    it('still passes for a private address', async () => {
      expect(await handshake([signed(authority, { dnsNames: ['localhost'], ips: ['127.0.0.1', '192.168.1.20'] }), authority.certDer], authority.rootDer, 'localhost')).toBe('ok');
    });

    it.each([
      ['a website name', { dnsNames: ['name.example'] }],
      ['a public address', { ips: ['8.8.8.8'] }],
      ['a website name beside a private address', { dnsNames: ['name.example'], ips: ['192.168.1.20'] }],
    ])('is refused for %s', async (_what, names) => {
      expect(await handshake([signed(authority, names), authority.certDer], authority.rootDer, 'name.example')).toMatch(/PERMITTED/i);
    });

    it('is refused without the working authority in the chain, or with the working certificate alone', async () => {
      expect(await handshake([signed(authority, { ips: ['127.0.0.1'] })], authority.rootDer, 'localhost')).toMatch(/UNABLE_TO|LEAF/);
    });

    it('cannot make another authority', async () => {
      const own = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const below = makeCertificateDer({ commonName: 'below', publicKey: own.publicKey, signingKey: authority.privateKey, issuerName: authority.commonName, issuerPublicKey: authority.publicKey, notBefore: new Date(Date.now() - DAY), notAfter: new Date(Date.now() + DAY), ca: true });
      const leaf = makeCertificateDer({ commonName: 'leaf', publicKey, signingKey: own.privateKey, issuerName: 'below', issuerPublicKey: own.publicKey, notBefore: new Date(Date.now() - DAY), notAfter: new Date(Date.now() + DAY), ca: false, ips: ['127.0.0.1'] });
      expect(await handshake([leaf, below, authority.certDer], authority.rootDer, 'localhost')).toMatch(/PATH_LENGTH/i);
    });

    it('is refused after the end date', async () => {
      const past = makeAuthority(new Date(Date.now() - (AUTHORITY_DAYS + 1) * DAY), 'past');
      expect(await handshake([signed(past, { ips: ['127.0.0.1'] }), past.certDer], past.rootDer, 'localhost')).toMatch(/EXPIRED/);
    });
  });
});
