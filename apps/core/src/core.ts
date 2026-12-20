/**
 * Composes the core: event folder, log, state, bus, snapshots, and server.
 * Every write goes through `append`, which logs first and only then updates
 * state and tells listeners, so state is always what the log says.
 */

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ProgramRegistry, type AnyEnvelope, type EnvelopeInput } from '@fieldside/event-log';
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
import { RobotService } from './robot.js';
import { Snapshotter } from './snapshots.js';

const BUILTIN_PROFILES = [ftcProfile, frcProfile, tablePlayProfile, fictionalProfile];
export const BUILTIN_PROGRAM_IDS = BUILTIN_PROFILES.map((p) => p.programId);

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
  robot: RobotService;
  close: (reason?: string) => Promise<void>;
}

export interface CoreOptions {
  now?: () => Date;
  /** Checks the admin code for the experimental robot-control switch. Absent: the switch stays off. */
  verifyAdminCode?: ((code: string) => boolean) | null;
  /** Tests drive the robot loop by hand. */
  robotManualLoop?: boolean;
}

export async function startCore(config: CoreConfig, options: CoreOptions = {}): Promise<RunningCore> {
  const folder = new EventFolder(config.dataDir);
  try {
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
    fieldMode: null,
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

  const profile = BUILTIN_PROFILES.find((p) => p.programId === config.program);
  const robot = new RobotService({
    program: config.program,
    eventKey: config.eventKey,
    append,
    getState: () => state,
    programAllowsFtcDs: Boolean(profile?.robotControl.allowed && (profile.robotControl.links as string[]).includes('ftcDs')),
    verifyAdminCode: options.verifyAdminCode ?? null,
    ...(options.robotManualLoop ? { manualLoop: true } : {}),
  });

  const server = createFieldsideServer({
    robot,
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
    robot.shutdown();
    log.close();
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') throw new CoreStartError('boot.portInUse', err);
    throw err;
  }

  const timer = setInterval(() => snapshotter.maybeWrite(state), 60_000);
  timer.unref();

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
    robot,
    async close(reason = 'Fieldside stopped normally.') {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      robot.shutdown();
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
