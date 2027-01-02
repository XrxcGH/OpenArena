/**
 * The per-station stop state machine: EXPERIMENTAL and UNVERIFIED.
 *
 * A pure reducer: `reduceStation(state, event)` returns the next state and
 * the actions to take (send, flush, go silent, alarm, log). The same reducer
 * serves Mode D (the team's STOP is the OpenArena laptop's control) and
 * Mode R (the relay parses the team's STOP from Driver Station packets).
 *
 * Rules, with the row ids used in tests:
 * - R1  Every team STOP is sent or forwarded at once and never gated; it
 *       flushes this station's retransmit queue.
 * - R2  A team STOP in true AUTO latches until the TeleOp transition.
 * - R3  A team STOP within 30 s plus or minus `autoEndWindowMs` is the normal
 *       AUTO end: no latch.
 * - R4  A team STOP in true TELEOP latches for the rest of the match.
 * - R5  A team STOP in the transition sets no latch; OpenArena re-sends its
 *       TeleOp INIT once (R7).
 * - R6  A team STOP before GO or after the match sets no latch.
 * - R7  The re-send is the scheduled transition INIT when the STOP came before
 *       it, else one INIT at once; never to a disabled or match-latched station.
 * - R8  Stop All: flush, STOP every station, re-send every 50 ms until acked,
 *       match latch.
 * - R9  Per-robot disable: as R8 for one station.
 * - R10 Escalation: no ack in 500 ms or no stop notify in 1500 ms; go silent,
 *       match latch.
 * - R11 Scheduled AUTO end at 30.0 s: flush, STOP every station still running.
 * - R12 0:00: STOP every station.
 * - R13 Emergency banner: as R8 for one station, past GO, or before it when an
 *       OpMode is on the robot or an INIT is on its way. After the match, STOP only.
 *       With nothing on the robot before GO, only the on-field tap is taken back.
 * - A1  RUN only when the latest notify is INIT of exactly that name, seen
 *       this match, with no Driver Station INIT forwarded since, plus the
 *       on-field tap.
 * - A2  After any STOP, no RUN until a fresh INIT notify in an open window.
 * - A3  Drop every Driver Station INIT of a `$` name other than the stop OpMode.
 * - A4  Every STOP flushes the retransmit queue first.
 * - A5  Never re-enable a station under a match latch in that match.
 * - A6  INIT or RUN only when the Robot Controller reports RUNNING.
 *
 * Rows marked PROPOSED in comments are recommended defaults that are not yet
 * decided or not yet confirmed on the bench (B0 to B16).
 */

import {
  DEFAULT_FTC_DS_TIMING,
  NO_TELEOP_INIT_AFTER_AUTO_ESTOP,
  classifyTeamStop,
  decideTeleopInitResend,
  openArenaStopLatch,
  sendsTransitionInit,
  type FtcDsMode,
  type FtcDsTiming,
  type LatchCause,
  type LatchScope,
  type StopPhase,
} from '@openarena/domain';
import type { LinkHold } from './link.js';
import type { RobotLogEvent } from './log.js';
import { ROBOT_STATE_NAMES, RobotState, STOP_OPMODE, isSystemOpMode } from './wire.js';

export interface MatchTiming {
  autoLengthMs: number;
  transitionMs: number;
  teleopLengthMs: number;
}

/** FTC match timing from the game manual: 30 s AUTO, 8 s transition, 2:00 TELEOP. */
export const FTC_MATCH_TIMING: Readonly<MatchTiming> = Object.freeze({ autoLengthMs: 30_000, transitionMs: 8_000, teleopLengthMs: 120_000 });

export interface StationPolicy {
  /** PROPOSED, bench B16: no OpenArena TeleOp INIT for a station whose team STOP latched AUTO. */
  noTeleopInitAfterAutoEStop: boolean;
  /** PROPOSED, open question: drop a team INIT of a normal OpMode during true AUTO and TELEOP. */
  dropDsInitDuringPlay: boolean;
  /**
   * PROPOSED, open question: in Mode D a press of the laptop STOP inside the
   * AUTO-end window counts as the normal AUTO end (as in Mode R). When false,
   * the press flag overrides the window.
   */
  modeDWindowIsAutoEnd: boolean;
  /** How long after the transition starts OpenArena sends its TeleOp INIT. */
  transitionInitDelayMs: number;
}

export const DEFAULT_STATION_POLICY: Readonly<StationPolicy> = Object.freeze({
  noTeleopInitAfterAutoEStop: NO_TELEOP_INIT_AFTER_AUTO_ESTOP,
  dropDsInitDuringPlay: true,
  modeDWindowIsAutoEnd: true,
  transitionInitDelayMs: 0,
});

export type StopOrigin = 'team' | 'stopAll' | 'disable' | 'escalation' | 'scheduledAutoEnd' | 'matchEnd' | 'openArenaWatchdog' | 'dsSilence';

export interface OpModeNow {
  name: string;
  state: 'init' | 'running' | 'stopped';
}

export interface InitNotify {
  name: string;
  atMs: number;
  period: StopPhase;
  epoch: number;
  /** The INIT came from the team's Driver Station, not from OpenArena. */
  fromTeam: boolean;
}

