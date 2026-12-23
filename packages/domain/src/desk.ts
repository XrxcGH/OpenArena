/**
 * The setup dashboard's contract between the core and the operator UI:
 * what the desk sees (DeskInfo), and the pure rules the core enforces and
 * the UI shows before a save (wizard completeness, the mode switch, network
 * categories, and the team importer). Every refusal is one plain sentence.
 */

import type { FieldMode } from '@openarena/event-log';
import type { EventSettings, HostKind, NetworkBinding, NetworkCategory, RobotControlSetting } from './event.js';
import { RESERVED_PORTS } from './event.js';
import { isInProgress } from './match.js';
import { says } from './messages.js';
import type { Role } from './roles.js';
import type { OpenArenaState } from './state.js';
import { TEAM_CSV_COLUMNS, emptyTeam, type Team } from './team.js';

// ---------------------------------------------------------------------------
// What the operator UI reads from GET /api/desk
// ---------------------------------------------------------------------------

/** event.json: the event settings plus when the wizard finished. */
export interface StoredEvent extends EventSettings {
  wizardCompletedAt: string | null;
}

export interface ProgramChoice {
  programId: string;
  displayName: string;
  fieldSystems: Array<{ source: string; label: string }>;
  teamNumberRule: string;
  teamNumberPattern: string;
}

export interface PackChoice {
  packId: string;
  programId: string;
  gameName: string;
  seasonLabel: string;
  fictional: boolean;
}

export interface RoleStatus {
  role: Exclude<Role, 'viewer'>;
  label: string;
  sessions: number;
}

export interface SessionInfo {
  /** Short, opaque session reference (never the token). */
  ref: string;
  role: Role;
  /** Short device reference. */
  device: string;
  address: string;
  startedAt: string;
  expiresAt: string;
  /** The scorer station this session holds, if any. Absent from an older core. */
  station?: string | null;
}

export interface LockoutInfo {
  device: string;
  until: string;
  misses: number;
}

export interface LanEndpoint {
  address: string;
  category: NetworkCategory;
  /** The address tablets open, such as https://192.168.1.20:8720/. */
  url: string;
  listening: boolean;
  /** Why it is not listening; null when it is. */
  problem: string | null;
  /** The address was not on this computer when the core started, so a restart serves it once it is back. */
  goneAtStart?: boolean;
}

export interface InterfaceInfo {
  name: string;
  address: string;
  /** What OpenArena guesses this network is (rule 3 of the network categories). */
  looksLikeField: boolean;
}

/** Why devices need a new certificate that nobody planned: a safer kind, or the files of the last one were lost. */
export type CertificateWhy = 'upgraded' | 'lost';

export interface LanInfo {
  port: number;
  /** The desk machine's own address for the operator UI. */
  loopbackUrl: string;
  endpoints: LanEndpoint[];
  interfaces: InterfaceInfo[];
  tls: {
    /** SHA-256 fingerprint of the server certificate, colon-separated hex. */
    serverFingerprint: string | null;
    /** SHA-256 fingerprint of OpenArena's local certificate authority, which devices install. */
    caFingerprint: string | null;
    createdAt: string | null;
    expiresAt: string | null;
    /** When the authority devices install ends. Absent from an older core. */
    authorityExpiresAt?: string | null;
    /** The first start after this makes a new authority, and every device needs setting up again. Absent from an older core. */
    authorityRenewsAt?: string | null;
    /** When a new authority took the place of one devices may have installed, until the desk says every device is set up. Absent from an older core. */
    authorityReplacedAt?: string | null;
    /** The name of the certificate devices install, as they list it. Absent from an older core. */
    authorityName?: string | null;
    /** Why a new authority took over when no notice came before it. Absent from an older core. */
    authorityWhy?: CertificateWhy | null;
    /** True when the authority is due for renewal but stays for an event. Absent from an older core. */
    authorityHeld?: boolean;
    /** While the certificate from beta 7 or older still serves an event: when that ends. Absent from an older core. */
    oldAuthorityUntil?: string | null;
    /** True when the old authority key could not be removed from this computer. Absent from an older core. */
    oldKeyLeft?: boolean;
    /** Addresses of devices that refused the certificate since OpenArena started. Absent from an older core. */
    refused?: string[];
  };
  /** True when settings changed and the core must restart to serve them (restartReasons is not empty). */
  restartNeeded: boolean;
  /** What a restart would put into effect, so the notice can say which change it is for. */
  restartReasons: RestartReason[];
}

