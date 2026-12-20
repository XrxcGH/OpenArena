import { X509Certificate } from 'node:crypto';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { request } from 'node:https';
import { describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { AUTHORITY_DAYS, fingerprint256, hasNameConstraints, makeAuthority, makeCertificateDer, makeServerCert, oid, toPem } from '../src/desk/x509.js';

describe('local TLS certificates', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const ca = makeAuthority(now, 'test');
  const server = makeServerCert(ca, ['127.0.0.1', '192.168.1.20'], now);

  it('encodes object identifiers', () => {
    expect(oid('1.2.840.10045.4.3.2').toString('hex')).toBe('06082a8648ce3d040302');
    expect(oid('2.5.29.17').toString('hex')).toBe('0603551d11');
  });

  it('makes a certificate authority that node can parse and that signs itself', () => {
    const cert = new X509Certificate(ca.certDer);
    expect(cert.ca).toBe(true);
    expect(cert.subject).toContain('CN=Fieldside local authority (test)');
    expect(cert.verify(ca.publicKey)).toBe(true);
    // About one season, not a decade.
    expect((new Date(cert.validTo).getTime() - now.getTime()) / 86_400_000).toBeCloseTo(AUTHORITY_DAYS, 0);
    expect(hasNameConstraints(ca.certDer)).toBe(true);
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
    const fp = fingerprint256(ca.certDer);
    expect(fp).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(fp).toBe(new X509Certificate(ca.certDer).fingerprint256);
  });

  it('passes a real TLS handshake for a client that trusts only the authority', async () => {
    const real = makeServerCert(ca, ['127.0.0.1'], new Date());
    const srv = createServer({ cert: toPem(real.certDer), key: real.keyPem }, (_req, res) => res.end('ok'));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as AddressInfo).port;
    try {
      const body = await new Promise<string>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path: '/', ca: toPem(ca.certDer), rejectUnauthorized: true }, (res) => {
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

  it('can never vouch for a public site, even with its own key', async () => {
    const authority = makeAuthority(new Date(), 'test');
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const t = Date.now();
    const handshake = async (certDer: Buffer, servername: string) => {
      const srv = createServer({ cert: toPem(certDer), key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }, (_req, res) => res.end('ok'));
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
      const port = (srv.address() as AddressInfo).port;
      try {
        return await new Promise<string>((resolve) => {
          const req = request({ host: '127.0.0.1', port, path: '/', servername, ca: toPem(authority.certDer), rejectUnauthorized: true, checkServerIdentity: () => undefined }, (res) => {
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
    const forged = (dnsNames: string[], ips: string[]) =>
      makeCertificateDer({ commonName: dnsNames[0] ?? ips[0]!, publicKey, signingKey: authority.privateKey, issuerName: authority.commonName, issuerPublicKey: authority.publicKey, notBefore: new Date(t - 86_400_000), notAfter: new Date(t + 86_400_000), ca: false, dnsNames, ips });
    expect(await handshake(forged(['bank.example'], []), 'bank.example')).toMatch(/SUBTREE|NAME_CONSTRAINTS|PERMITTED/i);
    expect(await handshake(forged([], ['8.8.8.8']), 'localhost')).toMatch(/SUBTREE|NAME_CONSTRAINTS|PERMITTED/i);
    // The certificate Fieldside itself makes still passes.
    expect(await handshake(forged(['localhost'], ['127.0.0.1', '192.168.1.20']), 'localhost')).toBe('ok');
  });
});
