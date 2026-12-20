import { X509Certificate } from 'node:crypto';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { request } from 'node:https';
import { describe, expect, it } from 'vitest';
import { fingerprint256, makeAuthority, makeServerCert, oid, toPem } from '../src/desk/x509.js';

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
    expect(new Date(cert.validTo).getUTCFullYear()).toBe(2036);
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
});