/**
 * Why the core needs a restart: the networks or the port changed on the Displays page, a network the core
 * was set to serve came back after it started, or setup changed the event (its log opens at the restart).
 */
export type RestartReason = 'network' | 'port' | 'networkBack' | 'event' | 'eventSwitch';

export type SourceState = 'absent' | 'off' | 'connecting' | 'live' | 'stale' | 'changed' | 'needsApproval' | 'failed';

export interface SourceHealthRow {
  id: string;
  name: string;
  kind: string;
  state: SourceState;
  /** One line that says why this row is in this state. */
  says: string;
  lastGoodAt: string | null;
  eventsPerMinute: number;
  errors10m: number;
  /** Domains it feeds, for the tier column. */
  domains: string[];
}

/**
 * Below this much free space the status bar and Sources and health warn: 2 GB. That covers many event days of
 * event log, snapshots, and one backup copy. A fixed amount, not a share of the drive, so the warning means the
 * same thing on a 128 GB laptop and a 2 TB desktop.
 */
export const DISK_LOW_BYTES = 2 * 1024 ** 3;

/** A log file damaged part way. OpenArena never rewrites it: a new file goes on from the last good entry. */
export interface LogDamage {
  file: string;
  /** 0 when no entry in it could be read. */
  lastGoodSeq: number;
  lastGoodAt: string | null;
  /** The last entry a snapshot or a backup says it had. Absent when nothing says more was in it. */
  missingThrough?: number;
  /** Matches with a result there that the event does not have now, in the short form. */
  missingMatches?: string[];
  /** The backup that has the most of the missing entries. Only a person restores it. */
  backup?: { name: string; path: string; writtenAt: string | null; throughSeq: number } | null;
  /** The event has newer entries that a restore of this backup would take out, or another backup has more. Nobody should restore this one. */
  onlyLook?: boolean;
  /** The backup folder could not be read, so there may be a backup that has them. */
  backupsUnread?: boolean;
}

/** A setup file that was damaged at start. OpenArena keeps it under another name and goes on with a new one. */
export interface SetupRepair {
  file: string;
  /** The damaged file's name in the event folder now. */
  keptAs: string;
  /** True when the event log had a copy; false when the new file is empty. */
  fromLog: boolean;
}

export interface CoreHealth {
  startedAt: string;
  lastSeq: number;
  logOk: boolean;
  /** Stop All, match end, and emergency banner changes in force but not in the log yet. Absent from an older core. */
  unsaved?: number;
  /** False when a restart now would lose them: no other disk took a copy. Absent from an older core. */
  unsavedKept?: boolean;
  /** Log files that could not be read to the end at start, and the last good entry in each. Absent from an older core. */
  logDamage?: LogDamage[];
  /** Setup files this start found damaged and replaced. Absent from an older core. */
  setupRepairs?: SetupRepair[];
  /** False while the snapshot that speeds up a start cannot be written. The log still holds everything. Absent from an older core. */
  snapshotOk?: boolean;
  loopLagMs: number;
  maxLoopLagMs: number;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  screensConnected: number;
  lastBackupAt: string | null;
  /** Core restarts the desktop app made in the last 10 minutes; null when run without the desktop app. */
  restarts: number | null;
}

export interface DeskInfo {
  version: string;
  dataDir: string;
  event: StoredEvent | null;
  teams: Team[];
  /** Changes with the team list. A save sends the one its page started from. Absent from an older core. */
  teamsVersion?: string;
  programs: ProgramChoice[];
  packs: PackChoice[];
  app: {
    port: number;
    bindings: NetworkBinding[];
    experimental: { ftcRobotControlUnverified: boolean };
  };
  /** The one admin code: whether it is set, and whether it is still the default. */
  adminCode: { set: boolean; isDefault: boolean };
  roles: RoleStatus[];
  /** The role this browser is signed in as, if any. */
  session: { role: Role; expiresAt: string } | null;
  sessions: SessionInfo[];
  lockouts: LockoutInfo[];
  lan: LanInfo;
  sources: SourceHealthRow[];
  health: CoreHealth;
  wizard: { needed: boolean; missing: string[] };
  /** The events on this computer (the Events home, the File menu). Absent from an older core. */
  library?: EventLibraryInfo;
  /** A sentence when the codes file cannot be read (no one can sign in) or was read from its copy. Absent from an older core. */
  accessFault?: string | null;
  /** Whether this browser is the desk without a session, and why. Absent from an older core. */
  deskAccess?: { trusted: boolean; window: boolean; trustBrowsers: boolean; windowRequired: boolean };
  /** Live feed sockets by surface. Absent from an older core. */
  screens?: ScreenSeen[];
}