export interface OpenArenaStop {
  origin: StopOrigin;
  firstSentAtMs: number;
  ackedAtMs: number | null;
  notifiedAtMs: number | null;
  /** False when the robot was already in the stop OpMode, so no new notify may come. */
  expectNotify: boolean;
  escalated: boolean;
}

export interface TransitionState {
  /** When OpenArena's transition INIT is due, set as the transition begins. */
  initDueAtMs: number | null;
  /** The transition INIT moment has been handled (sent or skipped). */
  initHandled: boolean;
  initSent: boolean;
  /** Team STOPs in this transition. */
  stopCount: number;
  /** The Robot Controller notified a team INIT of a normal OpMode after the last team STOP. */
  teamInitedSinceStop: boolean;
  resendSent: boolean;
}

export interface StationConfig {
  station: string;
  team: string | null;
  mode: FtcDsMode;
  timing?: Partial<FtcDsTiming>;
  match?: Partial<MatchTiming>;
  policy?: Partial<StationPolicy>;
}

export interface StationState {
  station: string;
  team: string | null;
  mode: FtcDsMode;
  timing: FtcDsTiming;
  match: MatchTiming;
  policy: StationPolicy;

  epoch: number;
  matchKey: string | null;
  loaded: boolean;
  aborted: boolean;
  autoStartMs: number | null;
  period: StopPhase;
  autoEndStopDone: boolean;
  teleopRunDone: boolean;
  matchEndDone: boolean;
  onField: boolean;
  autoOpMode: string | null;
  teleopOpMode: string | null;

  latch: LatchScope;
  latchCause: LatchCause | null;
  disabledThisMatch: boolean;
  latchedForMatch: boolean;
  autoLatched: boolean;

  linkReady: boolean;
  robotState: number | null;
  opMode: OpModeNow | null;
  lastStopAtMs: number | null;
  /** A STOP (of any origin) happened after the latest INIT notify of a normal OpMode (A2). */
  stopSinceInit: boolean;
  /** A STOP was sent that the Robot Controller has not yet confirmed with a stop notify. */
  awaitingStopNotify: boolean;
  initNotify: InitNotify | null;
  dsInitSinceNotify: boolean;
  openArenaInitPending: string | null;
  runSentAtMs: number | null;
  transition: TransitionState;
  fsStop: OpenArenaStop | null;
  /** Tile marks for the latest OpenArena STOP. */
  stopReceived: boolean;
  opModeEnded: boolean;
  /** Dropped to cue control for this match, with the reason. */
  cue: string | null;
  silent: boolean;
  /** The link went silent, or this computer went to another hub, since the match was loaded: nothing starts until a new match. */
  linkHeld: LinkHold | null;
  lastAlarm: string | null;
  /** The emergency banner stopped the robot in this match, and nothing starts until a new one. */
  emergency: boolean;
}

export type StationEvent =
  | { t: 'newMatch'; now: number; matchKey: string; autoOpMode?: string | null; teleopOpMode?: string | null }
  | { t: 'setOpModes'; autoOpMode?: string | null; teleopOpMode?: string | null }
  | { t: 'onFieldTap'; now: number }
  | { t: 'openArenaInit'; now: number; name: string }
  | { t: 'go'; now: number }
  | { t: 'tick'; now: number }
  | { t: 'teamStop'; now: number }
  | { t: 'emergency'; now: number }
  | { t: 'rcNotify'; now: number; kind: 'init' | 'run'; name: string }
  | { t: 'robotState'; now: number; state: number }
  | { t: 'link'; now: number; ready: boolean }
  | { t: 'linkHeld'; now: number; why: LinkHold }
  | { t: 'stopAcked'; now: number }
  | { t: 'stopAll'; now: number; byRole: string }
  | { t: 'disable'; now: number; byRole: string }
  /** A person or an emergency ended the robot's match. */
  | { t: 'matchStopped'; now: number; byRole: string }
  | { t: 'watchdog'; now: number; kind: 'openarena' | 'ds' }
  | { t: 'dsInitForwarded'; now: number; name: string }
  /** Mode D only: the team uses the laptop's INIT control, as it would its own Driver Station. */
  | { t: 'teamInit'; now: number; name: string };

export type StationAction =
  | { a: 'flushQueue' }
  | { a: 'sendStop'; origin: StopOrigin }
  | { a: 'sendInit'; name: string; why: 'auto' | 'transition' | 'resend' | 'team' }
  | { a: 'sendRun'; name: string; why: 'go' | 'teleop' }
  | { a: 'goSilent'; why: string }
  | { a: 'alarm'; says: string }
  | { a: 'log'; event: RobotLogEvent };

export interface StationStep {
  state: StationState;
  actions: StationAction[];
}

const LATCH_ORDER: Record<LatchScope, number> = { none: 0, untilTeleop: 1, match: 2 };

