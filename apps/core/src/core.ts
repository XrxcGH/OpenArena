/**
 * Composes the core: event folder, log, state, bus, snapshots, and server.
 * Every write goes through `append`, which logs first and only then updates
 * state and tells listeners, so state is always what the log says. The one
 * exception is `appendSafety`: Stop All, a match clock that ran out, and the emergency banner act first.
 */

import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { ProgramRegistry, canonicalize, type AnyEnvelope, type DeskTeamsSet, type EnvelopeInput, type EventModeSet, type FieldMode } from '@openarena/event-log';
import { DEFAULT_PORT, andList, initialState, matchName, says, type EventSettings, type MatchRecord, type OpenArenaState, type Role, type ScreenSeen, type StoredEvent, type Team } from '@openarena/domain';
import { matchLengthSec, type SeasonPack } from '@openarena/schemas';
import ftcProfile from '@openarena/schemas/data/profiles/ftc.json';
import frcProfile from '@openarena/schemas/data/profiles/frc.json';
import tablePlayProfile from '@openarena/schemas/data/profiles/table-play.json';
import fictionalProfile from '@openarena/schemas/data/profiles/fictional.json';
import { EventBus } from './bus.js';
import type { CoreConfig } from './config.js';
import { EventFolder } from './folder.js';
import { holdFolder, type FolderHold } from './folder-lock.js';
import { createOpenArenaServer, type RequestActor, type RobotApi } from './http.js';
import { EventLog, LogAppendError, checkLogWrites, readStreamFile, streamFileName } from './log.js';
import { knownLogs, withMissing } from './log-known.js';
import { reduce, replay } from './state/reduce.js';
import { RobotService, actorLabel, matchTimingFromPack, robotBuildVersion } from './robot.js';
import { Snapshotter } from './snapshots.js';
import { UnsavedFile } from './unsaved.js';
import { AccessStore, codeDevice, rolesOf } from './desk/access.js';
import { createDeskApi } from './desk/api.js';
import { createDeskTrust } from './desk/trust.js';
import { DamagedEventError, EventStore } from './desk/eventStore.js';
import { LIBRARY_SAYS, type DeleteDone, type DeskEvents, EventLibrary, LOBBY_KEY, type SwitchOutcome, type SwitchTarget } from './desk/library.js';
import { endServer, startLan, stopLan, trackConnections, type LanState } from './desk/lan.js';
import { MachineStore } from './desk/machine.js';
import { LoopLagMonitor } from './watchdog.js';
import { findApiRoute, handleApi } from './allinone/api.js';
import { BACKUP_EVERY_MS, BackupStore, RESTORE_MARKER, RestoreStager, applyStagedRestore, backupInfo, fullestBackupOf, isInside, takeRestoreMarker } from './allinone/backup.js';
import type { RestoreDeps } from './allinone/backup-api.js';
import { Engine } from './allinone/engine.js';
import { Playoffs } from './allinone/playoffs.js';
import { Pits } from './allinone/pits.js';
import { MatchTimer } from './allinone/match-timer.js';
import { LiveScoreFeed } from './allinone/live-score.js';
import { PackRegistry } from './allinone/packs.js';
import { publicSeason } from './season.js';

const BUILTIN_PROFILES = [ftcProfile, frcProfile, tablePlayProfile, fictionalProfile];
export const BUILTIN_PROGRAM_IDS = BUILTIN_PROFILES.map((p) => p.programId);

/** How often a Stop All or banner change the disk refused is tried again. */
const SAVE_RETRY_MS = 5000;

/** How often the Events home looks whether the event it stands in for can be written again. Each time it could and still did not open doubles this. */
const REOPEN_MS = 5000;
const REOPEN_MOST_MS = 60_000;
/** Those times, so they are known after the restart. Forgotten after 10 minutes. */
const REOPEN_FILE = 'reopen.json';
const REOPEN_FORGET_MS = 10 * 60_000;

/** The banner of an event that could not open, once staff cleared it on the Events home that stood in for it. */
const CLEARED_BANNER = 'cleared-banner.json';

/** The banner the Events home raised in its own log for an event, and that event's own. `over`: the event does not have it up any more. */
const HOME_BANNER = 'home-banner.json';
interface HomeBanner {
  eventId: string;
  of: string;
  over?: boolean;
}

/** Every Stop All on the Events home. An event whose match ran at that time could not open then, so it stops the match when it opens. */
const HOME_STOPS = 'home-stops.json';
const HOME_STOPS_MOST = 200;
interface HomeStop {
  at: string;
  byRole: string;
  via?: 'desktopKey';
}

/** Puts an event's name and folder in a sentence from the message catalog. */
export const fillEvent = (text: string, event: { name: string; folder: string }): string => text.replaceAll('{event}', () => event.name).replaceAll('{folder}', () => event.folder);

export class CoreStartError extends Error {
  constructor(
    readonly messageId: 'boot.portInUse' | 'boot.folderNotWritable' | 'boot.folderInUse' | 'boot.eventNotWritable' | 'boot.eventDamaged' | 'boot.eventFailed',
    cause?: unknown,
    event?: { name: string; folder: string },
  ) {
    super(fillEvent(says(messageId), event ?? { name: 'this event', folder: 'the event folder' }), { cause });
    this.name = 'CoreStartError';
  }
}

export interface RunningCore {
  config: CoreConfig;
  port: number;
  url: string;
  log: EventLog;
  bus: EventBus;
  server: Server;
  state: () => OpenArenaState;
  append: (input: EnvelopeInput) => AnyEnvelope;
  robot: RobotService;
  /** operator: a clean stop the operator chose (quit, or restart from here), so a staged restore runs at the next start. */
  close: (reason?: string, opts?: { operator?: boolean }) => Promise<void>;
  /**
   * Closes this event before another opens (or the Events home): Stop All first, a backup, every other
   * session ended, and desk.event.closed. The caller restarts the core to open the next one.
   */
  switchEvent: (next: SwitchTarget, byRole: string, keepToken?: string) => Promise<SwitchOutcome>;
  /** Deletes an event that is not open. */
  deleteEvent: (id: string, byRole: string) => Promise<DeleteDone>;
  /** Machine settings (network, codes, TLS, the backup location), outside the event folder. */
  machine: MachineStore;
  /** event.json and teams.json. */
  events: EventStore;
  /** The LAN endpoints this core serves, and why any is not serving. */
  lan: () => LanState;
  /** The all-in-one engine (scoring, schedule, match control). */
  engine: Engine;
  timer: MatchTimer;
  packs: PackRegistry;
  /** True when a stop or restart now would lose a Stop All or banner change that no disk took. */
  restartLoses: () => boolean;
}

