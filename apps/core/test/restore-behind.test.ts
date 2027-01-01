// A restore from a backup that is behind the open event, with real cores: the question, the Events list, opening, and deleting.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { blankEvent, type BackupCompare, type EventSummary } from '@openarena/domain';
import type { EnvelopeInput } from '@openarena/event-log';
import type { CoreConfig } from '../src/config.js';
import { startCore, type RunningCore } from '../src/core.js';
import { LIBRARY_SAYS, resolveEventFolder } from '../src/desk/library.js';
import { compareBackup } from '../src/log-compare.js';
import { Device } from './device.js';

const ADMIN = 'Kestrel-Harbor-42';
const KEY = 'shop-practice-a';

let dir: string;
let root: string;
let core: RunningCore;
let admin: Device;
/** What each start said about a restore: its backup before the copy, null after it. */
let restoring: Array<string | null>;

const config = (over: Partial<CoreConfig> = {}): CoreConfig => ({
  dataDir: join(dir, 'unused'),
  settingsDir: join(dir, 'machine'),
  eventsDir: root,
  pinned: false,
  surfacesDir: null,
  uiDir: null,
  host: '127.0.0.1',
  port: 0,
  eventKey: 'unconfigured',
  program: 'ftc',
  version: 'test',
  lan: false,
  ...over,
});

async function boot(): Promise<void> {
  const cfg = config();
  const opened = resolveEventFolder(cfg);
  core = await startCore({ ...cfg, dataDir: opened.dataDir, eventKey: opened.eventKey }, { library: opened.library, home: opened.home, currentId: opened.currentId, robotManualLoop: true, requestRestart: () => undefined, restoring: (from) => void restoring.push(from) });
}

async function restart(): Promise<void> {
  await core.close(undefined, { operator: true });
  await boot();
}

const base = { program: 'ftc', eventKey: KEY, source: 'openarena', confidence: 'authoritative', visibility: 'public' } as const;
async function score(...numbers: number[]): Promise<void> {
  for (const n of numbers) {
    core.append({ ...base, type: 'match.scheduled', data: { matchKey: `Q${n}`, level: 'qualification', number: n, fieldId: 'f1', scheduledStart: '2027-01-16T09:00:00.000-06:00', sides: [{ id: 'red', teams: ['99901', '99902'] }, { id: 'blue', teams: ['99903', '99904'] }] } } as EnvelopeInput);
    core.append({ ...base, type: 'match.committed', data: { matchKey: `Q${n}` } } as EnvelopeInput);
  }
  await core.saved();
}

const list = async (): Promise<EventSummary[]> => (await admin.get('/api/events')).body.events;
const backupDir = () => join(dir, 'backups', `openarena-backup-${KEY}`);
const check = async () => (await admin.post('/api/backup/restore/check', { path: backupDir() })).body as { compare: BackupCompare; keptIn: string | null };

/** Restores the backup into the open event, the way the Reports page does. */
async function restore(path = backupDir()): Promise<void> {
  expect((await admin.post('/api/backup/restore', { path, confirm: true, adminCode: ADMIN })).status).toBe(200);
  expect((await admin.post('/api/core/restart', { restore: true })).status).toBe(200);
  await restart();
  expect(core.log.events.map((e) => e.type)).toContain('desk.backup.restored');
  expect(restoring).toEqual([basename(path), null]);
  restoring = [];
}

