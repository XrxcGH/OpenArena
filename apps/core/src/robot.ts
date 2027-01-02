/**
 * Experimental FTC robot control in the core. OFF by default and UNVERIFIED:
 * bench tests B0 to B16 have not passed, and nothing here claims to keep a
 * robot or a person safe.
 *
 * - The switch needs the admin code, a typed reason, and the "unverified"
 *   acknowledgment to turn on. Turning it off never needs a code.
 * - "test" is the only value this beta accepts. "on" (students drive) needs
 *   safety test stages 1 to 3 to pass for the release first.
 * - Transport "sim" runs a fake Robot Controller in the app, for the bench
 *   and for training. Transport "udp" is Mode D: this laptop joins one
 *   robot's hub network as that team's Driver Station.
 * - Stop All is always accepted, switch or no switch, and never asks to confirm.
 *   So are a per-robot disable and the Mode D team STOP: a stop is never gated.
 *   Every other action needs a field lead or admin session.
 * - The role in every robot log entry comes from the server (the signed-in
 *   session, or this computer), never from the request body.
 * - Every robot action is logged at private visibility.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import type { DeskRobotSetting, EnvelopeInput, StopVia } from '@openarena/event-log';
import { BENCH_GATE_TESTS, FTC_BENCH_TESTS, HOLD_SAYS, UNVERIFIED_LABEL, matchName, openFunMatch, robotControlBadge, robotControlRefusals, says as line, type BenchGate, type MatchRecord, type OpenArenaState, type Role } from '@openarena/domain';
import {
  BenchRun,
  MODE_D_TEST2_NOTE,
  ModeDController,
  ModeDWorld,
  STOP_OPMODE,
  openUdpTransport,
  robotLogSentence,
  sdkWords,
  systemClock,
  type BenchMark,
  type HubStatusView,
  type MatchTiming,
  type RobotLogEvent,
  type StationView,
  type Transport,
} from '@openarena/robocol';
import { stopWords, type StopWords } from './stop-words.js';
import { BenchService, type BenchView } from './bench/service.js';
import { readWifi, type WifiInfo } from './bench/wifi.js';
import { robotPhaseTimes, type SeasonPack } from '@openarena/schemas';

export type RobotSettingValue = 'off' | 'test' | 'on';

const EXPERIMENTAL_OFF = 'The experimental switch in Settings is off. An admin turns it on in Settings.';
/** Every start turns robot control off: after a restart, a restore, an upgrade, or opening another event, a person turns it on again. */
export const ROBOT_STOPPED_AT_RESTART = 'Robot control turned off when OpenArena started. Turn it on again in Settings to reconnect.';
const ROBOT_OFF = 'Robot control is off. The admin turns it on in Settings first.';
const NEEDS_FIELD_LEAD = 'This robot action needs the field lead. Sign in as Field lead with the admin code on this computer first.';
export type RobotTransportKind = 'sim' | 'udp';

/** Who asked for a robot action, as the server resolved it: never from the request body. */
export interface RobotActor {
  /** The roles the signed-in session holds; empty for this computer with no session. */
  roles: Role[];
  /** What the log records: the session's highest role, or `loopback` for this computer with no session. */
  label: string;
  /** The device an admin code typed here is checked for, the same as at every other door (see codeDevice). */
  device?: string;
  /** The desk of a second computer. */
  second?: boolean;
}

/** The highest role a session holds, for the log; `loopback` when there is none. */
export function actorLabel(roles: readonly Role[]): string {
  for (const r of ['admin', 'fieldLead', 'official', 'desk', 'judgeAdvisor', 'scorer', 'referee', 'talent'] as const) if (roles.includes(r)) return r;
  return 'loopback';
}

/** Who a Stop All names on the screens. Its route answers only this computer, which has the key too, and a second desk. */
export const stoppedHere = (byRole: string, via?: StopVia) => ({ role: byRole === 'loopback' ? 'desk' : byRole, device: via === 'secondDesk' ? 'SECOND DESK' : via ? 'STOP KEY' : 'THIS COMPUTER' });

/** The result of one Stop All for one station. */
export interface StationStopResult {
  station: string;
  team: string | null;
  /** True when the STOP is on the wire and re-sent until acked; false when the link refused it. */
  queued: boolean;
  says: string;
}

/** The hub network every FTC Control Hub serves: 192.168.43.0/24. */
const HUB_PREFIX = '192.168.43.';

/**
 * This computer's own address on a robot's hub network, or null. Mode D
 * binds there only, never on 0.0.0.0, so no other network reaches the
 * robot link.
 */
export function hubNetworkAddress(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string | null {
  for (const list of Object.values(ifaces)) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && a.address.startsWith(HUB_PREFIX) && a.address !== `${HUB_PREFIX}1`) return a.address;
    }
  }
  return null;
}

type CodeVerdict = boolean | { ok: true } | { ok: false; says: string };

export interface RobotServiceDeps {
  /** The event's program and key, read at each log write so a setup change applies at once. */
  program: () => string;
  eventKey: () => string;
  /** AUTO, transition, and TELEOP lengths from the event's season pack; absent: the FTC game manual timing. */
  matchTiming?: () => Partial<MatchTiming> | null;
  /** How long a match runs, in ms. Absent or null: not known. */
  matchMs?: () => number | null;
  append: (input: EnvelopeInput) => unknown;
  /** Resolves once all that was logged so far is on the disk; rejects when the disk refused it. Absent: append writes at once. */
  saved?: () => Promise<void>;
  /** Every stop of this run (stop-count.ts). Absent: only the stops this service saw. */
  stops?: { value(): string; late(value: unknown): string | null; stopped(stop: 'robot'): void };
  getState: () => OpenArenaState;
  /** True when this program's profile lists the FTC Driver Station link. */
  programAllowsFtcDs: () => boolean;
  /** Checks the admin code; a refusal may bring its own sentence, such as a busy one. Absent: no admin code is set on this computer, so the switch stays off. */
  verifyAdminCode?: ((code: string, device: string) => CodeVerdict | Promise<CodeVerdict>) | null;
  /** Whether an admin code is set; when absent, having a verifier counts as set. */
  adminCodeSet?: () => boolean;
  /** Whether the admin code is still the public default; while it is, robot control cannot be turned on. */
  adminCodeIsDefault?: () => boolean;
  /** Whether the admin code is one a stranger would try early (or not known yet); while it is, nothing here starts a robot. */
  adminCodeTooEasy?: () => boolean;
  /**
   * The machine's experimental switch (Settings, behind the admin code and the
   * unverified acknowledgment). When given and off, robot control stays off.
   */
  experimentalOn?: () => boolean;
  /** Tests drive the loop by hand with `pump`. */
  manualLoop?: boolean;
  openUdp?: typeof openUdpTransport;
  /** This computer's network interfaces (tests pass their own). */
  interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  /** The IANA time zone the hub is told (tests pass their own); absent: this computer's. */
  timeZone?: () => string;
  /** The machine settings folder: bench records live in its bench/ folder. Absent: no bench tests. */
  machineDir?: string;
  /** The OpenArena build the bench gate keys on (the version plus the robot code digest). */
  openArenaVersion?: () => string;
  /** Reads this computer's Wi-Fi (tests pass their own). */
  readWifi?: () => Promise<WifiInfo | null>;
  /**
   * Aborts every running match through the engine, which logs each abort with
   * its cause, who pressed it, how, and whether it overrode the Official.
   * Absent (standalone tests): stopAll writes plain match.aborted lines itself.
   */
  abortRunning?: (byRole: string, via?: StopVia, cause?: 'stopAll' | 'eventClosed', only?: (r: MatchRecord) => boolean) => { aborted: string[]; overrides: string[]; failed: number };
}

