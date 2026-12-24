import { execFileSync } from 'node:child_process';
import { X509Certificate, createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BackupStore } from '../src/allinone/backup.js';
import { startLan, stopLan } from '../src/desk/lan.js';
import { ensureTls, noteAuthorityTaken, noteDevicesSetUp, retireOldAuthority, type EventDays } from '../src/desk/tls.js';
import { makeCertificateDer, makeServerCert } from '../src/desk/x509.js';

const DAY = 86_400_000;
const T0 = new Date('2026-12-20T12:00:00Z');
const day = (n: number) => new Date(T0.getTime() + n * DAY);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-tls-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const at = (n: number) => ensureTls(dir, ['192.168.1.20'], day(n));

describe('the local certificate over time', () => {
  it('says when the authority ends and when it is replaced, and nothing was replaced on a first run', () => {
    const t = at(0);
    expect(t).toMatchObject({ newAuthority: true, authorityReplacedAt: null });
    expect(t.authorityExpiresAt.slice(0, 10)).toBe(day(400).toISOString().slice(0, 10));
    expect(t.authorityRenewsAt.slice(0, 10)).toBe(day(370).toISOString().slice(0, 10));
  });

  it('says it replaced the authority, still after a restart, until the desk is done', async () => {
    const first = at(0);
    const second = at(371);
    expect(second.caFingerprint).not.toBe(first.caFingerprint);
    expect(second.authorityReplacedAt).toBe(day(371).toISOString());
    const restarted = at(380);
    expect(restarted).toMatchObject({ newAuthority: false, caFingerprint: second.caFingerprint, authorityReplacedAt: day(371).toISOString() });
    // The laptop may have been off for the month of warnings before, so the notice never ends by itself.
    expect(at(395).authorityReplacedAt).toBe(day(371).toISOString());
    await noteDevicesSetUp(dir, second.caFingerprint);
    expect(at(396)).toMatchObject({ caFingerprint: second.caFingerprint, authorityReplacedAt: null });
  });

  it('remakes certificates made while the clock was ahead, and says so', () => {
    const ahead = at(200);
    const fixed = at(0);
    expect(fixed.caFingerprint).not.toBe(ahead.caFingerprint);
    expect(Date.parse(fixed.createdAt)).toBeLessThanOrEqual(day(0).getTime());
    expect(fixed.authorityReplacedAt).toBe(day(0).toISOString());
  });

  it('remakes only the server certificate when the authority is already good', () => {
    const first = at(0);
    const ahead = ensureTls(dir, ['192.168.1.21'], day(100));
    expect(ahead.caFingerprint).toBe(first.caFingerprint);
    const fixed = ensureTls(dir, ['192.168.1.21'], day(1));
    expect(fixed.caFingerprint).toBe(first.caFingerprint);
    expect(Date.parse(fixed.createdAt)).toBeLessThanOrEqual(day(1).getTime());
  });

  it.each([['behind', -3000], ['ahead', 3000]])('goes back to the authority devices already trust after a clock that was far %s', (_name, wrong) => {
    const trusted = at(0);
    expect(at(wrong).caFingerprint).not.toBe(trusted.caFingerprint);
    const back = at(1);
    expect(back).toMatchObject({ caFingerprint: trusted.caFingerprint, newAuthority: false, authorityReplacedAt: null });
    expect(at(2).caFingerprint).toBe(trusted.caFingerprint);
  });

  it.each([20, 100, 300])('goes back to the trusted authority after a start with the clock %s days behind', (behind) => {
    const trusted = at(0);
    expect(at(-behind).caFingerprint).not.toBe(trusted.caFingerprint);
    expect(at(1)).toMatchObject({ caFingerprint: trusted.caFingerprint, authorityReplacedAt: null });
    expect(at(2).caFingerprint).toBe(trusted.caFingerprint);
  });

  it('keeps the authority devices were set up on after a clock that was ahead, once that date comes', () => {
    at(200);
    const real = at(0);
    at(5);
    at(60);
    expect(at(201)).toMatchObject({ caFingerprint: real.caFingerprint, authorityReplacedAt: day(0).toISOString() });
  });

  it.each([
    [3, [0, 1], 4],
    [13, [0, 1, 6], 14],
    [60, [0, 1], 61],
  ])('keeps an authority a device took after a clock %s days ahead, though it was in use for a short time', async (ahead, starts, later) => {
    at(ahead);
    const real = at(0);
    await noteAuthorityTaken(dir, real.caFingerprint);
    for (const n of starts) expect(at(n).caFingerprint).toBe(real.caFingerprint);
    expect(at(later).caFingerprint).toBe(real.caFingerprint);
    expect(at(later + 1).caFingerprint).toBe(real.caFingerprint);
  });

  it('still goes back when the certificate a device took was the other one', async () => {
    const trusted = at(0);
    await noteAuthorityTaken(dir, trusted.caFingerprint);
    at(-20);
    await noteAuthorityTaken(dir, trusted.caFingerprint);
    expect(at(1).caFingerprint).toBe(trusted.caFingerprint);
  });
});

