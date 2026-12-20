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
    return json.ok ? null : (json.says ?? 'Fieldside refused that robot action.');
  } catch {
    return 'Fieldside could not reach the core. If a robot is moving, call for the team STOP and a staff power cut.';
  }
}

export const LATCH_WORDS: Record<RobotStationView['latch'], string> = {
  none: 'No latch',
  untilTeleop: 'Latched until TeleOp',
  match: 'Latched for this match',
};
