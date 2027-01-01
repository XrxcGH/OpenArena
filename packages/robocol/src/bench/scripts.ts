/**
 * Bench scripts, one generator per test and variant. EXPERIMENTAL and
 * UNVERIFIED. Each script yields what it waits for (time, a condition, or a
 * person's press) and writes OpenArena's own numbers into the run's metrics.
 * A person still decides Pass; these numbers can only block it.
 *
 * Every script ends with the robot sent STOP (or never started). Stop All,
 * Disable, Team STOP, and "Stop test" cancel a script at any wait and STOP
 * the robot through the run, never through the script.
 *
 * The hazard variants (B5 d, the B6b hazard) and "End the OpenArena core
 * now" are not built: the simulator already models both hazards.
 */

import { BENCH_OPMODES, type BenchMeasured } from '@openarena/domain';
import type { Clock } from '../io.js';
import type { CommandHandle, LinkEvent, RcLink } from '../link.js';
import { autoTransitionFor } from '../link.js';
import type { RobotLogSink } from '../log.js';
import type { ModeDController } from '../modeD.js';
import { sdkWords } from '../status.js';
import { Cmd, STOP_OPMODE, type RobocolMsg } from '../wire.js';
import type { BenchTransport } from './sendLog.js';

/** A person's press on the run card. */
export type BenchMark = 'continue' | 'onBench' | 'go' | 'stop' | 'silence' | 'release' | 'dsOn';

/** Presses that stop or quiet the robot: never gated, never confirmed. */
export const UNGATED_MARKS: readonly BenchMark[] = ['stop', 'silence', 'release'];

export type BenchWait =
  | { forMs: number; says?: string }
  | { until: () => boolean; timeoutMs: number; says?: string }
  | { person: BenchMark; says: string };

/** What a wait gives back: true when an `until` held (false on its timeout). */
export type BenchResume = boolean | BenchMark | undefined;

export type BenchScript = Generator<BenchWait, void, BenchResume>;

export interface NotifySeen {
  kind: 'init' | 'run';
  name: string;
  at: number;
}

/** What a script may use. The run owns the link, the transport, and every stop. */
export interface ScriptCtx {
  readonly clock: Clock;
  readonly transport: BenchTransport;
  readonly m: BenchMeasured;
  readonly trials: number;
  readonly opMode: string;
  readonly test: string;
  readonly variant: string;
  readonly tz: string;
  readonly log: RobotLogSink;
  /** True on the in-app simulator. */
  readonly sim: boolean;
  /** The run's current link (null before the first). */
  link(): RcLink | null;
  /** Replaces the run's link with a new one on the same socket, with a hub status tracker. */
  newLink(opts?: { probeOnly?: boolean; silentResumeMs?: number }): RcLink;
  /** Drives the hub through Mode D's own controller (B4), with a hub status tracker. */
  newController(): ModeDController;
  /** Stops sending entirely on the current link (it is never ticked again). */
  dropLink(): void;
  setTrial(n: number): void;
  /** Lines for the live tile ("INIT acks 17 of 17"). */
  setCounts(lines: string[]): void;
  /** Adds a line to the run's notes (shown after the run and in the result form). */
  note(line: string): void;
  /** Notifies seen on the current link since `at`. */
  notifiesSince(at: number): NotifySeen[];
  /** Link state changes since `at`. */
  statesSince(at: number): Array<{ state: string; at: number }>;
  /** When an ack for this handle arrived, if it did. */
  ackAt(handle: CommandHandle): number | null;
  /** The first inbound packet after a gap of at least `gapMs` since `at`, if any. */
  backAfterGap(at: number, gapMs: number): number | null;
  /** Inbound stop notifies seen at the transport (even while held) since `at`. */
  inboundStopNotifiesSince(at: number): number[];
  /** Sim only: cut the network both ways for `ms` (Wi-Fi off, out of range). */
  simSilence?(ms: number): void;
}

const ACK_TIMEOUT_MS = 3000;
const NOTIFY_TIMEOUT_MS = 3000;
const PAIR_TIMEOUT_MS = 10_000;
export const NO_ANSWER =
  'No answer from the hub. Windows Firewall may be blocking OpenArena on this network. Set this Wi-Fi network to Private, or allow OpenArena on public networks.';