const files = () => readdirSync(join(dir, 'tls')).sort();
const tls = (name: string) => join(dir, 'tls', name);
const ymd = (n: number) => day(n).toISOString().slice(0, 10);
const event = (from: number, to: number): EventDays[] => [{ startDate: ymd(from), endDate: ymd(to) }];

/** Every private key in any file under a folder. */
function keysUnder(root: string) {
  return (readdirSync(root, { recursive: true, withFileTypes: true }) as Array<{ isFile(): boolean; parentPath: string; name: string }>)
    .filter((f) => f.isFile())
    .flatMap((f) => (readFileSync(join(f.parentPath, f.name), 'latin1').match(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----/g) ?? []).map((pem) => ({ name: f.name, key: createPrivateKey(pem) })));
}

/** The files beta 7 left: a one-level authority with its key on disk, its previous copy, and a server certificate. */
function beta7(n = -10) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const commonName = 'OpenArena local authority (old)';
  const notAfter = day(n + 400);
  const der = makeCertificateDer({ commonName, publicKey, signingKey: privateKey, issuerName: commonName, issuerPublicKey: publicKey, notBefore: day(n - 1), notAfter, ca: true });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  mkdirSync(join(dir, 'tls'), { recursive: true });
  for (const name of ['ca', 'ca-previous']) {
    writeFileSync(tls(`${name}.der`), der);
    writeFileSync(tls(`${name}-key.pem`), pem);
  }
  writeFileSync(tls('ca-key.pem.4242.tmp'), pem);
  const server = makeServerCert({ commonName, publicKey, privateKey, notAfter }, ['127.0.0.1', '192.168.1.20'], day(n));
  writeFileSync(tls('server.der'), server.certDer);
  writeFileSync(tls('server-key.pem'), server.keyPem);
  return { cert: new X509Certificate(der) };
}

describe('the root and the working authority', () => {
  it('serves a chain that ends at the root devices install, and a new address keeps that root', () => {
    const first = at(0);
    const [leaf, working] = first.certPem.match(/-----BEGIN[\s\S]+?-----END CERTIFICATE-----/g)!.map((p) => new X509Certificate(p));
    const root = new X509Certificate(first.caDer);
    expect(leaf!.verify(working!.publicKey)).toBe(true);
    expect(working!.verify(root.publicKey)).toBe(true);
    expect(first.caFingerprint).toBe(root.fingerprint256);
    expect(root.subject).toContain(first.authorityName);
    const moved = ensureTls(dir, ['10.0.0.7'], day(1));
    const [movedLeaf, movedWorking] = moved.certPem.match(/-----BEGIN[\s\S]+?-----END CERTIFICATE-----/g)!.map((p) => new X509Certificate(p));
    expect(movedLeaf!.checkIssued(movedWorking!)).toBe(true);
    expect(movedLeaf!.issuer).toBe(movedWorking!.subject);
    expect(moved.caFingerprint).toBe(first.caFingerprint);
    expect(new X509Certificate(moved.certPem).checkIP('10.0.0.7')).toBe('10.0.0.7');
  });

  it('writes no root key anywhere: after setup, a backup, a restart, and a renewal', async () => {
    const eventDir = join(dir, 'events', 'shop');
    mkdirSync(join(eventDir, 'logs'), { recursive: true });
    writeFileSync(join(eventDir, 'logs', 'a.ndjson'), '{}\n');
    const roots: X509Certificate[] = [];
    for (const n of [0, 1, 371]) {
      roots.push(new X509Certificate(at(n).caDer));
      expect((await new BackupStore(dir, { defaultPath: join(dir, 'backups') }).write(eventDir, 'shop')).ok).toBe(true);
    }
    const keys = keysUnder(dir);
    expect(keys.map((k) => k.name).sort()).toEqual(['chain-copy.pem', 'chain-previous.pem', 'chain.pem', 'server-key.pem']);
    for (const { name, key } of keys) for (const root of roots) expect(root.checkPrivateKey(key), name).toBe(false);
  });
});