export function createStation(cfg: StationConfig): StationState {
  return {
    station: cfg.station,
    team: cfg.team,
    mode: cfg.mode,
    timing: { ...DEFAULT_FTC_DS_TIMING, ...cfg.timing },
    match: { ...FTC_MATCH_TIMING, ...cfg.match },
    policy: { ...DEFAULT_STATION_POLICY, ...cfg.policy },
    epoch: 0,
    matchKey: null,
    loaded: false,
    aborted: false,
    autoStartMs: null,
    period: 'beforeGo',
    autoEndStopDone: false,
    teleopRunDone: false,
    matchEndDone: false,
    onField: false,
    autoOpMode: null,
    teleopOpMode: null,
    latch: 'none',
    latchCause: null,
    disabledThisMatch: false,
    latchedForMatch: false,
    autoLatched: false,
    linkReady: false,
    robotState: null,
    opMode: null,
    lastStopAtMs: null,
    stopSinceInit: false,
    awaitingStopNotify: false,
    initNotify: null,
    dsInitSinceNotify: false,
    openArenaInitPending: null,
    runSentAtMs: null,
    transition: freshTransition(),
    fsStop: null,
    stopReceived: false,
    opModeEnded: false,
    cue: null,
    silent: false,
    linkHeld: null,
    lastAlarm: null,
    emergency: false,
  };
}

function freshTransition(): TransitionState {
  return { initDueAtMs: null, initHandled: false, initSent: false, stopCount: 0, teamInitedSinceStop: false, resendSent: false };
}

/** Milliseconds from this station's AUTO START to the TELEOP cue and to the match end. */
export function matchMarks(m: MatchTiming): { teleopCueMs: number; matchEndMs: number } {
  const teleopCueMs = m.autoLengthMs + m.transitionMs;
  return { teleopCueMs, matchEndMs: teleopCueMs + m.teleopLengthMs };
}

/** The period at `now`, from this station's AUTO START. The AUTO-end window includes both ends. */
export function periodAt(s: StationState, now: number): StopPhase {
  if (s.aborted || s.matchEndDone) return 'afterMatch';
  if (s.autoStartMs === null) return 'beforeGo';
  const t = now - s.autoStartMs;
  const { autoLengthMs } = s.match;
  const w = s.timing.autoEndWindowMs;
  const { teleopCueMs, matchEndMs } = matchMarks(s.match);
  if (t >= matchEndMs) return 'afterMatch';
  if (t < autoLengthMs - w) return 'auto';
  if (t <= autoLengthMs + w) return 'autoEndWindow';
  if (t < teleopCueMs) return 'transition';
  return 'teleop';
}

class Step {
  readonly actions: StationAction[] = [];
  constructor(public s: StationState) {}

  set(patch: Partial<StationState>): void {
    this.s = { ...this.s, ...patch };
  }

  push(a: StationAction): void {
    this.actions.push(a);
  }

  log(event: RobotLogEvent): void {
    this.actions.push({ a: 'log', event });
  }

  alarm(says: string): void {
    this.set({ lastAlarm: says });
    this.actions.push({ a: 'alarm', says });
  }

  /** Raises the latch; latches only ever escalate within a match. */
  latch(scope: LatchScope, cause: LatchCause, reason: string): void {
    const s = this.s;
    const patch: Partial<StationState> = {};
    if (scope === 'match') {
      patch.latchedForMatch = cause === 'teamStopTeleop' ? true : s.latchedForMatch;
      patch.disabledThisMatch = cause === 'teamStopTeleop' ? s.disabledThisMatch : true;
    }
    if (scope === 'untilTeleop') patch.autoLatched = true;
    if (LATCH_ORDER[scope] > LATCH_ORDER[s.latch]) {
      patch.latch = scope;
      patch.latchCause = cause;
    }
    this.set(patch);
    this.log({
      type: 'desk.robot.enable',
      data: { matchKey: s.matchKey ?? '', station: s.station, team: s.team, enabled: false, reason },
    });
  }

  /** A4: every STOP OpenArena sends flushes the queue first. */
  stop(origin: StopOrigin, now: number): void {
    const s = this.s;
    this.push({ a: 'flushQueue' });
    this.push({ a: 'sendStop', origin });
    const alreadyStopped = s.opMode?.name === STOP_OPMODE;
    // An INIT on its way may still reach the robot before this STOP, so the OpMode is not known to have ended.
    const initOnWay = s.openArenaInitPending !== null || s.dsInitSinceNotify;
    const pending = stopPending(s);
    // A second STOP while one is still unconfirmed keeps the first deadline, so escalation is never pushed back.
    const fsStop: OpenArenaStop = pending
      ? { ...s.fsStop!, origin, expectNotify: s.fsStop!.expectNotify || !alreadyStopped }
      : { origin, firstSentAtMs: now, ackedAtMs: null, notifiedAtMs: null, expectNotify: !alreadyStopped, escalated: false };
    this.set({ fsStop, stopReceived: false, opModeEnded: alreadyStopped && !initOnWay, lastStopAtMs: now, runSentAtMs: null, stopSinceInit: true, awaitingStopNotify: !alreadyStopped || s.awaitingStopNotify });
  }
}

/** A STOP the robot has not confirmed, before the alarm for it. */
function stopPending(s: StationState): boolean {
  const f = s.fsStop;
  return f !== null && !f.escalated && (f.ackedAtMs === null || (f.expectNotify && f.notifiedAtMs === null));
}

function teamStopFlag(s: StationState): 'pressed' | null {
  if (s.mode !== 'D') return null;
  return s.policy.modeDWindowIsAutoEnd ? null : 'pressed';
}

