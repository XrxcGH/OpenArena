/**
 * FTC robot control (Level 2F): EXPERIMENTAL and UNVERIFIED.
 *
 * Nothing here has passed bench tests B0 to B16, and nothing here may claim
 * to keep a robot or a person safe. The feature is off by default and stays
 * off until an admin sets the unverified switch in Settings.
 *
 * This module holds the decided rules as pure functions, so the relay, the
 * fake Robot Controller simulator, the field lead panel, and the tests all
 * read the same rules:
 *
 * - A team STOP in true AUTO latches that station for the rest of AUTO; the
 *   latch lifts at the TeleOp transition.
 * - A team STOP in true TELEOP latches that station for the rest of the match.
 * - A team STOP within `autoEndWindowMs` (1000 ms) either side of the AUTO
 *   length (30 s) from the station's AUTO START is the normal AUTO end.
 * - A team STOP in the transition (after the window, before the TELEOP cue),
 *   before GO, or after the match sets no latch. It is always forwarded.
 *   After a transition STOP, OpenArena re-sends its own TeleOp INIT once,
 *   never to a station disabled in this match or latched for the match.
 * - OpenArena's own stops (Stop All, a field lead or operator disable, and the
 *   escalation to silence) last the whole match.
 * - Stop All re-sends STOP every 50 ms and escalates to silence when no ack
 *   arrives within 500 ms (or no notify within 1.5 s).
 * - Every Driver Station STOP is forwarded at once, never gated, delayed, or
 *   altered. Only the latch classification differs.
 */

/** Robocol: plain UDP. There is no stop-reason field on the wire. */
export const ROBOCOL_UDP_PORT = 20884;
/** The Robocol version verified for FTC SDK 12.0. Others are refused with a message. */
export const ROBOCOL_VERSION = 124;
/** Every Control Hub answers at this address on its own network. */
export const CONTROL_HUB_ADDRESS = '192.168.43.1';

export interface FtcDsTiming {
  /** `ftcDs.autoEndWindowMs`: a team STOP this close to the AUTO end is the normal AUTO end. */
  autoEndWindowMs: number;
  /** Stop All re-send interval to each Robot Controller until acknowledged. */
  stopResendMs: number;
  /** No ack within this long: the relay goes silent toward that Robot Controller. */
  stopAckEscalateMs: number;
  /** No "OpMode ended" notify within this long: the relay goes silent too. */
  stopNotifyEscalateMs: number;
  /** Discovery is sent this often by every OpenArena sender, for the whole session. */
  discoveryIntervalMs: number;
  /** After a gap longer than this, a sender sends only discovery until a normal reply. */
  rediscoveryGapMs: number;
  /** Relay stops a robot when the team's Driver Station is silent this long (Mode R). */
  driverStationSilenceMs: number;
  /** Relay stops its robot when OpenArena's heartbeat is missing this long. */
  openArenaWatchdogMs: number;
}

export const DEFAULT_FTC_DS_TIMING: Readonly<FtcDsTiming> = Object.freeze({
  autoEndWindowMs: 1000,
  stopResendMs: 50,
  stopAckEscalateMs: 500,
  stopNotifyEscalateMs: 1500,
  discoveryIntervalMs: 1000,
  rediscoveryGapMs: 1500,
  driverStationSilenceMs: 500,
  openArenaWatchdogMs: 300,
});

/** Safety test 2 limits, measured at the robot. */
export const LINK_DROP_LIMIT_MS = {
  /** OpenArena-side failures, and the team's Driver Station going silent in relay mode. */
  general: 1000,
  /** Relay or hub-link loss only (the FTC SDK's silence stop is fixed at 2.0 s). */
  relayOrHubLink: 3000,
} as const;

/** Safety test 3: Stop All to every robot stopped, measured at the robot. */
export const STOP_ALL_LIMIT_MS = 500;

/** The bench tests that must pass before this feature can be called verified. */
export const FTC_BENCH_TESTS = [
  'B0', 'B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B6b', 'B7', 'B8', 'B8b', 'B8c', 'B9', 'B9b', 'B10', 'B11', 'B12', 'B13', 'B14', 'B15', 'B16',
] as const;
export type FtcBenchTest = (typeof FTC_BENCH_TESTS)[number];

/** Shown wherever FTC robot control appears. Never replace with a claim of safety. */
export const UNVERIFIED_LABEL =
  'Experimental and unverified. FTC robot control has not passed bench tests B0 to B16. Do not rely on it to keep anyone safe.';

/**
 * Mode R: one relay per robot, BSSID-pinned; OpenArena coordinates many
 * teams and an operator supervises; each team keeps its own Driver Station
 * and STOP. Mode D: a single team only; the OpenArena laptop is that team's
 * Driver Station and its STOP control is the team's STOP.
 */
