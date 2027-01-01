/**
 * The event library: one folder per event under the events root, and
 * library.json in the machine settings folder, which names the event that
 * opens at the next start.
 *
 * With no event open, the core runs on a lobby folder in the machine settings
 * folder with the event key 'home', so Stop All, the emergency banner, and
 * sign-in still work and log somewhere.
 */

import { keepDamaged, parseObject, readIfThere } from './machine.js';
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { blankEvent, type EventLibraryInfo, type EventSummary, type StoredEvent } from '@openarena/domain';
import { keepRestorePlace } from '../allinone/backup.js';
import type { CoreConfig } from '../config.js';
import { EventFolder, FOLDER_PARTS, Line, atomicWrite, atomicWriteLater, existsLater, jsonText, renameLater } from '../folder.js';
import { firstEntryId, streamFileName } from '../log.js';
import { HOUSEKEEPING_TYPES, addsNothing, scoredMatches } from '../log-compare.js';
import type { OtherEvent } from '../update-hold.js';
import { eventInLog, isSettings } from './eventStore.js';

/** The lobby's event key: its stream (openarena:home) never matches a real or an unconfigured event. */
export const LOBBY_KEY = 'home';

/** Folder names the library makes and accepts. Never a path, never a name with a slash or a dot. */
export const EVENT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,199}$/;

/**
 * A restore moves the old folder aside as <id>-before-restore-<time>. The name says only where it came from: a
 * restore can put another event in <id>, or an older state of the same one, so what is inside decides whose copy it
 * is (sameEvent), and whether it is only a copy (addsNothing).
 */
const RESTORE_COPY = /-before-restore-(\d+)$/;

/** Where delete() moves an event before its files go: .deleting-<id>-<six random characters>. Never listed. */
const DELETING = /^\.deleting-([a-z0-9][a-z0-9-]{0,199})-[A-Za-z0-9]{6}$/;

/** In a .deleting folder: the copies delete() proved to be that event's. An earlier version went by their names and left no list. */
const PROVEN = 'proven.json';

/** How long clearDeleted() keeps trying a file that is in use, while the person waits for the answer. */
const CLEAR_FOR_MS = 1000;

/** The folder an install before the Events home always opened. */
const DEFAULT_EVENT_ID = 'default';

/** Puts an event's name and folder in a sentence from the message catalog. */
export const fillEvent = (text: string, event: { name: string; folder: string }): string => text.replaceAll('{event}', () => event.name).replaceAll('{folder}', () => event.folder);

export const LIBRARY_SAYS = {
  pinned: 'This run opens one event folder, so it cannot switch events. Start OpenArena without OPENARENA_DATA_DIR to use the Events list.',
  demo: 'The demo opens its own event. Close OpenArena to leave it.',
  unknown: 'OpenArena cannot find that event. Reload the Events list.',
  current: 'That event is already open.',
  inUse: 'Another OpenArena on this computer has that event open. Close the other OpenArena first.',
  damaged: "OpenArena cannot read that event's settings file. Show its folder and check event.json.",
  duplicateKey: (key: string) => `Another event on this computer uses the key ${key}. Move one of the two event folders out of the events folder first.`,
  keyTaken: (key: string) => `Another event on this computer uses the key ${key}. Pick another key.`,
  emergency: 'The emergency banner is up. Clear it first, so no screen drops it without someone deciding to.',
  noEvent: 'No event is open. Open an event or set up a new one first.',
  switching: 'OpenArena is already closing this event. Wait for the core to restart.',
  alreadyHome: 'No event is open, so there is nothing to close.',
  benchRunning: 'A bench test is running. Press Stop test first.',
  deleteConfirm: 'Confirm the delete in the dialog first.',
  deleteOpen: 'That event is open. Close it first, then delete it from the Events list.',
  deleteLinked: "That event's folder is a link to a folder somewhere else, so OpenArena does not delete it. Remove the link from the events folder yourself.",
  deleteHoldsBackups: "The backup folder is inside that event's folder. Set another backup folder first, so no backup is deleted.",
  deleteFailed: 'OpenArena could not delete that event, so it is still here. Close any program or window that has its folder open, then try again.',
  cannotMake: 'OpenArena could not make a folder for the new event. Check that the events folder is writable.',
} as const;