function stopStateOf(s: StationState) {
  return { disabledThisMatch: s.disabledThisMatch, latchedForMatch: s.latchedForMatch, autoLatched: s.autoLatched };
}

const EMERGENCY_SAYS = 'The emergency banner went up in this match, so OpenArena stopped this robot. When it is safe, clear the banner and load a new match.';

const HELD_SAYS: Record<LinkHold, string> = {
  silent: 'Blocked: nothing came from this robot for 2 s. When its link is back, load the match again here before any INIT or START.',
  otherHub: 'Blocked: Windows does not say that this computer is still on the hub of this robot. Join the Wi-Fi of the right robot, then load the match again here.',
};

/** A1, A2, and A6 for a RUN of `name` now. Returns the reason it may not go, or null when it may. */
export function runRefusal(s: StationState, openPeriod: StopPhase, expected: string | null): string | null {
  if (s.silent) return 'Blocked: OpenArena went silent toward this robot after an escalation.';
  if (s.emergency) return EMERGENCY_SAYS;
  if (s.latch !== 'none') return latchSays(s);
  if (s.linkHeld) return HELD_SAYS[s.linkHeld];
  if (!s.onField) return 'Blocked: no on-field tap for this robot this match.';
  if (!s.linkReady) return 'Blocked: the link to the Robot Controller is not ready.';
  if (s.robotState !== RobotState.Running) return robotNotReady(s.robotState);
  const n = s.initNotify;
  if (!n || n.epoch !== s.epoch) return 'Blocked from GO: no INIT seen from the robot this match.';
  if (s.stopSinceInit) return 'Blocked: no fresh INIT since the last STOP.';
  if (n.period !== openPeriod) return 'Blocked: the INIT was not seen in the open window.';
  if (s.dsInitSinceNotify) return 'Blocked: the team sent another INIT that the robot has not confirmed.';
  if (!s.opMode || s.opMode.state !== 'init' || s.opMode.name !== n.name) return 'Blocked: the robot is not in INIT of the OpMode it last reported.';
  if (expected !== null && n.name !== expected) return `Blocked: the robot reports INIT of ${n.name}, not ${expected}.`;
  return null;
}

/** A6 and the INIT gates for an OpenArena INIT now. */
function initRefusal(s: StationState, name: string | null): string | null {
  if (s.silent) return 'Blocked: OpenArena went silent toward this robot after an escalation.';
  if (s.emergency) return EMERGENCY_SAYS;
  if (s.disabledThisMatch || s.latchedForMatch || s.latch !== 'none') return latchSays(s);
  if (!s.loaded) return 'No match is loaded for this robot.';
  if (s.linkHeld) return HELD_SAYS[s.linkHeld];
  if (!s.onField) return 'Waiting for this match\'s on-field tap before any INIT.';
  if (!s.linkReady) return 'Blocked: the link to the Robot Controller is not ready.';
  if (s.robotState !== RobotState.Running) return robotNotReady(s.robotState);
  if (name === null) return 'No TeleOp OpMode is known for this robot. Pick one on the station page.';
  if (isSystemOpMode(name)) return 'OpenArena never INITs a system OpMode.';
  return null;
}

export function robotNotReady(state: number | null): string {
  return `Robot not ready: the Robot Controller reports ${state === null ? 'nothing yet' : (ROBOT_STATE_NAMES[state] ?? `state ${state}`)}.`;
}

export function latchSays(s: StationState): string {
  switch (s.latchCause) {
    case 'teamStopAuto':
      return 'Latched until TeleOp: team STOP in AUTO.';
    case 'teamStopTeleop':
      return 'Latched until a new match: team STOP in TeleOp.';
    case 'stopAll':
      return 'Latched until a new match: Stop All.';
    case 'operatorDisable':
      return s.aborted ? 'Latched until a new match: the match was stopped.' : 'Latched until a new match: disabled by the field lead or operator.';
    case 'escalation':
      return 'Latched until a new match: the robot did not confirm a STOP, so OpenArena went silent.';
    case 'openArenaWatchdog':
      return 'Latched until a new match: the relay lost OpenArena\'s heartbeat.';
    case 'dsSilence':
      return 'Latched until a new match: the team\'s Driver Station went silent.';
    default:
      return s.disabledThisMatch || s.latchedForMatch ? 'Latched until a new match.' : 'Not latched.';
  }
}

/**
 * Why a new match may not load now, or null when it may. A match still in
 * play (GO sent, before 0:00, not aborted) keeps its RUN on the robot, so a
 * new match would drop the 0:00 STOP for it. A station already stopped for
 * the rest of the match (a disable, an escalation, or a team STOP in TeleOp)
 * may load the next match once the robot has confirmed that STOP.
 */
export function newMatchRefusal(s: StationState): string | null {
  // A new match forgets the STOP, and with it the alarm for a robot that does not confirm it.
  if (!s.silent && stopPending(s)) return 'This robot has not confirmed its STOP yet. Wait for OpMode ended or for the alarm, then load the new match.';
  if (!s.loaded || s.autoStartMs === null || s.matchEndDone || s.aborted) return null;
  const which = s.matchKey ? `Match ${s.matchKey} is` : 'The current match is';
  if (!s.disabledThisMatch && !s.latchedForMatch) {
    return `${which} still in play for this robot. Press Stop All, or wait for 0:00, before loading a new match.`;
  }
  const stillRunning = !s.silent && s.opMode !== null && s.opMode.name !== STOP_OPMODE && s.opMode.state === 'running';
  if (stillRunning) return 'This robot has not confirmed its STOP yet. Wait for OpMode ended, or press Stop All, before loading a new match.';
  return null;
}

