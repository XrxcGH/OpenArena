/**
 * Mode D end to end against the fake Robot Controller: every stop rule and
 * timing, measured on the simulated wire and the simulated robot.
 */
import { describe, expect, it } from 'vitest';
import { Cmd, ModeDWorld, STOP_OPMODE, dropFirstCommands, jitter, type WireRecord } from '../src/index.js';

const FS = '192.168.43.5';
const isCmd = (r: WireRecord, name: string, extra?: string) => r.msg?.kind === 'command' && !r.msg.ack && r.msg.name === name && (extra === undefined || r.msg.extra === extra);
const ts = (r: WireRecord) => (r.msg as { timestampNs: bigint }).timestampNs;

describe('B4: a full match under Mode D', () => {
  it('GO, the 30 s AUTO end, the transition INIT from autoTransition, the TELEOP RUN, and 0:00', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.until(() => w.rc.active.state === 'running');
    expect(w.rc.active.name).toBe('Auto Near');
    w.runToMatchTime(29_990);
    expect(w.rc.actuatorsLive).toBe(true);
    w.runToMatchTime(30_100);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    const stopAt = w.rc.timeline.find((x) => x.opMode === STOP_OPMODE && x.at > w.ds.runner.state.autoStartMs!)!.at;
    expect(stopAt - w.ds.runner.state.autoStartMs!).toBeGreaterThanOrEqual(30_000);
    expect(stopAt - w.ds.runner.state.autoStartMs!).toBeLessThan(30_020);
    w.runToMatchTime(31_100);
    expect(w.rc.active).toEqual({ name: 'Drive Main', state: 'init' });
    // No live interval in the transition before the TeleOp INIT.
    const start = w.ds.runner.state.autoStartMs!;
    const liveInTransition = w.rc.liveStarts().filter((t) => t > start + 30_000 && t < start + 31_000);
    expect(liveInTransition).toEqual([]);
    w.runToMatchTime(38_100);
    expect(w.rc.active).toEqual({ name: 'Drive Main', state: 'running' });
    w.runToMatchTime(158_100);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.ds.runner.state.silent).toBe(false);
    const cmds = w.log.ofType('desk.robot.ftc.command').map((e) => `${e.data.command}:${e.data.opModeName}:${e.data.why}`);
    expect(cmds).toEqual([
      'init:Auto Near:auto',
      'run:Auto Near:go',
      `stop:${STOP_OPMODE}:scheduledAutoEnd`,
      'init:Drive Main:transition',
      'run:Drive Main:teleop',
      `stop:${STOP_OPMODE}:matchEnd`,
    ]);
    for (const e of w.log.ofType('desk.robot.ftc.command')) {
      expect(e.data.acked).toBe(true);
      expect(e.data.notifyMs).not.toBeNull();
      expect(e.data.notifyMs!).toBeLessThan(200);
    }
  });
});

