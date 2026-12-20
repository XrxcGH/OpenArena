/**
 * Composes the core: event folder, log, state, bus, snapshots, and server.
 * Every write goes through `append`, which logs first and only then updates
 * state and tells listeners, so state is always what the log says.
 */

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ProgramRegistry, type AnyEnvelope, type EnvelopeInput, type FieldMode } from '@fieldside/event-log';
import { initialState, message, type FieldsideState } from '@fieldside/domain';
import ftcProfile from '@fieldside/schemas/data/profiles/ftc.json';
import frcProfile from '@fieldside/schemas/data/profiles/frc.json';
import tablePlayProfile from '@fieldside/schemas/data/profiles/table-play.json';
import fictionalProfile from '@fieldside/schemas/data/profiles/fictional.json';
import { EventBus } from './bus.js';
import type { CoreConfig } from './config.js';
import { EventFolder } from './folder.js';
import { createFieldsideServer } from './http.js';
import { EventLog } from './log.js';
import { reduce, replay } from './state/reduce.js';
import { Snapshotter } from './snapshots.js';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { EventModeSet } from '@fieldside/event-log';
import { handleApi } from './allinone/api.js';
import { CodeStore, Lockouts, Sessions } from './allinone/auth.js';
import { BACKUP_EVERY_MS, BackupStore, restoreFromBackup, takeRestoreMarker } from './allinone/backup.js';
import { Engine } from './allinone/engine.js';
import { MatchTimer } from './allinone/match-timer.js';
import { PackRegistry } from './allinone/packs.js';
import { atomicWrite } from './folder.js';
import { readStreamFile, streamFileName } from './log.js';

export const BUILTIN_PROGRAM_IDS = [ftcProfile, frcProfile, tablePlayProfile, fictionalProfile].map((p) => p.programId);