export function reduceStation(state: StationState, ev: StationEvent): StationStep {
  const st = new Step(state);
  switch (ev.t) {
    case 'newMatch': {
      const s = st.s;
      const refusal = newMatchRefusal(s);
      if (refusal) {
        st.alarm(refusal);
        break;
      }
      st.set({
        epoch: s.epoch + 1,
        matchKey: ev.matchKey,
        loaded: true,
        aborted: false,
        autoStartMs: null,
        period: 'beforeGo',
        autoEndStopDone: false,
        teleopRunDone: false,
        matchEndDone: false,
        onField: false,
        autoOpMode: ev.autoOpMode ?? null,
        teleopOpMode: ev.teleopOpMode ?? null,
        latch: 'none',
        latchCause: null,
        disabledThisMatch: false,
        latchedForMatch: false,
        autoLatched: false,
        dsInitSinceNotify: false,
        openArenaInitPending: null,
        runSentAtMs: null,
        transition: freshTransition(),
        fsStop: null,
        stopReceived: false,
        opModeEnded: false,
        cue: null,
        silent: false,
        linkHeld: null,
        lastAlarm: null,
        emergency: false,
      });
      break;
    }
    case 'emergency': {
      const s = st.s;
      // Before GO or after the match, an OpMode can be on the robot, or an INIT on its way. One that the robot reports later is stopped then.
      // A robot that answers and has not said what is on it may have one too.
      const onRobot = s.opMode ? s.opMode.name !== STOP_OPMODE : s.linkReady;
      const initOnWay = s.openArenaInitPending !== null || s.dsInitSinceNotify;
      // One STOP is enough for an INIT on its way. When the robot reports it later, it is on the robot and gets its own.
      const answered = { openArenaInitPending: null, dsInitSinceNotify: false };
      if (s.loaded && !s.matchEndDone && !s.aborted && (s.autoStartMs !== null || onRobot || initOnWay)) {
        st.stop('disable', ev.now);
        st.latch(openArenaStopLatch('operatorDisable'), 'operatorDisable', 'The emergency banner went up.');
        st.set({ ...answered, emergency: true, aborted: true, period: 'afterMatch' });
        break;
      }
      // People may be on the field now, so a tap from before does not count.
      st.set({ onField: false });
      if ((onRobot || initOnWay) && !s.silent && !stopPending(s)) {
        st.stop('disable', ev.now);
        st.set(answered);
      }
      break;
    }
    case 'setOpModes': {
      const patch: Partial<StationState> = {};
      if (ev.autoOpMode !== undefined) patch.autoOpMode = ev.autoOpMode;
      if (ev.teleopOpMode !== undefined) patch.teleopOpMode = ev.teleopOpMode;
      st.set(patch);
      break;
    }
    case 'onFieldTap':
      if (st.s.loaded && !st.s.aborted && !st.s.matchEndDone) st.set({ onField: true });
      break;
    case 'link':
      st.set({ linkReady: ev.ready });
      break;
    case 'linkHeld':
      st.set({ linkHeld: ev.why });
      // A match that is over has nothing left to start.
      if (st.s.loaded && !st.s.aborted && !st.s.matchEndDone) st.alarm(HELD_SAYS[ev.why]);
      break;
    case 'robotState':
      st.set({ robotState: ev.state });
      break;
    case 'openArenaInit': {
      const s = st.s;
      const refusal = periodAt(s, ev.now) !== 'beforeGo' ? 'OpenArena INITs the AUTO OpMode only before GO.' : initRefusal(s, ev.name);
      if (refusal) {
        st.alarm(refusal);
        break;
      }
      st.set({ openArenaInitPending: ev.name, autoOpMode: s.autoOpMode ?? ev.name });
      st.push({ a: 'sendInit', name: ev.name, why: 'auto' });
      break;
    }
    case 'go':
      onGo(st, ev.now);
      break;
    case 'tick':
      onTick(st, ev.now);
      break;
    case 'teamStop':
      onTeamStop(st, ev.now);
      break;
    case 'rcNotify':
      onNotify(st, ev.now, ev.kind, ev.name);
      break;
    case 'stopAcked':
      if (st.s.fsStop && st.s.fsStop.ackedAtMs === null) st.set({ fsStop: { ...st.s.fsStop, ackedAtMs: ev.now }, stopReceived: true });
      break;
    case 'stopAll':
    case 'matchStopped':
    case 'disable': {
      const cause: LatchCause = ev.t === 'stopAll' ? 'stopAll' : 'operatorDisable';
      st.stop(ev.t === 'stopAll' ? 'stopAll' : 'disable', ev.now);
      st.latch(openArenaStopLatch(cause), cause, ev.t === 'stopAll' ? `Stop All by ${ev.byRole}.` : ev.t === 'matchStopped' ? `The match was stopped by ${ev.byRole}.` : `Disabled for the match by ${ev.byRole}.`);
      if (ev.t !== 'disable') st.set({ aborted: st.s.loaded, period: st.s.loaded ? 'afterMatch' : st.s.period });
      break;
    }
    case 'watchdog': {
      const cause: LatchCause = ev.kind === 'openarena' ? 'openArenaWatchdog' : 'dsSilence';
      st.stop(cause, ev.now);
      st.latch(
        openArenaStopLatch(cause),
        cause,
        ev.kind === 'openarena' ? 'The relay lost OpenArena\'s heartbeat and stopped the robot.' : 'The team\'s Driver Station went silent, so the relay stopped the robot.',
      );
      break;
    }
    case 'dsInitForwarded':
      st.set({ dsInitSinceNotify: true });
      break;
    case 'teamInit': {
      const s = st.s;
      const gate = gateDsCommand(s, { name: 'CMD_INIT_OP_MODE', extra: ev.name }, ev.now);
      const refusal = !gate.forward ? gateSays(s, gate.rule) : initRefusal(s, ev.name);
      if (refusal) {
        st.alarm(refusal);
        break;
      }
      st.set({ dsInitSinceNotify: true });
      st.push({ a: 'sendInit', name: ev.name, why: 'team' });
      break;
    }
  }
  if (ev.t !== 'setOpModes') st.set({ period: periodAt(st.s, 'now' in ev ? ev.now : 0) });
  return { state: st.s, actions: st.actions };
}

