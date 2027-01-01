import { MachineStore, UnreadableFileError } from '../src/desk/machine.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blankEvent, type StoredEvent } from '@openarena/domain';
import { fullestBackupOf } from '../src/allinone/backup.js';
import type { CoreConfig } from '../src/config.js';
import { configFromEnv } from '../src/config.js';
import { startCore } from '../src/core.js';
import { EventLibrary, LIBRARY_SAYS, LOBBY_KEY, resolveEventFolder } from '../src/desk/library.js';

// One rename can be made to fail, the way Windows refuses a folder another program has open.
const locked = vi.hoisted(() => ({ path: '' }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const rename: typeof fs.renameSync = (from, to) => {
    if (from === locked.path) throw Object.assign(new Error('locked'), { code: 'EPERM' });
    fs.renameSync(from, to);
  };
  const { laterToo } = await import('./disk.js');
  return laterToo(fs, { renameSync: rename });
});
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const rm: typeof fs.rm = async (path, options) => {
    if (path === locked.path) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    await fs.rm(path, options);
  };
  return { ...fs, rm };
});

let dir: string;
let root: string;
let machine: string;

beforeEach(() => {
  locked.path = '';
  dir = mkdtempSync(join(tmpdir(), 'openarena-library-'));
  root = join(dir, 'events');
  machine = join(dir, 'machine');
  mkdirSync(root, { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A finished event.json with fictional names only. */
function readyEvent(eventKey: string, patch: Partial<StoredEvent> = {}): StoredEvent {
  return {
    ...blankEvent(),
    eventKey,
    name: `Shop practice ${eventKey}`,
    shortName: `Practice ${eventKey}`,
    startDate: '2027-01-16',
    endDate: '2027-01-17',
    timeZone: 'America/Chicago',
    programId: 'ftc',
    seasonPackId: 'demo-fictional-ftc',
    fieldSystemMode: 'allInOne',
    wizardCompletedAt: '2026-12-20T12:00:00.000Z',
    ...patch,
  };
}

/** An event folder. `log` names the log it started from: a restore's copy and its event share one. */
function writeEvent(id: string, event: unknown, log?: string, inside = root): string {
  const d = join(inside, id);
  mkdirSync(join(d, 'logs'), { recursive: true });
  writeFileSync(join(d, 'event.json'), typeof event === 'string' ? event : JSON.stringify(event));
  if (log && typeof event === 'object') {
    const line = (type: string, n: number) => JSON.stringify({ id: `${log}-${n}`, seq: n, type, data: { matchKey: 'qm1' } });
    writeFileSync(join(d, 'logs', `${encodeURIComponent(`openarena:${(event as StoredEvent).eventKey}`)}.ndjson`), `${line('log.opened', 1)}\n${line('match.committed', 2)}\n`);
  }
  return d;
}

const libConfig = (patch: Partial<CoreConfig> = {}): CoreConfig => ({
  dataDir: join(dir, 'unused'),
  settingsDir: machine,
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
  ...patch,
});

describe('the default-folder migration', () => {
  it('an existing events/default becomes the current event and opens exactly as before', async () => {
    // The build before the Events home: pinned to events/default, machine settings beside it.
    const defaultDir = join(root, 'default');
    const before = await startCore({ ...libConfig(), dataDir: defaultDir, pinned: true });
    before.append({ program: 'ftc', eventKey: 'unconfigured', source: 'openarena', confidence: 'authoritative', visibility: 'public', type: 'emergency.raised', data: { kind: 'hold', message: 'Hold for a moment.', raisedBy: 'desk' } } as never);
    const stream = before.log.stream;
    const lastSeq = before.log.lastSeq;
    await before.close();

    expect(existsSync(join(machine, 'library.json'))).toBe(false);
    const opened = resolveEventFolder(libConfig());
    expect(opened).toMatchObject({ dataDir: defaultDir, eventKey: 'unconfigured', home: false, currentId: 'default' });
    expect(JSON.parse(readFileSync(join(machine, 'library.json'), 'utf8'))).toMatchObject({ version: 1, roots: { [root]: { current: 'default' } } });

    const after = await startCore({ ...libConfig(), dataDir: opened.dataDir, eventKey: opened.eventKey }, { library: opened.library, home: opened.home, currentId: opened.currentId });
    expect(after.log.stream).toBe(stream);
    expect(after.log.lastSeq).toBeGreaterThan(lastSeq);
    expect(after.state().alerts.emergency).toMatchObject({ kind: 'hold', message: 'Hold for a moment.' });
    // No open marker: a start that was not a switch writes no desk.event.opened.
    expect(after.log.events.map((e) => e.type)).not.toContain('desk.event.opened');
    await after.close();
  });

  it('keeps a finished default event, its key, and its stream', async () => {
    writeEvent('default', readyEvent('shop-practice-a'));
    const opened = resolveEventFolder(libConfig());
    expect(opened.currentId).toBe('default');
    const core = await startCore({ ...libConfig(), dataDir: opened.dataDir, eventKey: opened.eventKey }, { library: opened.library, home: opened.home, currentId: opened.currentId });
    expect(core.log.stream).toBe('openarena:shop-practice-a');
    await core.close();
  });

  it('an empty events folder opens the Events home on the lobby folder', () => {
    const opened = resolveEventFolder(libConfig());
    expect(opened).toMatchObject({ dataDir: join(machine, 'lobby'), eventKey: LOBBY_KEY, home: true, currentId: null });
    expect(opened.library).not.toBeNull();
  });

  it('another events root (a dev run) keeps its own entry and never changes what this root opens', () => {
    mkdirSync(join(root, 'default'));
    const devRoot = join(dir, 'repo', 'openarena-data', 'events');
    mkdirSync(devRoot, { recursive: true });
    expect(resolveEventFolder(libConfig({ eventsDir: devRoot })).home).toBe(true);
    expect(resolveEventFolder(libConfig()).currentId).toBe('default');
    expect(resolveEventFolder(libConfig({ eventsDir: devRoot })).home).toBe(true);
  });

  it('migrates once: a later start follows library.json, not the default folder', () => {
    resolveEventFolder(libConfig());
    mkdirSync(join(root, 'default'));
    expect(resolveEventFolder(libConfig()).home).toBe(true);
  });
});

describe('resolveEventFolder', () => {
  it('OPENARENA_DATA_DIR pins the folder, and no events folder pins too', () => {
    const pinnedEnv = configFromEnv({ OPENARENA_DATA_DIR: join(dir, 'pinned'), OPENARENA_EVENTS_DIR: root });
    expect(pinnedEnv.pinned).toBe(true);
    expect(resolveEventFolder(pinnedEnv)).toMatchObject({ dataDir: join(dir, 'pinned'), library: null, home: false });
    const noRoot = configFromEnv({});
    expect(noRoot.pinned).toBe(true);
    expect(resolveEventFolder(noRoot).library).toBeNull();
    expect(resolveEventFolder(noRoot).dataDir).toMatch(/openarena-data$/);
    const lib = configFromEnv({ OPENARENA_EVENTS_DIR: root, OPENARENA_SETTINGS_DIR: machine });
    expect(lib.pinned).toBe(false);
    expect(resolveEventFolder(lib).library).not.toBeNull();
  });

  it('a config with no pinned flag (tests, the demo) stays pinned', () => {
    const { pinned: _p, ...cfg } = libConfig();
    expect(resolveEventFolder(cfg).library).toBeNull();
  });
});

describe('EventLibrary', () => {
  const lib = (now = () => new Date(2026, 11, 21, 9, 0)) => new EventLibrary({ root, machineDir: machine, now });

  it('create() names folders by date and a count, with every part', async () => {
    const l = lib();
    const a = await l.create();
    const b = await l.create();
    expect(a).toBe('2026-12-21-1');
    expect(b).toBe('2026-12-21-2');
    for (const part of ['logs', 'snapshots', 'audit', 'exports']) expect(existsSync(join(root, a, part))).toBe(true);
    // A folder it made is listed while still in setup, before any save.
    expect(l.list().map((e) => [e.id, e.status])).toEqual([
      [a, 'setup'],
      [b, 'setup'],
    ]);
  });

  it('dirOf() refuses path tricks and unknown ids', () => {
    writeEvent('shop-a', readyEvent('shop-a'));
    mkdirSync(join(root, '_archive'));
    const l = lib();
    expect(l.dirOf('shop-a')).toBe(join(root, 'shop-a'));
    for (const bad of ['../x', '..', 'C:/x', 'C:\\x', '_archive', '.hidden', 'Shop-A', 'nope', '', 7, null]) expect(l.dirOf(bad)).toBeNull();
  });

  it('list() skips hidden and empty folders, marks damaged files and key clashes', () => {
    writeEvent('shop-a', readyEvent('shop-a'));
    writeEvent('shop-b', readyEvent('shop-b'));
    writeEvent('shop-b-copy', readyEvent('shop-b'));
    writeEvent('broken', '{ not json');
    writeEvent('half', readyEvent('half', { wizardCompletedAt: null }));
    mkdirSync(join(root, 'empty', 'logs'), { recursive: true });
    writeFileSync(join(root, 'empty', 'logs', 'openarena-unconfigured.ndjson'), `${JSON.stringify({ type: 'log.opened' })}\n${JSON.stringify({ type: 'log.closed' })}\n`);
    mkdirSync(join(root, 'used', 'logs'), { recursive: true });
    writeFileSync(join(root, 'used', 'logs', 'openarena-unconfigured.ndjson'), `${JSON.stringify({ type: 'log.opened' })}\n${JSON.stringify({ type: 'emergency.raised' })}\n`);
    mkdirSync(join(root, '.trash'));
    mkdirSync(join(root, '_archive', 'old'), { recursive: true });
    const list = lib().list();
    const by = Object.fromEntries(list.map((e) => [e.id, e]));
    expect(Object.keys(by).sort()).toEqual(['broken', 'half', 'shop-a', 'shop-b', 'shop-b-copy', 'used']);
    expect(by.broken!.status).toBe('damaged');
    expect(by.half!.status).toBe('setup');
    expect(by['shop-a']).toMatchObject({ status: 'ready', keyClash: false, name: 'Shop practice shop-a', startDate: '2027-01-16', current: false, archived: false });
    expect(by['shop-b']!.keyClash).toBe(true);
    expect(by['shop-b-copy']!.keyClash).toBe(true);
    expect(lib().keyTaken('shop-b', 'shop-b')).toBe(true);
    expect(lib().keyTaken('shop-a', 'shop-a')).toBe(false);
    expect(lib().keyTaken('shop-a', null)).toBe(true);
    expect(lib().firstEvent()).toBe(false);
  });

  it('setCurrent() stamps the open time and a marker that only that event takes, once', async () => {
    writeEvent('shop-a', readyEvent('shop-a'));
    writeEvent('shop-b', readyEvent('shop-b'));
    const l = lib();
    await l.setCurrent('shop-b', { fromEventKey: 'shop-a', byRole: 'admin' });
    expect(l.current()).toBe('shop-b');
    expect(l.list().find((e) => e.id === 'shop-b')).toMatchObject({ current: true, lastOpenedAt: expect.any(String) });
    expect(l.takeOpenMarker('shop-a')).toBeNull();
    await l.setCurrent('shop-b', { fromEventKey: 'shop-a', byRole: 'admin' });
    expect(l.takeOpenMarker('shop-b')).toEqual({ fromEventKey: 'shop-a', byRole: 'admin' });
    expect(l.takeOpenMarker('shop-b')).toBeNull();
    await l.setCurrent(null, { fromEventKey: 'shop-b', byRole: 'admin' });
    expect(l.current()).toBeNull();
    expect(l.takeOpenMarker('shop-b')).toBeNull();
    expect(l.recent().map((r) => r.id)).toEqual(['shop-b']);
  });

  it('a current event whose folder is gone opens the Events home', async () => {
    writeEvent('shop-a', readyEvent('shop-a'));
    await lib().setCurrent('shop-a', null);
    rmSync(join(root, 'shop-a'), { recursive: true, force: true });
    expect(resolveEventFolder(libConfig()).home).toBe(true);
  });

  it('delete() removes one event, its restore copies, and its library entry, and nothing else', async () => {
    writeEvent('shop-a', readyEvent('shop-a'), 'A');
    writeEvent('shop-a-before-restore-1766000000000', readyEvent('shop-a'), 'A');
    writeEvent('shop-a-2', readyEvent('shop-a-2'), 'B');
    writeEvent('shop-a-2-before-restore-1766000000000', readyEvent('shop-a-2'), 'B');
    const l = lib();
    const made = await l.create();
    await l.setCurrent('shop-a', { fromEventKey: null, byRole: 'admin' });
    await l.setCurrent('shop-a-2', null);
    expect(l.list().find((e) => e.id === 'shop-a')!.restoreCopies).toBe(1);
    const r = await l.delete('shop-a');
    expect(r).toMatchObject({ ok: true, eventKey: 'shop-a', copies: 1 });
    expect(l.list().map((e) => e.id)).toEqual([made, 'shop-a-2']);
    expect(await l.clearDeleted((r as { aside: string }).aside)).toBe(true);
    expect(readdirSync(root).sort()).toEqual([made, 'shop-a-2', 'shop-a-2-before-restore-1766000000000']);
    expect(l.recent().map((e) => e.id)).toEqual(['shop-a-2']);
    expect((await l.delete(made)).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(machine, 'library.json'), 'utf8')).roots[root]).toMatchObject({ current: 'shop-a-2', openedAt: { 'shop-a-2': expect.any(String) }, made: [], openMarker: null });
  });

  it('delete() takes damaged and unfinished events, and refuses the current one, unknown ids, paths, and restore copies', async () => {
    writeEvent('open', readyEvent('open'), 'O');
    writeEvent('broken', '{ not json');
    writeEvent('half', readyEvent('', { wizardCompletedAt: null }));
    writeEvent('open-before-restore-1', readyEvent('open'), 'O');
    mkdirSync(join(root, 'not-an-event'));
    const l = lib();
    await l.setCurrent('open', null);
    expect(await l.delete('broken')).toMatchObject({ ok: true, eventKey: null });
    expect(await l.delete('half')).toMatchObject({ ok: true, eventKey: null });
    expect(await l.delete('open')).toMatchObject({ ok: false, status: 409, says: LIBRARY_SAYS.deleteOpen });
    for (const bad of ['nope', '..', '../machine', '.', '', 'open-before-restore-1', 'not-an-event', 'Open']) expect(await l.delete(bad), bad).toMatchObject({ ok: false, status: 404, says: LIBRARY_SAYS.unknown });
    expect(existsSync(join(machine, 'library.json'))).toBe(true);
    expect(existsSync(join(root, 'not-an-event'))).toBe(true);
    expect(existsSync(join(root, 'open-before-restore-1'))).toBe(true);
  });

  it('delete() never follows a link: not for the event, and not inside it', async () => {
    const outside = join(dir, 'outside');
    mkdirSync(join(outside, 'logs'), { recursive: true });
    writeFileSync(join(outside, 'event.json'), JSON.stringify(readyEvent('outside')));
    symlinkSync(outside, join(root, 'linked'), 'junction');
    writeEvent('shop-a', readyEvent('shop-a'));
    symlinkSync(outside, join(root, 'shop-a', 'exports'), 'junction');
    symlinkSync(outside, join(root, 'shop-a-before-restore-1'), 'junction');
    const l = lib();
    expect(await l.delete('linked')).toMatchObject({ ok: false, status: 409, says: LIBRARY_SAYS.deleteLinked });
    const r = await l.delete('shop-a');
    expect(r).toMatchObject({ ok: true, copies: 0 });
    expect(await l.clearDeleted((r as { aside: string }).aside)).toBe(true);
    expect(existsSync(join(root, 'shop-a'))).toBe(false);
    expect(existsSync(join(outside, 'event.json'))).toBe(true);
    expect(existsSync(join(outside, 'logs'))).toBe(true);
  });

  it('a locked folder leaves the event, its copies, and library.json as they were', async () => {
    writeEvent('shop-a', readyEvent('shop-a'), 'A');
    writeEvent('shop-a-before-restore-1', readyEvent('shop-a'), 'A');
    writeEvent('shop-a-before-restore-2', readyEvent('shop-a'), 'A');
    const l = lib();
    await l.setCurrent('shop-a', null);
    await l.setCurrent(null, null);
    const before = readFileSync(join(machine, 'library.json'), 'utf8');
    for (const name of ['shop-a', 'shop-a-before-restore-2']) {
      locked.path = join(root, name);
      expect(await l.delete('shop-a'), name).toMatchObject({ ok: false, status: 409, says: LIBRARY_SAYS.deleteFailed });
      expect(readdirSync(root).sort()).toEqual(['shop-a', 'shop-a-before-restore-1', 'shop-a-before-restore-2']);
      expect(readFileSync(join(machine, 'library.json'), 'utf8')).toBe(before);
    }
  });

  it('the next start removes what a delete left behind, but not while that event is still here', async () => {
    writeEvent('shop-a', readyEvent('shop-a'));
    writeEvent('shop-b', readyEvent('shop-b'));
    const l = lib();
    expect((await l.delete('shop-a')).ok).toBe(true);
    mkdirSync(join(root, '.deleting-shop-b-abc123', 'shop-b-before-restore-1'), { recursive: true });
    mkdirSync(join(root, '.deleting'));
    expect(l.list().map((e) => e.id)).toEqual(['shop-b']);
    await l.sweepDeleted();
    expect(readdirSync(root).sort()).toEqual(['.deleting', '.deleting-shop-b-abc123', 'shop-b']);
  });

  it('the next start removes what a delete left behind even when a new event took the folder name', async () => {
    const l = lib();
    const id = await l.create();
    writeEvent(id, readyEvent('old'), 'A');
    writeEvent(`${id}-before-restore-1`, readyEvent('old'), 'A');
    const r = (await l.delete(id)) as { aside: string };
    // Whichever part is stuck, the folder still shows that the delete went through.
    for (const stuck of [`${id}-before-restore-1`, id]) {
      locked.path = join(r.aside, stuck);
      expect(await l.clearDeleted(r.aside), stuck).toBe(false);
      expect(existsSync(join(r.aside, id)), stuck).toBe(true);
    }
    expect(await l.create()).toBe(id);
    writeEvent(id, readyEvent('new'));
    locked.path = '';
    await l.sweepDeleted();
    expect(readdirSync(root)).toEqual([id]);
    expect(l.list()[0]!.eventKey).toBe('new');
  });

  // Windows keeps a folder that a program runs in. Other systems let it go.
  it.runIf(process.platform === 'win32')('a folder still in use deep in the event does not hold the answer up', async () => {
    writeEvent('shop-a', readyEvent('shop-a'));
    const r = (await lib().delete('shop-a')) as { aside: string };
    const deep = join(r.aside, 'shop-a', 'logs', 'a', 'b');
    mkdirSync(deep, { recursive: true });
    const holder = spawn(process.execPath, ['-e', "console.log('in'); setInterval(() => {}, 1000)"], { cwd: deep });
    try {
      await once(holder.stdout, 'data');
      const from = Date.now();
      expect(await lib().clearDeleted(r.aside)).toBe(false);
      expect(Date.now() - from).toBeLessThan(4000);
    } finally {
      holder.kill();
      await once(holder, 'exit');
    }
    expect(await lib().clearDeleted(r.aside)).toBe(true);
  }, 90_000);

  it('list() marks events with the same name and dates, so the delete dialog can name their folders', () => {
    writeEvent('shop-a', readyEvent('shop-a'));
    writeEvent('shop-a-copy', readyEvent('shop-b', { name: 'Shop practice shop-a' }));
    writeEvent('shop-a-later', readyEvent('shop-c', { name: 'Shop practice shop-a', startDate: '2027-02-16', endDate: '2027-02-17' }));
    writeEvent('no-name', readyEvent('shop-d', { name: '', shortName: '' }));
    writeEvent('no-name-2', readyEvent('shop-e', { name: '', shortName: '' }));
    expect(lib().list().filter((e) => e.sameName).map((e) => e.id)).toEqual(['shop-a', 'shop-a-copy']);
  });

  describe('a folder a restore moved aside', () => {
    it('was last opened when the restore moved it, until someone opens it again', () => {
      writeEvent('meet', readyEvent('regional'), 'R');
      writeEvent('meet-before-restore-1766000000000', readyEvent('league-meet'), 'L');
      const kept = () => lib().list().find((e) => e.movedAside)!;
      expect(kept().lastOpenedAt).toBe(new Date(1766000000000).toISOString());
    });

    it('is listed as its own event, and never deleted with the event that took its folder, unless its log proves it is the same one', async () => {
      // A backup of the regional was restored into the league meet's folder, by an earlier version.
      writeEvent('meet', readyEvent('regional'), 'R');
      writeEvent('meet-before-restore-1', readyEvent('league-meet'), 'L');
      // The same key set up again another year, a damaged one, and one with no log.
      writeEvent('meet-before-restore-2', readyEvent('regional'), 'OLD');
      writeEvent('meet-before-restore-3', '{ not json');
      writeEvent('meet-before-restore-4', readyEvent('regional'));
      // A real copy.
      writeEvent('meet-before-restore-5', readyEvent('regional'), 'R');
      const l = lib();
      const rows = Object.fromEntries(l.list().map((e) => [e.id, e]));
      expect(Object.keys(rows).sort()).toEqual(['meet', 'meet-before-restore-1', 'meet-before-restore-2', 'meet-before-restore-3', 'meet-before-restore-4']);
      expect(rows.meet).toMatchObject({ restoreCopies: 1, keyClash: false, eventKey: 'regional' });
      expect(rows.meet!.movedAside).toBeUndefined();
      expect(rows['meet-before-restore-1']).toMatchObject({ movedAside: true, status: 'ready', eventKey: 'league-meet', keyClash: false, restoreCopies: 0 });
      // The same key never keeps a folder moved aside from opening.
      expect(rows['meet-before-restore-2']).toMatchObject({ movedAside: true, keyClash: false });
      expect(rows['meet-before-restore-3']).toMatchObject({ movedAside: true, status: 'damaged' });

      const r = (await l.delete('meet')) as { ok: true; copies: number; aside: string };
      expect(r).toMatchObject({ ok: true, copies: 1 });
      expect(await l.clearDeleted(r.aside)).toBe(true);
      expect(readdirSync(root).sort()).toEqual(['meet-before-restore-1', 'meet-before-restore-2', 'meet-before-restore-3', 'meet-before-restore-4']);
      expect(l.list()).toHaveLength(4);
      // Each opens, or goes, on its own.
      expect(l.dirOf('meet-before-restore-1')).toBe(join(root, 'meet-before-restore-1'));
      expect(await l.delete('meet-before-restore-3')).toMatchObject({ ok: true, eventKey: null, copies: 0 });
      expect(l.list().map((e) => e.id)).not.toContain('meet-before-restore-3');
      expect(existsSync(join(root, 'meet-before-restore-1', 'event.json'))).toBe(true);
    });

    it('is listed when its event is gone, with its own copies under it, and after a restore of a restore', () => {
      writeEvent('gone-before-restore-1', readyEvent('gone'), 'G');
      writeEvent('gone-before-restore-2', readyEvent('gone'), 'G');
      const long = `${'a'.repeat(60)}-before-restore-1766000000000`;
      writeEvent(`${long}-before-restore-1766000000001`, readyEvent('long'), 'N');
      expect(lib().list().map((e) => [e.id, e.restoreCopies])).toEqual([
        [`${long}-before-restore-1766000000001`, 0],
        ['gone-before-restore-2', 1],
      ]);
    });

    it('is listed when it is the open event, and never blocks the event it came from', async () => {
      writeEvent('shop-a', readyEvent('shop-a'), 'A');
      writeEvent('shop-a-before-restore-1', readyEvent('shop-a'), 'A');
      const l = lib();
      await l.setCurrent('shop-a-before-restore-1', null);
      expect(l.list().map((e) => [e.id, e.current, e.keyClash, e.restoreCopies])).toEqual([
        ['shop-a', false, false, 0],
        ['shop-a-before-restore-1', true, false, 0],
      ]);
      expect(await l.delete('shop-a')).toMatchObject({ ok: true, copies: 0 });
      expect(existsSync(join(root, 'shop-a-before-restore-1'))).toBe(true);
      expect(l.keyTaken('shop-a', null)).toBe(false);
    });

    it('stays listed once it was opened, also after a restore inside it and after it is closed', async () => {
      writeEvent('meet', readyEvent('regional'), 'R');
      writeEvent('meet-before-restore-1', readyEvent('league-meet'), 'L');
      const l = lib();
      await l.setCurrent('meet-before-restore-1', null);
      // Its own backup is restored in it: the folder in use is the first one, and the newer name is the older state.
      writeEvent('meet-before-restore-1-before-restore-2', readyEvent('league-meet'), 'L');
      const rows = () => l.list().map((e) => [e.id, e.restoreCopies]);
      const want = [
        ['meet', 0],
        ['meet-before-restore-1', 1],
      ];
      expect(rows()).toEqual(want);
      await l.setCurrent(null, null);
      expect(rows()).toEqual(want);
      await l.setCurrent('meet', null);
      expect(rows()).toEqual(want);
      // The same with the record of what was opened gone.
      rmSync(join(machine, 'library.json'));
      expect(rows()).toEqual(want);
    });

    it('is never a copy that goes with another event once a person opened it', async () => {
      writeEvent('shop-a', readyEvent('shop-a'), 'A');
      writeEvent('shop-a-before-restore-1', readyEvent('shop-a'), 'A');
      writeEvent('shop-a-before-restore-2', readyEvent('shop-a'), 'A');
      const l = lib();
      await l.setCurrent('shop-a-before-restore-1', null);
      await l.setCurrent(null, null);
      expect(l.list().map((e) => [e.id, e.restoreCopies])).toEqual([
        ['shop-a', 1],
        ['shop-a-before-restore-1', 0],
      ]);
      expect(await l.delete('shop-a')).toMatchObject({ ok: true, copies: 1 });
      expect(existsSync(join(root, 'shop-a-before-restore-1', 'event.json'))).toBe(true);
    });

    it('is not listed when it holds nothing', () => {
      writeEvent('shop-a', readyEvent('shop-a'), 'A');
      mkdirSync(join(root, 'shop-a-before-restore-1', 'logs'), { recursive: true });
      mkdirSync(join(root, 'shop-a-before-restore-1', 'exports'), { recursive: true });
      writeFileSync(join(root, 'shop-a-before-restore-1', 'logs', 'openarena-unconfigured.ndjson'), `${JSON.stringify({ type: 'log.opened' })}\n`);
      expect(lib().list().map((e) => e.id)).toEqual(['shop-a']);
      // A results sheet is something, and so is a log that cannot be read.
      writeFileSync(join(root, 'shop-a-before-restore-1', 'exports', 'results.csv'), 'x');
      expect(lib().list().map((e) => e.id)).toEqual(['shop-a', 'shop-a-before-restore-1']);
    });

    it('comes back at the next start when an earlier version was still deleting it with another event', async () => {
      const aside = join(root, '.deleting-meet-abc123');
      writeEvent('meet', readyEvent('regional'), 'R', aside);
      writeEvent('meet-before-restore-1', readyEvent('league-meet'), 'L', aside);
      writeEvent('meet-before-restore-2', readyEvent('regional'), 'R', aside);
      const sweep = lib().sweepDeleted();
      // Back before the first list is read.
      expect(lib().list().map((e) => e.id)).toEqual(['meet-before-restore-1']);
      await sweep;
      expect(readdirSync(root)).toEqual(['meet-before-restore-1']);
      // One that cannot go back keeps everything where it is.
      writeEvent('meet', readyEvent('regional'), 'R', aside);
      const stuck = writeEvent('meet-before-restore-3', readyEvent('league-meet-2'), 'M', aside);
      locked.path = stuck;
      await lib().sweepDeleted();
      expect(existsSync(join(stuck, 'event.json'))).toBe(true);
    });
  });

  describe('a folder a restore moved aside that holds something of its own', () => {
    type Line = Record<string, unknown>;
    const at = (n: number) => `2027-01-16T${String(9 + n).padStart(2, '0')}:00:00.000-06:00`;
    const opened: Line = { id: 'A-1', type: 'log.opened', at: at(0), data: {} };
    const scored = (n: number, from = 'A'): Line => ({ id: `${from}-Q${n}`, type: 'match.committed', at: at(n), data: { matchKey: `Q${n}` } });
    const house = (id: string, type: string, data: object = {}): Line => ({ id, type, at: at(5), data });
    const file = (id: string, key = 'shop-a') => join(root, id, 'logs', `${encodeURIComponent(`openarena:${key}`)}.ndjson`);
    /** An event folder with these entries in its log. */
    const withLog = (id: string, lines: Line[], inside = root): string => {
      const d = writeEvent(id, readyEvent('shop-a'), 'A', inside);
      writeFileSync(join(d, 'logs', 'openarena%3Ashop-a.ndjson'), lines.map((l, i) => `${JSON.stringify({ seq: i + 1, ...l })}\n`).join(''));
      return d;
    };
    const rows = () => lib().list().map((e) => [e.id, e.matchesScored, e.restoreCopies]);

    it('is a row of its own, with when that was and its scored matches, and opens like any event', () => {
      withLog('shop-a', [opened, scored(1), house('A-r', 'desk.backup.restored'), house('A-o', 'log.opened')]);
      withLog('shop-a-before-restore-1800000000000', [opened, scored(1), scored(2), scored(3), scored(4)]);
      expect(rows()).toEqual([
        ['shop-a', 1, 0],
        ['shop-a-before-restore-1800000000000', 4, 0],
      ]);
      const aside = lib().list()[1]!;
      expect(aside).toMatchObject({ movedAside: true, keyClash: false, keptAt: new Date(1800000000000).toISOString() });
      expect(lib().list()[0]).toMatchObject({ keyClash: false });
      expect(lib().foldersOf('shop-a')).toEqual([join(root, 'shop-a')]);
    });

    it('never goes with its event', async () => {
      withLog('shop-a', [opened, scored(1)]);
      withLog('shop-a-before-restore-1', [opened, scored(1), scored(2)]);
      const r = (await lib().delete('shop-a')) as { copies: number; aside: string };
      expect(r).toMatchObject({ ok: true, copies: 0 });
      expect(await lib().clearDeleted(r.aside)).toBe(true);
      expect(rows()).toEqual([['shop-a-before-restore-1', 2, 0]]);
      expect(await lib().delete('shop-a-before-restore-1')).toMatchObject({ ok: true });
    });

    it('is told by what the logs say, not by how long or how new they are', () => {
      // The same start, then other matches on each side. The event has more of them.
      withLog('shop-a', [opened, scored(1), scored(2, 'B'), scored(3, 'B'), scored(4, 'B')]);
      withLog('shop-a-before-restore-1', [opened, scored(1), scored(2)]);
      expect(rows()).toEqual([
        ['shop-a', 4, 0],
        ['shop-a-before-restore-1', 2, 0],
      ]);
      // A correction after the backup is a result too, and a note about a team is only in teams.json.
      for (const own of [house('A-c', 'score.corrected', { matchKey: 'Q1' }), house('A-t', 'desk.config.changed', { section: 'teams', byRole: 'admin' })]) {
        withLog('shop-a-before-restore-1', [opened, scored(1), own]);
        expect(rows()[1], String(own.type)).toEqual(['shop-a-before-restore-1', 1, 0]);
      }
    });

    it('is a copy when only the closing and the backup are its own', () => {
      withLog('shop-a', [opened, scored(1)]);
      const closing = [house('A-b', 'desk.backup.written'), house('A-s', 'desk.config.changed', { section: 'restore', byRole: 'admin' }), house('A-e', 'desk.event.deleted'), house('A-x', 'log.closed')];
      withLog('shop-a-before-restore-1', [opened, scored(1), ...closing]);
      expect(rows()).toEqual([['shop-a', undefined, 1]]);
      // A last line that was still being written was never said to be saved.
      appendFileSync(file('shop-a-before-restore-1'), '{"seq":7,"id":"A-');
      expect(rows()).toEqual([['shop-a', undefined, 1]]);
    });

    it('is kept when it has a file or a team list the event lacks, though the logs are the same', async () => {
      const id = 'shop-a-before-restore-1';
      withLog('shop-a', [opened, scored(1)]);
      withLog(id, [opened, scored(1)]);
      const kept = (name: string) => join(root, id, name);
      // What a stop in the middle of a write leaves is not a file of the event.
      writeFileSync(kept('teams.json.42.tmp'), '[');
      expect(rows()).toEqual([['shop-a', undefined, 1]]);
      // The notes of a team list that was damaged and replaced are only in this file, which no backup has.
      writeFileSync(kept('teams-damaged-1.json'), '[{"number":"99901","notes":"Needs a ramp"}');
      expect(rows()[1]).toEqual([id, 1, 0]);
      rmSync(kept('teams-damaged-1.json'));
      // A backup that stopped part way has the whole log and an older team list.
      writeFileSync(kept('teams.json'), '[{"number":"99901","notes":"Needs a ramp"}]');
      expect(rows()[1], 'no team list').toEqual([id, 1, 0]);
      writeFileSync(join(root, 'shop-a', 'teams.json'), '[]');
      expect(rows()[1], 'an older team list').toEqual([id, 1, 0]);
      expect(await lib().delete('shop-a')).toMatchObject({ ok: true, copies: 0 });
    });

    it('is still a copy when the team list or the settings of the event changed after the restore', () => {
      const [teams, mode] = [house('A-t', 'desk.config.changed', { section: 'teams', byRole: 'admin' }), house('A-m', 'event.mode.set')];
      withLog('shop-a-before-restore-1', [opened, scored(1)]);
      writeFileSync(join(root, 'shop-a-before-restore-1', 'teams.json'), '[]');
      withLog('shop-a', [opened, scored(1), teams]);
      writeFileSync(join(root, 'shop-a', 'teams.json'), '[{"number":"99901"}]');
      expect(rows()).toEqual([['shop-a', undefined, 1]]);
      withLog('shop-a', [opened, scored(1), mode]);
      writeFileSync(join(root, 'shop-a', 'teams.json'), '[]');
      writeFileSync(join(root, 'shop-a', 'event.json'), JSON.stringify(readyEvent('shop-a', { fieldSystemMode: 'linked' })));
      expect(rows()).toEqual([['shop-a', undefined, 1]]);
    });

    it('is kept when any part of its log cannot be read', () => {
      withLog('shop-a', [opened, scored(1)]);
      const aside = 'shop-a-before-restore-1';
      withLog(aside, [opened, scored(1)]);
      const whole = readFileSync(file(aside));
      const damaged: Array<[string, Buffer]> = [
        ['zeros at the end', Buffer.concat([whole, Buffer.alloc(300)])],
        ['a line that is not an entry', Buffer.concat([whole, Buffer.from('x\n')])],
        ['zeros in the middle', Buffer.from(whole).fill(0, whole.length - 60, whole.length - 20)],
        ['nothing left', Buffer.alloc(0)],
      ];
      for (const [name, bytes] of damaged) {
        writeFileSync(file(aside), bytes);
        expect(rows()[1], name).toEqual([aside, null, 0]);
        expect(lib().foldersOf('shop-a'), name).toHaveLength(1);
      }
    });

    it('after several restores, each folder with something of its own stays, and one that adds nothing goes with the fuller one', () => {
      withLog('shop-a', [opened, scored(1), scored(5, 'D')]);
      withLog('shop-a-before-restore-1', [opened, scored(1), scored(2), scored(3), scored(4)]);
      withLog('shop-a-before-restore-2', [opened, scored(1), scored(2, 'C')]);
      withLog('shop-a-before-restore-3', [opened, scored(1), scored(2), scored(3), house('A-x', 'log.closed')]);
      withLog('shop-a-before-restore-4', [opened, scored(1)]);
      expect(rows()).toEqual([
        ['shop-a', 2, 1],
        ['shop-a-before-restore-1', 4, 1],
        ['shop-a-before-restore-2', 2, 0],
      ]);
    });

    it('sees a change at once, and a delete reads the logs again', async () => {
      withLog('shop-a', [opened, scored(1), scored(2)]);
      withLog('shop-a-before-restore-1', [opened, scored(1)]);
      const l = lib();
      expect(l.list()).toHaveLength(1);
      const same = statSync(file('shop-a-before-restore-1'));
      withLog('shop-a-before-restore-1', [opened, scored(3)]);
      utimesSync(file('shop-a-before-restore-1'), same.atime, same.mtime);
      expect(await l.delete('shop-a')).toMatchObject({ ok: true, copies: 0 });
      expect(l.list().map((e) => e.id)).toEqual(['shop-a-before-restore-1']);
    });

    it('comes back when beta 8 was still deleting it as a copy', async () => {
      const aside = join(root, '.deleting-shop-a-abc123');
      withLog('shop-a', [opened, scored(1)], aside);
      withLog('shop-a-before-restore-1', [opened, scored(1), scored(2)], aside);
      withLog('shop-a-before-restore-2', [opened, scored(1)], aside);
      writeFileSync(join(aside, 'proven.json'), JSON.stringify(['shop-a-before-restore-1', 'shop-a-before-restore-2']));
      await lib().sweepDeleted();
      expect(readdirSync(root)).toEqual(['shop-a-before-restore-1']);
      expect(rows()).toEqual([['shop-a-before-restore-1', 2, 0]]);
    });
  });
  describe('what the delete dialog says', () => {
    const committed = (n: number) => `${JSON.stringify({ id: `A-${n}`, seq: n, type: 'match.committed', data: { matchKey: `qm${n}` } })}\n`;
    const log = (d: string) => join(d, 'logs', 'openarena%3Ashop-a.ndjson');

    it('never says how many matches have scores when part of the log cannot be read', () => {
      const d = writeEvent('shop-a', readyEvent('shop-a'), 'A');
      const scored = () => EventLibrary.contents([d]).matchesScored;
      const whole = Buffer.from(Array.from({ length: 22 }, (_, i) => committed(i + 1)).join(''));
      writeFileSync(log(d), whole);
      expect(scored()).toBe(22);
      // The last line was being written when the power went: every whole entry is there.
      writeFileSync(log(d), Buffer.concat([whole, Buffer.from('{"id":"A-23","se')]));
      expect(scored()).toBe(22);
      const zeroed = (from: number, to: number) => Buffer.from(whole).fill(0, Math.floor(from), to);
      const damaged: Array<[string, Buffer]> = [
        ['all of it', zeroed(0, whole.length)],
        ['the second half', zeroed(whole.length / 2, whole.length)],
        ['the middle', zeroed(300, 700)],
        ['cut to nothing', Buffer.alloc(0)],
        ['a line that is not an entry', Buffer.concat([whole, Buffer.from('x\n')])],
      ];
      for (const [name, bytes] of damaged) {
        writeFileSync(log(d), bytes);
        expect(scored(), name).toBeNull();
      }
    });

    it('says a backup with this key is there when the log is too damaged to match it', async () => {
      const event = writeEvent('shop-a', readyEvent('shop-a'), 'A');
      const backups = join(dir, 'backups');
      const backup = writeEvent('openarena-backup-shop-a', readyEvent('shop-a'), 'A', backups);
      writeFileSync(join(backup, 'backup.json'), JSON.stringify({ eventKey: 'shop-a', writtenAt: '2026-12-20T18:00:00.000Z', throughSeq: 2 }));
      const found = { path: backup, writtenAt: '2026-12-20T18:00:00.000Z', compare: { behind: false, backupScored: 1, eventScored: 1, missingMatches: [], missingSince: null } };
      expect(await fullestBackupOf(backups, event, 'shop-a')).toEqual(found);
      writeFileSync(log(event), Buffer.alloc(500));
      expect(await fullestBackupOf(backups, event, 'shop-a')).toEqual({ ...found, unproven: true, compare: { ...found.compare, behind: true, eventScored: null } });
      expect(await fullestBackupOf(backups, event, 'shop-b')).toBeNull();
    });
  });

  it('names the backup that holds the most of the event, not the one written last', async () => {
    const line = (id: string, type: string, matchKey?: string) => `${JSON.stringify({ id, type, data: { matchKey } })}\n`;
    const log = (d: string, ...parts: string[]) => writeFileSync(join(d, 'logs', 'openarena%3Ashop-a.ndjson'), parts.join(''));
    const [open, q1, q2, q3] = [line('A-1', 'log.opened'), line('A-2', 'match.committed', 'Q1'), line('A-3', 'match.committed', 'Q2'), line('A-4', 'match.committed', 'Q3')] as [string, string, string, string];
    const event = writeEvent('shop-a', readyEvent('shop-a'), 'A');
    log(event, open, q1, q2, q3);
    const backups = join(dir, 'backups');
    const backup = (n: number, day: number, ...parts: string[]) => {
      const d = writeEvent(`openarena-backup-shop-a${n === 1 ? '' : `-${n}`}`, readyEvent('shop-a'), 'A', backups);
      log(d, ...parts);
      writeFileSync(join(d, 'backup.json'), JSON.stringify({ eventKey: 'shop-a', writtenAt: `2026-12-${day}T18:00:00.000Z` }));
      return d;
    };
    const fuller = backup(1, 20, open, q1, q2);
    backup(2, 22, open, q1);
    // More matches, but fewer of this event's.
    backup(3, 23, open, q1, line('B-3', 'match.committed', 'Q8'), line('B-4', 'match.committed', 'Q9'), line('B-5', 'match.committed', 'Q10'));
    expect(await fullestBackupOf(backups, event, 'shop-a')).toMatchObject({ path: fuller, compare: { behind: true, backupScored: 2, eventScored: 3, missingMatches: ['Q3'] } });
    // Of two that hold the same, the newest.
    log(join(backups, 'openarena-backup-shop-a-2'), open, q1, q2);
    expect((await fullestBackupOf(backups, event, 'shop-a'))!.path).toBe(join(backups, 'openarena-backup-shop-a-2'));
  });

  it('refusal sentences carry no dash', () => {
    for (const v of Object.values(LIBRARY_SAYS)) {
      const text = typeof v === 'function' ? v('shop-a') : v;
      expect(text).not.toMatch(/[\u2013\u2014]/);
    }
  });
});

describe('a settings file that is there and cannot be read', () => {
  it.each(['library.json', 'settings.json'])('never reads as a missing one (%s)', (name) => {
    const machine = mkdtempSync(join(tmpdir(), 'openarena-held-'));
    try {
      // A folder by that name: it is there, and no read of it works.
      mkdirSync(join(machine, name));
      const read = () => (name === 'settings.json' ? new MachineStore(machine) : new EventLibrary({ root: join(machine, 'events'), machineDir: machine }).current());
      expect(read).toThrow(UnreadableFileError);
    } finally {
      rmSync(machine, { recursive: true, force: true });
    }
  });
});