describe('files that are missing or damaged', () => {
  it.each(['chain.pem', 'chain-copy.pem'])('keeps the root when %s is missing or damaged, and repairs it', (name) => {
    const first = at(0);
    const good = readFileSync(tls(name), 'utf8');
    for (const harm of [() => rmSync(tls(name)), () => writeFileSync(tls(name), good.slice(0, 700)), () => writeFileSync(tls(name), '')]) {
      harm();
      expect(at(1)).toMatchObject({ caFingerprint: first.caFingerprint, newAuthority: false, authorityReplacedAt: null });
      expect(readFileSync(tls(name), 'utf8')).toBe(good);
    }
  });

  it('remakes only the server certificate when its key does not fit', () => {
    const first = at(0);
    writeFileSync(tls('server-key.pem'), 'half a k');
    expect(at(1).caFingerprint).toBe(first.caFingerprint);
  });

  it('says so, until the desk is done, when both are lost', async () => {
    const first = at(0);
    rmSync(tls('chain.pem'));
    writeFileSync(tls('chain-copy.pem'), 'no');
    const next = at(1);
    expect(next.caFingerprint).not.toBe(first.caFingerprint);
    expect(next).toMatchObject({ authorityWhy: 'lost', authorityReplacedAt: day(1).toISOString() });
    expect(at(60)).toMatchObject({ caFingerprint: next.caFingerprint, authorityWhy: 'lost' });
    await noteDevicesSetUp(dir, next.caFingerprint);
    expect(at(61)).toMatchObject({ caFingerprint: next.caFingerprint, authorityWhy: null, authorityReplacedAt: null });
  });

  it('says so when both are lost and the authority set aside comes back', () => {
    const first = at(0);
    const behind = at(-20);
    expect(at(1).caFingerprint).toBe(first.caFingerprint);
    for (const name of ['chain.pem', 'chain-copy.pem']) writeFileSync(tls(name), '');
    expect(at(2)).toMatchObject({ caFingerprint: behind.caFingerprint, newAuthority: false, authorityWhy: 'lost', authorityReplacedAt: day(2).toISOString() });
    expect(at(20).authorityWhy).toBe('lost');
  });

  it('never makes a new root for files that are there but cannot be read, and the desk says why nothing is served', async () => {
    const first = at(0);
    for (const name of ['chain.pem', 'chain-copy.pem']) {
      rmSync(tls(name));
      // Reading a folder as a file fails the way a locked file does.
      mkdirSync(tls(name));
    }
    expect(() => at(1)).toThrow(/cannot be read/);
    const lan = await startLan({ machineDir: dir, port: 0, bindings: [{ address: '127.0.0.2', category: 'production' }], createServer: () => createServer(), interfaces: () => [{ name: 't', address: '127.0.0.2', looksLikeField: false }], teamTools: () => [], now: () => day(1) });
    expect(lan.tls).toBeNull();
    expect(lan.endpoints[0]!.problem).toMatch(/could not read or save its security certificate/);
    expect(first.caFingerprint).toBeTruthy();
  });
});

