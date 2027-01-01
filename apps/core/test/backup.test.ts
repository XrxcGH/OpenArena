import { accessSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { BACKUP_SAYS, BackupStore, RESTORE_GO, RESTORE_MARKER, RESTORE_PENDING, RESTORE_RESULT, RestoreStager, applyStagedRestore, backupFolderName, backupInfo, isInside, restoreFromBackup, sameDrive } from '../src/allinone/backup.js';

// Renames and copies can be made to fail, the way Windows refuses a folder another program has open.
const refuse = vi.hoisted(() => ({ rename: null as RegExp | null, code: 'EPERM', copy: false, onRename: null as ((to: string) => void) | null, flushed: [] as string[] }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const refused = () => Object.assign(new Error('locked'), { code: refuse.code });
  const rename: typeof fs.renameSync = (from, to) => {
    refuse.onRename?.(String(to));
    if (refuse.rename?.test(`${String(from)} > ${String(to)}`)) throw refused();
    fs.renameSync(from, to);
  };
  const cp: typeof fs.cpSync = (from, to, options) => {
    if (refuse.copy) throw refused();
    fs.cpSync(from, to, options);
  };
  const stream: typeof fs.createWriteStream = (path, options) => {
    const fsync = (fd: number, done: (err: Error | null) => void) => {
      refuse.flushed.push(String(path));
      fs.fsync(fd, done);
    };
    return fs.createWriteStream(path, { ...(options as object), fs: { ...fs, fsync } } as never);
  };
  return { ...fs, renameSync: rename, cpSync: cp, createWriteStream: stream };
});
afterEach(() => {
  refuse.rename = null;
  refuse.copy = false;
  refuse.code = 'EPERM';
  refuse.onRename = null;
  refuse.flushed = [];
});

const dir = mkdtempSync(join(tmpdir(), 'openarena-backup-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
// No waiting between the tries of a refused rename.
vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');

function eventFolder(name: string, log = '{"seq":1}\n'): string {
  const ev = join(dir, name);
  mkdirSync(join(ev, 'logs'), { recursive: true });
  writeFileSync(join(ev, 'logs', 'openarena-shop.ndjson'), log);
  writeFileSync(join(ev, 'event.json'), '{"eventKey":"shop"}');
  return ev;
}

/** Backs up a folder whose log ends at `seq`. */
const write = (store: BackupStore, ev: string, seq: number) => store.write(ev, 'shop', { name: 'openarena-shop.ndjson', bytes: existsSync(join(ev, 'logs', 'openarena-shop.ndjson')) ? statSync(join(ev, 'logs', 'openarena-shop.ndjson')).size : 0, seq });

describe('backup folders', () => {
  it('tells drives and folders apart, without case on Windows', () => {
    expect(sameDrive('C:\\a', 'c:\\b', 'win32')).toBe(true);
    expect(sameDrive('C:\\a', 'E:\\b', 'win32')).toBe(false);
    if (process.platform !== 'win32') expect(sameDrive(mkdtempSync(join(tmpdir(), 'oa-a-')), mkdtempSync(join(tmpdir(), 'oa-b-')))).toBe(true);
    expect(isInside('C:\\Users\\X\\OpenArena\\events\\e1\\usb', 'c:\\users\\x\\openarena\\events\\e1', 'win32')).toBe(true);
    expect(isInside('C:\\Users\\X\\OpenArena\\events\\e10', 'c:\\users\\x\\openarena\\events\\e1', 'win32')).toBe(false);
  });

  it('refuses a folder inside the event folder or the events folder, and warns about the same drive', async () => {
    const ev = eventFolder('events/e1');
    const store = new BackupStore(join(dir, 'm1'));
    mkdirSync(join(dir, 'm1'), { recursive: true });
    expect(await store.setTarget(join(ev, 'usb'), 'USB', ev, join(dir, 'events'))).toEqual([BACKUP_SAYS.insideEvent]);
    expect(await store.setTarget(join(dir, 'events', 'spare'), 'USB', ev, join(dir, 'events'))).toEqual([BACKUP_SAYS.insideLibrary]);
    expect(await store.setTarget(join(dir, 'beside'), 'Beside', ev, join(dir, 'events'))).toEqual([]);
    expect(store.targetWarnings(ev)).toEqual([BACKUP_SAYS.sameDrive]);
  });

  it('backs up to this computer until a folder is chosen, and records the log entry it reached', async () => {
    const ev = eventFolder('e2');
    mkdirSync(join(dir, 'm2'), { recursive: true });
    const store = new BackupStore(join(dir, 'm2'), { defaultPath: join(dir, 'default-backups') });
    expect(store.target()).toMatchObject({ label: 'This computer', isDefault: true });
    expect(store.targetWarnings(ev)).toContain(BACKUP_SAYS.onThisComputer);
    mkdirSync(join(ev, 'snapshots'));
    writeFileSync(join(ev, 'snapshots', 'openarena-shop.json'), '{"throughSeq":42}');
    expect((await write(store, ev, 42)).ok).toBe(true);
    const out = join(dir, 'default-backups', backupFolderName('shop'));
    // All of it was on the drive before the page says so.
    expect(refuse.flushed.map((f) => f.slice(out.length + 1).replaceAll('\\', '/').replace(/\.\d+\.tmp$/, '')).sort()).toEqual(['event.json', 'logs/openarena-shop.ndjson', 'snapshots/openarena-shop.json']);
    expect(readFileSync(join(out, 'snapshots', 'openarena-shop.json'), 'utf8')).toBe('{"throughSeq":42}');
    expect(backupInfo(out)).toMatchObject({ eventKey: 'shop', throughSeq: 42 });
    expect(await store.setTarget(join(dir, 'usb2'), 'USB', ev)).toEqual([]);
    expect(store.target()).toMatchObject({ label: 'USB', isDefault: false });
    expect(store.targetWarnings(ev)).not.toContain(BACKUP_SAYS.onThisComputer);
  });

  it('puts the event folder back when the copy fails', () => {
    const ev = eventFolder('e3', '{"seq":1,"original":true}\n');
    const bad = join(dir, 'bad-backup');
    mkdirSync(join(bad, 'logs'), { recursive: true });
    writeFileSync(join(bad, 'logs', 'openarena-shop.ndjson'), '{"seq":1}\n');
    // event.json as a folder makes the copy fail part way.
    mkdirSync(join(bad, 'event.json'));
    const r = restoreFromBackup(bad, ev, { moveAside: true });
    expect(r).toEqual({ ok: false, problems: [BACKUP_SAYS.copyFailed], movedTo: null });
    expect(readFileSync(join(ev, 'logs', 'openarena-shop.ndjson'), 'utf8')).toContain('original');
    expect(readdirSync(dir).some((n) => n.startsWith('e3-before-restore-'))).toBe(false);
  });

  /** A restore staged for `ev`, whose copy Windows does not let into its place. */
  const failing = async (name: string, ev: string) => {
    const bad = eventFolder(`${name}-usb`);
    const m = join(dir, `${name}-m`);
    mkdirSync(m, { recursive: true });
    const stager = new RestoreStager(m, ev);
    await stager.stage({ path: bad, label: 'usb', eventKey: 'shop', writtenAt: null, throughSeq: null });
    stager.restarts(true);
    stager.onCleanClose(true);
    return { stager, apply: () => applyStagedRestore(m, ev) };
  };

  it('copies the event folder back when Windows does not let it move back', async () => {
    const ev = eventFolder('e5', '{"seq":1,"original":true}\n');
    const { stager, apply } = await failing('e5', ev);
    refuse.rename = /(\.restoring-e5|e5-before-restore-\d+) > /;
    expect(apply()).toMatchObject({ ok: false, problems: [BACKUP_SAYS.swapFailed] });
    expect(readFileSync(join(ev, 'logs', 'openarena-shop.ndjson'), 'utf8')).toContain('original');
    expect(readFileSync(join(ev, 'event.json'), 'utf8')).toContain('shop');
    expect(stager.lastFailure()!.keptIn).toBeUndefined();
  });

  it('names the folder the event is in when it cannot be put back at all', async () => {
    const ev = eventFolder('e6', '{"seq":1,"original":true}\n');
    const { stager, apply } = await failing('e6', ev);
    refuse.rename = /(\.restoring-e6|e6-before-restore-\d+) > /;
    refuse.copy = true;
    expect(apply()).toMatchObject({ ok: false });
    const kept = readdirSync(dir).find((n) => n.startsWith('e6-before-restore-'))!;
    expect(stager.lastFailure()).toMatchObject({ from: 'usb', keptIn: kept });
    expect(readFileSync(join(dir, kept, 'logs', 'openarena-shop.ndjson'), 'utf8')).toContain('original');
    // The next start tries again.
    refuse.rename = null;
    refuse.copy = false;
    expect(apply()).toMatchObject({ ok: false });
    expect(existsSync(join(dir, kept))).toBe(false);
    expect(readFileSync(join(ev, 'logs', 'openarena-shop.ndjson'), 'utf8')).toContain('original');
    expect(stager.lastFailure()!.keptIn).toBeUndefined();
    // Still the first reason: nothing stopped in the middle of it.
    expect(stager.lastFailure()!.problems).toEqual([BACKUP_SAYS.swapFailed]);
  });

  it('says why the copy failed: no room on this computer, or a file of the backup in use', () => {
    const from = eventFolder('e9-backup');
    const ev = eventFolder('e9');
    refuse.rename = /restoring-e9.*event\.json$/;
    for (const [code, says] of [['ENOSPC', BACKUP_SAYS.diskFull], ['EBUSY', BACKUP_SAYS.inUse], ['EIO', BACKUP_SAYS.copyFailed]] as const) {
      refuse.code = code;
      expect(restoreFromBackup(from, ev, { moveAside: true }).problems).toEqual([says]);
    }
  });

  it('puts the event folder back when the last step of a restore cannot be written', () => {
    const from = eventFolder('e7-backup');
    const ev = eventFolder('e7', '{"seq":1,"original":true}\n');
    refuse.rename = new RegExp(`${RESTORE_MARKER}$`);
    expect(restoreFromBackup(from, ev, { moveAside: true })).toMatchObject({ ok: false, problems: [BACKUP_SAYS.copyFailed], movedTo: null });
    expect(readFileSync(join(ev, 'logs', 'openarena-shop.ndjson'), 'utf8')).toContain('original');
  });

  it('marks the folder as restored before anything is copied, so a restore that is cut off never looks like a damaged log', () => {
    const from = eventFolder('e8-backup');
    const ev = eventFolder('e8', '{"seq":1,"original":true}\n');
    const copy = join(dir, '.restoring-e8');
    const marked: Array<[string, boolean]> = [];
    refuse.onRename = (to) => void (/(ndjson|event\.json)$/.test(to) && marked.push([to.slice(copy.length + 1), existsSync(join(copy, RESTORE_MARKER))]));
    expect(restoreFromBackup(from, ev, { moveAside: true }).ok).toBe(true);
    expect(marked).toEqual([[join('logs', 'openarena-shop.ndjson'), true], ['event.json', true]]);
    // A copy that fails into an empty folder leaves no mark.
    const spare = join(dir, 'e8-spare');
    mkdirSync(spare);
    refuse.onRename = null;
    refuse.rename = /e8-spare.*event\.json$/;
    expect(restoreFromBackup(from, spare).ok).toBe(false);
    expect(existsSync(join(spare, RESTORE_MARKER))).toBe(false);
  });

  it('keeps an event folder with setup files but no log when the copy fails', () => {
    const ev = join(dir, 'e4');
    mkdirSync(ev, { recursive: true });
    writeFileSync(join(ev, 'event.json'), '{"eventKey":"kept"}');
    writeFileSync(join(ev, 'teams.json'), '[]');
    const bad = join(dir, 'bad-backup-2');
    mkdirSync(join(bad, 'logs'), { recursive: true });
    writeFileSync(join(bad, 'logs', 'openarena-shop.ndjson'), '{"seq":1}\n');
    mkdirSync(join(bad, 'event.json'));
    const r = restoreFromBackup(bad, ev, { moveAside: true });
    expect(r).toEqual({ ok: false, problems: [BACKUP_SAYS.copyFailed], movedTo: null });
    expect(readFileSync(join(ev, 'event.json'), 'utf8')).toContain('kept');
    expect(existsSync(join(ev, 'teams.json'))).toBe(true);
    expect(existsSync(join(ev, 'logs'))).toBe(false);
    expect(readdirSync(dir).some((n) => n.startsWith('e4-before-restore-'))).toBe(false);
  });
});

describe('a backup that already holds a log', () => {
  const lines = (tag: string, n: number, from = 1) => Array.from({ length: n }, (_, i) => `{"seq":${from + i},"id":"${tag}-${from + i}"}\n`).join('');
  const logOf = (at: string) => readFileSync(join(at, 'logs', 'openarena-shop.ndjson'), 'utf8');
  let n = 0;
  const setup = () => {
    n += 1;
    const usb = join(dir, `usb-kept-${n}`);
    const store = (who: string) => {
      const m = join(dir, `m-kept-${n}-${who}`);
      mkdirSync(m, { recursive: true });
      return new BackupStore(m, { defaultPath: usb });
    };
    const grow = (ev: string, text: string) => writeFileSync(join(ev, 'logs', 'openarena-shop.ndjson'), text);
    return { base: join(usb, backupFolderName('shop')), store, grow, event: (who: string, log: string) => eventFolder(`kept-${n}-${who}`, log) };
  };

  it('never replaces another event with the same key, writes beside it, and says so', async () => {
    const { base, store, event, grow } = setup();
    await write(store('old'), event('old', lines('old', 500)), 500);
    const spare = event('spare', lines('new', 3));
    const s = store('spare');
    expect(await write(s, spare, 3)).toMatchObject({ ok: true });
    expect(logOf(base)).toBe(lines('old', 500));
    expect(backupInfo(base).throughSeq).toBe(500);
    expect(logOf(`${base}-2`)).toBe(lines('new', 3));
    expect(s.kept()).toMatchObject({ path: base, throughSeq: 500 });
    expect(s.targetWarnings(spare).join(' ')).toContain(backupFolderName('shop'));
    // A new event that grows past the old one still never replaces it, and keeps its own folder, also after a restart.
    grow(spare, lines('new', 900));
    expect((await write(store('spare'), spare, 900)).ok).toBe(true);
    expect(logOf(base)).toBe(lines('old', 500));
    expect(logOf(`${base}-2`)).toBe(lines('new', 900));
    expect(existsSync(`${base}-3`)).toBe(false);
  });

  it('never replaces a longer log of the same event, or one that went another way', async () => {
    const { base, store, event, grow } = setup();
    await write(store('a'), event('a', lines('a', 100)), 100);
    const behind = event('behind', lines('a', 40));
    const s = store('behind');
    await write(s, behind, 40);
    expect(logOf(base)).toBe(lines('a', 100));
    // The same first 40 entries, then its own: longer now, but the backup holds 60 entries it does not.
    grow(behind, lines('a', 40) + lines('b', 200, 41));
    await write(s, behind, 240);
    expect(logOf(base)).toBe(lines('a', 100));
    expect(logOf(`${base}-2`)).toBe(lines('a', 40) + lines('b', 200, 41));
  });

  it('keeps one folder for an event that goes on, and for one restored from that folder', async () => {
    const { base, store, event, grow } = setup();
    const ev = event('a', lines('a', 10));
    const s = store('a');
    for (const len of [10, 11, 11, 60]) {
      grow(ev, lines('a', len));
      expect((await write(s, ev, len)).ok).toBe(true);
      expect(logOf(base)).toBe(lines('a', len));
    }
    const spare = join(dir, `kept-${n}-restored`);
    expect(restoreFromBackup(base, spare).ok).toBe(true);
    grow(spare, lines('a', 60) + lines('r', 5, 61));
    const r = store('spare');
    expect((await write(r, spare, 65)).ok).toBe(true);
    expect(logOf(base)).toBe(lines('a', 60) + lines('r', 5, 61));
    expect(r.kept()).toBeNull();
    expect(existsSync(`${base}-2`)).toBe(false);
    // The old computer comes back: its shorter record does not replace the event that went on.
    await write(s, ev, 60);
    expect(logOf(base)).toBe(lines('a', 60) + lines('r', 5, 61));
  });

  it('goes on in the numbered folder an event was restored from', async () => {
    const { base, store, event, grow } = setup();
    await write(store('old'), event('old', lines('old', 9)), 9);
    await write(store('b'), event('b', lines('b', 5)), 5);
    const spare = join(dir, `kept-${n}-restored`);
    restoreFromBackup(`${base}-2`, spare);
    grow(spare, lines('b', 6));
    await write(store('c'), spare, 6);
    expect(logOf(`${base}-2`)).toBe(lines('b', 6));
    expect(existsSync(`${base}-3`)).toBe(false);
  });

  it('replaces its own backup that ends in a partial entry', async () => {
    const { base, store, event, grow } = setup();
    const ev = event('a', `${lines('a', 4)}{"seq":5,"id"`);
    await write(store('a'), ev, 4);
    grow(ev, lines('a', 5));
    await write(store('a'), ev, 5);
    expect(logOf(base)).toBe(lines('a', 5));
  });

  it('does not write over a log it cannot check, and leaves it as it was', async () => {
    const { base, store, event } = setup();
    // A folder where the log file goes cannot be read as a log.
    mkdirSync(join(base, 'logs', 'openarena-shop.ndjson'), { recursive: true });
    expect((await write(store('a'), event('a', lines('a', 2)), 2)).ok).toBe(true);
    expect(logOf(`${base}-2`)).toBe(lines('a', 2));
  });
});

describe('a staged restore', () => {
  const machine = join(dir, 'machine');
  mkdirSync(machine, { recursive: true });

  async function backupOf(name: string): Promise<string> {
    const src = eventFolder(`${name}-src`, '{"seq":1,"restored":true}\n');
    const m = join(dir, `${name}-m`);
    mkdirSync(m, { recursive: true });
    const store = new BackupStore(m, { defaultPath: join(dir, `${name}-bk`) });
    await write(store, src, 1);
    return join(dir, `${name}-bk`, backupFolderName('shop'));
  }

  it('runs only after the restart of its own button, and stays ready after any other stop', async () => {
    const ev = eventFolder('live');
    const from = await backupOf('a');
    const stager = new RestoreStager(machine, ev);
    expect((await stager.stage({ path: from, label: 'usb', eventKey: 'shop', writtenAt: null, throughSeq: 1 })).armed).toBe(true);
    // A power cut before the button, or right after it: still staged, and ready for the button of the next run.
    stager.restarts(true);
    expect(new RestoreStager(machine, ev).staged()?.armed).toBe(true);
    expect(applyStagedRestore(machine, ev)).toBeNull();
    expect(existsSync(join(machine, RESTORE_PENDING))).toBe(true);
    stager.onCleanClose(false);
    expect(existsSync(join(machine, RESTORE_GO))).toBe(false);
    // An ordinary close and start, and one after a refused restart.
    for (const close of [new RestoreStager(machine, ev), stager]) {
      close.restarts(false);
      close.onCleanClose(true);
      expect(applyStagedRestore(machine, ev)).toBeNull();
      expect(new RestoreStager(machine, ev).staged()?.armed).toBe(true);
    }
    stager.restarts(true);
    stager.onCleanClose(true);
    expect(existsSync(join(machine, RESTORE_GO))).toBe(true);
    expect(applyStagedRestore(machine, ev)).toMatchObject({ ok: true, from: 'usb' });
    expect(existsSync(join(machine, RESTORE_PENDING))).toBe(false);
    expect(existsSync(join(machine, RESTORE_GO))).toBe(false);
    expect(existsSync(join(ev, RESTORE_MARKER))).toBe(true);
    expect(readFileSync(join(ev, 'logs', 'openarena-shop.ndjson'), 'utf8')).toContain('restored');
  });

  it('restores a backup with read only files, and the restored files can be written', async () => {
    const ev = eventFolder('protected');
    const from = await backupOf('protected');
    const files = ['event.json', join('logs', 'openarena-shop.ndjson')];
    for (const f of files) chmodSync(join(from, f), 0o444);
    const stager = new RestoreStager(machine, ev);
    await stager.stage({ path: from, label: 'usb', eventKey: 'shop', writtenAt: null, throughSeq: 1 });
    stager.restarts(true);
    stager.onCleanClose(true);
    expect(applyStagedRestore(machine, ev)).toMatchObject({ ok: true });
    expect(readFileSync(join(ev, files[1]!), 'utf8')).toContain('restored');
    for (const f of files) accessSync(join(ev, f), constants.W_OK);
    for (const f of files) chmodSync(join(from, f), 0o666);
  });

  it('never applies an older file with no id', async () => {
    const ev = eventFolder('legacy');
    writeFileSync(join(machine, RESTORE_PENDING), JSON.stringify({ path: await backupOf('b'), dataDir: ev }));
    writeFileSync(join(machine, RESTORE_GO), JSON.stringify({ id: 'anything' }));
    expect(applyStagedRestore(machine, ev)).toBeNull();
    expect(existsSync(join(machine, RESTORE_PENDING))).toBe(true);
    rmSync(join(machine, RESTORE_PENDING));
  });

  it('reports a failed apply, keeps it staged, and cancel clears it all', async () => {
    const ev = eventFolder('fails');
    const bad = join(dir, 'bad-staged');
    mkdirSync(join(bad, 'logs'), { recursive: true });
    writeFileSync(join(bad, 'logs', 'openarena-shop.ndjson'), '{"seq":1}\n');
    mkdirSync(join(bad, 'event.json'));
    const stager = new RestoreStager(machine, ev);
    await stager.stage({ path: bad, label: 'usb', eventKey: 'shop', writtenAt: null, throughSeq: null });
    stager.restarts(true);
    stager.onCleanClose(true);
    expect(applyStagedRestore(machine, ev)).toMatchObject({ ok: false, problems: [BACKUP_SAYS.copyFailed] });
    expect(stager.lastFailure()).toMatchObject({ from: 'usb', problems: [BACKUP_SAYS.copyFailed] });
    expect(existsSync(join(machine, RESTORE_PENDING))).toBe(true);
    // It ran and failed, so it is prepared again first.
    expect(new RestoreStager(machine, ev).staged()?.armed).toBe(false);
    expect(await stager.cancel()).toBe(true);
    for (const f of [RESTORE_PENDING, RESTORE_GO, RESTORE_RESULT]) expect(existsSync(join(machine, f))).toBe(false);
    expect(await stager.cancel()).toBe(false);
  });
});