/** Which surface a live feed socket belongs to, from its ?surface= query. */
export type ScreenKind = 'display' | 'timer' | 'pit' | 'testcard' | 'score' | 'ref' | 'front' | 'other';

/** One open live feed socket, for the ready check. */
export interface ScreenSeen {
  kind: ScreenKind;
  station: string | null;
  field: string | null;
  address: string;
  since: string;
  /** A field timer only: whether its sound can be heard. Absent until it says, and from an older page. */
  sound?: boolean;
}

/** One event folder on this computer, as the Events home lists it. Never another event's log. */
export interface EventSummary {
  /** The folder name, such as 2026-12-21-1 (never a name, so no venue or person is in a path). */
  id: string;
  name: string;
  shortName: string;
  eventKey: string;
  programId: string;
  startDate: string;
  endDate: string;
  fieldSystemMode: FieldMode | null;
  official: boolean;
  /** ready: setup finished. setup: the wizard is not finished. damaged: event.json cannot be read. */
  status: 'ready' | 'setup' | 'damaged';
  /** Another listed event has the same event key. */
  keyClash: boolean;
  lastOpenedAt: string | null;
  lastChangedAt: string | null;
  /** This event is open now. */
  current: boolean;
  archived: boolean;
  path: string;
  /** Hidden copies of this event kept before a restore. Deleting the event deletes them too. Absent from an older core. */
  restoreCopies?: number;
  /** Another event on this computer has the same name and dates. Absent from an older core. */
  sameName?: boolean;
  /** A restore moved this folder aside. It is listed on its own unless its logs show that another listed event has everything in it. */
  movedAside?: boolean;
  /** When the restore moved it aside. */
  keptAt?: string;
  /** Matches with a committed score, or null when a log could not be read. Only for a folder a restore moved aside and the event it came from. */
  matchesScored?: number | null;
}

/** What a backup holds next to the event it is a backup of. */
export interface BackupCompare {
  /** The event holds results or changes the backup does not, or part of its log cannot be read. */
  behind: boolean;
  /** Matches with a committed score. Null when a log could not be read. */
  backupScored: number | null;
  eventScored: number | null;
  /** The matches whose score in the event is not in the backup. */
  missingMatches: string[];
  /** When the first entry the backup does not have was written. */
  missingSince: string | null;
}

/** What the delete dialog says is lost, and what is kept. */
export interface EventDeleteDetails {
  /** Matches with a committed score, in this event and its copies, practice matches included. Null when a log could not be read. */
  matchesScored: number | null;
  lastChangedAt: string | null;
  /** Where backups go now, or null. */
  backupFolder: string | null;
  /** The backup there that holds the most of this event, or null when there is none. unproven: it has this event's key, but the event's log is too damaged to match them. compare is absent from an older core. */
  backup: { path: string; writtenAt: string | null; unproven?: boolean; compare?: BackupCompare } | null;
}

/** What the desk knows about the event library without scanning folders. */
export interface EventLibraryInfo {
  /** False when this run opens one pinned folder (OPENARENA_DATA_DIR, tests, the demo). */
  enabled: boolean;
  /** Why switching is off, when it is. */
  pinnedSays: string | null;
  /** No event is open: the Events home shows. */
  home: boolean;
  root: string | null;
  /** Where backups go, when known. Absent from an older core. */
  backupFolder?: string | null;
  currentId: string | null;
  /** The last events opened, newest first, at most 5. */
  recent: Array<Pick<EventSummary, 'id' | 'name' | 'eventKey' | 'startDate' | 'endDate' | 'movedAside'>>;
  /** Another event was chosen; the core restarts to open it. */
  restartPending: boolean;
  /** An emergency kept this event open after another one was chosen. Absent from an older core. */
  switchCalledOff?: boolean;
  /** No event on this computer has finished setup yet. */
  firstEvent: boolean;
  /** Why the event of this start did not open, so the Events home is open instead. Absent from an older core. */
  openFailed?: string | null;
}

// ---------------------------------------------------------------------------
// Wizard
// ---------------------------------------------------------------------------

