/**
 * event.json and teams.json in the event folder. Writes are atomic. Settings
 * never hold a secret or a person's name. A damaged file never reads as a new
 * event: it is kept under another name, and the event log's copy takes its place.
 * The same copy takes the place of a file that is missing or empty.
 */

import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync, rmSync, statSync } from 'node:fs';
import { canonicalize, type DeskTeamsSet } from '@openarena/event-log';
import { blankEvent, initialState, says, type EventSettings, type OpenArenaState, type SetupRepair, type StoredEvent, type Team } from '@openarena/domain';
import { Line, atomicWriteLater, jsonText, prepareLater, removeLater, type EventFolder } from '../folder.js';
import { readStreamFile, readStreams } from '../log.js';
import { existsSync, readdirSync } from '../outside.js';
import { replay } from '../state/reduce.js';

/** event.json is damaged and the event log has no copy of the settings. Nothing was changed. */
export class DamagedEventError extends Error {
  constructor() {
    super('event.json is damaged, and the event log has no copy of it.');
  }
}

/** The disk refused event.json, teams.json, or the machine settings, so the change is nowhere. */
export class SetupWriteError extends Error {
  constructor(cause: unknown) {
    super(says('setup.notSaved'), { cause });
  }
}

/** The log has the change and it is in force, but its file is still the old one. */
export class FileBehindError extends SetupWriteError {
  constructor(cause: unknown) {
    super(cause);
    this.message = says('setup.fileBehind');
  }
}

/** The team list the log carries: no private notes, no program id. */
export function loggedTeams(teams: readonly Team[]): DeskTeamsSet['teams'] {
  return teams.map((t) => ({ number: t.number, displayName: t.displayName, shortName: t.shortName, pronunciation: t.pronunciation, city: t.city, region: t.region, pitLocation: t.pitLocation }));
}

export const isSettings = (v: unknown): v is Partial<StoredEvent> => v !== null && typeof v === 'object' && !Array.isArray(v);

const LOG_FILE = /^(.+)\.ndjson$/;

/** The settings a folder's logs hold, their event key, and when that event was first logged, or null. Within one event the last entry wins, whatever its clock said; between two, the newest does. */
export function eventInLog(folder: EventFolder): { eventKey: string; since: string; settings: EventSettings } | null {
  if (!existsSync(folder.path('logs'))) return null;
  const last = new Map<string, { eventKey: string; at: number; settings: EventSettings }>();
  const first = new Map<string, number>();
  const files: Array<{ name: string; stream: string }> = [];
  for (const name of readdirSync(folder.path('logs'))) {
    const coded = LOG_FILE.exec(name)?.[1];
    if (!coded) continue;
    try {
      files.push({ name, stream: decodeURIComponent(coded) });
    } catch {
      continue;
    }
  }
  // A stream, then the ones it goes on in: x, x:2, x:10.
  files.sort((a, b) => a.stream.localeCompare(b.stream, 'en', { numeric: true }));
  for (const { name, stream } of files) {
    for (const ev of readStreamFile(folder.path('logs', name), stream).events) {
      if (ev.type !== 'desk.event.set') continue;
      const settings = ev.data.settings as unknown as EventSettings;
      const { eventKey } = settings;
      if (stream !== `openarena:${eventKey}` && !stream.startsWith(`openarena:${eventKey}:`)) continue;
      const at = Date.parse(ev.at);
      first.set(eventKey, Math.min(first.get(eventKey) ?? at, at));
      last.set(eventKey, { eventKey, at, settings });
    }
  }
  const found = [...last.values()].reduce<{ eventKey: string; at: number; settings: EventSettings } | null>((a, b) => (a && a.at > b.at ? a : b), null);
  return found && { eventKey: found.eventKey, since: new Date(first.get(found.eventKey)!).toISOString(), settings: found.settings };
}

const stateInLog = (folder: EventFolder, eventKey: string): OpenArenaState => replay(readStreams(folder, `openarena:${eventKey}`), initialState());

const teamsInLog = (folder: EventFolder, event: Pick<StoredEvent, 'eventKey' | 'programId'>): Team[] => {
  const { order, byNumber } = stateInLog(folder, event.eventKey).teams;
  return order.map((n) => ({ ...byNumber[n]!, programId: event.programId, notes: '' }));
};

/** The setup files a folder with an event log lacks, and whether its log has a copy that takes their place. */
export function setupFilesMissing(folder: EventFolder): Array<{ file: string; inLog: boolean }> {
  const missing = ['event.json', 'teams.json'].filter((f) => !existsSync(folder.path(f)));
  if (missing.length === 0) return [];
  const logged = eventInLog(folder);
  return missing.map((file) => ({ file, inLog: logged !== null && (file === 'event.json' || teamsInLog(folder, logged.settings).length > 0) }));
}