/** Time for the answer to a restart to reach the page. */
const RESTART_ANSWER_MS = 250;
const SWITCH_RESTART_MS = 10_000;

export interface StartOptions {
  now?: () => Date;
  /** The event-loop monitor the watchdog heartbeat reads; one is made when absent. */
  monitor?: LoopLagMonitor;
  /** Least ms between live score writes per match (tests shorten it). */
  liveScoreGapMs?: number;
  /** How often a Stop All or banner change the disk refused is tried again (tests shorten it). */
  saveRetryMs?: number;
  /** Test hooks for LAN serving. */
  lanHooks?: Pick<Parameters<typeof startLan>[0], 'interfaces' | 'teamTools'>;
  /** Season packs and program profiles; the built-in ones when absent. */
  packs?: PackRegistry;
  /**
   * Plain HTTP from this computer counts as the desk role (default true).
   * Tests that stand in for tablets on loopback turn it off.
   */
  loopbackIsDesk?: boolean;
  /** Checks the admin code for robot control. Absent: the admin code in the code store. */
  verifyAdminCode?: ((code: string) => boolean | Promise<boolean>) | null;
  /** Tests drive the robot loop by hand. */
  robotManualLoop?: boolean;
  /** The event library (absent: this run is pinned to config.dataDir and cannot switch events). */
  library?: EventLibrary | null;
  /** No event is open: config.dataDir is the library's lobby folder. */
  home?: boolean;
  /** The open event's folder name in the library. */
  currentId?: string | null;
  /** Closes this core and starts it again on the event library.json names. Absent: this run cannot be started again. */
  requestRestart?: () => void;
  /** How long a chosen event waits for the page that chose it to restart the core. After that the core restarts itself. */
  switchRestartMs?: number;
  /** The event of this start could not open, so this is the Events home: what to say, and the banner that event had up. */
  openFailed?: {
    says: string;
    emergency: OpenArenaState['alerts']['emergency'];
    /** That event, for the answer to a Stop All here. state: null when its log could not be read. */
    stops: { id: string; name: string; state: OpenArenaState | null };
    /** Only the disk stopped it: this home restarts the core on it once `check` does not throw. */
    comeBack?: { id: string; says: string; check: () => Promise<void> } | null;
  } | null;
  /** The first REOPEN_MS (tests shorten it). */
  reopenMs?: number;
  /** The demo: pinned, with its own sentence. */
  demo?: boolean;
  /**
   * Where backups go until the admin chooses a folder. Absent: a backups folder beside the events folder
   * when this run has an event library (not the demo); null: no default, so backups wait for a folder.
   */
  defaultBackupDir?: string | null;
  /**
   * The desktop window's per-run key (OPENARENA_DESK_KEY). Absent or null: every plain loopback request is the
   * desk, as before. Set: a browser on this computer is the desk only with the window header or the trust setting.
   */
  deskWindowKey?: string | null;
}

/** The `fs_session` cookie's value, if any. */
function sessionToken(header: string | undefined): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === 'fs_session') return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

/** The field system mode the log last recorded, so `log.opened` carries it. */
function lastFieldMode(folder: EventFolder, stream: string): FieldMode | null {
  const read = readStreamFile(folder.path('logs', streamFileName(stream)), stream);
  for (let i = read.events.length - 1; i >= 0; i -= 1) {
    const ev = read.events[i]!;
    if (ev.type === 'event.mode.set') return (ev.data as unknown as EventModeSet).fieldMode;
  }
  return null;
}

/** The settings the log carries for an event: event.json without the wizard stamp. */
export function settingsFromStored(stored: StoredEvent): EventSettings {
  const { wizardCompletedAt: _done, ...settings } = stored;
  return settings;
}

/** The team list the log carries: no private notes, no program id. */
export function loggedTeams(teams: readonly Team[]): DeskTeamsSet['teams'] {
  return teams.map((t) => ({ number: t.number, displayName: t.displayName, shortName: t.shortName, pronunciation: t.pronunciation, city: t.city, region: t.region, pitLocation: t.pitLocation }));
}

/** Starts a core on an event folder. The folder is this core's until it closes; a second core is refused before it reads or writes anything there. */
export async function startCore(config: CoreConfig, options: StartOptions = {}): Promise<RunningCore> {
  let hold: FolderHold | null;
  try {
    hold = await holdFolder(config.dataDir);
  } catch (err) {
    throw new CoreStartError('boot.folderNotWritable', err);
  }
  if (!hold) throw new CoreStartError('boot.folderInUse');
  const undo: Array<() => unknown> = [];
  try {
    return await startHeld(config, options, hold, undo);
  } catch (err) {
    // This process may go on with the Events home, so nothing of this start may be left running.
    for (const step of undo.reverse()) {
      try {
        await step();
      } catch {
        // The first error is the one to report.
      }
    }
    await hold.release();
    throw err;
  }
}

