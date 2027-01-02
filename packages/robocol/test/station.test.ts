/**
 * The stop state machine as a pure reducer: every decided rule (R1 to R12,
 * A1 to A6) at its exact boundaries, with no network in the way.
 */
import { describe, expect, it } from 'vitest';
import {
  STOP_OPMODE,
  createStation,
  gateDsCommand,
  gateDsGamepad,
  reduceStation,
  newMatchRefusal,
  stationSays,
  type StationAction,
  type StationConfig,
  type StationEvent,
  type StationState,
} from '../src/index.js';

const GO = 1000;

class Bench {
  s: StationState;
  actions: StationAction[] = [];
  constructor(cfg: Partial<StationConfig> = {}) {
    this.s = createStation({ station: 'S1', team: '1001', mode: 'R', ...cfg });
  }
  /** When true, a cooperating robot acks and confirms every command at once. */
  robot = true;
  ev(e: StationEvent): StationAction[] {
    const r = reduceStation(this.s, e);
    this.s = r.state;
    this.actions.push(...r.actions);
    if (this.robot && 'now' in e) {
      for (const a of r.actions) {
        if (a.a === 'sendStop') {
          this.ev({ t: 'stopAcked', now: e.now });
          this.ev({ t: 'rcNotify', now: e.now, kind: 'init', name: STOP_OPMODE });
        }
        if (a.a === 'sendInit') this.ev({ t: 'rcNotify', now: e.now, kind: 'init', name: a.name });
        if (a.a === 'sendRun') this.ev({ t: 'rcNotify', now: e.now, kind: 'run', name: a.name });
      }
    }
    return r.actions;
  }
  /** Loaded, linked, RUNNING, tapped, INIT of the AUTO notified, and GO at 1000 ms. */
  started(opts: { teleop?: string | null; go?: boolean } = {}): this {
    this.ev({ t: 'newMatch', now: 0, matchKey: 'Q1', teleopOpMode: opts.teleop === undefined ? 'Drive Main' : opts.teleop });
    this.ev({ t: 'link', now: 0, ready: true });
    this.ev({ t: 'robotState', now: 0, state: 2 });
    this.ev({ t: 'onFieldTap', now: 0 });
    this.ev({ t: 'rcNotify', now: 10, kind: 'init', name: 'Auto Near' });
    if (opts.go !== false) {
      this.ev({ t: 'go', now: GO });
      this.ev({ t: 'rcNotify', now: GO + 5, kind: 'run', name: 'Auto Near' });
    }
    return this;
  }
  /** Ticks every ms from the last time to `t` (ms after GO). */
  tickTo(t: number, from = this.lastTick): StationAction[] {
    const out: StationAction[] = [];
    for (let now = from + 1; now <= GO + t; now += 1) out.push(...this.ev({ t: 'tick', now }));
    this.lastTick = GO + t;
    return out;
  }
  lastTick = GO;
  teamStopAt(t: number): StationAction[] {
    this.tickTo(t);
    return this.ev({ t: 'teamStop', now: GO + t });
  }
  logs(type: string) {
    return this.actions.filter((a): a is Extract<StationAction, { a: 'log' }> => a.a === 'log' && a.event.type === type).map((a) => a.event.data as unknown as Record<string, unknown>);
  }
}

const sends = (actions: StationAction[], a: StationAction['a']) => actions.filter((x) => x.a === a);

