// F10: one core writes to an event folder at a time, and a core that crashed never blocks the next one.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { blankEvent } from '@openarena/domain';
import { CoreStartError, startCore } from '../src/core.js';
import { EventLibrary, LIBRARY_SAYS } from '../src/desk/library.js';
import { holdFolder, lockAddress } from '../src/folder-lock.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-lock-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const config = (dataDir: string, machine = 'machine') => ({ dataDir, settingsDir: join(dir, machine), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'shop-lock', program: 'ftc', version: 'test', lan: false });
const IN_USE = 'Another OpenArena on this computer already has this event open. Close the other OpenArena, then start this one again.';

describe('the event folder lock', () => {
  it('a second core refuses to open a live event, says what to do, and writes nothing; it opens once the first closes', async () => {
    const event = join(dir, 'event');
    const first = await startCore(config(event));
    const logs = () => readdirSync(join(event, 'logs')).map((f) => readFileSync(join(event, 'logs', f), 'utf8'));
    const before = logs();
    const second = await startCore(config(event, 'machine-2')).then(
      () => null,
      (err: unknown) => err,
    );
    expect(second).toBeInstanceOf(CoreStartError);
    expect((second as CoreStartError).messageId).toBe('boot.folderInUse');
    expect((second as Error).message).toBe(IN_USE);
    expect(logs()).toEqual(before);
    // By another path to the same folder too.
    symlinkSync(event, join(dir, 'link'), 'junction');
    await expect(startCore(config(join(dir, 'link'), 'machine-2'))).rejects.toThrow(IN_USE);
    // The first is untouched and still writes.
    expect(first.log.lastSeq).toBeGreaterThan(0);
    await first.close();
    const third = await startCore(config(event));
    await third.close();
  }, 20_000);

  it('says that a restore still runs when the core that holds the folder is in the middle of one', async () => {
    const event = join(dir, 'event');
    const m = join(dir, 'machine');
    mkdirSync(event);
    mkdirSync(m);
    const hold = await holdFolder(event);
    const why = () => startCore(config(event)).then(() => null, (err: CoreStartError) => err.messageId);
    const pending = (dataDir: string, run?: object) => writeFileSync(join(m, 'restore-pending.json'), JSON.stringify({ id: 'a', path: join(dir, 'usb'), dataDir, ...(run ? { run } : {}) }));
    const said: unknown[] = [];
    for (const [dataDir, run] of [[event, { step: 'copy', movedTo: null }], [event, undefined], [join(dir, 'other'), { step: 'copy', movedTo: null }]] as const) {
      pending(dataDir, run);
      said.push(await why());
    }
    await hold!.release();
    expect(said).toEqual(['boot.restoreRuns', 'boot.folderInUse', 'boot.folderInUse']);
  }, 20_000);

  it('a start that fails lets the folder go', async () => {
    const other = await startCore(config(join(dir, 'other'), 'machine-2'));
    await expect(startCore({ ...config(join(dir, 'event')), port: other.port })).rejects.toMatchObject({ messageId: 'boot.portInUse' });
    const core = await startCore(config(join(dir, 'event')));
    await core.close();
    await other.close();
  }, 20_000);

  it('two starts at the same moment give one core', async () => {
    const event = join(dir, 'event');
    mkdirSync(event);
    const holds = await Promise.all([holdFolder(event, 300), holdFolder(event, 300), holdFolder(event, 300)]);
    expect(holds.filter((h) => h !== null)).toHaveLength(1);
    await holds.find((h) => h !== null)!.release();
    const again = await holdFolder(event, 300);
    expect(again).not.toBeNull();
    await again!.release();
  });

  it('a core that was killed leaves nothing that blocks the next start', async () => {
    const event = join(dir, 'event');
    mkdirSync(event);
    // The child holds the same address the lock uses, as a killed core would.
    const child = spawn(process.execPath, ['-e', `require('node:net').createServer().listen(${JSON.stringify(await lockAddress(event))}, () => console.log('held')); setInterval(() => {}, 1000)`], { stdio: ['ignore', 'pipe', 'inherit'] });
    await once(child.stdout, 'data');
    expect(await holdFolder(event, 300)).toBeNull();
    const gone = once(child, 'exit');
    child.kill('SIGKILL');
    await gone;
    const next = await holdFolder(event, 2000);
    expect(next).not.toBeNull();
    await next!.release();
  }, 20_000);

  it('is one lock for every system user, so a core started with sudo finds it too', async () => {
    const uid = process.getuid;
    try {
      const as = (n: number) => {
        process.getuid = () => n;
        return lockAddress(dir, 'linux');
      };
      expect(await as(0)).toBe(await as(1000));
    } finally {
      if (uid) process.getuid = uid;
      else delete process.getuid;
    }
  });

  it.runIf(process.platform !== 'win32')('another system user can ask whether a core answers', async () => {
    const hold = (await holdFolder(dir))!;
    expect(statSync(await lockAddress(dir)).mode & 0o222).toBe(0o222);
    await hold.release();
  });

  it('follows the folder when a restore puts a new one in its place', async () => {
    const event = join(dir, 'event');
    mkdirSync(event);
    const hold = (await holdFolder(event))!;
    renameSync(event, `${event}-before-restore-1`);
    mkdirSync(event);
    expect(await hold.follow()).toBe(true);
    expect(await holdFolder(event, 200)).toBeNull();
    const old = await holdFolder(`${event}-before-restore-1`, 200);
    expect(old).not.toBeNull();
    await old!.release();
    await hold.release();
  });
});

describe('an event another core has open', () => {
  it('is never opened from this one, and never deleted', async () => {
    const root = join(dir, 'events');
    const write = (id: string) => {
      mkdirSync(join(root, id), { recursive: true });
      writeFileSync(join(root, id, 'event.json'), JSON.stringify({ ...blankEvent(), eventKey: id, name: id, wizardCompletedAt: '2026-12-20T12:00:00.000Z', programId: 'ftc' }));
    };
    write('shop-a');
    write('shop-b');
    const library = new EventLibrary({ root, machineDir: join(dir, 'machine') });
    await library.setCurrent('shop-a', null);
    const core = await startCore(config(join(root, 'shop-a')), { library, currentId: 'shop-a' });
    const other = await startCore(config(join(root, 'shop-b'), 'machine-2'));
    expect(await core.switchEvent({ kind: 'open', id: 'shop-b' }, 'admin')).toMatchObject({ ok: false, status: 409, says: LIBRARY_SAYS.inUse });
    expect(core.log.events.map((e) => e.type)).not.toContain('desk.event.closed');
    expect(await core.deleteEvent('shop-b', 'admin')).toMatchObject({ ok: false, status: 409, says: LIBRARY_SAYS.inUse });
    expect(existsSync(join(root, 'shop-b', 'event.json'))).toBe(true);
    await other.close();
    expect(await core.deleteEvent('shop-b', 'admin')).toMatchObject({ ok: true });
    await core.close();
  }, 30_000);
});
