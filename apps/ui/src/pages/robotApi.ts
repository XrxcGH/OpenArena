/**
 * The field lead panel's calls to the core. Robot actions are POSTs with a
 * JSON body; the core answers them only on this computer.
 */

import { STATE_NOW_EVENT } from '../api.js';
import { LINK_MS, endAfter, isLate, readSignal, saveLimit, saveSignal } from '../lib/link.js';
import { coreNow } from '../lib/coreClock.js';
import { sendStopAll } from '../lib/stopSend.js';
import { matchName, type LatchCause, type StopPhase } from '@openarena/domain';
import { parseMatchKey } from '@openarena/event-log';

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

/** The hub status panel: what the hub reports over the one link OpenArena holds. Display only. */
export interface HubPanel {
  link: { state: HubLinkState; says: string | null; lastPacketAgoMs: number | null; pairedForMs: number | null; commandsBlocked: boolean; rePairs: number };
  ping: { lastMs: number | null; avgMs: number | null; maxMs: number | null; samples: number };
  packets: { sent: number; received: number; unreadable: number; telemetry: number; telemetryUnreadable: number; gaveUp: number; duplicates: number; pending: number; trackerErrors: number };
  rc: { robocolVersion: number | null; sdk: string | null; robotState: string | null; activeOpMode: { name: string; state: 'init' | 'running' } | null; isStopOpMode: boolean };
  battery: { volts: number | null; noSensor: boolean; agoMs: number | null; low: boolean; warnBelowV: number };
  systemMessage: { kind: 'error' | 'warning'; text: string; agoMs: number } | null;
  opModes: { autonomous: HubPanelOpMode[]; teleop: HubPanelOpMode[]; other: HubPanelOpMode[]; hiddenSystem: number };
  telemetry: { lines: string[]; opModeName: string | null; agoMs: number | null; stopped: boolean; truncated: boolean };
  transport: 'sim' | 'udp';
  source: 'engine' | 'bench';
  thisComputer: string | null;
  hubAddress: string;
  log: Array<{ agoMs: number; source: 'openarena' | 'alarm' | 'hub'; text: string }>;
}

export interface HubPanelOpMode {
  name: string;
  group: string | null;
  /** The TeleOp an Autonomous hands over to. */
  next: string | null;
  source: string | null;
  active: boolean;
}

export type HubLinkState = 'notStarted' | 'discovering' | 'rePairing' | 'paired' | 'stale' | 'lost' | 'refusedOtherDs' | 'refusedVersion' | 'silent' | 'halted';

export const HUB_LINK_WORDS: Record<HubLinkState, string> = {
  notStarted: 'Not started',
  discovering: 'Looking for the hub',
  rePairing: 'Pairing again',
  paired: 'Paired',
  stale: 'Packets late',
  lost: 'Lost',
  refusedOtherDs: 'Refused: another Driver Station holds the hub',
  refusedVersion: 'Refused: Robocol version differs',
  silent: 'OpenArena silent',
  halted: 'Stopped sending',
};

/** The hub's robot state, in words. Unknown states show as the hub sent them. */
export const ROBOT_STATE_WORDS: Record<string, string> = {
  UNKNOWN: 'Unknown',
  NOT_STARTED: 'Not started',
  INIT: 'Starting up',
  RUNNING: 'Running',
  STOPPED: 'Stopped',
  EMERGENCY_STOP: 'Emergency stopped',
};