describe('B15: team STOP classification at the AUTO-end window boundaries (Mode R, timer basis)', () => {
  const cases: Array<[number, string, string, string]> = [
    [0, 'eStop', 'auto', 'untilTeleop'],
    [10_000, 'eStop', 'auto', 'untilTeleop'],
    [28_999, 'eStop', 'auto', 'untilTeleop'],
    [29_000, 'autoEnd', 'autoEndWindow', 'none'],
    [30_000, 'autoEnd', 'autoEndWindow', 'none'],
    [31_000, 'autoEnd', 'autoEndWindow', 'none'],
    [31_001, 'noLatch', 'transition', 'none'],
    [37_999, 'noLatch', 'transition', 'none'],
    [38_000, 'eStop', 'teleop', 'match'],
    [157_999, 'eStop', 'teleop', 'match'],
    [158_000, 'noLatch', 'afterMatch', 'none'],
  ];
  for (const [t, kind, period, latch] of cases) {
    it(`a STOP at ${t / 1000} s is ${kind} in ${period}, latch ${latch}`, () => {
      const b = new Bench().started();
      b.teamStopAt(t);
      const log = b.logs('desk.robot.ftc.teamStop').at(-1)!;
      expect(log).toMatchObject({ kind, period, atMs: t, basis: 'timer', station: 'S1', team: '1001', matchKey: 'Q1' });
      // The latch here is the one this STOP set (a transition later lifts an AUTO latch).
      const expectLatch = latch === 'untilTeleop' && t >= 31_001 ? 'none' : latch;
      expect(b.s.latch).toBe(expectLatch);
    });
  }

  it('a STOP before GO sets no latch (R6)', () => {
    const b = new Bench().started({ go: false });
    b.ev({ t: 'teamStop', now: 500 });
    expect(b.logs('desk.robot.ftc.teamStop').at(-1)).toMatchObject({ kind: 'noLatch', period: 'beforeGo', atMs: null });
    expect(b.s.latch).toBe('none');
  });

  it('Mode D, by the PROPOSED default, treats the window as the normal AUTO end and logs the timer basis that decided it', () => {
    const b = new Bench({ mode: 'D' }).started();
    b.teamStopAt(29_500);
    expect(b.logs('desk.robot.ftc.teamStop').at(-1)).toMatchObject({ kind: 'autoEnd', basis: 'timer' });
    expect(b.s.latch).toBe('none');
  });

  it('Mode D with the press flag overriding the window treats 29.5 s as an AUTO E-STOP', () => {
    const b = new Bench({ mode: 'D', policy: { modeDWindowIsAutoEnd: false } }).started();
    b.teamStopAt(29_500);
    expect(b.logs('desk.robot.ftc.teamStop').at(-1)).toMatchObject({ kind: 'eStop', basis: 'flag', period: 'auto' });
    expect(b.s.latch).toBe('untilTeleop');
  });
});

describe('R1: every team STOP goes at once and flushes the queue', () => {
  it('Mode D sends STOP at once in every period', () => {
    for (const t of [-500, 5000, 30_000, 33_000, 60_000, 200_000]) {
      const b = new Bench({ mode: 'D' }).started({ go: t >= 0 });
      const actions = t >= 0 ? b.teamStopAt(t) : b.ev({ t: 'teamStop', now: GO + t });
      expect(actions[0]).toEqual({ a: 'flushQueue' });
      expect(actions[1]).toEqual({ a: 'sendStop', origin: 'team' });
    }
  });

  it('Mode R flushes the relay queue (the relay forwarded the STOP itself)', () => {
    const b = new Bench().started();
    const actions = b.teamStopAt(5000);
    expect(actions[0]).toEqual({ a: 'flushQueue' });
    expect(sends(actions, 'sendStop')).toHaveLength(0);
  });

  it('the gate forwards a STOP whatever the latch, period, or silence (never gated)', () => {
    const b = new Bench().started();
    b.ev({ t: 'stopAll', now: GO + 2000, byRole: 'fieldLead' });
    b.s = { ...b.s, silent: true };
    for (const name of ['CMD_INIT_OP_MODE', 'CMD_RUN_OP_MODE']) {
      expect(gateDsCommand(b.s, { name, extra: STOP_OPMODE }, GO + 3000)).toEqual({ forward: true, rule: 'stopNeverGated' });
    }
  });
});