/** The wizard's steps, in order (first-run wizard, steps 1 to 7). */
export const WIZARD_STEPS = ['adminCode', 'host', 'program', 'event', 'network', 'teams', 'ready'] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

export const WIZARD_STEP_LABELS: Record<WizardStep, string> = {
  adminCode: 'Admin code',
  host: 'Whose event',
  program: 'Program and mode',
  event: 'Name and dates',
  network: 'Network',
  teams: 'Teams',
  ready: 'Ready check',
};

/** A blank event for the wizard. Settings with no default stay null until a person chooses. */
export function blankEvent(): StoredEvent {
  return {
    eventKey: '',
    name: '',
    shortName: '',
    startDate: '',
    endDate: '',
    timeZone: '',
    programId: '',
    seasonPackId: '',
    eventTier: 'standard',
    fieldSystemMode: null,
    fieldSystemSource: null,
    official: false,
    hostKind: 'groundworkInHouse',
    hostName: '',
    venueName: null,
    playoffFormat: null,
    allianceCount: null,
    fields: [{ fieldId: 'field1', label: 'Field 1' }],
    tables: [],
    language: 'en',
    scorerStations: [],
    backupLocationLabel: null,
    robotControl: 'off',
    fieldLeadRefs: {},
    safetyTestRecords: [],
    groundworkCredit: true,
    wizardCompletedAt: null,
  };
}

/** What the wizard still needs, one sentence each. Empty when the event can finish setup. */
export function wizardMissing(event: Partial<StoredEvent> | null, adminCodeSet: boolean): string[] {
  const missing: string[] = [];
  if (!adminCodeSet) missing.push('Set the admin code.');
  if (!event) return [...missing, 'Choose whose event this is.', 'Choose the program and season pack.', 'Choose the field system mode.', 'Name the event.'];
  if (!event.hostKind) missing.push('Choose whose event this is.');
  if (!event.programId) missing.push('Choose the program.');
  if (!event.seasonPackId) missing.push('Choose the season pack.');
  if (!event.fieldSystemMode) missing.push('Choose the field system mode: linked or all-in-one.');
  if (event.fieldSystemMode === 'linked' && !event.fieldSystemSource) missing.push('Choose which field system runs the matches.');
  if (event.fieldSystemMode === 'allInOne' && event.official) missing.push(says('mode.officialLinkedOnly'));
  for (const p of eventSettingsProblems(event)) missing.push(p);
  return missing;
}

const EVENT_KEY = /^[a-z0-9][a-z0-9-]{1,39}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Field-level problems with event settings, one sentence each. */
export function eventSettingsProblems(e: Partial<EventSettings>): string[] {
  const p: string[] = [];
  if (!e.name || e.name.trim().length === 0) p.push('Give the event a name.');
  else if (e.name.length > 80) p.push('The event name is at most 80 characters.');
  if (!e.eventKey || !EVENT_KEY.test(e.eventKey)) p.push('The event key is 2 to 40 lowercase letters, digits, or dashes, starting with a letter or digit.');
  if (!e.shortName || e.shortName.trim().length === 0) p.push('Give the event a short name for score bars.');
  else if (e.shortName.length > 12) p.push('The short name is at most 12 characters, so it fits on score bars.');
  if (!e.startDate || !DATE.test(e.startDate)) p.push('Pick the first day of the event.');
  if (!e.endDate || !DATE.test(e.endDate)) p.push('Pick the last day of the event.');
  if (e.startDate && e.endDate && DATE.test(e.startDate) && DATE.test(e.endDate) && e.endDate < e.startDate) p.push('The last day cannot be before the first day.');
  if (!e.timeZone || !isValidTimeZone(e.timeZone)) p.push('Pick the event time zone.');
  if (e.fields && e.fields.length === 0) p.push('An event needs at least one field.');
  if (e.fields) {
    const ids = new Set<string>();
    for (const f of e.fields) {
      if (!/^[a-z0-9][a-z0-9-]{0,15}$/.test(f.fieldId)) p.push(`Field id "${f.fieldId}" must be lowercase letters, digits, or dashes.`);
      if (ids.has(f.fieldId)) p.push(`Two fields share the id "${f.fieldId}".`);
      ids.add(f.fieldId);
      if (!f.label.trim()) p.push(`Field ${f.fieldId} needs a label.`);
    }
  }
  return p;
}