beforeEach(async () => {
  restoring = [];
  dir = mkdtempSync(join(tmpdir(), 'openarena-behind-'));
  root = join(dir, 'events');
  mkdirSync(join(root, 'default'), { recursive: true });
  writeFileSync(join(root, 'default', 'event.json'), JSON.stringify({ ...blankEvent(), eventKey: KEY, name: 'Shop practice A', shortName: 'Practice A', startDate: '2027-01-16', endDate: '2027-01-16', timeZone: 'America/Chicago', hostKind: 'groundworkInHouse', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', fieldSystemMode: 'allInOne', wizardCompletedAt: '2026-12-20T12:00:00.000Z' }));
  await boot();
  admin = new Device(() => `http://127.0.0.1:${core.port}`);
  expect((await admin.post('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN })).status).toBe(200);
});

afterEach(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

it('says the last backup is old only when there is one', async () => {
  const backup = async () => (await admin.get('/api/backup')).body;
  expect(await backup()).toMatchObject({ target: { isDefault: true }, lastGoodBackup: null, says: null });
});

describe('a backup that lacks its setup files', () => {
  it('is named in the check, and the restored event has its settings and teams from the log', async () => {
    expect((await admin.post('/api/teams/save', { teams: ['99901', '99902'].map((number) => ({ number, displayName: `Fixture ${number}` })) })).status).toBe(200);
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    for (const f of ['event.json', 'teams.json']) rmSync(join(backupDir(), f));
    const r = (await admin.post('/api/backup/restore/check', { path: backupDir() })).body;
    expect(r.missing).toEqual([{ file: 'event.json', inLog: true }, { file: 'teams.json', inLog: true }]);
    await restore();
    const desk = (await admin.get('/api/desk')).body;
    expect(desk.event).toMatchObject({ eventKey: KEY });
    expect(desk.teams.map((t: { number: string }) => t.number)).toEqual(['99901', '99902']);
  });
});

describe('a restore from a backup that is behind the open event', () => {
  it('says what will be missing, keeps the newer results on their own row, and never deletes them with the event', async () => {
    await score(1);
    expect((await admin.post('/api/backup/now', {})).status).toBe(200);
    // Equal, but for what OpenArena logs about the backup itself: no alarm.
    expect(await check()).toMatchObject({ keptIn: null, compare: { behind: false, backupScored: 1, eventScored: 1, missingMatches: [], missingSince: null } });
    await score(2, 3, 4);
    expect((await check()).compare).toEqual({ behind: true, backupScored: 1, eventScored: 4, missingMatches: ['Q2', 'Q3', 'Q4'], missingSince: expect.any(String) });
    // Staged, and then another match is scored before the restart.
    expect((await admin.post('/api/backup/restore', { path: backupDir(), confirm: true, adminCode: ADMIN })).status).toBe(200);
    await score(5);
    expect((await admin.get('/api/backup')).body.staged.compare).toMatchObject({ behind: true, eventScored: 5, missingMatches: ['Q2', 'Q3', 'Q4', 'Q5'] });
    expect((await admin.post('/api/core/restart', { restore: true })).status).toBe(200);
    await restart();

    const rows = await list();
    expect(rows.map((e) => [e.id === 'default', e.matchesScored, e.movedAside ?? false, e.keyClash, e.restoreCopies])).toEqual([
      [true, 1, false, false, 0],
      [false, 5, true, false, 0],
    ]);
    const aside = rows[1]!;
    expect(Date.parse(aside.keptAt!)).toBeGreaterThan(Date.now() - 60_000);

    // It opens like any event, with its own results, and the other one stays as it is.
    expect((await admin.post('/api/events/open', { id: aside.id })).status).toBe(200);
    const eventLog = () => readFileSync(join(root, 'default', 'logs', `openarena%3A${KEY}.ndjson`), 'utf8');
    await core.close();
    const before = eventLog();
    await boot();
    expect(core.log.events.filter((e) => e.type === 'match.committed')).toHaveLength(5);
    await score(6);
    // Its backup goes beside the one of the restored event, and never over it.
    expect((await admin.post('/api/backup/now', {})).status).toBe(200);
    expect(eventLog()).toBe(before);
    expect(readdirSync(join(dir, 'backups')).sort()).toEqual([`openarena-backup-${KEY}`, `openarena-backup-${KEY}-2`]);

    // The restored event goes. The newer results stay, and the box names the backup of each.
    const details = async (id: string) => (await admin.get(`/api/events/details?id=${id}`)).body.details;
    // Both backups have all of it, so the box names the one with more results.
    expect(await details('default')).toMatchObject({ matchesScored: 1, backup: { path: `${backupDir()}-2`, compare: { behind: false, backupScored: 6, eventScored: 1 } } });
    expect((await admin.post('/api/events/delete', { id: 'default', confirm: true, adminCode: ADMIN })).body).toMatchObject({ ok: true, cleared: true });
    expect(existsSync(join(root, 'default'))).toBe(false);
    expect((await list()).map((e) => [e.id, e.current, e.matchesScored])).toEqual([[aside.id, true, 6]]);
    expect((await admin.post('/api/events/close', {})).status).toBe(200);
    await restart();
    expect(await details(aside.id)).toMatchObject({ matchesScored: 6, backup: { path: `${backupDir()}-2`, compare: { behind: false, backupScored: 6 } } });
  }, 60_000);

  it('says that a backup with the same event key is from a different event', async () => {
    await score(1);
    expect((await admin.post('/api/backup/now', {})).status).toBe(200);
    const other = join(dir, 'backups', 'other');
    cpSync(backupDir(), other, { recursive: true });
    const ask = async () => (await admin.post('/api/backup/restore/check', { path: other })).body.otherEvent;
    expect(await ask()).toBeNull();
    for (const f of readdirSync(join(other, 'logs'))) {
      const line = { id: 'X1', type: 'match.committed', at: '2027-01-16T11:00:00.000Z', data: { matchKey: 'qm1' } };
      writeFileSync(join(other, 'logs', f), `${JSON.stringify(line)}\n`);
    }
    expect(await ask()).toBe('This backup is from a different event that uses the same event key.');
  });

  it('several restores in a row keep every folder that has results of its own', async () => {
    await score(1);
    await admin.post('/api/backup/now', {});
    // A copy no later backup writes over.
    const usb = join(dir, 'usb');
    mkdirSync(join(usb, 'logs'), { recursive: true });
    for (const f of ['event.json', 'backup.json', join('logs', `openarena%3A${KEY}.ndjson`)]) writeFileSync(join(usb, f), readFileSync(join(backupDir(), f)));
    await score(2, 3);
    await restore(usb);
    await score(4);
    await restore(usb);
    // Nothing was entered after this one, so it adds no row.
    await restore(usb);
    const rows = await list();
    expect(rows.map((e) => e.matchesScored).sort()).toEqual([1, 2, 3]);
    expect(rows.find((e) => e.current)).toMatchObject({ id: 'default', matchesScored: 1, restoreCopies: 1 });
  }, 60_000);

  it('marks a kept copy only while the event it is a copy of is there, and nothing was restored into it', async () => {
    const keptCopy = async () => (await admin.get('/api/desk')).body.library.keptCopy;
    await score(1);
    await admin.post('/api/backup/now', {});
    const usb = join(dir, 'usb');
    mkdirSync(join(usb, 'logs'), { recursive: true });
    for (const f of ['event.json', 'backup.json', join('logs', `openarena%3A${KEY}.ndjson`)]) writeFileSync(join(usb, f), readFileSync(join(backupDir(), f)));
    await score(2);
    await restore(usb);
    const aside = (await list()).find((e) => e.movedAside)!;
    expect(await keptCopy()).toBeNull();
    expect((await admin.post('/api/events/open', { id: aside.id })).status).toBe(200);
    await restart();
    expect(await keptCopy()).toEqual({ at: aside.keptAt });
    // A restore makes it the event staff work on.
    await restore(usb);
    expect(await keptCopy()).toBeNull();
  }, 60_000);

  it('does not mark a kept copy once the other folder is gone', async () => {
    const keptCopy = async () => (await admin.get('/api/desk')).body.library.keptCopy;
    await score(1);
    await admin.post('/api/backup/now', {});
    await score(2);
    await restore();
    const aside = (await list()).find((e) => e.movedAside)!;
    expect((await admin.post('/api/events/open', { id: aside.id })).status).toBe(200);
    await restart();
    expect(await keptCopy()).toEqual({ at: aside.keptAt });
    expect((await admin.post('/api/events/delete', { id: 'default', confirm: true, adminCode: ADMIN })).body).toMatchObject({ ok: true });
    expect(await keptCopy()).toBeNull();
    await restart();
    expect(await keptCopy()).toBeNull();
  }, 60_000);

  it('is refused while another OpenArena has the other folder of the same event open', async () => {
    await score(1);
    await admin.post('/api/backup/now', {});
    await score(2);
    await restore();
    const aside = (await list()).find((e) => e.movedAside)!;
    expect((await admin.post('/api/events/close', {})).status).toBe(200);
    await restart();
    const other = await startCore(config({ dataDir: aside.path, settingsDir: join(dir, 'machine-2'), pinned: true }));
    try {
      expect((await admin.post('/api/events/open', { id: 'default' })).body).toMatchObject({ ok: false, says: LIBRARY_SAYS.inUse });
      expect((await admin.post('/api/events/delete', { id: aside.id, confirm: true, adminCode: ADMIN })).body).toMatchObject({ ok: false, says: LIBRARY_SAYS.inUse });
    } finally {
      await other.close();
    }
    expect((await admin.post('/api/events/open', { id: 'default' })).status).toBe(200);
  }, 60_000);
});

describe('comparing a backup with the event', () => {
  type Line = { id: string; type: string; at?: string; data?: object };
  const folder = (name: string, lines: Line[], tail = ''): string => {
    const d = join(dir, name);
    mkdirSync(join(d, 'logs'), { recursive: true });
    writeFileSync(join(d, 'logs', 'openarena%3Ax.ndjson'), lines.map((l) => `${JSON.stringify(l)}\n`).join('') + tail);
    return d;
  };
  const opened = (id = 'A'): Line => ({ id, type: 'log.opened' });
  const q = (n: number, from = 'A'): Line => ({ id: `${from}${n}`, type: 'match.committed', at: `2027-01-16T1${n}:00:00.000Z`, data: { matchKey: `Q${n}` } });

  it('raises no alarm when the backup has more, or when the open event was only set up to restore into', () => {
    expect(compareBackup(folder('e1', [opened(), q(1)]), folder('b1', [opened(), q(1), q(2)]))).toMatchObject({ behind: false, backupScored: 2, eventScored: 1 });
    expect(compareBackup(folder('e2', [opened('N'), { id: 'N2', type: 'desk.event.set', at: '2027-01-16T09:00:00.000Z', data: {} }]), folder('b2', [opened(), q(1)]))).toMatchObject({ behind: false, backupScored: 1, eventScored: 0 });
  });

  it('sees a backup of the same length with other results, and a change with no new score', () => {
    expect(compareBackup(folder('e3', [opened(), q(1), q(2)]), folder('b3', [opened(), q(1), q(3, 'B')]))).toEqual({ behind: true, backupScored: 2, eventScored: 2, missingMatches: ['Q2'], missingSince: '2027-01-16T12:00:00.000Z' });
    const fixed = { id: 'c', type: 'score.corrected', at: '2027-01-16T15:00:00.000Z', data: { matchKey: 'Q1' } };
    expect(compareBackup(folder('e4', [opened(), q(1), fixed]), folder('b4', [opened(), q(1)]))).toEqual({ behind: true, backupScored: 1, eventScored: 1, missingMatches: [], missingSince: fixed.at });
  });

  it('counts no practice match as scored', () => {
    const practice: Line = { id: 'A5', type: 'match.committed', at: '2027-01-16T15:00:00.000Z', data: { matchKey: 'pm1' } };
    expect(compareBackup(folder('e8', [opened(), q(1), practice]), folder('b8', [opened(), q(1)]))).toMatchObject({ behind: true, backupScored: 1, eventScored: 1, missingMatches: [], missingSince: practice.at });
  });

  it('sees a backup that stopped part way: the whole log, with an older team list', () => {
    const [event, backup] = [folder('e7', [opened(), q(1)]), folder('b7', [opened(), q(1)])];
    writeFileSync(join(event, 'teams.json'), '[{"number":"99901"}]');
    writeFileSync(join(backup, 'teams.json'), '[]');
    expect(compareBackup(event, backup)).toMatchObject({ behind: true, backupScored: 1, eventScored: 1, missingMatches: [], missingSince: null });
    writeFileSync(join(backup, 'teams.json'), '[{"number":"99901"}]');
    expect(compareBackup(event, backup)).toMatchObject({ behind: false });
  });

  it('never says a count it could not read', () => {
    expect(compareBackup(folder('e5', [opened(), q(1)], 'x\n'), folder('b5', [opened(), q(1)]))).toMatchObject({ behind: true, backupScored: 1, eventScored: null });
    expect(compareBackup(folder('e6', [opened(), q(1)]), folder('b6', [opened(), q(1)], '\0\0\0\n'))).toMatchObject({ behind: false, backupScored: null, eventScored: 1 });
  });
});