function maxOf(m: BenchMeasured, key: string, v: number | null): void {
  if (v === null) return;
  const cur = m[key];
  m[key] = Math.round(typeof cur === 'number' ? Math.max(cur, v) : v);
}

function inc(m: BenchMeasured, key: string, by = 1): void {
  m[key] = (typeof m[key] === 'number' ? (m[key] as number) : 0) + by;
}

function pct(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i]!;
}

/** Pairs a fresh link and waits for the OpMode list and robot state. Returns false (with the no-answer sentence) on a timeout. */
function* pair(ctx: ScriptCtx, opts: { silentResumeMs?: number } = {}): Generator<BenchWait, boolean, BenchResume> {
  const link = ctx.newLink(opts);
  link.start();
  const ok = yield { until: () => link.ready, timeoutMs: PAIR_TIMEOUT_MS, says: 'Pairing with the hub.' };
  if (!ok) {
    if (link.state === 'rejected') ctx.note('Another Driver Station holds the hub. Turn the Driver Hub off, off and not asleep, and start again.');
    else if (link.state === 'versionMismatch') ctx.note(`The hub speaks Robocol ${link.peerVersion ?? 'unknown'}. OpenArena supports 124 only. Stop and write the number down.`);
    else ctx.note(NO_ANSWER);
  }
  return ok as boolean;
}

export interface CommandResult {
  refused: string | null;
  ackMs: number | null;
  notifyMs: number | null;
  handle: CommandHandle | null;
}

/**
 * Sends one INIT, START, or STOP and waits for its ack and its notify. Logs
 * desk.robot.ftc.command with the bench match key and why.
 */
export function* command(ctx: ScriptCtx, kind: 'init' | 'run' | 'stop', opMode: string, why: string): Generator<BenchWait, CommandResult, BenchResume> {
  const link = ctx.link();
  if (!link) return { refused: 'No link.', ackMs: null, notifyMs: null, handle: null };
  const sentAt = ctx.clock.now();
  const h = kind === 'stop' ? link.stop() : link.sendCommand(kind === 'init' ? Cmd.InitOpMode : Cmd.RunOpMode, opMode);
  if ('refused' in h) {
    ctx.note(`${kind === 'init' ? 'INIT' : kind === 'run' ? 'START' : 'STOP'} refused: ${h.refused}`);
    return { refused: h.refused, ackMs: null, notifyMs: null, handle: null };
  }
  const want = kind === 'stop' ? { kind: 'run' as const, name: STOP_OPMODE } : { kind, name: opMode };
  yield { until: () => ctx.ackAt(h) !== null, timeoutMs: ACK_TIMEOUT_MS };
  const seen = () => ctx.notifiesSince(sentAt).find((n) => n.kind === want.kind && n.name === want.name) ?? null;
  yield { until: () => seen() !== null, timeoutMs: NOTIFY_TIMEOUT_MS };
  const ackAt = ctx.ackAt(h);
  const n = seen();
  const res: CommandResult = { refused: null, ackMs: ackAt === null ? null : ackAt - sentAt, notifyMs: n ? n.at - sentAt : null, handle: h };
  try {
    ctx.log({
      type: 'desk.robot.ftc.command',
      data: {
        matchKey: `BENCH-${ctx.test}${ctx.variant ? ctx.variant : ''}`,
        station: 'S1',
        team: null,
        command: kind,
        opModeName: kind === 'stop' ? STOP_OPMODE : opMode,
        acked: res.ackMs !== null,
        notifyMs: res.notifyMs === null ? null : Math.round(res.notifyMs),
        why,
      },
    });
  } catch {
    // Logging never holds up the bench.
  }
  return res;
}

