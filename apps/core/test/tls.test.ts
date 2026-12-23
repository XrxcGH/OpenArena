import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureTls, noteAuthorityTaken } from '../src/desk/tls.js';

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

  it('says it replaced the authority, still after a restart, for two weeks', () => {
    const first = at(0);
    const second = at(371);
    expect(second.caFingerprint).not.toBe(first.caFingerprint);
    expect(second.authorityReplacedAt).toBe(day(371).toISOString());
    const restarted = at(380);
    expect(restarted).toMatchObject({ newAuthority: false, caFingerprint: second.caFingerprint, authorityReplacedAt: day(371).toISOString() });
    expect(at(390).authorityReplacedAt).toBeNull();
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
    expect(at(201)).toMatchObject({ caFingerprint: real.caFingerprint, authorityReplacedAt: null });
  });

  it.each([
    [3, [0, 1], 4],
    [13, [0, 1, 6], 14],
    [60, [0, 1], 61],
  ])('keeps an authority a device took after a clock %s days ahead, though it was in use for a short time', (ahead, starts, later) => {
    at(ahead);
    const real = at(0);
    noteAuthorityTaken(dir, real.caFingerprint);
    for (const n of starts) expect(at(n).caFingerprint).toBe(real.caFingerprint);
    expect(at(later).caFingerprint).toBe(real.caFingerprint);
    expect(at(later + 1).caFingerprint).toBe(real.caFingerprint);
  });

  it('still goes back when the certificate a device took was the other one', () => {
    const trusted = at(0);
    noteAuthorityTaken(dir, trusted.caFingerprint);
    at(-20);
    noteAuthorityTaken(dir, trusted.caFingerprint);
    expect(at(1).caFingerprint).toBe(trusted.caFingerprint);
  });
});
