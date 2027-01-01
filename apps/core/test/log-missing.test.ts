/**
 * A log that lost entries it had saved: zeros where they were, or a file that just ends early. The snapshot and the
 * backups say so, the desk hears what is missing, and only a person puts a backup in its place. Real cores.
 */

import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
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

const boot = async (now?: () => Date) => (core = await openCore({ dataDir: join(dir, 'unused'), settingsDir: join(dir, 'machine'), eventsDir: join(dir, 'events'), pinned: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'unconfigured', program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true, requestRestart: () => undefined, ...(now ? { now } : {}) }));
const stop = async () => {
  await core?.close(undefined, { operator: true });
  core = null;
};
const event = () => join(dir, 'events', 'default');
const logFile = (n = 1) => join(event(), 'logs', `${encodeURIComponent(`openarena:${KEY}${n === 1 ? '' : `:${n}`}`)}.ndjson`);
const snapshot = (n = 1) => join(event(), 'snapshots', basename(logFile(n)).replace('.ndjson', '.json'));
const backup = (n = 1) => join(dir, 'backups', `openarena-backup-${KEY}${n === 1 ? '' : `-${n}`}`);
const damage = async () => (await admin.get('/api/desk')).body.health.logDamage as LogDamage[];
const stateOf = (key: string) => core!.state().matches.byKey[key]?.state;
async function post(...numbers: number[]): Promise<void> {
  for (const n of numbers) {
    const matchKey = `Q${n}`;
    core!.append({ ...base, type: 'match.scheduled', data: { matchKey, level: 'qualification', number: n, fieldId: 'f1', scheduledStart: '2027-01-16T09:00:00.000-06:00', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99903'] }] } } as EnvelopeInput);
    for (const type of ['match.loaded', 'match.started', 'match.ended', 'score.review.started', 'match.committed', 'match.posted']) {
      core!.append({ ...base, type, data: { matchKey, ...(type === 'match.loaded' ? { fieldId: 'f1', sides: [], isReplay: false } : type === 'match.started' ? { fieldId: 'f1' } : type === 'score.review.started' ? { reviewerRole: 'official' } : {}) } } as EnvelopeInput);
    }
    expect(stateOf(matchKey)).toBe('posted');
    await core!.saved();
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
const sides = (red: number) => [{ id: 'red', score: red, breakdown: {} }, { id: 'blue', score: 10, breakdown: {} }];
const final = (matchKey: string, red: number) => core!.append({ ...base, type: 'score.final', data: { matchKey, official: true, sides: sides(red) } } as unknown as EnvelopeInput);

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
    await post(1, 2, 3, 4);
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
    expect((await admin.post('/api/core/restart', { restore: true })).status).toBe(200);
    await stop();
    await boot();
    expect(await damage()).toEqual([]);
    expect(['Q1', 'Q2', 'Q3', 'Q4'].map(stateOf)).toEqual(['posted', 'posted', 'posted', 'posted']);
    const aside = readdirSync(join(dir, 'events')).find((n) => n.includes('-before-restore-'))!;
    expect(readFileSync(join(dir, 'events', aside, 'logs', 'openarena%3Ashop-a.ndjson')).toString('base64')).toBe(bytes);
  }, 60_000);

  it('a file that ends early, at a line end or in the middle of a line, is found by the snapshot alone', async () => {
    await post(1, 2);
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
      await core!.log.settled();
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
      rmSync(snapshot(2));
      await boot();
      await stop();
      writeFileSync(logFile(), whole);
      const s = JSON.parse(readFileSync(snapshot(), 'utf8')) as { throughSeq: number };
      writeFileSync(snapshot(), JSON.stringify({ ...s, throughSeq: whole.toString('utf8').trimEnd().split('\n').length }));
    }
  }, 60_000);

  it('is found by a backup alone', async () => {
    await post(1, 2);
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    await stop();
    rmSync(snapshot());
    truncateSync(logFile(), lineOf('match.committed', 'Q2').from);
    await boot();
    expect(await damage()).toMatchObject([{ missingMatches: ['Q2'], backup: { path: backup() } }]);
  }, 60_000);

  it('a correction that is gone leaves an older score, and the desk hears it', async () => {
    await post(1, 2);
    const first = final('Q2', 20);
    core!.append({ ...base, type: 'score.corrected', data: { matchKey: 'Q2', official: true, sides: sides(30), reason: 'Counted again', supersedes: first.id } } as unknown as EnvelopeInput);
    await stop();
    zeroFrom('score.corrected', 'Q2');
    await boot();
    expect(core!.state().scoring.results.Q2?.eventId).toBe(first.id);
    expect(await damage()).toMatchObject([{ missingMatches: ['Q2'] }]);
  }, 60_000);

  it('zeros that nothing else knows about are still damage', async () => {
    await post(1);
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

describe('what the desk is told to do about it', () => {
  const backUp = async () => expect((await admin.post('/api/backup/now')).status).toBe(200);

  it('to restore the backup only until the event has something of its own, and then never again', async () => {
    await post(1, 2, 3);
    await backUp();
    await stop();
    truncateSync(logFile(), lineOf('match.scheduled', 'Q3').from);
    for (let i = 0; i < 2; i += 1) {
      await boot();
      const [d] = await damage();
      expect(d).toMatchObject({ missingMatches: ['Q3'], backup: { path: backup() } });
      expect(d!.onlyLook).toBeUndefined();
      await stop();
    }
    await boot();
    await post(4);
    expect(await damage()).toMatchObject([{ missingMatches: ['Q3'], backup: { path: backup() }, onlyLook: true }]);
    await post(3, 5, 6);
    await backUp();
    await stop();
    await boot();
    expect(await damage()).toMatchObject([{ missingMatches: [], backup: { path: backup() }, onlyLook: true }]);
  }, 60_000);

  it('with two damaged files, to restore one backup: the one of the newer file', async () => {
    await post(1, 2, 3);
    await backUp();
    await stop();
    zeroFrom('match.scheduled', 'Q3');
    await boot();
    await post(3, 4, 5);
    await backUp();
    await stop();
    const bytes = readFileSync(logFile(2));
    bytes.fill(0, bytes.indexOf('"Q5"'));
    writeFileSync(logFile(2), bytes);
    await boot();
    const [first, second, ...more] = await damage();
    expect(more).toEqual([]);
    expect(first).toMatchObject({ missingMatches: [], backup: { path: backup() }, onlyLook: true });
    expect(second).toMatchObject({ missingMatches: ['Q5'], backup: { path: backup(2) } });
    expect(second!.onlyLook).toBeUndefined();
  }, 60_000);

  const damages: Array<[string, () => void]> = [
    ['other data in the middle', () => writeFileSync(logFile(), readFileSync(logFile()).fill(0x41, lineOf('match.posted', 'Q2').from + 20, lineOf('match.posted', 'Q2').from + 532))],
    ['one changed byte', () => writeFileSync(logFile(), readFileSync(logFile()).fill(1, lineOf('match.posted', 'Q2').from + 20, lineOf('match.posted', 'Q2').from + 21))],
    ['zeros over its start', () => writeFileSync(logFile(), readFileSync(logFile()).fill(0, 0, 4096))],
    ['only zeros', () => writeFileSync(logFile(), readFileSync(logFile()).fill(0))],
    ['an empty file', () => writeFileSync(logFile(), '')],
    ['no file', () => rmSync(logFile())],
  ];
  it.each(damages)('names the backup that has the results, at every start (%s)', async (how, spoil) => {
    await post(1, 2, 3);
    await backUp();
    await stop();
    spoil();
    const gone = ['other data in the middle', 'one changed byte'].includes(how) ? ['Q2', 'Q3'] : ['Q1', 'Q2', 'Q3'];
    for (let i = 0; i < 2; i += 1) {
      await boot();
      const [d, ...more] = await damage();
      expect(more).toEqual([]);
      expect(d).toMatchObject({ file: 'openarena%3Ashop-a.ndjson', missingMatches: gone, backup: { path: backup() } });
      expect(d!.onlyLook).toBeUndefined();
      await stop();
      // The backup alone is enough.
      rmSync(snapshot(), { force: true });
    }
  }, 60_000);

  it('never takes the backup of another event with the same key for one of this event', async () => {
    await post(1, 2);
    await backUp();
    await stop();
    rmSync(join(event(), 'logs'), { recursive: true });
    rmSync(join(event(), 'snapshots'), { recursive: true });
    const file = join(event(), 'event.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), wizardCompletedAt: '2026-12-21T12:00:00.000Z' }));
    await boot();
    expect(await damage()).toEqual([]);
    expect(core!.log.stream).toBe('openarena:shop-a');
  }, 60_000);

  it('that the backup folder could not be read, instead of that there is no backup', async () => {
    await post(1, 2);
    await stop();
    writeFileSync(join(dir, 'machine', 'backup.json'), JSON.stringify({ path: join(dir, 'unplugged'), label: 'USB' }));
    truncateSync(logFile(), lineOf('match.posted', 'Q2').from);
    await boot();
    expect(await damage()).toMatchObject([{ missingMatches: ['Q2'], backup: null, backupsUnread: true }]);
    await stop();
    // With no folder chosen and none made yet there is no backup, and it says that.
    rmSync(join(dir, 'machine', 'backup.json'));
    await boot();
    expect((await damage())[0]!.backupsUnread).toBeUndefined();
  }, 60_000);

  it('that a later file is gone too, and what went on after it stays', async () => {
    await post(1, 2);
    await stop();
    truncateSync(logFile(), lineOf('match.posted', 'Q2').from);
    await boot();
    await post(3);
    await stop();
    rmSync(logFile(2));
    await boot();
    expect(core!.log.stream).toBe('openarena:shop-a:3');
    expect(await damage()).toMatchObject([{ file: 'openarena%3Ashop-a.ndjson' }, { file: 'openarena%3Ashop-a%3A2.ndjson', missingMatches: ['Q3'] }]);
    await post(4);
    await stop();
    rmSync(join(event(), 'snapshots'), { recursive: true });
    await boot();
    expect(stateOf('Q4')).toBe('posted');
  }, 60_000);

  it('nothing when an older version went on in the first file: its entries are the newer ones', async () => {
    await post(1, 2);
    await stop();
    truncateSync(logFile(), lineOf('match.posted', 'Q2').from);
    await boot();
    core!.append({ ...base, type: 'match.posted', data: { matchKey: 'Q2' } } as EnvelopeInput);
    final('Q1', 20);
    await stop();
    // Beta 9 knows nothing of the damage, so it goes on in the first file.
    renameSync(logFile(2), join(dir, 'second'));
    rmSync(join(event(), 'snapshots'), { recursive: true });
    await boot();
    expect(core!.log.stream).toBe('openarena:shop-a');
    const newer = final('Q1', 30);
    await post(3);
    await stop();
    renameSync(join(dir, 'second'), logFile(2));
    for (let i = 0; i < 2; i += 1) {
      await boot();
      expect(await damage()).toEqual([]);
      expect(core!.log.stream).toBe('openarena:shop-a:2');
      expect(core!.state().scoring.results.Q1?.eventId).toBe(newer.id);
      expect(['Q1', 'Q2', 'Q3'].map(stateOf)).toEqual(['posted', 'posted', 'posted']);
      await stop();
    }
  }, 60_000);
});

describe('an older version that went on in the first file, and then this one again', () => {
  const press = async (path: string, body: object = {}) => expect((await admin.post(path, { confirm: true, ...(path.endsWith('/clear') ? { id: core!.state().alerts.emergency?.eventId } : {}), ...body })).status).toBe(200);
  const banner = () => core!.state().alerts.emergency?.kind ?? null;
  const team = (number: string, displayName: string) => ({ number, displayName });
  /** This version went on in the second file with `here`, then beta 9 in the first with `older`. */
  const both = async (here: () => Promise<void>, older: () => Promise<void>, clock?: () => Date) => {
    const { length } = readFileSync(logFile());
    await stop();
    truncateSync(logFile(), length);
    await boot();
    expect(core!.log.stream).toBe('openarena:shop-a:2');
    await here();
    await stop();
    // Beta 9 knows nothing of the second file.
    renameSync(logFile(2), join(dir, 'second'));
    rmSync(join(event(), 'snapshots'), { recursive: true });
    await boot(clock);
    await older();
    await stop();
    renameSync(join(dir, 'second'), logFile(2));
  };

  it('the Events home and a repair of teams.json read both files in the order they were written', async () => {
    await press('/api/emergency/raise', { kind: 'evacuate' });
    await both(
      async () => {
        await press('/api/emergency/clear');
        await press('/api/teams/save', { teams: [team('99901', 'Gears old')] });
      },
      async () => {
        await press('/api/emergency/clear');
        await press('/api/emergency/raise', { kind: 'evacuate' });
        await press('/api/teams/save', { teams: [team('99901', 'Gears new'), team('99902', 'Torque')] });
      },
    );
    await boot();
    expect(banner()).toBe('evacuate');
    await stop();
    chmodSync(logFile(2), 0o444);
    try {
      await boot();
      expect((await admin.get('/api/desk')).body.library.home).toBe(true);
      expect(banner()).toBe('evacuate');
      await stop();
    } finally {
      chmodSync(logFile(2), 0o666);
    }
    writeFileSync(join(event(), 'teams.json'), '[');
    await boot();
    expect((await admin.get('/api/desk')).body.teams.map((t: { displayName: string }) => t.displayName)).toEqual(['Gears new', 'Torque']);
  }, 60_000);

  it('what is entered now counts as the newest, also when the clock was ahead in the older version', async () => {
    await both(
      async () => undefined,
      async () => {
        await press('/api/emergency/raise', { kind: 'medical' });
        await press('/api/emergency/clear');
      },
      () => new Date(Date.now() + 3_600_000),
    );
    await boot();
    expect(await damage()).toEqual([]);
    await press('/api/emergency/raise', { kind: 'evacuate' });
    for (let i = 0; i < 2; i += 1) {
      await stop();
      await boot();
      expect(banner()).toBe('evacuate');
      expect(core!.state().meta.stream).toBe('openarena:shop-a:2');
    }
    await press('/api/emergency/clear');
    await stop();
    await boot();
    expect(banner()).toBeNull();
  }, 60_000);
});

describe('a log that lost nothing', () => {
  it('opens as before after a crash in the middle of a line, with a snapshot and backups beside it', async () => {
    await post(1);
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
    await post(1);
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    const usb = join(dir, 'usb');
    cpSync(backup(), usb, { recursive: true });
    await post(2, 3);
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    expect((await admin.post('/api/backup/restore', { path: usb, confirm: true, adminCode: ADMIN })).status).toBe(200);
    expect((await admin.post('/api/core/restart', { restore: true })).status).toBe(200);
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