describe('a root near its end', () => {
  const during = (n: number, events: EventDays[]) => ensureTls(dir, ['192.168.1.20'], day(n), events);

  it('is kept for an event that is on or starts within a week, then renewed', () => {
    const first = at(0);
    expect(during(372, event(375, 376))).toMatchObject({ caFingerprint: first.caFingerprint, authorityHeld: true });
    expect(during(376, event(375, 376))).toMatchObject({ caFingerprint: first.caFingerprint, authorityHeld: true });
    const next = during(378, event(375, 376));
    expect(next.caFingerprint).not.toBe(first.caFingerprint);
    expect(next).toMatchObject({ authorityHeld: false, authorityReplacedAt: day(378).toISOString(), authorityWhy: null });
  });

  it('is renewed before an event it would not outlast, but never on one of its days while it is good', () => {
    const first = at(0);
    expect(during(399, event(399, 403)).caFingerprint).toBe(first.caFingerprint);
    expect(during(397, event(399, 403)).caFingerprint).not.toBe(first.caFingerprint);
  });

  it('is kept while an event is on, though another one it would not outlast starts within a week', () => {
    const first = at(0);
    const one = event(397, 399);
    const two = event(402, 404);
    expect(during(396, one)).toMatchObject({ caFingerprint: first.caFingerprint, authorityHeld: true });
    for (const both of [[...one, ...two], [...two, ...one]]) expect(during(398, both)).toMatchObject({ caFingerprint: first.caFingerprint, authorityHeld: true });
    expect(during(400.5, [...one, ...two]).caFingerprint).not.toBe(first.caFingerprint);
  });

  it('is renewed once it ended, whatever is on', () => {
    const first = at(0);
    expect(during(401, event(400, 402)).caFingerprint).not.toBe(first.caFingerprint);
  });
});

