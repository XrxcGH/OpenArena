/**
 * The setup dashboard's API: the first-run wizard, event settings, teams,
 * roles and the admin code, sign-in, network settings, the experimental switch, the
 * field system mode switch, and the emergency banner and status cards.
 *
 * Every route is listed in routes.ts. Codes arrive only in POST bodies; a
 * POST from another site is refused; every refusal is one plain sentence.
 * Settings changes write `desk.config.changed` (never a code value).
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TLSSocket } from 'node:tls';
import { randomBytes } from 'node:crypto';
import { EMERGENCY_KINDS, type AnyEnvelope, type EmergencyKind, type EnvelopeInput, type EventType, type FieldMode, type Visibility } from '@openarena/event-log';
import {
  CODED_ROLES,
  DEFAULT_ADMIN_CODE,
  cleanCode,
  isEasyCode,
  CUSTOM_EMERGENCY_MAX,
  EMERGENCY_DEFAULT_TEXT,
  NO_QR_SIGN_IN,
  ROLES,
  ROLE_LABELS,
  blankEvent,
  emergencyMessageProblem,
  eventSettingsProblems,
  isLoopbackAddress,
  modeSwitchRefusal,
  networkProblems,
  parseTeamsCsv,
  matchName,
  robotsMayRun,
  says,
  teamProblems,
  duplicateNumbers,
  pitsFreedBy,
  wizardMissing,
  type DeskInfo,
  type InterfaceInfo,
  type LogDamage,
  type OpenArenaState,
  type NetworkBinding,
  type NetworkCategory,
  type RestartReason,
  type Role,
  type ScreenSeen,
  type StoredEvent,
  type Team,
} from '@openarena/domain';
import { NETWORK_DEVICES, SESSION_HOLD_MS, codeDevice, rolesOf, type AccessStore, type CodeSource } from './access.js';
import { packChoices, profileFor, programChoices } from './catalog.js';
import { SetupWriteError, type EventStore } from './eventStore.js';
import { diskSpace, lastBackupAt, sourceRows } from './health.js';
import { interfaceInfo, type LanState } from './lan.js';
import { noteAuthorityTaken, noteDevicesSetUp } from './tls.js';
import { LogWriteError } from '../log.js';
import { LIBRARY_SAYS, type DeskEvents, type SwitchTarget } from './library.js';
import type { MachineSettings, MachineStore } from './machine.js';
import { createDeskTrust, type DeskTrust } from './trust.js';

export interface DeskDeps {
  version: string;
  dataDir: string;
  program: () => string;
  eventKey: () => string;
  machine: MachineStore;
  access: AccessStore;
  events: EventStore;
  state: () => OpenArenaState;
  recent: () => readonly AnyEnvelope[];
  append: (input: EnvelopeInput) => AnyEnvelope;
  /** For the emergency banner: on every screen first, then the log, now or once the disk works. */
  appendSafety: (input: EnvelopeInput) => AnyEnvelope;
  lan: () => LanState;
  /** The port this core is serving on now. */
  port: () => number;
  clients: Set<object>;
  /** Each live feed socket's surface, for the ready check. */
  screens?: () => ScreenSeen[];
  loop: () => { lagMs: number; maxLagMs: number };
  startedAt: string;
  restarts: number | null;
  /** The port came from the environment (or a test), not machine settings. */
  portExplicit?: boolean;
  /** The machine port once start is done, after a start that saves its port (OPENARENA_PORT_SAVE). The machine port at creation when absent. */
  bootPort?: () => number;
  /** False when LAN serving is turned off for this run (OPENARENA_LAN=0). */
  lanEnabled?: boolean;
  /** The networks on this computer now; interfaceInfo() when absent. Tests stand in for them. */
  interfaces?: () => InterfaceInfo[];
  /** False while the event log cannot write (a disk error on the last append); true when absent. */
  logOk?: () => boolean;
  /** How many Stop All and banner changes are in force but not in the log yet; none when absent. */
  unsaved?: () => number;
  /** True when a file beside the machine settings has them all, so a restart puts them back; true when absent. */
  unsavedKept?: () => boolean;
  /** Log files that could not be read to the end at start; none when absent. */
  logDamage?: () => LogDamage[];
  /** False while the snapshot cannot be written; true when absent. */
  snapshotOk?: () => boolean;
  /** Plain HTTP from this computer counts as the desk role. Tests that stand in for tablets on loopback turn it off. */
  loopbackIsDesk?: boolean;
  /** Which requests are the desk (desk/trust.ts). Absent: built from loopbackIsDesk with no window key, as before. */
  deskTrust?: DeskTrust;
  /** Called after event.json, teams.json, or the mode changes, so the event log catches up. */
  afterSetupChange?: () => void;
  /** Restarts the core once this answer is out. Null: no one can start this run again. */
  restart?: (() => void) | null;
  /** Called after the experimental robot control switch changes. */
  onExperimentalChange?: (on: boolean) => void;
  /** Problems a change to the team list would cause, such as dropping a scheduled team. */
  teamListProblems?: (teams: Team[]) => string[];
  /** Problems with saved settings the scoring engine checks, such as scorer stations and the event tier. */
  settingsProblems?: (event: StoredEvent) => string[];
  /** The events on this computer and the switch between them. Absent: a pinned run that cannot switch. */
  eventsLib?: DeskEvents;
  now: () => Date;
}

type CodedRole = Exclude<Role, 'viewer'>;

interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  body: Record<string, unknown>;
  device: string;
  loopback: boolean;
  secure: boolean;
  session: { role: Role; roles: Role[]; expiresAt: string } | null;
  token: string | undefined;
  /** This request is the desk without a session: the OpenArena window, or a trusted browser on this computer. */
  deskTrusted: boolean;
  /** This request came from the OpenArena window. */
  deskWindow: boolean;
  /** Where a code came from, for the address and this-computer lockouts. */
  source: CodeSource;
}

type Handler = (ctx: Ctx) => Promise<void> | void;

const MAX_BODY = 1024 * 1024;

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        resolve(null);
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}

function json(ctx: Ctx, status: number, body: unknown): void {
  ctx.res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  ctx.res.end(JSON.stringify(body));
}

const refuse = (ctx: Ctx, status: number, sentence: string, extra: Record<string, unknown> = {}) => json(ctx, status, { ok: false, says: sentence, ...extra });
const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '');

