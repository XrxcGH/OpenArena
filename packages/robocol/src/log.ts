/**
 * Robot-control log events. Every robot action is logged at
 * `private` visibility, with roles and opaque station ids only. Never a
 * person's name, and never a hub password.
 *
 * These are the payloads of the catalog's `desk.robot.*` types; the core
 * wraps each in the shared envelope.
 */

import type {
  DeskRobotBenchResult,
  DeskRobotBenchRules,
  DeskRobotEnable,
  DeskRobotFtcCommand,
  DeskRobotFtcHub,
  DeskRobotFtcState,
  DeskRobotFtcTeamStop,
  DeskRobotLink,
  DeskRobotSetting,
  DeskRobotStopAll,
} from '@openarena/event-log';

export type RobotLogEvent =
  | { type: 'desk.robot.link'; data: DeskRobotLink }
  | { type: 'desk.robot.enable'; data: DeskRobotEnable }
  | { type: 'desk.robot.stopAll'; data: DeskRobotStopAll }
  | { type: 'desk.robot.ftc.command'; data: DeskRobotFtcCommand }
  | { type: 'desk.robot.ftc.state'; data: DeskRobotFtcState }
  | { type: 'desk.robot.ftc.teamStop'; data: DeskRobotFtcTeamStop }
  | { type: 'desk.robot.ftc.hub'; data: DeskRobotFtcHub }
  | { type: 'desk.robot.bench.rules'; data: DeskRobotBenchRules }
  | { type: 'desk.robot.bench.result'; data: DeskRobotBenchResult };

export type RobotLogSink = (event: RobotLogEvent) => void;

const LINK_WORDS: Record<DeskRobotLink['state'], string> = { linked: 'paired', notLinked: 'not linked', lost: 'lost', refused: 'refused' };
const COMMAND_WORDS: Record<DeskRobotFtcCommand['command'], string> = { init: 'INIT', run: 'START', stop: 'STOP' };
const STATE_WORDS: Record<DeskRobotFtcState['state'], string> = { init: 'in INIT', running: 'running', stopped: 'stopped', unknown: 'in an unknown state' };
const BENCH_RESULT_WORDS: Record<DeskRobotBenchResult['result'], string> = { pass: 'passed', fail: 'failed', notRun: 'not run' };

function teamStopSentence(d: DeskRobotFtcTeamStop): string {
  if (d.kind === 'autoEnd') return 'Team STOP at the end of auto: no latch';
  if (d.kind === 'eStop') return d.period === 'auto' ? 'Team STOP in auto: latched until TeleOp' : 'Team STOP in teleop: latched for this match';
  if (d.period === 'transition') return 'Team STOP in the transition: no latch';
  if (d.period === 'afterMatch') return 'Team STOP after the match: no latch';
  return 'Team STOP before GO: no latch';
}

function hubSentence(d: DeskRobotFtcHub): string {
  const volts = typeof d.batteryVolts === 'number' ? `${d.batteryVolts.toFixed(2)} V` : 'no reading';
  switch (d.kind) {
    case 'paired': {
      const parts = [d.sdk ? `SDK ${d.sdk}` : null, typeof d.robocolVersion === 'number' ? `Robocol ${d.robocolVersion}` : null].filter(Boolean);
      return parts.length > 0 ? `Hub paired: ${parts.join(', ')}` : 'Hub paired';
    }
    case 'battery':
      return `Battery ${volts}`;
    case 'batteryLow':
      return `Battery low: ${volts}`;
    case 'systemError':
      return `Hub error: ${d.message ?? ''}`.trim();
    case 'systemWarning':
      return `Hub warning: ${d.message ?? ''}`.trim();
    case 'systemClear':
      return 'Hub message cleared';
  }
}

/**
 * One plain sentence for a robot log entry, for the robot page's recent log.
 * Never carries a telemetry line or a password: it reads only the logged payload.
 */
export function robotLogSentence(e: RobotLogEvent | { type: 'desk.robot.setting'; data: DeskRobotSetting }): string {
  switch (e.type) {
    case 'desk.robot.link':
      return `Hub link: ${LINK_WORDS[e.data.state] ?? e.data.state}`;
    case 'desk.robot.enable': {
      const match = e.data.matchKey ? ` for match ${e.data.matchKey}` : '';
      return `${e.data.enabled ? 'Enabled' : 'Disabled'}${match}: ${e.data.reason}`;
    }
    case 'desk.robot.stopAll':
      return e.data.via ? `Stop All by ${e.data.byRole} from the ${e.data.via === 'desktopKey' ? 'desk key' : 'second desk'}` : `Stop All by ${e.data.byRole}`;
    case 'desk.robot.ftc.command': {
      const d = e.data;
      const what = d.command === 'stop' ? 'STOP' : `${COMMAND_WORDS[d.command]} ${d.opModeName}`;
      if (!d.acked) return `${what}: not acked`;
      return d.notifyMs === null ? `${what}: acked, no notify` : `${what}: acked, notify in ${Math.round(d.notifyMs)} ms`;
    }
    case 'desk.robot.ftc.state':
      return e.data.robotState ? `Hub reports robot state ${e.data.robotState}` : `Hub reports ${e.data.opModeName} ${STATE_WORDS[e.data.state] ?? e.data.state}`;
    case 'desk.robot.ftc.teamStop':
      return teamStopSentence(e.data);
    case 'desk.robot.ftc.hub':
      return hubSentence(e.data);
    case 'desk.robot.bench.rules':
      return `Bench rules ticked for ${e.data.hubLabel} by ${e.data.byRole}`;
    case 'desk.robot.bench.result': {
      const d = e.data;
      const trials = d.trials !== null && d.planTrials !== null ? ` (${d.trials} of ${d.planTrials} trials)` : '';
      return `Bench ${d.test} on ${d.hubLabel}: ${BENCH_RESULT_WORDS[d.result] ?? d.result}${trials}`;
    }
    case 'desk.robot.setting': {
      const d = e.data;
      if (d.value === 'off') return `Robot control turned off by ${d.byRole}`;
      const how = d.transport === 'udp' ? 'Mode D' : d.transport === 'sim' ? 'simulator' : null;
      const purpose = d.purpose ? `, ${d.purpose}` : '';
      return `Robot control set to ${d.value}${how ? ` (${how}${purpose})` : ''} by ${d.byRole}`;
    }
  }
}

/** Collects log events in memory (tests and the simulator). */
export class MemoryLog {
  readonly events: RobotLogEvent[] = [];
  readonly sink: RobotLogSink = (e) => {
    this.events.push(e);
  };

  ofType<T extends RobotLogEvent['type']>(type: T): Array<Extract<RobotLogEvent, { type: T }>> {
    return this.events.filter((e): e is Extract<RobotLogEvent, { type: T }> => e.type === type);
  }
}