describe('R2 and R4: period latches', () => {
  it('R2: a team STOP in AUTO latches until the transition, then lifts; no OpenArena TeleOp INIT (PROPOSED)', () => {
    const b = new Bench().started();
    b.teamStopAt(10_000);
    expect(b.s.latch).toBe('untilTeleop');
    expect(gateDsCommand(b.s, { name: 'CMD_INIT_OP_MODE', extra: 'Drive Main' }, GO + 20_000).forward).toBe(false);
    expect(gateDsCommand(b.s, { name: 'CMD_RUN_OP_MODE', extra: 'Auto Near' }, GO + 20_000).forward).toBe(false);
    expect(gateDsGamepad(b.s).forward).toBe(false);
    const actions = b.tickTo(33_000);
    expect(b.s.latch).toBe('none');
    expect(sends(actions, 'sendInit')).toHaveLength(0);
    expect(b.actions.some((a) => a.a === 'alarm' && a.says.includes('starts its own TELEOP'))).toBe(true);
    expect(gateDsCommand(b.s, { name: 'CMD_INIT_OP_MODE', extra: 'Drive Main' }, GO + 33_000).forward).toBe(true);
    expect(gateDsGamepad(b.s).forward).toBe(true);
  });

  it('R4: a team STOP in TeleOp latches for the match; no RUN, INIT, or gamepad until a new match', () => {
    const b = new Bench().started();
    b.tickTo(31_002);
    b.ev({ t: 'rcNotify', now: GO + 31_100, kind: 'init', name: 'Drive Main' });
    b.tickTo(38_000);
    expect(sends(b.actions, 'sendRun').map((a) => (a as { name: string }).name)).toEqual(['Auto Near', 'Drive Main']);
    b.teamStopAt(60_000);
    expect(b.s.latch).toBe('match');
    expect(b.s.latchedForMatch).toBe(true);
    for (const t of [61_000, 120_000, 170_000]) {
      expect(gateDsCommand(b.s, { name: 'CMD_INIT_OP_MODE', extra: 'Drive Main' }, GO + t).forward).toBe(false);
      expect(gateDsCommand(b.s, { name: 'CMD_RUN_OP_MODE', extra: 'Drive Main' }, GO + t).forward).toBe(false);
    }
    expect(gateDsGamepad(b.s).forward).toBe(false);
    expect(stationSays(b.s, GO + 61_000)).toBe('Latched until a new match: team STOP in TeleOp.');
    // Loading the next match waits for the robot to confirm the team's STOP.
    b.ev({ t: 'newMatch', now: GO + 61_000, matchKey: 'Q2' });
    expect(b.s.matchKey).toBe('Q1');
    expect(b.s.lastAlarm).toMatch(/has not confirmed its STOP/);
    b.ev({ t: 'rcNotify', now: GO + 61_050, kind: 'init', name: STOP_OPMODE });
    b.ev({ t: 'newMatch', now: GO + 200_000, matchKey: 'Q2' });
    expect(b.s.latch).toBe('none');
  });

  it('latches only escalate: an AUTO latch then Stop All is a match latch that the transition does not lift', () => {
    const b = new Bench().started();
    b.teamStopAt(5000);
    b.ev({ t: 'stopAll', now: GO + 6000, byRole: 'fieldLead' });
    b.tickTo(40_000);
    expect(b.s.latch).toBe('match');
    expect(sends(b.actions, 'sendInit')).toHaveLength(0);
  });
});