function onGo(st: Step, now: number): void {
  const s = st.s;
  if (!s.loaded || s.aborted || s.matchEndDone || s.autoStartMs !== null) return;
  // PROPOSED: AUTO START is OpenArena's first send of this station's RUN (or GO when no RUN goes).
  st.set({ autoStartMs: now });
  const refusal = runRefusal(s, 'beforeGo', s.autoOpMode);
  if (refusal) {
    st.set({ cue: refusal });
    st.alarm(`${refusal} This robot is on cue control for this match.`);
    return;
  }
  st.set({ runSentAtMs: now });
  st.push({ a: 'sendRun', name: s.initNotify!.name, why: 'go' });
  st.log({ type: 'desk.robot.enable', data: { matchKey: s.matchKey ?? '', station: s.station, team: s.team, enabled: true, reason: 'GO: AUTO START sent.' } });
}

function onTick(st: Step, now: number): void {
  let s = st.s;
  const prev = s.period;
  const period = periodAt(s, now);
  st.set({ period });
  s = st.s;

  // R10: escalation to silence.
  const f = s.fsStop;
  if (f && !f.escalated && !s.silent) {
    const noAck = f.ackedAtMs === null && now - f.firstSentAtMs >= s.timing.stopAckEscalateMs;
    const noNotify = f.expectNotify && f.notifiedAtMs === null && now - f.firstSentAtMs >= s.timing.stopNotifyEscalateMs;
    if (noAck || noNotify) {
      st.set({ fsStop: { ...f, escalated: true }, silent: true });
      st.push({ a: 'flushQueue' });
      st.push({ a: 'goSilent', why: noAck ? 'no ack' : 'no stop notify' });
      st.latch(
        openArenaStopLatch('escalation'),
        'escalation',
        noAck ? 'No STOP ack within 500 ms: OpenArena went silent toward this robot.' : 'No OpMode-ended notify within 1500 ms: OpenArena went silent toward this robot.',
      );
      st.alarm('This robot did not confirm STOP. Call for the team\'s STOP and a staff power cut now.');
      s = st.s;
    }
  }

  if (s.autoStartMs === null) return;
  const t = now - s.autoStartMs;

  // R11: OpenArena's scheduled AUTO end.
  if (!s.autoEndStopDone && t >= s.match.autoLengthMs && !s.aborted && !s.matchEndDone) {
    st.set({ autoEndStopDone: true });
    const live = (s.opMode !== null && s.opMode.name !== STOP_OPMODE) || s.runSentAtMs !== null;
    if (live && !s.silent) st.stop('scheduledAutoEnd', now);
    else st.push({ a: 'flushQueue' });
    s = st.s;
  }

  // Entering the transition: the AUTO latch lifts, and the transition INIT is scheduled.
  if (period === 'transition' && prev !== 'transition' && s.transition.initDueAtMs === null) {
    if (s.latch === 'untilTeleop') {
      st.set({ latch: 'none', latchCause: null });
      st.log({
        type: 'desk.robot.enable',
        data: { matchKey: s.matchKey ?? '', station: s.station, team: s.team, enabled: false, reason: 'AUTO latch lifted at the transition. The team starts its own TeleOp.' },
      });
    }
    st.set({ transition: { ...st.s.transition, initDueAtMs: now + s.policy.transitionInitDelayMs } });
    s = st.s;
  }

  // The transition INIT (and R7's re-send when a team STOP came before it).
  const tr = s.transition;
  if (period === 'transition' && !tr.initHandled && tr.initDueAtMs !== null && now >= tr.initDueAtMs) {
    let send = sendsTransitionInit(stopStateOf(s), s.policy.noTeleopInitAfterAutoEStop);
    let isResend = false;
    if (send.send && tr.stopCount > 0) {
      const d = decideTeleopInitResend(
        { ...stopStateOf(s), transitionInitSent: false, transitionStopCount: tr.stopCount, teamInitedSinceStop: tr.teamInitedSinceStop },
        s.policy.noTeleopInitAfterAutoEStop,
      );
      send = { send: d.resend !== 'none', reason: d.reason };
      isResend = d.resend !== 'none';
    }
    const refusal = send.send ? initRefusal(s, s.teleopOpMode) : send.reason;
    if (refusal) {
      st.set({ transition: { ...tr, initHandled: true } });
      st.alarm(refusal);
    } else {
      st.set({ transition: { ...tr, initHandled: true, initSent: true, resendSent: isResend || tr.resendSent }, openArenaInitPending: s.teleopOpMode });
      st.push({ a: 'sendInit', name: s.teleopOpMode!, why: isResend ? 'resend' : 'transition' });
    }
    s = st.s;
  }

  // TELEOP cue: RUN under A1.
  if (period === 'teleop' && !s.teleopRunDone) {
    st.set({ teleopRunDone: true });
    const refusal = s.cue ?? runRefusal(s, 'transition', s.teleopOpMode);
    if (refusal) {
      st.set({ cue: refusal });
      st.alarm(s.emergency ? refusal : `${refusal} This robot is on cue control for TeleOp.`);
    } else {
      st.set({ runSentAtMs: now });
      st.push({ a: 'sendRun', name: s.initNotify!.name, why: 'teleop' });
      st.log({ type: 'desk.robot.enable', data: { matchKey: s.matchKey ?? '', station: s.station, team: s.team, enabled: true, reason: 'TELEOP cue: TeleOp START sent.' } });
    }
    s = st.s;
  }

  // R12: 0:00.
  if (period === 'afterMatch' && !s.matchEndDone && !s.aborted) {
    st.set({ matchEndDone: true, period: 'afterMatch' });
    if (!s.silent) st.stop('matchEnd', now);
  }
}

