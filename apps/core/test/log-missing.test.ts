/**
 * A log that lost entries it had saved: zeros where they were, or a file that just ends early. The snapshot and the
 * backups say so, the desk hears what is missing, and only a person puts a backup in its place. Real cores.
 */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { blankEvent, type LogDamage } from '@openarena/domain';
import type { EnvelopeInput } from '@openarena/event-log';
import type { RunningCore } from '../src/core.js';
import { openCore } from '../src/open.js';
import { Device } from './device.js';

const ADMIN = 'Kestrel-Harbor-42';
const KEY = 'shop-a';
const base = { program: 'ftc', eventKey: KEY, source: 'openarena', confidence: 'authoritative', visibility: 'public' } as const;

let dir: string;
let core: RunningCore | null = null;
let admin: Device;

const boot = async () => (core = await openCore({ dataDir: join(dir, 'unused'), settingsDir: join(dir, 'machine'), eventsDir: join(dir, 'events'), pinned: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'unconfigured', program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true }));
const stop = async () => {
  await core?.close(undefined, { operator: true });
  core = null;
};
const event = () => join(dir, 'events', 'default');
const logFile = (n = 1) => join(event(), 'logs', `${encodeURIComponent(`openarena:${KEY}${n === 1 ? '' : `:${n}`}`)}.ndjson`);
const snapshot = () => join(event(), 'snapshots', `${encodeURIComponent(`openarena:${KEY}`)}.json`);
const backup = (n = 1) => join(dir, 'backups', `openarena-backup-${KEY}${n === 1 ? '' : `-${n}`}`);
const damage = async () => (await admin.get('/api/desk')).body.health.logDamage as LogDamage[];
const stateOf = (key: string) => core!.state().matches.byKey[key]?.state;
function post(...numbers: number[]): void {
  for (const n of numbers) {
    const matchKey = `Q${n}`;
    core!.append({ ...base, type: 'match.scheduled', data: { matchKey, level: 'qualification', number: n, fieldId: 'f1', scheduledStart: '2027-01-16T09:00:00.000-06:00', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99903'] }] } } as EnvelopeInput);
    for (const type of ['match.loaded', 'match.started', 'match.ended', 'score.review.started', 'match.committed', 'match.posted']) {
      core!.append({ ...base, type, data: { matchKey, ...(type === 'match.loaded' ? { fieldId: 'f1', sides: [], isReplay: false } : type === 'match.started' ? { fieldId: 'f1' } : type === 'score.review.started' ? { reviewerRole: 'official' } : {}) } } as EnvelopeInput);
    }
    expect(stateOf(matchKey)).toBe('posted');
  }
}
/** Where the line of a match's entry starts. */
const lineOf = (type: string, matchKey: string) => {
  const text = readFileSync(logFile(), 'utf8');
  const at = text.split('\n').findIndex((l) => l.includes(`"type":"${type}"`) && l.includes(`"${matchKey}"`));
  return { seq: at + 1, from: Buffer.byteLength(text.split('\n').slice(0, at).join('\n')) + 1 };
};
/** Puts zeros over the log from the middle of this entry on, as a disk that lost what it had saved. */
const zeroFrom = (type: string, matchKey: string) => {
  const bytes = readFileSync(logFile());
  const { from, seq } = lineOf(type, matchKey);
  bytes.fill(0, from + 20);
  writeFileSync(logFile(), bytes);
  return seq - 1;
};
/** Bytes of the damaged file never change again. */
const kept = () => readFileSync(logFile()).toString('base64');

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-missing-'));
  mkdirSync(event(), { recursive: true });
  writeFileSync(join(event(), 'event.json'), JSON.stringify({ ...blankEvent(), eventKey: KEY, name: 'Shop A', shortName: 'A', startDate: '2027-01-16', endDate: '2027-01-16', timeZone: 'America/Chicago', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', fieldSystemMode: 'allInOne', wizardCompletedAt: '2026-12-20T12:00:00.000Z' }));
  await boot();
  admin = new Device(() => `http://127.0.0.1:${core!.port}`);
  expect((await admin.post('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN })).status).toBe(200);
});
afterEach(async () => {
  await stop();
  rmSync(dir, { recursive: true, force: true });
});

describe('a log that lost entries it had saved', () => {
  it('zeros at its end: the desk hears which entries and results are missing and which backup has them, and a restore brings them back', async () => {
    post(1, 2, 3, 4);
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    const saved = core!.log.lastSeq;
    await stop();
    const last = zeroFrom('match.posted', 'Q3');
    const bytes = kept();
    // The same at every start, and the damaged file stays as it is.
    for (let i = 0; i < 2; i += 1) {
      await boot();
      const [d, ...more] = await damage();
      expect(more).toEqual([]);
      expect(d).toMatchObject({ file: 'openarena%3Ashop-a.ndjson', lastGoodSeq: last, missingMatches: ['Q3', 'Q4'], backup: { path: backup() } });
      expect(d!.missingThrough).toBeGreaterThanOrEqual(saved);
      expect(d!.backup!.throughSeq).toBeGreaterThan(last);
      expect(stateOf('Q3')).toBe('committed');
      expect(core!.log.stream).toBe('openarena:shop-a:2');
      expect((await admin.post('/api/backup/now')).status).toBe(200);
      await stop();
      expect(kept()).toBe(bytes);
    }
    // A backup of the damaged event never goes over the good one.
    expect(existsSync(backup(2))).toBe(true);
    await boot();
    expect((await admin.post('/api/backup/restore', { path: backup(), confirm: true, adminCode: ADMIN })).status).toBe(200);
    await stop();
    await boot();
    expect(await damage()).toEqual([]);
    expect(['Q1', 'Q2', 'Q3', 'Q4'].map(stateOf)).toEqual(['posted', 'posted', 'posted', 'posted']);
    const aside = readdirSync(join(dir, 'events')).find((n) => n.includes('-before-restore-'))!;
    expect(readFileSync(join(dir, 'events', aside, 'logs', 'openarena%3Ashop-a.ndjson')).toString('base64')).toBe(bytes);
  }, 60_000);

  it('a file that ends early, at a line end or in the middle of a line, is found by the snapshot alone', async () => {
    post(1, 2);
    await stop();
    rmSync(join(dir, 'backups'), { recursive: true, force: true });
    const whole = readFileSync(logFile());
    for (const extra of [0, 15]) {
      const { from, seq } = lineOf('match.posted', 'Q2');
      truncateSync(logFile(), from + extra);
      const bytes = kept();
      await boot();
      expect(await damage()).toMatchObject([{ lastGoodSeq: seq - 1, missingMatches: ['Q2'], backup: null }]);
      // Entered again, it is not missing any more.
      core!.append({ ...base, type: 'match.posted', data: { matchKey: 'Q2' } } as EnvelopeInput);
      expect(await damage()).toMatchObject([{ missingMatches: [] }]);
      await stop();
      expect(kept()).toBe(bytes);
      // What went on in the next file still counts when the snapshot is gone.
      rmSync(snapshot());
      await boot();
      expect(stateOf('Q2')).toBe('posted');
      await stop();
      writeFileSync(logFile(), whole);
      rmSync(logFile(2));
      await boot();
      await stop();
      writeFileSync(logFile(), whole);
      const s = JSON.parse(readFileSync(snapshot(), 'utf8')) as { throughSeq: number };
      writeFileSync(snapshot(), JSON.stringify({ ...s, throughSeq: whole.toString('utf8').trimEnd().split('\n').length }));
    }
  }, 60_000);

  it('is found by a backup alone', async () => {
    post(1, 2);
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    await stop();
    rmSync(snapshot());
    truncateSync(logFile(), lineOf('match.committed', 'Q2').from);
    await boot();
    expect(await damage()).toMatchObject([{ missingMatches: ['Q2'], backup: { path: backup() } }]);
  }, 60_000);

  it('a correction that is gone leaves an older score, and the desk hears it', async () => {
    post(1, 2);
    const sides = (red: number) => [{ id: 'red', score: red, breakdown: {} }, { id: 'blue', score: 10, breakdown: {} }];
    const first = core!.append({ ...base, type: 'score.final', data: { matchKey: 'Q2', official: true, sides: sides(20) } } as unknown as EnvelopeInput);
    core!.append({ ...base, type: 'score.corrected', data: { matchKey: 'Q2', official: true, sides: sides(30), reason: 'Counted again', supersedes: first.id } } as unknown as EnvelopeInput);
    await stop();
    zeroFrom('score.corrected', 'Q2');
    await boot();
    expect(core!.state().scoring.results.Q2?.eventId).toBe(first.id);
    expect(await damage()).toMatchObject([{ missingMatches: ['Q2'] }]);
  }, 60_000);

  it('zeros that nothing else knows about are still damage', async () => {
    post(1);
    await stop();
    rmSync(snapshot());
    rmSync(join(dir, 'backups'), { recursive: true, force: true });
    const last = zeroFrom('match.posted', 'Q1');
    const bytes = kept();
    await boot();
    const [d] = await damage();
    expect(d).toMatchObject({ lastGoodSeq: last });
    expect(d!.missingThrough).toBeUndefined();
    await stop();
    expect(kept()).toBe(bytes);
  }, 60_000);
});

describe('a log that lost nothing', () => {
  it('opens as before after a crash in the middle of a line, with a snapshot and backups beside it', async () => {
    post(1);
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    for (let i = 0; i < 3; i += 1) {
      await stop();
      writeFileSync(logFile(), Buffer.concat([readFileSync(logFile()), Buffer.from('{"schemaVersion":0,"stream":"openar')]));
      await boot();
      expect(await damage()).toEqual([]);
      expect(core!.log.stream).toBe('openarena:shop-a');
      expect(core!.log.tornTailCut).toBe(true);
    }
  }, 60_000);

  it('an older backup a person restored is not called damaged, though a newer backup has more', async () => {
    post(1);
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    const usb = join(dir, 'usb');
    cpSync(backup(), usb, { recursive: true });
    post(2, 3);
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    expect((await admin.post('/api/backup/restore', { path: usb, confirm: true, adminCode: ADMIN })).status).toBe(200);
    for (let i = 0; i < 2; i += 1) {
      await stop();
      await boot();
      expect(stateOf('Q1')).toBe('posted');
      expect(stateOf('Q3')).toBeUndefined();
      expect(await damage()).toEqual([]);
      expect(core!.log.stream).toBe('openarena:shop-a');
    }
  }, 60_000);
});