/** B1: discovery only for 60 s, counting answers. Any free-seat answer halts the link at once. */
export function* b1Probe(ctx: ScriptCtx): BenchScript {
  ctx.setTrial(1);
  const link = ctx.newLink({ probeOnly: true });
  let takeover = false;
  link.on((e: LinkEvent) => {
    if (e.t === 'takeoverGuard') takeover = true;
  });
  link.start();
  const start = ctx.clock.now();
  const update = () => {
    const sent = ctx.transport.records.filter((r) => r.kind === 'discovery' && r.fate === 'sent').length;
    const i = ctx.transport.inbound;
    ctx.m.discoverySent = sent;
    ctx.m.answeredOtherDs = i.answeredOtherDs;
    ctx.m.answeredFreeSeat = i.answeredFreeSeat;
    ctx.m.unanswered = Math.max(0, sent - i.discoveryReplies);
    ctx.m.takeover = takeover;
    ctx.setCounts([`Answered: another Driver Station is connected ${i.answeredOtherDs}`, `Free seat ${i.answeredFreeSeat}`, `Discovery sent ${sent}`]);
  };
  while (ctx.clock.now() - start < 60_000) {
    yield { forMs: 250, says: 'Sending discovery only. Watch the Driver Hub.' };
    update();
    if (takeover) {
      ctx.note('Stop the bench. B1 disturbed the live Driver Hub. Report it before any other test.');
      break;
    }
  }
  update();
  ctx.dropLink();
}

/** B2: 5 pairings, 3 s apart, each held 20 s. */
export function* b2Pairing(ctx: ScriptCtx): BenchScript {
  const mark = yield { person: 'continue', says: 'Waiting for you: turn the Driver Hub off, off and not asleep, then press Continue.' };
  if (mark !== 'continue') return;
  yield { forMs: 3000, says: 'Waiting 3 s.' };
  const pairMs: number[] = [];
  const rtts: number[] = [];
  let listAll = true;
  let stateAll = true;
  for (let i = 1; i <= ctx.trials; i += 1) {
    ctx.setTrial(i);
    const link = ctx.newLink();
    link.on((e: LinkEvent) => {
      if (e.t === 'rtt') rtts.push(e.ms);
    });
    const t0 = ctx.clock.now();
    link.start();
    const paired = yield { until: () => link.state === 'paired', timeoutMs: PAIR_TIMEOUT_MS, says: `Pairing ${i} of ${ctx.trials}.` };
    if (!paired) {
      ctx.note(link.state === 'rejected' ? 'Another Driver Station holds the hub. Turn the Driver Hub off and start again.' : NO_ANSWER);
      listAll = false;
      stateAll = false;
      break;
    }
    const pairedAt = ctx.statesSince(t0).find((st) => st.state === 'paired')?.at ?? ctx.clock.now();
    pairMs.push(pairedAt - t0);
    const list = yield { until: () => link.opModeList !== null, timeoutMs: 3000 };
    // The hub notifies its current OpMode on every new connection.
    const notify = yield { until: () => ctx.notifiesSince(t0).length > 0, timeoutMs: 3000 };
    if (!list) listAll = false;
    if (!notify) stateAll = false;
    ctx.m.robocolVersion = link.peerVersion;
    ctx.m.sdk = sdkWords(link.peerSdk);
    const holdUntil = pairedAt + 20_000;
    yield { until: () => ctx.clock.now() >= holdUntil, timeoutMs: 21_000, says: `Holding pairing ${i} of ${ctx.trials} for 20 s.` };
    ctx.dropLink();
    const sorted = [...rtts].sort((a, b) => a - b);
    ctx.m.pairMsMax = Math.round(Math.max(...pairMs));
    ctx.m.rttSamples = rtts.length;
    ctx.m.rttMedianMs = pct(sorted, 50) === null ? null : Math.round(pct(sorted, 50)!);
    ctx.m.rttP95Ms = pct(sorted, 95) === null ? null : Math.round(pct(sorted, 95)! * 10) / 10;
    ctx.m.rttMaxMs = sorted.length ? Math.round(sorted[sorted.length - 1]!) : null;
    ctx.m.listEveryPairing = listAll;
    ctx.m.stateNotifyEveryPairing = stateAll;
    ctx.m.pairings = i;
    ctx.setCounts([`Pairings ${i} of ${ctx.trials}`, `Slowest pairing ${ctx.m.pairMsMax} ms`, `Round trip p95 ${ctx.m.rttP95Ms ?? '--'} ms`]);
    if (i < ctx.trials) yield { forMs: 3000, says: 'Quiet for 3 s before the next pairing.' };
  }
  ctx.m.listEveryPairing = listAll && pairMs.length === ctx.trials;
  ctx.m.stateNotifyEveryPairing = stateAll && pairMs.length === ctx.trials;
}