describe('R5 and R7: transition STOP and the TeleOp INIT re-send', () => {
  it('STOP after the transition INIT: no latch, one INIT at once (R7 now)', () => {
    const b = new Bench().started();
    const atTransition = b.tickTo(31_001);
    expect(sends(atTransition, 'sendInit')).toEqual([{ a: 'sendInit', name: 'Drive Main', why: 'transition' }]);
    const actions = b.teamStopAt(33_000);
    expect(b.s.latch).toBe('none');
    expect(b.logs('desk.robot.ftc.teamStop').at(-1)).toMatchObject({ kind: 'noLatch', period: 'transition' });
    expect(sends(actions, 'sendInit')).toEqual([{ a: 'sendInit', name: 'Drive Main', why: 'resend' }]);
    expect(sends(b.tickTo(37_999), 'sendInit')).toHaveLength(0);
  });

  it('STOP before the transition INIT: the transition INIT is the re-send, and nothing extra goes', () => {
    const b = new Bench({ policy: { transitionInitDelayMs: 3000 } }).started();
    b.tickTo(31_500);
    const atStop = b.teamStopAt(32_000);
    expect(sends(atStop, 'sendInit')).toHaveLength(0);
    const later = b.tickTo(37_999);
    expect(sends(later, 'sendInit')).toEqual([{ a: 'sendInit', name: 'Drive Main', why: 'resend' }]);
  });

  it('R7a: a second team STOP in the same transition gets no further INIT', () => {
    const b = new Bench().started();
    b.tickTo(31_001);
    expect(sends(b.teamStopAt(32_000), 'sendInit')).toHaveLength(1);
    expect(sends(b.teamStopAt(33_000), 'sendInit')).toHaveLength(0);
    expect(sends(b.tickTo(37_999), 'sendInit')).toHaveLength(0);
  });

  it('R7b: the team INITed after the STOP and before the re-send moment, so the re-send is skipped', () => {
    const b = new Bench({ policy: { transitionInitDelayMs: 3000 } }).started();
    b.tickTo(31_500);
    b.teamStopAt(32_000);
    b.ev({ t: 'dsInitForwarded', now: GO + 32_100, name: 'Drive Slow' });
    b.ev({ t: 'rcNotify', now: GO + 32_200, kind: 'init', name: 'Drive Slow' });
    expect(sends(b.tickTo(37_999), 'sendInit')).toHaveLength(0);
    // At the cue the INIT does not match the TeleOp, so the station drops to cue control.
    const cue = b.tickTo(38_000);
    expect(sends(cue, 'sendRun')).toHaveLength(0);
    expect(b.s.cue).toMatch(/reports INIT of Drive Slow, not Drive Main/);
  });

  it('never re-sends to a station disabled this match or latched for the match', () => {
    const disabled = new Bench().started();
    disabled.tickTo(31_001);
    disabled.ev({ t: 'disable', now: GO + 31_500, byRole: 'fieldLead' });
    expect(sends(disabled.teamStopAt(32_000), 'sendInit')).toHaveLength(0);

    const autoLatched = new Bench().started();
    autoLatched.teamStopAt(5000);
    autoLatched.tickTo(31_001);
    expect(sends(autoLatched.teamStopAt(32_000), 'sendInit')).toHaveLength(0);
  });

  it('the TELEOP RUN still goes at the cue under the exact-name rule after a re-send', () => {
    const b = new Bench().started();
    b.tickTo(31_001);
    b.ev({ t: 'rcNotify', now: GO + 31_050, kind: 'init', name: 'Drive Main' });
    b.teamStopAt(33_000);
    b.ev({ t: 'rcNotify', now: GO + 33_020, kind: 'init', name: STOP_OPMODE });
    b.ev({ t: 'rcNotify', now: GO + 33_100, kind: 'init', name: 'Drive Main' });
    expect(sends(b.tickTo(38_000), 'sendRun')).toEqual([{ a: 'sendRun', name: 'Drive Main', why: 'teleop' }]);
  });
});

