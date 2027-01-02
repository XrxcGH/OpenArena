/** What every desk route file shares: the dependencies, the route table, the refusals, and the log writes. */

import type { AnyEnvelope, EnvelopeInput, EventType, Visibility } from '@openarena/event-log';
import { DEFAULT_ADMIN_CODE, cleanCode, isEasyCode, says, type InterfaceInfo, type LogDamage, type OpenArenaState, type Role, type ScreenBreak, type ScreenSeen, type StoredEvent, type Team } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { asking } from '../answers.js';
import { codeDevice, type AccessStore } from './access.js';
import type { Crowd } from '../crowd.js';
import type { EventStore } from './eventStore.js';
import type { LanState } from './lan.js';
import type { DeskEvents } from './eventSwitch.js';
import { LIBRARY_SAYS } from './library.js';
import { LogWriteError } from '../log.js';
import type { MachineStore } from './machine.js';
import { refuse, type Ctx, type Handler } from './request.js';
import type { SecondDesk } from './second-desk.js';
import type { DeskTrust } from './trust.js';
import type { UpdateHold } from '../update-hold.js';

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
  /** Resolves once all that is logged is on the disk; rejects when the disk refused it. An answer waits for this by itself (answers.ts). */
  saved: () => Promise<void>;
  /** Gives a Stop All or banner change a moment to be saved before the answer says whether it is. */
  safetySaved: () => Promise<unknown>;
  /** For the emergency banner: on every screen first, then the log, now or once the disk works. */
  appendSafety: (input: EnvelopeInput) => AnyEnvelope;
  /** What became of the robot that OpenArena drives when the banner went up, or null without one. */
  robotAfterBanner: () => string | null;
  lan: () => LanState;
  /** The port this core is serving on now. */
  port: () => number;
  clients: Set<object>;
  /** Each live feed socket's surface, for the ready check. */
  screens: () => ScreenSeen[];
  /** The planned lunch or break that is on now. */
  plannedBreak: () => ScreenBreak | null;
  crowd: Crowd;
  loop: () => { lagMs: number; maxLagMs: number };
  startedAt: string;
  restarts: number | null;
  /** The port came from the environment (or a test), not machine settings. */
  portExplicit: boolean;
  /** The machine port once start is done, after a start that saves its port (OPENARENA_PORT_SAVE). */
  bootPort: () => number;
  /** False when LAN serving is turned off for this run (OPENARENA_LAN=0). */
  lanEnabled: boolean;
  /** A made-up event of the simulator (simulation.ts). */
  simulation: boolean;
  /** The networks on this computer now; interfaceInfo() when absent. Tests stand in for them. */
  interfaces?: () => InterfaceInfo[];
  /** False while the event log cannot write (a disk error on the last append). */
  logOk: () => boolean;
  /** How many Stop All and banner changes are in force but not in the log yet. */
  unsaved: () => number;
  /** True when a file beside the machine settings has them all, so a restart puts them back. */
  unsavedKept: () => boolean;
  /** Log files that could not be read to the end at start. */
  logDamage: () => LogDamage[];
  /** True while this event was not compared with its backups: their folder could not be read. */
  backupsUnread: () => boolean;
  snapshotOk: () => boolean;
  deskTrust: DeskTrust;
  secondDesk: SecondDesk;
  /** Called after event.json, teams.json, or the mode changes, so the event log catches up. */
  afterSetupChange: () => void;
  /** Restarts the core once this answer is out; `restore` runs the prepared restore at that start. Null: no one can start this run again. */
  restart: ((restore: boolean) => void) | null;
  /** A prepared restore waits for its button. */
  restoreReady: () => boolean;
  onExperimentalChange: (on: boolean) => void;
  /** Logs a team list that is about to be saved. False when the log has it already, or is not this event's. */
  logTeams: (teams: readonly Team[]) => boolean;
  /** Problems a change to the team list would cause, such as dropping a scheduled team. */
  teamListProblems: (teams: Team[]) => string[];
  /** Problems with saved settings the scoring engine checks, such as scorer stations and the event tier. */
  settingsProblems: (event: StoredEvent) => string[];
  /** The open event's season pack as the season has it, without this event's own values. */
  seasonPack: () => SeasonPack | null;
  /** Called before this event's own values are saved. The answer is called after, when the day plan, the waiting playoff matches, and the live scores follow them. */
  watchRules: () => (by: Role) => void;
  /** What an update of OpenArena has to wait for. */
  updateHold: () => UpdateHold;
  eventsLib: DeskEvents;
  now: () => Date;
}

