import { describe, expect, it } from 'vitest';
import { CONTROL_HUB_ADDRESS, ROBOCOL_UDP_PORT } from '@openarena/domain';
import { BENCH_SIM_LAPTOP, BenchRun, BenchSim } from '../src/bench/session.js';
import { MemoryLog } from '../src/log.js';
import { STOP_OPMODE } from '../src/wire.js';

const TZ = 'America/Chicago';

function makeRun(test: string, variant: string, trials: number, opts: { dsOn?: boolean; stopLagMs?: number; warmMs?: number; match?: Record<string, number> } = {}) {
  const sim = new BenchSim({ ...(opts.dsOn !== undefined ? { dsOn: opts.dsOn } : {}), ...(opts.stopLagMs ? { stopLagMs: opts.stopLagMs } : {}) });
  // Let a Driver Hub that is on take the seat first.
  for (let t = 0; t < (opts.warmMs ?? 0); t += sim.stepMs) {
    sim.stepWorld();
    sim.net.tick();
  }
  const log = new MemoryLog();
  const run = new BenchRun({ runId: `r-${test}${variant}`, test, variant, trials, clock: sim.clock, transport: sim.laptop(), log: log.sink, tz: TZ, sim, ...(opts.match ? { match: opts.match } : {}) });
  return { sim, run, log };
}

/** Runs until the run waits for `mark`, then presses it. */
function press(run: BenchRun, mark: Parameters<BenchRun['mark']>[0], maxMs = 30_000): void {
  expect(run.runSimUntil(() => run.waitingFor() === mark, maxMs)).toBe(true);
  expect(run.mark(mark)).toBeNull();
}

