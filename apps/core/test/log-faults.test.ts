/**
 * The event log on a disk that fails: short writes, a full disk, a flush that
 * fails, and a file that cannot be cut back. After each one the file ends at
 * the last good entry, or the log refuses to write, and every entry it
 * acknowledged is still there at the next open.
 */

import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProgramRegistry, type EnvelopeInput } from '@openarena/event-log';
import { says, type OpenArenaState } from '@openarena/domain';
import { CoreStartError, startCore } from '../src/core.js';
import { EventFolder, atomicWrite } from '../src/folder.js';
import { EventLog, LogAppendError, LogWriteError, readStreamFile } from '../src/log.js';
import { Snapshotter } from '../src/snapshots.js';
import { Device } from './device.js';

type Write = (fd: number, data: Uint8Array, offset: number, length: number) => number;

const real = vi.hoisted(() => ({ write: null as unknown as Write }));
const fault = vi.hoisted(() => ({
  write: null as null | ((fd: number, data: Uint8Array, offset: number, length: number) => number),
  fsync: null as null | (() => void),
  truncate: null as null | (() => void),
}));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  real.write = fs.writeSync as unknown as Write;
  return {
    ...fs,
    writeSync: (fd: number, data: Uint8Array | string, offset?: number, length?: number) => {
      const bytes = typeof data === 'string' ? Buffer.from(data) : data;
      return (fault.write ?? real.write)(fd, bytes, offset ?? 0, length ?? bytes.length - (offset ?? 0));
    },
    fsyncSync: (fd: number) => (fault.fsync ? fault.fsync() : fs.fsyncSync(fd)),
    truncateSync: (file: string, length: number) => (fault.truncate ? fault.truncate() : fs.truncateSync(file, length)),
    ftruncateSync: (fd: number, length: number) => (fault.truncate ? fault.truncate() : fs.ftruncateSync(fd, length)),
  };
});

const full = () => {
  throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
};
const broken = () => {
  throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
};
/** Writes the first `n` bytes, then the disk is full. */
const fullAfter = (n: number): Write => {
  let left = n;
  return (fd, data, offset, length) => {
    if (left === 0) return full();
    const wrote = real.write(fd, data, offset, Math.min(left, length));
    left -= wrote;
    return wrote;
  };
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-faults-'));
});
afterEach(() => {
  Object.assign(fault, { write: null, fsync: null, truncate: null });
  rmSync(dir, { recursive: true, force: true });
});

const base = { program: 'ftc', eventKey: 'demo-event', source: 'openarena', confidence: 'authoritative' } as const;
const open = () => EventLog.open({ folder: new EventFolder(dir), stream: 'openarena:demo-event', program: 'ftc', eventKey: 'demo-event', writerVersion: 'test', mode: 'demo', fieldMode: null, programs: new ProgramRegistry(['ftc']) });
const note = (section: string): EnvelopeInput => ({ ...base, visibility: 'private', type: 'desk.config.changed', data: { section, byRole: 'admin' } });
const sections = (events: readonly { type: string; data: unknown }[]) => events.filter((e) => e.type === 'desk.config.changed').map((e) => (e.data as { section: string }).section);

/** Every entry the log acknowledged is on disk, in order, with nothing after it. */
function expectWhole(log: EventLog): void {
  const read = readStreamFile(log.file, log.stream);
  expect(read).toMatchObject({ damaged: false, tornTail: false });
  expect(read.events.map((e) => e.id)).toEqual(log.events.map((e) => e.id));
  expect(readFileSync(log.file, 'utf8').endsWith('\n')).toBe(true);
}