/** "4 s ago", "2 min ago". */
export function formatAgo(ms: number | null): string {
  if (ms === null) return 'never';
  if (ms < 1000) return 'just now';
  if (ms < 60_000) return `${Math.round(ms / 1000)} s ago`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min ago`;
  return `${Math.round(ms / 3_600_000)} h ago`;
}

/** "for 12 s", "for 3 min". */
export function formatFor(ms: number | null): string {
  if (ms === null) return '';
  if (ms < 60_000) return `for ${Math.round(ms / 1000)} s`;
  return `for ${Math.round(ms / 60_000)} min`;
}

export type BenchMark = 'continue' | 'onBench' | 'go' | 'stop' | 'silence' | 'release' | 'dsOn';

/** The run card's button for each press the run waits for. Stop, silence, and release never need a sign in. */
export const BENCH_MARK_WORDS: Record<BenchMark, string> = {
  continue: 'Continue',
  onBench: 'Robot is on the bench and clear',
  go: 'GO',
  stop: 'STOP',
  silence: 'Silence made',
  release: 'Release the robot',
  dsOn: 'The Driver Hub is on',
};

export type BenchStatus = 'pass' | 'fail' | 'notRun' | 'stale';
export type BenchValue = boolean | number | string | null;

export interface BenchHubRecord {
  hubKey: string;
  label: string;
  serial: string;
  bssid: string | null;
  bssidTyped: boolean;
  ssid: string | null;
  rcAppVersion: string | null;
  dsAppVersion: string | null;
  robocolVersion: number | null;
  sdk: string | null;
  createdAt: string;
}

export interface BenchRunPanel {
  runId: string;
  test: string;
  variant: string;
  title: string;
  trial: number;
  of: number;
  label: string;
  prompt: string | null;
  waitingFor: BenchMark | null;
  running: boolean;
  done: boolean;
  aborted: boolean;
  abortedBy: string | null;
  stopConfirmed: boolean;
  elapsedMs: number;
  counts: string[];
  notes: string[];
  measured: Record<string, BenchValue>;
  autoProblems: string[];
  sim: boolean;
}

export interface BenchPanel {
  available: boolean;
  sim: boolean;
  hubs: Array<{ hubKey: string; label: string }>;
  hub: BenchHubRecord | null;
  wifi: { hidden: boolean; state: string | null; ssid: string | null; bssid: string | null; channel: number | null; band: 2.4 | 5 | 6 | null; radioType: string | null; readAt: string | null } | null;
  wifiError: string | null;
  thisComputer: string | null;
  rules: { at: string; until: string; items: string[]; valid: boolean; byRole: string } | null;
  tests: Array<{ test: string; variant: string; label: string; status: BenchStatus; at: string | null; says: string[] }>;
  run: BenchRunPanel | null;
  lastRun: BenchRunPanel | null;
  openArenaVersion: string;
  timeZone: string;
  computerTime: string;
}

export interface BenchGatePanel {
  open: boolean;
  says: string[];
  pending: string[];
}

export const BENCH_STATUS_WORDS: Record<BenchStatus, string> = { pass: 'Passed', fail: 'Failed', notRun: 'Not run', stale: 'Out of date' };

/** These stop a robot. The page speaks up soon, and the request stays on its way: a stop that comes late still helps. */
const isStop = (action: string, body: Record<string, unknown>): boolean => action === 'disable' || action === 'team-stop' || action === 'bench-abort' || body.mark === 'stop';

/** Sends one action, and never waits for ever. A press that got stuck can still arrive after its answer was given up, so it says when it was made: the core starts no robot for an old one. */
async function send(action: string, body: Record<string, unknown>): Promise<unknown> {
  const path = `/api/robot/${action}`;
  const stop = isStop(action, body);
  const signal = stop ? saveSignal() : endAfter(saveLimit(path, body), saveSignal());
  const answer = fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(stop ? body : { ...body, pressedAt: coreNow() }), signal }).then((res) => res.json());
  if (!stop) return answer;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new DOMException('No answer', 'AbortError')), LINK_MS)));
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/** Sends one bench action. Resolves to the refusal to show, or the report to save. */
export async function benchAction(action: string, body: Record<string, unknown> = {}): Promise<{ says: string | null; report?: { name: string; mime: string; text: string } }> {
  try {
    const json = (await send(action, body)) as { ok: boolean; says?: string; report?: { name: string; mime: string; text: string } };
    if (!json.ok) return { says: json.says ?? 'OpenArena refused that bench action.' };
    return { says: null, ...(json.report ? { report: json.report } : {}) };
  } catch (err) {
    return { says: lost(err) };
  }
}

export interface RobotPanel {
  /** Goes back with every action that may start a robot, so one from before a stop is refused. */
  stops?: string;
  setting: { value: 'off' | 'test' | 'on'; transport: 'sim' | 'udp' | null; acknowledgedUnverified: boolean; changedAt: string | null; purpose?: 'bench' | 'practice' };
  badge: string | null;
  unverified: string;
  benchTestsPending: string[];
  adminCodeReady: boolean;
  modeDNote: string;
  transport: 'sim' | 'udp' | null;
  stations: RobotStationView[];
  says: string[];
  /** Mode D only: bench tests on one hub, or practice matches with a bench-passed hub. */
  purpose?: 'bench' | 'practice' | null;
  /** The hub panel for the engine's link or a running bench test's link. */
  hub?: HubPanel | null;
  bench?: BenchPanel | null;
  gate?: BenchGatePanel | null;
}

export async function fetchRobot(signal?: AbortSignal): Promise<RobotPanel> {
  const res = await fetch('/api/robot', { cache: 'no-store', signal: readSignal(signal) });
  if (!res.ok) throw new Error(`robot ${res.status}`);
  return (await res.json()) as RobotPanel;
}

/** Sends one robot action: the sentence to show when the core refused it, or null, and what to say when it acted but the event log does not have it yet. */
export async function robotAction(action: string, body: Record<string, unknown> = {}): Promise<{ refused: string | null; notSaved: string | null }> {
  try {
    const json = (await send(action, body)) as { ok: boolean; says?: string; saved?: boolean };
    if (!json.ok) return { refused: json.says ?? 'OpenArena refused that robot action.', notSaved: null };
    return { refused: null, notSaved: json.saved === false ? 'Done, but not saved to the event log yet.' : null };
  } catch (err) {
    return { refused: lost(err), notSaved: null };
  }
}

const NO_ANSWER = 'OpenArena did not answer. It is not known whether this worked. If a robot is moving, call for the team STOP and a staff power cut.';
const lost = (err: unknown): string => (isLate(err) ? NO_ANSWER : CORE_UNREACHABLE);
const CORE_UNREACHABLE = 'OpenArena could not reach the core. If a robot is moving, call for the team STOP and a staff power cut.';

/** What one Stop All press did, station by station. Never says a robot stopped: the tiles show that. */
export interface StopAllOutcome {
  /** Stations whose STOP could not be sent, each with its reason, or a Stop All for a waiting event that is not saved. Shown as errors. */
  refused: string[];
  /** The line to show when nothing was refused. */
  says: string;
  /** How many matches it stopped. */
  stopped?: number | undefined;
}

/** The matches a Stop All stopped, and who decides next when that is the Official (an override). Empty when none. */
export function stoppedMatchesLine(aborted: readonly string[], overrides: readonly string[]): string {
  if (aborted.length === 0) return '';
  const names = aborted.map((k) => {
    const p = parseMatchKey(k);
    return p ? matchName({ ...p, matchKey: k }) : k;
  });
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]!}`;
  return `${list} ${names.length === 1 ? 'is' : 'are'} stopped.${overrides.length > 0 ? ' The head referee decides what happens next: replay it, score what was played, or unload it.' : ''}`;
}

