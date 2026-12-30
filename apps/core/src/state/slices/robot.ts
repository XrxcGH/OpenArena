import type { AnyEnvelope, DeskFunCleared, DeskRobotEnable, DeskRobotFtcState, DeskRobotFtcTeamStop, DeskRobotLink, DeskRobotSetting, MatchScheduled } from '@openarena/event-log';
import type { RobotSlice, RobotStationState } from '@openarena/domain';

function station(slice: RobotSlice, id: string, team: string | null): RobotStationState {
  return slice.stations[id] ?? { station: id, team, link: 'notLinked', enabled: false, latch: 'none', opModeName: null };
}

function put(slice: RobotSlice, next: RobotStationState): RobotSlice {
  return { ...slice, stations: { ...slice.stations, [next.station]: next } };
}

/** Robot links, enables, latches, FTC state, Stop All, and the experimental switch. */
export function robotSlice(slice: RobotSlice, ev: AnyEnvelope): RobotSlice {
  if (ev.type === 'desk.robot.stopAll') {
    const stations = Object.fromEntries(Object.entries(slice.stations).map(([id, s]) => [id, { ...s, enabled: false, latch: 'match' as const }]));
    return { ...slice, stations, lastStopAllAt: ev.at };
  }
  if (ev.type === 'desk.robot.link') {
    const data = ev.data as unknown as DeskRobotLink;
    return put(slice, { ...station(slice, data.station, data.team), team: data.team, link: data.state });
  }
  if (ev.type === 'desk.robot.enable') {
    const data = ev.data as unknown as DeskRobotEnable;
    const prev = station(slice, data.station, data.team);
    // An OpenArena disable lasts the whole match.
    return put(slice, { ...prev, enabled: data.enabled, latch: data.enabled ? prev.latch : 'match' });
  }
  if (ev.type === 'desk.robot.ftc.state') {
    const data = ev.data as unknown as DeskRobotFtcState;
    return put(slice, { ...station(slice, data.station, data.team), opModeName: data.opModeName });
  }
  if (ev.type === 'desk.robot.ftc.teamStop') {
    const data = ev.data as unknown as DeskRobotFtcTeamStop;
    if (data.kind !== 'eStop') return slice;
    const prev = station(slice, data.station, data.team);
    const latch = data.period === 'auto' && prev.latch !== 'match' ? 'untilTeleop' : 'match';
    return put(slice, { ...prev, latch });
  }
  if (ev.type === 'match.scheduled') {
    const { fun, fieldId } = ev.data as unknown as MatchScheduled;
    return fun ? { ...slice, left: { ...slice.left, [fieldId]: fun.title } } : slice;
  }
  if (ev.type === 'desk.fun.cleared') {
    const { [(ev.data as unknown as DeskFunCleared).fieldId]: _gone, ...left } = slice.left ?? {};
    return { ...slice, left };
  }
  if (ev.type === 'match.loaded') {
    // Latches and enables are per match: a newly loaded match starts clear.
    const stations = Object.fromEntries(Object.entries(slice.stations).map(([id, s]) => [id, { ...s, enabled: false, latch: 'none' as const }]));
    return { ...slice, stations };
  }
  if (ev.type === 'desk.robot.setting') {
    const data = ev.data as unknown as DeskRobotSetting;
    return { ...slice, setting: { value: data.value, transport: data.transport, acknowledgedUnverified: data.acknowledgedUnverified, changedAt: ev.at, ...(data.purpose ? { purpose: data.purpose } : {}) } };
  }
  return slice;
}