describe('the event log on a failing disk', () => {
  it('finishes a short write', () => {
    const log = open();
    fault.write = (fd, data, offset, length) => real.write(fd, data, offset, Math.min(7, length));
    log.append(note('A short write with an accent: é'));
    expectWhole(log);
    log.close();
  });

  it.each([0, 1, 40])('cuts the file back when the disk fills after %i bytes, and keeps every later entry', (n) => {
    const log = open();
    log.append(note('one'));
    fault.write = fullAfter(n);
    expect(() => log.append(note('lost'))).toThrow(LogWriteError);
    expectWhole(log);
    fault.write = null;
    log.append(note('two'));
    log.append(note('three'));
    expectWhole(log);
    log.close();
    const again = open();
    expect(again.stream).toBe('openarena:demo-event');
    expect(sections(again.events)).toEqual(['one', 'two', 'three']);
    again.close();
  });

  it('treats a write that makes no progress as a full disk, not a loop', () => {
    const log = open();
    fault.write = () => 0;
    expect(() => log.append(note('lost'))).toThrow(LogWriteError);
    fault.write = null;
    expectWhole(log);
    log.close();
  });

  it('takes the entry back out when the flush fails, so the next entry never repeats its number', () => {
    const log = open();
    let failures = 1;
    fault.fsync = () => {
      if (failures-- > 0) broken();
    };
    expect(() => log.append(note('lost'))).toThrow(LogWriteError);
    fault.fsync = null;
    expect(log.lastSeq).toBe(1);
    log.append(note('kept'));
    expectWhole(log);
    log.close();
  });

  it('refuses every later entry, in plain words, while the file cannot be cut back', () => {
    const log = open();
    log.append(note('one'));
    fault.write = fullAfter(30);
    fault.truncate = broken;
    expect(() => log.append(note('lost'))).toThrow(says('log.notRepaired'));
    // The disk has room again, but the partial entry is still at the end of the file.
    fault.write = null;
    const size = statSync(log.file).size;
    expect(() => log.append(note('refused'))).toThrow(says('log.notRepaired'));
    expect(() => log.append(note('refused'))).toThrow(LogWriteError);
    expect(statSync(log.file).size).toBe(size);
    expect(sections(log.events)).toEqual(['one']);
    // Once the file can be cut, it is cut first and the log goes on.
    fault.truncate = null;
    log.append(note('two'));
    expectWhole(log);
    log.close();
  });

  it('gives the next start a clean log after a crash with the partial entry still there', () => {
    const log = open();
    log.append(note('one'));
    fault.write = fullAfter(30);
    fault.truncate = broken;
    expect(() => log.append(note('lost'))).toThrow(LogWriteError);
    log.close();
    Object.assign(fault, { write: null, truncate: null });
    const again = open();
    expect(again.tornTailCut).toBe(true);
    expect(again.previousStream).toBeNull();
    expect(sections(again.events)).toEqual(['one']);
    expectWhole(again);
    again.close();
  });

  it('cuts a leftover partial entry on close when it can', () => {
    const log = open();
    fault.write = fullAfter(30);
    fault.truncate = broken;
    expect(() => log.append(note('lost'))).toThrow(LogWriteError);
    fault.truncate = null;
    log.close();
    expectWhole(log);
  });

  it('keeps a whole last entry that lost only its line end, and starts the next one on its own line', () => {
    const log = open();
    log.append(note('one'));
    log.close();
    writeFileSync(log.file, readFileSync(log.file, 'utf8').trimEnd());
    const again = open();
    again.append(note('two'));
    expectWhole(again);
    expect(sections(again.events)).toEqual(['one', 'two']);
    again.close();
  });

  it('names each damaged file and the last good entry in it', () => {
    const log = open();
    log.append(note('one'));
    log.close();
    appendFileSync(log.file, 'not json\n');
    const again = open();
    expect(again.previousStream).toBe('openarena:demo-event');
    expect(again.damaged).toEqual([{ file: 'openarena%3Ademo-event.ndjson', lastGoodSeq: 2, lastGoodAt: log.events[1]!.at }]);
    again.close();
  });
});

describe('atomicWrite on a failing disk', () => {
  it('finishes a short write', () => {
    fault.write = (fd, data, offset, length) => real.write(fd, data, offset, Math.min(3, length));
    atomicWrite(join(dir, 'a.json'), '{"long":"enough"}');
    expect(readFileSync(join(dir, 'a.json'), 'utf8')).toBe('{"long":"enough"}');
  });

  it('keeps the old file and leaves no temporary file behind', () => {
    atomicWrite(join(dir, 'a.json'), 'old');
    fault.write = fullAfter(2);
    expect(() => atomicWrite(join(dir, 'a.json'), 'new content')).toThrow(/ENOSPC/);
    expect(readdirSync(dir)).toEqual(['a.json']);
    expect(readFileSync(join(dir, 'a.json'), 'utf8')).toBe('old');
  });
});