function onTeamStop(st: Step, now: number): void {
  const s = st.s;
  const { teleopCueMs, matchEndMs } = matchMarks(s.match);
  let atMs = s.autoStartMs === null ? null : now - s.autoStartMs;
  if (s.aborted || s.matchEndDone) atMs = Math.max(atMs ?? matchEndMs, matchEndMs);
  const c = classifyTeamStop({
    atMs,
    autoLengthMs: s.match.autoLengthMs,
    teleopCueMs,
    matchEndMs,
    windowMs: s.timing.autoEndWindowMs,
    flag: teamStopFlag(s),
  });
  // The basis is what actually decided the kind: the press flag, or the AUTO timer.
  const basis = c.basis;

  // R1: the STOP goes at once; this station's queue is flushed. In Mode D the
  // laptop's STOP is the team's STOP, so it is sent even after an escalation
  // to silence; only the link refuses it, when nothing it sends would be heard.
  if (s.mode === 'D') st.stop('team', now);
  else {
    st.push({ a: 'flushQueue' });
    const alreadyStopped = s.opMode?.name === STOP_OPMODE;
    st.set({ lastStopAtMs: now, runSentAtMs: null, stopSinceInit: true, awaitingStopNotify: !alreadyStopped || s.awaitingStopNotify });
  }
  st.log({
    type: 'desk.robot.ftc.teamStop',
    data: { matchKey: s.matchKey, station: s.station, team: s.team, period: c.phase, atMs, kind: c.kind, basis },
  });

  if (c.latch === 'untilTeleop') st.latch('untilTeleop', 'teamStopAuto', 'Team STOP in AUTO: latched until the TeleOp transition.');
  else if (c.latch === 'match') st.latch('match', 'teamStopTeleop', 'Team STOP in TeleOp: latched for the rest of the match.');

  if (c.phase === 'transition') {
    const tr = { ...st.s.transition, stopCount: st.s.transition.stopCount + 1, teamInitedSinceStop: false };
    st.set({ transition: tr });
    const d = decideTeleopInitResend(
      { ...stopStateOf(st.s), transitionInitSent: tr.initSent, transitionStopCount: tr.stopCount, teamInitedSinceStop: false },
      st.s.policy.noTeleopInitAfterAutoEStop,
    );
    if (d.resend === 'now') {
      const refusal = initRefusal(st.s, st.s.teleopOpMode);
      if (refusal) st.alarm(refusal);
      else {
        st.set({ transition: { ...tr, resendSent: true }, openArenaInitPending: st.s.teleopOpMode });
        st.push({ a: 'sendInit', name: st.s.teleopOpMode!, why: 'resend' });
      }
    }
  }
}

