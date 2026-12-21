/**
 * One bench run: one test and variant on one hub, on its own socket.
 * EXPERIMENTAL and UNVERIFIED.
 *
 * - The run owns its socket only while it runs, and closes it after.
 * - It drives a raw RcLink (or Mode D's own controller for B4), with a hub
 *   status tracker on every link it builds, so the hub panel shows during runs.
 * - `abort` (Stop All, Disable, Team STOP, Stop test) cancels the script at
 *   once, ends any hold or left-out send, and sends STOP, re-sent every 50 ms
 *   until acked. It never confirms and never waits on the script.
 * - On the simulator it builds its own network and fake Robot Controller with
 *   the bench OpModes; it never shares the Mode D simulator's.
 */

import { BENCH_OPMODES, CONTROL_HUB_ADDRESS, ROBOCOL_UDP_PORT, benchFields, benchPassProblems, benchTest, benchVariant, type BenchMeasured } from '@openarena/domain';
import { FakeClock, type Clock, type Transport } from '../io.js';
import { RcLink, type CommandHandle, type LinkEvent } from '../link.js';
import type { RobotLogSink } from '../log.js';
import { ModeDController } from '../modeD.js';
import { SimNet } from '../sim/bus.js';
import { FakeDs } from '../sim/fakeDs.js';
import { FakeRc, type FakeOpMode } from '../sim/fakeRc.js';
import type { MatchTiming } from '../station.js';
import { HubStatusTracker, type HubStatusView } from '../status.js';
import { Cmd, STOP_OPMODE } from '../wire.js';
import { BenchTransport, type SendRecord } from './sendLog.js';
import { UNGATED_MARKS, benchScript, type BenchMark, type BenchResume, type BenchScript, type BenchWait, type NotifySeen, type ScriptCtx } from './scripts.js';

/** The bench OpModes, as the fake Robot Controller lists them. */
export const BENCH_FAKE_OPMODES: readonly FakeOpMode[] = Object.freeze([
  { flavor: 'AUTONOMOUS', group: 'Bench', name: BENCH_OPMODES.auto, autoTransition: BENCH_OPMODES.teleop },
  { flavor: 'TELEOP', group: 'Bench', name: BENCH_OPMODES.teleop },
  { flavor: 'TELEOP', group: 'Bench', name: BENCH_OPMODES.slowExit },
  { flavor: 'SYSTEM', group: '$$$$$$$', name: '$Stop$Robot$' },
  { flavor: 'SYSTEM', group: '$$$$$$$', name: '$Manual$Control$' },
]);

export const BENCH_SIM_LAPTOP = '192.168.43.5';
const BENCH_SIM_DRIVER_HUB = '192.168.43.7';
/** After an abort, the run keeps sending STOP this long at most before it closes. */
const ABORT_SETTLE_MS = 5000;
/** RcLink's own default silence before it pairs again. */
const LINK_SILENT_RESUME_MS = 2500;

/** A bench run's own simulated hub network, for the in-app simulator and the tests. */
export class BenchSim {
  readonly clock = new FakeClock();
  readonly net: SimNet;
  readonly rc: FakeRc;
  readonly ds: FakeDs;
  /** True while the fake Driver Hub is on (it then holds the seat). */
  dsOn: boolean;
  private severUntil: number | null = null;
  readonly stepMs = 2;

  constructor(opts: { dsOn?: boolean; stopLagMs?: number } = {}) {
    this.net = new SimNet(this.clock, 'bench', 1);
    this.rc = new FakeRc({
      transport: this.net.endpoint(CONTROL_HUB_ADDRESS, ROBOCOL_UDP_PORT),
      clock: this.clock,
      opModes: BENCH_FAKE_OPMODES,
      faults: { stopLagMs: opts.stopLagMs ?? 0 },
      telemetry: { batteryVolts: 12.6, linesWhileActive: true },
    });
    this.ds = new FakeDs({ transport: this.net.endpoint(BENCH_SIM_DRIVER_HUB, ROBOCOL_UDP_PORT), clock: this.clock });
    this.dsOn = opts.dsOn ?? false;
  }

  /** The laptop's socket on this network. */
  laptop(): Transport {
    return this.net.endpoint(BENCH_SIM_LAPTOP, ROBOCOL_UDP_PORT);
  }

  /** Cuts the laptop off both ways for `ms` (Wi-Fi off, out of range). */
  silence(ms: number): void {
    this.net.sever(BENCH_SIM_LAPTOP);
    this.severUntil = this.clock.now() + ms;
  }

