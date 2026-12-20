/**
 * The field lead panel's calls to the core. Robot actions are POSTs with a
 * JSON body; the core answers them only on this computer.
 */

export interface RobotStationView {
  station: string;
  team: string | null;
  mode: 'R' | 'D';
  link: string;
  linkFreshness: 'fresh' | 'stale' | 'lost' | 'never';
  rttMs: number | null;
  robotState: string | null;
  opMode: { name: string; state: 'init' | 'running' | 'stopped' } | null;
  period: string;
  matchKey: string | null;
  onField: boolean;
  autoOpMode: string | null;
  teleopOpMode: string | null;
  latch: 'none' | 'untilTeleop' | 'match';
  latchCause: string | null;
  enabled: boolean;
  stopReceived: boolean;
  opModeEnded: boolean;
  silent: boolean;
  cue: string | null;
  says: string[];
  opModes: string[];
  lastAlarm: string | null;
}

export interface RobotPanel {
  setting: { value: 'off' | 'test' | 'on'; transport: 'sim' | 'udp' | null; acknowledgedUnverified: boolean; changedAt: string | null };
  badge: string | null;
  unverified: string;
  benchTestsPending: string[];
  adminCodeReady: boolean;
  modeDNote: string;
  transport: 'sim' | 'udp' | null;
  stations: RobotStationView[];
  says: string[];
}

export async function fetchRobot(signal?: AbortSignal): Promise<RobotPanel> {
  const res = await fetch('/api/robot', { cache: 'no-store', ...(signal ? { signal } : {}) });
  if (!res.ok) throw new Error(`robot ${res.status}`);
  return (await res.json()) as RobotPanel;
}

/** Sends one robot action. Resolves to the sentence to show when the core refused it, or null. */
export async function robotAction(action: string, body: Record<string, unknown> = {}): Promise<string | null> {
  try {
    const res = await fetch(`/api/robot/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = (await res.json()) as { ok: boolean; says?: string };
    return json.ok ? null : (json.says ?? 'OpenArena refused that robot action.');
  } catch {
    return CORE_UNREACHABLE;
  }
}

const CORE_UNREACHABLE = 'OpenArena could not reach the core. If a robot is moving, call for the team STOP and a staff power cut.';

/** What one Stop All press did, station by station. Never says a robot stopped: the tiles show that. */
export interface StopAllOutcome {
  /** Stations whose STOP could not be sent, each with its reason. Shown as errors. */
  refused: string[];
  /** The line to show when nothing was refused. */
  says: string;
}

export async function stopAll(): Promise<StopAllOutcome> {
  try {
    const res = await fetch('/api/robot/stop-all', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const json = (await res.json()) as { ok: boolean; says?: string; stops?: Array<{ queued: boolean; says: string }> };
    if (!json.ok) return { refused: [json.says ?? 'OpenArena refused Stop All.'], says: '' };
    const stops = json.stops ?? [];
    const refused = stops.filter((s) => !s.queued).map((s) => s.says);
    if (stops.length === 0) return { refused, says: 'Stop All logged. No robot is connected to OpenArena.' };
    return { refused, says: 'Stop All sent. Watch each tile for STOP received and OpMode ended.' };
  } catch {
    return { refused: [CORE_UNREACHABLE], says: '' };
  }
}

export const LATCH_WORDS: Record<RobotStationView['latch'], string> = {
  none: 'No latch',
  untilTeleop: 'Latched until TeleOp',
  match: 'Latched for this match',
};