interface OpenMarker {
  /** The event the marker is for; another event never takes it. */
  id: string;
  fromEventKey: string | null;
  byRole: string;
}

interface LibraryFile {
  version: 1;
  current: string | null;
  openedAt: Record<string, string>;
  openMarker: OpenMarker | null;
  /** Folders this library made, so one still in setup is listed before its first save. */
  made: string[];
}

const LOG_ONLY_TYPES = new Set(['log.opened', 'log.closed']);

/** True when a folder's logs hold anything past opening and closing. */
function hasLogActivity(dir: string): boolean {
  const logs = join(dir, 'logs');
  if (!existsSync(logs)) return false;
  try {
    for (const f of readdirSync(logs)) {
      if (!f.endsWith('.ndjson')) continue;
      for (const line of readFileSync(join(logs, f), 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const type = (JSON.parse(line) as { type?: unknown }).type;
          if (typeof type === 'string' && !LOG_ONLY_TYPES.has(type)) return true;
        } catch {
          // A torn last line is not activity.
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

/** Housekeeping an event nobody set up can log. */
const IDLE_TYPES = new Set([...HOUSEKEEPING_TYPES, 'desk.config.changed']);

/** True only when a folder is shown to hold nothing of an event: no settings, no teams, no exports, and only housekeeping in its logs. */
function holdsNothing(dir: string): boolean {
  try {
    for (const name of readdirSync(dir)) {
      if (name === 'snapshots') continue;
      if (!['logs', 'audit', 'exports'].includes(name)) return false;
      const files = readdirSync(join(dir, name));
      if (name !== 'logs' && files.length > 0) return false;
      if (name !== 'logs') continue;
      for (const f of files) {
        const lines = readFileSync(join(dir, name, f), 'utf8').split('\n').filter((l) => l.trim());
        if (lines.some((l) => !IDLE_TYPES.has((JSON.parse(l) as { type: string }).type))) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** The event key in a folder's event.json, or null when there is none or it cannot be read. */
function eventKeyOf(dir: string): string | null {
  try {
    const key = (JSON.parse(readFileSync(join(dir, 'event.json'), 'utf8')) as { eventKey?: unknown }).eventKey;
    return typeof key === 'string' && key ? key : null;
  } catch {
    return null;
  }
}

/** A folder's event.json. `damaged`: it is not settings. `unreadable`: it could not be read at all, such as while another program holds it. */
function readSettings(dir: string): Partial<StoredEvent> | 'damaged' | 'unreadable' {
  try {
    return settingsIn(readFileSync(join(dir, 'event.json'), 'utf8'));
  } catch {
    return 'unreadable';
  }
}

function settingsIn(text: string): Partial<StoredEvent> | 'damaged' {
  try {
    const read: unknown = JSON.parse(text);
    return isSettings(read) ? read : 'damaged';
  } catch {
    return 'damaged';
  }
}

/** What a folder's log says about its event, or null. Reads whole logs, so only for a folder whose event.json does not tell. */
function loggedEvent(dir: string): ReturnType<typeof eventInLog> {
  try {
    return eventInLog(new EventFolder(dir));
  } catch {
    return null;
  }
}

/** True when two folders are shown to hold one event: the same key, and logs that start with the same entry. */
function sameEvent(a: string, b: string): boolean {
  const key = eventKeyOf(a);
  if (!key || eventKeyOf(b) !== key) return false;
  const log = join('logs', streamFileName(`openarena:${key}`));
  const first = firstEntryId(join(a, log));
  return first !== null && firstEntryId(join(b, log)) === first;
}

/** The newest change time of anything in logs/, or null. */
function lastLogChange(dir: string): string | null {
  const logs = join(dir, 'logs');
  let newest = 0;
  try {
    for (const f of readdirSync(logs)) newest = Math.max(newest, statSync(join(logs, f)).mtimeMs);
  } catch {
    return null;
  }
  return newest > 0 ? new Date(newest).toISOString() : null;
}

/** lastLogChange in ms, or 0, without holding up the core's thread. */
async function lastLogChangeLater(dir: string): Promise<number> {
  const logs = join(dir, 'logs');
  let newest = 0;
  try {
    for (const f of await readdir(logs)) newest = Math.max(newest, (await stat(join(logs, f))).mtimeMs);
  } catch {
    return 0;
  }
  return newest;
}

/** How many bytes of log a folder has. */
function logSize(dir: string): number {
  const logs = join(dir, 'logs');
  try {
    return readdirSync(logs).reduce((sum, f) => sum + statSync(join(logs, f)).size, 0);
  } catch {
    return 0;
  }
}

/** When a restore moved a folder aside, from the time in its name. */
function keptAt(ms: number): { keptAt?: string } {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? {} : { keptAt: d.toISOString() };
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** True for a folder that is really there: never a symbolic link or a junction to somewhere else. */
function isRealDir(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export class EventLibrary {
  readonly root: string;
  readonly machineDir: string;
  /** The event library.json names, when this start could not open it: it is not open, and the next start tries it again. */
  notOpen: string | null = null;
  private readonly now: () => Date;
  /** For otherDays: whether the log of a folder with no event.json names an event. A whole log is read once, not every minute. */
  private readonly logged = new Map<string, { changed: number; event: boolean }>();
  /** The changes of library.json, one after another. */
  private readonly line = new Line();

  constructor(opts: { root: string; machineDir: string; now?: () => Date }) {
    this.root = opts.root;
    this.machineDir = opts.machineDir;
    this.now = opts.now ?? (() => new Date());
  }

  private get file(): string {
    return join(this.machineDir, 'library.json');
  }

  /** The whole file: one entry per events root, so a dev run (another root) never changes what the installed app opens. */
  private readAll(): Record<string, Partial<LibraryFile>> {
    // Only a missing file is empty: taken for empty, it would forget which event was open.
    const text = readIfThere(this.file);
    if (text === null) return {};
    const roots = this.roots(text);
    if (!roots) keepDamaged(this.machineDir, 'library.json');
    return roots ?? {};
  }

  private roots(text: string): Record<string, Partial<LibraryFile>> | null {
    const roots = parseObject<{ roots?: unknown }>(text)?.roots;
    return isSettings(roots) ? (roots as Record<string, Partial<LibraryFile>>) : null;
  }

  private read(): LibraryFile | null {
    return this.entry(this.readAll()[this.root]);
  }

  private parse(text: string): LibraryFile | null {
    return this.entry(this.roots(text)?.[this.root]);
  }

  private entry(raw: Partial<LibraryFile> | undefined): LibraryFile | null {
    if (!raw || typeof raw !== 'object') return null;
    return {
      version: 1,
      current: typeof raw.current === 'string' ? raw.current : null,
      openedAt: raw.openedAt && typeof raw.openedAt === 'object' ? raw.openedAt : {},
      openMarker: raw.openMarker ?? null,
      made: Array.isArray(raw.made) ? raw.made.filter((m): m is string => typeof m === 'string') : [],
    };
  }

  private load(): LibraryFile {
    return this.read() ?? { version: 1, current: null, openedAt: {}, openMarker: null, made: [] };
  }

  private textWith(file: LibraryFile): string {
    return jsonText({ version: 1, roots: { ...this.readAll(), [this.root]: file } });
  }

  /** Only while a core starts. */
  private save(file: LibraryFile): void {
    atomicWrite(this.file, this.textWith(file));
  }

  /** Saves what `change` makes of the file as it is then, and does not hold up a running core meanwhile. */
  private change(change: (file: LibraryFile) => LibraryFile): Promise<void> {
    return this.line.add(() => atomicWriteLater(this.file, this.textWith(change(this.load()))));
  }

  /** Rejects when the disk would refuse a change to library.json. Changes nothing. */
  checkSave(): Promise<void> {
    return this.change((file) => file);
  }

  /**
   * The first start with no library.json entry for this root: an existing events/default opens,
   * even with its wizard unfinished. With none, the Events home shows.
   */
  migrate(): void {
    if (this.read()) return;
    const hasDefault = isDir(join(this.root, DEFAULT_EVENT_ID));
    const at = this.now().toISOString();
    this.save({ version: 1, current: hasDefault ? DEFAULT_EVENT_ID : null, openedAt: hasDefault ? { [DEFAULT_EVENT_ID]: at } : {}, openMarker: null, made: [] });
  }

  /** The event that opens at the next start, or null for the Events home. */
  current(): string | null {
    const id = this.load().current;
    return id && this.dirOf(id) ? id : null;
  }

  /** The folder for an id, or null: only a valid id that exists under the root. Blocks path tricks. */
  dirOf(id: unknown): string | null {
    if (typeof id !== 'string' || !EVENT_ID_PATTERN.test(id)) return null;
    const dir = join(this.root, id);
    return isDir(dir) ? dir : null;
  }

  lobbyDir(): string {
    return join(this.machineDir, 'lobby');
  }

  /**
   * The event folders on this computer. The current one is always listed; an empty folder nobody set up is not.
   * A folder a restore moved aside is a copy under its event only when what is inside proves that the event has all of
   * it, and nobody has opened it since; any other is a row of its own.
   */
  list(): EventSummary[] {
    return this.rows().map((r) => ({ ...r.summary, restoreCopies: r.copies.length }));
  }

  /** Each listed event, with the names of the folders that are proven copies of it. `fresh` reads every log again. */
  private rows(fresh = false): Array<{ summary: EventSummary; copies: string[] }> {
    const file = this.load();
    const made = new Set(file.made);
    let names: string[] = [];
    try {
      names = readdirSync(this.root);
    } catch {
      return [];
    }
    const rows: Array<{ summary: EventSummary; copies: string[] }> = [];
    const ids = names.filter((id) => EVENT_ID_PATTERN.test(id) && isDir(join(this.root, id)));
    for (const id of ids.filter((n) => !RESTORE_COPY.test(n))) {
      const summary = this.summaryOf(id, join(this.root, id), file, made);
      if (summary) rows.push({ summary, copies: [] });
    }
    // The ones a person opened first: each is an event in use, never a copy of another. Then the fullest log, which the
    // others may be copies of. Then a folder before the ones a restore moved out of it, which are older however new their
    // names are; then the newest.
    const time = (id: string) => Number(RESTORE_COPY.exec(id)?.[1]);
    const size = new Map(ids.map((id) => [id, logSize(join(this.root, id))]));
    const opened = (id: string) => id === file.current || Boolean(file.openedAt[id]);
    const depth = (id: string): number => (RESTORE_COPY.test(id) ? 1 + depth(id.replace(RESTORE_COPY, '')) : 0);
    const from = (id: string): string => (RESTORE_COPY.test(id) ? from(id.replace(RESTORE_COPY, '')) : id);
    const aside = ids.filter((n) => RESTORE_COPY.test(n)).sort((a, b) => Number(opened(b)) - Number(opened(a)) || size.get(b)! - size.get(a)! || depth(a) - depth(b) || time(b) - time(a));
    for (const id of aside) {
      const dir = join(this.root, id);
      const current = id === file.current;
      const owner = opened(id) || !isRealDir(dir) ? undefined : rows.find((r) => from(r.summary.id) === from(id) && sameEvent(r.summary.path, dir) && addsNothing(dir, r.summary.path, fresh));
      if (owner) owner.copies.push(id);
      else if (current || !holdsNothing(dir)) {
        const summary = this.summaryOf(id, dir, file, made, true)!;
        const at = keptAt(time(id));
        // It was the open event until the restore moved it.
        rows.push({ summary: { ...summary, lastOpenedAt: summary.lastOpenedAt ?? at.keptAt ?? null, movedAside: true, ...at }, copies: [] });
      }
    }
    // Next to a folder moved aside, a person needs to see which one has the results.
    const kept = new Set(rows.filter((r) => r.summary.movedAside).map((r) => from(r.summary.id)));
    for (const { summary: e } of rows) if (kept.has(from(e.id))) e.matchesScored = scoredMatches(e.path)?.size ?? null;
    rows.sort((a, b) => (a.summary.id < b.summary.id ? -1 : 1));
    const out = rows.map((r) => r.summary);
    // A folder moved aside has its event's key and opens all the same: one event is open at a time, each folder has its own
    // log, and a backup never writes over one that holds something else.
    // A damaged event, whose key comes from its log, never closes a healthy one: that may be its backup, restored beside it.
    for (const e of out) e.keyClash = Boolean(e.eventKey) && !e.movedAside && out.some((o) => o !== e && o.eventKey === e.eventKey && !o.movedAside && (o.status !== 'damaged' || e.status === 'damaged'));
    const looks = (e: EventSummary) => JSON.stringify([e.name || e.shortName, e.startDate, e.endDate]);
    for (const e of out) e.sameName = Boolean(e.name || e.shortName) && out.some((o) => o !== e && looks(o) === looks(e));
    return rows;
  }

  private summaryOf(id: string, dir: string, file: LibraryFile, made: Set<string>, always = false): EventSummary | null {
    const named = file.current === id;
    const current = named && id !== this.notOpen;
    let stored: StoredEvent | null = null;
    let status: EventSummary['status'] = 'setup';
    let repairable = false;
    if (existsSync(join(dir, 'event.json'))) {
      const read = readSettings(dir);
      if (typeof read === 'string') {
        status = 'damaged';
        const logged = loggedEvent(dir);
        if (logged) stored = { ...blankEvent(), ...logged.settings };
        // The next start of this event puts the log's copy in place of the damaged file (EventStore).
        repairable = logged !== null && read === 'damaged';
      } else {
        stored = { ...blankEvent(), ...read };
        status = stored.wizardCompletedAt ? 'ready' : 'setup';
      }
    } else if (!always && !named && !made.has(id) && !hasLogActivity(dir)) {
      return null;
    }
    if (status === 'setup' && !stored?.eventKey) {
      // The file is missing or empty, and the next start puts the log's copy there. A new event has none.
      const logged = loggedEvent(dir);
      if (logged) {
        stored = { ...blankEvent(), ...logged.settings };
        status = 'damaged';
        repairable = true;
      }
    }
    const e = stored ?? blankEvent();
    return {
      id,
      name: e.name,
      shortName: e.shortName,
      eventKey: e.eventKey,
      programId: e.programId,
      startDate: e.startDate,
      endDate: e.endDate,
      fieldSystemMode: e.fieldSystemMode,
      official: e.official,
      status,
      ...(repairable ? { repairable } : {}),
      keyClash: false,
      lastOpenedAt: file.openedAt[id] ?? null,
      lastChangedAt: lastLogChange(dir),
      current,
      archived: false,
      path: dir,
    };
  }

  /** A listed event's own folder and its copies' folders: everything delete() would take. Null when it is not listed. */
  foldersOf(id: string): string[] | null {
    const row = this.rows().find((r) => r.summary.id === id);
    return row ? [row.summary.path, ...row.copies.map((n) => join(this.root, n))] : null;
  }

  /** What the delete dialog says about a listed event's folders. */
  static contents(folders: string[]): { eventKey: string; keyUnknown: boolean; matchesScored: number | null; lastChangedAt: string | null } {
    const scored = folders.map(scoredMatches);
    const matchesScored = scored.includes(null) ? null : new Set(scored.flatMap((keys) => [...keys!])).size;
    const changed = folders.map(lastLogChange).filter((t): t is string => t !== null).sort();
    const dir = folders[0]!;
    const lost = existsSync(join(dir, 'event.json')) && typeof readSettings(dir) === 'string';
    const eventKey = (lost ? null : eventKeyOf(dir)) ?? loggedEvent(dir)?.eventKey ?? '';
    return { eventKey, keyUnknown: lost && !eventKey, matchesScored, lastChangedAt: changed.at(-1) ?? null };
  }

  /**
   * Takes an event off this computer, with the folders proven to be copies of it. The folders move into one
   * hidden folder first, the event last, so a failure part way puts them back and never leaves half an event
   * listed. The caller then removes the files with clearDeleted().
   */
  async delete(id: string): Promise<DeleteOutcome> {
    const file = this.load();
    const row = this.rows(true).find((r) => r.summary.id === id);
    if (!row) return { ok: false, status: 404, says: LIBRARY_SAYS.unknown };
    const { summary, copies } = row;
    const dir = summary.path;
    if (summary.current) return { ok: false, status: 409, says: LIBRARY_SAYS.deleteOpen };
    if (!isRealDir(dir)) return { ok: false, status: 409, says: LIBRARY_SAYS.deleteLinked };
    const moved: string[] = [];
    let aside: string | null = null;
    try {
      aside = await mkdtemp(join(this.root, `.deleting-${id}-`));
      await writeFile(join(aside, PROVEN), JSON.stringify(copies));
      for (const name of copies) {
        await renameLater(join(this.root, name), join(aside, name));
        moved.push(name);
      }
      await this.change((now) => {
        const { [id]: _opened, ...openedAt } = now.openedAt;
        return { ...now, current: now.current === id ? null : now.current, openedAt, openMarker: now.openMarker?.id === id ? null : now.openMarker, made: now.made.filter((m) => m !== id) };
      });
      await renameLater(dir, join(aside, id));
    } catch {
      await this.putBack(aside, moved, id, file);
      return { ok: false, status: 409, says: LIBRARY_SAYS.deleteFailed };
    }
    return { ok: true, eventKey: summary.eventKey || null, copies: copies.length, aside };
  }

  /** Undoes a delete that failed part way. Each step stands alone; sweepDeleted() leaves anything stuck while the event is here. */
  private async putBack(aside: string | null, moved: string[], id: string, was: LibraryFile): Promise<void> {
    // Only what the delete took out of the file: another change may have been saved since.
    const named = (now: LibraryFile): LibraryFile => ({
      ...now,
      current: was.current === id ? id : now.current,
      openedAt: was.openedAt[id] ? { ...now.openedAt, [id]: was.openedAt[id] } : now.openedAt,
      openMarker: was.openMarker?.id === id ? was.openMarker : now.openMarker,
      made: was.made.includes(id) ? [...new Set([...now.made, id])] : now.made,
    });
    const steps = [() => this.change(named), ...(aside ? [...moved.map((name) => () => renameLater(join(aside, name), join(this.root, name))), () => unlink(join(aside, PROVEN)), () => rmdir(aside)] : [])];
    for (const step of steps) {
      try {
        await step();
      } catch {
        // The event itself never moved, so it is whole.
      }
    }
  }

  /**
   * Removes the files of a deleted event. False when some are still in use; sweepDeleted() tries again at the
   * next start. The event's own folder goes last, so while anything is left, it shows that the delete went through;
   * only the list of proven copies stays longer.
   */
  async clearDeleted(aside: string): Promise<boolean> {
    const id = DELETING.exec(basename(aside))?.[1];
    const until = Date.now() + CLEAR_FOR_MS;
    for (;;) {
      try {
        const names = readdirSync(aside);
        // No maxRetries: on Windows, rm repeats them at every folder level, which can take a minute.
        const last = (n: string) => (n === PROVEN ? 2 : n === id ? 1 : 0);
        for (const name of names.sort((a, b) => last(a) - last(b))) await rm(join(aside, name), { recursive: true, force: true });
        rmdirSync(aside);
        return true;
      } catch {
        if (Date.now() >= until) return false;
        await sleep(200);
      }
    }
  }

  /**
   * Removes what an earlier delete could not. A folder without the event in it, while that event is still here,
   * came from a delete that failed, so it stays. An earlier version moved folders here by their names, or without a
   * look at how far their logs go, so any that is not proven to be that event's, or that holds something the event
   * does not, goes back first, before this returns to its caller, and is listed again.
   */
  async sweepDeleted(): Promise<void> {
    let names: string[] = [];
    try {
      names = readdirSync(this.root);
    } catch {
      return;
    }
    const clear: string[] = [];
    for (const name of names) {
      const id = DELETING.exec(name)?.[1];
      const aside = join(this.root, name);
      if (!id || !isRealDir(aside)) continue;
      const deleted = !names.includes(id) || isRealDir(join(aside, id));
      if (this.rescue(aside, id, deleted) && deleted) clear.push(aside);
    }
    for (const aside of clear) await this.clearDeleted(aside);
  }

  /** Puts back what a delete should not take. False when something that should go back could not. */
  private rescue(aside: string, id: string, deleted: boolean): boolean {
    let names: string[];
    let proven: unknown = null;
    try {
      names = readdirSync(aside);
      if (names.includes(PROVEN)) proven = JSON.parse(readFileSync(join(aside, PROVEN), 'utf8'));
    } catch {
      return false;
    }
    let all = true;
    for (const name of names) {
      if (name === id || !RESTORE_COPY.test(name)) continue;
      const dir = join(aside, name);
      if (deleted && (Array.isArray(proven) ? proven.includes(name) : sameEvent(join(aside, id), dir)) && addsNothing(dir, join(aside, id), true)) continue;
      if (holdsNothing(dir)) continue;
      try {
        if (existsSync(join(this.root, name))) throw new Error('taken');
        renameSync(dir, join(this.root, name));
      } catch {
        all = false;
      }
    }
    return all;
  }

  /** Makes a new, empty event folder named by today's date and a count, and returns its id. */
  async create(): Promise<string> {
    const date = localDate(this.now());
    let n = 1;
    while (existsSync(join(this.root, `${date}-${n}`))) n += 1;
    const id = `${date}-${n}`;
    try {
      await new EventFolder(join(this.root, id)).ensureLater();
      await this.change((file) => ({ ...file, made: [...new Set([...file.made, id])] }));
    } catch (err) {
      await this.discard(id);
      throw err;
    }
    return id;
  }

  /** Takes back a folder create() made that did not open. Only empty folders go, so nothing recorded is ever lost. */
  async discard(id: string): Promise<void> {
    const dir = join(this.root, id);
    try {
      for (const part of FOLDER_PARTS) if (existsSync(join(dir, part))) await rmdir(join(dir, part));
      if (existsSync(dir)) await rmdir(dir);
      if (this.load().made.includes(id)) await this.change((file) => ({ ...file, made: file.made.filter((m) => m !== id) }));
    } catch {
      // What is left is an empty event on the list, which can be deleted there.
    }
  }

  /** Names the event that opens at the next start (null: the Events home), with a one-shot marker for its log. */
  setCurrent(id: string | null, marker: { fromEventKey: string | null; byRole: string } | null): Promise<void> {
    return this.change((file) => ({
      ...file,
      current: id,
      ...(id ? { openedAt: { ...file.openedAt, [id]: this.now().toISOString() } } : {}),
      openMarker: id && marker ? { id, ...marker } : null,
    }));
  }

  /** The open marker, once, and only for the event it was written for. */
  takeOpenMarker(id: string): { fromEventKey: string | null; byRole: string } | null {
    const file = this.read();
    if (!file?.openMarker) return null;
    const m = file.openMarker;
    file.openMarker = null;
    this.save(file);
    return m.id === id ? { fromEventKey: m.fromEventKey, byRole: m.byRole } : null;
  }

  /** True when another listed event uses this event key. A folder a restore moved aside does not hold its key: a restore may bring that event back. */
  keyTaken(eventKey: string, exceptId: string | null): boolean {
    if (!eventKey) return false;
    return this.list().some((e) => e.id !== exceptId && !e.movedAside && e.eventKey === eventKey);
  }

  /**
   * When a restore moved this folder aside, or null for any other folder. It is a copy only while the event it came
   * from is there too, and only until something was restored into it (`restoredAt`). Else it is the event itself.
   */
  keptCopy(id: string | null, restoredAt: string | null): { at?: string } | null {
    const at = RESTORE_COPY.exec(id ?? '')?.[1];
    if (!id || !at || Date.parse(restoredAt ?? '') > Number(at)) return null;
    const event = this.dirOf(id.replace(RESTORE_COPY, ''));
    if (!event || !sameEvent(event, join(this.root, id))) return null;
    const { keptAt: kept } = keptAt(Number(at));
    return kept ? { at: kept } : {};
  }

  /** The last events opened, newest first. Reads at most `max` event.json files; never scans the root. */
  recent(max = 5): EventLibraryInfo['recent'] {
    let file: LibraryFile;
    try {
      file = this.load();
    } catch {
      // Only a list on a page: the next look reads it again.
      return [];
    }
    const ids = Object.entries(file.openedAt)
      .sort((a, b) => b[1].localeCompare(a[1]))
      .map(([id]) => id);
    const out: EventLibraryInfo['recent'] = [];
    for (const id of ids) {
      if (out.length >= max) break;
      const dir = this.dirOf(id);
      if (!dir) continue;
      const e = new EventFolder(dir).readJsonSafe<Partial<StoredEvent>>('event.json') ?? {};
      out.push({ id, name: e.name ?? '', eventKey: e.eventKey ?? '', startDate: e.startDate ?? '', endDate: e.endDate ?? '', ...(RESTORE_COPY.test(id) ? { movedAside: true } : {}) });
    }
    return out;
  }

  /**
   * The days of every event that finished setup, but one: what an update of OpenArena waits for. An event whose
   * settings are lost counts for a week after its log last changed. Rejects when the folder cannot be read. A running
   * core asks again and again, so this never holds up its thread, however long the disk takes.
   */
  async otherDays(exceptId: string | null): Promise<OtherEvent[]> {
    const openedAt = this.parse(await readFile(this.file, 'utf8').catch(() => ''))?.openedAt ?? {};
    if (!(await existsLater(this.root))) return [];
    const out: OtherEvent[] = [];
    for (const id of await readdir(this.root)) {
      const dir = join(this.root, id);
      // A folder a restore moved aside counts once a person opened it.
      if (id === exceptId || !EVENT_ID_PATTERN.test(id) || (RESTORE_COPY.test(id) && !openedAt[id]) || !(await stat(dir).then((s) => s.isDirectory(), () => false))) continue;
      const file = join(dir, 'event.json');
      const read = (await existsLater(file)) ? await readFile(file, 'utf8').then(settingsIn, () => 'unreadable' as const) : null;
      if (read !== null && typeof read !== 'string') {
        const e = { ...blankEvent(), ...read };
        if (e.wizardCompletedAt) out.push({ startDate: e.startDate, endDate: e.endDate, timeZone: e.timeZone });
        continue;
      }
      const changed = await lastLogChangeLater(dir);
      if (this.now().getTime() - changed >= 7 * 86_400_000) continue;
      if (read === null && this.logged.get(id)?.changed !== changed) this.logged.set(id, { changed, event: loggedEvent(dir) !== null });
      if (read !== null || this.logged.get(id)!.event) out.push('unknown');
    }
    return out;
  }

  /** True while no event on this computer has finished setup. */
  firstEvent(): boolean {
    return !this.list().some((e) => e.status === 'ready');
  }
}

export interface ResolvedEvent {
  dataDir: string;
  eventKey: string;
  /** The machine settings folder; never inside the events root. */
  settingsDir: string | undefined;
  /** No event is open: the core runs on the lobby folder. */
  home: boolean;
  /** Null when this run is pinned to one folder. */
  library: EventLibrary | null;
  /** The open event's folder name, or null (home, or pinned). */
  currentId: string | null;
}

/**
 * Which folder this start opens. Pinned runs (OPENARENA_DATA_DIR, tests, npm
 * run core with no events folder) open config.dataDir.
 * Otherwise library.json names the event, and with none the lobby opens.
 */
export function resolveEventFolder(config: CoreConfig, now?: () => Date): ResolvedEvent {
  if (config.pinned !== false || !config.eventsDir) {
    return { dataDir: config.dataDir, eventKey: config.eventKey, settingsDir: config.settingsDir, home: false, library: null, currentId: null };
  }
  const settingsDir = config.settingsDir ?? join(dirname(config.eventsDir), 'machine');
  const library = new EventLibrary({ root: config.eventsDir, machineDir: settingsDir, ...(now ? { now } : {}) });
  library.migrate();
  void library.sweepDeleted();
  keepRestorePlace(settingsDir);
  const id = library.current();
  if (id) return { dataDir: join(config.eventsDir, id), eventKey: config.eventKey, settingsDir, home: false, library, currentId: id };
  return { dataDir: library.lobbyDir(), eventKey: LOBBY_KEY, settingsDir, home: true, library, currentId: null };
}

/** What EventLibrary.delete() did: the event is off the list, and its files wait in `aside`. */
export type DeleteOutcome = { ok: true; eventKey: string | null; copies: number; aside: string } | { ok: false; status: number; says: string };