  /** One sim step before the run's own step. */
  stepWorld(): void {
    this.clock.advance(this.stepMs);
    if (this.severUntil !== null && this.clock.now() >= this.severUntil) {
      this.severUntil = null;
      this.net.restore(BENCH_SIM_LAPTOP);
    }
    this.net.tick();
    this.rc.tick();
    if (this.dsOn) this.ds.tick();
  }
}

export interface BenchRunOptions {
  runId: string;
  test: string;
  variant: string;
  trials: number;
  clock: Clock;
  /** The run's socket (or the simulator's laptop endpoint). Closed when the run ends. */
  transport: Transport;
  log: RobotLogSink;
  /** IANA time zone sent in heartbeats: this computer's, never the link's UTC default. */
  tz: string;
  opMode?: string;
  /** B4: the season's AUTO, transition, and TeleOp lengths. */
  match?: Partial<MatchTiming>;
  /** The in-app simulator world this run advances, when on the simulator. */
  sim?: BenchSim;
}

export interface BenchRunView {
  runId: string;
  test: string;
  variant: string;
  title: string;
  trial: number;
  of: number;
  /** "Cycle 17 of 50". */
  label: string;
  /** What the run waits for, as a sentence. */
  prompt: string | null;
  /** The press the run waits for, if any. */
  waitingFor: BenchMark | null;
  running: boolean;
  done: boolean;
  aborted: boolean;
  abortedBy: string | null;
  stopConfirmed: boolean;
  elapsedMs: number;
  counts: string[];
  notes: string[];
  measured: BenchMeasured;
  /** Problems with OpenArena's own numbers against the pass rule (empty: none). */
  autoProblems: string[];
  sim: boolean;
  link: {
    state: string | null;
    rttMs: number | null;
    robotState: number | null;
    opMode: { name: string; state: 'init' | 'running' } | null;
    stopReceived: boolean;
    opModeEnded: boolean;
    lastAckMs: number | null;
    lastNotifyMs: number | null;
  };
}

interface LinkSlot {
  link: RcLink;
  tracker: HubStatusTracker;
  controller: ModeDController | null;
  ticking: boolean;
  /** A discovery-only probe (B1, B7): it never starts an OpMode, so it has nothing to stop. */
  probe: boolean;
  /** How long this link stays silent after goSilent before it pairs again. */
  silentResumeMs: number;
}

export class BenchRun {
  readonly runId: string;
  readonly test: string;
  readonly variant: string;
  readonly trials: number;
  readonly transport: BenchTransport;
  readonly sim: BenchSim | null;
  readonly measured: BenchMeasured = {};
  private readonly clock: Clock;
  private readonly log: RobotLogSink;
  private readonly tz: string;
  private readonly opMode: string;
  private readonly match: Partial<MatchTiming> | undefined;
  private readonly startedAt: number;
  private gen: BenchScript | null;
  private wait: BenchWait | null = null;
  private waitStartedAt = 0;
  private pendingMark: BenchMark | null = null;
  private slot: LinkSlot | null = null;
  private trial = 0;
  private counts: string[] = [];
  private readonly notes: string[] = [];
  private readonly notifies: NotifySeen[] = [];
  private readonly states: Array<{ state: string; at: number }> = [];
  private readonly acks = new Map<string, number>();
  private readonly stopNotifiesIn: number[] = [];
  private readonly gaps: Array<{ at: number; gap: number }> = [];
  private lastInboundAt: number | null = null;
  private lastAckMs: number | null = null;
  private lastNotifyMs: number | null = null;
  private lastCommandAt: number | null = null;
  private finished = false;
  private abortedBy: string | null = null;
  private abortedAt: number | null = null;
  private abortStop: CommandHandle | null = null;
  /** Stop All landed while the link was silent: STOP goes as soon as the link pairs again. */
  private stopOnResume = false;
  private resumedStop: CommandHandle | null = null;
  /** How long after the abort the run keeps the socket to get its STOP out. */
  private abortSettleMs = ABORT_SETTLE_MS;
  private stopSeenAt: number | null = null;
  private closed = false;
  private lastRealNow: number | null = null;