describe('R8 to R12: OpenArena stops', () => {
  it('R8 Stop All: flush, STOP, match latch, aborted', () => {
    const b = new Bench().started();
    const actions = b.ev({ t: 'stopAll', now: GO + 5000, byRole: 'fieldLead' });
    expect(actions.slice(0, 2)).toEqual([{ a: 'flushQueue' }, { a: 'sendStop', origin: 'stopAll' }]);
    expect(b.s).toMatchObject({ latch: 'match', latchCause: 'stopAll', disabledThisMatch: true, aborted: true, period: 'afterMatch' });
    expect(b.logs('desk.robot.enable').at(-1)).toMatchObject({ enabled: false, reason: 'Stop All by fieldLead.' });
  });

  it('R9 disable: one station, for the match; GO, INIT, and RUN all refused afterward (A5)', () => {
    const b = new Bench().started({ go: false });
    b.ev({ t: 'disable', now: 500, byRole: 'official' });
    const go = b.ev({ t: 'go', now: GO });
    expect(sends(go, 'sendRun')).toHaveLength(0);
    expect(b.s.cue).toMatch(/disabled by the field lead or operator/);
    expect(b.ev({ t: 'openArenaInit', now: GO + 1, name: 'Auto Near' }).some((a) => a.a === 'sendInit')).toBe(false);
  });

  it('R10: no ack within 500 ms escalates to silence with a match latch', () => {
    const b = new Bench().started();
    b.robot = false;
    b.ev({ t: 'disable', now: GO + 5000, byRole: 'fieldLead' });
    expect(sends(b.tickTo(5499), 'goSilent')).toHaveLength(0);
    const at500 = b.tickTo(5500);
    expect(sends(at500, 'goSilent')).toHaveLength(1);
    expect(b.s).toMatchObject({ silent: true, latch: 'match' });
  });

  it('R10: acked but no stop notify within 1500 ms escalates; a notify at 1499 ms does not', () => {
    const late = new Bench().started();
    late.robot = false;
    late.ev({ t: 'disable', now: GO + 5000, byRole: 'fieldLead' });
    late.ev({ t: 'stopAcked', now: GO + 5010 });
    late.tickTo(6499);
    late.ev({ t: 'rcNotify', now: GO + 6499, kind: 'init', name: STOP_OPMODE });
    late.tickTo(8000);
    expect(late.s.silent).toBe(false);

    const never = new Bench().started();
    never.robot = false;
    never.ev({ t: 'disable', now: GO + 5000, byRole: 'fieldLead' });
    never.ev({ t: 'stopAcked', now: GO + 5010 });
    expect(sends(never.tickTo(6499), 'goSilent')).toHaveLength(0);
    expect(sends(never.tickTo(6500), 'goSilent')).toHaveLength(1);
  });

  it('R11 and R12: STOP at 30.0 s when running and at 0:00', () => {
    const b = new Bench().started();
    b.robot = false;
    expect(sends(b.tickTo(29_999), 'sendStop')).toHaveLength(0);
    expect(sends(b.tickTo(30_000), 'sendStop')).toEqual([{ a: 'sendStop', origin: 'scheduledAutoEnd' }]);
    b.ev({ t: 'stopAcked', now: GO + 30_002 });
    b.ev({ t: 'rcNotify', now: GO + 30_010, kind: 'init', name: STOP_OPMODE });
    expect(sends(b.tickTo(157_999), 'sendStop')).toHaveLength(0);
    expect(sends(b.tickTo(158_000), 'sendStop')).toEqual([{ a: 'sendStop', origin: 'matchEnd' }]);
  });
});

