/** What the operator UI reads from GET /api/desk (DeskInfo). */

import type { FieldMode } from '@openarena/event-log';
import type { ScreenGroup } from './crowd.js';
import type { EventSettings, NetworkBinding, NetworkCategory } from './event.js';
import type { Role } from './roles.js';
import type { ScreenBreak } from './screen-times.js';
import type { Team } from './team.js';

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
  /** Set for the desk on a second computer: what it calls itself. */
  desk?: string;
}

/** The desk on a second computer, as the desk page shows it. */
export interface SecondDeskInfo {
  on: boolean;
  /** This page is a second desk: its name. Null on the OpenArena computer. */
  here: string | null;
}

export const WRONG_CODES_MS = 10 * 60_000;
/** From this many wrong codes in WRONG_CODES_MS the desk warns. Below it, a person who mistypes is no alarm. */
export const WRONG_CODES_ALARM = 30;

export interface WrongCodesInfo {
  count: number;
  addresses: number;
  /** The admin code is hard to guess, so the desk does not ask for a longer one. */
  strong?: boolean;
}

/** What the desk says about wrong codes: the admin code and the head referee PIN together. */
export function wrongCodesSays({ count, addresses, strong }: WrongCodesInfo): string {
  const seen = `${count} wrong ${count === 1 ? 'code' : 'codes'} in the last 10 minutes, from ${addresses} ${addresses === 1 ? 'address' : 'addresses'}.`;
  return count < WRONG_CODES_ALARM ? seen : `${seen} Someone may be guessing. ${strong ? 'Check who is on this network.' : 'Use a longer code.'}`;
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
 * Below this much free space the status bar and Sources and health warn. It covers many event days of event log,
 * snapshots, and one backup copy. A fixed amount, so the warning means the same thing on any size of drive.
 */
export const DISK_LOW_BYTES = 2 * 1024 ** 3;

/** A log file damaged part way. OpenArena never rewrites it: a new file goes on from the last good entry. */
export interface LogDamage {
  file: string;
  /** 0 when no entry in it could be read. */
  lastGoodSeq: number;
  lastGoodAt: string | null;
  /** The file is whole, but a backup of the same event has results it lacks: the two are the same up to `lastGoodSeq`. */
  parted?: boolean;
  /** The last entry a snapshot or a backup says it had. Absent when nothing says more was in it. */
  missingThrough?: number;
  /** Matches with a result there that the event does not have now, in the short form. */
  missingMatches?: string[];
  /** The backup that has the most of the missing entries. Only a person restores it. */
  backup?: { name: string; path: string; writtenAt: string | null; throughSeq: number } | null;
  /** The event has newer entries that a restore of this backup would take out, or another backup has more. Nobody should restore this one. */
  onlyLook?: boolean;
  /** The team list or the event settings are not as in that backup, so a restore takes changes out. */
  setupChanged?: boolean;
  /** The backup folder could not be read, so there may be a backup that has them. */
  backupsUnread?: boolean;
  /** The desk chose to play on without these results, so a start does not ask again. */
  goOn?: boolean;
  /** A person confirmed that these results are lost, so nothing warns of them any more. */
  confirmedLost?: boolean;
}

/** A setup file of the event or of this computer that was damaged, missing, or empty at start. OpenArena keeps a damaged one under another name and goes on with a new one. */
export interface SetupRepair {
  file: string;
  /** The damaged file's name in its folder now. Null when it was missing or empty. */
  keptAs: string | null;
  /** True when the event log had a copy; false when the new file is empty. */
  fromLog: boolean;
  /** event.json had another event level than the one every saved result was counted by. The log's one is used again. */
  level?: { was: string; now: string };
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
  /** True when no start and no later backup could compare this event with its backups yet. Absent from an older core. */
  backupsUnread?: boolean;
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
  /** The wrong codes of the last 10 minutes, or null for none. Absent from an older core. */
  wrongCodes?: WrongCodesInfo | null;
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
  /** Absent from an older core. A second desk gets no folder paths: they are empty. */
  secondDesk?: SecondDeskInfo;
  /** The lunch or break of the day plan that is on now, as the screens have it. Absent from an older core. */
  plannedBreak?: ScreenBreak | null;
  /** The core runs a made-up event of the simulator. It was started as one, so no real event ever has this. */
  simulation?: true;
}

/** Which surface a live feed socket belongs to, from its ?surface= query. */
export type ScreenKind = 'display' | 'timer' | 'pit' | 'testcard' | 'score' | 'ref' | 'front' | 'other';

/** One open live feed socket, for the ready check. */
export interface ScreenSeen {
  kind: ScreenKind;
  station: string | null;
  field: string | null;
  /** What the host calls this screen, from its own address. */
  name?: string;
  address: string;
  since: string;
  /** A field timer only: whether its sound can be heard. Absent until it says, and from an older page. */
  sound?: boolean;
  /** What the page keeps on its own device, so the event can give this screen a name and a group. */
  id?: string;
  group?: ScreenGroup;
  /** What it draws, by its own word, and the number of the crowd item in it. Absent from an older page. */
  shows?: string;
  item?: number;
  /** The panel of its rotation that is up, and since when by the core's clock: the desk's picture shows the same. */
  turn?: string;
  turnFrom?: number;
  /** When it last said so, by the core's clock. It says it every few seconds. */
  showsAt?: number;
  /** What the desk calls it, also without a name: PIT SCREEN 2. */
  label?: string;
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
  /** Damaged, but the event log has a good copy of the settings, which opening the event puts back. */
  repairable?: boolean;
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
  /** The event's key could not be read, so OpenArena could not look for its backup. */
  backupUnknown?: boolean;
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
  /** The open event is a folder a restore moved aside, and when it did. Absent from an older core. */
  keptCopy?: { at?: string } | null;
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
