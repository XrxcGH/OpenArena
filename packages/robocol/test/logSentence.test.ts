import { describe, expect, it } from 'vitest';
import { robotLogSentence } from '../src/log.js';

describe('robot log sentences', () => {
  it('reads each robot log type as one plain sentence with no dashes', () => {
    const lines = [
      robotLogSentence({ type: 'desk.robot.link', data: { station: 'S1', team: '1001', state: 'linked' } }),
      robotLogSentence({ type: 'desk.robot.ftc.command', data: { matchKey: 'qm1', station: 'S1', team: '1001', command: 'init', opModeName: 'Auto Near', acked: true, notifyMs: 84 } }),
      robotLogSentence({ type: 'desk.robot.ftc.command', data: { matchKey: 'qm1', station: 'S1', team: '1001', command: 'run', opModeName: 'Drive Main', acked: true, notifyMs: null } }),
      robotLogSentence({ type: 'desk.robot.ftc.command', data: { matchKey: 'qm1', station: 'S1', team: '1001', command: 'stop', opModeName: '$Stop$Robot$', acked: false, notifyMs: null } }),
      robotLogSentence({ type: 'desk.robot.ftc.state', data: { station: 'S1', team: '1001', opModeName: 'Drive Main', state: 'running' } }),
      robotLogSentence({ type: 'desk.robot.ftc.teamStop', data: { matchKey: 'qm1', station: 'S1', team: '1001', period: 'auto', atMs: 5000, kind: 'eStop', basis: 'timer' } }),
      robotLogSentence({ type: 'desk.robot.stopAll', data: { matchKey: null, byRole: 'fieldLead' } }),
      robotLogSentence({ type: 'desk.robot.stopAll', data: { matchKey: null, byRole: 'loopback', via: 'desktopKey' } }),
      robotLogSentence({ type: 'desk.robot.enable', data: { matchKey: 'qm1', station: 'S1', team: '1001', enabled: false, reason: 'Stop All.' } }),
      robotLogSentence({ type: 'desk.robot.ftc.hub', data: { station: 'S1', team: '1001', kind: 'paired', sdk: '12.0, built September 2026', robocolVersion: 124 } }),
      robotLogSentence({ type: 'desk.robot.ftc.hub', data: { station: 'S1', team: '1001', kind: 'batteryLow', batteryVolts: 11.84 } }),
      robotLogSentence({ type: 'desk.robot.bench.result', data: { hubKey: 'h1', hubLabel: 'Bench hub 1', test: 'B3', result: 'pass', runId: 'r1', trials: 50, planTrials: 50, measured: {}, sdk: null, robocolVersion: null, rcAppVersion: null, openArenaVersion: 'dev', byRole: 'admin' } }),
      robotLogSentence({ type: 'desk.robot.setting', data: { value: 'test', transport: 'udp', byRole: 'admin', reason: 'Bench.', acknowledgedUnverified: true, purpose: 'bench' } }),
      robotLogSentence({ type: 'desk.robot.setting', data: { value: 'off', transport: null, byRole: 'admin', reason: 'Done.', acknowledgedUnverified: false } }),
    ];
    expect(lines).toEqual([
      'Hub link: paired',
      'INIT Auto Near: acked, notify in 84 ms',
      'START Drive Main: acked, no notify',
      'STOP: not acked',
      'Hub reports Drive Main running',
      'Team STOP in auto: latched until TeleOp',
      'Stop All by fieldLead',
      'Stop All by loopback from the desk key',
      'Disabled for match qm1: Stop All.',
      'Hub paired: SDK 12.0, built September 2026, Robocol 124',
      'Battery low: 11.84 V',
      'Bench B3 on Bench hub 1: passed (50 of 50 trials)',
      'Robot control set to test (Mode D, bench) by admin',
      'Robot control turned off by admin',
    ]);
    for (const l of lines) expect(l).not.toMatch(/[\u2013\u2014]/);
  });
});