describe('coming from beta 7 or older', () => {
  const OLD_KEY_FILES = /^ca.*key/;

  it('makes the new chain, removes every copy of the old key, and says so until the desk is done', () => {
    const old = beta7();
    const t = at(0);
    expect(t.caFingerprint).not.toBe(old.cert.fingerprint256);
    expect(t).toMatchObject({ authorityWhy: 'upgraded', authorityReplacedAt: day(0).toISOString(), oldKeyLeft: false, oldAuthorityUntil: null });
    expect(files()).toEqual(['ca-replaced.json', 'chain-copy.pem', 'chain.pem', 'server-key.pem', 'server.der']);
    for (const { key } of keysUnder(dir)) expect(old.cert.checkPrivateKey(key)).toBe(false);
    expect(at(90)).toMatchObject({ caFingerprint: t.caFingerprint, authorityWhy: 'upgraded' });
  });

  it('keeps the old certificate for an event that is on, without its key, and ends it a day after', () => {
    const old = beta7();
    const on = event(-1, 1);
    const t = ensureTls(dir, ['192.168.1.20', '192.168.1.21'], day(0), on);
    expect(t).toMatchObject({ caFingerprint: old.cert.fingerprint256, newAuthority: false, authorityReplacedAt: null });
    expect(files().filter((f) => OLD_KEY_FILES.test(f))).toEqual([]);
    for (const { key } of keysUnder(dir)) expect(old.cert.checkPrivateKey(key)).toBe(false);
    const leaf = new X509Certificate(t.certPem);
    expect(leaf.verify(old.cert.publicKey)).toBe(true);
    expect(leaf.checkIP('192.168.1.21')).toBeTruthy();
    expect(Math.abs(Date.parse(leaf.validTo) - Date.parse(t.oldAuthorityUntil!))).toBeLessThan(1000);
    expect(Date.parse(t.oldAuthorityUntil!)).toBeLessThan(day(4).getTime());
    // A restart on the next day changes nothing; the first start after the end does, even with another event near.
    expect(ensureTls(dir, ['192.168.1.20'], day(1), on).caFingerprint).toBe(old.cert.fingerprint256);
    const after = ensureTls(dir, ['192.168.1.20'], day(4), event(4, 6));
    expect(after.caFingerprint).not.toBe(old.cert.fingerprint256);
    expect(after).toMatchObject({ authorityWhy: 'upgraded', oldAuthorityUntil: null });
    expect(existsSync(tls('ca.der'))).toBe(false);
  });

  it('moves to the new root at once for an event still ahead, so a new address at the venue changes nothing', () => {
    const old = beta7();
    const t = ensureTls(dir, ['192.168.1.20'], day(0), event(5, 6));
    expect(t.caFingerprint).not.toBe(old.cert.fingerprint256);
    expect(t).toMatchObject({ authorityWhy: 'upgraded', oldAuthorityUntil: null });
    expect(ensureTls(dir, ['10.0.0.9'], day(5), event(5, 6)).caFingerprint).toBe(t.caFingerprint);
  });

  it.each([30, 3000])('goes back to the old certificate after one start with the clock %s days ahead, and still says why it ends', (ahead) => {
    const old = beta7();
    const on = event(-1, 1);
    const held = ensureTls(dir, ['192.168.1.20'], day(0), on);
    expect(ensureTls(dir, ['192.168.1.20'], day(ahead), on).authorityWhy).toBe('upgraded');
    for (const { key } of keysUnder(dir)) expect(old.cert.checkPrivateKey(key)).toBe(false);
    expect(ensureTls(dir, ['192.168.1.20'], day(1), on)).toMatchObject({ caFingerprint: old.cert.fingerprint256, serverFingerprint: held.serverFingerprint, oldAuthorityUntil: held.oldAuthorityUntil });
    const after = ensureTls(dir, ['192.168.1.20'], day(4), on);
    expect(after).toMatchObject({ authorityWhy: 'upgraded', oldAuthorityUntil: null });
    // Set aside for two weeks at most.
    expect(ensureTls(dir, ['192.168.1.20'], day(19), on).caFingerprint).toBe(after.caFingerprint);
    expect(files().filter((f) => f.startsWith('old-chain'))).toEqual([]);
  });

  it('stays on the new root after the clock goes back, when a device took it', async () => {
    beta7();
    const on = event(-1, 1);
    ensureTls(dir, ['192.168.1.20'], day(1), on);
    const next = ensureTls(dir, ['192.168.1.20'], day(3), on);
    await noteAuthorityTaken(dir, next.caFingerprint);
    expect(ensureTls(dir, ['192.168.1.20'], day(2.1), on).caFingerprint).toBe(next.caFingerprint);
  });

  it('keeps the old certificate for the event when its key could not be removed at once', () => {
    const old = beta7();
    const key = readFileSync(tls('ca-key.pem'));
    const on = event(-1, 1);
    ensureTls(dir, ['192.168.1.20'], day(0), on);
    writeFileSync(tls('ca-key.pem'), key);
    expect(ensureTls(dir, ['192.168.1.20'], day(1), on).caFingerprint).toBe(old.cert.fingerprint256);
    expect(files().filter((f) => OLD_KEY_FILES.test(f))).toEqual([]);
  });

  it('still says to set devices up after a wrong clock came and went', async () => {
    beta7();
    const t = at(0);
    expect(at(3000).authorityWhy).toBe('upgraded');
    expect(at(1)).toMatchObject({ caFingerprint: t.caFingerprint, authorityWhy: 'upgraded' });
    await noteDevicesSetUp(dir, t.caFingerprint);
    at(-20);
    expect(at(2)).toMatchObject({ caFingerprint: t.caFingerprint, authorityWhy: null, authorityReplacedAt: null });
  });

  it('ends the old certificate within three weeks for an event of many weeks', () => {
    beta7();
    expect(Date.parse(ensureTls(dir, [], day(0), event(-5, 90)).oldAuthorityUntil!)).toBeLessThanOrEqual(day(21).getTime());
  });

  it('moves to the new chain early when the address changes, since nothing can sign for it any more', () => {
    const old = beta7();
    ensureTls(dir, ['192.168.1.20'], day(0), event(-1, 1));
    const moved = ensureTls(dir, ['10.0.0.9'], day(1), event(-1, 1));
    expect(moved.caFingerprint).not.toBe(old.cert.fingerprint256);
    expect(moved.authorityWhy).toBe('upgraded');
    expect(files().some((f) => f === 'ca.der' || f === 'old-chain.pem')).toBe(false);
  });

  it.each([
    ['no network picked', []],
    ['the network unplugged', [{ address: '192.168.1.20', category: 'production' as const }]],
  ])('removes the old key with %s', async (_what, bindings) => {
    beta7();
    const lan = await startLan({ machineDir: dir, port: 0, bindings, createServer: () => createServer(), interfaces: () => [], teamTools: () => [], now: () => day(0) });
    expect(lan.tls).toBeNull();
    expect(files().filter((f) => OLD_KEY_FILES.test(f))).toEqual([]);
  });

  it('removes a key that an older version made again after this one, and says so', async () => {
    const t = at(0);
    beta7();
    expect(at(1)).toMatchObject({ caFingerprint: t.caFingerprint, authorityWhy: 'upgraded' });
    expect(files().filter((f) => OLD_KEY_FILES.test(f))).toEqual([]);
    // Again after the desk was done with the first change.
    await noteDevicesSetUp(dir, t.caFingerprint);
    expect(at(2).authorityWhy).toBeNull();
    beta7();
    expect(at(3)).toMatchObject({ caFingerprint: t.caFingerprint, authorityWhy: 'upgraded', authorityReplacedAt: day(3).toISOString() });
  });

  it('does not say it again for a key that only could not be removed', async () => {
    beta7();
    const key = readFileSync(tls('ca-key.pem'));
    const t = at(0);
    await noteDevicesSetUp(dir, t.caFingerprint);
    writeFileSync(tls('ca-key.pem'), key);
    expect(at(1)).toMatchObject({ caFingerprint: t.caFingerprint, authorityWhy: null });
  });

  it('does nothing in a folder that never served', () => {
    retireOldAuthority(dir, [], day(0));
    expect(existsSync(join(dir, 'tls'))).toBe(false);
  });
});