describe('team STOP rules in Mode D (the laptop STOP is the team STOP)', () => {
  it('R2: STOP at 10 s stops the robot, latches AUTO, sends no OpenArena TeleOp INIT; the team INITs its own TeleOp', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(10_000);
    w.ds.teamStop();
    w.run(100);
    expect(w.rc.actuatorsLive).toBe(false);
    expect(w.ds.runner.state.latch).toBe('untilTeleop');
    // INIT before the transition is dropped.
    w.ds.teamInit('Drive Main');
    w.runToMatchTime(31_500);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.ds.runner.state.latch).toBe('none');
    expect(w.log.ofType('desk.robot.ftc.command').some((e) => e.data.why === 'transition')).toBe(false);
    w.ds.teamInit('Drive Main');
    w.run(100);
    expect(w.rc.active).toEqual({ name: 'Drive Main', state: 'init' });
    w.runToMatchTime(38_100);
    expect(w.rc.active).toEqual({ name: 'Drive Main', state: 'running' });
    expect(w.log.ofType('desk.robot.ftc.teamStop')[0]!.data).toMatchObject({ kind: 'eStop', basis: 'timer', period: 'auto' });
  });

  it('R3: STOP inside the window is the normal AUTO end; the transition INIT follows', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(29_500);
    w.ds.teamStop();
    w.runToMatchTime(31_200);
    expect(w.ds.runner.state.latch).toBe('none');
    expect(w.rc.active).toEqual({ name: 'Drive Main', state: 'init' });
    expect(w.log.ofType('desk.robot.ftc.teamStop')[0]!.data).toMatchObject({ kind: 'autoEnd', basis: 'timer' });
  });

  it('R4: STOP in TeleOp latches for the match; INIT and RUN never reach the robot again this match', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(60_000);
    expect(w.rc.active).toEqual({ name: 'Drive Main', state: 'running' });
    const stopAt = w.clock.now();
    w.ds.teamStop();
    w.ds.teamInit('Drive Main');
    w.runToMatchTime(170_000);
    expect(w.rc.liveStarts().filter((t) => t > stopAt)).toEqual([]);
    expect(w.net.sentBy(FS, (r) => r.at > stopAt && (isCmd(r, Cmd.RunOpMode) || isCmd(r, Cmd.InitOpMode, 'Drive Main')))).toEqual([]);
    expect(w.ds.view().says.join(' ')).toContain('Latched until a new match: team STOP in TeleOp.');
  });

  it('R5 and R7: STOP in the transition after the transition INIT re-sends the INIT once, at once, with a new timestamp', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(33_000);
    w.ds.teamStop();
    w.run(100);
    const inits = w.net.sentBy(FS, (r) => isCmd(r, Cmd.InitOpMode, 'Drive Main'));
    const distinct = [...new Set(inits.map(ts))];
    expect(distinct).toHaveLength(2);
    expect(w.rc.active).toEqual({ name: 'Drive Main', state: 'init' });
    expect(w.ds.runner.state.latch).toBe('none');
    w.runToMatchTime(38_100);
    expect(w.rc.active).toEqual({ name: 'Drive Main', state: 'running' });
    expect(w.log.ofType('desk.robot.ftc.command').filter((e) => e.data.why === 'resend')).toHaveLength(1);
  });

  it('R7: STOP in the transition before OpenArena\'s INIT: that INIT is the re-send and only one goes', () => {
    const w = new ModeDWorld({ policy: { transitionInitDelayMs: 3000 } });
    w.ready();
    w.ds.go();
    w.runToMatchTime(32_000);
    w.ds.teamStop();
    w.runToMatchTime(37_000);
    const inits = [...new Set(w.net.sentBy(FS, (r) => isCmd(r, Cmd.InitOpMode, 'Drive Main')).map(ts))];
    expect(inits).toHaveLength(1);
    expect(w.log.ofType('desk.robot.ftc.command').find((e) => e.data.opModeName === 'Drive Main')?.data.why).toBe('resend');
  });

  it('R7a: a second STOP in the same transition: no further INIT, so TeleOp drops to cue control', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(32_000);
    w.ds.teamStop();
    w.runToMatchTime(33_000);
    w.ds.teamStop();
    w.runToMatchTime(38_100);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.ds.runner.state.cue).not.toBeNull();
    expect(w.ds.view().says.join(' ')).toMatch(/On cue control/);
  });

  it('R6: STOP before GO and after the match set no latch', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.teamStop();
    w.run(200);
    expect(w.ds.runner.state.latch).toBe('none');
    // A2: after that STOP a fresh INIT is needed before GO.
    w.ds.initAuto('Auto Near');
    w.until(() => w.ds.runner.state.opMode?.name === 'Auto Near');
    w.ds.go();
    w.until(() => w.rc.active.state === 'running');
    w.runToMatchTime(160_000);
    w.ds.teamStop();
    w.run(200);
    expect(w.ds.runner.state.latch).toBe('none');
    expect(w.log.ofType('desk.robot.ftc.teamStop').map((e) => e.data.period)).toEqual(['beforeGo', 'afterMatch']);
  });

  it('A2: GO after a STOP with no fresh INIT sends no RUN and says why', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.teamStop();
    w.run(200);
    w.ds.go();
    w.run(500);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.net.sentBy(FS, (r) => isCmd(r, Cmd.RunOpMode))).toEqual([]);
    expect(w.ds.view().says.join(' ')).toMatch(/On cue control: Blocked: no fresh INIT since the last STOP|robot is not in INIT/);
  });

  it('Mode D refuses any INIT without this match\'s on-field tap', () => {
    const w = new ModeDWorld();
    w.ds.start();
    w.until(() => w.ds.link.ready);
    w.ds.newMatch('Q1');
    w.ds.initAuto('Auto Near');
    w.run(300);
    expect(w.net.sentBy(FS, (r) => isCmd(r, Cmd.InitOpMode, 'Auto Near'))).toEqual([]);
    expect(w.ds.runner.alarms.at(-1)?.says).toMatch(/on-field tap/);
  });

  it('Mode D runs one team only', () => {
    const w = new ModeDWorld();
    expect(() => w.ds.addStation()).toThrow(/one team only/);
  });
});