describe('A1, A2, A3, A6', () => {
  it('A1: no RUN without the on-field tap', () => {
    const b = new Bench();
    b.ev({ t: 'newMatch', now: 0, matchKey: 'Q1' });
    b.ev({ t: 'link', now: 0, ready: true });
    b.ev({ t: 'robotState', now: 0, state: 2 });
    b.ev({ t: 'rcNotify', now: 10, kind: 'init', name: 'Auto Near' });
    expect(sends(b.ev({ t: 'go', now: GO }), 'sendRun')).toHaveLength(0);
    expect(b.s.cue).toMatch(/no on-field tap/);
  });

  it('A1: an INIT seen in an earlier match does not count', () => {
    const b = new Bench().started({ go: false });
    b.ev({ t: 'newMatch', now: 20, matchKey: 'Q2' });
    b.ev({ t: 'onFieldTap', now: 21 });
    expect(sends(b.ev({ t: 'go', now: GO }), 'sendRun')).toHaveLength(0);
    expect(b.s.cue).toMatch(/no INIT seen from the robot this match/);
  });

  it('A1 (B8c): a team INIT in flight at GO blocks the RUN', () => {
    const b = new Bench().started({ go: false });
    b.ev({ t: 'dsInitForwarded', now: 900, name: 'Auto Far' });
    expect(sends(b.ev({ t: 'go', now: GO }), 'sendRun')).toHaveLength(0);
    expect(b.s.cue).toMatch(/another INIT/);
  });

  it('A1: the AUTO named by the operator must match', () => {
    const b = new Bench();
    b.ev({ t: 'newMatch', now: 0, matchKey: 'Q1', autoOpMode: 'Auto Far' });
    b.ev({ t: 'link', now: 0, ready: true });
    b.ev({ t: 'robotState', now: 0, state: 2 });
    b.ev({ t: 'onFieldTap', now: 0 });
    b.ev({ t: 'rcNotify', now: 10, kind: 'init', name: 'Auto Near' });
    expect(sends(b.ev({ t: 'go', now: GO }), 'sendRun')).toHaveLength(0);
    expect(b.s.cue).toMatch(/Auto Near, not Auto Far/);
  });

  it('A2: after a STOP before GO, no RUN until a fresh INIT', () => {
    const stale = new Bench().started({ go: false });
    stale.ev({ t: 'teamStop', now: 500 });
    expect(sends(stale.ev({ t: 'go', now: GO }), 'sendRun')).toHaveLength(0);

    const fresh = new Bench().started({ go: false });
    fresh.ev({ t: 'teamStop', now: 500 });
    fresh.ev({ t: 'rcNotify', now: 520, kind: 'init', name: STOP_OPMODE });
    fresh.ev({ t: 'rcNotify', now: 700, kind: 'init', name: 'Auto Near' });
    expect(sends(fresh.ev({ t: 'go', now: GO }), 'sendRun')).toHaveLength(1);
  });

  it('A3: a Driver Station INIT of a system OpMode is dropped in every period', () => {
    const b = new Bench().started();
    for (const t of [-500, 5000, 30_000, 33_000, 60_000, 170_000]) {
      expect(gateDsCommand(b.s, { name: 'CMD_INIT_OP_MODE', extra: '$Manual$Control$' }, GO + t)).toEqual({ forward: false, rule: 'A3systemInit' });
    }
  });

  it('PROPOSED: a team INIT is dropped during true AUTO and TeleOp, and forwarded before GO, in the transition, and after', () => {
    const b = new Bench().started();
    const at = (t: number) => gateDsCommand(b.s, { name: 'CMD_INIT_OP_MODE', extra: 'Drive Main' }, GO + t).rule;
    expect(at(5000)).toBe('initDuringPlay');
    expect(at(33_000)).toBe('forward');
    expect(at(60_000)).toBe('initDuringPlay');
    expect(at(170_000)).toBe('forward');
  });

  it('A6: no RUN unless the Robot Controller reports RUNNING', () => {
    const b = new Bench().started({ go: false });
    b.ev({ t: 'robotState', now: 50, state: 4 });
    expect(sends(b.ev({ t: 'go', now: GO }), 'sendRun')).toHaveLength(0);
    expect(b.s.cue).toBe('Robot not ready: the Robot Controller reports EMERGENCY_STOP.');
  });

  it('a team START is forwarded only at GO or in TeleOp, after a fresh matching INIT', () => {
    const b = new Bench().started({ go: false });
    expect(gateDsCommand(b.s, { name: 'CMD_RUN_OP_MODE', extra: 'Auto Near' }, 900).rule).toBe('runOutsideWindow');
    b.ev({ t: 'go', now: GO });
    // After OpenArena's RUN the robot is running, so a second START is not needed.
    b.ev({ t: 'rcNotify', now: GO + 5, kind: 'run', name: 'Auto Near' });
    expect(gateDsCommand(b.s, { name: 'CMD_RUN_OP_MODE', extra: 'Auto Near' }, GO + 10).forward).toBe(false);
  });
});

describe('says-why lines are never empty', () => {
  it('covers every state a tile can be in', () => {
    const b = new Bench();
    expect(stationSays(b.s, 0)).toBe('No match is loaded for this robot.');
    b.ev({ t: 'newMatch', now: 0, matchKey: 'Q1' });
    expect(stationSays(b.s, 0)).toBe('Waiting for this match\'s on-field tap.');
    b.ev({ t: 'onFieldTap', now: 0 });
    expect(stationSays(b.s, 0)).toBe('Robot not ready: the Robot Controller reports nothing yet.');
    b.ev({ t: 'robotState', now: 0, state: 2 });
    b.ev({ t: 'link', now: 0, ready: true });
    expect(stationSays(b.s, 0)).toBe('Blocked from GO: no INIT seen from the robot this match.');
    b.ev({ t: 'rcNotify', now: 10, kind: 'init', name: 'Auto Near' });
    expect(stationSays(b.s, 20)).toBe('Ready for GO: INIT of Auto Near seen.');
  });
});

