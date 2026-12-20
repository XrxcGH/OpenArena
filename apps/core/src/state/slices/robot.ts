import type { AnyEnvelope, DeskRobotLink } from '@fieldside/event-log';
import type { RobotSlice } from '@fieldside/domain';

/** Robot links and Stop All. The robot-control lane adds enables, latches, and FTC state. */
export function robotSlice(slice: RobotSlice, ev: AnyEnvelope): RobotSlice {
  if (ev.type === 'desk.robot.stopAll') {
    const stations = Object.fromEntries(Object.entries(slice.stations).map(([id, s]) => [id, { ...s, enabled: false, latch: 'match' as const }]));
    return { stations, lastStopAllAt: ev.at };
  }
  if (ev.type === 'desk.robot.link') {
    const data = ev.data as unknown as DeskRobotLink;
    const prev = slice.stations[data.station];
    return {
      ...slice,
      stations: {
        ...slice.stations,
        [data.station]: { station: data.station, team: data.team, link: data.state, enabled: prev?.enabled ?? false, latch: prev?.latch ?? 'none', opModeName: prev?.opModeName ?? null },
      },
    };
  }
  return slice;
}