describe.runIf(process.platform === 'win32')('the certificate folder on Windows', () => {
  it('is open to this user, the system, and administrators only, whatever its parent grants', () => {
    const icacls = (...args: string[]) => execFileSync('icacls.exe', args, { encoding: 'utf8' });
    icacls(dir, '/grant', '*S-1-1-0:(OI)(CI)M', '*S-1-5-4:(OI)(CI)M', '*S-1-5-32-545:(OI)(CI)M', '*S-1-5-32-546:(OI)(CI)R');
    at(0);
    for (const path of [join(dir, 'tls'), tls('chain.pem'), tls('server-key.pem')]) {
      expect(icacls(path).match(/:\(/g), path).toHaveLength(3);
    }
    expect(at(1).newAuthority).toBe(false);
  });
});

describe('devices that refuse the certificate', () => {
  it('are listed until they connect', async () => {
    const server = createServer();
    const lan = await startLan({ machineDir: dir, port: 0, bindings: [{ address: '127.0.0.2', category: 'production' }], createServer: () => server, interfaces: () => [{ name: 't', address: '127.0.0.2', looksLikeField: false }], teamTools: () => [], now: () => day(0) });
    try {
      const from = (remoteAddress: string) => Object.assign(new EventEmitter(), { remoteAddress });
      server.emit('tlsClientError', Object.assign(new Error('x'), { code: 'ERR_SSL_SSL/TLS_ALERT_CERTIFICATE_UNKNOWN' }), from('192.168.1.31'));
      server.emit('tlsClientError', Object.assign(new Error('x'), { code: 'ERR_SSL_TLSV1_ALERT_UNKNOWN_CA' }), from('::ffff:192.168.1.32'));
      server.emit('tlsClientError', Object.assign(new Error('x'), { code: 'ECONNRESET' }), from('192.168.1.33'));
      expect([...lan.refused]).toEqual(['192.168.1.31', '192.168.1.32']);
      server.emit('secureConnection', from('192.168.1.31'));
      expect([...lan.refused]).toEqual(['192.168.1.32']);
    } finally {
      await stopLan(lan);
    }
  });
});