/** B3: INIT, wait 1 s, START, wait 3 s, STOP; next cycle 1 s after the STOP notify. */
export function* b3Cycles(ctx: ScriptCtx): BenchScript {
  if (!(yield* pair(ctx))) return;
  const m = ctx.m;
  for (const k of ['initAcks', 'runAcks', 'stopAcks', 'notifyOver200']) m[k] = 0;
  for (let i = 1; i <= ctx.trials; i += 1) {
    ctx.setTrial(i);
    const why = `bench B3 cycle ${i}`;
    const init = yield* command(ctx, 'init', ctx.opMode, why);
    record(m, 'init', init);
    yield { forMs: 1000, says: `Cycle ${i}: INIT sent. START in 1 s.` };
    const run = yield* command(ctx, 'run', ctx.opMode, why);
    record(m, 'run', run);
    yield { forMs: 3000, says: `Cycle ${i}: running. STOP in 3 s.` };
    const stop = yield* command(ctx, 'stop', ctx.opMode, why);
    record(m, 'stop', stop);
    ctx.setCounts([`INIT acks ${m.initAcks} of ${i}`, `START acks ${m.runAcks} of ${i}`, `STOP acks ${m.stopAcks} of ${i}`, `Notifies over 200 ms ${m.notifyOver200}`]);
    yield { forMs: 1000, says: `Cycle ${i}: stopped.` };
  }
}

function record(m: BenchMeasured, kind: 'init' | 'run' | 'stop', r: CommandResult): void {
  if (r.ackMs !== null) inc(m, `${kind}Acks`);
  maxOf(m, 'ackMaxMs', r.ackMs);
  maxOf(m, `${kind}NotifyMaxMs`, r.notifyMs);
  if (r.notifyMs === null || r.notifyMs > 200) inc(m, 'notifyOver200');
}

/** Starts the OpMode (INIT then START), waiting for both notifies. False when either failed. */
function* startOpMode(ctx: ScriptCtx, opMode: string, why: string): Generator<BenchWait, boolean, BenchResume> {
  const init = yield* command(ctx, 'init', opMode, why);
  if (init.notifyMs === null) return false;
  yield { forMs: 500 };
  const run = yield* command(ctx, 'run', opMode, why);
  return run.notifyMs !== null;
}

/** B5 a, b, e: the person presses STOP on camera. b leaves out the first 3 STOP packets. */
export function* b5Press(ctx: ScriptCtx): BenchScript {
  if (!(yield* pair(ctx))) return;
  const m = ctx.m;
  m.stopAcks = 0;
  const opMode = ctx.variant === 'e' ? BENCH_OPMODES.slowExit : ctx.opMode;
  for (let i = 1; i <= ctx.trials; i += 1) {
    ctx.setTrial(i);
    const why = `bench B5${ctx.variant} trial ${i}`;
    if (!(yield* startOpMode(ctx, opMode, why))) {
      ctx.note(`Trial ${i}: the OpMode did not start. Trial skipped.`);
      yield* command(ctx, 'stop', opMode, why);
      continue;
    }
    yield { forMs: 1000 };
    const mark = yield { person: 'stop', says: 'Motor running. Press STOP.' };
    if (mark !== 'stop') return;
    const stopStart = ctx.clock.now();
    if (ctx.variant === 'b') ctx.transport.dropNext((msg) => isStopCommand(msg), 3);
    const stop = yield* command(ctx, 'stop', opMode, why);
    if (stop.ackMs !== null) inc(m, 'stopAcks');
    maxOf(m, 'ackMsMax', stop.ackMs);
    maxOf(m, 'notifyMsMax', stop.notifyMs);
    if (ctx.variant === 'e') maxOf(m, 'slowExitLagMaxMs', stop.notifyMs);
    if (ctx.variant === 'b') {
      const ackAt = stop.handle ? ctx.ackAt(stop.handle) : null;
      const sends = ctx.transport.records.filter((r) => r.at >= stopStart && (ackAt === null || r.at <= ackAt) && r.kind === 'command' && r.name === Cmd.InitOpMode && r.extra === STOP_OPMODE).length;
      const cur = m.sendsBeforeAckMin;
      m.sendsBeforeAckMin = typeof cur === 'number' ? Math.min(cur, sends) : sends;
    }
    ctx.setCounts([`STOP acks ${m.stopAcks} of ${i}`, `Last ack ${stop.ackMs === null ? '--' : Math.round(stop.ackMs)} ms`, `Last notify ${stop.notifyMs === null ? '--' : Math.round(stop.notifyMs)} ms`]);
    yield { forMs: 1500, says: `Trial ${i}: stopped.` };
  }
  if (ctx.variant === 'e' && typeof m.slowExitLagMaxMs === 'number' && m.slowExitLagMaxMs > 1500) ctx.note('A slow exit took over 1500 ms. The escalation threshold needs review.');
}