describe('the emergency banner in a match', () => {
  it.each([1, 5_000, 30_500, 38_500, 157_000])('raised %i ms after GO, one STOP goes out at once, and nothing starts until a new match', (at) => {
    const b = new Bench().started();
    b.tickTo(at);
    const now = GO + at;
    expect(b.ev({ t: 'emergency', now }).map((a) => a.a).slice(0, 2)).toEqual(['flushQueue', 'sendStop']);
    expect(b.s).toMatchObject({ latch: 'match', aborted: true, stopReceived: true, opModeEnded: true });
    b.actions = [];
    b.ev({ t: 'emergency', now: now + 10 });
    b.tickTo(at + 130_000);
    for (const a of ['sendStop', 'sendInit', 'sendRun'] as const) expect(sends(b.actions, a), a).toEqual([]);
    expect(stationSays(b.s, now)).toMatch(/so OpenArena stopped this robot/);
    b.ev({ t: 'newMatch', now: now + 140_000, matchKey: 'Q2' });
    expect(b.s).toMatchObject({ matchKey: 'Q2', emergency: false, latch: 'none', onField: false });
  });

  it('before GO, stops an OpMode in INIT once, and only a new match starts anything', () => {
    const b = new Bench().started({ go: false });
    b.ev({ t: 'emergency', now: 100 });
    b.ev({ t: 'emergency', now: 110 });
    expect(sends(b.actions, 'sendStop')).toHaveLength(1);
    expect(b.s).toMatchObject({ latch: 'match', aborted: true, emergency: true });
    b.ev({ t: 'openArenaInit', now: 200, name: 'Auto Near' });
    b.ev({ t: 'go', now: GO });
    b.tickTo(170_000);
    for (const a of ['sendInit', 'sendRun'] as const) expect(sends(b.actions, a), a).toEqual([]);
  });

  it('stops an INIT that is on its way, and one that the robot reports late', () => {
    const b = new Bench().started({ go: false });
    b.ev({ t: 'stopAll', now: 20, byRole: 'desk' });
    b.ev({ t: 'newMatch', now: 30, matchKey: 'Q2' });
    b.ev({ t: 'onFieldTap', now: 30 });
    b.ev({ t: 'rcNotify', now: 40, kind: 'init', name: 'Auto Near' });
    b.ev({ t: 'rcNotify', now: 41, kind: 'init', name: STOP_OPMODE });
    b.robot = false;
    b.ev({ t: 'openArenaInit', now: 50, name: 'Auto Near' });
    expect(sends(b.actions, 'sendInit')).toHaveLength(1);
    b.actions = [];
    b.ev({ t: 'emergency', now: 55 });
    b.ev({ t: 'emergency', now: 65 });
    expect(sends(b.actions, 'sendStop')).toHaveLength(1);
    expect(b.s).toMatchObject({ matchKey: 'Q2', latch: 'match', aborted: true });
    b.ev({ t: 'stopAcked', now: 70 });
    b.ev({ t: 'rcNotify', now: 75, kind: 'init', name: STOP_OPMODE });
    b.ev({ t: 'rcNotify', now: 80, kind: 'init', name: 'Auto Near' });
    b.ev({ t: 'emergency', now: 85 });
    expect(sends(b.actions, 'sendStop')).toHaveLength(2);
  });

  it('in a second match, cleared before the robot reports the INIT: a GO starts nothing', () => {
    const b = new Bench().started({ go: false });
    b.ev({ t: 'stopAll', now: 20, byRole: 'desk' });
    b.ev({ t: 'newMatch', now: 30, matchKey: 'Q2' });
    b.ev({ t: 'onFieldTap', now: 30 });
    b.robot = false;
    b.ev({ t: 'openArenaInit', now: 50, name: 'Auto Near' });
    b.actions = [];
    b.ev({ t: 'emergency', now: 55 });
    b.ev({ t: 'rcNotify', now: 60, kind: 'init', name: 'Auto Near' });
    b.ev({ t: 'stopAcked', now: 62 });
    b.ev({ t: 'rcNotify', now: 65, kind: 'init', name: STOP_OPMODE });
    b.ev({ t: 'go', now: GO });
    b.tickTo(170_000);
    expect(sends(b.actions, 'sendStop')).toHaveLength(1);
    for (const a of ['sendInit', 'sendRun'] as const) expect(sends(b.actions, a), a).toEqual([]);
  });

  it('with nothing on the robot sends nothing, and only a tap from after the banner counts', () => {
    const b = new Bench();
    b.ev({ t: 'rcNotify', now: 0, kind: 'init', name: STOP_OPMODE });
    b.ev({ t: 'newMatch', now: 0, matchKey: 'Q1' });
    b.ev({ t: 'link', now: 0, ready: true });
    b.ev({ t: 'robotState', now: 0, state: 2 });
    b.ev({ t: 'onFieldTap', now: 5 });
    b.ev({ t: 'emergency', now: 10 });
    expect(sends(b.actions, 'sendStop')).toEqual([]);
    expect(b.s).toMatchObject({ latch: 'none', onField: false });
    // The banner is cleared. An INIT with the old tap does not go out.
    b.ev({ t: 'openArenaInit', now: 20, name: 'Auto Near' });
    expect(sends(b.actions, 'sendInit')).toEqual([]);
    b.ev({ t: 'onFieldTap', now: 30 });
    b.ev({ t: 'openArenaInit', now: 40, name: 'Auto Near' });
    b.ev({ t: 'go', now: GO });
    expect(sends(b.actions, 'sendRun')).toHaveLength(1);
  });

  it('stops and latches a robot that answers and never said what is on it', () => {
    const b = new Bench();
    b.ev({ t: 'newMatch', now: 0, matchKey: 'Q1' });
    b.ev({ t: 'link', now: 0, ready: true });
    b.ev({ t: 'emergency', now: 10 });
    expect(sends(b.actions, 'sendStop')).toHaveLength(1);
    expect(b.s).toMatchObject({ latch: 'match', aborted: true });
  });

  it('after 0:00 keeps the first deadline of a STOP that is not confirmed', () => {
    const b = new Bench().started();
    b.tickTo(157_000);
    b.robot = false;
    b.tickTo(158_100);
    const at = b.s.fsStop!.firstSentAtMs;
    b.actions = [];
    for (let t = 158_110; t < 158_300; t += 10) b.ev({ t: 'emergency', now: GO + t });
    expect(sends(b.actions, 'sendStop')).toEqual([]);
    expect(b.s.fsStop!.firstSentAtMs).toBe(at);
  });

  it('goes silent toward a robot that does not answer, and never starts it again', () => {
    const b = new Bench().started();
    b.robot = false;
    b.tickTo(45_000);
    b.ev({ t: 'emergency', now: GO + 45_000 });
    b.tickTo(45_600);
    expect(b.s).toMatchObject({ silent: true, latch: 'match' });
    b.actions = [];
    b.ev({ t: 'emergency', now: GO + 45_610 });
    b.ev({ t: 'link', now: GO + 46_000, ready: true });
    b.tickTo(170_000);
    for (const a of ['sendInit', 'sendRun'] as const) expect(sends(b.actions, a), a).toEqual([]);
  });
});

