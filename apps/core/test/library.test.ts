import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { blankEvent, type StoredEvent } from '@openarena/domain';
import type { CoreConfig } from '../src/config.js';
import { configFromEnv } from '../src/config.js';
import { startCore } from '../src/core.js';
import { EventLibrary, LIBRARY_SAYS, LOBBY_KEY, resolveEventFolder } from '../src/desk/library.js';

let dir: string;
let root: string;
let machine: string;

beforeEach(() => {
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

  it('refusal sentences carry no dash', () => {
    for (const v of Object.values(LIBRARY_SAYS)) {
      const text = typeof v === 'function' ? v('shop-a') : v;
      expect(text).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