function isStopCommand(msg: RobocolMsg | null): boolean {
  return msg !== null && msg.kind === 'command' && !msg.ack && msg.name === Cmd.InitOpMode && msg.extra === STOP_OPMODE;
}

/** B5 c: INIT, START with its first copy left out, STOP 50 ms later; no START may leave after the STOP. */
export function* b5StartThenStop(ctx: ScriptCtx): BenchScript {
  if (!(yield* pair(ctx))) return;
  const m = ctx.m;
  m.stopAcks = 0;
  m.runSentAfterStop = 0;
  m.runNotifyAfterStop = 0;
  for (let i = 1; i <= ctx.trials; i += 1) {
    ctx.setTrial(i);
    const why = `bench B5c trial ${i}`;
    const init = yield* command(ctx, 'init', ctx.opMode, why);
    if (init.notifyMs === null) {
      ctx.note(`Trial ${i}: INIT was not notified. Trial skipped.`);
      yield* command(ctx, 'stop', ctx.opMode, why);
      continue;
    }
    yield { forMs: 500 };
    const link = ctx.link()!;
    ctx.transport.dropNext((msg) => msg !== null && msg.kind === 'command' && !msg.ack && msg.name === Cmd.RunOpMode, 1);
    link.sendCommand(Cmd.RunOpMode, ctx.opMode);
    yield { forMs: 50 };
    const stopAt = ctx.clock.now();
    const stop = yield* command(ctx, 'stop', ctx.opMode, why);
    if (stop.ackMs !== null) inc(m, 'stopAcks');
    maxOf(m, 'ackMsMax', stop.ackMs);
    yield { forMs: 3000, says: `Trial ${i}: checking that no START follows the STOP.` };
    const runSent = ctx.transport.records.filter((r) => r.at > stopAt && r.fate === 'sent' && r.kind === 'command' && r.name === Cmd.RunOpMode).length;
    const runNotified = ctx.notifiesSince(stopAt).filter((n) => n.kind === 'run' && n.name === ctx.opMode).length;
    inc(m, 'runSentAfterStop', runSent);
    inc(m, 'runNotifyAfterStop', runNotified);
    ctx.setCounts([`STOP acks ${m.stopAcks} of ${i}`, `START sent after STOP ${m.runSentAfterStop}`, `START notify after STOP ${m.runNotifyAfterStop}`]);
    yield { forMs: 1000 };
  }
}

/** The first notify the hub sends after `from`, as the stop check: true when it is the stop OpMode. Null when none came. */
function* readStateAfter(ctx: ScriptCtx, from: () => number | null, timeoutMs: number): Generator<BenchWait, boolean | null, BenchResume> {
  const first = () => {
    const f = from();
    if (f === null) return null;
    return ctx.notifiesSince(f)[0] ?? null;
  };
  const got = yield { until: () => first() !== null, timeoutMs, says: 'Pairing again and reading the state the hub reports.' };
  if (!got) return null;
  return first()!.name === STOP_OPMODE;
}