describe('the core on a failing disk', () => {
  const config = () => ({ dataDir: join(dir, 'data'), settingsDir: join(dir, 'machine'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'demo-event', program: 'ftc', version: 'test', lan: false as const });
  const health = async (port: number) => ((await (await fetch(`http://127.0.0.1:${port}/api/desk`)).json()) as { health: Record<string, unknown> }).health;

  it('says the log is not writing, then writing again, and loses nothing it acknowledged', async () => {
    let core = await startCore(config());
    core.append(note('one'));
    fault.write = fullAfter(20);
    expect(() => core.append(note('lost'))).toThrow(says('log.writeFailed'));
    fault.write = null;
    expect((await health(core.port)).logOk).toBe(false);
    core.append(note('two'));
    expect((await health(core.port)).logOk).toBe(true);
    await core.close();
    core = await startCore(config());
    expect(sections(core.log.events)).toEqual(['one', 'two']);
    expect((await health(core.port)).logDamage).toEqual([]);
    await core.close();
  });

  it('shows a damaged log on the desk at every start', async () => {
    let core = await startCore(config());
    core.append(note('one'));
    const file = core.log.file;
    await core.close();
    appendFileSync(file, 'not json\n');
    for (let i = 0; i < 2; i += 1) {
      core = await startCore(config());
      expect((await health(core.port)).logDamage).toMatchObject([{ file: 'openarena%3Ademo-event.ndjson' }]);
      await core.close();
    }
  });

  it('never fails an action over a snapshot, warns, and waits before it tries again', async () => {
    let at = Date.parse('2027-01-16T10:00:00Z');
    // A folder where the snapshot file goes: every snapshot write fails and the log still works.
    const blocked = join(dir, 'data', 'snapshots', 'openarena%3Ademo-event.json');
    mkdirSync(blocked, { recursive: true });
    const core = await startCore(config(), { now: () => new Date(at) });
    core.append(note('one'));
    expect(core.state().meta.lastSeq).toBe(core.log.lastSeq);
    expect(await health(core.port)).toMatchObject({ logOk: true, snapshotOk: false });
    expect(readdirSync(join(dir, 'data', 'snapshots'))).toEqual(['openarena%3Ademo-event.json']);
    rmSync(blocked, { recursive: true });
    core.append(note('two'));
    expect(readdirSync(join(dir, 'data', 'snapshots'))).toEqual([]);
    at += 61_000;
    core.append(note('three'));
    expect((await health(core.port)).snapshotOk).toBe(true);
    expect(statSync(blocked).isFile()).toBe(true);
    await core.close();
  });

  it('writes the snapshot again soon after a failure, though the clock was set back', () => {
    let at = Date.parse('2027-01-16T10:00:00Z');
    const folder = new EventFolder(dir);
    folder.ensure();
    const snap = new Snapshotter(folder, 'test', () => at);
    const state = (lastSeq: number) => ({ meta: { stream: 'openarena:demo-event', lastSeq } }) as unknown as OpenArenaState;
    fault.write = full;
    expect(snap.maybeWrite(state(1))).toBe(false);
    expect(snap.ok).toBe(false);
    fault.write = null;
    at -= 3_600_000;
    expect(snap.maybeWrite(state(2))).toBe(true);
    expect(snap.ok).toBe(true);
  });

  it('still answers a backup that worked when its log line cannot be written', async () => {
    const core = await startCore(config(), { defaultBackupDir: join(dir, 'backups') });
    fault.write = (fd, data, offset, length) => (Buffer.from(data).includes('desk.backup.written') ? full() : real.write(fd, data, offset, length));
    const r = await fetch(`http://127.0.0.1:${core.port}/api/backup/now`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(r.status).toBe(200);
    fault.write = null;
    await core.close();
  });

  it('says a desk action was not recorded, and that a setup save was kept but not logged', async () => {
    const core = await startCore(config());
    const desk = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await desk.post('/api/wizard/admin-code', { code: 'lf-admin-5t9', confirm: 'lf-admin-5t9' })).status).toBe(200);
    expect((await desk.post('/api/event/settings', { settings: { programId: 'ftc' } })).status).toBe(200);
    const raise = { kind: 'evacuate', confirm: true };
    fault.write = (fd, data, offset, length) => (/"type":"(emergency|desk)\./.test(Buffer.from(data).toString()) ? full() : real.write(fd, data, offset, length));
    for (const r of [await desk.post('/api/emergency/raise', raise), await desk.post('/api/status-card', { kind: 'lunch' })]) {
      expect(r.status).toBe(500);
      expect(r.body).toEqual({ ok: false, says: says('log.writeFailed') });
    }
    expect(core.state().alerts.emergency).toBeNull();
    const teams = await desk.post('/api/teams/save', { teams: [{ number: '99901', displayName: 'Gear Grinders' }] });
    expect(teams.status).toBe(500);
    expect(teams.body.says).toBe('The change is saved, but OpenArena could not add it to the event log. Free disk space or check the drive, then save it again.');
    expect((await desk.get('/api/desk')).body.teams).toHaveLength(1);
    fault.write = null;
    expect((await desk.post('/api/emergency/raise', raise)).status).toBe(200);
    await core.close();
  });

  it('closes on a full disk', async () => {
    const core = await startCore(config());
    fault.write = full;
    await core.close();
    fault.write = null;
    expect(() => core.append(note('late'))).toThrow(LogAppendError);
  });

  it('says the folder cannot be written when the log cannot open', async () => {
    fault.write = (fd, data, offset, length) => (Buffer.from(data).includes('log.opened') ? full() : real.write(fd, data, offset, length));
    await expect(startCore(config())).rejects.toThrow(CoreStartError);
  });
});