describe('a new match soon after a stop', () => {
  it('waits for the robot to confirm the STOP, so its alarm is never lost', () => {
    const b = new Bench().started();
    b.robot = false;
    b.ev({ t: 'stopAll', now: GO + 100, byRole: 'desk' });
    expect(newMatchRefusal(b.s)).toMatch(/not confirmed its STOP/);
    b.tickTo(2_000);
    expect(b.s.silent).toBe(true);
    expect(newMatchRefusal(b.s)).toBeNull();
  });
});


describe('a STOP right after an INIT was sent', () => {
  it('does not say that the OpMode ended before the robot says so', () => {
    const b = new Bench();
    b.ev({ t: 'newMatch', now: 0, matchKey: 'Q1' });
    b.ev({ t: 'link', now: 0, ready: true });
    b.ev({ t: 'robotState', now: 0, state: 2 });
    b.ev({ t: 'onFieldTap', now: 0 });
    b.ev({ t: 'rcNotify', now: 5, kind: 'init', name: STOP_OPMODE });
    b.robot = false;
    b.ev({ t: 'openArenaInit', now: 10, name: 'Auto Near' });
    expect(sends(b.actions, 'sendInit')).toHaveLength(1);
    b.ev({ t: 'stopAll', now: 20, byRole: 'desk' });
    expect(b.s).toMatchObject({ stopReceived: false, opModeEnded: false });
    b.ev({ t: 'stopAcked', now: 30 });
    b.ev({ t: 'rcNotify', now: 40, kind: 'init', name: STOP_OPMODE });
    expect(b.s).toMatchObject({ stopReceived: true, opModeEnded: true });
  });
});