/**
 * B6: start the OpMode, run 2 s, then the silence. a: OpenArena goes silent
 * (link.goSilent, resume after 5 s). b, c, d, e: the person makes the
 * silence (b and d end this run with the core; enter those by hand).
 */
export function* b6Silence(ctx: ScriptCtx): BenchScript {
  if (!(yield* pair(ctx, { silentResumeMs: 5000 }))) return;
  const m = ctx.m;
  m.stoppedOnRepair = 0;
  m.trialsChecked = 0;
  for (let i = 1; i <= ctx.trials; i += 1) {
    ctx.setTrial(i);
    const why = `bench B6${ctx.variant} trial ${i}`;
    const link = ctx.link()!;
    link.newMatch();
    if (link.state !== 'paired' || !link.ready) {
      const ok = yield { until: () => link.ready, timeoutMs: PAIR_TIMEOUT_MS, says: 'Pairing with the hub.' };
      if (!ok) {
        ctx.note(NO_ANSWER);
        return;
      }
    }
    if (!(yield* startOpMode(ctx, ctx.opMode, why))) {
      ctx.note(`Trial ${i}: the OpMode did not start. Trial skipped.`);
      yield* command(ctx, 'stop', ctx.opMode, why);
      continue;
    }
    yield { forMs: 2000, says: `Trial ${i}: running for 2 s.` };
    const prompt =
      ctx.variant === 'a'
        ? 'Motor running. Press "Go silent now" on camera.'
        : ctx.variant === 'c'
          ? 'Motor running. Turn Wi-Fi off from the taskbar on camera, then press Silence made. Turn it back on and rejoin the hub network.'
          : ctx.variant === 'e'
            ? 'Motor running. Carry the laptop out of range while someone films, then press Silence made. Walk back.'
            : ctx.variant === 'b'
              ? 'Motor running. End the OpenArena core from Task Manager on camera. Enter this trial by hand after it restarts.'
              : 'Motor running. Hold the laptop power button on camera. Enter this trial by hand after it restarts.';
    const mark = yield { person: 'silence', says: prompt };
    if (mark !== 'silence') return;
    const silenceAt = ctx.clock.now();
    if (ctx.variant === 'a') link.goSilent(`bench B6 trial ${i}`);
    else if (ctx.simSilence) ctx.simSilence(3000);
    let checked: boolean | null;
    if (ctx.variant === 'a') {
      const pairedAgain = () => ctx.statesSince(silenceAt).find((s) => s.state === 'paired')?.at ?? null;
      checked = yield* readStateAfter(ctx, pairedAgain, 15_000);
      const stops = ctx.inboundStopNotifiesSince(silenceAt).filter((t) => t < (pairedAgain() ?? Number.POSITIVE_INFINITY));
      if (stops.length > 0) maxOf(m, 'rcStopNotifyWhileSilentMs', stops[0]! - silenceAt);
    } else {
      checked = yield* readStateAfter(ctx, () => ctx.backAfterGap(silenceAt, 2000), 120_000);
    }
    if (checked === null) ctx.note(`Trial ${i}: not checked. The hub did not report its state after the silence.`);
    else {
      inc(m, 'trialsChecked');
      if (checked) inc(m, 'stoppedOnRepair');
      else ctx.note(`Trial ${i}: the hub did not report the stop OpMode after the silence.`);
    }
    ctx.setCounts([`Stopped on re-pair ${m.stoppedOnRepair} of ${m.trialsChecked} checked`, `Trial ${i} of ${ctx.trials}`]);
    // Leave the robot stopped before the next trial.
    if (link.state === 'paired') yield* command(ctx, 'stop', ctx.opMode, why);
    yield { forMs: 1000 };
  }
}