/** The hub status panel, as GET /api/robot serves it. Display only. */
export type HubPanelView = HubStatusView & {
  transport: RobotTransportKind;
  /** Whose link this is: Mode D's engine, or a running bench test. */
  source: 'engine' | 'bench';
  thisComputer: string | null;
  hubAddress: '192.168.43.1';
  log: Array<{ agoMs: number; source: 'openarena' | 'alarm' | 'hub'; text: string }>;
};

export interface RobotPanelView {
  /** What a page sends back with every action that may start a robot (stop-count.ts). */
  stops?: string;
  setting: OpenArenaState['robot']['setting'];
  badge: string | null;
  unverified: string;
  benchTestsPending: readonly string[];
  adminCodeReady: boolean;
  modeDNote: string;
  transport: RobotTransportKind | null;
  stations: StationView[];
  /** Plain sentences on what the operator can do next. */
  says: string[];
  /** Mode D only: bench tests on one hub, or practice matches with a bench-passed hub. */
  purpose: 'bench' | 'practice' | null;
  /** The hub status panel for the engine's link or a running bench test's link; null when neither runs. */
  hub: HubPanelView | null;
  /** The bench tests; null when this build has no machine folder. */
  bench: BenchView | null;
  /** The gate for practice matches with the hub under test. */
  gate: BenchGate | null;
}

/**
 * The one bench run the service owns while it drives a hub on its own link
 * (the bench runner fills this slot). Stop All, Disable, and team STOP reach
 * it first, before any engine, and never wait on it.
 */
export interface BenchRunSlot {
  /** True while the run holds a link to a hub. */
  running(): boolean;
  /** Aborts the run and sends STOP to its hub. Never gated, never confirmed. Returns true when the STOP is on the wire. */
  stopAll(byRole: string): boolean;
  /** One loop turn for the run's link. */
  tick?(now: number): void;
  /** True once the hub acknowledged the run's STOP and ended its OpMode. */
  stopConfirmed?(): boolean;
  /** Closes the run's socket. */
  close(): void;
}

/** What a close or an event switch did to the robot and the matches. */
export interface StopForCloseResult {
  robotStop: 'none' | 'confirmed' | 'unconfirmed';
  matchesAborted: string[];
}

export type RobotResult =
  | { ok: true; view: RobotPanelView; stops?: StationStopResult[]; report?: { name: string; mime: string; text: string }; aborted?: string[]; overrides?: string[]; later?: true } & StopWords
  | { ok: false; status: number; says: string; signIn?: 'fieldLead' };

interface Engine {
  transport: RobotTransportKind;
  controller: ModeDController;
  world: ModeDWorld | null;
  socket: Transport | null;
  lastPumpAt: number;
  /** This computer's address on the hub network (Mode D); null on the simulator. */
  thisComputer: string | null;
}

const RECENT_MAX = 30;
/** Presses of the desktop Stop All key a late copy can still ask about. */
const PRESSES_KEPT = 100;
/** A Wi-Fi read older than this does not decide a practice action. */
const WIFI_STALE_MS = 15_000;
/** How often Windows is asked which hub this computer is on while a practice match still has a start ahead. */
const HUB_CHECK_MS = 5_000;
const STOPPED_WHILE_CHECKING = 'Robot control was turned off or Stop All was pressed while this was being checked. Turn it on again if you still want it.';
const PRACTICE_ACTIONS = new Set(['new-match', 'on-field', 'init-auto', 'set-teleop', 'team-init', 'go']);
/** The robot page gives a press up after 10 s. One that got stuck on its way must not start a robot when nobody expects it any more. The two clocks may differ by a second or two. */
const PRESS_OLD_MS = 5000;

const STATION_ID = 'S1';
const LOOP_MS = 10;
const RETIRE_MS = 2000;
const TEAM_NUMBER = /^\d{1,6}[A-Z]?$/;
const MAX_REASON = 200;

function str(v: unknown, max = 80): string | null {
  return typeof v === 'string' && v.trim() !== '' && v.length <= max ? v.trim() : null;
}

/** This computer, with no session: what direct calls (tests, shutdown) act as. */
const LOOPBACK_ACTOR: RobotActor = { roles: [], label: 'loopback' };

export class RobotService {
  private engine: Engine | null = null;
  private retiring: { engine: Engine; until: number } | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private logFailures = 0;
  /** The running bench run, if any. */
  private bench: BenchRunSlot | null = null;
  /** The bench run that the emergency ended already. */
  private benchStoppedFor: BenchRunSlot | null = null;
  /** Whether the last retired engine's robot confirmed STOP (OpMode ended) when its link closed. */
  private lastRetireConfirmed = true;
  /** The answers to the last presses of Stop All, by press id: the page and the app send copies until one is answered. */
  private readonly presses = new Map<string, RobotResult>();
  private readonly startedAt = Date.now();
  /** The start on a clock nobody can set. */
  private readonly startedTick = performance.now();
  /** The starts of the matches an earlier core left running: they ran before anything pressed since, whatever the clock says. */
  private readonly leftRunning: ReadonlyMap<string, string | null>;
  /** Counts every stop and turn-off, so an action that awaited something can tell a stop landed meanwhile. */
  private stopGen = 0;
  /** A person turned robot control on since this core started. What an older run left in the log never counts. */
  private turnedOn = false;
  /** The log said robot control was on when this core started, so it was turned off. */
  private offAtStart = false;
  /** OpenArena's own recent robot log lines, for the hub panel. Never a telemetry line. */
  private readonly recent: Array<{ at: number; text: string }> = [];
  /** The bench test runner; null without a machine folder. */
  private readonly benchSvc: BenchService | null;