export type FtcDsMode = 'R' | 'D';

export type LatchScope = 'none' | 'untilTeleop' | 'match';

export type LatchCause =
  | 'teamStopAuto'
  | 'teamStopTeleop'
  | 'stopAll'
  | 'operatorDisable'
  | 'escalation'
  /** PROPOSED (R13): the relay lost OpenArena's heartbeat. An OpenArena stop. */
  | 'openArenaWatchdog'
  /** PROPOSED (R14, scope not decided; match latch recommended): the team's Driver Station went silent in Mode R. */
  | 'dsSilence';

export type StopPhase = 'beforeGo' | 'auto' | 'autoEndWindow' | 'transition' | 'teleop' | 'afterMatch';

export interface TeamStopInput {
  /** Milliseconds from this station's AUTO START (GO), or null before GO. */
  atMs: number | null;
  /** AUTO length from the pack, in ms (30 000 in FTC). */
  autoLengthMs: number;
  /** When the TELEOP cue falls, in ms from AUTO START (38 000 with an 8 s transition). */
  teleopCueMs: number;
  /** Match end, in ms from AUTO START. */
  matchEndMs: number;
  windowMs: number;
  /**
   * An explicit flag that tells a pressed STOP from the scheduled AUTO end,
   * where one exists (Mode D has one by construction). Null means none: the
   * timer inference decides.
   */
  flag: 'pressed' | 'scheduledEnd' | null;
}

export interface TeamStopClassification {
  kind: 'autoEnd' | 'eStop' | 'noLatch';
  basis: 'flag' | 'timer';
  phase: StopPhase;
  latch: LatchScope;
}

/** Classifies a team's own STOP. The STOP itself is always forwarded at once, whatever this returns. */
export function classifyTeamStop(input: TeamStopInput): TeamStopClassification {
  const { atMs, autoLengthMs, teleopCueMs, matchEndMs, windowMs, flag } = input;
  const basis = flag ? 'flag' : 'timer';
  if (atMs === null || atMs < 0) return { kind: 'noLatch', basis, phase: 'beforeGo', latch: 'none' };
  if (atMs >= matchEndMs) return { kind: 'noLatch', basis, phase: 'afterMatch', latch: 'none' };

  if (flag === 'scheduledEnd') return { kind: 'autoEnd', basis, phase: 'autoEndWindow', latch: 'none' };

  if (flag === null && Math.abs(atMs - autoLengthMs) <= windowMs) {
    return { kind: 'autoEnd', basis, phase: 'autoEndWindow', latch: 'none' };
  }
  if (atMs < autoLengthMs) return { kind: 'eStop', basis, phase: 'auto', latch: 'untilTeleop' };
  if (atMs < teleopCueMs) return { kind: 'noLatch', basis, phase: 'transition', latch: 'none' };
  return { kind: 'eStop', basis, phase: 'teleop', latch: 'match' };
}

/** OpenArena's own stops always last the whole match. */
export function openArenaStopLatch(_cause: Exclude<LatchCause, 'teamStopAuto' | 'teamStopTeleop'>): LatchScope {
  return 'match';
}

/** What a station's relay must block while a latch holds. A STOP is never blocked. */
export interface LatchBlocks {
  run: boolean;
  /** Driver Station INIT of any OpMode except the stop OpMode. */
  init: boolean;
  gamepad: boolean;
}

export function blocksFor(latch: LatchScope): LatchBlocks {
  const on = latch !== 'none';
  return { run: on, init: on, gamepad: on };
}

/** Per-station state the INIT decisions read. */
export interface StationStopState {
  /** Stop All, an operator disable, or an escalation happened this match. */
  disabledThisMatch: boolean;
  /** A team STOP in true TELEOP latched the station for the match. */
  latchedForMatch: boolean;
  /** A team STOP in true AUTO latched the station until the transition. */
  autoLatched: boolean;
}

/**
 * PROPOSED, pending bench B16: OpenArena does not originate the TeleOp INIT
 * for a station whose team STOP latched AUTO before the window. On by
 * default; the team INITs its own TeleOp.
 */
export const NO_TELEOP_INIT_AFTER_AUTO_ESTOP = true;