/** Turns an event name into a key suggestion, such as "Shop Scrimmage 1" to "shop-scrimmage-1". */
export function suggestEventKey(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export const HOST_KIND_LABELS: Record<HostKind, string> = {
  groundworkInHouse: 'A Groundwork in-house event (closed, crew and invited teams)',
  groundworkPublic: 'A Groundwork event open to the public',
  teamHostedPractice: 'A practice hosted by a team',
  otherHost: 'An event hosted by someone else',
};

// ---------------------------------------------------------------------------
// Field system mode (the badge is in messages.ts)
// ---------------------------------------------------------------------------

export const MODE_CHOICES: Array<{ mode: FieldMode; answer: string }> = [
  { mode: 'linked', answer: 'Yes: it scores the matches. This beta cannot read it yet' },
  { mode: 'allInOne', answer: 'No: OpenArena runs and scores the matches' },
];

/** The match that blocks a mode switch, if any: loaded, running, in scoring or review, or committed and not posted. */
export function matchBlockingModeSwitch(state: OpenArenaState): string | null {
  for (const key of state.matches.order) {
    const r = state.matches.byKey[key];
    if (r && isInProgress(r.state)) return key;
  }
  for (const [key, r] of Object.entries(state.matches.byKey)) if (isInProgress(r.state)) return key;
  return null;
}

/** Why a mode switch is refused, or null when it may go ahead. */
export function modeSwitchRefusal(state: OpenArenaState, event: Pick<EventSettings, 'official' | 'fieldSystemMode'>, target: FieldMode, fieldSystem: string | null, reason: string): string | null {
  if (target === 'allInOne' && event.official) return says('mode.officialLinkedOnly');
  if (event.fieldSystemMode === target) return `This event is already in ${target === 'linked' ? 'linked' : 'all-in-one'} mode.`;
  const blocking = matchBlockingModeSwitch(state);
  if (blocking) return `The mode cannot change while match ${blocking} is loaded, running, or under review. Post, abort, or unload it first.`;
  if (target === 'linked' && !fieldSystem) return 'Choose which field system runs the matches.';
  if (reason.trim().length < 4) return 'Type a reason for the switch. It goes in the audit log.';
  if (reason.length > 200) return 'Keep the reason to 200 characters.';
  return null;
}

/** What a switch changes, for the confirmation screen. */
export function modeSwitchEffects(target: FieldMode, fieldSystemLabel: string | null): string[] {
  if (target === 'allInOne') {
    return [
      'OpenArena becomes the scorer of record. Results commit on the head referee panel.',
      'Field adapters for match state, scores, schedule, rankings, and alliances are turned off.',
      'Results already read from the field system stay, each still marked with its source.',
      `Operator screens show "All-in-one: OpenArena scores this event".`,
    ];
  }
  const name = fieldSystemLabel ?? 'the field system';
  return [
    `${name} becomes the scorer of record. OpenArena never changes it.`,
    says('mode.noAdapter'),
    'Scorer tablets and the head referee panel stop taking scores.',
    'Entries not yet committed move to the held list, marked "Not committed: the event switched to linked mode", and never air.',
    'Committed results stay in the log unchanged.',
    `Operator screens show "Linked: ${name} runs the field".`,
  ];
}

// ---------------------------------------------------------------------------
// Robot control setting on the event (the gates are in robot.ts)
// ---------------------------------------------------------------------------

export const ROBOT_CONTROL_LABELS: Record<RobotControlSetting, string> = {
  off: 'Off',
  test: 'Test: adults only',
  on: 'On',
};

// ---------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------

export const NETWORK_CATEGORY_LABELS: Record<NetworkCategory, string> = {
  production: 'Production (the desk, screens, and tablets)',
  venue: 'Venue network (with the venue\'s written OK)',
  teamFacing: 'Team-facing (team connections only)',
  field: 'Field or robot network',
};

function ipv4ToInt(a: string): number | null {
  const parts = a.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const v = Number(part);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

function inCidr(address: string, base: string, bits: number): boolean {
  const a = ipv4ToInt(address);
  const b = ipv4ToInt(base);
  if (a === null || b === null) return false;
  const size = 2 ** (32 - bits);
  return Math.floor(a / size) === Math.floor(b / size);
}

/** FRC's field network and FTC robot Wi-Fi are always treated as field networks. */
export function looksLikeFieldNetwork(address: string): boolean {
  return inCidr(address, '10.0.100.0', 24) || inCidr(address, '192.168.43.0', 24);
}

export function isLoopbackAddress(address: string): boolean {
  return address === '127.0.0.1' || address === '::1';
}

/** Problems with the network bindings, one sentence each. Field networks need an explicit acknowledgement. */
export function networkProblems(bindings: NetworkBinding[], available: string[], port: number, fieldAcknowledged: boolean): string[] {
  const p: string[] = [];
  if (!Number.isInteger(port) || port < 1024 || port > 65535) p.push('The port is a whole number from 1024 to 65535.');
  else if (RESERVED_PORTS.includes(port)) p.push(says('net.portReserved'));
  const seen = new Set<string>();
  for (const b of bindings) {
    if (seen.has(b.address)) p.push(`${b.address} is listed twice.`);
    seen.add(b.address);
    if (isLoopbackAddress(b.address)) continue;
    if (ipv4ToInt(b.address) === null) p.push(`${b.address} is not an IPv4 address.`);
    else if (!available.includes(b.address)) p.push(`${b.address} is not a network on this computer.`);
    if (b.category === 'teamFacing') p.push(says('net.teamFacingLater'));
    if ((b.category === 'field' || looksLikeFieldNetwork(b.address)) && !fieldAcknowledged) p.push(`${b.address}: ${says('net.fieldNetwork')}`);
  }
  return p;
}

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

/** Splits one CSV line, honoring double quotes. */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

export interface TeamImport {
  teams: Team[];
  problems: string[];
}

/**
 * Reads a team CSV. The header must use only the known columns (any other
 * column is refused by name) and must include `number`. Team numbers are
 * checked against the program's rule.
 */
export function parseTeamsCsv(csv: string, programId: string, numberPattern: string, numberRule: string): TeamImport {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { teams: [], problems: ['The file is empty.'] };
  const header = splitCsvLine(lines[0]!).map((h) => h.trim());
  const known = new Set<string>(TEAM_CSV_COLUMNS);
  const unknown = header.filter((h) => !known.has(h));
  if (unknown.length > 0) {
    return { teams: [], problems: [`OpenArena does not know the column${unknown.length > 1 ? 's' : ''} ${unknown.map((u) => `"${u}"`).join(', ')}. Use only: ${TEAM_CSV_COLUMNS.join(', ')}.`] };
  }
  if (!header.includes('number')) return { teams: [], problems: ['The first line must name the columns, and one must be "number".'] };
  const teams: Team[] = [];
  const problems: string[] = [];
  lines.slice(1).forEach((line, i) => {
    const cells = splitCsvLine(line);
    const team = emptyTeam('', programId);
    header.forEach((h, j) => {
      (team as unknown as Record<string, string>)[h] = cells[j] ?? '';
    });
    const p = teamProblems(team, numberPattern, numberRule);
    if (p.length > 0) problems.push(`Line ${i + 2}: ${p.join(' ')}`);
    else teams.push(team);
  });
  const dup = duplicateNumbers(teams);
  if (dup.length > 0) problems.push(`Team ${dup.join(', ')} appear${dup.length > 1 ? '' : 's'} more than once.`);
  return { teams, problems };
}

export function duplicateNumbers(teams: Team[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const t of teams) {
    if (seen.has(t.number)) dup.add(t.number);
    seen.add(t.number);
  }
  return [...dup];
}

export function teamProblems(team: Team, numberPattern: string, numberRule: string): string[] {
  const p: string[] = [];
  if (!new RegExp(`^(?:${numberPattern})$`).test(team.number)) p.push(numberRule);
  if (team.displayName.length > 80) p.push(`Team ${team.number}: the name is at most 80 characters.`);
  if (team.shortName.length > 16) p.push(`Team ${team.number}: the short name is at most 16 characters.`);
  for (const k of ['pronunciation', 'city', 'region', 'pitLocation', 'notes'] as const) {
    if (team[k].length > 200) p.push(`Team ${team.number}: ${k} is at most 200 characters.`);
  }
  return p;
}

/** Writes teams back to CSV with the known columns. */
export function teamsToCsv(teams: Team[]): string {
  const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const rows = teams.map((t) => TEAM_CSV_COLUMNS.map((c) => esc(String(t[c] ?? ''))).join(','));
  return `${[TEAM_CSV_COLUMNS.join(','), ...rows].join('\n')}\n`;
}