/** The change is saved in its own file, but the event log has no line for it. */
export class SavedNotLogged extends Error {
  constructor(cause: unknown) {
    super(says('log.savedNotLogged'), { cause });
  }
}

export type DeskKit = ReturnType<typeof createDeskKit>;

export function createDeskKit(deps: DeskDeps) {
  const routes = new Map<string, Handler>();
  const on = (method: 'GET' | 'POST', path: string, h: Handler) => routes.set(`${method} ${path}`, h);

  const write = <T extends EventType>(type: T, data: Record<string, unknown>, visibility: Visibility, by: string, append = deps.append) =>
    append({ program: deps.program(), eventKey: deps.eventKey(), source: 'openarena', confidence: 'authoritative', visibility, type, data, by } as EnvelopeInput);
  /** Runs a log write that follows a saved change. If the disk refuses it, the change itself stands, and the answer says so. */
  const afterSave = <T>(log: () => T): T => {
    const request = asking.getStore();
    if (request) request.fileFirst = true;
    try {
      return log();
    } catch (err) {
      throw err instanceof LogWriteError ? new SavedNotLogged(err) : err;
    }
  };
  const configChanged = (section: string, byRole: Role) => afterSave(() => write('desk.config.changed', { section, byRole }, 'private', byRole));
  const setupChanged = () => afterSave(() => deps.afterSetupChange());

  // Each need* sends the refusal itself when it returns false.
  const needAdmin = (ctx: Ctx): boolean => {
    if (ctx.session?.roles.includes('admin')) return true;
    refuse(ctx, deps.access.hasCode() ? 401 : 409, deps.access.hasCode() ? 'Sign in with the admin code first.' : says('access.adminCodeFirst'), { signIn: 'admin' });
    return false;
  };

  /** The Events home's lobby has no event, so setup routes refuse there. True when it refused. */
  const noEventOpen = (ctx: Ctx): boolean => {
    if (!deps.eventsLib.home) return false;
    refuse(ctx, 409, LIBRARY_SAYS.noEvent);
    return true;
  };

  const needDesk = (ctx: Ctx): boolean => {
    if (ctx.deskTrusted || ctx.session?.roles.includes('desk')) return true;
    refuse(ctx, 401, ctx.loopback && deps.deskTrust.windowRequired ? 'This browser is not the OpenArena window. Sign in as Desk, or ask the admin to trust browsers on this computer.' : 'This needs the desk. Sign in as Desk with the admin code first.', { signIn: 'desk' });
    return false;
  };

  /** The main desk ended this second desk's sign-in while its change was on its way. True when it refused. */
  const secondEnded = (ctx: Ctx): boolean => {
    if (!ctx.second || deps.secondDesk.of(ctx.req)) return false;
    refuse(ctx, 401, says('second.ended'));
    return true;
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
    return !secondEnded(ctx);
  };

  /**
   * 2027 is public and some other codes are easy to guess, so none is the code
   * while the second desk is on, or robot control is: for this event, or on
   * this computer, where another event may have it on. The refusal, or null.
   */
  const codeBlocked = (code: string): string | null => {
    if (deps.machine.settings.secondDesk && isEasyCode(code)) return says(cleanCode(code) === DEFAULT_ADMIN_CODE ? 'second.noDefaultCode' : 'second.noEasyCode');
    if (!deps.machine.settings.experimental.ftcRobotControlUnverified && (deps.state().robot.setting?.value ?? 'off') === 'off') return null;
    if (cleanCode(code) === DEFAULT_ADMIN_CODE) return says('robot.noDefaultCode');
    return isEasyCode(code) ? says('robot.noEasyCode') : null;
  };

  return { deps, routes, on, write, configChanged, setupChanged, needAdmin, noEventOpen, needDesk, secondEnded, stepUp, codeBlocked };
}