  constructor(opts: BenchRunOptions) {
    this.runId = opts.runId;
    this.test = opts.test;
    this.variant = opts.variant;
    this.trials = Math.max(1, Math.floor(opts.trials));
    this.clock = opts.clock;
    this.log = opts.log;
    this.tz = opts.tz;
    this.opMode = opts.opMode ?? BENCH_OPMODES.teleop;
    this.match = opts.match;
    this.sim = opts.sim ?? null;
    this.transport = new BenchTransport(opts.transport, opts.clock);
    this.transport.observe((msg, at) => {
      if (this.lastInboundAt !== null && at - this.lastInboundAt >= 1000) this.gaps.push({ at, gap: at - this.lastInboundAt });
      this.lastInboundAt = at;
      if (msg.kind === 'command' && !msg.ack && msg.name === Cmd.NotifyRunOpMode && msg.extra === STOP_OPMODE) this.stopNotifiesIn.push(at);
    });
    this.startedAt = opts.clock.now();
    const make = benchScript(opts.test, opts.variant);
    this.gen = make ? make(this.ctx()) : null;
    if (!this.gen) {
      this.notes.push('This build runs no script for this test. Enter its results by hand.');
      this.finished = true;
    }
  }

  private ctx(): ScriptCtx {
    const self = this;
    return {
      clock: this.clock,
      transport: this.transport,
      m: this.measured,
      trials: this.trials,
      opMode: this.opMode,
      test: this.test,
      variant: this.variant,
      tz: this.tz,
      log: (e) => this.safeLog(e),
      sim: this.sim !== null,
      link: () => this.slot?.link ?? null,
      newLink: (o = {}) => {
        const link = new RcLink({
          transport: this.transport,
          clock: this.clock,
          timeZone: this.tz,
          ...(o.probeOnly ? { probeOnly: true } : {}),
          ...(o.silentResumeMs ? { silentResumeMs: o.silentResumeMs } : {}),
        });
        this.attach(link, null, o.probeOnly === true, o.silentResumeMs ?? LINK_SILENT_RESUME_MS);
        return link;
      },
      newController: () => {
        const c = new ModeDController({ transport: this.transport, clock: this.clock, station: 'S1', team: null, log: (e) => this.safeLog(e), timeZone: this.tz, ...(this.match ? { match: this.match } : {}) });
        this.attach(c.link, c, false, LINK_SILENT_RESUME_MS);
        return c;
      },
      dropLink: () => {
        if (this.slot) {
          this.slot.ticking = false;
          this.slot.tracker.dispose();
        }
        // A dropped link reads nothing either, so it never answers the hub (its gap rule would send discovery).
        this.transport.onMessage(() => undefined);
      },
      setTrial: (n) => {
        this.trial = n;
      },
      setCounts: (lines) => {
        this.counts = lines;
      },
      note: (line) => {
        if (!this.notes.includes(line)) this.notes.push(line);
      },
      notifiesSince: (at) => this.notifies.filter((n) => n.at >= at),
      statesSince: (at) => this.states.filter((s) => s.at >= at),
      ackAt: (h) => this.acks.get(h.key) ?? null,
      backAfterGap: (at, gapMs) => this.gaps.find((g) => g.at >= at && g.gap >= gapMs)?.at ?? null,
      inboundStopNotifiesSince: (at) => this.stopNotifiesIn.filter((t) => t >= at),
      ...(this.sim
        ? {
            simSilence(ms: number) {
              self.sim?.silence(ms);
            },
          }
        : {}),
    };
  }

  private safeLog(e: Parameters<RobotLogSink>[0]): void {
    try {
      this.log(e);
    } catch {
      // A log failure never holds up the bench or a STOP.
    }
  }

  private attach(link: RcLink, controller: ModeDController | null, probe: boolean, silentResumeMs: number): void {
    if (this.slot) {
      this.slot.ticking = false;
      this.slot.tracker.dispose();
    }
    const tracker = controller ? controller.status : new HubStatusTracker({ link, clock: this.clock, station: 'S1', team: null });
    this.slot = { link, tracker, controller, ticking: true, probe, silentResumeMs };
    link.on((e: LinkEvent) => {
      if (this.slot?.link !== link) return;
      switch (e.t) {
        case 'ack':
          this.acks.set(e.handle.key, e.at);
          this.lastAckMs = e.at - e.handle.firstSentAt;
          return;
        case 'notify':
          this.notifies.push({ kind: e.kind, name: e.name, at: e.at });
          if (this.lastCommandAt !== null) this.lastNotifyMs = e.at - this.lastCommandAt;
          if (e.kind === 'run' && e.name === STOP_OPMODE && this.abortedAt !== null && e.at >= this.abortedAt) this.stopSeenAt = e.at;
          return;
        case 'state':
          this.states.push({ state: e.state, at: this.clock.now() });
          return;
        default:
          return;
      }
    });
  }

  /** Remembers when the last command went, for the tile's notify time. */
  private noteCommandSends(): void {
    const last = this.transport.records[this.transport.records.length - 1];
    if (last && last.kind === 'command' && last.name !== null && (last.name === Cmd.InitOpMode || last.name === Cmd.RunOpMode) && last.fate !== 'refused') this.lastCommandAt = last.at;
  }

