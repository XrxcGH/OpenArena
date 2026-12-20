/**
 * Composes the core: event folder, log, state, bus, snapshots, and server.
 * Every write goes through `append`, which logs first and only then updates
 * state and tells listeners, so state is always what the log says.
 */

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { ProgramRegistry, type AnyEnvelope, type EnvelopeInput } from '@fieldside/event-log';
import { DEFAULT_PORT, initialState, message, type FieldsideState } from '@fieldside/domain';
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
import { AccessStore } from './desk/access.js';
import { createDeskApi } from './desk/api.js';
import { EventStore } from './desk/eventStore.js';
import { startLan, stopLan, type LanState } from './desk/lan.js';
import { MachineStore } from './desk/machine.js';
import { LoopLagMonitor } from './watchdog.js';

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
  /** Machine settings (network, codes, TLS), outside the event folder. */
  machine: MachineStore;
  /** event.json and teams.json. */
  events: EventStore;
  /** The LAN endpoints this core serves, and why any is not serving. */
  lan: () => LanState;
}

export interface StartOptions {
  now?: () => Date;
  /** The event-loop monitor the watchdog heartbeat reads; one is made when absent. */
  monitor?: LoopLagMonitor;
  /** Test hooks for LAN serving. */
  lanHooks?: Pick<Parameters<typeof startLan>[0], 'interfaces' | 'teamTools'>;
}

export async function startCore(config: CoreConfig, options: StartOptions = {}): Promise<RunningCore> {
  const folder = new EventFolder(config.dataDir);
  let machine: MachineStore;
  try {
    folder.ensure();
    machine = new MachineStore(config.settingsDir ?? join(dirname(config.dataDir), 'machine'));
  } catch (err) {
    throw new CoreStartError('boot.folderNotWritable', err);
  }
  const events = new EventStore(folder);
  const access = new AccessStore(machine, options.now);
  // Once the wizard is done, the event folder names the stream and the program.
  const setup = events.setupComplete ? events.event : null;
  const eventKey = setup?.eventKey || config.eventKey;
  const program = setup?.programId || config.program;
  const monitor = options.monitor ?? new LoopLagMonitor();
  if (!options.monitor) monitor.start();

  const programs = new ProgramRegistry(BUILTIN_PROGRAM_IDS);
  const log = EventLog.open({
    folder,
    stream: `fieldside:${eventKey}`,
    program,
    eventKey,
    writerVersion: config.version,
    mode: 'live',
    fieldMode: setup?.fieldSystemMode ?? null,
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

  // The wizard chose the mode; the log records it once, at the first start of this event's stream.
  if (setup?.fieldSystemMode && state.mode.fieldMode === null) {
    const base = { program, eventKey, source: 'fieldside', confidence: 'authoritative' as const, by: 'admin' };
    append({ ...base, visibility: 'public', type: 'event.mode.set', data: { fieldMode: setup.fieldSystemMode, previous: null, ...(setup.fieldSystemSource ? { fieldSystem: setup.fieldSystemSource } : {}), official: setup.official, reason: 'Set in the first-run wizard.' } });
    append({ ...base, visibility: 'private', type: 'desk.mode.changed', data: { byRole: 'admin', afterMatch: null } });
  }

  const clients = new Set<object>();
  const startedAt = (options.now?.() ?? new Date()).toISOString();
  let lanState: LanState = { endpoints: [], tls: null, servers: [] };
  let servingPort = 0;
  const serverDeps = {
    version: config.version,
    surfacesDir: config.surfacesDir,
    uiDir: config.uiDir,
    bus,
    getState: () => state,
    getStream: () => log.stream,
    clients,
    api: createDeskApi({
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
      lan: () => lanState,
      port: () => servingPort,
      clients,
      loop: () => ({ lagMs: monitor.lagMs, maxLagMs: monitor.maxLagMs }),
      startedAt,
      restarts: config.restarts ?? null,
      portExplicit: config.portExplicit === true || config.port !== DEFAULT_PORT,
      lanEnabled: config.lan !== false,
      now: options.now ?? (() => new Date()),
    }),
    ...(options.now ? { now: options.now } : {}),
  };
  const server = createFieldsideServer(serverDeps);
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
    log.close();
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') throw new CoreStartError('boot.portInUse', err);
    throw err;
  }

  const timer = setInterval(() => snapshotter.maybeWrite(state), 60_000);
  timer.unref();

  const port = (server.address() as AddressInfo).port;
  servingPort = port;
  if (config.savePort && config.portExplicit && machine.settings.port !== port) machine.update({ port });
  if (config.lan !== false) {
    lanState = await startLan({
      machineDir: machine.dir,
      port,
      bindings: machine.settings.bindings,
      createServer: (tls) => createFieldsideServer({ ...serverDeps, tls }),
      ...(options.lanHooks ?? {}),
      ...(options.now ? { now: options.now } : {}),
    });
  }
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
    machine,
    events,
    lan: () => lanState,
    async close(reason = 'Fieldside stopped normally.') {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      if (!options.monitor) monitor.stop();
      await stopLan(lanState);
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      append({
        program,
        eventKey,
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
