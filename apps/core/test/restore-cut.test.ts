// A restore that is cut off: the computer or the core stops before any one file step. The next start finds a whole event, old or new, and says which.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { RESTORE_MARKER, RESTORE_PENDING, RestoreStager, applyStagedRestore } from '../src/allinone/backup.js';
import type { CoreConfig } from '../src/config.js';
import { resolveEventFolder } from '../src/desk/library.js';

/** `left`: file steps until the stop. After it every change fails, as for a process that is gone. `locked`: renames Windows refuses. */
const power = vi.hoisted(() => ({ left: Infinity, steps: 0, locked: null as RegExp | null }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const step = () => {
    power.steps += 1;
    if (power.left <= 0) throw Object.assign(new Error('stopped'), { code: 'STOPPED' });
    power.left -= 1;
  };
  const cut = <A extends unknown[], R>(fn: (...a: A) => R) => (...a: A): R => {
    step();
    return fn(...a);
  };
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      step();
      if (power.locked?.test(`${from} > ${to}`)) throw Object.assign(new Error('locked'), { code: 'EPERM' });
      fs.renameSync(from, to);
    },
    copyFileSync: cut(fs.copyFileSync),
    cpSync: cut(fs.cpSync),
    rmSync: cut(fs.rmSync),
    rmdirSync: cut(fs.rmdirSync),
    mkdirSync: cut(fs.mkdirSync),
    writeSync: cut(fs.writeSync as (...a: unknown[]) => number),
  };
});

const dir = mkdtempSync(join(tmpdir(), 'openarena-cut-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
// No waiting between the tries of a refused rename.
vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');

const FILES = { [join('logs', 'a.ndjson')]: 'log', [join('snapshots', 's.json')]: 'snap', 'event.json': 'event', 'teams.json': 'teams' };
function fill(at: string, tag: string): void {
  for (const part of ['logs', 'snapshots']) mkdirSync(join(at, part), { recursive: true });
  for (const [f, text] of Object.entries(FILES)) writeFileSync(join(at, f), `${tag} ${text}`);
}
/** Whose files a folder has: 'old', 'new', 'nothing', or what is wrong with it. */
function holds(at: string): string {
  if (!existsSync(at) || readdirSync(at).length === 0) return 'nothing';
  const texts = Object.keys(FILES).map((f) => (existsSync(join(at, f)) ? readFileSync(join(at, f), 'utf8') : `${f} missing`));
  const tags = new Set(texts.map((t) => t.split(' ')[0]));
  return tags.size === 1 && !texts.some((t) => t.endsWith('missing')) ? [...tags][0]! : `half: ${texts.join(', ')}`;
}

let n = 0;
async function setup() {
  n += 1;
  const root = join(dir, String(n), 'events');
  const machine = join(dir, String(n), 'machine');
  const event = join(root, 'shop');
  const backup = join(dir, String(n), 'usb');
  fill(event, 'old');
  fill(backup, 'new');
  mkdirSync(machine, { recursive: true });
  writeFileSync(join(machine, 'library.json'), JSON.stringify({ version: 1, roots: { [root]: { version: 1, current: 'shop', openedAt: {}, openMarker: null, made: [] } } }));
  const stager = new RestoreStager(machine, event);
  await stager.stage({ path: backup, label: 'usb', eventKey: 'shop', writtenAt: null, throughSeq: null });
  stager.restarts(true);
  stager.onCleanClose(true);
  /** What a start does up to the point where it opens the event. */
  const start = () => {
    const opened = resolveEventFolder({ dataDir: join(root, 'unused'), settingsDir: machine, eventsDir: root, pinned: false, eventKey: 'x' } as CoreConfig);
    mkdirSync(opened.dataDir, { recursive: true });
    return { opened, outcome: applyStagedRestore(machine, opened.dataDir) };
  };
  /** The event's folder, or the one beside it that a restore moved aside. */
  const everywhere = () => readdirSync(root).filter((f) => !f.startsWith('.')).map((f) => holds(join(root, f)));
  return { root, machine, event, backup, stager, start, everywhere };
}

/** Starts, stopped before file step `at`. True when the stop came before the end. */
function stopped(at: number, start: () => unknown): boolean {
  power.steps = 0;
  power.left = at;
  try {
    start();
  } catch (err) {
    if ((err as { code?: string }).code !== 'STOPPED') throw err;
  } finally {
    power.left = Infinity;
  }
  return power.steps > at;
}

describe('a restore that is cut off', () => {
  it.each([
    ['and nothing else goes wrong', null],
    ['while Windows does not let the backup go in place', /\.restoring-shop > /],
    ['while Windows lets neither the backup nor the event go in place', /(\.restoring-shop|-before-restore-\d+) > /],
  ])('before any file step, %s: the next start has a whole event and says which', async (_name, locked) => {
    const seen = new Set<string>();
    let cuts = 0;
    for (let at = 0; ; at += 1) {
      const s = await setup();
      power.locked = locked;
      const cut = stopped(at, s.start);
      expect(s.everywhere(), `after a stop before step ${at}`).toContain('old');
      power.locked = null;
      const where = `the start after a stop before step ${at}`;
      const { opened, outcome } = s.start();
      expect(opened.dataDir, where).toBe(s.event);
      expect(s.everywhere(), where).toContain('old');
      const now = holds(s.event);
      expect(['old', 'new'], where).toContain(now);
      // Results from a backup always wait for the head referee.
      expect(existsSync(join(s.event, RESTORE_MARKER)), where).toBe(now === 'new');
      const said = s.stager.lastFailure();
      if (now === 'new') {
        expect(said, where).toBeNull();
        expect(existsSync(join(s.machine, RESTORE_PENDING)), where).toBe(false);
      } else {
        // Still staged, never run by itself, and ready for its button only when it never began.
        expect(s.stager.staged(), where).toMatchObject({ label: 'usb', armed: true });
        expect(new RestoreStager(s.machine, s.event).staged()?.armed, where).toBe(said === null);
        expect(said?.keptIn, where).toBeUndefined();
      }
      seen.add(`${now} ${outcome ? (outcome.ok ? 'finished' : 'failed') : 'none'}`);
      expect(readdirSync(s.root).filter((f) => f.startsWith('.')), where).toEqual([]);
      // Another start changes nothing.
      expect(s.start().outcome, where).toBeNull();
      expect(holds(s.event), where).toBe(now);
      if (!cut) break;
      cuts += 1;
    }
    expect(cuts).toBeGreaterThan(20);
    expect(seen).toContain('old failed');
  }, 120_000);

  it('copies nothing into the event folder before the backup is whole', async () => {
    const s = await setup();
    rmSync(join(s.backup, 'event.json'));
    mkdirSync(join(s.backup, 'event.json'));
    expect(s.start().outcome).toMatchObject({ ok: false });
    expect(holds(s.event)).toBe('old');
    expect(readdirSync(s.root)).toEqual(['shop']);
  });
});