/** Whether OpenArena sends its normal TeleOp INIT to a station at the transition. */
export function sendsTransitionInit(station: StationStopState, noInitAfterAutoEStop = NO_TELEOP_INIT_AFTER_AUTO_ESTOP): { send: boolean; reason: string } {
  if (station.disabledThisMatch) return { send: false, reason: 'This station is disabled for the rest of the match.' };
  if (station.latchedForMatch) return { send: false, reason: 'The team stopped this robot in TELEOP, so it stays stopped for the match.' };
  if (station.autoLatched && noInitAfterAutoEStop) {
    return { send: false, reason: 'The team stopped this robot in AUTO. The team starts its own TELEOP from its Driver Station.' };
  }
  return { send: true, reason: 'OpenArena sends the TeleOp INIT at the transition.' };
}

export interface TransitionStopContext extends StationStopState {
  /** OpenArena had already sent its transition INIT to this station before this STOP. */
  transitionInitSent: boolean;
  /** Team STOPs in this transition, counting this one. */
  transitionStopCount: number;
  /** The Robot Controller notified a team INIT of a non-stop OpMode after this STOP. */
  teamInitedSinceStop: boolean;
}

export type ResendDecision =
  | { resend: 'atTransitionInit'; reason: string }
  | { resend: 'now'; reason: string }
  | { resend: 'none'; reason: string };

/** After a team STOP in the transition: whether and when OpenArena re-sends its own TeleOp INIT (once). */
export function decideTeleopInitResend(ctx: TransitionStopContext, noInitAfterAutoEStop = NO_TELEOP_INIT_AFTER_AUTO_ESTOP): ResendDecision {
  if (ctx.disabledThisMatch) return { resend: 'none', reason: 'Never to a station disabled in this match.' };
  if (ctx.latchedForMatch) return { resend: 'none', reason: 'Never to a station latched for the match.' };
  if (ctx.autoLatched && noInitAfterAutoEStop) {
    return { resend: 'none', reason: 'The team stopped this robot in AUTO, so the team starts its own TELEOP.' };
  }
  // PROPOSED: no further re-send after a second team STOP in the same transition.
  if (ctx.transitionStopCount > 1) return { resend: 'none', reason: 'OpenArena re-sends the TeleOp INIT only once per transition.' };
  // PROPOSED: none if the team already INITed on its own Driver Station.
  if (ctx.teamInitedSinceStop) return { resend: 'none', reason: 'The team already started an INIT from its own Driver Station.' };
  if (!ctx.transitionInitSent) return { resend: 'atTransitionInit', reason: 'The scheduled transition INIT is the re-send.' };
  return { resend: 'now', reason: 'The STOP came after the transition INIT, so OpenArena sends the INIT once, now.' };
}

/** Everything the robot-control setting depends on. */
export interface RobotControlGateContext {
  requested: 'test' | 'on';
  programAllowsRobotControl: boolean;
  /** True when the requested control is the FTC Driver Station link (Level 2F). */
  ftcDsLink: boolean;
  experimentalSwitchOn: boolean;
  official: boolean;
  fieldSystemMode: 'linked' | 'allInOne' | null;
  hostKind: 'groundworkInHouse' | 'groundworkPublic' | 'teamHostedPractice' | 'otherHost';
  /** Every field has a named adult field lead whose certificate the admin confirmed current. */
  fieldLeadsNamed: boolean;
  /** Safety test stages 1 to 3 recorded as passed for the running release. */
  safetyStagesPassed: boolean;
  /** FTC link: consent recorded for every enrolled team, hub passwords not default, BSSIDs registered. */
  ftcEnrollmentComplete: boolean;
}

/** Plain sentences for every failed condition; empty means the setting may change (between matches, with the admin code). */
export function robotControlRefusals(ctx: RobotControlGateContext): string[] {
  const out: string[] = [];
  if (!ctx.programAllowsRobotControl) out.push('Robot control is not available for this program. Teams start their own robots on the timer.');
  if (ctx.official) out.push('Robot control is off at official events. The event\'s own field system controls robots there.');
  if (ctx.fieldSystemMode !== 'allInOne') out.push('Robot control needs all-in-one mode. In linked mode the field system controls robots.');
  if (ctx.hostKind !== 'groundworkInHouse') out.push('Robot control is only for Groundwork in-house events.');
  if (ctx.ftcDsLink && !ctx.experimentalSwitchOn) {
    out.push('FTC robot control is experimental and unverified. An admin must turn on the unverified switch in Settings first.');
  }
  if (!ctx.fieldLeadsNamed) out.push('Name an adult field lead with a current certificate for each field first.');
  if (ctx.ftcDsLink && !ctx.ftcEnrollmentComplete) {
    out.push('Each enrolled team needs a recorded consent, a hub password other than the factory one, and a registered hub.');
  }
  if (ctx.requested === 'on' && !ctx.safetyStagesPassed) {
    out.push('Students may drive under robot control only after safety test stages 1, 2, and 3 pass for this release. Use test, with adults only, until then.');
  }
  return out;
}