describe('bench runs on the simulator', () => {
  it('B1: against a held seat every answer is another Driver Station, with no takeover', () => {
    const { sim, run } = makeRun('B1', '', 1, { dsOn: true, warmMs: 3000 });
    expect(sim.ds.paired).toBe(true);
    expect(run.runSimUntil(() => run.done, 70_000)).toBe(true);
    const m = run.view().measured;
    expect(m.answeredOtherDs).toBeGreaterThanOrEqual(50);
    expect(m.answeredFreeSeat).toBe(0);
    expect(m.takeover).toBe(false);
    expect(run.view().autoProblems).toEqual([]);
    expect(run.isClosed).toBe(true);
  });

  it('B1: with the seat free it halts on the first free-seat answer and sends nothing after', () => {
    const { run } = makeRun('B1', '', 1);
    expect(run.runSimUntil(() => run.done, 70_000)).toBe(true);
    const v = run.view();
    expect(v.measured.takeover).toBe(true);
    expect(v.notes.join(' ')).toMatch(/B1 disturbed the live Driver Hub/);
    const firstAnswer = run.transport.records.findIndex((r) => r.kind === 'discovery') + 1;
    expect(run.transport.records.slice(firstAnswer).filter((r) => r.fate === 'sent')).toEqual([]);
    expect(v.autoProblems.length).toBeGreaterThan(0);
  });

  it('B2: pairs quickly, reads the list, the state, and the versions', () => {
    const { run } = makeRun('B2', '', 5);
    press(run, 'continue');
    expect(run.runSimUntil(() => run.done, 200_000)).toBe(true);
    const m = run.view().measured;
    expect(m.pairMsMax as number).toBeLessThanOrEqual(2000);
    expect(m.listEveryPairing).toBe(true);
    expect(m.stateNotifyEveryPairing).toBe(true);
    expect(m.rttSamples as number).toBeGreaterThan(100);
    expect(m.robocolVersion).toBe(124);
    expect(m.sdk).toBe('12.0, built September 2026');
    expect(run.view().autoProblems).toEqual([]);
  });

  it('B3: every cycle acks and notifies, and each command is logged with its cycle', () => {
    const { sim, run, log } = makeRun('B3', '', 5);
    expect(run.runSimUntil(() => run.done, 120_000)).toBe(true);
    const m = run.view().measured;
    expect([m.initAcks, m.runAcks, m.stopAcks, m.notifyOver200]).toEqual([5, 5, 5, 0]);
    const cmds = log.events.filter((e) => e.type === 'desk.robot.ftc.command');
    expect(cmds).toHaveLength(15);
    expect(cmds.map((e) => (e.data as { why: string }).why)).toContain('bench B3 cycle 5');
    expect(sim.rc.active.name).toBe(STOP_OPMODE);
    expect(run.view().autoProblems).toEqual([]);
  });

  it('B3: with acks missing, OpenArena\'s numbers block Pass', () => {
    const { sim, run } = makeRun('B3', '', 2);
    sim.rc.faults.neverAck = true;
    expect(run.runSimUntil(() => run.done, 120_000)).toBe(true);
    expect(run.view().autoProblems.join(' ')).toMatch(/INIT acks/);
  });

  it('B5 b: three STOP packets left out, the ack comes after the 4th send', () => {
    const { run } = makeRun('B5', 'b', 2);
    for (let i = 0; i < 2; i += 1) press(run, 'stop');
    expect(run.runSimUntil(() => run.done, 30_000)).toBe(true);
    const m = run.view().measured;
    expect(m.stopAcks).toBe(2);
    expect(m.sendsBeforeAckMin as number).toBeGreaterThanOrEqual(4);
  });

  it('B5 c: no START leaves after the STOP, and none is notified', () => {
    const { run } = makeRun('B5', 'c', 3);
    expect(run.runSimUntil(() => run.done, 60_000)).toBe(true);
    const m = run.view().measured;
    expect([m.stopAcks, m.runSentAfterStop, m.runNotifyAfterStop]).toEqual([3, 0, 0]);
  });

  it('B5 e: a slow exit shows as the STOP notify lag', () => {
    const { run } = makeRun('B5', 'e', 1, { stopLagMs: 800 });
    press(run, 'stop');
    expect(run.runSimUntil(() => run.done, 30_000)).toBe(true);
    const lag = run.view().measured.slowExitLagMaxMs as number;
    expect(lag).toBeGreaterThanOrEqual(800);
    expect(lag).toBeLessThan(900);
  });

  it('B6 a: going silent lets the hub stop the robot, and the next pairing reports the stop OpMode', () => {
    const { sim, run } = makeRun('B6', 'a', 2);
    for (let i = 0; i < 2; i += 1) press(run, 'silence');
    expect(run.runSimUntil(() => run.done, 60_000)).toBe(true);
    const m = run.view().measured;
    expect(m.trialsChecked).toBe(2);
    expect(m.stoppedOnRepair).toBe(2);
    expect(sim.rc.counters.silenceStops).toBeGreaterThanOrEqual(2);
    expect(run.view().autoProblems).toEqual([]);
  });

  it('B6 c: a cut network (Wi-Fi off) is read after the link comes back', () => {
    const { run } = makeRun('B6', 'c', 1);
    press(run, 'silence');
    expect(run.runSimUntil(() => run.done, 60_000)).toBe(true);
    expect(run.view().measured).toMatchObject({ trialsChecked: 1, stoppedOnRepair: 1 });
  });

  it('B6b rule variant: every second silence stops the robot, through the gap rule', () => {
    const { sim, run } = makeRun('B6b', '', 3);
    expect(run.runSimUntil(() => run.done, 120_000)).toBe(true);
    const m = run.view().measured;
    expect(m.trialsChecked).toBe(3);
    expect(m.secondSilenceStopped).toBe(3);
    expect(sim.rc.counters.silenceStops).toBeGreaterThanOrEqual(6);
  });

  it('B7: releases with STOP, closes, and sees the Driver Hub take the seat; the hub got this zone, not UTC', () => {
    const { sim, run } = makeRun('B7', '', 1);
    press(run, 'release');
    expect(run.runSimUntil(() => run.waitingFor() === 'dsOn', 20_000)).toBe(true);
    // The hub's zone came from OpenArena's heartbeat (the fake Driver Hub sends UTC once it pairs).
    expect(sim.rc.hubClock?.tz).toBe(TZ);
    expect(run.mark('dsOn')).toBeNull();
    expect(run.runSimUntil(() => run.done, 30_000)).toBe(true);
    const m = run.view().measured;
    expect(m.releaseStopAcked).toBe(true);
    expect(m.driverHubHoldsSeat).toBe(true);
    expect(m.tzSent).toBe(TZ);
    expect(run.isClosed).toBe(true);
  });

  it('B4: a whole match through Mode D, with the TeleOp from the AUTO preselect and STOP before the TeleOp INIT', () => {
    const { run } = makeRun('B4', '', 1, { match: { autoLengthMs: 5000, transitionMs: 3000, teleopLengthMs: 3000 } });
    press(run, 'onBench');
    press(run, 'go');
    expect(run.runSimUntil(() => run.done, 60_000)).toBe(true);
    const m = run.view().measured;
    expect(m).toMatchObject({ teleopFromAutoTransition: true, stopBeforeTeleopInit: true, allPhasesNotified: true });
  });

  it('an abort during a script cancels it and sends STOP until the hub reports it', () => {
    const { sim, run } = makeRun('B3', '', 50);
    expect(run.runSimUntil(() => sim.rc.actuatorsLive, 20_000)).toBe(true);
    expect(run.abort('fieldLead')).toBe(true);
    expect(run.done).toBe(true);
    expect(run.running()).toBe(true);
    expect(run.runSimUntil(() => !run.running(), 3000)).toBe(true);
    expect(run.stopConfirmed()).toBe(true);
    expect(sim.rc.active.name).toBe(STOP_OPMODE);
    expect(run.isClosed).toBe(true);
  });

  it('an abort during a B6b hold ends the hold so the STOP goes at once', () => {
    const { sim, run } = makeRun('B6b', '', 1);
    expect(run.runSimUntil(() => run.transport.held, 20_000)).toBe(true);
    run.abort('loopback');
    expect(run.transport.held).toBe(false);
    expect(run.transport.records.at(-1)).toMatchObject({ kind: 'command', extra: STOP_OPMODE, fate: 'sent' });
    expect(run.runSimUntil(() => !run.running(), 5000)).toBe(true);
    expect(sim.rc.active.name).toBe(STOP_OPMODE);
  });

  it('Stop All during the B6a silence sends STOP as soon as the link pairs again', () => {
    const { sim, run } = makeRun('B6', 'a', 1);
    press(run, 'silence');
    expect(run.runSimUntil(() => run.view().link.state === 'silent', 1000)).toBe(true);
    const abortAt = sim.clock.now();
    // Nothing can be heard while silent, so the abort says the STOP is not on the wire yet.
    expect(run.abort('desk')).toBe(false);
    expect(run.running()).toBe(true);
    expect(run.stopConfirmed()).toBe(false);
    expect(run.runSimUntil(() => !run.running(), 15_000)).toBe(true);
    const stops = run.transport.records.filter((r) => r.kind === 'command' && r.extra === STOP_OPMODE && r.fate === 'sent');
    expect(stops.some((r) => r.at > abortAt)).toBe(true);
    expect(run.stopConfirmed()).toBe(true);
    expect(run.view().aborted).toBe(true);
  });

  it('never sends to anything but the Control Hub address', () => {
    const { sim, run } = makeRun('B3', '', 2);
    expect(run.runSimUntil(() => run.done, 60_000)).toBe(true);
    const mine = sim.net.wire.filter((r) => r.from.address === BENCH_SIM_LAPTOP);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((r) => r.to.address === CONTROL_HUB_ADDRESS && r.to.port === ROBOCOL_UDP_PORT)).toBe(true);
  });

  it('shows the hub status panel for the run\'s link while it runs', () => {
    const { run } = makeRun('B3', '', 2);
    expect(run.runSimUntil(() => run.hubView()?.link.state === 'paired' && run.hubView()!.opModes.teleop.length > 0, 10_000)).toBe(true);
    expect(run.hubView()!.opModes.teleop.map((o) => o.name)).toContain('GW Bench TeleOp');
    expect(run.runSimUntil(() => run.done, 60_000)).toBe(true);
    expect(run.hubView()).toBeNull();
  });
});