function isLoopbackAddr(a: string | undefined): boolean {
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/** The served networks as one comparable string: each non-loopback address with its kind, sorted. */
const bindingsKey = (list: ReadonlyArray<{ address: string; category: NetworkCategory }>): string =>
  list
    .filter((b) => !isLoopbackAddress(b.address))
    .map((b) => `${b.address}/${b.category}`)
    .sort()
    .join(',');

/** The change is saved in its own file, but the event log has no line for it. */
class SavedNotLogged extends Error {
  constructor(cause: unknown) {
    super(says('log.savedNotLogged'), { cause });
  }
}

export function createDeskApi(deps: DeskDeps) {
  const routes = new Map<string, Handler>();
  const interfaces = deps.interfaces ?? interfaceInfo;
  const trust = deps.deskTrust ?? createDeskTrust({ loopbackIsDesk: deps.loopbackIsDesk !== false, windowKey: null, trustBrowsers: () => true });
  // The networks and port this core started with, for the restart reasons when LAN serving is off or the port is fixed.
  const createdPort = deps.machine.settings.port;
  const boot = { bindings: bindingsKey(deps.machine.settings.bindings), port: deps.bootPort ?? (() => createdPort) };
  const on = (method: 'GET' | 'POST', path: string, h: Handler) => routes.set(`${method} ${path}`, h);

  const write = <T extends EventType>(type: T, data: Record<string, unknown>, visibility: Visibility, by: string, append = deps.append) =>
    append({ program: deps.program(), eventKey: deps.eventKey(), source: 'openarena', confidence: 'authoritative', visibility, type, data, by } as EnvelopeInput);
  /** Runs a log write that follows a saved change. If the disk refuses it, the change itself stands, and the answer says so. */
  const afterSave = <T>(log: () => T): T => {
    try {
      return log();
    } catch (err) {
      throw err instanceof LogWriteError ? new SavedNotLogged(err) : err;
    }
  };
  const configChanged = (section: string, byRole: Role) => afterSave(() => write('desk.config.changed', { section, byRole }, 'private', byRole));
  const setupChanged = () => afterSave(() => deps.afterSetupChange?.());

  /** The admin's session, or a refusal. */
  const needAdmin = (ctx: Ctx): boolean => {
    if (ctx.session?.roles.includes('admin')) return true;
    refuse(ctx, deps.access.hasCode() ? 401 : 409, deps.access.hasCode() ? 'Sign in with the admin code first.' : says('access.adminCodeFirst'), { signIn: 'admin' });
    return false;
  };

  /** The Events home's lobby has no event, so setup routes refuse there. True when it refused. */
  const noEventOpen = (ctx: Ctx): boolean => {
    if (!deps.eventsLib?.home) return false;
    refuse(ctx, 409, LIBRARY_SAYS.noEvent);
    return true;
  };

  /** The desk role: the OpenArena window (or a trusted browser on this computer), or a desk session. */
  const needDesk = (ctx: Ctx): boolean => {
    if (ctx.deskTrusted || ctx.session?.roles.includes('desk')) return true;
    refuse(ctx, 401, ctx.loopback && trust.windowRequired ? 'This browser is not the OpenArena window. Sign in as Desk, or ask the admin to trust browsers on this computer.' : 'This needs the desk. Sign in as Desk with the admin code first.', { signIn: 'desk' });
    return false;
  };

  /** Step-up: the admin code typed again for changes that need it. */
  const stepUp = async (ctx: Ctx): Promise<boolean> => {
    const code = ctx.body.adminCode;
    if (typeof code !== 'string' || code.length === 0) {
      refuse(ctx, 403, says('access.adminCodeNeeded'));
      return false;
    }
    const r = await deps.access.check(codeDevice(ctx.req), code, ctx.source);
    if (!r.ok) {
      refuse(ctx, 403, r.says);
      return false;
    }
    return true;
  };

  /**
   * 2027 is public and some other codes are easy to guess, so none is the code
   * while robot control is on: for this event, or on this computer, where
   * another event may have it on. The refusal, or null.
   */
  const codeBlocked = (code: string): string | null => {
    if (!deps.machine.settings.experimental.ftcRobotControlUnverified && (deps.state().robot.setting?.value ?? 'off') === 'off') return null;
    if (cleanCode(code) === DEFAULT_ADMIN_CODE) return says('robot.noDefaultCode');
    return isEasyCode(code) ? says('robot.noEasyCode') : null;
  };

  // The cookie outlives the session by the hold, so a session held while a match is on a field keeps working.
  const sessionCookie = (ctx: Ctx, token: string, expiresAt: Date) => {
    const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - deps.now().getTime() + SESSION_HOLD_MS) / 1000));
    return `fs_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${ctx.secure ? '; Secure' : ''}`;
  };

  // -------------------------------------------------------------------------
  // Desk info
  // -------------------------------------------------------------------------

  const deskInfo = (ctx: Ctx): DeskInfo => {
    const state = deps.state();
    const event = deps.events.event;
    const lan = deps.lan();
    const port = deps.port();
    const programs = programChoices();
    const fieldSystemLabel = event?.fieldSystemSource ? (programs.find((p) => p.programId === event.programId)?.fieldSystems.find((f) => f.source === event.fieldSystemSource)?.label ?? event.fieldSystemSource) : null;
    const recent = deps.recent();
    const disk = diskSpace(deps.dataDir);
    const ms = deps.machine.settings;
    const ifaces = interfaces();
    const library = deps.eventsLib?.info();
    const restartReasons = restartReasonsFor(ms, lan.endpoints, ifaces, port, event);
    if (library?.restartPending) restartReasons.push('eventSwitch');
    return {
      version: deps.version,
      dataDir: deps.dataDir,
      event,
      teams: deps.events.teams,
      teamsVersion: deps.events.teamsVersion,
      programs,
      packs: packChoices(),
      app: { port: ms.port, bindings: ms.bindings, experimental: ms.experimental },
      adminCode: { set: deps.access.hasCode(), isDefault: deps.access.usesDefaultCode() },
      roles: deps.access.roleStatus(),
      session: ctx.session,
      sessions: deps.access.sessions(),
      lockouts: deps.access.lockouts(),
      lan: {
        port,
        loopbackUrl: `http://127.0.0.1:${port}/`,
        endpoints: lan.endpoints,
        interfaces: ifaces,
        tls: lan.tls
          ? { serverFingerprint: lan.tls.serverFingerprint, caFingerprint: lan.tls.caFingerprint, createdAt: lan.tls.createdAt, expiresAt: lan.tls.expiresAt, authorityExpiresAt: lan.tls.authorityExpiresAt, authorityRenewsAt: lan.tls.authorityRenewsAt, authorityReplacedAt: lan.tls.authorityReplacedAt, authorityName: lan.tls.authorityName, authorityWhy: lan.tls.authorityWhy, authorityHeld: lan.tls.authorityHeld, oldAuthorityUntil: lan.tls.oldAuthorityUntil, oldKeyLeft: lan.tls.oldKeyLeft, refused: [...lan.refused] }
          : { serverFingerprint: null, caFingerprint: null, createdAt: null, expiresAt: null },
        restartNeeded: restartReasons.length > 0,
        restartReasons,
      },
      sources: sourceRows(state, event, recent, fieldSystemLabel, deps.now().getTime()),
      health: {
        startedAt: deps.startedAt,
        lastSeq: state.meta.lastSeq,
        logOk: deps.logOk?.() ?? true,
        unsaved: deps.unsaved?.() ?? 0,
        unsavedKept: deps.unsavedKept?.() ?? true,
        logDamage: deps.logDamage?.() ?? [],
        setupRepairs: deps.events.repairs,
        snapshotOk: deps.snapshotOk?.() ?? true,
        loopLagMs: Math.round(deps.loop().lagMs),
        maxLoopLagMs: Math.round(deps.loop().maxLagMs),
        diskFreeBytes: disk.free,
        diskTotalBytes: disk.total,
        screensConnected: deps.clients.size,
        lastBackupAt: lastBackupAt(recent),
        restarts: deps.restarts,
      },
      wizard: { needed: !deps.events.setupComplete || !deps.access.hasCode(), missing: wizardMissing(event, deps.access.hasCode()) },
      ...(library ? { library } : {}),
      accessFault: deps.access.codesFault() ?? deps.access.codesNote(),
      deskAccess: { trusted: ctx.deskTrusted, window: ctx.deskWindow, trustBrowsers: ms.trustBrowsersOnThisComputer, windowRequired: trust.windowRequired },
      ...(deps.screens ? { screens: deps.screens() } : {}),
    };
  };

  /**
   * What a restart would put into effect. The saved networks are compared with the ones the core tried at start,
   * not only the ones it serves: a network that cannot serve (gone, a team tool running, a busy port) says why on
   * its Displays card, and a restart would not change it, so it is not a restart reason. The one exception is a
   * network that was gone at start and is back now.
   */
  const restartReasonsFor = (ms: MachineSettings, endpoints: DeskInfo['lan']['endpoints'], ifaces: InterfaceInfo[], port: number, event: StoredEvent | null): RestartReason[] => {
    const reasons: RestartReason[] = [];
    const changedSinceStart = Boolean(ms.networkChangedAt && ms.networkChangedAt > deps.startedAt);
    const want = bindingsKey(ms.bindings);
    const networkChanged = deps.lanEnabled !== false ? want !== bindingsKey(endpoints) : changedSinceStart && want !== boot.bindings;
    if (networkChanged) reasons.push('network');
    const portChanged = deps.portExplicit ? changedSinceStart && ms.port !== boot.port() : ms.port !== port;
    if (portChanged) reasons.push('port');
    const present = new Set(ifaces.map((i) => i.address));
    const saved = new Set(ms.bindings.map((b) => b.address));
    if (endpoints.some((e) => e.goneAtStart && present.has(e.address) && saved.has(e.address))) reasons.push('networkBack');
    if (event?.wizardCompletedAt && event.eventKey !== deps.eventKey()) reasons.push('event');
    return reasons;
  };

  on('GET', '/api/desk', (ctx) => json(ctx, 200, deskInfo(ctx)));

  // -------------------------------------------------------------------------
  // Sign-in
  // -------------------------------------------------------------------------

  const sessionView = (ctx: Ctx) => ({
    ok: true,
    session: ctx.session,
    roles: [...(ctx.session?.roles ?? []), ...(ctx.deskTrusted && !ctx.session?.roles.includes('desk') ? (['desk'] as Role[]) : [])],
    adminCodeSet: deps.access.hasCode(),
    firstRun: !deps.access.hasCode(),
    loopback: ctx.loopback,
    firstRunSays: says('auth.firstRun'),
    deskTrusted: ctx.deskTrusted,
    deskWindow: ctx.deskWindow,
    trustBrowsers: deps.machine.settings.trustBrowsersOnThisComputer,
  });

  on('GET', '/api/session', (ctx) => json(ctx, 200, sessionView(ctx)));

  /** Signs in as the named role with the admin code. A device already signed in keeps its roles and adds this one. */
  const signIn: Handler = async (ctx) => {
    const role = ctx.body.role;
    if (typeof role !== 'string' || !CODED_ROLES.includes(role as CodedRole)) return refuse(ctx, 400, 'Choose a role to sign in as.');
    if (ctx.body.viaQr === true && NO_QR_SIGN_IN.includes(role as Role)) return refuse(ctx, 403, says('access.noQrForRole'));
    const r = await deps.access.check(codeDevice(ctx.req), str(ctx.body.code, 256), ctx.source);
    if (!r.ok) return refuse(ctx, 403, r.says, r.lockedUntil ? { lockedUntil: r.lockedUntil } : {});
    if (deps.access.addRole(ctx.token, role as Role)) {
      const s = deps.access.session(ctx.token)!;
      ctx.res.setHeader('Set-Cookie', deviceCookie(ctx));
      return json(ctx, 200, { ok: true, session: { role: s.role, roles: rolesOf(s), expiresAt: s.expiresAt }, roles: rolesOf(s) });
    }
    const s = deps.access.startSession(role as Role, ctx.device, ctx.req.socket.remoteAddress ?? '');
    ctx.res.setHeader('Set-Cookie', [sessionCookie(ctx, s.token, s.expiresAt), deviceCookie(ctx)]);
    json(ctx, 200, { ok: true, session: { role, roles: [role], expiresAt: s.expiresAt.toISOString() }, roles: [role] });
  };
  on('POST', '/api/session', signIn);
  // The scorer and referee tablets use these two names.
  on('POST', '/api/session/sign-in', signIn);

  const clearSessionCookie = (ctx: Ctx) => ctx.res.setHeader('Set-Cookie', `fs_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${ctx.secure ? '; Secure' : ''}`);

  /** Signs out. With a role in the body, only that role goes, and the device keeps the rest. */
  const signOut: Handler = (ctx) => {
    const role = ctx.body.role;
    if (typeof role === 'string' && CODED_ROLES.includes(role as CodedRole)) {
      const left = deps.access.dropRole(ctx.token, role as Role);
      if (left === null) return refuse(ctx, 409, 'This device is not signed in.');
      if (left.length === 0) clearSessionCookie(ctx);
      // This computer stays the desk after its last role goes, as sessionView shows it.
      const roles: Role[] = [...left, ...(ctx.deskTrusted && !left.includes('desk') ? (['desk'] as Role[]) : [])];
      return json(ctx, 200, { ok: true, roles, says: `Signed out as ${ROLE_LABELS[role as CodedRole]}.` });
    }
    deps.access.endSession(ctx.token);
    clearSessionCookie(ctx);
    json(ctx, 200, { ok: true });
  };
  on('POST', '/api/session/end', signOut);
  on('POST', '/api/session/sign-out', signOut);

  // -------------------------------------------------------------------------
  // First-run wizard
  // -------------------------------------------------------------------------

  on('POST', '/api/wizard/admin-code', async (ctx) => {
    const fault = deps.access.codesFault();
    if (fault) return refuse(ctx, 409, fault);
    if (deps.access.hasCode()) return refuse(ctx, 409, says('access.adminCodeExists'));
    if (trust.windowRequired && !ctx.deskTrusted) return refuse(ctx, 403, 'Set the admin code in the OpenArena window on this computer.');
    const code = str(ctx.body.code, 256);
    if (cleanCode(code) !== cleanCode(str(ctx.body.confirm, 256))) return refuse(ctx, 400, 'The two codes do not match. Type the same code twice.');
    const blocked = codeBlocked(code);
    if (blocked) return refuse(ctx, 409, blocked);
    const r = await deps.access.setCode(code);
    if (!r.ok) return refuse(ctx, 400, r.problems.join(' '), { problems: r.problems });
    const s = deps.access.startSession('admin', ctx.device, ctx.req.socket.remoteAddress ?? '');
    ctx.res.setHeader('Set-Cookie', [sessionCookie(ctx, s.token, s.expiresAt), deviceCookie(ctx)]);
    configChanged('codes', 'admin');
    json(ctx, 200, { ok: true });
  });

  on('POST', '/api/wizard/finish', (ctx) => {
    if (noEventOpen(ctx) || !needAdmin(ctx)) return;
    const event = deps.events.event;
    const missing = wizardMissing(event, deps.access.hasCode());
    if (missing.length > 0 || !event) return refuse(ctx, 400, missing[0] ?? 'Finish every step first.', { problems: missing });
    if (!event.wizardCompletedAt) deps.events.saveEvent({ ...event, wizardCompletedAt: deps.now().toISOString() });
    configChanged('wizard', 'admin');
    setupChanged();
    json(ctx, 200, { ok: true, restartNeeded: true, says: 'Setup is done. OpenArena restarts its core to open the event log for this event.' });
  });

  // -------------------------------------------------------------------------
  // Event settings
  // -------------------------------------------------------------------------

  /** Fields the Event page and the wizard may set here. Robot control has its own gated route; the mode has Switch mode. */
  const EVENT_FIELDS = ['eventKey', 'name', 'shortName', 'startDate', 'endDate', 'timeZone', 'programId', 'seasonPackId', 'eventTier', 'fieldSystemMode', 'fieldSystemSource', 'official', 'hostKind', 'hostName', 'venueName', 'playoffFormat', 'allianceCount', 'fields', 'tables', 'scorerStations', 'backupLocationLabel', 'groundworkCredit', 'eventTheme', 'pitList'] as const;

  on('POST', '/api/event/settings', (ctx) => {
    if (noEventOpen(ctx) || !needAdmin(ctx)) return;
    const patch = (ctx.body.settings ?? {}) as Partial<StoredEvent>;
    if (typeof patch !== 'object' || patch === null) return refuse(ctx, 400, 'Send the settings to save.');
    const current = deps.events.event ?? blankEvent();
    const next: StoredEvent = { ...current };
    for (const k of EVENT_FIELDS) if (k in patch) (next as unknown as Record<string, unknown>)[k] = (patch as Record<string, unknown>)[k];
    for (const k of Object.keys(patch)) {
      if (!(EVENT_FIELDS as readonly string[]).includes(k)) return refuse(ctx, 400, k === 'robotControl' ? 'Robot control is set on the Settings page, behind its own checks.' : `OpenArena does not know the setting "${k}".`);
    }
    if (next.fieldSystemMode !== null && next.fieldSystemMode !== 'linked' && next.fieldSystemMode !== 'allInOne') return refuse(ctx, 400, 'The field system mode is linked or all-in-one.');
    if (typeof next.official !== 'boolean') return refuse(ctx, 400, 'Official is yes or no.');
    if (next.groundworkCredit !== undefined && typeof next.groundworkCredit !== 'boolean') return refuse(ctx, 400, 'The credit on screens is on or off.');
    if (next.eventTheme !== undefined && next.eventTheme !== 'iris' && next.eventTheme !== 'graphite') return refuse(ctx, 400, 'The event theme is Iris or Graphite.');
    if (next.pitList !== undefined && typeof next.pitList !== 'boolean') return refuse(ctx, 400, 'The pit list is on or off.');
    if (next.official && next.fieldSystemMode === 'allInOne') return refuse(ctx, 400, says('mode.officialLinkedOnly'));
    if (next.programId && !profileFor(next.programId)) return refuse(ctx, 400, 'Choose a program from the list.');
    if (next.seasonPackId && !packChoices().some((p) => p.packId === next.seasonPackId && p.programId === next.programId)) return refuse(ctx, 400, 'Choose a season pack for this program.');
    // Backups are named by event key, so two events with one key would overwrite each other's backup.
    if (next.eventKey && next.eventKey !== current.eventKey && deps.eventsLib?.keyTakenByOther(next.eventKey)) return refuse(ctx, 409, LIBRARY_SAYS.keyTaken(next.eventKey));
    if (current.wizardCompletedAt) {
      if (next.eventKey !== current.eventKey) return refuse(ctx, 400, says('setup.eventKeyLocked'));
      if (next.programId !== current.programId) return refuse(ctx, 400, 'The program cannot change after the wizard, because the event log is written for it.');
      if (next.fieldSystemMode !== current.fieldSystemMode || next.fieldSystemSource !== current.fieldSystemSource) return refuse(ctx, 400, says('setup.modeUseSwitch'));
      const problems = eventSettingsProblems(next);
      if (problems.length > 0) return refuse(ctx, 400, problems[0]!, { problems });
    }
    const engineProblems = deps.settingsProblems?.(next) ?? [];
    if (engineProblems.length > 0) return refuse(ctx, 400, engineProblems[0]!, { problems: engineProblems });
    deps.events.saveEvent(next);
    configChanged('event', 'admin');
    setupChanged();
    json(ctx, 200, { ok: true, event: next });
  });

  on('POST', '/api/event/mode', async (ctx) => {
    if (noEventOpen(ctx) || !needAdmin(ctx)) return;
    const event = deps.events.event;
    if (!event?.wizardCompletedAt) return refuse(ctx, 409, 'Finish the first-run wizard first. It sets the mode.');
    const target = ctx.body.mode as FieldMode;
    if (target !== 'linked' && target !== 'allInOne') return refuse(ctx, 400, 'Choose linked or all-in-one.');
    const fieldSystem = target === 'linked' ? str(ctx.body.fieldSystem, 40) || null : null;
    if (fieldSystem && !profileFor(event.programId)?.fieldSystems.some((f) => f.source === fieldSystem)) return refuse(ctx, 400, 'Choose a field system this program lists.');
    const reason = str(ctx.body.reason, 400);
    const refusal = modeSwitchRefusal(deps.state(), event, target, fieldSystem, reason);
    if (refusal) return refuse(ctx, 409, refusal);
    if (!(await stepUp(ctx))) return;
    const state = deps.state();
    const lastPosted = [...state.matches.order].reverse().find((k) => state.matches.byKey[k]?.state === 'posted') ?? null;
    // The file first, since a refusal there changes nothing. When the log refuses, the file goes back, so the switch can be sent again.
    const next = deps.events.saveEvent({ ...event, fieldSystemMode: target, fieldSystemSource: fieldSystem });
    try {
      write('event.mode.set', { fieldMode: target, previous: event.fieldSystemMode, ...(fieldSystem ? { fieldSystem } : {}), official: event.official, reason }, 'public', 'admin');
      write('desk.mode.changed', { byRole: 'admin', afterMatch: lastPosted }, 'private', 'admin');
    } catch (err) {
      try {
        deps.events.saveEvent(event);
      } catch {
        // The log's error is the one to report.
      }
      throw err;
    }
    setupChanged();
    json(ctx, 200, { ok: true, event: next });
  });

  // -------------------------------------------------------------------------
  // Teams
  // -------------------------------------------------------------------------

  const teamRule = () => {
    const profile = profileFor(deps.events.event?.programId ?? '');
    return profile ? { pattern: profile.teamNumber.pattern, rule: profile.teamNumber.rule, programId: profile.programId } : null;
  };

  /** Null after refusing a list that frees a locked pit, or any pit with `askPits`, without a yes. Otherwise what to add to the answer about freed pits. */
  const pitsAfter = (ctx: Ctx, teams: Team[]): Record<string, unknown> | null => {
    const { freed, refusal, says: text } = pitsFreedBy(deps.state().pits, teams.map((t) => t.number), ctx.body.askPits === true);
    if (refusal && ctx.body.allowLosing !== true) {
      refuse(ctx, refusal.status, refusal.says, { problems: refusal.problems, code: refusal.code });
      return null;
    }
    return freed.length > 0 ? { says: text, pitsFreed: freed } : {};
  };

  on('POST', '/api/teams/import', (ctx) => {
    if (noEventOpen(ctx) || !needAdmin(ctx)) return;
    const rule = teamRule();
    if (!rule) return refuse(ctx, 409, 'Choose the program first, so OpenArena knows the team number rule.');
    const r = parseTeamsCsv(str(ctx.body.csv, MAX_BODY), rule.programId, rule.pattern, rule.rule);
    if (r.problems.length > 0) return refuse(ctx, 400, r.problems[0]!, { problems: r.problems, teams: r.teams });
    const merged = ctx.body.replace === true ? r.teams : mergeTeams(deps.events.teams, r.teams);
    const listProblems = deps.teamListProblems?.(merged) ?? [];
    if (listProblems.length > 0) return refuse(ctx, 409, listProblems[0]!, { problems: listProblems });
    const pits = pitsAfter(ctx, merged);
    if (!pits) return;
    const saved = deps.events.saveTeams(merged);
    configChanged('teams', 'admin');
    setupChanged();
    json(ctx, 200, { ok: true, teams: saved, imported: r.teams.length, ...pits });
  });

  on('POST', '/api/teams/save', (ctx) => {
    if (noEventOpen(ctx) || !needAdmin(ctx)) return;
    const rule = teamRule();
    if (!rule) return refuse(ctx, 409, 'Choose the program first, so OpenArena knows the team number rule.');
    if (!Array.isArray(ctx.body.teams)) return refuse(ctx, 400, 'Send the team list.');
    const teams = (ctx.body.teams as Array<Partial<Team>>).map((t) => cleanTeam(t, rule.programId));
    // A page sends the version of the list it started from. The same list again, after a lost answer, changes nothing and goes through.
    if (typeof ctx.body.version === 'string' && ctx.body.version !== deps.events.teamsVersion && !deps.events.sameTeams(teams)) return refuse(ctx, 409, says('teams.changed'), { code: 'teamsChanged' });
    const problems = teams.flatMap((t) => teamProblems(t, rule.pattern, rule.rule).map((p) => (p === rule.rule ? `"${t.number}": ${p}` : p)));
    const dup = duplicateNumbers(teams);
    if (dup.length > 0) problems.push(`Team ${dup.join(', ')} appear${dup.length > 1 ? '' : 's'} more than once.`);
    problems.push(...(deps.teamListProblems?.(teams) ?? []));
    if (problems.length > 0) return refuse(ctx, 400, problems[0]!, { problems });
    const pits = pitsAfter(ctx, teams);
    if (!pits) return;
    const saved = deps.events.saveTeams(teams);
    configChanged('teams', 'admin');
    setupChanged();
    json(ctx, 200, { ok: true, teams: saved, version: deps.events.teamsVersion, ...pits });
  });

  // -------------------------------------------------------------------------
  // Events on this computer: open, new, and close restart the core
  // -------------------------------------------------------------------------

  on('GET', '/api/events', (ctx) => {
    if (!needDesk(ctx)) return;
    const lib = deps.eventsLib;
    json(ctx, 200, { ok: true, events: lib ? lib.list() : [], library: lib?.info() ?? null });
  });

  /** The admin; or, before any admin code is set, this computer (the first event sets the code). */
  const needEventAdmin = (ctx: Ctx): boolean => {
    const firstRun = ctx.loopback && (!trust.windowRequired || ctx.deskTrusted) && !deps.access.hasCode();
    return firstRun || needAdmin(ctx);
  };
  const byRoleOf = (ctx: Ctx) => (ctx.session?.roles.includes('admin') ? 'admin' : 'loopback');

  const switchRoute =
    (kind: SwitchTarget['kind']): Handler =>
    async (ctx) => {
      if (!needEventAdmin(ctx)) return;
      if (!deps.eventsLib) return refuse(ctx, 409, LIBRARY_SAYS.pinned);
      let next: SwitchTarget;
      if (kind === 'open') {
        if (typeof ctx.body.id !== 'string' || ctx.body.id.length === 0) return refuse(ctx, 400, 'Choose an event to open.');
        next = { kind: 'open', id: ctx.body.id };
      } else next = { kind };
      const r = await deps.eventsLib.switchTo(next, byRoleOf(ctx), ctx.token);
      if (!r.ok) return refuse(ctx, r.status, r.says);
      json(ctx, 200, r);
    };
  on('POST', '/api/events/new', switchRoute('new'));
  on('POST', '/api/events/open', switchRoute('open'));
  on('POST', '/api/events/close', switchRoute('home'));

  // For a browser on this computer. The OpenArena window restarts the core through its own bridge.
  on('POST', '/api/core/restart', (ctx) => {
    if (!needEventAdmin(ctx)) return;
    if (!deps.restart) return refuse(ctx, 409, says('core.restartNotHere'));
    if (deps.eventsLib?.calledOff()) return refuse(ctx, 409, says('events.switchCalledOff'));
    // The core may not start again on a log it cannot write, and Stop All goes with it.
    if (deps.unsaved?.()) return refuse(ctx, 409, says(deps.unsavedKept?.() === false ? 'log.restartLoses' : 'log.restartWaits'));
    // A chosen event has already stopped the robots and ended any running match.
    const { byKey } = deps.state().matches;
    if (!deps.eventsLib?.info().restartPending && Object.values(byKey).some((m) => robotsMayRun(m.state))) return refuse(ctx, 409, says('core.restartMatch'));
    json(ctx, 200, { ok: true, startedAt: deps.startedAt });
    deps.restart();
  });

  on('GET', '/api/events/details', (ctx) => {
    if (!needEventAdmin(ctx)) return;
    const details = deps.eventsLib?.deleteDetails(ctx.url.searchParams.get('id') ?? '') ?? null;
    if (!details) return refuse(ctx, 404, LIBRARY_SAYS.unknown);
    json(ctx, 200, { ok: true, details });
  });

  // As strong as a restore: the admin's session, a yes, and the admin code typed again.
  on('POST', '/api/events/delete', async (ctx) => {
    if (!needEventAdmin(ctx)) return;
    const pinned = deps.eventsLib ? deps.eventsLib.info().pinnedSays : LIBRARY_SAYS.pinned;
    if (!deps.eventsLib || pinned) return refuse(ctx, 409, pinned ?? LIBRARY_SAYS.pinned);
    if (typeof ctx.body.id !== 'string' || ctx.body.id.length === 0) return refuse(ctx, 400, 'Choose an event to delete.');
    if (ctx.body.confirm !== true) return refuse(ctx, 400, LIBRARY_SAYS.deleteConfirm);
    if (!deps.access.hasCode()) return refuse(ctx, 409, says('access.adminCodeFirst'));
    if (!(await stepUp(ctx))) return;
    const r = await deps.eventsLib.deleteEvent(ctx.body.id, byRoleOf(ctx));
    if (!r.ok) return refuse(ctx, r.status, r.says);
    json(ctx, 200, r);
  });

  // -------------------------------------------------------------------------
  // The admin code, sessions, and lockouts
  // -------------------------------------------------------------------------

  on('POST', '/api/codes/change', async (ctx) => {
    if (!needAdmin(ctx)) return;
    const code = str(ctx.body.code, 256);
    if (cleanCode(code) !== cleanCode(str(ctx.body.confirm, 256))) return refuse(ctx, 400, 'The two codes do not match. Type the same code twice.');
    if (!(await stepUp(ctx))) return;
    const blocked = codeBlocked(code);
    if (blocked) return refuse(ctx, 409, blocked);
    const r = await deps.access.setCode(code, ctx.token);
    if (!r.ok) return refuse(ctx, 400, r.problems.join(' '), { problems: r.problems });
    configChanged('codes', 'admin');
    json(ctx, 200, { ok: true, says: 'The admin code is changed. Every other device is signed out.' });
  });

  on('POST', '/api/codes/sign-out', (ctx) => {
    if (!needAdmin(ctx)) return;
    if (typeof ctx.body.ref === 'string') return json(ctx, 200, { ok: deps.access.endSessionByRef(ctx.body.ref) });
    const role = ctx.body.role;
    if (typeof role !== 'string' || !ROLES.includes(role as Role)) return refuse(ctx, 400, 'Choose a session or a role.');
    json(ctx, 200, { ok: true, ended: deps.access.endSessionsOf(role as Role) });
  });

  on('POST', '/api/codes/clear-lockouts', (ctx) => {
    const device = typeof ctx.body.device === 'string' ? ctx.body.device : undefined;
    if (ctx.session?.roles.includes('admin')) {
      const n = deps.access.clearLockouts(device);
      configChanged('lockouts', 'admin');
      return json(ctx, 200, { ok: true, cleared: n });
    }
    // The desk window can open the door to the network again; device and this-computer locks stay for the admin.
    if (ctx.deskWindow || ctx.deskTrusted) {
      const n = deps.access.clearLockouts(device ?? NETWORK_DEVICES, { lanOnly: true });
      configChanged('lockouts', 'desk');
      return json(ctx, 200, { ok: true, cleared: n });
    }
    needAdmin(ctx);
  });

  // -------------------------------------------------------------------------
  // Machine settings: network and the experimental switch
  // -------------------------------------------------------------------------

  on('POST', '/api/settings/network', (ctx) => {
    if (!needAdmin(ctx)) return;
    const raw = ctx.body.bindings;
    if (!Array.isArray(raw)) return refuse(ctx, 400, 'Send the networks to serve on.');
    const bindings: NetworkBinding[] = [{ address: '127.0.0.1', category: 'production' }];
    for (const b of raw as Array<Record<string, unknown>>) {
      const address = str(b.address, 45);
      const category = str(b.category, 20) as NetworkCategory;
      if (address === '127.0.0.1') continue;
      if (!['production', 'venue', 'teamFacing', 'field'].includes(category)) return refuse(ctx, 400, `Choose what kind of network ${address} is.`);
      bindings.push({ address, category });
    }
    const port = typeof ctx.body.port === 'number' ? ctx.body.port : deps.machine.settings.port;
    const problems = networkProblems(bindings, interfaces().map((i) => i.address), port, ctx.body.acknowledgeField === true);
    if (problems.length > 0) return refuse(ctx, 400, problems[0]!, { problems });
    // A save that changes nothing stamps nothing, so it never raises the restart notice.
    const ms = deps.machine.settings;
    if (bindingsKey(bindings) === bindingsKey(ms.bindings) && port === ms.port) return json(ctx, 200, { ok: true, restartNeeded: false, says: 'Nothing changed.' });
    deps.machine.update({ bindings, port, networkChangedAt: deps.now().toISOString() });
    configChanged('network', 'admin');
    json(ctx, 200, { ok: true, restartNeeded: true, says: says('setup.restartNeeded') });
  });

  on('POST', '/api/settings/desk-trust', async (ctx) => {
    if (!needAdmin(ctx)) return;
    const on = ctx.body.trustBrowsersOnThisComputer;
    if (typeof on !== 'boolean') return refuse(ctx, 400, 'Choose on or off.');
    if (on && !(await stepUp(ctx))) return;
    deps.machine.update({ trustBrowsersOnThisComputer: on });
    configChanged('deskTrust', 'admin');
    json(ctx, 200, { ok: true, trustBrowsers: on, says: on ? 'Every browser on this computer now acts as the desk.' : 'Browsers on this computer now sign in as Desk with the admin code. The OpenArena window is still the desk.' });
  });

  on('POST', '/api/settings/experimental', async (ctx) => {
    if (!needAdmin(ctx)) return;
    const on = ctx.body.ftcRobotControlUnverified;
    if (typeof on !== 'boolean') return refuse(ctx, 400, 'Choose on or off.');
    if (on) {
      if (ctx.body.acknowledgeUnverified !== true) return refuse(ctx, 400, `${says('robot.unverified')} Tick the box that says you read this.`);
      if (deps.access.usesDefaultCode()) return refuse(ctx, 409, says('robot.defaultCode'));
      if (!(await stepUp(ctx))) return;
      if (deps.access.codeTooEasy()) return refuse(ctx, 409, says('robot.easyCode'));
    }
    deps.machine.update({ experimental: { ...deps.machine.settings.experimental, ftcRobotControlUnverified: on } });
    configChanged('experimental', 'admin');
    deps.onExperimentalChange?.(on);
    json(ctx, 200, { ok: true, experimental: deps.machine.settings.experimental });
  });

  on('POST', '/api/settings/devices-set-up', (ctx) => {
    if (!needDesk(ctx)) return;
    const tls = deps.lan().tls;
    if (tls) {
      noteDevicesSetUp(deps.machine.dir, tls.caFingerprint);
      tls.authorityReplacedAt = null;
      tls.authorityWhy = null;
    }
    json(ctx, 200, { ok: true });
  });

  // -------------------------------------------------------------------------
  // Emergency banner and status cards (desk role)
  // -------------------------------------------------------------------------

  /** The banner changed on every screen, but the log does not have it yet. */
  const notSaved = (id: 'emergency.raisedNotSaved' | 'emergency.clearedNotSaved') => ((deps.unsaved?.() ?? 0) > 0 ? { saved: false, says: says(id) } : {});

  // Emergency is never gated on this computer: any plain browser here raises and clears it.
  on('POST', '/api/emergency/raise', (ctx) => {
    if (!ctx.loopback && !needDesk(ctx)) return;
    if (ctx.body.confirm !== true) return refuse(ctx, 400, says('emergency.confirmRaise'));
    const kind = ctx.body.kind as EmergencyKind;
    if (!EMERGENCY_KINDS.includes(kind)) return refuse(ctx, 400, 'Choose evacuate, shelter, medical, hold, or a custom message.');
    let message = str(ctx.body.message, 200).trim();
    if (!message && kind !== 'custom') message = EMERGENCY_DEFAULT_TEXT[kind];
    const problem = emergencyMessageProblem(kind, message);
    if (problem) return refuse(ctx, 400, problem);
    if (message.length > CUSTOM_EMERGENCY_MAX || /[\r\n]/.test(message)) return refuse(ctx, 400, `The banner is one line of at most ${CUSTOM_EMERGENCY_MAX} characters.`);
    const role = ctx.session?.role ?? 'desk';
    const ev = write('emergency.raised', { kind, message, raisedBy: role }, 'public', role, deps.appendSafety);
    // The banner never stops a match by itself, so the desk is told what still runs.
    const { matches, event } = deps.state();
    const running = Object.values(matches.byKey).filter((m) => robotsMayRun(m.state)).map((m) => `${matchName(m.match)} on ${event.settings?.fields.find((f) => f.fieldId === m.match.fieldId)?.label ?? `Field ${m.match.fieldId}`}`);
    json(ctx, 200, { ok: true, id: ev.id, ...(running.length > 0 ? { stillRunning: `Still running: ${running.join(', ')}. Press Stop All to stop.` } : {}), ...notSaved('emergency.raisedNotSaved') });
  });

  on('POST', '/api/emergency/clear', (ctx) => {
    if (!ctx.loopback && !needDesk(ctx)) return;
    if (ctx.body.confirm !== true) return refuse(ctx, 400, says('emergency.confirmClear'));
    const current = deps.state().alerts.emergency;
    if (!current) return refuse(ctx, 409, says('emergency.noneUp'));
    const role = ctx.session?.role ?? 'desk';
    write('emergency.cleared', { kind: current.kind, clearedBy: role }, 'public', role, deps.appendSafety);
    json(ctx, 200, { ok: true, ...notSaved('emergency.clearedNotSaved') });
  });

  on('POST', '/api/status-card', (ctx) => {
    if (!needDesk(ctx)) return;
    const kind = str(ctx.body.kind, 30);
    if (!['fieldReset', 'technicalDelay', 'lunch', 'break', 'custom', 'cleared'].includes(kind)) return refuse(ctx, 400, 'Choose a status card.');
    const message = str(ctx.body.message, 200).trim();
    if (kind === 'custom' && !message) return refuse(ctx, 400, 'A custom card needs text.');
    if (message.length > 80) return refuse(ctx, 400, 'A status card is one line of at most 80 characters.');
    const returnAt = typeof ctx.body.returnAt === 'string' && !Number.isNaN(Date.parse(ctx.body.returnAt)) ? new Date(ctx.body.returnAt).toISOString() : null;
    const role = ctx.session?.role ?? 'desk';
    write('desk.status.card', { kind, message, returnAt: kind === 'cleared' ? null : returnAt }, 'public', role);
    json(ctx, 200, { ok: true });
  });

  // -------------------------------------------------------------------------
  // The local certificate authority, for devices to install
  // -------------------------------------------------------------------------

  on('GET', '/cert/openarena-local-ca.cer', (ctx) => {
    const tls = deps.lan().tls;
    if (!tls) {
      ctx.res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return void ctx.res.end('OpenArena is not serving the network yet, so there is no certificate to set up.\n');
    }
    try {
      noteAuthorityTaken(deps.machine.dir, tls.caFingerprint);
    } catch (err) {
      console.warn(`OpenArena could not note that a device took the certificate: ${(err as Error).message}`);
    }
    ctx.res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="openarena-local-ca.cer"', 'Cache-Control': 'no-store' });
    ctx.res.end(tls.caDer);
  });

  // -------------------------------------------------------------------------

  const deviceCookie = (ctx: Ctx) => `fs_device=${ctx.device}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${ctx.secure ? '; Secure' : ''}`;

  return {
    handles(method: string, path: string): boolean {
      return routes.has(`${method} ${path}`);
    },
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
      const method = req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET');
      const handler = routes.get(`${method} ${url.pathname}`)!;
      const cookies = parseCookies(req.headers.cookie);
      const knownDevice = /^[A-Za-z0-9_-]{16,64}$/.test(cookies.fs_device ?? '');
      const device = knownDevice ? cookies.fs_device! : randomBytes(18).toString('base64url');
      const token = cookies.fs_session;
      const s = deps.access.session(token);
      // Only the plain loopback server is the desk machine; a LAN endpoint is never trusted that way.
      const loopback = isLoopbackAddr(req.socket.remoteAddress) && !(req.socket as TLSSocket).encrypted;
      const gone = new AbortController();
      res.once('close', () => gone.abort());
      const ctx: Ctx = {
        req,
        res,
        url,
        body: {},
        device,
        loopback,
        secure: Boolean((req.socket as TLSSocket).encrypted),
        session: s ? { role: s.role, roles: rolesOf(s), expiresAt: s.expiresAt } : null,
        token,
        deskTrusted: trust.isDesk(req),
        deskWindow: trust.window(req),
        source: { address: (req.socket.remoteAddress ?? '').replace(/^::ffff:/, ''), loopback, gone: gone.signal },
      };
      if (!cookies.fs_device) res.setHeader('Set-Cookie', deviceCookie(ctx));
      // Codes never travel in an address or a header.
      if ([...url.searchParams.keys()].some((k) => /code|pin|pass/i.test(k)) || Object.keys(req.headers).some((h) => h === 'authorization' || /^x-.*(code|pin|pass)/i.test(h))) {
        console.warn(`Refused a request to ${url.pathname} that carried a code in its address or headers (the value was not logged).`);
        return refuse(ctx, 400, says('access.codeInUrl'));
      }
      if (method === 'POST') {
        if (!sameOrigin(req)) return refuse(ctx, 403, says('access.wrongOrigin'));
        const body = await readBody(req);
        if (body === null) return refuse(ctx, 400, 'OpenArena could not read that request. Reload the page and try again.');
        ctx.body = body;
      }
      const before = deps.state().meta.lastSeq;
      try {
        await handler(ctx);
      } catch (err) {
        if (res.headersSent) throw err;
        const partly = err instanceof LogWriteError && deps.state().meta.lastSeq !== before;
        refuse(ctx, 500, partly ? says('log.partlySaved') : err instanceof SavedNotLogged || err instanceof LogWriteError || err instanceof SetupWriteError ? err.message : 'OpenArena hit an error answering this request. Try again.');
      }
    },
  };
}

function cleanTeam(t: Partial<Team>, programId: string): Team {
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  return {
    number: s(t.number),
    programId,
    displayName: s(t.displayName),
    shortName: s(t.shortName),
    pronunciation: s(t.pronunciation),
    city: s(t.city),
    region: s(t.region),
    pitLocation: s(t.pitLocation),
    notes: s(t.notes),
  };
}

/** Imported rows replace teams with the same number and add the rest. */
export function mergeTeams(existing: Team[], incoming: Team[]): Team[] {
  const byNumber = new Map(existing.map((t) => [t.number, t]));
  for (const t of incoming) byNumber.set(t.number, t);
  return [...byNumber.values()];
}