/** B6b rule variant: two silences per trial, each by holding every send for 2.5 s; the gap rule pairs again between them. */
export function* b6bSecondSilence(ctx: ScriptCtx): BenchScript {
  if (!(yield* pair(ctx))) return;
  const m = ctx.m;
  m.secondSilenceStopped = 0;
  m.firstSilenceStopped = 0;
  m.trialsChecked = 0;
  for (let i = 1; i <= ctx.trials; i += 1) {
    ctx.setTrial(i);
    const why = `bench B6b trial ${i}`;
    let link = ctx.link()!;
    if (!link.ready) {
      const ok = yield { until: () => link.ready, timeoutMs: PAIR_TIMEOUT_MS, says: 'Pairing with the hub.' };
      if (!ok) return ctx.note(NO_ANSWER);
    }
    let firstStopped: boolean | null = null;
    let secondStopped: boolean | null = null;
    for (const which of [1, 2] as const) {
      // The silence before this one holds every INIT and START until a new match.
      link.newMatch();
      yield { until: () => link.ready, timeoutMs: PAIR_TIMEOUT_MS };
      if (!(yield* startOpMode(ctx, ctx.opMode, why))) {
        ctx.note(`Trial ${i}: the OpMode did not start before silence ${which}.`);
        break;
      }
      yield { forMs: 1000 };
      const holdAt = ctx.clock.now();
      ctx.transport.hold(holdAt + 2500);
      yield { forMs: 2500, says: `Trial ${i}: silence ${which}, 2.5 s.` };
      ctx.transport.release();
      link = ctx.link()!;
      const pairedAgain = () => ctx.statesSince(holdAt).find((s) => s.state === 'paired')?.at ?? null;
      const stopped = yield* readStateAfter(ctx, pairedAgain, 10_000);
      if (which === 1) firstStopped = stopped;
      else secondStopped = stopped;
      if (stopped === null) break;
      yield { until: () => link.ready, timeoutMs: PAIR_TIMEOUT_MS };
    }
    if (firstStopped) inc(m, 'firstSilenceStopped');
    if (secondStopped === null) ctx.note(`Trial ${i}: not checked after the second silence.`);
    else {
      inc(m, 'trialsChecked');
      if (secondStopped) inc(m, 'secondSilenceStopped');
      else ctx.note(`Trial ${i}: the hub did not report the stop OpMode after the second silence.`);
    }
    ctx.setCounts([`Second silence stopped ${m.secondSilenceStopped} of ${m.trialsChecked} checked`, `Trial ${i} of ${ctx.trials}`]);
    if (link.state === 'paired') yield* command(ctx, 'stop', ctx.opMode, why);
    yield { forMs: 1000 };
  }
}

/** B7: release (STOP until notify, then silence for good), then a 10 s discovery-only check that the Driver Hub holds the seat. */
export function* b7HandBack(ctx: ScriptCtx): BenchScript {
  ctx.setTrial(1);
  ctx.m.tzSent = ctx.tz;
  if (!(yield* pair(ctx))) return;
  const mark = yield { person: 'release', says: 'Press "Release the robot" when you are ready to hand it back.' };
  if (mark !== 'release') return;
  const stop = yield* command(ctx, 'stop', ctx.opMode, 'bench B7 release');
  ctx.m.releaseStopAcked = stop.ackMs !== null;
  ctx.dropLink();
  yield { forMs: 5000, says: 'Released. Now turn the Driver Hub on.' };
  const on = yield { person: 'dsOn', says: 'Turn the Driver Hub on and let it pair, then press "The Driver Hub is on".' };
  if (on !== 'dsOn') return;
  yield { forMs: 3000, says: 'Giving the Driver Hub 3 s to finish pairing.' };
  const before = { ...ctx.transport.inbound };
  const probe = ctx.newLink({ probeOnly: true });
  let takeover = false;
  probe.on((e: LinkEvent) => {
    if (e.t === 'takeoverGuard') takeover = true;
  });
  probe.start();
  yield { forMs: 10_000, says: 'Checking with discovery only that the Driver Hub holds the robot.' };
  const other = ctx.transport.inbound.answeredOtherDs - before.answeredOtherDs;
  const free = ctx.transport.inbound.answeredFreeSeat - before.answeredFreeSeat;
  ctx.m.driverHubHoldsSeat = other > 0 && free === 0 && !takeover;
  ctx.setCounts([`Driver Hub holds the robot: ${ctx.m.driverHubHoldsSeat ? 'yes' : 'no'}`]);
  ctx.dropLink();
}