const sorted = (teams: Team[]): Team[] => [...teams].sort((a, b) => a.number.localeCompare(b.number, 'en', { numeric: true }));
const versionOf = (teams: Team[]): string => createHash('sha256').update(JSON.stringify(teams)).digest('hex').slice(0, 16);

export class EventStore {
  #event: StoredEvent | null;
  #teams: Team[];
  /** The files this start found damaged, missing, or empty, and replaced. */
  readonly repairs: SetupRepair[] = [];
  /** The saves of both files, one after another. */
  readonly line = new Line();

  /** Throws DamagedEventError when event.json is damaged with no copy in the log, and the disk's error when a file cannot be read or replaced. */
  constructor(private readonly folder: EventFolder) {
    let event = this.#read('event.json', isSettings);
    if (event === 'damaged') {
      const known = eventInLog(folder);
      const settings = known && stateInLog(folder, known.eventKey).event.settings;
      if (!settings) throw new DamagedEventError();
      event = { ...settings, wizardCompletedAt: known.since };
      this.#replace('event.json', event, true);
    } else if (!event?.eventKey) {
      // Only an event whose setup was done has settings in its log, so this is not a new one.
      const known = eventInLog(folder);
      if (known) event = this.#putBack('event.json', { ...known.settings, wizardCompletedAt: known.since });
    }
    this.#event = event ? { ...blankEvent(), ...event } : null;
    let teams = this.#read('teams.json', (v): v is Team[] => Array.isArray(v));
    if (teams === 'damaged') {
      teams = this.setupComplete ? teamsInLog(folder, this.#event!) : [];
      this.#replace('teams.json', teams, teams.length > 0);
    } else if (!teams?.length && this.setupComplete) {
      const logged = teamsInLog(folder, this.#event!);
      if (logged.length > 0) teams = this.#putBack('teams.json', logged);
    }
    this.#teams = teams ?? [];
  }

  #read<T>(name: string, fits: (v: unknown) => v is T): T | null | 'damaged' {
    const file = this.folder.path(name);
    if (!existsSync(file)) return null;
    const text = readFileSync(file, 'utf8');
    try {
      const value: unknown = JSON.parse(text);
      return fits(value) ? value : 'damaged';
    } catch {
      return 'damaged';
    }
  }

  /** Writes the log's copy of a file that is missing or empty. */
  #putBack<T>(name: string, value: T): T {
    this.folder.writeJson(name, value);
    this.repairs.push({ file: name, keptAs: null, fromLog: true });
    return value;
  }

