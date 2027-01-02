/**
 * Composes the core: event folder, log, state, bus, snapshots, and server.
 * Every write goes through `append`, which logs first and only then updates
 * state and tells listeners, so state is always what the log says. The one
 * exception is `appendSafety`: Stop All, a match clock that ran out, the emergency banner, and an emergency call act first.
 */

import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { basename, dirname, join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { ProgramRegistry, type AnyEnvelope, type EnvelopeInput, type EventModeSet, type FieldMode, type StopVia } from '@openarena/event-log';
import { DEFAULT_PORT, andList, initialState, matchName, packWithRules, says, type LogDamage, type MatchRecord, type OpenArenaState, type Role, type ScreenBreak, type ScreenFun, type ScreenSeen } from '@openarena/domain';
import { matchLengthSec, type SeasonPack } from '@openarena/schemas';
import { EventBus } from './bus.js';
import type { CoreConfig } from './config.js';
import { EventFolder, Line, atomicWriteLater, jsonText } from './folder.js';
import { holdFolder, type FolderHold } from './folder-lock.js';
import { Crowd } from './crowd.js';
import { createOpenArenaServer, publicState, withNow, type RequestActor, type RobotApi } from './http.js';
import { asking, holdAnswer, savedOf, type Asking } from './answers.js';
import { EventLog, LogAppendError, LogWriteError, readStreamFile, streamFileName } from './log.js';
import { knownLogs, withMissing } from './log-known.js';
import { DriveSilentError, driveOf, driveSilent, drivesFull, holdSilent, readFirst, readOutside, writtenWithin } from './outside.js';
import { withChoices } from './log-loss.js';
import { TwoYes } from './two-yes.js';
import { reduce, replay } from './state/reduce.js';
import { RobotService, actorLabel, matchTimingFromPack, robotBuildVersion } from './robot.js';
import { Snapshotter } from './snapshots.js';
import { noRobotSocket } from './simulation.js';
import { StopCount } from './stop-count.js';
import { UnsavedFile } from './unsaved.js';
import { updateHold, updateRefusal, type OtherEvent, type UpdateHold } from './update-hold.js';
import { AccessStore, codeDevice, rolesOf, WrongCodes } from './desk/access.js';
import { createDeskApi } from './desk/api.js';
import { eventMidnight } from './desk/sessionEnd.js';
import { PROFILES, offersFtcRobotControl, profileFor } from './desk/catalog.js';
import { sessionToken } from './desk/request.js';
import { SecondDesk } from './desk/second-desk.js';
import { createDeskTrust } from './desk/trust.js';
import { DamagedEventError, EventStore } from './desk/eventStore.js';
import { createEventSwitch, type DeskEvents } from './desk/eventSwitch.js';
import { fillEvent, type EventLibrary } from './desk/library.js';
import { endServer, startLan, stopLan, trackConnections, type LanState } from './desk/lan.js';
import { MachineStore, UnreadableFileError } from './desk/machine.js';
import { countedLevel, logTeams, settingsFromStored, syncSetup, tierLabel } from './desk/setupSync.js';
import { LoopLagMonitor, endsWithin } from './watchdog.js';
import { findApiRoute, handleApi } from './allinone/api.js';
import { BACKUP_EVERY_MS, BACKUP_SAYS, BackupStore, RESTORE_MARKER, RestoreStager, applyStagedRestore, backupInfo, eventAside, restoreAhead, restoreRuns, takeRestoreMarker, type BackupWritten, type SavedLog, driveSays } from './allinone/backup.js';
import type { RestoreDeps } from './allinone/backup-api.js';
import { Engine } from './allinone/engine.js';
import { Crew } from './allinone/crew.js';
import { CrewAccess } from './allinone/crew-access.js';
import { Playoffs } from './allinone/playoffs.js';
import { Day } from './allinone/day.js';
import { Pits } from './allinone/pits.js';
import { MatchTimer } from './allinone/match-timer.js';
import { ClockSet } from './clock-set.js';
import { LiveScoreFeed } from './allinone/live-score.js';
import { PackRegistry } from './allinone/packs.js';
import { publicSeason } from './season.js';
// @ts-ignore The start times of the matches to come, as on the screens.
import { publicTimes } from '../../../surfaces/shared/next-rows.js';

/** How often a Stop All or banner change the disk refused is tried again. */
const SAVE_RETRY_MS = 5000;

/** How long the answer to a stop or a banner change waits to say that it is saved. It is in force before that. */
const SAFETY_ANSWER_MS = 250;
/** A Stop All or banner change that is not saved after this goes in a file of its own too (unsaved.ts). */
const KEEP_AFTER_MS = 50;
/** What the core does with a save goes on in steps of this, so a stop never waits for a long one. */
const TELL_MS = 8;
/** An answer and an event switch wait this long for a backup. The drive it goes to may never answer. */
const BACKUP_WAIT_MS = 10_000;
/** The longest compareAgain waits for a moment without a running match. */
const COMPARE_LATEST_MS = 30 * 60_000;
/** A quit waits this long. The desktop app ends a core that takes 5 s. */
const CLOSE_BACKUP_MS = 2000;
/** An entry that waits this long for the disk makes the desk say that the log is not writing. */
const SLOW_SAVE_MS = 3000;

/** Requests that act first and never wait for the disk before they answer. */
const STOPS = new Set(['/api/match/abort', '/api/match/end', '/api/emergency/raise', '/api/emergency/clear']);
/** A tablet saying it is here: nothing it is told is saved. */
const PRESENCE = '/api/score/presence';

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

/** The Stop Alls on the Events home that stood in for an event with a running match. The event stops that match when it opens, and takes them out. */
const HOME_STOPS = 'home-stops.json';
const HOME_STOPS_MOST = 200;
interface HomeStop {
  at: string;
  byRole: string;
  via?: StopVia;
  /** The event's id. */
  event: string;
  /** The start time of each match it stops, by key: a replay is not that match. null: the log could not be read, so any match that runs. */
  matches: Record<string, string | null> | null;
}

export class CoreStartError extends Error {
  constructor(
    readonly messageId: 'boot.portInUse' | 'boot.folderNotWritable' | 'boot.folderInUse' | 'boot.restoreRuns' | 'boot.eventNotWritable' | 'boot.eventDamaged' | 'boot.eventFailed',
    cause?: unknown,
    event?: { name: string; folder: string },
  ) {
    super(fillEvent(says(messageId), event ?? { name: 'this event', folder: 'the event folder' }), { cause });
    // A file that cannot be read says itself what to do, also when this error is wrapped again.
    const root = cause instanceof CoreStartError ? cause.cause : cause;
    if (root instanceof UnreadableFileError) this.message = root.message;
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
  /** Logs one event. It is in `state` at once, and on the disk, in `log.events` and on the screens once `saved` resolves. */
  append: (input: EnvelopeInput) => AnyEnvelope;
  /** Resolves once all that was logged so far is on the disk; rejects when the disk refused it, and then none of it happened. */
  saved: () => Promise<void>;
  robot: RobotService;
  /** operator: a clean stop the operator chose (quit, or restart from here). Only then can the restore button have its restore at the next start. */
  close: (reason?: string, opts?: { operator?: boolean }) => Promise<void>;
  switchEvent: DeskEvents['switchTo'];
  deleteEvent: DeskEvents['deleteEvent'];
  /** Machine settings (network, codes, TLS, the backup location), outside the event folder. */
  machine: MachineStore;
  /** event.json and teams.json. */
  events: EventStore;
  /** The LAN endpoints this core serves, and why any is not serving. */
  lan: () => LanState;
  engine: Engine;
  timer: MatchTimer;
  packs: PackRegistry;
  /** True when a stop or restart now would lose a Stop All or banner change that no disk took. */
  restartLoses: () => boolean;
  /** What an update of OpenArena has to wait for. */
  updateHold: () => UpdateHold;
  /** Checks that an update may start and backs up the open event. Why it may not, or null. */
  prepareUpdate: (asked: boolean) => Promise<string | null>;
}

/** The desktop app stops waiting for the answer about an update after 60 seconds (UPDATE_ANSWER_MS), so a later yes would stop the core for nothing. */
const PREPARE_UPDATE_MS = 45_000;

/** Time for the answer to a restart to reach the page. */
const RESTART_ANSWER_MS = 250;
const SWITCH_RESTART_MS = 10_000;

export interface StartOptions {
  now?: () => Date;
  /** A clock that nobody sets. Defaults to the computer's steady one, or to `now` when that is given. */
  steady?: () => number;
  /** The event-loop monitor the watchdog heartbeat reads; one is made when absent. */
  monitor?: LoopLagMonitor;
  /** Least ms between live score writes per match (tests shorten it). */
  liveScoreGapMs?: number;
  /** How often a Stop All or banner change the disk refused is tried again (tests shorten it). */
  saveRetryMs?: number;
  /** How often a delay card is looked at for the end of its day (tests shorten it). */
  dayCheckMs?: number;
  /** Test hooks for LAN serving. */
  lanHooks?: Pick<Parameters<typeof startLan>[0], 'interfaces' | 'teamTools'>;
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
  /** BACKUP_WAIT_MS (tests shorten it). */
  backupWaitMs?: number;
  /** SAFETY_ANSWER_MS (a test that wants the stop saved gives a slow disk longer). */
  safetyAnswerMs?: number;
  /** COMPARE_LATEST_MS (tests shorten it). */
  compareLatestMs?: number;
  /** The first REOPEN_MS (tests shorten it). */
  reopenMs?: number;
  /** Called before this start copies a backup, with its name, and with null after it. The copy can take minutes and gives no sign of life, so it waits for this. */
  restoring?: (from: string | null) => void | Promise<void>;
  /** The demo: pinned, with its own sentence. */
  demo?: boolean;
  /**
   * Where backups go until the admin chooses a folder. Absent: a backups folder beside the events folder
   * when this run has an event library (not the demo); null: no default, so backups wait for a folder.
   */
  defaultBackupDir?: string | null;
  /**
   * The desktop window's per-run key (OPENARENA_DESK_KEY). Absent or null: every plain loopback request is the
   * desk. Set: a browser on this computer is the desk only with the window header or the trust setting.
   */
  deskWindowKey?: string | null;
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

/** Starts a core on an event folder. The folder is this core's until it closes; a second core is refused before it reads or writes anything there. */
export async function startCore(config: CoreConfig, options: StartOptions = {}): Promise<RunningCore> {
  let hold: FolderHold | null;
  try {
    hold = await holdFolder(config.dataDir);
  } catch (err) {
    throw new CoreStartError('boot.folderNotWritable', err);
  }
  if (!hold) throw new CoreStartError(restoreRuns(config.settingsDir ?? join(dirname(config.dataDir), 'machine'), config.dataDir) ? 'boot.restoreRuns' : 'boot.folderInUse');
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
  const lanOn = config.lan !== false && !config.simulation;
  let machine: MachineStore;
  let restoreOutcome: ReturnType<typeof applyStagedRestore> = null;
  try {
    const from = restoreAhead(settingsDir, config.dataDir);
    if (from !== null) await options.restoring?.(from);
    try {
      restoreOutcome = applyStagedRestore(settingsDir, config.dataDir);
    } finally {
      if (from !== null) await options.restoring?.(null);
    }
    const aside = eventAside(settingsDir, config.dataDir);
    if (aside) throw new Error(`The event is still in ${aside}.`);
    folder.ensure();
    machine = new MachineStore(settingsDir);
  } catch (err) {
    throw new CoreStartError('boot.folderNotWritable', err);
  }
  // A restore put a new folder here.
  if (!(await hold.follow())) throw new CoreStartError('boot.folderInUse');
  const nowFn = options.now ?? (() => new Date());
  const loopbackIsDesk = options.loopbackIsDesk !== false;
  const unsavedFile = new UnsavedFile(machine.dir, config.dataDir);
  try {
    unsavedFile.cutRefused(folder);
  } catch (err) {
    throw new CoreStartError('boot.folderNotWritable', err);
  }
  let events: EventStore;
  try {
    events = new EventStore(folder);
  } catch (err) {
    throw new CoreStartError(err instanceof DamagedEventError ? 'boot.eventDamaged' : 'boot.folderNotWritable', err, { name: 'this event', folder: config.dataDir });
  }
  // state is read lazily, after it is set below.
  // One line in the log each time the count reaches the alarm. A log that cannot be written never fails a sign-in.
  const wrong = new WrongCodes(options.now, (seen) => {
    try {
      engine.writeDesk('desk.config.changed', { section: 'wrongCodes', byRole: 'core', action: 'many', ...seen }, 'core');
    } catch (err) {
      console.error(err instanceof Error ? err.message : err);
    }
  });
  const access = new AccessStore(machine, options.now, undefined, {
    wrong,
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

  const programs = new ProgramRegistry(PROFILES.map((p) => p.programId));
  const defaultBackupDir = options.defaultBackupDir !== undefined ? options.defaultBackupDir : options.library && !options.demo ? join(dirname(options.library.root), 'backups') : null;
  /** Snapshots and backups: slow, and nothing waits for them but each other. */
  const slowLine = new Line();
  const backups = new BackupStore(machine.dir, { defaultPath: defaultBackupDir, line: slowLine });
  // After a restore the event is meant to have less than its newest backup.
  let known = await knownLogs(folder, `openarena:${eventKey}`, eventKey, options.home || !setup || existsSync(folder.path(RESTORE_MARKER)) ? null : backups.target());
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
      // What the last run could not log goes in the log before anything reads it: a stopped match never starts again by itself.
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
  const failed = (err: unknown): void => {
    logError = (err as NodeJS.ErrnoException).code ?? 'write';
  };
  /**
   * False while the core starts: then each append is on the disk before the next line runs. After that no save holds
   * up this thread, and there are three states. `state` has everything asked for, and every rule is checked on it.
   * `savedState` has what is on the disk. `inView` is that and every stop and banner change: what screens and pages
   * get. When the disk refuses, `state` goes back to `inView`.
   */
  let live = false;
  let savedState = state;
  let inView = state;
  /** The state after each event that waits for the disk, so it is worked out once. */
  let after = new Map<AnyEnvelope, OpenArenaState>();
  /** The state for the code that runs now. A request that acts on something the disk does not have yet answers once it does. */
  const readable = (): OpenArenaState => {
    const request = asking.getStore();
    if (!live || !request) return state;
    if (request.reads) return inView;
    if (!request.wrote && request.seen !== state) {
      request.seen = state;
      request.looked = log.settled();
      request.looked.catch(() => undefined);
    }
    return state;
  };
  const wrote = (request: Asking): void => {
    request.wrote = true;
    const saved = log.settled();
    saved.catch(() => undefined);
    request.saves.push(saved);
  };

  const stopCount = new StopCount(log.all());
  const append = (input: EnvelopeInput): AnyEnvelope => {
    stopCount.see(input as unknown as AnyEnvelope);
    let ev: AnyEnvelope;
    if (live) {
      ev = log.queue(input);
      state = reduce(state, ev);
      after.set(ev, state);
      const request = asking.getStore();
      if (request && !request.reads) wrote(request);
      return ev;
    }
    try {
      ev = log.append(input);
    } catch (err) {
      if (!(err instanceof LogAppendError)) failed(err);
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
   * Stop All, the end of a match, and the emergency banner: in force and on every screen first, then the log. When the disk refuses, the
   * event is held and written before anything else once a write works. A file beside the machine settings has the event
   * meanwhile, so a restart does not lose it.
   */
  const appendSafety = (input: EnvelopeInput): AnyEnvelope => {
    stopCount.see(input as unknown as AnyEnvelope);
    const ev = log.hold(input);
    state = reduce(state, ev);
    if (live) {
      after.set(ev, state);
      inView = reduce(inView, ev);
      setTimeout(keepHeld, KEEP_AFTER_MS).unref();
    }
    bus.publish(ev);
    if (!live) saveHeld();
    return ev;
  };
  const keepHeld = (): Promise<void> => unsavedFile.keepLater(log.held, machine.line);
  const saveHeld = (): void => {
    if (live) return log.saveSoon();
    try {
      log.writeHeld();
    } catch (err) {
      failed(err);
      return;
    } finally {
      unsavedFile.keep(log.held);
    }
    logError = null;
    snapshot();
  };
  // A snapshot holds only what the log holds.
  const snapshot = (force = false): void => {
    if (live) snapshotter.maybeWrite(savedState, force);
    else if (log.held.length === 0) snapshotter.maybeWrite(state, force);
  };
  const withHeld = (): OpenArenaState => log.held.reduce((s, ev) => reduce(s, ev), savedState);
  /** Whether a held stop still has something to stop in `s`. */
  const applies = (s: OpenArenaState, ev: AnyEnvelope): boolean => {
    const match = s.matches.byKey[(ev.data as { matchKey?: string }).matchKey ?? ''];
    if (ev.type === 'match.ended') return match?.state === 'running';
    if (ev.type === 'match.aborted') return match?.state === 'running' || match?.state === 'loaded';
    return true;
  };
  /** True once every stop so far is saved. False after SAFETY_ANSWER_MS, or as soon as the disk refuses one and the file beside the settings has had its turn. */
  const safetySaved = (): Promise<boolean> =>
    Promise.race([
      Promise.all([log.heldSettled().then((ok) => ok || keepHeld().then(() => false)), keepStops(), callingOff()]).then(([ok]) => ok),
      new Promise<boolean>((done) => setTimeout(() => done(false), options.safetyAnswerMs ?? SAFETY_ANSWER_MS).unref()),
    ]);
  /** How many stops and banner changes the disk has not taken, once that is worth a word: a healthy save is over sooner. */
  const unsaved = (): number => (logError !== null || log.waitedMs > KEEP_AFTER_MS ? log.held.length : 0);
  const goLive = (): void => {
    savedState = log.held.length === 0 ? state : replay(log.all(), initialState());
    inView = state;
    live = true;
    snapshotter.runLater(slowLine);
    machine.runLater();
    crewAccess.runLater();
    log.runLater({
      saved: async (entries) => {
        logError = null;
        // A held event went out when it happened, and stays on top of what is saved until its own turn.
        const stops = entries.filter((e) => e.safety).map((e) => e.event);
        let held = log.held;
        let from = performance.now();
        for (const { event, safety } of entries) {
          if (performance.now() - from > TELL_MS) {
            await new Promise((done) => setImmediate(done));
            from = performance.now();
            held = log.held;
          }
          savedState = after.get(event) ?? reduce(savedState, event);
          after.delete(event);
          if (safety) stops.shift();
          inView = stops.length === 0 && held.length === 0 ? savedState : [...stops, ...held].reduce((s, ev) => reduce(s, ev), savedState);
          if (!safety) bus.publish(event);
        }
        void keepHeld();
        snapshot();
      },
      stillApply: (held) => {
        let s = savedState;
        return held.filter((ev) => {
          if (!applies(s, ev)) return false;
          s = reduce(s, ev);
          return true;
        });
      },
      refused: (err, lost, moved) => {
        failed(err.cause ?? err);
        if (log.uncut) void unsavedFile.keepRefused(log.uncut, machine.line);
        after = new Map();
        state = inView = withHeld();
        if (moved) bus.renumber(log.stream, log.lastSeq, log.held);
        robot.notLogged(lost.filter((ev) => ev.type.startsWith('desk.robot.')).length);
        void keepHeld();
      },
    });
  };
  // The log went on in a new file or was restored, so these get a new place in it. A match that is not running needs no stop.
  for (const { schemaVersion: _v, stream: _s, seq: _q, id: _i, ...input } of log.displaced) {
    const matchKey = (input.data as { matchKey?: string }).matchKey;
    if ((input.type === 'match.aborted' || input.type === 'match.ended') && state.matches.byKey[matchKey ?? '']?.state !== 'running') continue;
    appendSafety(input as EnvelopeInput);
  }
  unsavedFile.keep(log.held);

  // Another event was chosen and this one is closing (eventSwitch below).
  let switching = (): boolean => false;
  let callingOff = async (): Promise<void> => undefined;
  const packs = options.packs ?? new PackRegistry();
  let playoffs: Playoffs | null = null;
  let liveScores: LiveScoreFeed | null = null;
  const clockSet = new ClockSet(() => nowFn().getTime(), options.steady ?? (options.now ? () => nowFn().getTime() : () => performance.now()));
  const engine = new Engine({
    append,
    appendSafety,
    state: readable,
    saved: () => log.settled(),
    now: nowFn,
    startMs: (at) => clockSet.startMs(at),
    packs,
    program,
    eventKey,
    simulation: config.simulation === true,
    closing: () => switching(),
    late: (value, matchKey) => stopCount.late(value, matchKey),
    robotsActive: (): boolean => robot.active(),
    stopRobot: (matchKey, byRole) => robot.stopMatch(matchKey, byRole),
    selectionAt: (): number | null => apiDeps.day.parts()?.selectionAt ?? null,
    comingStarts: (): Array<{ record: MatchRecord; atMs: number | null }> => (publicTimes as (s: object, now: number, field: null) => Array<{ record: MatchRecord; atMs: number | null }>)(publicState(readable(), {}, engine.pack()), nowFn().getTime(), null),
    stoppedNone: () => stopCount.stopped('match'),
    resultGuard: (k, n) => playoffs?.correctionProblem(k, n) ?? null,
    beforeCommit: (k) => liveScores?.flush(k),
    // Beside the sign-ins, not in the log: which tablet holds each scorer station, for this event only.
    holders: {
      load: () => {
        const stored = machine.readJson<{ eventKey?: unknown; stations?: Record<string, unknown> }>('scorer-stations.json');
        return stored?.eventKey === eventKey ? (stored.stations ?? {}) : {};
      },
      save: (stations) => void machine.writeLater('scorer-stations.json', { eventKey, stations }),
    },
  });
  playoffs = new Playoffs({ append, state: readable, now: nowFn, saved: () => log.settled() }, engine);
  const crewAccess = new CrewAccess({
    machineDir: machine.dir,
    eventKey: () => engine.eventKey(),
    now: nowFn,
    wrong,
    codeStamp: () => access.codeStamp(),
    signedIn: (seatId, device) => access.seats(engine.eventKey()).get(seatId) === device,
  });
  undo.push(() => crewAccess.close());
  /** Every entry, also those that still wait for the disk. A page is shown what is saved. */
  const entries = (): readonly AnyEnvelope[] => (asking.getStore()?.reads ? log.all() : [...log.all(), ...log.waiting]);
  engine.crew = new Crew({
    state: readable,
    now: nowFn,
    events: entries,
    saved: () => log.settled(),
    access,
    crewAccess,
    machine,
    folder,
    saveFile: (name, value) => events.line.add(() => atomicWriteLater(folder.path(name), jsonText(value))),
    scoreChanged: (k) => liveScores?.schedule(k),
  }, engine);

  /** The robot service's last log entry. */
  let robotLogged: AnyEnvelope | null = null;
  const robot = new RobotService({
    program: () => engine.program(),
    eventKey: () => engine.eventKey(),
    matchTiming: () => {
      const pack = engine.pack();
      return pack ? matchTimingFromPack(pack) : null;
    },
    matchMs: () => {
      const pack = engine.pack();
      return pack ? matchLengthSec(pack) * 1000 : null;
    },
    append: (input) => (robotLogged = input.type === 'desk.robot.stopAll' || input.type === 'match.aborted' ? appendSafety(input) : append(input)),
    saved: () => log.settled(),
    stops: stopCount,
    getState: readable,
    // Stop All writes match.aborted through the engine (matchflow). The cause keeps an event switch apart from a Stop All in the log.
    abortRunning: (byRole, via, cause, only) => engine.stopAllAborts(byRole, via, cause, only),
    programAllowsFtcDs: () => {
      const profile = profileFor(engine.program());
      return profile !== null && offersFtcRobotControl(profile);
    },
    ...(options.verifyAdminCode
      ? { verifyAdminCode: options.verifyAdminCode }
      : { verifyAdminCode: (code, device) => access.check(device, code), adminCodeSet: () => access.hasCode(), adminCodeIsDefault: () => access.usesDefaultCode(), adminCodeTooEasy: () => access.codeTooEasy() }),
    experimentalOn: () => !config.simulation && machine.settings.experimental.ftcRobotControlUnverified,
    ...(config.simulation ? { openUdp: noRobotSocket } : {}),
    ...(options.robotManualLoop ? { manualLoop: true } : {}),
    machineDir: machine.dir,
    openArenaVersion: () => robotBuildVersion(config.version),
  });

  undo.push(() => robot.shutdown());

  const afterSetupChange = () => syncSetup({ events, program, eventKey, state: readable, append, saved: () => log.settled(), engine });
  if (events.event?.eventKey === eventKey) {
    events.takeMode(state.mode);
    const level = countedLevel(state);
    if (level !== undefined) {
      const recounted = state.scoring.recounts?.length ? log.all().flatMap((e) => (e.type === 'desk.settings.applied' && e.data.recount ? ((e.data.event ?? []) as Array<{ from: unknown }>).map(({ from }) => ({ from: String(from), at: e.at })) : [])).at(-1) : undefined;
      events.takeLevel(level, tierLabel(engine), recounted);
    }
    // A damaged log may have lost the newest list, so the file has the say then.
    if (log.damaged.length === 0) events.takeTeams(state.teams);
  }
  afterSetupChange();
  robot.turnOffAtStart();
  if (access.codesFault()) engine.writeDesk('desk.config.changed', { section: 'codesUnreadable', byRole: 'core' }, 'core');
  for (const r of events.repairs) engine.writeDesk('desk.config.changed', { section: r.file === 'teams.json' ? 'teams' : 'event', byRole: 'core', action: 'repaired' }, 'core');
  if (restoreOutcome && !restoreOutcome.ok) {
    engine.writeDesk('desk.config.changed', { section: 'restore', byRole: 'admin', action: 'failed' }, 'admin');
    console.error(`The restore from ${restoreOutcome.from} did not finish: ${restoreOutcome.problems.join(' ')}`);
  }

  takeRestoreMarker(config.dataDir, ({ from }) => engine.writeDesk('desk.backup.restored', { fromLabel: from, throughSeq: log.lastSeq }));

  const library = options.library ?? null;
  const home = Boolean(library && options.home);
  // The screens keep the banner of the event that did not open. Its log still says it is up, so one cleared here stays cleared.
  const up = options.openFailed?.emergency;
  const shown = state.alerts.emergency;
  const copy = home ? machine.readJson<HomeBanner>(HOME_BANNER) : null;
  // One that was here only for an event goes once that event does not have it up any more. One raised here stays.
  const over = shown !== null && copy?.over === true && copy.eventId === shown.eventId && copy.of !== up?.eventId;
  if (over) appendSafety({ program, eventKey, source: 'openarena', confidence: 'authoritative', visibility: 'public', type: 'emergency.cleared', data: { kind: shown.kind, clearedBy: 'desk' } } as EnvelopeInput);
  // Shown here before, and maybe cleared here. By its id, because the clock may have been set back since.
  const shownBefore = up && (copy?.of === up.eventId || machine.readJson<{ eventId?: unknown }>(CLEARED_BANNER)?.eventId === up.eventId);
  const newerHere = up && shown && copy?.eventId !== shown.eventId && Date.parse(shown.raisedAt) >= Date.parse(up.raisedAt);
  if (up && (over || (!shownBefore && !newerHere))) {
    const raised = appendSafety({ program, eventKey, source: 'openarena', confidence: 'authoritative', visibility: 'public', type: 'emergency.raised', data: { kind: up.kind, message: up.message, ...(up.place ? { place: up.place } : {}), raisedBy: up.raisedBy } } as EnvelopeInput);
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
        void machine.writeLater(CLEARED_BANNER, { eventId: up.eventId });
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
    // Read once: only this core writes it while the event is open, and a Stop All must not wait for the disk behind a banner.
    let there = machine.readJson<HomeBanner>(HOME_BANNER);
    const endCopy = (): void => {
      if (!there || there.over || there.of === state.alerts.emergency?.eventId) return;
      const over = { ...there, over: true } satisfies HomeBanner;
      try {
        void machine.writeLater(HOME_BANNER, over).then(() => (there = over), () => undefined);
      } catch {
        // Tried again at the next banner change and the next start.
      }
    };
    endCopy();
    bus.subscribe((ev) => {
      if (ev.type.startsWith('emergency.')) endCopy();
    });
  }

  /** Whether the clock of a running match had run out at a time. Then the match timer logs its end. A time before its start means that the computer's clock was set back. */
  const ranOut = (r: MatchRecord, pack: SeasonPack | null, at: number): boolean => pack !== null && at >= Date.parse(r.startedAt ?? '') + matchLengthSec(pack) * 1000;
  /** The Stop Alls pressed here that no file has yet. */
  let stopsToKeep: HomeStop[] = [];
  const homeStops = (): HomeStop[] => {
    const stops = machine.readJson<{ stops?: unknown }>(HOME_STOPS)?.stops;
    return Array.isArray(stops) ? (stops as HomeStop[]).filter((s) => typeof s?.at === 'string' && typeof s.byRole === 'string' && typeof s.event === 'string' && typeof s.matches === 'object') : [];
  };
  /** Those in the file. Read once, so that no Stop All waits for the disk: only this core writes it while the Events home is open. */
  let keptStops = home ? homeStops() : [];
  let keeping: Promise<void> | null = null;
  const keepStops = (): Promise<void> => {
    if (keeping) return keeping.then(keepStops);
    if (stopsToKeep.length === 0) return Promise.resolve();
    const stops = [...stopsToKeep];
    keeping = (async () => {
      try {
        const all = [...keptStops, ...stops].slice(-HOME_STOPS_MOST);
        await machine.writeLater(HOME_STOPS, { stops: all });
        keptStops = all;
        stopsToKeep = stopsToKeep.filter((s) => !stops.includes(s));
      } catch {
        // Tried again with the save timer. The answer to the Stop All says it is not saved.
      }
    })().finally(() => (keeping = null));
    return keeping;
  };
  let waiting = options.openFailed?.stops ?? null;
  /** The pack another event plays by, with its own match lengths. */
  const playedPack = (s: OpenArenaState): SeasonPack | null => {
    const base = packs.pack(s.event.settings?.seasonPackId);
    return base && packWithRules(base, s.event.rules, s.event.settings?.eventTier);
  };
  /** The matches a Stop All here at `at` stops in the event that waits to open. null: its log could not be read, so any. */
  const stoppedThere = (at: number): MatchRecord[] | null => {
    const left = waiting?.state;
    return left ? Object.values(left.matches.byKey).filter((r) => r.state === 'running' && !ranOut(r, playedPack(left), at)) : null;
  };
  if (home) {
    bus.subscribe((ev) => {
      if (ev.type !== 'desk.robot.stopAll' || !waiting) return;
      const running = stoppedThere(Date.parse(ev.at));
      if (running?.length === 0) return;
      const { byRole, via } = ev.data as Pick<HomeStop, 'byRole' | 'via'>;
      stopsToKeep.push({ at: ev.at, byRole, ...(via ? { via } : {}), event: waiting.id, matches: running && Object.fromEntries(running.map((r) => [r.match.matchKey, r.startedAt])) });
      void keepStops();
    });
  } else if (library && options.currentId) {
    const pack = engine.pack();
    const all = homeStops();
    const own = all.filter((s) => s.event === options.currentId);
    for (const { at, byRole, via, matches } of own) {
      engine.stopAllAborts(byRole, via, 'stopAll', (r) => (matches ? matches[r.match.matchKey] === r.startedAt : !ranOut(r, pack, Date.parse(at))));
    }
    // Used once, so none of them ever stops a later match.
    if (own.length > 0 && unsavedFile.holds(log.held)) {
      try {
        machine.writeJson(HOME_STOPS, { stops: all.filter((s) => !own.includes(s)) });
      } catch {
        // Tried again at the next start of this event.
      }
    }
  }
  /** What a Stop All here at `at` does to the event that waits to open, or null when it had no match to stop. */
  const waits = (at: number): { saved: boolean; says: string } | null => {
    if (!waiting) return null;
    const { name } = waiting;
    const running = stoppedThere(at);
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
  // The robot hears of a banner at once, also of one that is cleared before the next turn of its loop.
  bus.subscribe((ev) => {
    if (ev.type === 'emergency.raised') robot.emergencyRaised();
  });
  bus.subscribe(timer.onEvent);
  timer.resume(state);
  bus.subscribe(clockSet.onEvent);
  clockSet.resume(state);
  const feed = (liveScores = new LiveScoreFeed({ totals: (k) => engine.liveTotals(k), write: (k, s) => void engine.writeLiveScore(k, s), now: () => nowFn().getTime(), ...(options.liveScoreGapMs !== undefined ? { gapMs: options.liveScoreGapMs } : {}) }));
  undo.push(() => feed.stop());
  for (const ev of log.events.slice(-bus.size)) feed.track(ev);
  bus.subscribe(feed.onEvent);
  // The last run may have stopped before it showed the newest entry or foul.
  for (const [k, r] of Object.entries(state.matches.byKey)) if (['running', 'scoring', 'underReview'].includes(r.state) && (state.scoring.entries[k] || state.crew?.matches[k])) feed.schedule(k);

  const stager = new RestoreStager(machine.dir, config.dataDir);
  let backedThroughSeq = -1;
  // The Events home's lobby is not an event, so it has nothing to back up.
  // An event still in setup shares the key "unconfigured" with every other one, so its backup would overwrite theirs.
  const canBackUp = (): boolean => !(home || (library && !events.setupComplete) || !backups.target());
  /** What the event log lost, and what people decided about it. */
  const losses = (): LogDamage[] => withChoices(withMissing(log.damaged, known, readable(), entries), entries);
  let comparing = false;
  let compareSince: number | null = null;
  /**
   * The backup folder did not answer at the start. Now it does, so the event is compared with its backups after all.
   * That reads whole logs, so it waits for a good backup while no match runs. With a match on some field all the time,
   * it is done after COMPARE_LATEST_MS anyway.
   */
  const compareAgain = (): void => {
    if (comparing) return;
    compareSince ??= performance.now();
    if (performance.now() - compareSince < (options.compareLatestMs ?? COMPARE_LATEST_MS) && Object.values(state.matches.byKey).some((r) => r.state === 'running')) return;
    comparing = true;
    void knownLogs(folder, `openarena:${eventKey}`, eventKey, backups.target())
      .then((now) => {
        if (!now.backupsUnread) known = now;
      })
      .catch(() => undefined)
      .finally(() => (comparing = false));
  };
  /**
   * Drives that have not answered a backup for BACKUP_WAIT_MS, each with how many backups are still out there. Until they
   * are back, no other backup of that drive waits behind them. However many they are, they hold one file thread.
   */
  const stuckDrives = new Map<string, { out: number; back: () => void }>();
  /** Backups still going, with the log line about each. */
  const backing = new Set<Promise<unknown>>();
  type BackupReason = 'commit' | 'manual' | 'interval';
  /** Whoever asks waits for the backup, and for nothing the backup looks at. */
  const backupNow = (why: BackupReason) =>
    asking.exit(() => {
      const going = backup(why);
      backing.add(going);
      going.catch(() => undefined).finally(() => backing.delete(going));
      return going;
    });
  const backup = async (why: BackupReason): Promise<{ ok: boolean; reason: string | null } | null> => {
    if (!canBackUp()) return null;
    if (why === 'interval' && state.meta.lastSeq === backedThroughSeq) return { ok: true, reason: null };
    // The result or change it is for has to be in it. What the disk refuses never happened, and its own answer says so.
    await log.settled().catch(() => undefined);
    const whole = log.held.length === 0;
    const { saved } = log;
    const at = backups.target();
    if (at && stuckDrives.has(driveOf(at.path))) return { ok: false, reason: BACKUP_SAYS.noAnswer };
    // A read of this drive hangs already (outside.ts).
    if (at && driveSilent(at.path)) return record(why, whole, saved, { ok: false, reason: BACKUP_SAYS.noAnswer, label: at.label });
    if (at && drivesFull()) return record(why, whole, saved, { ok: false, reason: BACKUP_SAYS.twoSilent, label: at.label });
    if (at && readFirst()) return record(why, whole, saved, { ok: false, reason: BACKUP_SAYS.busy, label: at.label });
    const written = backups.write(config.dataDir, engine.eventKey(), saved);
    if (await writtenWithin(at?.path ?? config.dataDir, written, options.backupWaitMs ?? BACKUP_WAIT_MS)) return record(why, whole, saved, await written);
    const drive = driveOf(at?.path ?? config.dataDir);
    let stuck = stuckDrives.get(drive);
    if (!stuck) {
      stuckDrives.set(drive, (stuck = { out: 0, back: at ? holdSilent(at.path) : () => undefined }));
    }
    const mine = stuck;
    mine.out += 1;
    // It may still end, and then it is as good as any.
    void written.then((r) => {
      if ((mine.out -= 1) === 0) {
        stuckDrives.delete(drive);
        mine.back();
      }
      return closed ? undefined : record(why, whole, saved, r);
    });
    return record(why, whole, saved, { ok: false, reason: BACKUP_SAYS.noAnswer, label: at?.label ?? 'none' });
  };
  /** Logs how a backup went. */
  const record = async (why: BackupReason, whole: boolean, saved: SavedLog, r: Omit<BackupWritten, 'files'>) => {
    const prev = state.ops.lastBackup;
    let through = saved.seq;
    // A repeated failure on the timer is logged once, not every 5 minutes.
    if (r.ok || why !== 'interval' || !prev || prev.ok || prev.reason !== r.reason) {
      try {
        // The commit or the backup already happened, so its answer does not wait for this line. The status bar says when the log is not writing.
        engine.writeDesk('desk.backup.written', { locationLabel: r.label, throughSeq: saved.seq, ok: r.ok, ...(r.reason ? { reason: r.reason } : {}) });
        through += 1;
        await log.settled();
      } catch {
        // As above.
      }
    }
    // A failed backup, or one taken before a Stop All or banner change was saved, is made again at the next interval, also when nothing new was logged. So is one during which more was logged.
    backedThroughSeq = r.ok && whole && state.meta.lastSeq === through ? through : -1;
    if (r.ok && known.backupsUnread) compareAgain();
    return { ok: r.ok, reason: r.reason };
  };
  /** The other events on this computer, read again after a minute: every heartbeat asks. */
  let others: { at: number; days: readonly OtherEvent[] | null } | null = null;
  const readOthers = async (): Promise<void> => {
    if (!library) return;
    const at = performance.now();
    const days = await library.otherDays(options.openFailed ? null : currentId).catch(() => null);
    if (!others || others.at <= at) others = { at, days };
  };
  let readingOthers = false;
  /** As last read. The heartbeat and a Stop All never wait for the disk here. */
  const otherEvents = (): readonly OtherEvent[] | null => {
    if (!library) return [];
    // Not while a match is on the field: it holds an update by itself.
    if (!readingOthers && (!others || performance.now() - others.at > 60_000) && !Object.values(state.matches.byKey).some((r) => r.state === 'loaded' || r.state === 'running')) {
      readingOthers = true;
      void readOthers().finally(() => (readingOthers = false));
    }
    return others?.days ?? null;
  };
  const holdNow = (): UpdateHold =>
    updateHold(state, {
      home: home && !options.openFailed,
      event: events.setupComplete ? events.event : null,
      benchRunning: robot.benchRunning(),
      restore: stager.staged() !== null,
      tablets: engine.tabletsHere(),
      backedUp: backedThroughSeq === state.meta.lastSeq,
      backsUp: canBackUp(),
      others: otherEvents(),
      now: nowFn(),
    });
  const deskTrust = createDeskTrust({ loopbackIsDesk, windowKey: options.deskWindowKey ?? null, trustBrowsers: () => machine.settings.trustBrowsersOnThisComputer });
  const secondDesk = new SecondDesk({ access, machine, now: () => nowFn().getTime() });
  const restoreDeps: RestoreDeps = {
    stager,
    eventsRoot: library?.root ?? null,
    currentEventKey: () => engine.eventKey(),
    keyTakenByOther: (key) => library?.keyTaken(key, currentId) ?? false,
    logChange: (data) => void engine.writeDesk('desk.config.changed', data, data.byRole),
  };
  /** Logs a change that is already in its own file. */
  const fileChanged = (data: { section: string; byRole: string }): void => {
    const request = asking.getStore();
    if (request) request.fileFirst = true;
    engine.writeDesk('desk.config.changed', data, data.byRole);
  };
  const loss = { losses, log: (data: object & { byRole: string }) => void engine.writeDesk('desk.config.changed', data, data.byRole) };
  /** The planned break that is on. A plan that cannot be read must never stop a beat, a screen, or the desk. */
  const breakNow = (): ScreenBreak | null => {
    try {
      return apiDeps.day.breakNow();
    } catch {
      return null;
    }
  };
  const funNow = (): ScreenFun | null => {
    try {
      return apiDeps.day.funNow();
    } catch {
      return null;
    }
  };
  const apiDeps = {
    engine,
    packs,
    access,
    loopbackIsDesk,
    deskTrust,
    secondDesk,
    restore: restoreDeps,
    backups,
    folder,
    events: () => log.all(),
    held: () => log.held,
    saved: () => log.settled(),
    safetySaved,
    backupNow,
    // Bound to this event folder, so a restore staged here never lands in another event. It runs only after a restart from here.
    stageRestore: async (path: string) => {
      const info = await readOutside(path, BACKUP_WAIT_MS, () => backupInfo(path)).catch((err) => (err instanceof DriveSilentError ? err : null));
      if (!info || info instanceof DriveSilentError) return [info ? driveSays(info) : BACKUP_SAYS.silent];
      await stager.stage({ path, label: basename(path), eventKey: info.eventKey, writtenAt: info.writtenAt, throughSeq: info.throughSeq }, nowFn());
      return [];
    },
    configChanged: (section: string, byRole: string, more: object = {}) => fileChanged({ section, ...more, byRole }),
    now: () => nowFn().getTime(),
    playoffs,
    loss,
    yes: new TwoYes({ engine, loss, now: () => nowFn().getTime(), log, setupChanged: afterSetupChange }),
    pits: new Pits({ append, state: readable }, engine),
    crewAccess,
    day: new Day({ append, state: readable, now: nowFn }, engine),
  };

  let closed = false;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  /** Restarts a moment from now, so the answer that says so gets out first. */
  const restartSoon = (ms: number, restore = false) => {
    if (!options.requestRestart) return;
    stager.restarts(restore);
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      if (!closed) options.requestRestart?.();
    }, ms);
  };
  const eventSwitch = createEventSwitch({
    library,
    demo: options.demo === true,
    home,
    currentId,
    eventKey,
    machineDir: machine.dir,
    folder,
    bus,
    restoredAt: log.all().filter((e) => e.type === 'desk.backup.restored').at(-1)?.at ?? null,
    openFailed: () => (comingBack() ? comeBack?.says : options.openFailed?.says) ?? null,
    state: readable,
    robot,
    access,
    engine,
    backups,
    backupNow: () => backupNow('manual'),
    saved: () => log.settled(),
    restartSoon: () => restartSoon(options.switchRestartMs ?? SWITCH_RESTART_MS),
    cancelRestart: () => {
      stager.restarts(false);
      if (restartTimer) clearTimeout(restartTimer);
    },
    closed: () => closed,
    deleted: (id) => {
      if (waiting?.id === id) waiting = null;
    },
  });
  switching = eventSwitch.switching;
  callingOff = eventSwitch.undone;
  // Standing in for an event the disk refused: it opens again by itself, unless staff raised a banner here or chose something else.
  const comeBack = options.openFailed?.comeBack ?? null;
  const comingBack = (): boolean => comeBack !== null && !closed && !eventSwitch.switching() && library?.current() === comeBack.id;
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
          await keepStops();
          if (!comingBack() || !unsavedFile.holds(log.held) || stopsToKeep.length > 0) return reopenLater();
          await machine.writeLater(REOPEN_FILE, { id: comeBack.id, tries: tries + 1, at: nowFn().getTime() });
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

  const clients = new Set<object>();
  const screens = new Map<object, ScreenSeen>();
  const startedAt = nowFn().toISOString();
  let lanState: LanState = { endpoints: [], tls: null, refused: new Set(), servers: [] };
  let servingPort = 0;
  // The machine port after start, which may save the live port (OPENARENA_PORT_SAVE) below.
  let bootMachinePort = machine.settings.port;
  const crowd: Crowd = new Crowd({
    state: () => (live ? inView : state),
    shown: (now) => withNow(publicState(live ? inView : state, feed.snapshot(), engine.pack()), breakNow(), now),
    settings: () => events.event?.crowd,
    plannedBreak: () => breakNow(),
    screens: () => [...screens.values()],
    recent: () => log.events,
    now: nowFn,
    plan: () => apiDeps.day.parts(),
    robot: () => ({ on: robot.active(), driving: robot.driving() }),
    ...(options.steady || !options.now ? { steady: options.steady ?? (() => performance.now()) } : {}),
  });
  undo.push(bus.subscribe(crowd.onEvent));
  const autoTimer = setInterval(crowd.tick, 1000);
  undo.push(() => clearInterval(autoTimer));
  const funTimer = setInterval(() => {
    try {
      engine.tickFun();
    } catch {
      // Tried again in a second.
    }
  }, 1000);
  undo.push(() => clearInterval(funTimer));
  const desk = createDeskApi({
    version: config.version,
    dataDir: config.dataDir,
    program: () => engine.program(),
    eventKey: () => eventKey,
    machine,
    access,
    events,
    state: readable,
    recent: () => log.events,
    append,
    saved: () => log.settled(),
    safetySaved,
    appendSafety,
    robotAfterBanner: () => robot.bannerSays(),
    lan: () => lanState,
    port: () => servingPort,
    clients,
    screens: () => [...screens.values()],
    plannedBreak: () => breakNow(),
    crowd,
    loop: () => ({ lagMs: monitor.lagMs, maxLagMs: monitor.maxLagMs }),
    startedAt,
    restarts: config.restarts ?? null,
    portExplicit: config.portExplicit === true || config.port !== DEFAULT_PORT,
    bootPort: () => bootMachinePort,
    lanEnabled: lanOn,
    simulation: config.simulation === true,
    ...(options.lanHooks?.interfaces ? { interfaces: options.lanHooks.interfaces } : {}),
    logOk: () => logError === null && log.waitedMs < SLOW_SAVE_MS,
    unsaved,
    unsavedKept: () => unsavedFile.holds(log.held),
    logDamage: losses,
    backupsUnread: () => known.backupsUnread,
    snapshotOk: () => snapshotter.ok,
    deskTrust,
    secondDesk,
    afterSetupChange,
    updateHold: () => holdNow(),
    eventsLib: eventSwitch,
    restart: options.requestRestart ? (restore) => restartSoon(RESTART_ANSWER_MS, restore) : null,
    restoreReady: () => stager.staged()?.armed === true,
    onExperimentalChange: (on) => {
      if (!on) void robot.act('setting', { value: 'off', reason: 'The experimental switch in Settings was turned off.' }, { roles: ['admin'], label: 'admin' });
    },
    logTeams: (teams) => logTeams({ events, program, eventKey, state: readable, append }, teams),
    teamListProblems: (teams) => engine.teamListProblems(teams.map((t) => t.number)),
    settingsProblems: (stored) => engine.settingsProblems(settingsFromStored(stored)),
    seasonPack: () => engine.seasonPack(),
    watchRules: () => {
      const after = [apiDeps.day.watchSettings(), playoffs!.watchPace(), () => feed.pointsChanged()];
      return (by) => {
        try {
          for (const run of after) run({ roles: [by] });
        } catch {
          // The setting is on record. The next match sets the times again.
        }
      };
    },
    now: nowFn,
  });
  const api = {
    handles: (method: string, path: string) => desk.handles(method, path) || findApiRoute(method, path) !== null,
    handle: async (req: IncomingMessage, res: ServerResponse, url: URL) => {
      const method = req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET');
      const path = url.pathname;
      const isDesk = desk.handles(method, path);
      const run = async (): Promise<void> => (isDesk ? desk.handle(req, res, url) : void handleApi(apiDeps, req, res, url));
      const request: Asking = { reads: method === 'GET', saves: [] };
      if (request.reads || path === PRESENCE || path.startsWith('/api/emergency/')) return asking.run(request, run);
      if (STOPS.has(path)) {
        holdAnswer(res, async (body) => {
          await safetySaved();
          const answer = JSON.parse(body) as { ok?: unknown };
          return answer.ok === true && unsaved() > 0 ? { body: { ...answer, saved: false } } : null;
        });
        return asking.run(request, run);
      }
      holdAnswer(res, async () => {
        const end = await savedOf(request);
        if (end.saved === 'all') return null;
        const { problems } = end.why as { problems?: Array<{ message: string }> };
        // A tablet sends by itself again, and says meanwhile that it is the disk and not the link.
        const code = end.why instanceof LogWriteError ? { code: 'diskRefused' } : {};
        if (!isDesk) return { status: 500, body: { ok: false, ...code, says: request.fileFirst ? says('log.savedNotLogged') : end.saved === 'part' ? says('aio.partlySaved') : 'OpenArena could not do that. Nothing was changed. Try again.', ...(problems ? { problems: problems.map((p) => p.message) } : {}) } };
        const why = !(end.why instanceof LogWriteError) ? 'OpenArena hit an error answering this request. Try again.' : request.fileFirst ? says('log.savedNotLogged') : end.saved === 'part' ? says('log.partlySaved') : end.why.message;
        return { status: 500, body: { ok: false, ...code, says: why } };
      });
      return asking.run(request, run);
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
    // The server lets only a second desk in over the network, also one whose session just ended.
    const second = Boolean((req.socket as TLSSocket).encrypted);
    const label = actorLabel(roles);
    return { roles, label: second && label === 'loopback' ? 'desk' : label, device: codeDevice(req), ...(second ? { second } : {}) };
  };
  /** True once all asked for so far is saved. False after SAFETY_ANSWER_MS, or as soon as the disk refuses it. */
  const savedSoon = (): Promise<boolean> =>
    Promise.race([log.settled().then(() => true, () => false), new Promise<boolean>((done) => setTimeout(() => done(false), SAFETY_ANSWER_MS).unref())]);
  // Everything here acts at once, and says so when the log does not have it yet. Only turning robot control on waits (robot.ts).
  const robotApi: RobotApi = {
    view: () => robot.view(),
    act: async (action, body, actor) => {
      const before = robotLogged;
      const r = await robot.act(action, body, actor);
      if (!r.ok) return r;
      if (action !== 'stop-all') return robotLogged === before || (await savedSoon()) ? r : { ...r, view: robot.view(), saved: false };
      await safetySaved();
      const there = waits(nowFn().getTime());
      return { ...r, ...(unsaved() > 0 || stopsToKeep.length > 0 ? { saved: false } : {}), ...(there ? { waits: there } : {}) };
    },
  };
  const serverDeps = {
    robot: robotApi,
    secondDesk,
    actorOf,
    version: config.version,
    simulation: config.simulation === true,
    surfacesDir: config.surfacesDir,
    uiDir: config.uiDir,
    bus,
    getState: () => (live ? inView : state),
    getStops: () => stopCount.value(),
    getLive: () => feed.snapshot(),
    getStream: () => log.stream,
    startedAt,
    clients,
    screens,
    api,
    // With this event's own lengths and points. The event's own pack once the event is set up; before that, OPENARENA_PACK_ID or the program's default pack.
    getSeason: () => publicSeason(engine.program(), state.event.settings?.seasonPackId ?? config.packId ?? null, packs.packs().map((p) => (p === engine.seasonPack() ? engine.pack()! : p)), state.event.settings?.eventTier),
    // The pack the event scores with, so public results carry points by period.
    getPack: () => engine.pack(),
    getBreak: () => breakNow(),
    getFun: () => funNow(),
    crowd,
    getMoved: () => clockSet.moved(),
    ...(options.now ? { now: options.now } : {}),
  };
  const server = trackConnections(createOpenArenaServer(serverDeps));
  // The first heartbeat has them.
  await readOthers();
  // An explicit port (the environment, or 0 in tests) wins over machine settings.
  const wantPort = config.portExplicit || config.port !== DEFAULT_PORT ? config.port : machine.settings.port;

  goLive();
  // Its file closes only after the save it is in.
  undo.push(() => log.settled().then(() => log.heldSettled(), () => undefined));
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

  /** A delay card never stays up past its own day. */
  const endDelay = (): void => {
    const card = state.alerts.statusCard;
    if (card?.fieldId === undefined || nowFn() < eventMidnight(new Date(card.raisedAt), state.event.settings?.timeZone)) return;
    try {
      engine.writeCrew('desk.status.card', { kind: 'cleared', message: '', returnAt: null }, 'openarena', undefined, 'public');
    } catch {
      // Tried again in a minute.
    }
  };
  const dayTimer = setInterval(endDelay, options.dayCheckMs ?? 60_000);
  dayTimer.unref();
  const snapTimer = setInterval(() => snapshot(), 60_000);
  snapTimer.unref();
  const saveTimer = setInterval(() => {
    if (log.held.length > 0) {
      saveHeld();
      void keepHeld();
    } else if (log.uncut) log.saveSoon();
    void keepStops();
    eventSwitch.retryUndo();
    secondDesk.retrySave();
    access.retrySave();
  }, options.saveRetryMs ?? SAVE_RETRY_MS);
  saveTimer.unref();
  const backupTimer = setInterval(() => {
    // A copy on the main thread never runs during a match: Stop All and the robot link never wait on it.
    if (Object.values(state.matches.byKey).some((r) => r.state === 'running')) return;
    // A failed backup shows on the console through the log; the show keeps running.
    backupNow('interval').catch(() => undefined);
  }, BACKUP_EVERY_MS);
  backupTimer.unref();
  undo.push(() => [dayTimer, snapTimer, saveTimer, backupTimer].forEach((t) => clearInterval(t)));

  const port = (server.address() as AddressInfo).port;
  servingPort = port;
  if (config.savePort && config.portExplicit && machine.settings.port !== port) await machine.update({ port });
  bootMachinePort = machine.settings.port;
  if (lanOn) {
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
    saved: () => log.settled(),
    machine,
    events,
    lan: () => lanState,
    engine,
    timer,
    packs,
    robot,
    restartLoses: () => !unsavedFile.holds(log.held) || eventSwitch.undoPending() || stopsToKeep.length > 0,
    updateHold: () => holdNow(),
    prepareUpdate: async (asked) => {
      const refusal = () => updateRefusal(holdNow(), asked) ?? (log.held.length > 0 || stopsToKeep.length > 0 || eventSwitch.undoPending() ? says('update.notSaved') : null);
      const ready = async (): Promise<string | null> => {
        await readOthers();
        const first = refusal();
        if (first) return first;
        const r = await backupNow('manual');
        if (r ? !r.ok : !home && backups.unread && !backups.target()) return says('update.noBackup');
        await readOthers();
        return null;
      };
      try {
        const going = ready();
        if (!(await endsWithin(going, PREPARE_UPDATE_MS))) return says('update.noBackup');
        const no = await going;
        if (no) return no;
      } catch {
        return says('update.noBackup');
      }
      // The core went on meanwhile, so a match may be loaded by now, or a stop not saved.
      return refusal();
    },
    switchEvent: eventSwitch.switchTo,
    deleteEvent: eventSwitch.deleteEvent,
    async close(reason?: string, opts?: { operator?: boolean }) {
      if (closed) return;
      closed = true;
      engine.stopMakingSchedule();
      if (restartTimer) clearTimeout(restartTimer);
      if (reopenTimer) clearTimeout(reopenTimer);
      eventSwitch.retryUndo();
      await eventSwitch.undone();
      // Quit and restart: the robot gets STOP first and robot control turns off. Running matches stay for the match timer.
      try {
        await robot.stopForClose({ abortMatches: false, reason: 'OpenArena stopped or restarted.' });
      } catch {
        // robot.shutdown() below still stops the robot and closes its socket.
      }
      // Answers wait for these.
      await log.settled().catch(() => undefined);
      await keepStops();
      try {
        // A restart to restore would take the banner off every screen without anyone deciding to.
        stager.onCleanClose(opts?.operator === true && state.alerts.emergency === null);
      } catch {
        // The restore stays staged and unarmed; the admin stages it again after the restart.
      }
      reason ??= eventSwitch.switching() ? 'The event was closed in OpenArena.' : 'OpenArena stopped normally.';
      clearInterval(snapTimer);
      clearInterval(saveTimer);
      clearInterval(backupTimer);
      timer.stopAll();
      feed.stop();
      robot.shutdown();
      if (!options.monitor) monitor.stop();
      access.close();
      await crewAccess.close();
      await stopLan(lanState);
      await endServer(server);
      // A backup on its way logs a line, and that goes before the last one. One on a drive that does not answer ends here.
      const stuck = stuckDrives.size > 0 || !(await endsWithin(Promise.all([...backing, slowLine.empty()]), CLOSE_BACKUP_MS));
      backups.stop();
      await log.settled().catch(() => undefined);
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
        log.seal();
        await log.settled();
      } catch {
        // A full disk never stops a close. The log is whole without this line.
        log.seal();
      }
      if (!(await log.heldSettled())) await keepHeld();
      if (!stuck) {
        snapshot(true);
        await slowLine.empty();
      }
      await robot.benchSaved();
      await events.line.empty();
      await machine.line.empty();
      await log.close();
      await hold.release();
    },
  };
}