async function startHeld(config: CoreConfig, options: StartOptions, hold: FolderHold, undo: Array<() => unknown>): Promise<RunningCore> {
  const folder = new EventFolder(config.dataDir);
  const settingsDir = config.settingsDir ?? join(dirname(config.dataDir), 'machine');
  let machine: MachineStore;
  // A restore the operator staged runs here, only after a clean stop they chose (allinone/backup.ts).
  let restoreOutcome: ReturnType<typeof applyStagedRestore> = null;
  try {
    restoreOutcome = applyStagedRestore(settingsDir, config.dataDir);
    folder.ensure();
    machine = new MachineStore(settingsDir);
  } catch (err) {
    throw new CoreStartError('boot.folderNotWritable', err);
  }
  // A restore put a new folder here.
  if (!(await hold.follow())) throw new CoreStartError('boot.folderInUse');
  const nowFn = options.now ?? (() => new Date());
  const loopbackIsDesk = options.loopbackIsDesk !== false;
  let events: EventStore;
  try {
    events = new EventStore(folder);
  } catch (err) {
    throw new CoreStartError(err instanceof DamagedEventError ? 'boot.eventDamaged' : 'boot.folderNotWritable', err, { name: 'this event', folder: config.dataDir });
  }
  // Sessions end at midnight in the event's time zone, and are held while a match is on a field.
  // state is read lazily, after it is set below.
  const access = new AccessStore(machine, options.now, undefined, {
    timeZone: () => events.event?.timeZone || null,
    holdOpen: () => Object.values(state.matches.onField).some((k) => k != null && ['loaded', 'running', 'scoring'].includes(state.matches.byKey[k]?.state ?? '')),
  });
  // Once the wizard is done, the event folder names the stream and the program.
  const setup = events.setupComplete ? events.event : null;
  const eventKey = setup?.eventKey || config.eventKey;
  const program = setup?.programId || config.program;
  const monitor = options.monitor ?? new LoopLagMonitor();
  if (!options.monitor) {
    monitor.start();
    undo.push(() => monitor.stop());
  }
  undo.push(() => access.close());

  const programs = new ProgramRegistry(BUILTIN_PROGRAM_IDS);
  // What the last run could not log goes in the log before anything reads it: a stopped match never starts again by itself.
  const unsavedFile = new UnsavedFile(machine.dir, config.dataDir);
  const defaultBackupDir = options.defaultBackupDir !== undefined ? options.defaultBackupDir : options.library && !options.demo ? join(dirname(options.library.root), 'backups') : null;
  const backups = new BackupStore(machine.dir, { defaultPath: defaultBackupDir });
  // After a restore the event is meant to have less than its newest backup.
  const known = await knownLogs(folder, `openarena:${eventKey}`, eventKey, options.home || !setup || existsSync(folder.path(RESTORE_MARKER)) ? null : backups.target());
  let log: EventLog;
  try {
    log = EventLog.open({
      folder,
      stream: `openarena:${eventKey}`,
      program,
      eventKey,
      writerVersion: config.version,
      mode: 'live',
      fieldMode: lastFieldMode(folder, `openarena:${eventKey}`) ?? setup?.fieldSystemMode ?? null,
      programs,
      held: unsavedFile.read(),
      knownThrough: (stream) => known.logs.get(streamFileName(stream))?.throughSeq ?? 0,
      ...(options.now ? { now: options.now } : {}),
    });
  } catch (err) {
    if (err instanceof LogAppendError) throw err;
    throw new CoreStartError('boot.folderNotWritable', err);
  }

  undo.push(() => log.close());

  // Rebuild state: from a snapshot of this stream when one fits, else from the start.
  const snapshotter = new Snapshotter(folder, config.version, () => nowFn().getTime());
  let state: OpenArenaState;
  const snap = log.previous.length === 0 ? snapshotter.load(log.stream) : null;
  if (snap && snap.throughSeq <= log.events.length && log.events[snap.throughSeq - 1]?.id === snap.state.meta.lastEventId) {
    state = replay(log.events.slice(snap.throughSeq), snap.state);
  } else {
    state = replay(log.all(), initialState());
  }

  const bus = new EventBus();
  for (const ev of log.events.slice(-bus.size)) bus.publish(ev);

  // The last append's disk error (ENOSPC and the like), or null once an append writes. A refused event
  // (LogAppendError) is not a disk failure, so it leaves this alone. The status bar's "Log OK" reads it.
  let logError: string | null = null;
  const append = (input: EnvelopeInput): AnyEnvelope => {
    let ev: AnyEnvelope;
    try {
      ev = log.append(input);
    } catch (err) {
      if (!(err instanceof LogAppendError)) logError = (err as NodeJS.ErrnoException).code ?? 'write';
      throw err;
    } finally {
      unsavedFile.keep(log.held);
    }
    logError = null;
    state = reduce(state, ev);
    bus.publish(ev);
    snapshot();
    return ev;
  };
  /**
   * Stop All, a match clock that ran out, and the emergency banner: in force and on every screen first, then the log. When the disk refuses, the
   * event is held and written, unchanged, before anything else once a write works. Until then every other append fails,
   * and a file beside the machine settings has the event, so a restart does not lose it.
   */
  const appendSafety = (input: EnvelopeInput): AnyEnvelope => {
    const ev = log.hold(input);
    state = reduce(state, ev);
    bus.publish(ev);
    saveHeld();
    return ev;
  };
  const saveHeld = (): void => {
    try {
      log.writeHeld();
    } catch (err) {
      logError = (err as NodeJS.ErrnoException).code ?? 'write';
      return;
    } finally {
      unsavedFile.keep(log.held);
    }
    logError = null;
    snapshot();
  };
  // A snapshot holds only what the log holds.
  const snapshot = (force = false): void => {
    if (log.held.length === 0) snapshotter.maybeWrite(state, force);
  };
  // The log went on in a new file or was restored, so these get a new place in it. A match that is not running needs no stop.
  for (const { schemaVersion: _v, stream: _s, seq: _q, id: _i, ...input } of log.displaced) {
    const matchKey = (input.data as { matchKey?: string }).matchKey;
    if ((input.type === 'match.aborted' || input.type === 'match.ended') && state.matches.byKey[matchKey ?? '']?.state !== 'running') continue;
    appendSafety(input as EnvelopeInput);
  }
  unsavedFile.keep(log.held);

  // Another event was chosen and this one is closing (switchEvent below).
  let switching: SwitchTarget['kind'] | null = null;
  const packs = options.packs ?? new PackRegistry();
  let playoffs: Playoffs | null = null;
  const engine = new Engine({
    append,
    appendSafety,
    state: () => state,
    now: nowFn,
    packs,
    program,
    eventKey,
    closing: () => switching !== null,
    resultGuard: (k, n) => playoffs?.correctionProblem(k, n) ?? null,
    // Beside the sign-ins, not in the log: which tablet holds each scorer station, for this event only.
    holders: {
      load: () => {
        const stored = machine.readJson<{ eventKey?: unknown; stations?: Record<string, unknown> }>('scorer-stations.json');
        return stored?.eventKey === eventKey ? (stored.stations ?? {}) : {};
      },
      save: (stations) => machine.writeJson('scorer-stations.json', { eventKey, stations }),
    },
  });
  playoffs = new Playoffs({ append, state: () => state, now: nowFn }, engine);

  // Experimental FTC robot control: off until the machine switch, the admin code, and the event's own gates all allow it.
  const robot = new RobotService({
    program: () => engine.program(),
    eventKey: () => engine.eventKey(),
    matchTiming: () => {
      const pack = engine.pack();
      return pack ? matchTimingFromPack(pack) : null;
    },
    append: (input) => (input.type === 'desk.robot.stopAll' || input.type === 'match.aborted' ? appendSafety(input) : append(input)),
    getState: () => state,
    // Stop All writes match.aborted through the engine (matchflow). The cause keeps an event switch apart from a Stop All in the log.
    abortRunning: (byRole, via, cause) => engine.stopAllAborts(byRole, via, cause),
    programAllowsFtcDs: () => {
      const profile = BUILTIN_PROFILES.find((p) => p.programId === engine.program());
      return Boolean(profile?.robotControl.allowed && (profile.robotControl.links as string[]).includes('ftcDs'));
    },
    ...(options.verifyAdminCode
      ? { verifyAdminCode: options.verifyAdminCode }
      : { verifyAdminCode: (code, device) => access.check(device, code), adminCodeSet: () => access.hasCode(), adminCodeIsDefault: () => access.usesDefaultCode(), adminCodeTooEasy: () => access.codeTooEasy() }),
    experimentalOn: () => machine.settings.experimental.ftcRobotControlUnverified,
    ...(options.robotManualLoop ? { manualLoop: true } : {}),
    // Bench records live in the machine folder, so they survive an event switch. The gate keys on this build.
    machineDir: machine.dir,
    openArenaVersion: () => robotBuildVersion(config.version),
  });

  undo.push(() => robot.shutdown());

  /**
   * Brings the log up to date with the setup files. event.json and teams.json
   * are what the setup pages edit; the log is what scoring, rankings, and the
   * screens read. Only the event this log is for is copied, and only after the
   * wizard is done.
   */
  const syncSetup = (): void => {
    const stored = events.event;
    if (!stored?.wizardCompletedAt || stored.eventKey !== eventKey) return;
    const base = { program, eventKey, source: 'openarena', confidence: 'authoritative' as const, by: 'admin' };
    // The wizard chose the mode; the log records it once.
    if (stored.fieldSystemMode && state.mode.fieldMode === null) {
      append({ ...base, visibility: 'public', type: 'event.mode.set', data: { fieldMode: stored.fieldSystemMode, previous: null, ...(stored.fieldSystemSource ? { fieldSystem: stored.fieldSystemSource } : {}), official: stored.official, reason: 'Set in the first-run wizard.' } });
      append({ ...base, visibility: 'private', type: 'desk.mode.changed', data: { byRole: 'admin', afterMatch: null } });
    }
    const settings = settingsFromStored(stored);
    if (canonicalize(settings) !== canonicalize(state.event.settings)) {
      append({ ...base, visibility: 'private', type: 'desk.event.set', data: { settings, byRole: 'admin' } as never });
    }
    const teams = loggedTeams(events.teams);
    const inLog = state.teams.order.map((n) => state.teams.byNumber[n]);
    if (canonicalize(teams) !== canonicalize(inLog)) {
      append({ ...base, visibility: 'private', type: 'desk.teams.set', data: { teams, byRole: 'admin' } as never });
    }
  };
  syncSetup();
  robot.turnOffAtStart();
  if (access.codesFault()) engine.writeDesk('desk.config.changed', { section: 'codesUnreadable', byRole: 'core' }, 'core');
  for (const r of events.repairs) engine.writeDesk('desk.config.changed', { section: r.file === 'teams.json' ? 'teams' : 'event', byRole: 'core', action: 'repaired' }, 'core');
  if (restoreOutcome && !restoreOutcome.ok) {
    engine.writeDesk('desk.config.changed', { section: 'restore', byRole: 'admin', action: 'failed' }, 'admin');
    console.error(`The restore from ${restoreOutcome.from} did not finish: ${restoreOutcome.problems.join(' ')}`);
  }

  const restored = takeRestoreMarker(config.dataDir);
  if (restored) engine.writeDesk('desk.backup.restored', { fromLabel: restored.from, throughSeq: log.lastSeq });

  const library = options.library ?? null;
  const home = Boolean(library && options.home);
  // The screens keep the banner of the event that did not open. Its log still says it is up, so one cleared here stays cleared.
  const up = options.openFailed?.emergency;
  const shown = state.alerts.emergency;
  const copy = home && shown ? machine.readJson<HomeBanner>(HOME_BANNER) : null;
  // One that was here only for an event goes once that event does not have it up any more. One raised here stays.
  const over = shown !== null && copy?.over === true && copy.eventId === shown.eventId && copy.of !== up?.eventId;
  if (over) appendSafety({ program, eventKey, source: 'openarena', confidence: 'authoritative', visibility: 'public', type: 'emergency.cleared', data: { kind: shown.kind, clearedBy: 'desk' } } as EnvelopeInput);
  if (up && (over || !log.events.some((e) => e.type === 'emergency.raised' && Date.parse(e.at) >= Date.parse(up.raisedAt)))) {
    const raised = appendSafety({ program, eventKey, source: 'openarena', confidence: 'authoritative', visibility: 'public', type: 'emergency.raised', data: { kind: up.kind, message: up.message, raisedBy: up.raisedBy } } as EnvelopeInput);
    try {
      machine.writeJson(HOME_BANNER, { eventId: raised.id, of: up.eventId } satisfies HomeBanner);
    } catch {
      // The Events home then keeps it until staff clear it there.
    }
  }
  // Cleared here, it must not come back on its own when that event opens again: its own log gets the clear then.
  if (up) {
    bus.subscribe((ev) => {
      if (ev.type !== 'emergency.cleared') return;
      try {
        machine.writeJson(CLEARED_BANNER, { eventId: up.eventId });
      } catch {
        // The banner then comes back with that event, and staff clear it once more.
      }
    });
  }
  const own = state.alerts.emergency;
  if (own && machine.readJson<{ eventId?: unknown }>(CLEARED_BANNER)?.eventId === own.eventId) {
    appendSafety({ program, eventKey, source: 'openarena', confidence: 'authoritative', visibility: 'public', type: 'emergency.cleared', data: { kind: own.kind, clearedBy: 'desk' } } as EnvelopeInput);
  }
  if (library && !home) {
    const endCopy = (): void => {
      const there = machine.readJson<HomeBanner>(HOME_BANNER);
      if (!there || there.over || there.of === state.alerts.emergency?.eventId) return;
      try {
        machine.writeJson(HOME_BANNER, { ...there, over: true } satisfies HomeBanner);
      } catch {
        // Tried again at the next banner change and the next start.
      }
    };
    endCopy();
    bus.subscribe((ev) => {
      if (ev.type.startsWith('emergency.')) endCopy();
    });
  }

  /** Whether the clock of a running match had started and not run out at a time. After that the match timer logs its end. */
  const clockRan = (r: MatchRecord, pack: SeasonPack | null, at: number): boolean => {
    const from = Date.parse(r.startedAt ?? '');
    return from <= at && (!pack || at < from + matchLengthSec(pack) * 1000);
  };
  /** The Stop Alls pressed here that no file has yet. */
  let stopsToKeep: HomeStop[] = [];
  const homeStops = (): HomeStop[] => {
    const stops = machine.readJson<{ stops?: unknown }>(HOME_STOPS)?.stops;
    return Array.isArray(stops) ? (stops as HomeStop[]).filter((s) => typeof s?.at === 'string' && typeof s.byRole === 'string') : [];
  };
  const keepStops = (): void => {
    if (stopsToKeep.length === 0) return;
    try {
      machine.writeJson(HOME_STOPS, { stops: [...homeStops(), ...stopsToKeep].slice(-HOME_STOPS_MOST) });
      stopsToKeep = [];
    } catch {
      // Tried again with the save timer. The answer to the Stop All says it is not saved.
    }
  };
  if (home) {
    bus.subscribe((ev) => {
      if (ev.type !== 'desk.robot.stopAll') return;
      const { byRole, via } = ev.data as Omit<HomeStop, 'at'>;
      stopsToKeep.push({ at: ev.at, byRole, ...(via ? { via } : {}) });
      keepStops();
    });
  } else if (library && Object.values(state.matches.byKey).some((r) => r.state === 'running')) {
    const pack = engine.pack();
    for (const stop of homeStops()) {
      const at = Date.parse(stop.at);
      engine.stopAllAborts(stop.byRole, stop.via, 'stopAll', (r) => clockRan(r, pack, at));
    }
  }
  /** What a Stop All here at `at` does to the event that waits to open, or null when it had no match to stop. */
  let waiting = options.openFailed?.stops ?? null;
  const waits = (at: number): { saved: boolean; says: string } | null => {
    if (!waiting) return null;
    const { name, state: left } = waiting;
    const running = left ? Object.values(left.matches.byKey).filter((r) => r.state === 'running' && clockRan(r, packs.pack(left.event.settings?.seasonPackId), at)) : null;
    if (running?.length === 0) return null;
    const matches = running ? andList(running.map((r) => matchName(r.match))) : 'any running match';
    const saved = stopsToKeep.length === 0;
    return { saved, says: says(saved ? 'events.homeStop' : 'events.homeStopNotSaved').replace('{matches}', () => matches).replace('{event}', () => name) };
  };

  // Opened from the Events home or the File menu: the one-shot marker names who opened it and the key it came from.
  const currentId = home ? null : (options.currentId ?? null);
  if (library && currentId) {
    const opened = library.takeOpenMarker(currentId);
    if (opened) engine.writeDesk('desk.event.opened', { byRole: opened.byRole, fromEventKey: opened.fromEventKey }, opened.byRole);
  }

  const timer = new MatchTimer(engine, () => engine.pack(), () => nowFn().getTime());
  undo.push(() => timer.stopAll());
  bus.subscribe(timer.onEvent);
  timer.resume(state);
  const liveScores = new LiveScoreFeed({ totals: (k) => engine.liveTotals(k), write: (k, s) => { engine.writeLiveScore(k, s); }, now: () => nowFn().getTime(), ...(options.liveScoreGapMs !== undefined ? { gapMs: options.liveScoreGapMs } : {}) });
  undo.push(() => liveScores.stop());
  for (const ev of log.events.slice(-bus.size)) liveScores.track(ev);
  bus.subscribe(liveScores.onEvent);

  const stager = new RestoreStager(machine.dir, config.dataDir);
  let backedThroughSeq = -1;
  const backupNow = (why: 'commit' | 'manual' | 'interval') => {
    // The Events home's lobby is not an event, so it has nothing to back up.
    // An event still in setup shares the key "unconfigured" with every other one, so its backup would overwrite theirs.
    if (home || (library && !events.setupComplete) || !backups.target()) return null;
    if (why === 'interval' && state.meta.lastSeq === backedThroughSeq) return { ok: true, reason: null };
    const whole = log.held.length === 0;
    const r = backups.write(config.dataDir, engine.eventKey(), log.lastSeq);
    const prev = state.ops.lastBackup;
    // A repeated failure on the timer is logged once, not every 5 minutes.
    if (r.ok || why !== 'interval' || !prev || prev.ok || prev.reason !== r.reason) {
      try {
        engine.writeDesk('desk.backup.written', { locationLabel: r.label, throughSeq: log.lastSeq, ok: r.ok, ...(r.reason ? { reason: r.reason } : {}) });
      } catch {
        // The commit or the backup already happened. The status bar says the log is not writing.
      }
    }
    // A failed backup, or one taken before a Stop All or banner change was saved, is made again at the next interval, also when nothing new was logged.
    backedThroughSeq = r.ok && whole ? state.meta.lastSeq : -1;
    return { ok: r.ok, reason: r.reason };
  };
  // The OpenArena window is the desk; another browser on this computer is the desk only when trusted (desk/trust.ts).
  const deskTrust = createDeskTrust({ loopbackIsDesk, windowKey: options.deskWindowKey ?? null, trustBrowsers: () => machine.settings.trustBrowsersOnThisComputer });
  const restoreDeps: RestoreDeps = {
    stager,
    eventsRoot: library?.root ?? null,
    currentEventKey: () => engine.eventKey(),
    keyTakenByOther: (key) => library?.keyTaken(key, currentId) ?? false,
    logChange: (data) => void engine.writeDesk('desk.config.changed', data, data.byRole),
  };
  const apiDeps = {
    engine,
    packs,
    access,
    loopbackIsDesk,
    deskTrust,
    restore: restoreDeps,
    backups,
    folder,
    events: () => log.all(),
    backupNow,
    // Bound to this event folder, so a restore staged here never lands in another event. It runs only after a restart from here.
    stageRestore: (path: string) => {
      const info = backupInfo(path);
      stager.stage({ path, label: basename(path), eventKey: info.eventKey, writtenAt: info.writtenAt, throughSeq: info.throughSeq }, nowFn());
      return [];
    },
    configChanged: (section: string, byRole: string) => void engine.writeDesk('desk.config.changed', { section, byRole }, byRole),
    now: () => nowFn().getTime(),
    playoffs,
    pits: new Pits({ append, state: () => state }, engine),
  };

  // Switching events: every check first, so a switch that fails changes nothing. Then Stop All, a backup, the log line,
  // the library, and the sessions. The caller restarts the core.
  let closed = false;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  /** Restarts a moment from now, so the answer that says so gets out first. */
  const restartSoon = (ms: number) => {
    if (!options.requestRestart) return;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      if (!closed) options.requestRestart?.();
    }, ms);
  };
  /** The switch that waits for the restart, with the folder it made. Null: none does. */
  let chosen: { made: string | null } | null = null;
  /** An emergency ended the switch, and library.json still has to name this event again. */
  let undoSwitch = false;
  let calledOff = false;
  const callOffSwitch = () => {
    // Standing in for an event that did not open, the Events home stays too: the next start would try that event again, without this banner.
    if (!library || !(chosen || options.openFailed)) return;
    if (chosen) calledOff = true;
    if (restartTimer) clearTimeout(restartTimer);
    undoSwitch = true;
    try {
      library.setCurrent(currentId, null);
    } catch {
      return; // Tried again with the save timer and at the close.
    }
    undoSwitch = false;
    if (chosen?.made) library.discard(chosen.made);
    chosen = null;
    switching = null;
  };
  // An emergency is never refused and never left behind: this event stays open, with its banner up.
  bus.subscribe((ev) => {
    if (ev.type === 'emergency.raised') callOffSwitch();
  });
  const switchEvent = async (next: SwitchTarget, byRole: string, keepToken?: string): Promise<SwitchOutcome> => {
    if (!library) return { ok: false, status: 409, says: options.demo ? LIBRARY_SAYS.demo : LIBRARY_SAYS.pinned };
    if (switching) return { ok: false, status: 409, says: LIBRARY_SAYS.switching };
    if (state.alerts.emergency) return { ok: false, status: 409, says: LIBRARY_SAYS.emergency };
    if (next.kind === 'home' && home) return { ok: false, status: 409, says: LIBRARY_SAYS.alreadyHome };
    if (robot.benchRunning()) return { ok: false, status: 409, says: LIBRARY_SAYS.benchRunning };
    const target = next.kind === 'open' ? library.list().find((e) => e.id === next.id) : undefined;
    if (next.kind === 'open') {
      if (next.id === currentId) return { ok: false, status: 409, says: LIBRARY_SAYS.current };
      if (!target) return { ok: false, status: 404, says: LIBRARY_SAYS.unknown };
      if (target.status === 'damaged') return { ok: false, status: 409, says: LIBRARY_SAYS.damaged };
      if (target.keyClash) return { ok: false, status: 409, says: LIBRARY_SAYS.duplicateKey(target.eventKey) };
    }
    let made: string | null = null;
    const stay = (status: number, text: string): SwitchOutcome => {
      switching = null;
      if (made) library.discard(made);
      return { ok: false, status, says: text };
    };
    switching = next.kind;
    try {
      try {
        library.checkSave();
      } catch {
        return stay(500, says('setup.notSaved'));
      }
      if (!home) {
        try {
          checkLogWrites(folder, `openarena:${eventKey}`);
        } catch {
          return stay(500, says('events.staysOpen'));
        }
      }
      if (next.kind === 'open') {
        const free = await holdFolder(join(library.root, next.id), 0);
        if (!free) return stay(409, LIBRARY_SAYS.inUse);
        const dir = join(library.root, next.id);
        // A folder a restore moved aside has its event's key. Two of one key are never open at once, not even in two OpenArenas.
        for (const e of library.list().filter((o) => target?.eventKey && o.eventKey === target.eventKey && o.id !== next.id && o.id !== currentId)) {
          const other = await holdFolder(e.path, 0);
          if (!other) {
            await free.release();
            return stay(409, LIBRARY_SAYS.inUse);
          }
          await other.release();
        }
        try {
          checkLogWrites(new EventFolder(dir), `openarena:${target?.status === 'ready' ? target.eventKey : 'unconfigured'}`);
        } catch {
          return stay(409, fillEvent(says('events.cannotWrite'), { name: target?.name || `the event ${next.id}`, folder: dir }));
        } finally {
          await free.release();
        }
      } else if (next.kind === 'new') {
        try {
          made = library.create();
          checkLogWrites(new EventFolder(join(library.root, made)), 'openarena:unconfigured');
        } catch {
          return stay(500, LIBRARY_SAYS.cannotMake);
        }
      } else {
        try {
          checkLogWrites(new EventFolder(library.lobbyDir()), `openarena:${LOBBY_KEY}`);
        } catch {
          return stay(500, fillEvent(says('events.cannotWrite'), { name: 'the Events list', folder: library.lobbyDir() }));
        }
      }
      const stop = await robot.stopForClose({ abortMatches: true, actor: { roles: ['admin'], label: byRole }, reason: 'The event was closed.' });
      try {
        backupNow('manual');
      } catch {
        // A failed backup is logged by backupNow when it can be; the close goes on.
      }
      // One may have gone up while the robot stopped.
      if (state.alerts.emergency) return stay(409, LIBRARY_SAYS.emergency);
      engine.stopMakingSchedule();
      const id = next.kind === 'open' ? next.id : made;
      const sessionsEnded = access.countExcept(keepToken);
      if (!home) engine.writeDesk('desk.event.closed', { next: next.kind, byRole, robotStop: stop.robotStop, matchesAborted: stop.matchesAborted, sessionsEnded }, byRole);
      library.setCurrent(id, id ? { fromEventKey: home ? null : eventKey, byRole } : null);
      chosen = { made };
      calledOff = false;
      try {
        access.endAllExcept(keepToken);
      } catch {
        // They are ended here. The switch is saved, so it goes on.
      }
      // A page that closed or lost its connection must not leave this half done. An unconfirmed STOP waits for a person to look at the robot.
      if (stop.robotStop !== 'unconfirmed') restartSoon(options.switchRestartMs ?? SWITCH_RESTART_MS);
      return { ok: true, restartNeeded: true, robotStop: stop.robotStop, matchesAborted: stop.matchesAborted, sessionsEnded, id };
    } catch (err) {
      stay(500, '');
      throw err;
    }
  };
  const deleteEvent = async (id: string, byRole: string): Promise<DeleteDone> => {
    if (!library) return { ok: false, status: 409, says: options.demo ? LIBRARY_SAYS.demo : LIBRARY_SAYS.pinned };
    if (switching || closed) return { ok: false, status: 409, says: LIBRARY_SAYS.switching };
    if (id === currentId) return { ok: false, status: 409, says: LIBRARY_SAYS.deleteOpen };
    const folders = library.foldersOf(id);
    const dir = folders?.[0] ?? null;
    const backupFolder = backups.target()?.path;
    if (backupFolder && folders?.some((f) => isInside(backupFolder, f))) return { ok: false, status: 409, says: LIBRARY_SAYS.deleteHoldsBackups };
    const holds: FolderHold[] = [];
    let r: ReturnType<EventLibrary['delete']>;
    try {
      for (const f of folders ?? []) {
        const free = await holdFolder(f, 0);
        if (!free) return { ok: false, status: 409, says: LIBRARY_SAYS.inUse };
        holds.push(free);
      }
      // The locks took a moment, and a switch may have started in it.
      if (switching || closed) return { ok: false, status: 409, says: LIBRARY_SAYS.switching };
      r = library.delete(id);
    } finally {
      for (const h of holds) await h.release();
    }
    if (!r.ok) return r;
    if (waiting?.id === id) waiting = null;
    // A later event can get the same folder name; nothing kept for this one is for it.
    for (const f of folders ?? []) new UnsavedFile(machine.dir, f).remove();
    let logged = true;
    try {
      engine.writeDesk('desk.event.deleted', { eventKey: r.eventKey, copies: r.copies, byRole }, byRole);
    } catch {
      logged = false;
    }
    try {
      // A later event can get the same folder name, and a restore staged for this one must not wait for it.
      const staged = dir ? new RestoreStager(machine.dir, dir) : null;
      if (staged?.staged()) staged.cancel();
    } catch {
      // The restore stays staged for a folder that is gone; it never runs without a restart from there.
    }
    return { ok: true, cleared: await library.clearDeleted(r.aside), logged };
  };
  // Standing in for an event the disk refused: it opens again by itself, unless staff raised a banner here or chose something else.
  const comeBack = options.openFailed?.comeBack ?? null;
  const comingBack = (): boolean => comeBack !== null && !closed && switching === null && library?.current() === comeBack.id;
  let reopenTimer: ReturnType<typeof setTimeout> | null = null;
  const reopenLater = (): void => {
    if (!comeBack || closed) return;
    const last = machine.readJson<{ id?: unknown; tries?: unknown; at?: unknown }>(REOPEN_FILE);
    const tries = last?.id === comeBack.id && nowFn().getTime() - Number(last.at) < REOPEN_FORGET_MS ? Number(last.tries) || 0 : 0;
    reopenTimer = setTimeout(() => {
      void (async () => {
        try {
          if (!comingBack()) return reopenLater();
          await comeBack.check();
          keepStops();
          if (!comingBack() || !unsavedFile.holds(log.held) || stopsToKeep.length > 0) return reopenLater();
          machine.writeJson(REOPEN_FILE, { id: comeBack.id, tries: tries + 1, at: nowFn().getTime() });
        } catch {
          return reopenLater();
        }
        options.requestRestart?.();
      })();
    }, Math.min((options.reopenMs ?? REOPEN_MS) * 2 ** tries, REOPEN_MOST_MS));
    reopenTimer.unref();
  };
  reopenLater();
  undo.push(() => reopenTimer && clearTimeout(reopenTimer));
  // Read once at start: whether any event on this computer has finished setup.
  const firstEvent = library ? library.firstEvent() : false;
  const deskEvents: DeskEvents = {
    home,
    info: () =>
      library
        ? { enabled: true, pinnedSays: null, home, root: library.root, backupFolder: backups.target()?.path ?? null, currentId, recent: library.recent(), restartPending: switching !== null, switchCalledOff: calledOff, firstEvent, openFailed: (comingBack() ? comeBack?.says : options.openFailed?.says) ?? null }
        : { enabled: false, pinnedSays: options.demo ? LIBRARY_SAYS.demo : LIBRARY_SAYS.pinned, home: false, root: null, currentId: null, recent: [], restartPending: false, firstEvent: false },
    list: () => library?.list() ?? [],
    keyTakenByOther: (key) => library?.keyTaken(key, currentId) ?? false,
    calledOff: () => calledOff && state.alerts.emergency !== null,
    switchTo: switchEvent,
    deleteDetails: (id) => {
      const folders = library?.foldersOf(id);
      if (!folders) return null;
      const { eventKey: key, matchesScored, lastChangedAt } = EventLibrary.contents(folders);
      const backupFolder = backups.target()?.path ?? null;
      return { matchesScored, lastChangedAt, backupFolder, backup: backupFolder ? fullestBackupOf(backupFolder, folders[0]!, key) : null };
    },
    deleteEvent,
  };

  const clients = new Set<object>();
  const screens = new Map<object, ScreenSeen>();
  const startedAt = nowFn().toISOString();
  let lanState: LanState = { endpoints: [], tls: null, refused: new Set(), servers: [] };
  let servingPort = 0;
  // The machine port after start, which may save the live port (OPENARENA_PORT_SAVE) below.
  let bootMachinePort = machine.settings.port;
  const desk = createDeskApi({
    version: config.version,
    dataDir: config.dataDir,
    program: () => program,
    eventKey: () => eventKey,
    machine,
    access,
    events,
    state: () => state,
    recent: () => log.events,
    append: (input) => append(input),
    appendSafety,
    lan: () => lanState,
    port: () => servingPort,
    clients,
    screens: () => [...screens.values()],
    loop: () => ({ lagMs: monitor.lagMs, maxLagMs: monitor.maxLagMs }),
    startedAt,
    restarts: config.restarts ?? null,
    portExplicit: config.portExplicit === true || config.port !== DEFAULT_PORT,
    bootPort: () => bootMachinePort,
    lanEnabled: config.lan !== false,
    ...(options.lanHooks?.interfaces ? { interfaces: options.lanHooks.interfaces } : {}),
    logOk: () => logError === null,
    unsaved: () => log.held.length,
    unsavedKept: () => unsavedFile.holds(log.held),
    logDamage: () => withMissing(log.damaged, known, state, () => log.all()),
    snapshotOk: () => snapshotter.ok,
    loopbackIsDesk,
    deskTrust,
    afterSetupChange: syncSetup,
    eventsLib: deskEvents,
    restart: options.requestRestart ? () => restartSoon(RESTART_ANSWER_MS) : null,
    // Turning the experimental switch off turns robot control off with it.
    onExperimentalChange: (on) => {
      if (!on) void robot.act('setting', { value: 'off', reason: 'The experimental switch in Settings was turned off.' }, { roles: ['admin'], label: 'admin' });
    },
    teamListProblems: (teams) => engine.teamListProblems(teams.map((t) => t.number)),
    settingsProblems: (stored) => engine.settingsProblems(settingsFromStored(stored)),
    now: nowFn,
  });
  const api = {
    handles: (method: string, path: string) => desk.handles(method, path) || findApiRoute(method, path) !== null,
    handle: async (req: IncomingMessage, res: ServerResponse, url: URL) => {
      const method = req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET');
      if (desk.handles(method, url.pathname)) return desk.handle(req, res, url);
      handleApi(apiDeps, req, res, url);
    },
  };
  // Robot actions take their role from the session cookie, never from the request body.
  const actorOf = (req: IncomingMessage): RequestActor => {
    let roles: Role[] = [];
    try {
      const session = access.session(sessionToken(req.headers.cookie));
      roles = session ? rolesOf(session) : [];
    } catch {
      // Stop All never waits on the session store: a session that cannot be read acts as this computer.
    }
    return { roles, label: actorLabel(roles), device: codeDevice(req) };
  };
  // Stop All says so when it acted but the log does not have it yet.
  const robotApi: RobotApi = {
    view: () => robot.view(),
    act: async (action, body, actor) => {
      const r = await robot.act(action, body, actor);
      if (action !== 'stop-all' || !r.ok) return r;
      const there = waits(nowFn().getTime());
      return { ...r, ...(log.held.length > 0 || stopsToKeep.length > 0 ? { saved: false } : {}), ...(there ? { waits: there } : {}) };
    },
  };
  const serverDeps = {
    robot: robotApi,
    actorOf,
    version: config.version,
    surfacesDir: config.surfacesDir,
    uiDir: config.uiDir,
    bus,
    getState: () => state,
    getLive: () => liveScores.snapshot(),
    getStream: () => log.stream,
    startedAt,
    clients,
    screens,
    api,
    // The event's own pack once the event is set up; before that, OPENARENA_PACK_ID or the program's default pack.
    getSeason: () => publicSeason(engine.program(), state.event.settings?.seasonPackId ?? config.packId ?? null, packs.packs()),
    // The pack the event scores with, so public results carry points by period.
    getPack: () => engine.pack(),
    ...(options.now ? { now: options.now } : {}),
  };
  const server = trackConnections(createOpenArenaServer(serverDeps));
  // An explicit port (the environment, or 0 in tests) wins over machine settings.
  const wantPort = config.portExplicit || config.port !== DEFAULT_PORT ? config.port : machine.settings.port;

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(wantPort, config.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') throw new CoreStartError('boot.portInUse', err);
    throw err;
  }

  undo.push(() => endServer(server));

  const snapTimer = setInterval(() => snapshot(), 60_000);
  snapTimer.unref();
  const saveTimer = setInterval(() => {
    if (log.held.length > 0) saveHeld();
    keepStops();
    if (undoSwitch) callOffSwitch();
  }, options.saveRetryMs ?? SAVE_RETRY_MS);
  saveTimer.unref();
  const backupTimer = setInterval(() => {
    // A copy on the main thread never runs during a match: Stop All and the robot link never wait on it.
    if (Object.values(state.matches.byKey).some((r) => r.state === 'running')) return;
    try {
      backupNow('interval');
    } catch {
      // A failed backup shows on the console through the log; the show keeps running.
    }
  }, BACKUP_EVERY_MS);
  backupTimer.unref();
  undo.push(() => [snapTimer, saveTimer, backupTimer].forEach((t) => clearInterval(t)));

  const port = (server.address() as AddressInfo).port;
  servingPort = port;
  if (config.savePort && config.portExplicit && machine.settings.port !== port) machine.update({ port });
  bootMachinePort = machine.settings.port;
  if (config.lan !== false) {
    lanState = await startLan({
      machineDir: machine.dir,
      port,
      bindings: machine.settings.bindings,
      createServer: (tls) => trackConnections(createOpenArenaServer({ ...serverDeps, tls })),
      eventDays: () => [...(events.event ? [events.event] : []), ...(library?.list() ?? [])],
      ...(options.lanHooks ?? {}),
      ...(options.now ? { now: options.now } : {}),
    });
  }
  const host = config.host.includes(':') ? `[${config.host}]` : config.host;

  return {
    config,
    port,
    url: `http://${host}:${port}/`,
    log,
    bus,
    server,
    state: () => state,
    append,
    machine,
    events,
    lan: () => lanState,
    engine,
    timer,
    packs,
    robot,
    restartLoses: () => !unsavedFile.holds(log.held) || undoSwitch || stopsToKeep.length > 0,
    switchEvent,
    deleteEvent,
    async close(reason?: string, opts?: { operator?: boolean }) {
      if (closed) return;
      closed = true;
      engine.stopMakingSchedule();
      if (restartTimer) clearTimeout(restartTimer);
      if (reopenTimer) clearTimeout(reopenTimer);
      if (undoSwitch) callOffSwitch();
      keepStops();
      // Quit and restart: the robot gets STOP first and robot control turns off. Running matches stay for the match timer.
      try {
        await robot.stopForClose({ abortMatches: false, reason: 'OpenArena stopped or restarted.' });
      } catch {
        // robot.shutdown() below still stops the robot and closes its socket.
      }
      try {
        stager.onCleanClose(opts?.operator === true);
      } catch {
        // The restore stays staged and unarmed; the admin stages it again after the restart.
      }
      reason ??= switching ? 'The event was closed in OpenArena.' : 'OpenArena stopped normally.';
      clearInterval(snapTimer);
      clearInterval(saveTimer);
      clearInterval(backupTimer);
      timer.stopAll();
      liveScores.stop();
      robot.shutdown();
      if (!options.monitor) monitor.stop();
      access.close();
      await stopLan(lanState);
      await endServer(server);
      try {
        append({
          program,
          eventKey,
          source: 'openarena',
          confidence: 'authoritative',
          visibility: 'private',
          type: 'log.closed',
          data: { reason },
        });
      } catch {
        // A full disk never stops a close. The log is whole without this line.
      }
      snapshot(true);
      log.close();
      await hold.release();
    },
  };
}