function onNotify(st: Step, now: number, kind: 'init' | 'run', name: string): void {
  const s = st.s;
  if (name === STOP_OPMODE) {
    const patch: Partial<StationState> = {
      opMode: { name, state: 'stopped' },
      lastStopAtMs: Math.max(s.lastStopAtMs ?? now, now),
      runSentAtMs: null,
      stopSinceInit: true,
      awaitingStopNotify: false,
    };
    if (s.fsStop && s.fsStop.notifiedAtMs === null) {
      patch.fsStop = { ...s.fsStop, notifiedAtMs: now };
      patch.opModeEnded = true;
    }
    st.set(patch);
    return;
  }
  if (kind === 'run') {
    st.set({ opMode: { name, state: 'running' } });
    return;
  }
  if (isSystemOpMode(name)) {
    // Other system OpModes start on INIT with no RUN notify.
    st.set({ opMode: { name, state: 'running' } });
    return;
  }
  const period = periodAt(s, now);
  const fromTeam = s.openArenaInitPending !== name || s.dsInitSinceNotify;
  const transition =
    period === 'transition' && s.transition.stopCount > 0 && fromTeam ? { ...s.transition, teamInitedSinceStop: true } : s.transition;
  st.set({
    opMode: { name, state: 'init' },
    initNotify: { name, atMs: now, period, epoch: s.epoch, fromTeam },
    dsInitSinceNotify: false,
    openArenaInitPending: s.openArenaInitPending === name ? null : s.openArenaInitPending,
    // An INIT notify that overtakes the confirmation of a STOP sent before it does not count as fresh.
    stopSinceInit: s.awaitingStopNotify,
    transition,
  });
}

export type GateRule = 'stopNeverGated' | 'A3systemInit' | 'latch' | 'initDuringPlay' | 'runOutsideWindow' | 'silent' | 'forward';

export interface GateDecision {
  forward: boolean;
  rule: GateRule;
}

/** Decides one Driver Station command. A command whose extra is the stop OpMode is always forwarded. */
export function gateDsCommand(s: StationState, cmd: { name: string; extra: string | null }, now: number): GateDecision {
  if (cmd.extra === STOP_OPMODE) return { forward: true, rule: 'stopNeverGated' };
  const period = periodAt(s, now);
  if (cmd.name === 'CMD_INIT_OP_MODE') {
    if (cmd.extra !== null && isSystemOpMode(cmd.extra)) return { forward: false, rule: 'A3systemInit' };
    if (s.silent) return { forward: false, rule: 'silent' };
    if (s.latch !== 'none') return { forward: false, rule: 'latch' };
    if (s.policy.dropDsInitDuringPlay && (period === 'auto' || period === 'teleop')) return { forward: false, rule: 'initDuringPlay' };
    return { forward: true, rule: 'forward' };
  }
  if (cmd.name === 'CMD_RUN_OP_MODE') {
    if (s.silent) return { forward: false, rule: 'silent' };
    if (s.latch !== 'none') return { forward: false, rule: 'latch' };
    if (period !== 'auto' && period !== 'teleop') return { forward: false, rule: 'runOutsideWindow' };
    const open = period === 'auto' ? 'beforeGo' : 'transition';
    const expected = period === 'auto' ? s.autoOpMode : s.teleopOpMode;
    if (runRefusal(s, open, expected) !== null || cmd.extra !== s.initNotify?.name) return { forward: false, rule: 'runOutsideWindow' };
    return { forward: true, rule: 'forward' };
  }
  return { forward: true, rule: 'forward' };
}

/** The sentence for a gate drop. */
export function gateSays(s: StationState, rule: GateRule): string {
  switch (rule) {
    case 'A3systemInit':
      return 'Dropped: a system OpMode INIT never reaches the robot.';
    case 'latch':
      return `Dropped: ${latchSays(s)}`;
    case 'initDuringPlay':
      return 'Dropped: no INIT during true AUTO or TeleOp.';
    case 'runOutsideWindow':
      return 'Dropped: START goes only at GO or the TELEOP cue, after a fresh INIT.';
    case 'silent':
      return 'Dropped: OpenArena is silent toward this robot.';
    default:
      return 'Forwarded.';
  }
}

/** Driver Station gamepad packets are dropped while any latch holds. */
export function gateDsGamepad(s: StationState): GateDecision {
  if (s.silent) return { forward: false, rule: 'silent' };
  return s.latch === 'none' ? { forward: true, rule: 'forward' } : { forward: false, rule: 'latch' };
}

/** The station's own "says why" line (the link adds its own lines in front). Never empty. */
export function stationSays(s: StationState, now: number): string {
  if (s.silent) return 'OpenArena went silent toward this robot after it did not confirm STOP. Call for the team\'s STOP and a staff power cut.';
  if (s.emergency) return EMERGENCY_SAYS;
  if (s.latch !== 'none' || s.disabledThisMatch || s.latchedForMatch) return latchSays(s);
  if (!s.loaded) return 'No match is loaded for this robot.';
  if (s.linkHeld && !s.matchEndDone) return HELD_SAYS[s.linkHeld];
  if (s.cue) return `On cue control: ${s.cue}`;
  const period = periodAt(s, now);
  if (period === 'beforeGo') {
    if (!s.onField) return 'Waiting for this match\'s on-field tap.';
    if (s.robotState !== RobotState.Running) return robotNotReady(s.robotState);
    const r = runRefusal(s, 'beforeGo', s.autoOpMode);
    return r ?? `Ready for GO: INIT of ${s.initNotify!.name} seen.`;
  }
  if (period === 'afterMatch') return 'The match is over. The field lead starts a new match.';
  if (s.opMode) return `${s.opMode.name}: ${s.opMode.state === 'init' ? 'INIT' : s.opMode.state === 'running' ? 'RUNNING' : 'STOPPED'}.`;
  return 'Waiting for the robot to report its OpMode.';
}
