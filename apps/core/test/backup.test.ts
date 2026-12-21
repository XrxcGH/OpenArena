import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { BACKUP_SAYS, BackupStore, RESTORE_GO, RESTORE_MARKER, RESTORE_PENDING, RESTORE_RESULT, RestoreStager, applyStagedRestore, backupFolderName, backupInfo, isInside, restoreFromBackup, sameDrive } from '../src/allinone/backup.js';

const dir = mkdtempSync(join(tmpdir(), 'openarena-backup-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function eventFolder(name: string, log = '{"seq":1}\n'): string {
  const ev = join(dir, name);
  mkdirSync(join(ev, 'logs'), { recursive: true });
  writeFileSync(join(ev, 'logs', 'openarena-shop.ndjson'), log);
  writeFileSync(join(ev, 'event.json'), '{"eventKey":"shop"}');
  return ev;
}

describe('backup folders', () => {
  it('tells drives and folders apart, without case on Windows', () => {
    expect(sameDrive('C:\\a', 'c:\\b', 'win32')).toBe(true);
    expect(sameDrive('C:\\a', 'E:\\b', 'win32')).toBe(false);
    if (process.platform !== 'win32') expect(sameDrive(mkdtempSync(join(tmpdir(), 'oa-a-')), mkdtempSync(join(tmpdir(), 'oa-b-')))).toBe(true);
    expect(isInside('C:\\Users\\X\\OpenArena\\events\\e1\\usb', 'c:\\users\\x\\openarena\\events\\e1', 'win32')).toBe(true);
    expect(isInside('C:\\Users\\X\\OpenArena\\events\\e10', 'c:\\users\\x\\openarena\\events\\e1', 'win32')).toBe(false);
  });

  it('refuses a folder inside the event folder or the events folder, and warns about the same drive', () => {
    const ev = eventFolder('events/e1');
    const store = new BackupStore(join(dir, 'm1'));
    mkdirSync(join(dir, 'm1'), { recursive: true });
    expect(store.setTarget(join(ev, 'usb'), 'USB', ev, join(dir, 'events'))).toEqual([BACKUP_SAYS.insideEvent]);
    expect(store.setTarget(join(dir, 'events', 'spare'), 'USB', ev, join(dir, 'events'))).toEqual([BACKUP_SAYS.insideLibrary]);
    expect(store.setTarget(join(dir, 'beside'), 'Beside', ev, join(dir, 'events'))).toEqual([]);
    expect(store.targetWarnings(ev)).toEqual([BACKUP_SAYS.sameDrive]);
  });

  it('backs up to this computer until a folder is chosen, and records the log entry it reached', () => {
    const ev = eventFolder('e2');
    mkdirSync(join(dir, 'm2'), { recursive: true });
    const store = new BackupStore(join(dir, 'm2'), { defaultPath: join(dir, 'default-backups') });
    expect(store.target()).toMatchObject({ label: 'This computer', isDefault: true });
    expect(store.targetWarnings(ev)).toContain(BACKUP_SAYS.onThisComputer);
    expect(store.write(ev, 'shop', 42).ok).toBe(true);
    const out = join(dir, 'default-backups', backupFolderName('shop'));
    expect(backupInfo(out)).toMatchObject({ eventKey: 'shop', throughSeq: 42 });
    expect(store.setTarget(join(dir, 'usb2'), 'USB', ev)).toEqual([]);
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

describe('a staged restore', () => {
  const machine = join(dir, 'machine');
  mkdirSync(machine, { recursive: true });

  function backupOf(name: string): string {
    const src = eventFolder(`${name}-src`, '{"seq":1,"restored":true}\n');
    const m = join(dir, `${name}-m`);
    mkdirSync(m, { recursive: true });
    const store = new BackupStore(m, { defaultPath: join(dir, `${name}-bk`) });
    store.write(src, 'shop', 1);
    return join(dir, `${name}-bk`, backupFolderName('shop'));
  }

  it('runs only after a clean stop the operator chose', () => {
    const ev = eventFolder('live');
    const from = backupOf('a');
    const stager = new RestoreStager(machine, ev);
    expect(stager.stage({ path: from, label: 'usb', eventKey: 'shop', writtenAt: null, throughSeq: 1 }).armed).toBe(true);
    // A new stager is a new run: a crash restart is never armed.
    expect(new RestoreStager(machine, ev).staged()?.armed).toBe(false);
    expect(applyStagedRestore(machine, ev)).toBeNull();
    expect(existsSync(join(machine, RESTORE_PENDING))).toBe(true);
    stager.onCleanClose(false);
    expect(existsSync(join(machine, RESTORE_GO))).toBe(false);
    stager.onCleanClose(true);
    expect(existsSync(join(machine, RESTORE_GO))).toBe(true);
    expect(applyStagedRestore(machine, ev)).toMatchObject({ ok: true, from: 'usb' });
    expect(existsSync(join(machine, RESTORE_PENDING))).toBe(false);
    expect(existsSync(join(machine, RESTORE_GO))).toBe(false);
    expect(existsSync(join(ev, RESTORE_MARKER))).toBe(true);
    expect(readFileSync(join(ev, 'logs', 'openarena-shop.ndjson'), 'utf8')).toContain('restored');
  });

  it('never applies an older file with no id', () => {
    const ev = eventFolder('legacy');
    writeFileSync(join(machine, RESTORE_PENDING), JSON.stringify({ path: backupOf('b'), dataDir: ev }));
    writeFileSync(join(machine, RESTORE_GO), JSON.stringify({ id: 'anything' }));
    expect(applyStagedRestore(machine, ev)).toBeNull();
    expect(existsSync(join(machine, RESTORE_PENDING))).toBe(true);
    rmSync(join(machine, RESTORE_PENDING));
  });

  it('reports a failed apply, keeps it staged, and cancel clears it all', () => {
    const ev = eventFolder('fails');
    const bad = join(dir, 'bad-staged');
    mkdirSync(join(bad, 'logs'), { recursive: true });
    writeFileSync(join(bad, 'logs', 'openarena-shop.ndjson'), '{"seq":1}\n');
    mkdirSync(join(bad, 'event.json'));
    const stager = new RestoreStager(machine, ev);
    stager.stage({ path: bad, label: 'usb', eventKey: 'shop', writtenAt: null, throughSeq: null });
    stager.onCleanClose(true);
    expect(applyStagedRestore(machine, ev)).toMatchObject({ ok: false, problems: [BACKUP_SAYS.copyFailed] });
    expect(stager.lastFailure()).toMatchObject({ from: 'usb', problems: [BACKUP_SAYS.copyFailed] });
    expect(existsSync(join(machine, RESTORE_PENDING))).toBe(true);
    expect(stager.cancel()).toBe(true);
    for (const f of [RESTORE_PENDING, RESTORE_GO, RESTORE_RESULT]) expect(existsSync(join(machine, f))).toBe(false);
    expect(stager.cancel()).toBe(false);
  });
});