  constructor(private readonly deps: RobotServiceDeps) {
    this.leftRunning = new Map(Object.values(deps.getState().matches.byKey).filter((r) => r.state === 'running').map((r) => [r.match.matchKey, r.startedAt]));
    this.benchSvc = deps.machineDir
      ? new BenchService({
          machineDir: deps.machineDir,
          openArenaVersion: () => this.deps.openArenaVersion?.() ?? 'dev',
          log: (e) => this.log(e),
          timeZone: () => this.timeZone(),
          hubAddress: () => hubNetworkAddress(this.deps.interfaces?.()),
          openUdp: (local) => (this.deps.openUdp ?? openUdpTransport)(local),
          readWifi: this.deps.readWifi ?? readWifi,
          matchTiming: () => this.deps.matchTiming?.() ?? null,
          setSlot: (run) => this.setBenchRun(run ? this.slotFor(run) : null),
          mode: () => this.benchMode(),
          refusal: () => this.startRefusal(),
          stops: () => this.stopGen,
        })
      : null;
  }

  private timeZone(): string {
    return this.deps.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  /** The setting, off until a person turns it on in this run. */
  private setting(): OpenArenaState['robot']['setting'] {
    const s = this.deps.getState().robot.setting;
    return s && this.turnedOn ? s : { value: 'off', transport: null, acknowledgedUnverified: false, changedAt: s?.changedAt ?? null };
  }

  /** At start: robot control that an earlier run, a backup, or another event left on goes off in the log too. */
  turnOffAtStart(): void {
    if ((this.deps.getState().robot.setting?.value ?? 'off') === 'off') return;
    this.offAtStart = true;
    this.log({ type: 'desk.robot.setting', data: { value: 'off', transport: null, byRole: 'core', reason: 'OpenArena started. Robot control stays off until a person turns it on.', acknowledgedUnverified: false } });
  }

  /**
   * Why nothing here may start a robot now, or null. Checked at every start, on the simulator too:
   * no emergency banner, the experimental switch, and an admin code that is set, not the public default, and not easy to guess.
   */
  private startRefusal(): string | null {
    if (this.deps.getState().alerts.emergency) return line('emergency.blocksRobot');
    if (this.deps.experimentalOn && !this.deps.experimentalOn()) return EXPERIMENTAL_OFF;
    if (!this.adminCodeReady()) return 'No admin code is set on this computer, so robot control stays off.';
    if (this.deps.adminCodeIsDefault?.()) return line('robot.defaultCode');
    if (this.deps.adminCodeTooEasy?.()) return line('robot.easyCode');
    return null;
  }

  /** The purpose the log last set (Mode D only). */
  private purpose(): 'bench' | 'practice' | null {
    const s = this.setting();
    if (s.value === 'off' || s.transport !== 'udp') return null;
    return s.purpose ?? 'bench';
  }

  /** Where bench tests may run now: the simulator, or Mode D with purpose bench. */
  private benchMode(): 'sim' | 'udp' | null {
    const s = this.setting();
    if (s.value === 'off') return null;
    if (s.transport === 'sim') return 'sim';
    if (s.transport === 'udp' && this.purpose() === 'bench') return 'udp';
    return null;
  }

  private slotFor(run: BenchRun): BenchRunSlot {
    return {
      running: () => run.running(),
      stopAll: (byRole) => run.abort(byRole),
      tick: (now) => this.benchSvc?.tick(now),
      stopConfirmed: () => run.stopConfirmed(),
      close: () => run.close(),
    };
  }

  private log = (e: RobotLogEvent | { type: 'desk.robot.setting'; data: DeskRobotSetting }): boolean => {
    try {
      this.recent.push({ at: systemClock.now(), text: robotLogSentence(e) });
      if (this.recent.length > RECENT_MAX) this.recent.shift();
    } catch {
      // The recent ring is display only.
    }
    try {
      this.deps.append({
        program: this.deps.program(),
        eventKey: this.deps.eventKey(),
        source: 'openarena',
        confidence: 'authoritative',
        visibility: 'private',
        type: e.type,
        data: e.data,
      } as unknown as EnvelopeInput);
      return true;
    } catch {
      // A log failure never holds up a robot action; it is counted and shown.
      this.logFailures += 1;
      return false;
    }
  };

  /** The disk refused robot log entries that were already asked for. */
  notLogged(count: number): void {
    this.logFailures += count;
  }

  view(): RobotPanelView {
    const setting = this.setting();
    const stations = this.engine ? [this.engine.controller.view()] : [];
    const says: string[] = [];
    const purpose = this.purpose();
    // Mode D practice reads which hub this computer is on in the background, so no robot action waits on Windows.
    if (purpose === 'practice') this.benchSvc?.refreshWifiSoon();
    if (setting.value === 'off') says.push('FTC robot control is off. Stop All still works and is always logged.');
    else if (purpose === 'bench') says.push('Bench tests on one hub: OpenArena sends nothing to a robot until a bench test runs.');
    if (this.offAtStart) says.push(ROBOT_STOPPED_AT_RESTART);
    if (!this.adminCodeReady()) says.push('No admin code is set on this computer, so the experimental switch cannot be turned on.');
    if (setting.value === 'off' && this.deps.adminCodeIsDefault?.()) says.push(line('robot.defaultCode'));
    if (this.deps.experimentalOn && !this.deps.experimentalOn()) says.push(EXPERIMENTAL_OFF);
    if (this.engine?.transport === 'sim') says.push('Simulator: the robot on this panel is a fake Robot Controller inside OpenArena. No real robot is connected.');
    if (this.engine?.transport === 'udp') says.push(MODE_D_TEST2_NOTE);
    if (this.logFailures > 0) says.push(`${this.logFailures} robot log entries could not be written. Check the disk is not full, and send the maintainers this event's logs folder.`);
    const bench = this.benchView();
    const gate = this.benchGateView();
    // A test counts as passed here only when every one of its variants passed on the hub under test.
    const pendingGate = BENCH_GATE_TESTS.filter((t) => (bench?.tests ?? []).some((r) => r.test === t && r.status !== 'pass'));
    return {
      ...(this.deps.stops ? { stops: this.deps.stops.value() } : {}),
      setting,
      badge: robotControlBadge(setting.value),
      unverified: UNVERIFIED_LABEL,
      benchTestsPending: bench && !bench.sim ? [...pendingGate, ...FTC_BENCH_TESTS.filter((t) => !(BENCH_GATE_TESTS as readonly string[]).includes(t))] : FTC_BENCH_TESTS,
      adminCodeReady: this.adminCodeReady(),
      modeDNote: MODE_D_TEST2_NOTE,
      transport: this.engine?.transport ?? null,
      stations,
      says,
      purpose,
      hub: this.hubPanel(),
      bench,
      gate,
    };
  }

  private benchView(): BenchView | null {
    try {
      return this.benchSvc?.view() ?? null;
    } catch {
      return null;
    }
  }

  private benchGateView(): BenchGate | null {
    try {
      return this.benchSvc?.gateFor(this.liveHub()) ?? null;
    } catch {
      return null;
    }
  }

  /** What the practice engine's hub reports now, after pairing (not checked before). */
  private liveHub(): { sdk?: string | null; robocolVersion?: number | null } {
    const link = this.engine?.transport === 'udp' ? this.engine.controller.link : null;
    if (!link || link.peerVersion === null) return {};
    return { sdk: sdkWords(link.peerSdk), robocolVersion: link.peerVersion };
  }

  /** The hub status panel: the engine's link, else a running bench test's link. Display only. */
  private hubPanel(): HubPanelView | null {
    try {
      const e = this.engine;
      const now = systemClock.now();
      const recent = this.recent.map((r) => ({ agoMs: Math.max(0, Math.round(now - r.at)), source: 'openarena' as const, text: r.text }));
      // A running bench test is the live link, even beside the simulator's engine.
      const b = this.benchSvc?.running() ? this.benchSvc.hubView() : null;
      if (b) {
        const { sim, ...hub } = b;
        return { ...hub, transport: sim ? 'sim' : 'udp', source: 'bench', thisComputer: sim ? null : hubNetworkAddress(this.deps.interfaces?.()), hubAddress: '192.168.43.1', log: recent.sort((x, y) => x.agoMs - y.agoMs).slice(0, RECENT_MAX) };
      }
      if (e) {
        const hub = e.controller.hubView();
        const clockNow = e.world ? e.world.clock.now() : now;
        const alarms = e.controller.runner.alarms.map((a) => ({ agoMs: Math.max(0, Math.round(clockNow - a.at)), source: 'alarm' as const, text: a.says }));
        const log = [...recent, ...alarms].sort((a, b) => a.agoMs - b.agoMs).slice(0, RECENT_MAX);
        return { ...hub, transport: e.transport, source: 'engine', thisComputer: e.thisComputer, hubAddress: '192.168.43.1', log };
      }
      return null;
    } catch {
      return null;
    }
  }

  /** True while anything here can move a robot: an engine, one still finishing its STOP, or a bench run. */
  active(): boolean {
    return this.engine !== null || this.retiring !== null || (this.bench?.running() ?? false);
  }

  /** True while a robot may move with no match running: a bench run, an engine still finishing its STOP, or an OpMode in INIT or running. It stays true for a robot that lost its link, as that one may still move. */
  driving(): boolean {
    const op = this.engine?.controller.runner.state.opMode?.state;
    return this.retiring !== null || this.benchRunning() || op === 'init' || op === 'running';
  }

  /** True while a bench run drives a hub. An event switch is refused then. */
  benchRunning(): boolean {
    return this.bench?.running() ?? false;
  }

  /** The bench runner puts its run here while it drives a hub, and clears it after. */
  setBenchRun(run: BenchRunSlot | null): void {
    if (this.bench && this.bench !== run && !this.bench.running()) this.bench.close();
    this.bench = run;
    if (run) this.ensureLoop();
  }

  /** Stops a running bench run first. `ran` is true when one was running. */
  private stopBench(byRole: string): { ran: boolean; queued: boolean } {
    const b = this.bench;
    if (!b || !b.running()) return { ran: false, queued: false };
    this.stopGen += 1;
    try {
      return { ran: true, queued: b.stopAll(byRole) };
    } catch {
      // A bench failure never holds up the other stops.
      return { ran: true, queued: false };
    }
  }

  private adminCodeReady(): boolean {
    return Boolean(this.deps.verifyAdminCode) && (this.deps.adminCodeSet ? this.deps.adminCodeSet() : true);
  }

  private ok(): RobotResult {
    return { ok: true, view: this.view() };
  }

  private no(says: string, status = 409): RobotResult {
    return { ok: false, status, says };
  }

  /** Why no engine runs, for an action that needs one. */
  private noEngineSays(): string {
    if (this.offAtStart) return ROBOT_STOPPED_AT_RESTART;
    if (this.deps.experimentalOn && !this.deps.experimentalOn()) return EXPERIMENTAL_OFF;
    return ROBOT_OFF;
  }

  /**
   * Runs one action from the operator UI. `body` is the parsed JSON request
   * body; `actor` is who the server resolved the caller to be (any `byRole`
   * in the body is ignored).
   */
  async act(action: string, body: Record<string, unknown>, actor: RobotActor = LOOPBACK_ACTOR): Promise<RobotResult> {
    // Stops first: always accepted, never gated, never confirmed. Each reaches a running bench run before anything else.
    if (action === 'stop-all') return this.stopPress(actor.label, body.press, actor.second ? 'secondDesk' : body.via === 'desktopKey' ? 'desktopKey' : undefined);
    const c = this.engine?.controller;
    if (action === 'disable' || action === 'team-stop' || action === 'bench-abort' || (action === 'setting' && body.value === 'off')) this.deps.stops?.stopped('robot');
    // Stop test also stops a bench start that still waits for the disk.
    if (action === 'bench-abort') this.stopGen += 1;
    if (action === 'disable') {
      this.stopGen += 1;
      const bench = this.stopBench(actor.label);
      if (!c) {
        if (bench.ran) return this.ok();
        return this.no(this.offAtStart ? ROBOT_STOPPED_AT_RESTART : 'There is no robot connected to disable.');
      }
      c.disable(actor.label);
      return this.ok();
    }
    if (action === 'team-stop') {
      this.stopGen += 1;
      const bench = this.stopBench(actor.label);
      if (!c) return bench.ran ? this.ok() : this.no(this.noEngineSays());
      c.teamStop();
      return this.ok();
    }
    // Pressed before a stop that got here first. Turning robot control off is a stop itself.
    const late = PRACTICE_ACTIONS.has(action) || action === 'bench-start' || (action === 'setting' && body.value !== 'off') ? this.deps.stops?.late(body.stops) : null;
    if (late) return this.no(late);
    const canStart = PRACTICE_ACTIONS.has(action) || action === 'bench-start' || (action === 'bench-mark' && !BenchRun.isUngated(body.mark as BenchMark)) || (action === 'setting' && body.value !== 'off');
    if (canStart && typeof body.pressedAt === 'number' && !(Math.abs(Date.now() - body.pressedAt) <= PRESS_OLD_MS)) return this.no(line('late.old'));
    if (action === 'setting') return this.setSetting(body, actor);
    if (action.startsWith('bench-')) {
      // bench-abort and the stop presses are never gated; BenchService checks the field lead for the rest.
      if (!this.benchSvc) return this.no('Bench tests are not part of this build.', 404);
      const r = await this.benchSvc.act(action, body, actor);
      if (!r.ok) return { ok: false, status: r.status, says: r.says, ...(r.signIn ? { signIn: r.signIn } : {}) };
      return { ok: true, view: this.view(), ...(r.report ? { report: r.report } : {}) };
    }
    // Everything else can start or arm a robot, so it needs the field lead (or the admin).
    if (!actor.roles.includes('fieldLead') && !actor.roles.includes('admin')) return { ok: false, status: 403, says: NEEDS_FIELD_LEAD, signIn: 'fieldLead' };
    if (!c) return this.no(this.noEngineSays());
    if (PRACTICE_ACTIONS.has(action)) {
      const refused = this.startRefusal();
      if (refused) return this.no(refused);
      // A hold lets a running match finish, and starts no robot that is not in one.
      const s = c.runner.state;
      const running = s.autoStartMs !== null && !s.matchEndDone && !s.aborted;
      if (this.deps.getState().hold && (action === 'new-match' || !running)) return this.no(HOLD_SAYS.held);
    }
    // Mode D practice: every action that can start a robot needs the bench gate open for this hub now. The scheduled STOPs always run.
    if (PRACTICE_ACTIONS.has(action) && this.engine?.transport === 'udp') {
      const locked = this.practiceLocked();
      if (locked) return this.no(locked);
    }
    switch (action) {
      case 'new-match': {
        const matchKey = str(body.matchKey, 40);
        if (!matchKey) return this.no('Give a match key.', 400);
        const teleop = str(body.teleopOpMode, 120);
        const refused = c.newMatch(matchKey, teleop ? { teleopOpMode: teleop } : {});
        if (refused) return this.no(refused);
        return this.ok();
      }
      case 'on-field':
        c.onFieldTap();
        return this.ok();
      case 'init-auto': {
        const name = str(body.name, 120);
        if (!name) return this.no('Pick an AUTO OpMode.', 400);
        c.initAuto(name);
        return this.ok();
      }
      case 'set-teleop': {
        const name = str(body.name, 120);
        if (!name) return this.no('Pick a TeleOp OpMode.', 400);
        c.setTeleop(name);
        return this.ok();
      }
      case 'team-init': {
        const name = str(body.name, 120);
        if (!name) return this.no('Pick an OpMode.', 400);
        c.teamInit(name);
        return this.ok();
      }
      case 'go':
        c.go();
        return this.ok();
      default:
        return this.no('OpenArena does not know that robot action.', 404);
    }
  }

  /**
   * One press of the Stop All button or the desktop Stop All key, acted on once however many copies of it arrive. The first copy a core gets
   * stops everything. Only a later copy that finds a core started after the press looks at the time:
   * a match that started after the press is another match, unless it already ran when this core started. In doubt it stops.
   */
  private stopPress(byRole: string, raw: unknown, via?: StopVia): RobotResult {
    const press = (raw ?? {}) as { id?: unknown; at?: unknown; copy?: unknown };
    if (typeof press.id !== 'string') return this.stopAll(byRole, via);
    const done = this.presses.get(press.id);
    if (done) return done.ok ? { ...done, view: this.view() } : done;
    // Counted back from now too: with a clock set back since the start, every press looks older than the start.
    const late = typeof press.at === 'number' && typeof press.copy === 'number' && press.copy > 1 && press.at < Math.min(this.startedAt, Date.now() - (performance.now() - this.startedTick));
    const stop = this.stopAll(byRole, via, 'stopAll', late ? (press.at as number) : undefined);
    const r: RobotResult = stop.ok ? { ...stop, ...stopWords(this.deps.getState().matches.byKey, stop.aborted ?? [], typeof press.at === 'number' ? press.at : null, Date.now(), this.deps.matchMs?.() ?? null) } : stop;
    this.presses.set(press.id, r);
    if (this.presses.size > PRESSES_KEPT) this.presses.delete(this.presses.keys().next().value!);
    return r;
  }

  /**
   * Stop All. Reports, per station, whether the STOP is on the wire or the
   * link refused it (and why). Nothing here claims the robot stopped: the
   * tiles show STOP received and OpMode ended when the robot confirms.
   * With `before`, a time from before this core started, it stops only the
   * matches that started by then: robot control is off when a core starts, so
   * whatever a robot does now came later.
   */
  stopAll(byRole: string, via?: StopVia, cause: 'stopAll' | 'eventClosed' = 'stopAll', before?: number): RobotResult {
    const only = (r: MatchRecord) => before === undefined || this.leftRunning.get(r.match.matchKey) === r.startedAt || !(Date.parse(r.startedAt ?? '') > before);
    if (before === undefined) this.stopGen += 1;
    const c = before === undefined ? this.engine?.controller : undefined;
    let matchKey: string | null = null;
    const stops: StationStopResult[] = [];
    const bench = before === undefined ? this.stopBench(byRole) : { ran: false, queued: false };
    if (bench.ran) {
      stops.push({
        station: 'bench',
        team: null,
        queued: bench.queued,
        says: bench.queued ? 'STOP sent to the bench hub and the bench test stopped. Watch the robot.' : 'The bench test stopped, but STOP could not be sent. Call for a staff power cut.',
      });
    }
    if (c) {
      matchKey = c.runner.state.matchKey;
      const alarmsBefore = c.runner.alarms.length;
      c.stopAll(byRole, matchKey, via);
      const queued = c.link.hasPendingStop();
      const refusal = c.runner.alarms.slice(alarmsBefore).find((a) => a.says.startsWith('STOP could not be sent'))?.says;
      const st = c.runner.state;
      stops.push({
        station: st.station,
        team: st.team,
        queued,
        says: queued
          ? `STOP sent to ${st.team ? `team ${st.team}` : `station ${st.station}`}. Watch its tile for STOP received and OpMode ended.`
          : `${refusal ?? 'STOP could not be sent.'} Call for the team STOP and a staff power cut.`,
      });
    } else {
      this.log({ type: 'desk.robot.stopAll', data: { matchKey: null, byRole, ...(via ? { via } : {}) } });
    }
    // A running match is aborted; an Official then decides replay, resume, or unload.
    // The robot STOP above always goes first. The engine logs each abort with its cause and any
    // Official override; if that path throws, the plain loop below still aborts every running match.
    let aborts: { aborted: string[]; overrides: string[] } | null = null;
    if (this.deps.abortRunning) {
      try {
        const r = this.deps.abortRunning(byRole, via, cause, ...(before === undefined ? [] : [only]));
        this.logFailures += r.failed;
        aborts = { aborted: r.aborted, overrides: r.overrides };
      } catch {
        aborts = null;
      }
    }
    if (!aborts) {
      const matches = this.deps.getState().matches.byKey;
      for (const [key, record] of Object.entries(matches)) {
        if (record.state !== 'running' || !only(record)) continue;
        try {
          this.deps.append({ program: this.deps.program(), eventKey: this.deps.eventKey(), source: 'openarena', confidence: 'authoritative', visibility: 'public', type: 'match.aborted', data: { matchKey: key, ...(cause === 'stopAll' ? { stoppedBy: stoppedHere(byRole, via) } : {}) } } as unknown as EnvelopeInput);
        } catch {
          this.logFailures += 1;
        }
      }
    }
    const later = before !== undefined && (Boolean(this.engine) || Boolean(this.bench?.running()) || Object.values(this.deps.getState().matches.byKey).some((r) => r.state === 'running'));
    return { ok: true, view: this.view(), stops, ...(aborts ? aborts : {}), ...(later ? { later } : {}) };
  }

  /**
   * STOP for the robot when a person or an emergency ends a match, or every match (null). It goes before anything is
   * logged, and it also ends a bench test and a start that is on its way. Only a robot that is surely in another match
   * that is loaded or runs goes on. The match key of a robot is typed on its page, so in doubt it stops.
   */
  stopMatch(matchKey: string | null, byRole: string): void {
    this.stopGen += 1;
    this.deps.stops?.stopped('robot');
    this.stopBench(byRole);
    const c = this.engine?.controller;
    if (!c) return;
    const own = c.runner.state.matchKey;
    const ownState = own === null ? undefined : this.deps.getState().matches.byKey[own]?.state;
    if (matchKey !== null && own !== matchKey && (ownState === 'loaded' || ownState === 'running')) return;
    try {
      c.stopMatch(byRole);
    } catch (err) {
      // The match still ends. Stop All sends it again.
      console.error(`STOP for the robot failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** The emergency banner went up: the robot and a bench test stop now, also when it is cleared again at once, and a start that is on its way is refused. */
  emergencyRaised(): void {
    this.stopGen += 1;
    this.stopForBanner();
  }

  /** What the desk is told about its robot when the banner went up. Null: OpenArena drives none. */
  bannerSays(): string | null {
    const s = this.engine?.controller.runner.state;
    if (!s) return this.benchRunning() ? 'STOP went to the robot of the bench test. Watch it until it stands still.' : null;
    if (s.silent || !s.linkReady) return 'OpenArena does not reach the robot it drives. Stop it by hand now.';
    if (s.opMode?.name === STOP_OPMODE && (!s.fsStop || s.opModeEnded)) return 'The robot that OpenArena drives is stopped.';
    return 'STOP went to the robot that OpenArena drives. It has not confirmed it yet, so watch it on the Robot control page.';
  }

  private stopForBanner(): void {
    this.engine?.controller.emergency();
    // Once per run: it still counts as running while its STOP settles.
    if (this.bench && this.bench !== this.benchStoppedFor && this.bench.running()) {
      this.benchStoppedFor = this.bench;
      this.stopBench('emergency');
    }
  }

  /** In a fun match only the drivers start the robots, and they may still stand on the field after it. */
  private funRefusal(): RobotResult | null {
    const state = this.deps.getState();
    const fun = openFunMatch(state);
    if (fun) return this.no(`${matchName(fun)} is on a field. Robot control stays off until it is over and its robots are off the field.`);
    const [fieldId, title] = Object.entries(state.robot.left ?? {})[0] ?? [];
    const label = state.event.settings?.fields.find((f) => f.fieldId === fieldId)?.label ?? fieldId;
    return fieldId === undefined ? null : this.no(`The robots of the last fun match (${title}) may still be on ${label}. Press Robots are off the field first.`);
  }

  private async setSetting(body: Record<string, unknown>, actor: RobotActor): Promise<RobotResult> {
    const value = body.value;
    if (value !== 'off' && value !== 'test' && value !== 'on') return this.no('The setting is off, test, or on.', 400);
    const reason = str(body.reason, MAX_REASON);

    if (value === 'off') {
      // Turning off never needs a code; the log records who did it. A running bench test stops first.
      this.stopGen += 1;
      this.stopBench(actor.label);
      this.retire(actor.label);
      this.turnedOn = false;
      this.offAtStart = false;
      this.log({ type: 'desk.robot.setting', data: { value: 'off', transport: null, byRole: actor.label, reason: reason ?? 'Turned off.', acknowledgedUnverified: false } });
      return this.ok();
    }

    const state = this.deps.getState();
    const settings = state.event.settings;
    if (!this.deps.programAllowsFtcDs()) return this.no('Robot control is not available for this program. Teams start their own robots on the timer.');
    if (!settings) return this.no('Finish the first-run wizard first. Robot control needs the event set up, in all-in-one mode.');
    // The event's own gates, each a plain sentence.
    const fieldLeadConfirmed = body.fieldLeadConfirmed === true;
    const refusals = robotControlRefusals({
      requested: value,
      programAllowsRobotControl: true,
      ftcDsLink: true,
      experimentalSwitchOn: this.deps.experimentalOn ? this.deps.experimentalOn() : true,
      official: state.mode.official || settings.official,
      fieldSystemMode: state.mode.fieldMode,
      hostKind: settings.hostKind,
      // No people store in this beta: the admin confirms, when turning this on, that a named adult field lead is at the field.
      fieldLeadsNamed: fieldLeadConfirmed || (settings.fields.length > 0 && settings.fields.every((f) => Boolean(settings.fieldLeadRefs?.[f.fieldId]))),
      safetyStagesPassed: false,
      // Team enrollment records (consent, hub password, registered hub) are not part of this beta; Mode D is for the bench and robot control test only.
      ftcEnrollmentComplete: true,
    });
    if (refusals.length > 0) return this.no(refusals.join(' '));
    const fun = this.funRefusal();
    if (fun) return fun;
    if (!this.deps.verifyAdminCode || !this.adminCodeReady()) return this.no('No admin code is set on this computer, so the experimental switch cannot be turned on.');
    if (this.deps.adminCodeIsDefault?.()) return this.no(line('robot.defaultCode'));
    // The admin code typed here is what makes this the admin's action in the log.
    const byRole = 'admin';
    const code = typeof body.adminCode === 'string' ? body.adminCode : '';
    // A stop or turn-off that lands during an await below wins: this request is then refused.
    const gen = this.stopGen;
    const verdict = await this.deps.verifyAdminCode(code, actor.device ?? 'no-cookie:127.0.0.1');
    if (verdict === false) return this.no(line('access.wrongCode'), 403);
    if (verdict !== true && !verdict.ok) return this.no(verdict.says, 403);
    // Asked again now: OpenArena knows an older code only once it is typed.
    const easy = this.startRefusal();
    if (easy) return this.no(easy);
    if (!reason) return this.no('Type the reason for turning on robot control. It goes in the log.', 400);
    if (body.acknowledgeUnverified !== true) return this.no(`Acknowledge first: ${UNVERIFIED_LABEL}`, 400);
    const transport: RobotTransportKind = body.transport === 'udp' ? 'udp' : 'sim';
    // Mode D is bench tests on one hub (no engine, nothing sent) unless practice is asked for; practice needs the bench gate.
    const purpose: 'bench' | 'practice' | undefined = transport === 'udp' ? (body.purpose === 'practice' ? 'practice' : 'bench') : undefined;
    if (this.bench?.running()) return this.no('A bench test is running. Press Stop test first.');
    const team = body.team === undefined || body.team === null || body.team === '' ? null : typeof body.team === 'string' && TEAM_NUMBER.test(body.team) ? body.team : undefined;
    if (team === undefined) return this.no('A team number is digits, with an optional letter.', 400);

    let hubAddress: string | null = null;
    if (transport === 'udp') {
      hubAddress = hubNetworkAddress(this.deps.interfaces?.());
      if (!hubAddress) return this.no("This computer is not on a robot's hub network (192.168.43.x). Join the robot's Wi-Fi in Windows first, then turn robot control on.");
    }

    const benchHubKey = purpose ? (this.benchSvc?.selectedHubKey() ?? null) : null;
    const purposeData = purpose ? { purpose, ...(benchHubKey ? { benchHubKey } : {}) } : {};
    /** On only once the log has it on the disk: a refusal changes nothing. */
    const onRecord = async (): Promise<RobotResult | null> => {
      // One may have been loaded while the code was checked.
      const opened = this.funRefusal();
      if (opened) return opened;
      const notSaved = this.no('OpenArena could not save this to the event log, so robot control did not change. Free some disk space, then try again.', 500);
      if (!this.log({ type: 'desk.robot.setting', data: { value, transport, byRole, reason, acknowledgedUnverified: true, fieldLeadConfirmed, ...purposeData } })) return notSaved;
      try {
        await this.deps.saved?.();
      } catch {
        return notSaved;
      }
      return this.stoppedSince(gen) ? this.notOn(byRole, STOPPED_WHILE_CHECKING) : null;
    };
    if (purpose === 'bench') {
      if (this.stoppedSince(gen)) return this.no(STOPPED_WHILE_CHECKING);
      const refused = await onRecord();
      if (refused) return refused;
      // Bench tests open their own socket only while a test runs.
      if (this.engine) this.retire(byRole);
      this.turnedOn = true;
      this.offAtStart = false;
      return this.ok();
    }
    if (purpose === 'practice') {
      if (!this.benchSvc) return this.no('Practice matches with a real hub need the bench tests, which are not part of this build.');
      await this.benchSvc.refreshWifi(true);
      if (this.stoppedSince(gen)) return this.no(STOPPED_WHILE_CHECKING);
      const gate = this.benchSvc.gateFor();
      if (!gate.open) return this.no(`Practice matches with this hub are locked. ${gate.says.slice(0, 4).join(' ')}`);
    }

    if (this.stoppedSince(gen)) return this.no(STOPPED_WHILE_CHECKING);
    const refused = await onRecord();
    if (refused) return refused;
    if (this.engine) this.retire(byRole);
    let started: Engine;
    try {
      started = await this.startEngine(transport, team, hubAddress);
    } catch {
      return this.notOn(byRole, 'OpenArena could not open UDP port 20884 on this computer. Close any Driver Station software, check the firewall, and try again.');
    }
    if (this.stoppedSince(gen)) {
      // Never leave running an engine a stop or turn-off overtook.
      this.retireEngine(started, byRole);
      this.ensureLoop();
      return this.notOn(byRole, STOPPED_WHILE_CHECKING);
    }
    if (this.engine) this.retire(byRole);
    this.engine = started;
    this.turnedOn = true;
    this.offAtStart = false;
    this.ensureLoop();
    return this.ok();
  }

  /** The log says on, but it did not come to that: off, and the log says so too. */
  private notOn(byRole: string, says: string): RobotResult {
    this.retire(byRole);
    this.turnedOn = false;
    this.log({ type: 'desk.robot.setting', data: { value: 'off', transport: null, byRole, reason: says, acknowledgedUnverified: false } });
    return this.no(says);
  }

  /** True when a stop or turn-off happened since `gen`, or the experimental switch or the admin code no longer allows a start. */
  private stoppedSince(gen: number): boolean {
    return this.stopGen !== gen || this.startRefusal() !== null;
  }

  /**
   * Mode D practice: why the bench gate is locked for the hub this computer is on now, or null when open.
   * Reads only the cached Wi-Fi read (view() refreshes it in the background), so a press never waits on Windows.
   */
  private practiceLocked(): string | null {
    if (this.purpose() !== 'practice') return null;
    if (!this.benchSvc) return 'Practice matches with a real hub need the bench tests, which are not part of this build.';
    const age = this.benchSvc.wifiAgeMs();
    if (age === null || age > WIFI_STALE_MS) {
      this.benchSvc.refreshWifiSoon();
      return 'OpenArena is reading which hub this computer is on. Press again in a moment.';
    }
    const gate = this.benchSvc.gateFor(this.liveHub());
    return gate.open ? null : `Practice matches with this hub are locked. ${gate.says.slice(0, 4).join(' ')}`;
  }

  /**
   * Waits for a retiring engine (and a stopped bench run) to finish its STOP,
   * up to `maxMs`. Confirmed only when the robot reported its OpMode ended;
   * a silent or lost link, or the time running out, is unconfirmed.
   */
  async settle(maxMs = 2500): Promise<'confirmed' | 'unconfirmed'> {
    const start = Date.now();
    this.lastRetireConfirmed = true;
    const benchWasRunning = this.bench?.running() ?? false;
    while (this.retiring || this.bench?.running()) {
      if (Date.now() - start >= maxMs) break;
      this.pump();
      if (!this.retiring && !this.bench?.running()) break;
      await new Promise((r) => setTimeout(r, LOOP_MS));
    }
    let confirmed = true;
    if (this.retiring) {
      // Out of time: close it anyway, and say the STOP was not confirmed.
      this.close(this.retiring.engine);
      this.retiring = null;
      confirmed = false;
    } else if (!this.lastRetireConfirmed) confirmed = false;
    if (this.bench) {
      if (this.bench.running() || (benchWasRunning && this.bench.stopConfirmed?.() !== true)) confirmed = false;
      if (!this.bench.running()) {
        this.bench.close();
        this.bench = null;
      }
    }
    return confirmed ? 'confirmed' : 'unconfirmed';
  }

  /**
   * One path for every close, before the core stops. Stop All goes first when a robot
   * is active; then robot control turns off and the STOP settles.
   * - `abortMatches: true` (an event switch or close): Stop All runs even with
   *   no robot when a match is running, and running matches are aborted.
   * - `abortMatches: false` (quit, restart): matches are left running for the
   *   match timer to resume, and nothing is logged when no robot is active.
   */
  async stopForClose(opts: { abortMatches: boolean; actor?: RobotActor; reason?: string; maxMs?: number }): Promise<StopForCloseResult> {
    const actor = opts.actor ?? LOOPBACK_ACTOR;
    const wasActive = this.active();
    const runningBefore = new Set(Object.entries(this.deps.getState().matches.byKey).filter(([, r]) => r.state === 'running').map(([k]) => k));
    if (opts.abortMatches) {
      if (wasActive || runningBefore.size > 0) this.stopAll(actor.label, undefined, 'eventClosed');
    } else if (wasActive) {
      // STOP the robot without the match loop: running matches stay for the match timer.
      this.stopBench(actor.label);
      const c = this.engine?.controller;
      if (c) c.stopAll(actor.label, c.runner.state.matchKey);
    }
    const matchesAborted = opts.abortMatches
      ? [...runningBefore].filter((k) => this.deps.getState().matches.byKey[k]?.state === 'aborted')
      : [];
    if (!wasActive) return { robotStop: 'none', matchesAborted };
    if (this.engine) await this.act('setting', { value: 'off', reason: opts.reason ?? (opts.abortMatches ? 'The event was closed.' : 'OpenArena stopped or restarted.') }, actor);
    const robotStop = await this.settle(opts.maxMs);
    return { robotStop, matchesAborted };
  }

  private async startEngine(transport: RobotTransportKind, team: string | null, hubAddress: string | null): Promise<Engine> {
    const match = this.deps.matchTiming?.() ?? null;
    // The hub sets its clock and time zone from the Driver Station heartbeat; the link alone would send UTC.
    const timeZone = this.timeZone();
    if (transport === 'sim') {
      // The simulator's fake hub sends battery and telemetry, so the hub panel shows in full.
      const world = new ModeDWorld({ station: STATION_ID, team: team ?? '1001', onLog: this.log, stepMs: 2, timeZone, rc: { telemetry: { batteryVolts: 12.6, linesWhileActive: true } }, ...(match ? { match } : {}) });
      world.ds.start();
      return { transport, controller: world.ds, world, socket: null, lastPumpAt: systemClock.now(), thisComputer: null };
    }
    // Bound to this computer's address on the hub network only; never 0.0.0.0.
    if (!hubAddress) throw new Error('No hub network address.');
    const socket = await (this.deps.openUdp ?? openUdpTransport)({ address: hubAddress, port: 20884 });
    const controller = new ModeDController({ transport: socket, clock: systemClock, station: STATION_ID, team, log: this.log, timeZone, ...(match ? { match } : {}) });
    controller.start();
    return { transport, controller, world: null, socket, lastPumpAt: systemClock.now(), thisComputer: hubAddress };
  }

  /** Stops the robot, then lets the link finish its STOP before closing. */
  private retire(byRole: string): void {
    const e = this.engine;
    if (!e) return;
    this.engine = null;
    this.retireEngine(e, byRole);
  }

  private retireEngine(e: Engine, byRole: string): void {
    e.controller.disable(byRole);
    if (this.retiring) this.close(this.retiring.engine);
    this.retiring = { engine: e, until: systemClock.now() + RETIRE_MS };
  }

  private close(e: Engine): void {
    e.socket?.close();
  }

  private pumpEngine(e: Engine, now: number): void {
    if (e.world) {
      // The simulator runs on its own clock, advanced to keep pace with real time.
      const ms = Math.min(250, Math.max(0, now - e.lastPumpAt));
      e.world.run(ms);
    } else {
      e.controller.tick();
    }
    e.lastPumpAt = now;
  }

  /** One loop turn. The timer calls this every 10 ms; tests call it by hand. */
  pump(now = systemClock.now()): void {
    // Before the engine's turn, so that no START goes out with the banner up.
    if (this.deps.getState().alerts.emergency) this.stopForBanner();
    if (this.engine) {
      this.checkHub(this.engine);
      this.pumpEngine(this.engine, now);
    }
    const r = this.retiring;
    if (r) {
      this.pumpEngine(r.engine, now);
      const st = r.engine.controller.runner.state;
      if (now >= r.until || st.opModeEnded || st.silent || !r.engine.controller.link.ready) {
        this.lastRetireConfirmed = st.opModeEnded;
        this.close(r.engine);
        this.retiring = null;
      }
    }
    const bench = this.bench;
    if (bench) {
      try {
        bench.tick?.(now);
      } catch {
        // A bench failure never holds up the loop that carries the STOPs.
      }
    }
    if (!this.engine && !this.retiring && !bench?.running() && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Windows can move this computer to another saved hub in a match. Then the starts that come by themselves do not go out. */
  private checkHub(e: Engine): void {
    const s = e.controller.runner.state;
    if (e.transport !== 'udp' || !this.benchSvc || s.autoStartMs === null || s.teleopRunDone || s.aborted || this.purpose() !== 'practice') return;
    this.benchSvc.refreshWifiSoon(HUB_CHECK_MS);
    if (this.benchSvc.lostHub()) e.controller.link.hold('otherHub');
  }

  private ensureLoop(): void {
    if (this.deps.manualLoop || this.timer) return;
    this.timer = setInterval(() => this.pump(), LOOP_MS);
  }

  /** At shutdown: stop the robot and close the socket. */
  /** Resolves once the bench records asked for are on the disk or refused. */
  async benchSaved(): Promise<void> {
    await this.benchSvc?.saved();
  }

  shutdown(): void {
    this.stopBench('admin');
    this.benchSvc?.close();
    this.retire('admin');
    this.pump();
    if (this.retiring) this.close(this.retiring.engine);
    this.retiring = null;
    this.bench?.close();
    this.bench = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/**
 * The robot's AUTO, transition, and TELEOP lengths from a season pack's
 * periods, so robot control carries no game timing of its own. Null when the
 * game has no AUTO or no TELEOP, which leaves the FTC game manual timing.
 */
export function matchTimingFromPack(pack: Pick<SeasonPack, 'periods'>): MatchTiming | null {
  const t = robotPhaseTimes(pack);
  if (t.autoEndSec === null || t.teleopStartSec === null) return null;
  return { autoLengthMs: t.autoEndSec * 1000, transitionMs: (t.teleopStartSec - t.autoEndSec) * 1000, teleopLengthMs: (t.matchEndSec - t.teleopStartSec) * 1000 };
}

declare const __OPENARENA_ROBOT_DIGEST__: string | undefined;

/**
 * The build the bench gate keys on: the version plus a digest of the robot
 * code baked in at build time, so a rebuild with robot code changes re-locks
 * every hub even when the version string stays the same. "dev" from source.
 */
export function robotBuildVersion(version: string): string {
  const digest = typeof __OPENARENA_ROBOT_DIGEST__ === 'string' ? __OPENARENA_ROBOT_DIGEST__ : 'dev';
  return `${version}+robot.${digest}`;
}

/** A fixed verifier for tests. */
export function adminCodeVerifierFor(code: string): (attempt: string) => boolean {
  const want = createHash('sha256').update(code).digest();
  return (attempt) => typeof attempt === 'string' && timingSafeEqual(createHash('sha256').update(attempt).digest(), want);
}