export class CoreStartError extends Error {
  constructor(
    readonly messageId: 'boot.portInUse' | 'boot.folderNotWritable',
    cause?: unknown,
  ) {
    const m = message(messageId);
    super(`${m.what} ${m.todo}`, { cause });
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
  state: () => FieldsideState;
  append: (input: EnvelopeInput) => AnyEnvelope;
  close: (reason?: string) => Promise<void>;
  /** The all-in-one engine (scoring, schedule, match control). */
  engine: Engine;
  timer: MatchTimer;
  packs: PackRegistry;
  machineDir: string;
}

/** Applies a restore the admin staged before this start. */
function applyStagedRestore(machineDir: string, dataDir: string): void {
  const pending = join(machineDir, 'restore-pending.json');
  if (!existsSync(pending)) return;
  try {
    const { path } = JSON.parse(readFileSync(pending, 'utf8')) as { path: string };
    restoreFromBackup(path, dataDir, { moveAside: true });
  } finally {
    rmSync(pending, { force: true });
  }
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

export async function startCore(config: CoreConfig, options: { now?: () => Date; packs?: PackRegistry; scryptN?: number } = {}): Promise<RunningCore> {
  const folder = new EventFolder(config.dataDir);
  const machineDir = config.machineDir ?? `${config.dataDir}-machine`;
  try {
    applyStagedRestore(machineDir, config.dataDir);
    folder.ensure();
  } catch (err) {
    throw new CoreStartError('boot.folderNotWritable', err);
  }

  const programs = new ProgramRegistry(BUILTIN_PROGRAM_IDS);
  const log = EventLog.open({
    folder,
    stream: `fieldside:${config.eventKey}`,
    program: config.program,
    eventKey: config.eventKey,
    writerVersion: config.version,
    mode: 'live',
    fieldMode: lastFieldMode(folder, `fieldside:${config.eventKey}`),
    programs,
    ...(options.now ? { now: options.now } : {}),
  });

  // Rebuild state: from a snapshot of this stream when one fits, else from the start.
  const snapshotter = new Snapshotter(folder);
  let state: FieldsideState = replay(log.previous, initialState());
  const snap = log.previous.length === 0 ? snapshotter.load(log.stream) : null;
  if (snap && snap.throughSeq <= log.events.length && log.events[snap.throughSeq - 1]?.id === snap.state.meta.lastEventId) {
    state = replay(log.events.slice(snap.throughSeq), snap.state);
  } else {
    state = replay(log.events, state);
  }

  const bus = new EventBus();
  for (const ev of log.events.slice(-bus.size)) bus.publish(ev);

  const append = (input: EnvelopeInput): AnyEnvelope => {
    const ev = log.append(input);
    state = reduce(state, ev);
    bus.publish(ev);
    snapshotter.maybeWrite(state);
    return ev;
  };

  const nowFn = options.now ?? (() => new Date());
  const packs = options.packs ?? new PackRegistry();
  const engine = new Engine({ append, state: () => state, now: nowFn, packs, program: config.program, eventKey: config.eventKey });

  const restored = takeRestoreMarker(config.dataDir);
  if (restored) engine.writeDesk('desk.backup.restored', { fromLabel: restored.from, throughSeq: log.lastSeq });

  const timer = new MatchTimer(engine, () => engine.pack(), () => nowFn().getTime());
  bus.subscribe(timer.onEvent);
  timer.resume(state);

  const codes = new CodeStore(join(machineDir, 'codes.json'), options.scryptN);
  const sessions = new Sessions(() => nowFn().getTime());
  const lockouts = new Lockouts(() => nowFn().getTime());
  const backups = new BackupStore(machineDir);
  let backedThroughSeq = -1;
  const backupNow = (why: 'commit' | 'manual' | 'interval') => {
    if (!backups.target()) return null;
    if (why === 'interval' && state.meta.lastSeq === backedThroughSeq) return { ok: true, reason: null };
    const r = backups.write(config.dataDir, engine.eventKey());
    const prev = state.ops.lastBackup;
    // A repeated failure on the timer is logged once, not every 5 minutes.
    if (r.ok || why !== 'interval' || !prev || prev.ok || prev.reason !== r.reason) {
      engine.writeDesk('desk.backup.written', { locationLabel: r.label, throughSeq: state.meta.lastSeq, ok: r.ok, ...(r.reason ? { reason: r.reason } : {}) });
    }
    backedThroughSeq = state.meta.lastSeq;
    return { ok: r.ok, reason: r.reason };
  };
  const apiDeps = {
    engine,
    packs,
    codes,
    sessions,
    lockouts,
    backups,
    folder,
    events: () => [...log.previous, ...log.events],
    backupNow,
    stageRestore: (path: string) => {
      atomicWrite(join(machineDir, 'restore-pending.json'), `${JSON.stringify({ path })}\n`);
      return [];
    },
    configChanged: (section: string, byRole: string) => void engine.writeDesk('desk.config.changed', { section, byRole }, byRole),
    now: () => nowFn().getTime(),
  };

  const server = createFieldsideServer({
    api: (req, res, url) => handleApi(apiDeps, req, res, url),
    version: config.version,
    surfacesDir: config.surfacesDir,
    uiDir: config.uiDir,
    bus,
    getState: () => state,
    getStream: () => log.stream,
    ...(options.now ? { now: options.now } : {}),
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (err) {
    log.close();
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') throw new CoreStartError('boot.portInUse', err);
    throw err;
  }

  const snapTimer = setInterval(() => snapshotter.maybeWrite(state), 60_000);
  snapTimer.unref();
  const backupTimer = setInterval(() => {
    try {
      backupNow('interval');
    } catch {
      // A failed backup shows on the console through the log; the show keeps running.
    }
  }, BACKUP_EVERY_MS);
  backupTimer.unref();

  const port = (server.address() as AddressInfo).port;
  const host = config.host.includes(':') ? `[${config.host}]` : config.host;
  let closed = false;

  return {
    config,
    port,
    url: `http://${host}:${port}/`,
    log,
    bus,
    server,
    state: () => state,
    append,
    engine,
    timer,
    packs,
    machineDir,
    async close(reason = 'Fieldside stopped normally.') {
      if (closed) return;
      closed = true;
      clearInterval(snapTimer);
      clearInterval(backupTimer);
      timer.stopAll();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      append({
        program: config.program,
        eventKey: config.eventKey,
        source: 'fieldside',
        confidence: 'authoritative',
        visibility: 'private',
        type: 'log.closed',
        data: { reason },
      });
      snapshotter.maybeWrite(state, true);
      log.close();
    },
  };
}