  /** True while the run holds a link to a hub: its script runs, or its abort STOP is still being sent. */
  running(): boolean {
    if (this.closed) return false;
    if (!this.finished) return true;
    if (this.abortedAt === null) return false;
    return !this.stopConfirmed() && this.clock.now() - this.abortedAt < this.abortSettleMs;
  }

  /** True once the hub reported the stop OpMode after the abort (or no OpMode ran). */
  stopConfirmed(): boolean {
    if (this.abortedAt === null) return true;
    // A STOP held for the silence counts only once it went and the hub answered it.
    if (this.stopOnResume) return false;
    if (this.resumedStop) return this.acks.has(this.resumedStop.key) || (this.stopSeenAt !== null && this.stopSeenAt >= this.resumedStop.firstSentAt);
    if (this.stopSeenAt !== null) return true;
    return !this.slot || this.slot.probe;
  }

  /** A person's press. Returns a refusal sentence, or null when taken. */
  mark(m: BenchMark): string | null {
    if (this.finished) return 'This bench test is not running.';
    const w = this.wait;
    if (!w || !('person' in w)) return 'The bench test is not waiting for that.';
    if (w.person !== m) return 'The bench test is waiting for something else.';
    // On the simulator, the person's "The Driver Hub is on" turns the fake Driver Hub on.
    if (m === 'dsOn' && this.sim) this.sim.dsOn = true;
    this.pendingMark = m;
    this.step();
    return null;
  }

  /** The press the run waits for, if any. */
  waitingFor(): BenchMark | null {
    const w = this.wait;
    return !this.finished && w && 'person' in w ? w.person : null;
  }

  static isUngated(m: BenchMark): boolean {
    return UNGATED_MARKS.includes(m);
  }

  /**
   * Stop All, Disable, Team STOP, and Stop test: cancel the script and send
   * STOP at once. Never gated, never confirmed. Returns true when the STOP is
   * on the wire (or nothing was ever started on this run's link).
   */
  abort(origin: string): boolean {
    this.transport.release();
    this.transport.clearDrops();
    if (!this.finished) {
      this.finished = true;
      this.abortedBy = origin;
      this.abortedAt = this.clock.now();
      try {
        this.gen?.return(undefined);
      } catch {
        // The script is gone either way.
      }
      this.gen = null;
      this.wait = null;
    }
    const slot = this.slot;
    if (!slot || this.closed) return true;
    if (slot.probe) return true;
    slot.ticking = true;
    if (slot.controller) {
      slot.controller.stopAll(origin);
      return slot.controller.link.hasPendingStop() || slot.link.state === 'idle';
    }
    const h = slot.link.stop();
    if ('refused' in h) {
      if (slot.link.state === 'silent') {
        // B6a's silence: the hub cannot hear STOP now, so it goes the moment the link pairs again.
        this.stopOnResume = true;
        this.abortSettleMs = Math.max(this.abortSettleMs, slot.silentResumeMs + ABORT_SETTLE_MS);
        const line = 'STOP could not be sent while the link is silent. It goes as soon as the link pairs again.';
        if (!this.notes.includes(line)) this.notes.push(line);
        return false;
      }
      this.notes.push(`STOP could not be sent: ${h.refused}`);
      return slot.link.state === 'idle';
    }
    this.abortStop = h;
    return true;
  }

  /** One loop turn at the clock's now. */
  step(): void {
    if (this.closed) return;
    const s = this.slot;
    if (s?.ticking && !this.transport.held) {
      try {
        if (s.controller) s.controller.tick();
        else {
          s.link.tick();
          s.tracker.tick();
        }
      } catch {
        // A link failure is shown by the link state; the loop carries on.
      }
    }
    if (this.stopOnResume && s && s.link.state === 'paired') {
      try {
        const h = s.link.stop();
        if (!('refused' in h)) {
          this.abortStop = h;
          this.resumedStop = h;
          this.stopOnResume = false;
        }
      } catch {
        // Tried again on the next turn.
      }
    }
    this.advance();
    if (!this.running() && this.finished) this.close();
  }