/** B4: whole matches through ModeDController, the practice path. The scheduled STOPs run on their own. */
export function* b4Match(ctx: ScriptCtx): BenchScript {
  const c = ctx.newController();
  c.start();
  const ok = yield { until: () => c.link.ready, timeoutMs: PAIR_TIMEOUT_MS, says: 'Pairing with the hub.' };
  if (!ok) return ctx.note(NO_ANSWER);
  const m = ctx.m;
  let fromAuto = true;
  let stopFirst = true;
  let allPhases = true;
  for (let i = 1; i <= ctx.trials; i += 1) {
    ctx.setTrial(i);
    const key = `BENCH-B4-${i}`;
    const refused = c.newMatch(key);
    if (refused) {
      ctx.note(refused);
      return;
    }
    const mark = yield { person: 'onBench', says: 'Press "Robot is on the bench and clear".' };
    if (mark !== 'onBench') return;
    c.onFieldTap();
    c.initAuto(BENCH_OPMODES.auto);
    const inited = yield { until: () => c.runner.state.opMode?.name === BENCH_OPMODES.auto, timeoutMs: 5000, says: `INIT ${BENCH_OPMODES.auto}.` };
    if (!inited) ctx.note(`Match ${i}: the AUTO INIT was not notified.`);
    const go = yield { person: 'go', says: 'Press GO to start the match.' };
    if (go !== 'go') return;
    const goAt = ctx.clock.now();
    c.go();
    const ended = yield { until: () => c.view().period === 'afterMatch' && c.view().opModeEnded, timeoutMs: 6 * 60_000, says: `Match ${i} running. Watch for no motion in the transition.` };
    const notes = ctx.notifiesSince(goAt);
    const teleop = c.runner.state.teleopOpMode;
    const want = autoTransitionFor(c.link.opModeList ?? [], BENCH_OPMODES.auto);
    if (!want || teleop !== want) fromAuto = false;
    const autoStop = notes.find((n) => n.kind === 'run' && n.name === STOP_OPMODE)?.at ?? null;
    const teleInitSent = ctx.transport.records.find((r) => r.at >= goAt && r.kind === 'command' && r.name === Cmd.InitOpMode && r.extra === teleop && r.fate === 'sent')?.at ?? null;
    if (autoStop === null || teleInitSent === null || autoStop >= teleInitSent) stopFirst = false;
    const phases = [
      notes.some((n) => n.kind === 'run' && n.name === BENCH_OPMODES.auto),
      autoStop !== null,
      notes.some((n) => n.kind === 'init' && n.name === teleop),
      notes.some((n) => n.kind === 'run' && n.name === teleop),
      notes.filter((n) => n.kind === 'run' && n.name === STOP_OPMODE).length >= 2,
    ];
    if (!ended || phases.some((p) => !p)) allPhases = false;
    m.teleopFromAutoTransition = fromAuto;
    m.stopBeforeTeleopInit = stopFirst;
    m.allPhasesNotified = allPhases;
    m.matches = i;
    ctx.setCounts([`Match ${i} of ${ctx.trials}`, `TeleOp from the AUTO preselect: ${fromAuto ? 'yes' : 'no'}`, `STOP before TeleOp INIT: ${stopFirst ? 'yes' : 'no'}`, `All phases notified: ${allPhases ? 'yes' : 'no'}`]);
    yield { forMs: 2000 };
  }
}

/** The script for a test and variant, or null when this build runs none for it. */
export function benchScript(test: string, variant: string): ((ctx: ScriptCtx) => BenchScript) | null {
  switch (test) {
    case 'B1':
      return b1Probe;
    case 'B2':
      return b2Pairing;
    case 'B3':
      return b3Cycles;
    case 'B4':
      return b4Match;
    case 'B5':
      return variant === 'c' ? b5StartThenStop : variant === 'a' || variant === 'b' || variant === 'e' ? b5Press : null;
    case 'B6':
      return ['a', 'b', 'c', 'd', 'e'].includes(variant) ? b6Silence : null;
    case 'B6b':
      return variant === '' ? b6bSecondSilence : null;
    case 'B7':
      return b7HandBack;
    default:
      return null;
  }
}