describe('OpenArena stops in Mode D', () => {
  it('R8 Stop All: first STOP on the wire within 20 ms of the press, re-sent every 50 ms until acked, both tile marks, match latch', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(5000);
    w.net.addFilter(dropFirstCommands(FS, Cmd.InitOpMode, 2, STOP_OPMODE));
    const pressed = w.clock.now();
    w.ds.stopAll('fieldLead');
    const first = w.net.sentBy(FS, (r) => r.at >= pressed && isCmd(r, Cmd.InitOpMode, STOP_OPMODE))[0]!;
    expect(first.at - pressed).toBeLessThan(20);
    expect(w.ds.runner.state.stopReceived).toBe(false);
    w.until(() => w.ds.runner.state.stopReceived);
    w.until(() => w.ds.runner.state.opModeEnded);
    expect(w.rc.actuatorsLive).toBe(false);
    expect(w.clock.now() - pressed).toBeLessThan(500);
    expect(w.ds.runner.state.latch).toBe('match');
    expect(w.log.ofType('desk.robot.stopAll')).toEqual([{ type: 'desk.robot.stopAll', data: { matchKey: 'Q1', byRole: 'fieldLead' } }]);
  });

  it('B13: after Stop All, INIT, RUN, and the scheduled transition never reach the robot until a new match', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(5000);
    const pressed = w.clock.now();
    w.ds.stopAll('fieldLead');
    w.ds.teamInit('Drive Main');
    w.ds.teamInit('$Manual$Control$');
    w.ds.go();
    w.runToMatchTime(170_000);
    const after = w.net.sentBy(FS, (r) => r.at > pressed && (isCmd(r, Cmd.RunOpMode) || (isCmd(r, Cmd.InitOpMode) && (r.msg as { extra: string }).extra !== STOP_OPMODE)));
    expect(after).toEqual([]);
    expect(w.rc.liveStarts().filter((t) => t > pressed)).toEqual([]);
    w.ds.newMatch('Q2');
    w.ds.onFieldTap();
    w.ds.initAuto('Auto Far');
    w.until(() => w.rc.active.name === 'Auto Far');
  });

  it('R10: a robot that never acks: silence at 500 ms, then the SDK silence stop', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(5000);
    w.rc.faults.neverAck = true;
    const pressed = w.clock.now();
    w.ds.disable('fieldLead');
    w.until(() => w.ds.link.state === 'silent', 1000);
    expect(w.clock.now() - pressed).toBeGreaterThanOrEqual(500);
    expect(w.clock.now() - pressed).toBeLessThan(510);
    const silentAt = w.clock.now();
    w.run(2400);
    expect(w.net.sentBy(FS, (r) => r.at > silentAt)).toEqual([]);
    expect(w.rc.counters.silenceStops + (w.rc.actuatorsLive ? 0 : 1)).toBeGreaterThanOrEqual(1);
    expect(w.ds.runner.state.latch).toBe('match');
    expect(w.ds.view().says.join(' ')).toMatch(/Call for the team's STOP and a staff power cut/);
  });

  it('R10: acked but never notified: silence at 1500 ms', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(5000);
    w.rc.faults.ackButNeverNotify = true;
    w.rc.faults.hungStop = true;
    const pressed = w.clock.now();
    w.ds.disable('fieldLead');
    w.until(() => w.ds.link.state === 'silent', 3000);
    expect(w.clock.now() - pressed).toBeGreaterThanOrEqual(1500);
    expect(w.clock.now() - pressed).toBeLessThan(1510);
  });

  it('B5: a slow-exit OpMode at 800 ms does not escalate; a hung one escalates at 1500 ms', () => {
    const slow = new ModeDWorld({ rc: { faults: { stopLagMs: 800 } } });
    slow.ready();
    slow.ds.go();
    slow.runToMatchTime(5000);
    slow.ds.disable('fieldLead');
    slow.run(2000);
    expect(slow.ds.runner.state.silent).toBe(false);
    expect(slow.ds.runner.state.opModeEnded).toBe(true);

    const hung = new ModeDWorld({ rc: { faults: { hungStop: true } } });
    hung.ready();
    hung.ds.go();
    hung.runToMatchTime(5000);
    const pressed = hung.clock.now();
    hung.ds.disable('fieldLead');
    hung.until(() => hung.ds.runner.state.silent, 3000);
    expect(hung.clock.now() - pressed).toBeGreaterThanOrEqual(1500);
    expect(hung.clock.now() - pressed).toBeLessThan(1510);
  });

  it('B5: the stale-START case: with the flush no START reaches the robot after STOP', () => {
    const run = (noFlush: boolean) => {
      const w = new ModeDWorld({ testOnlyNoFlush: noFlush });
      w.ready();
      w.net.addFilter(dropFirstCommands(FS, Cmd.RunOpMode, 1));
      w.ds.go();
      w.run(20);
      const stopAt = w.clock.now();
      w.ds.teamStop();
      w.run(1500);
      return { live: w.rc.liveStarts().filter((t) => t > stopAt), running: w.rc.active };
    };
    const withFlush = run(false);
    expect(withFlush.live).toEqual([]);
    expect(withFlush.running.name).toBe(STOP_OPMODE);
    // With the flush turned off (test only), the simulator shows the hazard: the test can fail.
    const without = run(true);
    expect(without.live.length).toBeGreaterThan(0);
    expect(without.running).toEqual({ name: 'Auto Near', state: 'running' });
  });

  it('a matched full timeline holds under 0 to 20 ms of jitter on the hub link', () => {
    const w = new ModeDWorld();
    w.net.addFilter(jitter('192.168.43.1', 0, 20, 7));
    w.net.addFilter(jitter(FS, 0, 20, 8));
    w.ready();
    w.ds.go();
    w.runToMatchTime(38_200);
    expect(w.rc.active).toEqual({ name: 'Drive Main', state: 'running' });
    w.runToMatchTime(158_200);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.ds.runner.state.silent).toBe(false);
  });
});

