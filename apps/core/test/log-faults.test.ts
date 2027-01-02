/**
 * The event log on a disk that fails: short writes, a full disk, a flush that
 * fails, and a file that cannot be cut back. After each one the file ends at
 * the last good entry, or the log refuses to write, and every entry it
 * acknowledged is still there at the next open.
 */

import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProgramRegistry, type EnvelopeInput } from '@openarena/event-log';
import { says, type OpenArenaState } from '@openarena/domain';
import { matchLengthSec } from '@openarena/schemas';
import { BACKUP_EVERY_MS } from '../src/allinone/backup.js';
import { CoreStartError, startCore } from '../src/core.js';
import { EventFolder, atomicWrite } from '../src/folder.js';
import { EventLog, LogAppendError, LogWriteError, checkLogWritesLater, readStreamFile } from '../src/log.js';
import { Snapshotter } from '../src/snapshots.js';
import { replay, stateDigestInput } from '../src/state/reduce.js';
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
  const { laterToo } = await import('./disk.js');
  return laterToo(fs, {
    writeSync: (fd: number, data: Uint8Array | string, offset?: number, length?: number) => {
      const bytes = typeof data === 'string' ? Buffer.from(data) : data;
      return (fault.write ?? real.write)(fd, bytes, offset ?? 0, length ?? bytes.length - (offset ?? 0));
    },
    fsyncSync: (fd: number) => (fault.fsync ? fault.fsync() : fs.fsyncSync(fd)),
    truncateSync: (file: string, length: number) => (fault.truncate ? fault.truncate() : fs.truncateSync(file, length)),
    ftruncateSync: (fd: number, length: number) => (fault.truncate ? fault.truncate() : fs.ftruncateSync(fd, length)),
  });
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

  it('reads a last line a crash cut off as one, also when the check of the disk was cut off after it', async () => {
    const log = open();
    log.append(note('one'));
    log.close();
    appendFileSync(log.file, '{"schemaVersion":0,"stream":"openar');
    // A kill between the write of the check and the cut leaves what the check wrote.
    fault.truncate = broken;
    await expect(checkLogWritesLater(new EventFolder(dir), 'openarena:demo-event', true)).rejects.toThrow();
    fault.truncate = null;
    const again = open();
    expect(again.damaged).toEqual([]);
    expect(again.stream).toBe('openarena:demo-event');
    again.append(note('two'));
    expectWhole(again);
    expect(sections(again.events)).toEqual(['one', 'two']);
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

  it('a post in the file that follows a damaged one is newer than every post before it', () => {
    const add = (log: EventLog, type: string, matchKey: string, data: object = {}) => log.append({ program: 'ftc', eventKey: 'demo-event', source: 'openarena', confidence: 'authoritative', visibility: 'public', type, matchKey, data: { matchKey, ...data } } as unknown as EnvelopeInput);
    const play = (log: EventLog, number: number) => {
      const matchKey = `qm${number}`;
      const sides = [{ id: 'red', teams: ['99901', '99902'] }, { id: 'blue', teams: ['99903', '99904'] }];
      add(log, 'match.scheduled', matchKey, { level: 'qualification', number, fieldId: '1', scheduledStart: '2027-02-06T09:00:00.000-08:00', sides });
      add(log, 'match.loaded', matchKey, { fieldId: '1', sides, isReplay: false });
      add(log, 'match.started', matchKey, { fieldId: '1' });
      add(log, 'match.ended', matchKey);
      add(log, 'score.review.started', matchKey, { reviewerRole: 'official' });
      add(log, 'match.committed', matchKey);
      add(log, 'match.posted', matchKey);
    };
    const log = open();
    for (let i = 0; i < 20; i += 1) log.append(note('one'));
    play(log, 1);
    log.close();
    appendFileSync(log.file, 'not json\n');
    const again = open();
    play(again, 2);
    const { qm1, qm2 } = replay([...again.previous, ...again.events]).matches.byKey;
    expect([qm1!.state, qm2!.state]).toEqual(['posted', 'posted']);
    expect(qm2!.postedSeq!).toBeGreaterThan(qm1!.postedSeq!);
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
    await core.saved();
    fault.write = fullAfter(20);
    core.append(note('lost'));
    await expect(core.saved()).rejects.toThrow(says('log.writeFailed'));
    fault.write = null;
    expect((await health(core.port)).logOk).toBe(false);
    core.append(note('two'));
    await core.saved();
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
    await core.saved();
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
    await core.saved();
    expect(core.state().meta.lastSeq).toBe(core.log.lastSeq);
    await vi.waitFor(async () => expect(await health(core.port)).toMatchObject({ logOk: true, snapshotOk: false }), { timeout: 10_000 });
    expect(readdirSync(join(dir, 'data', 'snapshots'))).toEqual(['openarena%3Ademo-event.json']);
    rmSync(blocked, { recursive: true });
    core.append(note('two'));
    await core.saved();
    expect(readdirSync(join(dir, 'data', 'snapshots'))).toEqual([]);
    at += 61_000;
    core.append(note('three'));
    await core.saved();
    await vi.waitFor(async () => expect((await health(core.port)).snapshotOk).toBe(true), { timeout: 10_000 });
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
    fault.write = (fd, data, offset, length) => (/"type":"desk\./.test(Buffer.from(data).toString()) ? full() : real.write(fd, data, offset, length));
    const card = await desk.post('/api/status-card', { kind: 'lunch' });
    expect(card.status).toBe(500);
    expect(card.body).toEqual({ ok: false, says: says('log.writeFailed') });
    expect(core.state().alerts.statusCard).toBeNull();
    const teams = await desk.post('/api/teams/save', { teams: [{ number: '99901', displayName: 'Gear Grinders' }] });
    expect(teams.status).toBe(500);
    expect(teams.body.says).toBe('The change is saved, but OpenArena could not add it to the event log. Free disk space or check the drive, then save it again.');
    expect((await desk.get('/api/desk')).body.teams).toHaveLength(1);
    fault.write = null;
    expect((await desk.post('/api/status-card', { kind: 'lunch' })).status).toBe(200);
    await core.close();
  });

  /** A live screen: the types it hears, and the state it would draw. */
  const screen = async (port: number) => {
    const heard: string[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?surface=display`);
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data)) as { t: string; event?: { type: string } };
      if (m.t === 'hello') ws.send(JSON.stringify({ t: 'resume', afterSeq: (m as unknown as { lastSeq: number }).lastSeq }));
      if (m.event) heard.push(m.event.type);
    });
    await new Promise((r) => ws.addEventListener('message', r, { once: true }));
    await fetch(`http://127.0.0.1:${port}/api/time`);
    return { ws, heard, close: () => ws.close() };
  };
  const pub = async (port: number) => (await (await fetch(`http://127.0.0.1:${port}/api/public-state`)).json()) as OpenArenaState;
  const types = (events: readonly { type: string }[]) => events.map((e) => e.type).filter((t) => /^(emergency|match)\.|stopAll|desk\.config/.test(t));
  const sides = [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }];
  const startMatch = async (core: Awaited<ReturnType<typeof startCore>>, k: string, n: number) => {
    const ev = (type: string, data: object) => core.append({ ...base, visibility: 'public', type, data } as unknown as EnvelopeInput);
    ev('match.scheduled', { matchKey: k, level: 'practice', number: n, fieldId: '1', scheduledStart: '2027-02-06T09:00:00.000-08:00', sides });
    ev('match.loaded', { matchKey: k, fieldId: '1', isReplay: false, sides });
    ev('match.started', { matchKey: k, fieldId: '1' });
    await core.saved();
  };

  it('raises and clears the emergency banner on every screen while the log cannot be written, and logs each once it can', async () => {
    let core = await startCore(config());
    const desk = new Device(() => `http://127.0.0.1:${core.port}`);
    const tv = await screen(core.port);
    fault.write = full;
    const up = await desk.post('/api/emergency/raise', { kind: 'evacuate', confirm: true });
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({ ok: true, saved: false, says: says('emergency.raisedNotSaved') });
    expect((await pub(core.port)).alerts.emergency).toMatchObject({ kind: 'evacuate' });
    await vi.waitFor(() => expect(tv.heard).toEqual(['emergency.raised']));
    expect(await health(core.port)).toMatchObject({ logOk: false, unsaved: 1 });
    // Nothing else goes on without a log.
    core.append(note('lost'));
    await expect(core.saved()).rejects.toThrow(says('log.writeFailed'));
    expect((await desk.post('/api/status-card', { kind: 'lunch' })).status).toBe(500);

    const down = await desk.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId });
    expect(down.body).toMatchObject({ ok: true, saved: false, says: says('emergency.clearedNotSaved') });
    expect((await pub(core.port)).alerts.emergency).toBeNull();
    await vi.waitFor(() => expect(tv.heard).toEqual(['emergency.raised', 'emergency.cleared']));
    expect((await desk.post('/api/emergency/raise', { kind: 'hold', confirm: true })).body.saved).toBe(false);
    expect(types(core.log.events)).toEqual([]);

    // The next entry that can be written goes in after them, in the order it all happened.
    fault.write = null;
    core.append(note('kept'));
    await core.saved();
    expect(await health(core.port)).toMatchObject({ logOk: true, unsaved: 0 });
    expect(types(core.log.events)).toEqual(['emergency.raised', 'emergency.cleared', 'emergency.raised', 'desk.config.changed']);
    expect(tv.heard).toEqual(['emergency.raised', 'emergency.cleared', 'emergency.raised']);
    expectWhole(core.log);
    expect(stateDigestInput(replay(core.log.events))).toBe(stateDigestInput(core.state()));
    tv.close();
    await core.close();
    core = await startCore(config());
    expect(core.state().alerts.emergency).toMatchObject({ kind: 'hold' });
    await core.close();
  });

  it('saves a held banner by itself once the disk works, with no other action', async () => {
    const core = await startCore(config(), { saveRetryMs: 20 });
    const desk = new Device(() => `http://127.0.0.1:${core.port}`);
    fault.write = full;
    await desk.post('/api/emergency/raise', { kind: 'evacuate', confirm: true });
    fault.write = null;
    await vi.waitFor(() => expect(types(core.log.events)).toEqual(['emergency.raised']));
    expect(await health(core.port)).toMatchObject({ logOk: true, unsaved: 0 });
    await core.close();
  });

  it('says nothing about saving when the banner was saved', async () => {
    const core = await startCore(config());
    const desk = new Device(() => `http://127.0.0.1:${core.port}`);
    const r = await desk.post('/api/emergency/raise', { kind: 'evacuate', confirm: true });
    expect(r.body).toEqual({ ok: true, id: core.log.events.at(-1)!.id });
    await core.close();
  });

  it('stops the match on every screen with Stop All while the log cannot be written', async () => {
    let core = await startCore(config(), { safetyAnswerMs: 10_000 }); // A slow disk may take longer than a person waits.
    const desk = new Device(() => `http://127.0.0.1:${core.port}`);
    await startMatch(core, 'demo-event:p1', 1);
    const tv = await screen(core.port);
    expect((await pub(core.port)).matches.byKey['demo-event:p1']!.state).toBe('running');
    fault.write = full;
    const r = await desk.post('/api/robot/stop-all');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, aborted: ['demo-event:p1'], saved: false });
    expect((await pub(core.port)).matches.byKey['demo-event:p1']!.state).toBe('aborted');
    expect(core.timer.active).toEqual([]);
    await vi.waitFor(() => expect(tv.heard).toEqual(['match.aborted']));
    // The stopped match goes nowhere until the log works.
    core.append({ ...base, visibility: 'public', type: 'match.unloaded', data: { matchKey: 'demo-event:p1' } });
    await expect(core.saved()).rejects.toThrow(LogWriteError);
    expect(core.state().matches.byKey['demo-event:p1']!.state).toBe('aborted');
    fault.write = null;
    expect((await desk.post('/api/robot/stop-all')).body.saved).toBeUndefined();
    expect(types(core.log.events).slice(3)).toEqual(['desk.robot.stopAll', 'match.aborted', 'desk.robot.stopAll']);
    expect(stateDigestInput(replay(core.log.events))).toBe(stateDigestInput(core.state()));
    tv.close();
    await core.close();
    core = await startCore(config());
    expect(core.state().matches.byKey['demo-event:p1']!.state).toBe('aborted');
    await core.close();
  });

  it('keeps a stop pressed while the disk still had a change to save: in order when it takes both, alone when it refuses the change', async () => {
    const core = await startCore(config());
    await startMatch(core, k, 1);
    const tv = await screen(core.port);
    const reloads: string[] = [];
    tv.ws.addEventListener('message', (e) => void (JSON.parse(String(e.data)).t === 'reload' && reloads.push('reload')));
    // The change has the lower seq. The screens hear of the stop first, and then load again.
    core.append({ ...base, visibility: 'public', type: 'match.scheduled', data: { matchKey: 'demo-event:p2', level: 'practice', number: 2, fieldId: '1', scheduledStart: '2027-02-06T09:10:00.000-08:00', sides } } as unknown as EnvelopeInput);
    core.engine.stopAllAborts('desk');
    expect((await pub(core.port)).matches.byKey[k]!.state).toBe('aborted');
    await core.saved();
    await vi.waitFor(() => expect(reloads).toEqual(['reload']));
    expect(tv.heard).toEqual(['match.aborted']);
    expect(types(core.log.events).slice(3)).toEqual(['match.scheduled', 'match.aborted']);

    const gone = new Promise((r) => tv.ws.addEventListener('close', r, { once: true }));
    fault.write = (fd, data, offset, length) => (Buffer.from(data).includes('"lost"') ? full() : real.write(fd, data, offset, length));
    core.append(note('lost'));
    (core.engine as unknown as { d: { appendSafety: typeof core.append } }).d.appendSafety({ ...base, visibility: 'public', type: 'emergency.raised', data: { kind: 'evacuate', message: 'Leave.', raisedBy: 'desk' } } as unknown as EnvelopeInput);
    await expect(core.saved()).rejects.toThrow(LogWriteError);
    await core.log.heldSettled();
    // Its seq moved up, so every screen connects again.
    await gone;
    expect(types(core.log.events).slice(3)).toEqual(['match.scheduled', 'match.aborted', 'emergency.raised']);
    expect(core.log.events.map((e) => e.seq)).toEqual(core.log.events.map((_, i) => i + 1));
    expect((await pub(core.port)).alerts.emergency).toMatchObject({ kind: 'evacuate' });
    expectWhole(core.log);
    expect(stateDigestInput(replay(core.log.events))).toBe(stateDigestInput(core.state()));
    fault.write = null;
    await core.close();
  });

  /** An all-in-one event with a match whose clock runs out in `leftMs`. */
  const lastSeconds = async (core: Awaited<ReturnType<typeof startCore>>, leftMs: number) => {
    const desk = new Device(() => `http://127.0.0.1:${core.port}`);
    await desk.post('/api/wizard/admin-code', { code: 'lf-admin-5t9', confirm: 'lf-admin-5t9' });
    const settings = { name: 'Shop', shortName: 'Shop', eventKey: 'demo-event', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Shop', fields: [{ fieldId: '1', label: 'Field 1' }] };
    const saved = await desk.post('/api/event/settings', { settings });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await desk.post('/api/wizard/finish')).status).toBe(200);
    const ev = (type: string, data: object, at?: string) => core.append({ ...base, visibility: 'public', type, data, ...(at ? { at } : {}) } as unknown as EnvelopeInput);
    ev('match.scheduled', { matchKey: k, level: 'practice', number: 1, fieldId: '1', scheduledStart: '2027-02-06T09:00:00.000-08:00', sides });
    ev('match.loaded', { matchKey: k, fieldId: '1', isReplay: false, sides });
    ev('match.started', { matchKey: k, fieldId: '1' }, new Date(Date.now() - matchLengthSec(core.engine.pack()!) * 1000 + leftMs).toISOString());
    await core.saved();
    return desk;
  };

  it('ends a match on every screen when its clock runs out while the log cannot be written, and logs the end with its own time', async () => {
    const core = await startCore(config(), { saveRetryMs: 20 });
    await lastSeconds(core, 400);
    const tv = await screen(core.port);
    fault.write = full;
    await vi.waitFor(async () => expect((await pub(core.port)).matches.byKey[k]!.state).toBe('scoring'), { timeout: 3000 });
    const ended = Date.now();
    expect(tv.heard).toContain('match.ended');
    await vi.waitFor(async () => expect(await health(core.port)).toMatchObject({ logOk: false, unsaved: 1 }));
    await new Promise((r) => setTimeout(r, 600));
    expect(types(core.log.events)).not.toContain('match.ended');
    fault.write = null;
    await vi.waitFor(() => expect(types(core.log.events).filter((t) => t === 'match.ended')).toHaveLength(1));
    expect(Date.parse(core.log.events.find((e) => e.type === 'match.ended')!.at)).toBeLessThanOrEqual(ended);
    expect(await health(core.port)).toMatchObject({ logOk: true, unsaved: 0 });
    expect(stateDigestInput(replay(core.log.events))).toBe(stateDigestInput(core.state()));
    tv.close();
    await core.close();
  });

  it('keeps an unsaved match end through a restart', async () => {
    const first = await startCore(config());
    await lastSeconds(first, 400);
    fault.write = logRefuses;
    await vi.waitFor(async () => expect((await pub(first.port)).matches.byKey[k]!.state).toBe('scoring'), { timeout: 3000 });
    const { id, at } = first.log.held[0]!;
    await first.close();
    fault.write = null;
    const core = await startCore(config());
    expect(core.state().matches.byKey[k]!.state).toBe('scoring');
    expect(core.log.events.filter((e) => e.type === 'match.ended')).toMatchObject([{ id, at }]);
    await core.close();
  });

  it('never keeps a snapshot of what the log does not hold', async () => {
    let core = await startCore(config());
    const desk = new Device(() => `http://127.0.0.1:${core.port}`);
    fault.write = (fd, data, offset, length) => (/"type":"(emergency\.|log\.closed)/.test(Buffer.from(data).toString().slice(0, 600)) && !Buffer.from(data).includes('throughSeq') ? full() : real.write(fd, data, offset, length));
    await desk.post('/api/emergency/raise', { kind: 'evacuate', confirm: true });
    await core.close();
    fault.write = null;
    const file = join(dir, 'data', 'snapshots', 'openarena%3Ademo-event.json');
    if (existsSync(file)) expect(readFileSync(file, 'utf8')).not.toContain('evacuate');
    core = await startCore(config());
    expect(stateDigestInput(replay(core.log.events))).toBe(stateDigestInput(core.state()));
    await core.close();
  });

  /** Only the event log refuses writes. The settings folder, often on another disk, still works. */
  const logRefuses: Write = (fd, data, offset, length) => (Buffer.from(data).toString().startsWith('{"schemaVersion"') ? full() : real.write(fd, data, offset, length));
  const keptFiles = () => readdirSync(join(dir, 'machine')).filter((n) => n.startsWith('unsaved-'));
  const k = 'demo-event:p1';
  const stopAndEvacuate = async (core: Awaited<ReturnType<typeof startCore>>) => {
    const desk = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await desk.post('/api/robot/stop-all')).body).toMatchObject({ ok: true, aborted: [k], saved: false });
    expect((await desk.post('/api/emergency/raise', { kind: 'evacuate', confirm: true })).body.saved).toBe(false);
  };

  it.each(['restart', 'crash'])('keeps an unsaved Stop All and banner through a %s, and logs them before the next start', async (how) => {
    const first = await startCore(config());
    await startMatch(first, k, 1);
    fault.write = logRefuses;
    await stopAndEvacuate(first);
    expect(await health(first.port)).toMatchObject({ unsaved: 3, unsavedKept: true });
    const held = first.log.held.map((e) => e.id);
    if (how === 'restart') await first.close();
    // Working again only after the first core is gone, so nothing but the kept file has them.
    const kept = keptFiles();
    expect(kept).toHaveLength(1);
    const copy = readFileSync(join(dir, 'machine', kept[0]!));
    fault.write = null;
    if (how === 'crash') {
      const log = readFileSync(first.log.file);
      const snapshots = join(first.log.file, '..', '..', 'snapshots');
      const before = existsSync(snapshots) ? readdirSync(snapshots).map((f) => [f, readFileSync(join(snapshots, f))] as const) : [];
      await first.close();
      // A crash writes nothing more: neither the log nor the snapshot of it.
      writeFileSync(first.log.file, log);
      rmSync(snapshots, { recursive: true, force: true });
      mkdirSync(snapshots);
      for (const [f, bytes] of before) writeFileSync(join(snapshots, f), bytes);
      writeFileSync(join(dir, 'machine', kept[0]!), copy);
    }

    let core = await startCore(config());
    expect((await pub(core.port)).matches.byKey[k]!.state).toBe('aborted');
    expect((await pub(core.port)).alerts.emergency).toMatchObject({ kind: 'evacuate' });
    expect(core.timer.active).toEqual([]);
    expect(types(core.log.events).slice(3)).toEqual(['desk.robot.stopAll', 'match.aborted', 'emergency.raised']);
    expect(core.log.events.filter((e) => held.includes(e.id))).toHaveLength(3);
    expect(core.log.events.at(-1)!.type).toBe('log.opened');
    expect(keptFiles()).toEqual([]);
    expectWhole(core.log);
    expect(stateDigestInput(replay(core.log.events))).toBe(stateDigestInput(core.state()));
    await core.close();
    // A copy that could not be removed changes nothing.
    writeFileSync(join(dir, 'machine', kept[0]!), copy);
    core = await startCore(config());
    expect(types(core.log.events).slice(3)).toEqual(['desk.robot.stopAll', 'match.aborted', 'emergency.raised']);
    expect(core.log.events.filter((e) => held.includes(e.id))).toHaveLength(3);
    expect(core.state().matches.byKey[k]!.state).toBe('aborted');
    expect(core.state().alerts.emergency).toMatchObject({ kind: 'evacuate' });
    expect(keptFiles()).toEqual([]);
    // Nor does it bring back a banner that was cleared since.
    const desk = new Device(() => `http://127.0.0.1:${core.port}`);
    await desk.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency!.eventId });
    expect(core.state().alerts.emergency).toBeNull();
    await core.close();
    writeFileSync(join(dir, 'machine', kept[0]!), copy);
    core = await startCore(config());
    expect(core.state().alerts.emergency).toBeNull();
    expect(core.log.events.filter((e) => held.includes(e.id))).toHaveLength(3);
    expect(keptFiles()).toEqual([]);
    await core.close();
  });

  it('puts an unsaved Stop All and banner back in force when the log goes on in a new file', async () => {
    const first = await startCore(config());
    await startMatch(first, k, 1);
    fault.write = logRefuses;
    await stopAndEvacuate(first);
    await first.close();
    fault.write = null;
    appendFileSync(first.log.file, 'not json\n');
    const core = await startCore(config());
    expect(core.log.previousStream).toBe('openarena:demo-event');
    expect(core.state().matches.byKey[k]!.state).toBe('aborted');
    expect(core.state().alerts.emergency).toMatchObject({ kind: 'evacuate' });
    expect(core.timer.active).toEqual([]);
    expect(keptFiles()).toEqual([]);
    expectWhole(core.log);
    await core.close();
  });

  it('keeps the file when the next start cannot write the log either', async () => {
    const first = await startCore(config());
    await startMatch(first, k, 1);
    fault.write = logRefuses;
    await stopAndEvacuate(first);
    await first.close();
    await expect(startCore(config())).rejects.toThrow(CoreStartError);
    expect(keptFiles()).toHaveLength(1);
    fault.write = null;
    const core = await startCore(config());
    expect(core.state().matches.byKey[k]!.state).toBe('aborted');
    expect(core.state().alerts.emergency).toMatchObject({ kind: 'evacuate' });
    await core.close();
  });

  it('refuses a restart asked for from a browser while a change is not in the log', async () => {
    let asked = 0;
    const core = await startCore(config(), { requestRestart: () => (asked += 1) });
    const admin = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await admin.post('/api/wizard/admin-code', { code: 'fixture-code-1', confirm: 'fixture-code-1' })).status).toBe(200);
    fault.write = logRefuses;
    await admin.post('/api/emergency/raise', { kind: 'evacuate', confirm: true });
    expect(await health(core.port)).toMatchObject({ unsaved: 1, unsavedKept: true });
    expect(await admin.post('/api/core/restart', {})).toMatchObject({ status: 409, body: { says: expect.stringMatching(/might not start again/) } });
    fault.write = full;
    await core.close();
    expect(asked).toBe(0);
  });

  it('says a restart would lose the change when no other disk takes it, and keeps it once one does', async () => {
    const core = await startCore(config(), { saveRetryMs: 20 });
    await startMatch(core, k, 1);
    fault.write = full;
    await stopAndEvacuate(core);
    expect(await health(core.port)).toMatchObject({ unsaved: 3, unsavedKept: false });
    fault.write = logRefuses;
    await vi.waitFor(async () => expect(await health(core.port)).toMatchObject({ unsaved: 3, unsavedKept: true }));
    fault.write = null;
    await vi.waitFor(async () => expect(await health(core.port)).toMatchObject({ unsaved: 0, unsavedKept: true }));
    // The file goes just after the log has them.
    await vi.waitFor(() => expect(keptFiles()).toEqual([]));
    await core.close();
  });

  it('starts though the kept file cannot be read', async () => {
    let core = await startCore(config());
    await startMatch(core, k, 1);
    fault.write = logRefuses;
    await stopAndEvacuate(core);
    const file = join(dir, 'machine', keptFiles()[0]!);
    await core.close();
    fault.write = null;
    writeFileSync(file, '{"events":[{"type":"emergency.raised"},null,7]}');
    core = await startCore(config());
    expect(core.state().alerts.emergency).toBeNull();
    await core.close();
  });

  it('backs up again after a backup that lacked an unsaved Stop All or banner', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const core = await startCore(config(), { defaultBackupDir: join(dir, 'backups') });
      const desk = new Device(() => `http://127.0.0.1:${core.port}`);
      const inBackup = () => types(readStreamFile(join(dir, 'backups', 'openarena-backup-demo-event', 'logs', 'openarena%3Ademo-event.ndjson'), core.log.stream).events);
      fault.write = logRefuses;
      await desk.post('/api/emergency/raise', { kind: 'evacuate', confirm: true });
      expect((await desk.post('/api/backup/now', {})).status).toBe(200);
      expect(inBackup()).toEqual([]);
      fault.write = null;
      // A try that began while the disk was full may still be on its way.
      do vi.advanceTimersByTime(5000);
      while (!(await core.log.heldSettled()));
      expect(await health(core.port)).toMatchObject({ unsaved: 0 });
      vi.advanceTimersByTime(BACKUP_EVERY_MS);
      for (let i = 0; i < 100 && inBackup().length === 0; i += 1) await new Promise((r) => setTimeout(r, 20));
      expect(inBackup()).toEqual(['emergency.raised']);
      await core.close();
    } finally {
      vi.useRealTimers();
    }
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