  private advance(): void {
    for (let guard = 0; guard < 50 && this.gen && !this.finished; guard += 1) {
      const now = this.clock.now();
      let resume: BenchResume = undefined;
      const w = this.wait;
      if (w) {
        if ('forMs' in w) {
          if (now - this.waitStartedAt < w.forMs) return;
        } else if ('until' in w) {
          if (w.until()) resume = true;
          else if (now - this.waitStartedAt >= w.timeoutMs) resume = false;
          else return;
        } else {
          if (this.pendingMark !== w.person) return;
          resume = this.pendingMark;
          this.pendingMark = null;
        }
      }
      const before = this.transport.records.length;
      let r: IteratorResult<BenchWait, void>;
      try {
        r = this.gen.next(resume);
      } catch (err) {
        this.notes.push(`The bench script stopped on an error: ${err instanceof Error ? err.message : String(err)}`);
        this.abort('error');
        return;
      }
      if (this.transport.records.length > before) this.noteCommandSends();
      if (r.done) {
        this.finished = true;
        this.gen = null;
        this.wait = null;
        // A finished script leaves the robot stopped; stop ticking the link so the socket can close.
        if (this.slot) this.slot.ticking = false;
        return;
      }
      this.wait = r.value;
      this.waitStartedAt = now;
    }
  }

  /** The real loop: on the simulator, advance its world in steps to keep pace with real time. */
  tick(now: number): void {
    if (!this.sim) return this.step();
    const last = this.lastRealNow ?? now;
    this.lastRealNow = now;
    const ms = Math.min(250, Math.max(0, now - last));
    this.advanceSim(ms);
  }

  /** Simulator: runs `ms` of simulated time (tests call this directly). */
  advanceSim(ms: number): void {
    const sim = this.sim;
    if (!sim) return;
    const end = sim.clock.now() + ms;
    while (sim.clock.now() < end && !this.closed) {
      sim.stepWorld();
      this.step();
      sim.net.tick();
    }
  }

  /** Simulator: runs until `pred` holds or `maxMs` passes. */
  runSimUntil(pred: () => boolean, maxMs: number): boolean {
    const sim = this.sim;
    if (!sim) return pred();
    const end = sim.clock.now() + maxMs;
    while (!pred()) {
      if (sim.clock.now() >= end || this.closed) return pred();
      sim.stepWorld();
      this.step();
      sim.net.tick();
    }
    return true;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.finished = true;
    this.slot?.tracker.dispose();
    this.transport.close();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get done(): boolean {
    return this.finished;
  }

  get aborted(): boolean {
    return this.abortedAt !== null;
  }

  /** The hub status panel's view of this run's current link, while the run holds it. */
  hubView(): HubStatusView | null {
    if (!this.slot || this.closed) return null;
    try {
      return this.slot.tracker.view();
    } catch {
      return null;
    }
  }

  /** OpenArena's commands, for the run file. */
  sends(): SendRecord[] {
    return this.transport.commandRecords();
  }

  view(): BenchRunView {
    const test = benchTest(this.test);
    const v = test ? benchVariant(test, this.variant) : undefined;
    const unit = v?.unit ?? 'Trial';
    const link = this.slot?.link ?? null;
    const st = this.slot?.controller?.view() ?? null;
    const w = this.wait;
    const autoLabels = test ? benchFields(test, this.variant).filter((f) => f.source === 'auto').map((f) => `${f.label}:`) : [];
    const autoProblems =
      test && v?.automated && this.finished && !this.aborted
        ? benchPassProblems(this.test, this.variant, this.measured, this.trial).filter((line) => autoLabels.some((l) => line.startsWith(l)))
        : [];
    return {
      runId: this.runId,
      test: this.test,
      variant: this.variant,
      title: test?.title ?? this.test,
      trial: this.trial,
      of: this.trials,
      label: `${unit} ${Math.max(this.trial, 0)} of ${this.trials}`,
      prompt: this.finished ? null : w ? (w.says ?? null) : null,
      waitingFor: this.waitingFor(),
      running: this.running(),
      done: this.finished,
      aborted: this.aborted,
      abortedBy: this.abortedBy,
      stopConfirmed: this.stopConfirmed(),
      elapsedMs: Math.round(this.clock.now() - this.startedAt),
      counts: [...this.counts],
      notes: [...this.notes],
      measured: { ...this.measured },
      autoProblems,
      sim: this.sim !== null,
      link: {
        state: link?.state ?? null,
        rttMs: link?.rttMs ?? null,
        robotState: link?.robotState ?? null,
        opMode: link?.opMode ? { ...link.opMode } : null,
        stopReceived: st?.stopReceived ?? (this.stopSeenAt !== null || (this.abortStop !== null && this.acks.has(this.abortStop.key))),
        opModeEnded: st?.opModeEnded ?? link?.opMode?.name === STOP_OPMODE,
        lastAckMs: this.lastAckMs === null ? null : Math.round(this.lastAckMs),
        lastNotifyMs: this.lastNotifyMs === null ? null : Math.round(this.lastNotifyMs),
      },
    };
  }
}