describe('a new match never drops the running match\'s STOP', () => {
  it('refused during TELEOP with the reason; the robot still stops at 0:00', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(60_000);
    expect(w.rc.active).toEqual({ name: 'Drive Main', state: 'running' });
    expect(w.ds.newMatch('Q2')).toMatch(/Match Q1 is still in play for this robot/);
    expect(w.ds.runner.state).toMatchObject({ matchKey: 'Q1', period: 'teleop' });
    expect(w.ds.view().lastAlarm).toMatch(/still in play/);
    w.run(200_000);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.rc.actuatorsLive).toBe(false);
    expect(w.ds.runner.state.matchEndDone).toBe(true);
    expect(w.ds.newMatch('Q2')).toBeNull();
    expect(w.ds.runner.state.matchKey).toBe('Q2');
  });

  it('refused during AUTO; the scheduled AUTO end still stops the robot', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(10_000);
    expect(w.rc.active).toEqual({ name: 'Auto Near', state: 'running' });
    expect(w.ds.newMatch('Q2')).toMatch(/still in play/);
    w.runToMatchTime(30_100);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.ds.runner.state.matchKey).toBe('Q1');
  });

  it('loads at once after Stop All', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(10_000);
    w.ds.stopAll('fieldLead');
    w.run(300);
    expect(w.ds.newMatch('Q2')).toBeNull();
    expect(w.ds.runner.state).toMatchObject({ matchKey: 'Q2', latch: 'none', period: 'beforeGo' });
  });
});

describe('R1 in Mode D after an escalation to silence', () => {
  it('once the link pairs again, the team STOP reaches the wire', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(5000);
    w.rc.faults.neverAck = true;
    w.ds.disable('fieldLead');
    w.until(() => w.ds.link.state === 'silent', 1000);
    expect(w.ds.runner.state.silent).toBe(true);
    w.rc.faults.neverAck = false;
    w.until(() => w.ds.link.state === 'paired', 6000);
    const pressed = w.clock.now();
    w.ds.teamStop();
    expect(w.ds.link.hasPendingStop()).toBe(true);
    w.run(100);
    const stops = w.net.sentBy(FS, (r) => r.at >= pressed && isCmd(r, Cmd.InitOpMode, STOP_OPMODE));
    expect(stops.length).toBeGreaterThan(0);
    expect(stops[0]!.at - pressed).toBeLessThan(5);
    expect(w.log.ofType('desk.robot.ftc.command').some((e) => e.data.command === 'stop' && e.data.why === 'team')).toBe(true);
  });

  it('while the link is still silent, the team STOP is refused by the link with an alarm, never silently dropped', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(5000);
    w.rc.faults.neverAck = true;
    w.ds.disable('fieldLead');
    w.until(() => w.ds.link.state === 'silent', 1000);
    w.ds.teamStop();
    expect(w.ds.runner.alarms.at(-1)?.says).toMatch(/STOP could not be sent: The link is silent/);
  });
});