const TELL_DRIVERS = 'Tell every drive team to stop its robot now.';
/** OpenArena has no link to the robots, so a stop here never stopped one. */
export const ROBOTS_BY_HAND = `OpenArena does not control the robots. ${TELL_DRIVERS}`;

export async function stopAll(): Promise<StopAllOutcome> {
  try {
    const json = (await sendStopAll()) as { ok: boolean; says?: string; stops?: Array<{ queued: boolean; says: string }>; aborted?: string[]; overrides?: string[]; saved?: boolean; waits?: { saved: boolean; says: string }; later?: boolean; note?: string };
    if (!json.ok) return { refused: [json.says ?? 'OpenArena refused Stop All.'], says: '' };
    // A start pressed from here on is after this stop, so it must carry the new `stops`.
    globalThis.window?.dispatchEvent?.(new Event(STATE_NOW_EVENT));
    const stops = json.stops ?? [];
    const refused = stops.filter((s) => !s.queued).map((s) => s.says);
    const line = stoppedMatchesLine(json.aborted ?? [], json.overrides ?? []);
    const stopped = `${line ? ` ${line}` : ''}${json.note ? ` ${json.note}` : ''}`;
    if (json.later) return { refused: [`Stop All arrived late, after a restart.${stopped} What runs now started after you pressed it, so it was not stopped. To stop it, press Stop All again.`], says: '' };
    // The Events home, while an event with a running match waits to open.
    if (stops.length === 0 && json.waits?.saved === false) return { refused: [json.waits.says], says: '' };
    const unsaved = json.saved === false ? ' The stop is not saved to the event log yet.' : '';
    if (stops.length === 0) return { refused, stopped: json.aborted?.length || undefined, says: `${json.waits?.says ?? `${line || 'No match is running now.'}${json.note ? ` ${json.note}` : ''} ${ROBOTS_BY_HAND}`}${unsaved}` };
    return { refused, says: `Stop All sent. Watch each tile for STOP received and OpMode ended.${stopped} ${TELL_DRIVERS}` };
  } catch {
    return { refused: [CORE_UNREACHABLE], says: '' };
  }
}

export const LATCH_WORDS: Record<RobotStationView['latch'], string> = {
  none: 'No latch',
  untilTeleop: 'Latched until TeleOp',
  match: 'Latched for this match',
};

/** The periods and causes of robocol, in words. One that is not here shows as it is. */
export const PERIOD_WORDS: Record<string, string> = {
  beforeGo: 'Before GO',
  auto: 'AUTO',
  autoEndWindow: 'End of AUTO',
  transition: 'Between AUTO and TeleOp',
  teleop: 'TeleOp',
  afterMatch: 'After the match',
} satisfies Record<StopPhase, string>;
export const LATCH_CAUSE_WORDS: Record<string, string> = {
  teamStopAuto: 'team STOP in AUTO',
  teamStopTeleop: 'team STOP in TeleOp',
  stopAll: 'Stop All',
  operatorDisable: 'stopped from OpenArena',
  escalation: 'the robot did not confirm STOP',
  openArenaWatchdog: 'the relay lost OpenArena',
  dsSilence: 'the Driver Station went silent',
} satisfies Record<LatchCause, string>;

/** The OpMode on a robot. The stop OpMode is no name for a person, and it runs while the robot stands still. */
export function opModeWords(opMode: { name: string; state: string } | null): string {
  if (!opMode) return 'None';
  return opMode.name === '$Stop$Robot$' ? 'Stopped' : `${opMode.name} (${opMode.state === 'init' ? 'INIT' : opMode.state})`;
}
