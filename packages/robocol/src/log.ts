/**
 * Robot-control log events. Every robot action is logged at
 * `private` visibility, with roles and opaque station ids only. Never a
 * person's name, and never a hub password.
 *
 * These are the payloads of the catalog's `desk.robot.*` types; the core
 * wraps each in the shared envelope.
 */

import type {
  DeskRobotEnable,
  DeskRobotFtcCommand,
  DeskRobotFtcState,
  DeskRobotFtcTeamStop,
  DeskRobotLink,
  DeskRobotStopAll,
} from '@openarena/event-log';

export type RobotLogEvent =
  | { type: 'desk.robot.link'; data: DeskRobotLink }
  | { type: 'desk.robot.enable'; data: DeskRobotEnable }
  | { type: 'desk.robot.stopAll'; data: DeskRobotStopAll }
  | { type: 'desk.robot.ftc.command'; data: DeskRobotFtcCommand }
  | { type: 'desk.robot.ftc.state'; data: DeskRobotFtcState }
  | { type: 'desk.robot.ftc.teamStop'; data: DeskRobotFtcTeamStop };

export type RobotLogSink = (event: RobotLogEvent) => void;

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