describe('a lost link in a match', () => {
  /** Nothing from the hub for `ms`, then the link is back. */
  const silence = (w: ModeDWorld, ms: number) => {
    w.net.sever('192.168.43.1');
    w.run(ms);
    w.net.restore('192.168.43.1');
  };

  it('a GO pressed while nothing comes from the robot never starts it later', () => {
    const w = new ModeDWorld();
    w.ready();
    w.net.sever('192.168.43.1');
    w.run(500);
    w.ds.go();
    w.run(1600);
    const back = w.clock.now();
    w.net.restore('192.168.43.1');
    w.run(5000);
    expect(w.ds.link.ready).toBe(true);
    expect(w.rc.liveStarts().filter((t) => t > back)).toEqual([]);
    expect(w.rc.active.state === 'running' && w.rc.active.name !== STOP_OPMODE).toBe(false);
  });

  it('after 2 s of silence in AUTO no TeleOp starts by itself, and after a new match with new presses the robot starts again', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(5000);
    const at = w.clock.now();
    silence(w, 2500);
    w.runToMatchTime(60_000);
    expect(w.rc.liveStarts().filter((t) => t > at)).toEqual([]);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.ds.runner.state.linkHeld).toBe('silent');
    w.ds.stopAll('fieldLead');
    w.run(300);
    w.ready('Q2');
    w.ds.go();
    w.run(100);
    expect(w.rc.active).toEqual({ name: 'Auto Near', state: 'running' });
  });

  it('a STOP pressed during the silence still goes out when the link is back', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.run(1000);
    w.net.sever('192.168.43.1');
    w.run(300);
    w.ds.stopMatch('desk');
    w.run(150);
    w.net.restore('192.168.43.1');
    w.run(200);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.ds.runner.state).toMatchObject({ stopReceived: true, opModeEnded: true });
  });

  it('on another hub the running OpMode still gets its STOP, and no TeleOp starts', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(5000);
    w.ds.link.hold('otherHub');
    const at = w.clock.now();
    w.run(100);
    expect(w.rc.active).toEqual({ name: 'Auto Near', state: 'running' });
    w.runToMatchTime(60_000);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.rc.liveStarts().filter((t) => t > at)).toEqual([]);
  });

  it('another robot that answers after the silence is read again before anything else', () => {
    const w = new ModeDWorld();
    w.ready();
    const list = w.ds.link.opModeList;
    silence(w, 2200);
    (w.rc as unknown as { opModes: unknown }).opModes = [{ name: 'Other Auto', flavor: 'AUTONOMOUS', group: '' }];
    w.run(1500);
    expect(w.ds.link.opModeList).not.toEqual(list);
    expect(w.ds.link.opModeList?.map((o) => o.name)).toEqual(['Other Auto']);
  });
});

describe('a match that a person ends', () => {
  it('stops the robot, and no START follows', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.runToMatchTime(10_000);
    const at = w.clock.now();
    w.ds.stopMatch('desk');
    w.runToMatchTime(60_000);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.rc.liveStarts().filter((t) => t > at)).toEqual([]);
    expect(w.ds.runner.state).toMatchObject({ aborted: true, latch: 'match' });
  });
});

describe('the emergency banner', () => {
  it.each([10_000, 32_000, 60_000])('%i ms into a match stops the robot itself, and no START follows', (at) => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.setTeleop('Drive Main');
    w.ds.go();
    w.runToMatchTime(at);
    const from = w.clock.now();
    w.ds.emergency();
    w.run(100);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    w.runToMatchTime(170_000);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.rc.liveStarts().filter((t) => t > from)).toEqual([]);
  });

  it.each([150, 3000])('that goes up while the link is gone for %i ms more: the robot is stopped when it is back, and stays so', (gone) => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.setTeleop('Drive Main');
    w.ds.go();
    w.runToMatchTime(60_000);
    const from = w.clock.now();
    w.net.sever('192.168.43.1');
    w.run(300);
    for (let t = 0; t < gone; t += 10) {
      w.ds.emergency();
      w.run(10);
    }
    w.net.restore('192.168.43.1');
    w.run(200);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    w.runToMatchTime(170_000);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.rc.liveStarts().filter((t) => t > from)).toEqual([]);
  });
});