  /** Puts a good file in place of a damaged one, which stays beside it. When that fails, the damaged file is left as it was. */
  #replace(name: string, value: unknown, fromLog: boolean): void {
    const keptAs = name.replace('.json', `-damaged-${Date.now()}.json`);
    try {
      copyFileSync(this.folder.path(name), this.folder.path(keptAs));
      this.folder.writeJson(name, value);
    } catch (err) {
      rmSync(this.folder.path(keptAs), { force: true });
      throw err;
    }
    this.repairs.push({ file: name, keptAs, fromLog });
  }

  get event(): StoredEvent | null {
    return this.#event;
  }

  get teams(): Team[] {
    return this.#teams;
  }

  /** Names what the team list holds, so a save from a page with an older list can be told apart. */
  get teamsVersion(): string {
    return versionOf(this.#teams);
  }

  /** True when saving these teams would change nothing. */
  sameTeams(teams: Team[]): boolean {
    return versionOf(sorted(teams)) === this.teamsVersion;
  }

  get setupComplete(): boolean {
    return Boolean(this.#event?.wizardCompletedAt);
  }

  /**
   * The file first: a change the disk refuses is not in memory either, so no later save or log line carries it. The
   * core goes on meanwhile, so a match may load or start: `problems` asks the rules again once all of the change is on
   * the disk beside the file. Only a change without problems takes the file's place. They are asked once more after that
   * one step, since `inForce` must run at once after an answer; the old file goes back in the rare case of a problem.
   *
   * `logged`: whether `problems` also put the change in the log. Then it is in force from there on, and the next start
   * takes it from the log, so nothing is asked again and no file goes back. `next` is asked once the saves before this
   * one are over. `behind` gets the disk's error if the file does not follow.
   */
  #save(name: string, next: () => unknown, old: () => unknown, problems: () => string[] | Promise<string[]>, inForce: () => void, logged: () => boolean = () => false, behind: (err: Error) => void = () => undefined): Promise<string[]> {
    return this.line.add(async () => {
      const refused = (err: unknown): never => {
        throw new SetupWriteError(err);
      };
      const file = this.folder.path(name);
      const ready = await prepareLater(file, jsonText(next())).catch(refused);
      let found: string[];
      try {
        found = await problems();
      } catch (err) {
        await ready.drop();
        throw err;
      }
      if (found.length > 0) {
        await ready.drop();
        return found;
      }
      if (logged()) {
        inForce();
        await ready.place().catch((err: Error) => {
          console.warn(`OpenArena could not write ${name}. The next start takes the change from the event log. (${err.message})`);
          behind(err);
        });
        return found;
      }
      await ready.place().catch(refused);
      found = await problems();
      if (found.length > 0) {
        await (old() === null ? removeLater(file) : atomicWriteLater(file, jsonText(old()))).catch(refused);
        return found;
      }
      inForce();
      return found;
    });
  }

  /** Resolves with the problems that kept it from being saved, or with none once it is on the disk and in force. */
  saveEvent(next: StoredEvent, problems: () => string[] = () => []): Promise<string[]> {
    return this.#save('event.json', () => next, () => this.#event, problems, () => (this.#event = next));
  }

  /** Puts the event level of a recount in the file, on top of whatever is saved before it, once the log has the recount. Rejects when the disk refused that. */
  async saveLevel(eventTier: string, saved: () => Promise<void>): Promise<void> {
    const logged = saved();
    logged.catch(() => undefined);
    let next: StoredEvent;
    await this.#save('event.json', () => (next = { ...this.#event!, eventTier }), () => this.#event, () => logged.then(() => []), () => (this.#event = next), () => true);
  }

  /**
   * saveEvent for a new mode, which the log has too. `log` asks the rules, logs the mode, and resolves once that is
   * saved; it rejects when the disk refused it, and then the file is as it was. From then on the log decides (takeMode).
   */
  saveMode(next: StoredEvent, log: () => Promise<string[]>): Promise<string[]> {
    return this.#save('event.json', () => next, () => this.#event, log, () => (this.#event = next), () => true);
  }

  /** At a start: the mode in the log is the event's. event.json has another one when the disk refused one of the two. */
  takeMode({ fieldMode, fieldSystem }: Pick<OpenArenaState['mode'], 'fieldMode' | 'fieldSystem'>): void {
    const event = this.#event;
    if (!event?.wizardCompletedAt || !fieldMode) return;
    // An older log may not name the field system.
    if (event.fieldSystemMode === fieldMode && (!fieldSystem || event.fieldSystemSource === fieldSystem)) return;
    this.#event = { ...event, fieldSystemMode: fieldMode, fieldSystemSource: fieldSystem };
    this.#rewrite();
  }

  /**
   * takeMode for the event level, once results count by it: it can no longer change without a line in the log.
   * `recounted`: the last change of it by a recount. A file from before that only did not follow. Any other one means
   * that the log lacks what set it, so the desk is told.
   */
  takeLevel(level: string, label: (tier: string) => string, recounted?: { from: string; at: string }): void {
    const event = this.#event;
    const was = event?.eventTier || 'standard';
    if (!event?.wizardCompletedAt || was === (level || 'standard')) return;
    if (was !== recounted?.from || statSync(this.folder.path('event.json')).mtimeMs > Date.parse(recounted.at)) this.repairs.push({ file: 'event.json', keptAs: null, fromLog: true, level: { was: label(was), now: label(level) } });
    this.#event = { ...event, eventTier: level };
    this.#rewrite();
  }

  /** Writes what a start took from the log. The next start finds the same when the disk refuses it. */
  #rewrite(): void {
    this.#save('event.json', () => this.#event, () => this.#event, () => [], () => undefined).catch(() => undefined);
  }

  /** See saveEvent, and saveMode for a list that `problems` logs, which `logged` then says. Rejects with FileBehindError when only the log has it: the notes are in the file alone. */
  saveTeams(teams: Team[], problems: () => string[] | Promise<string[]> = () => [], logged?: () => boolean): Promise<string[]> {
    const next = sorted(teams);
    return this.#save('teams.json', () => next, () => this.#teams, problems, () => (this.#teams = next), logged, (err) => {
      throw new FileBehindError(err);
    });
  }

  /** takeMode for the team list. The notes, which the log does not have, stay. */
  takeTeams({ order, byNumber }: OpenArenaState['teams']): void {
    if (!this.setupComplete || order.length === 0) return;
    const logged = order.map((n) => byNumber[n]!);
    if (canonicalize(logged) === canonicalize(loggedTeams(this.#teams))) return;
    const { programId } = this.#event!;
    const notes = new Map(this.#teams.map((t) => [t.number, t.notes]));
    this.#teams = logged.map((t) => ({ ...t, programId, notes: notes.get(t.number) ?? '' }));
    this.saveTeams(this.#teams).catch(() => undefined);
  }
}
