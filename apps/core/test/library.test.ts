import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blankEvent, type StoredEvent } from '@openarena/domain';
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
  return { ...fs, renameSync: rename };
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

function writeEvent(id: string, event: unknown): string {
  const d = join(root, id);
  mkdirSync(join(d, 'logs'), { recursive: true });
  writeFileSync(join(d, 'event.json'), typeof event === 'string' ? event : JSON.stringify(event));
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

  it('create() names folders by date and a count, with every part', () => {
    const l = lib();
    const a = l.create();
    const b = l.create();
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

  it('setCurrent() stamps the open time and a marker that only that event takes, once', () => {
    writeEvent('shop-a', readyEvent('shop-a'));
    writeEvent('shop-b', readyEvent('shop-b'));
    const l = lib();
    l.setCurrent('shop-b', { fromEventKey: 'shop-a', byRole: 'admin' });
    expect(l.current()).toBe('shop-b');
    expect(l.list().find((e) => e.id === 'shop-b')).toMatchObject({ current: true, lastOpenedAt: expect.any(String) });
    expect(l.takeOpenMarker('shop-a')).toBeNull();
    l.setCurrent('shop-b', { fromEventKey: 'shop-a', byRole: 'admin' });
    expect(l.takeOpenMarker('shop-b')).toEqual({ fromEventKey: 'shop-a', byRole: 'admin' });
    expect(l.takeOpenMarker('shop-b')).toBeNull();
    l.setCurrent(null, { fromEventKey: 'shop-b', byRole: 'admin' });
    expect(l.current()).toBeNull();
    expect(l.takeOpenMarker('shop-b')).toBeNull();
    expect(l.recent().map((r) => r.id)).toEqual(['shop-b']);
  });

  it('a current event whose folder is gone opens the Events home', () => {
    writeEvent('shop-a', readyEvent('shop-a'));
    lib().setCurrent('shop-a', null);
    rmSync(join(root, 'shop-a'), { recursive: true, force: true });
    expect(resolveEventFolder(libConfig()).home).toBe(true);
  });

  it('delete() removes one event, its restore copies, and its library entry, and nothing else', async () => {
    writeEvent('shop-a', readyEvent('shop-a'));
    writeEvent('shop-a-before-restore-1766000000000', readyEvent('shop-a'));
    writeEvent('shop-a-2', readyEvent('shop-a-2'));
    writeEvent('shop-a-2-before-restore-1766000000000', readyEvent('shop-a-2'));
    const l = lib();
    const made = l.create();
    l.setCurrent('shop-a', { fromEventKey: null, byRole: 'admin' });
    l.setCurrent('shop-a-2', null);
    expect(l.list().find((e) => e.id === 'shop-a')!.restoreCopies).toBe(1);
    const r = l.delete('shop-a');
    expect(r).toMatchObject({ ok: true, eventKey: 'shop-a', copies: 1 });
    expect(l.list().map((e) => e.id)).toEqual([made, 'shop-a-2']);
    expect(await l.clearDeleted((r as { aside: string }).aside)).toBe(true);
    expect(readdirSync(root).sort()).toEqual([made, 'shop-a-2', 'shop-a-2-before-restore-1766000000000']);
    expect(l.recent().map((e) => e.id)).toEqual(['shop-a-2']);
    expect(l.delete(made).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(machine, 'library.json'), 'utf8')).roots[root]).toMatchObject({ current: 'shop-a-2', openedAt: { 'shop-a-2': expect.any(String) }, made: [], openMarker: null });
  });

  it('delete() takes damaged and unfinished events, and refuses the current one, unknown ids, paths, and restore copies', () => {
    writeEvent('open', readyEvent('open'));
    writeEvent('broken', '{ not json');
    writeEvent('half', readyEvent('', { wizardCompletedAt: null }));
    writeEvent('open-before-restore-1', readyEvent('open'));
    mkdirSync(join(root, 'not-an-event'));
    const l = lib();
    l.setCurrent('open', null);
    expect(l.delete('broken')).toMatchObject({ ok: true, eventKey: null });
    expect(l.delete('half')).toMatchObject({ ok: true, eventKey: null });
    expect(l.delete('open')).toMatchObject({ ok: false, status: 409, says: LIBRARY_SAYS.deleteOpen });
    for (const bad of ['nope', '..', '../machine', '.', '', 'open-before-restore-1', 'not-an-event', 'Open']) expect(l.delete(bad), bad).toMatchObject({ ok: false, status: 404, says: LIBRARY_SAYS.unknown });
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
    expect(l.delete('linked')).toMatchObject({ ok: false, status: 409, says: LIBRARY_SAYS.deleteLinked });
    const r = l.delete('shop-a');
    expect(r).toMatchObject({ ok: true, copies: 0 });
    expect(await l.clearDeleted((r as { aside: string }).aside)).toBe(true);
    expect(existsSync(join(root, 'shop-a'))).toBe(false);
    expect(existsSync(join(outside, 'event.json'))).toBe(true);
    expect(existsSync(join(outside, 'logs'))).toBe(true);
  });

  it('a locked folder leaves the event, its copies, and library.json as they were', () => {
    writeEvent('shop-a', readyEvent('shop-a'));
    writeEvent('shop-a-before-restore-1', readyEvent('shop-a'));
    writeEvent('shop-a-before-restore-2', readyEvent('shop-a'));
    const l = lib();
    l.setCurrent('shop-a', null);
    l.setCurrent(null, null);
    const before = readFileSync(join(machine, 'library.json'), 'utf8');
    for (const name of ['shop-a', 'shop-a-before-restore-2']) {
      locked.path = join(root, name);
      expect(l.delete('shop-a'), name).toMatchObject({ ok: false, status: 409, says: LIBRARY_SAYS.deleteFailed });
      expect(readdirSync(root).sort()).toEqual(['shop-a', 'shop-a-before-restore-1', 'shop-a-before-restore-2']);
      expect(readFileSync(join(machine, 'library.json'), 'utf8')).toBe(before);
    }
  });

  it('the next start removes what a delete left behind, but not while that event is still here', async () => {
    writeEvent('shop-a', readyEvent('shop-a'));
    writeEvent('shop-b', readyEvent('shop-b'));
    const l = lib();
    expect(l.delete('shop-a').ok).toBe(true);
    mkdirSync(join(root, '.deleting-shop-b-abc123', 'shop-b-before-restore-1'), { recursive: true });
    mkdirSync(join(root, '.deleting'));
    expect(l.list().map((e) => e.id)).toEqual(['shop-b']);
    await l.sweepDeleted();
    expect(readdirSync(root).sort()).toEqual(['.deleting', '.deleting-shop-b-abc123', 'shop-b']);
  });

  it('the next start removes what a delete left behind even when a new event took the folder name', async () => {
    const l = lib();
    const id = l.create();
    writeEvent(id, readyEvent('old'));
    writeEvent(`${id}-before-restore-1`, readyEvent('old'));
    const r = l.delete(id) as { aside: string };
    // Whichever part is stuck, the folder still shows that the delete went through.
    for (const stuck of [`${id}-before-restore-1`, id]) {
      locked.path = join(r.aside, stuck);
      expect(await l.clearDeleted(r.aside), stuck).toBe(false);
      expect(existsSync(join(r.aside, id)), stuck).toBe(true);
    }
    expect(l.create()).toBe(id);
    writeEvent(id, readyEvent('new'));
    locked.path = '';
    await l.sweepDeleted();
    expect(readdirSync(root)).toEqual([id]);
    expect(l.list()[0]!.eventKey).toBe('new');
  });

  // Windows keeps a folder that a program runs in. Other systems let it go.
  it.runIf(process.platform === 'win32')('a folder still in use deep in the event does not hold the answer up', async () => {
    writeEvent('shop-a', readyEvent('shop-a'));
    const r = lib().delete('shop-a') as { aside: string };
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

  it('refusal sentences carry no dash', () => {
    for (const v of Object.values(LIBRARY_SAYS)) {
      const text = typeof v === 'function' ? v('shop-a') : v;
      expect(text).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
