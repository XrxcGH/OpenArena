/**
 * Results that a log lost and that nothing warned of any more: an older version, or a start without the backup drive,
 * went on after the cut. The desk hears it until the results are back or a person says that they are lost, and a start
 * asks first. Real cores.
 */

import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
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
const boot = async () => (core = await openCore({ dataDir: join(dir, 'unused'), settingsDir: join(dir, 'machine'), eventsDir: join(dir, 'events'), pinned: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'unconfigured', program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true, requestRestart: () => undefined }));
const stop = async () => {
  await core?.close(undefined, { operator: true });
  core = null;
};
const event = () => join(dir, 'events', 'default');
const logFile = () => join(event(), 'logs', `${encodeURIComponent(`openarena:${KEY}`)}.ndjson`);
const backup = () => join(dir, 'backups', `openarena-backup-${KEY}`);
const health = async () => (await admin.get('/api/desk')).body.health as { logDamage: LogDamage[]; backupsUnread: boolean };
const damage = async () => {
  await core!.saved();
  return (await health()).logDamage;
};
const backUp = async () => expect((await admin.post('/api/backup/now')).status).toBe(200);
const start = async (n: number) => {
  const r = await admin.post('/api/match/start', { matchKey: `Q${n}` });
  return { status: r.status, body: r.body as { code?: string; says?: string } };
};
const schedule = (n: number) => core!.append({ ...base, type: 'match.scheduled', data: { matchKey: `Q${n}`, level: 'qualification', number: n, fieldId: 'f1', scheduledStart: '2027-01-16T09:00:00.000-06:00', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99903'] }] } } as EnvelopeInput);
function post(...numbers: number[]): void {
  for (const n of numbers) {
    schedule(n);
    for (const [type, more] of Object.entries({ 'match.loaded': { fieldId: 'f1', sides: [], isReplay: false }, 'match.started': { fieldId: 'f1' }, 'match.ended': {}, 'score.review.started': { reviewerRole: 'official' }, 'match.committed': {}, 'match.posted': {} })) {
      core!.append({ ...base, type, data: { matchKey: `Q${n}`, ...more } } as EnvelopeInput);
    }
  }
}
/** Takes the end of the log away from the schedule entry of a match on. */
const cutAt = (matchKey: string) => {
  const lines = readFileSync(logFile(), 'utf8').split('\n');
  const at = lines.findIndex((l) => l.includes('"type":"match.scheduled"') && l.includes(`"${matchKey}"`));
  truncateSync(logFile(), Buffer.byteLength(lines.slice(0, at).join('\n')) + 1);
};
/** A start that knows of no backup and no snapshot, as beta 9 is: it goes on in the cut file without a word. */
const olderVersion = async (then: () => void = () => undefined) => {
  renameSync(join(dir, 'backups'), join(dir, 'away'));
  rmSync(join(event(), 'snapshots'), { recursive: true, force: true });
  await boot();
  expect(await damage()).toEqual([]);
  then();
  await stop();
  rmSync(join(dir, 'backups'), { recursive: true, force: true });
  renameSync(join(dir, 'away'), join(dir, 'backups'));
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-loss-'));
  mkdirSync(event(), { recursive: true });
  writeFileSync(join(event(), 'event.json'), JSON.stringify({ ...blankEvent(), eventKey: KEY, name: 'Shop A', shortName: 'A', startDate: '2027-01-16', endDate: '2027-01-16', timeZone: 'America/Chicago', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', fieldSystemMode: 'allInOne', wizardCompletedAt: '2026-12-20T12:00:00.000Z' }));
  await boot();
  admin = new Device(() => `http://127.0.0.1:${core!.port}`);
  expect((await admin.post('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN })).status).toBe(200);
  post(1, 2, 3, 4);
  await backUp();
  await stop();
});
afterEach(async () => {
  await stop();
  rmSync(dir, { recursive: true, force: true });
});

it('say that a restore takes out what staff changed in the team list since the backup', async () => {
  cutAt('Q3');
  for (const setupChanged of [undefined, true]) {
    await boot();
    const [d] = await damage();
    expect(d).toMatchObject({ missingMatches: ['Q3', 'Q4'], backup: { path: backup() } });
    expect(d!.onlyLook).toBeUndefined();
    expect(d!.setupChanged).toBe(setupChanged);
    if (!setupChanged) expect((await admin.post('/api/teams/import', { csv: 'number,displayName\n99950,Late Team\n' })).status).toBe(200);
    await stop();
  }
}, 60_000);

describe('results that an older version left behind', () => {
  it('are named at every start, with the backup that has them, until they are entered again', async () => {
    cutAt('Q3');
    await olderVersion();
    for (let i = 0; i < 2; i += 1) {
      await boot();
      const [d, ...more] = await damage();
      expect(more).toEqual([]);
      expect(d).toMatchObject({ parted: true, missingMatches: ['Q3', 'Q4'], backup: { path: backup() } });
      expect(d!.onlyLook).toBeUndefined();
      expect(core!.log.stream).toBe(`openarena:${KEY}`);
      // The backup that has them is never written over.
      await backUp();
      await stop();
    }
    await boot();
    post(3);
    expect(await damage()).toMatchObject([{ missingMatches: ['Q4'], onlyLook: true }]);
    post(4);
    expect(await damage()).toEqual([]);
  }, 60_000);

  it('are named also when it played a match since, and then only to enter them again', async () => {
    cutAt('Q3');
    await olderVersion(() => post(5));
    await boot();
    expect(await damage()).toMatchObject([{ parted: true, missingMatches: ['Q3', 'Q4'], onlyLook: true }]);
  }, 60_000);

  it('are not called missing after a person restored an older backup', async () => {
    const usb = join(dir, 'usb');
    cpSync(backup(), usb, { recursive: true });
    await boot();
    post(5, 6);
    await backUp();
    expect((await admin.post('/api/backup/restore', { path: usb, confirm: true, adminCode: ADMIN })).status).toBe(200);
    expect((await admin.post('/api/core/restart', { restore: true })).status).toBe(200);
    await stop();
    await boot();
    post(7);
    await stop();
    await boot();
    expect(core!.state().matches.byKey.Q5).toBeUndefined();
    expect(await damage()).toEqual([]);
  }, 60_000);
});

describe('a start without the backup drive', () => {
  it('says that nothing was compared, and compares as soon as a backup works again', async () => {
    cutAt('Q3');
    rmSync(join(event(), 'snapshots'), { recursive: true, force: true });
    const usb = join(dir, 'usb');
    writeFileSync(join(dir, 'machine', 'backup.json'), JSON.stringify({ path: usb, label: 'USB' }));
    await boot();
    expect(await health()).toMatchObject({ logDamage: [], backupsUnread: true });
    renameSync(join(dir, 'backups'), usb);
    await backUp();
    await expect.poll(async () => (await health()).backupsUnread).toBe(false);
    expect(await damage()).toMatchObject([{ parted: true, missingMatches: ['Q3', 'Q4'], backup: { path: join(usb, `openarena-backup-${KEY}`) } }]);
  }, 60_000);
});

describe('the start of the next match', () => {
  it('names the lost results and the backup, and asks once', async () => {
    // The schedule is older than the loss, as at a real event.
    await boot();
    schedule(5);
    post(7);
    await backUp();
    await stop();
    cutAt('Q7');
    await boot();
    core!.append({ ...base, type: 'match.loaded', data: { matchKey: 'Q5', fieldId: 'f1', sides: [], isReplay: false } } as EnvelopeInput);
    const asked = await start(5);
    expect(asked).toMatchObject({ status: 409, body: { code: 'lostResults' } });
    expect(asked.body.says).toContain('The event log lost results: Q7. A backup still has them.');
    expect(core!.state().matches.byKey.Q5?.state).toBe('loaded');
    expect((await admin.post('/api/log/loss', { action: 'goOn' })).status).toBe(200);
    expect(await damage()).toMatchObject([{ missingMatches: ['Q7'], goOn: true }]);
    expect((await start(5)).body.code).not.toBe('lostResults');
    // It still warns, also after a restart, until a person says that they are lost.
    await stop();
    await boot();
    const [d] = await damage();
    expect(d).toMatchObject({ missingMatches: ['Q7'], goOn: true });
    expect(d!.confirmedLost).toBeUndefined();
    const [q] = (await admin.get('/api/agree')).body.questions;
    expect((await admin.post('/api/agree/yes', { kind: q.kind, id: q.id, who: 'eventLead', adminCode: ADMIN })).status).toBe(200);
    expect((await damage())[0]!.confirmedLost).toBeUndefined();
    expect((await admin.post('/api/crew/pin', { pin: '64813', confirm: '64813', code: ADMIN })).status).toBe(200);
    expect((await admin.post('/api/agree/yes', { kind: q.kind, id: q.id, who: 'headReferee', pin: '64813' })).status).toBe(200);
    await stop();
    await boot();
    expect(await damage()).toMatchObject([{ confirmedLost: true }]);
  }, 60_000);

  it('takes no other choice', async () => {
    await boot();
    expect((await admin.post('/api/log/loss', { action: 'forget' })).status).toBe(400);
  });
});
