/**
 * Experimental FTC robot control in the core. OFF by default and UNVERIFIED:
 * bench tests B0 to B16 have not passed, and nothing here claims to keep a
 * robot or a person safe.
 *
 * - The switch needs the admin code, a typed reason, and the "unverified"
 *   acknowledgment to turn on. Turning it off never needs a code.
 * - "test" is the only value this beta accepts. "on" (students drive) needs
 *   safety test stages 1 to 3 to pass for the release first.
 * - Transport "sim" runs a fake Robot Controller in the app, for the bench
 *   and for training. Transport "udp" is Mode D: this laptop joins one
 *   robot's hub network as that team's Driver Station.
 * - Stop All is always accepted, switch or no switch, and never asks to confirm.
 * - Every robot action is logged at private visibility.
 */

import { createHash, scryptSync, timingSafeEqual, randomBytes } from 'node:crypto';
import type { DeskRobotSetting, EnvelopeInput } from '@fieldside/event-log';
import { FTC_BENCH_TESTS, ROLES, UNVERIFIED_LABEL, codeProblems, robotControlBadge, type FieldsideState, type Role } from '@fieldside/domain';
import { MODE_D_TEST2_NOTE, ModeDController, ModeDWorld, openUdpTransport, systemClock, type RobotLogEvent, type StationView, type Transport } from '@fieldside/robocol';

export type RobotSettingValue = 'off' | 'test' | 'on';
export type RobotTransportKind = 'sim' | 'udp';

export interface RobotServiceDeps {
  program: string;
  eventKey: string;
  append: (input: EnvelopeInput) => unknown;
  getState: () => FieldsideState;
  /** True when this program's profile lists the FTC Driver Station link. */
  programAllowsFtcDs: boolean;
  /** Checks the admin code. Absent: no admin code is set on this computer, so the switch stays off. */
  verifyAdminCode?: ((code: string) => boolean) | null;
  /** Tests drive the loop by hand with `pump`. */
  manualLoop?: boolean;
  openUdp?: typeof openUdpTransport;
}

export interface RobotPanelView {
  setting: FieldsideState['robot']['setting'];
  badge: string | null;
  unverified: string;
  benchTestsPending: readonly string[];
  adminCodeReady: boolean;
  modeDNote: string;
  transport: RobotTransportKind | null;
  stations: StationView[];
  /** Plain sentences on what the operator can do next. */
  says: string[];
}

export type RobotResult = { ok: true; view: RobotPanelView } | { ok: false; status: number; says: string };

interface Engine {
  transport: RobotTransportKind;
  controller: ModeDController;
  world: ModeDWorld | null;
  socket: Transport | null;
  lastPumpAt: number;
}

const STATION_ID = 'S1';
const LOOP_MS = 10;
const RETIRE_MS = 2000;
const TEAM_NUMBER = /^\d{1,6}[A-Z]?$/;
const MAX_REASON = 200;

function str(v: unknown, max = 80): string | null {
  return typeof v === 'string' && v.trim() !== '' && v.length <= max ? v.trim() : null;
}

function role(v: unknown, fallback: Role): Role {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v) ? (v as Role) : fallback;
}

export class RobotService {
  private engine: Engine | null = null;
  private retiring: { engine: Engine; until: number } | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private logFailures = 0;

  constructor(private readonly deps: RobotServiceDeps) {}

  private log = (e: RobotLogEvent | { type: 'desk.robot.setting'; data: DeskRobotSetting }): void => {
    try {
      this.deps.append({
        program: this.deps.program,
        eventKey: this.deps.eventKey,
        source: 'fieldside',
        confidence: 'authoritative',
        visibility: 'private',
        type: e.type,
        data: e.data,
      } as unknown as EnvelopeInput);
    } catch {
      // A log failure never holds up a robot action; it is counted and shown.
      this.logFailures += 1;
    }
  };

  view(): RobotPanelView {
    const setting = this.deps.getState().robot.setting ?? { value: 'off', transport: null, acknowledgedUnverified: false, changedAt: null };
    const stations = this.engine ? [this.engine.controller.view()] : [];
    const says: string[] = [];
    if (setting.value === 'off') says.push('FTC robot control is off. Stop All still works and is always logged.');
    if (!this.deps.verifyAdminCode) says.push('No admin code is set on this computer, so the experimental switch cannot be turned on.');
    if (this.engine?.transport === 'sim') says.push('Simulator: the robot on this panel is a fake Robot Controller inside Fieldside. No real robot is connected.');
    if (this.engine?.transport === 'udp') says.push(MODE_D_TEST2_NOTE);
    if (this.logFailures > 0) says.push(`${this.logFailures} robot log entries could not be written. Make a diagnostics bundle.`);
    return {
      setting,
      badge: robotControlBadge(setting.value),
      unverified: UNVERIFIED_LABEL,
      benchTestsPending: FTC_BENCH_TESTS,
      adminCodeReady: Boolean(this.deps.verifyAdminCode),
      modeDNote: MODE_D_TEST2_NOTE,
      transport: this.engine?.transport ?? null,
      stations,
      says,
    };
  }

  private ok(): RobotResult {
    return { ok: true, view: this.view() };
  }

  private no(says: string, status = 409): RobotResult {
    return { ok: false, status, says };
  }

  /** Runs one action from the operator UI. `body` is the parsed JSON request body. */
  async act(action: string, body: Record<string, unknown>): Promise<RobotResult> {
    // Stop All first: always accepted, never gated, never confirmed.
    if (action === 'stop-all') return this.stopAll(role(body.byRole, 'fieldLead'));
    if (action === 'setting') return this.setSetting(body);
    const c = this.engine?.controller;
    if (action === 'disable') {
      if (!c) return this.no('There is no robot connected to disable.');
      c.disable(role(body.byRole, 'fieldLead'));
      return this.ok();
    }
    if (!c) return this.no('Turn on the experimental switch in Settings first.');
    switch (action) {
      case 'new-match': {
        const matchKey = str(body.matchKey, 40);
        if (!matchKey) return this.no('Give a match key.', 400);
        const teleop = str(body.teleopOpMode, 120);
        c.newMatch(matchKey, teleop ? { teleopOpMode: teleop } : {});
        return this.ok();
      }
      case 'on-field':
        c.onFieldTap();
        return this.ok();
      case 'init-auto': {
        const name = str(body.name, 120);
        if (!name) return this.no('Pick an AUTO OpMode.', 400);
        c.initAuto(name);
        return this.ok();
      }
      case 'set-teleop': {
        const name = str(body.name, 120);
        if (!name) return this.no('Pick a TeleOp OpMode.', 400);
        c.setTeleop(name);
        return this.ok();
      }
      case 'team-init': {
        const name = str(body.name, 120);
        if (!name) return this.no('Pick an OpMode.', 400);
        c.teamInit(name);
        return this.ok();
      }
      case 'go':
        c.go();
        return this.ok();
      case 'team-stop':
        c.teamStop();
        return this.ok();
      default:
        return this.no('Fieldside does not know that robot action.', 404);
    }
  }

  stopAll(byRole: Role): RobotResult {
    const c = this.engine?.controller;
    let matchKey: string | null = null;
    if (c) {
      matchKey = c.runner.state.matchKey;
      c.stopAll(byRole, matchKey);
    } else {
      this.log({ type: 'desk.robot.stopAll', data: { matchKey: null, byRole } });
    }
    // A running match is aborted; an Official then decides replay, resume, or unload.
    const matches = this.deps.getState().matches.byKey;
    for (const [key, record] of Object.entries(matches)) {
      if (record.state !== 'running') continue;
      try {
        this.deps.append({ program: this.deps.program, eventKey: this.deps.eventKey, source: 'fieldside', confidence: 'authoritative', visibility: 'public', type: 'match.aborted', data: { matchKey: key } } as unknown as EnvelopeInput);
      } catch {
        this.logFailures += 1;
      }
    }
    return this.ok();
  }

  private async setSetting(body: Record<string, unknown>): Promise<RobotResult> {
    const value = body.value;
    if (value !== 'off' && value !== 'test' && value !== 'on') return this.no('The setting is off, test, or on.', 400);
    const byRole = role(body.byRole, 'admin');
    const reason = str(body.reason, MAX_REASON);

    if (value === 'off') {
      this.retire(byRole);
      this.log({ type: 'desk.robot.setting', data: { value: 'off', transport: null, byRole, reason: reason ?? 'Turned off.', acknowledgedUnverified: false } });
      return this.ok();
    }

    const state = this.deps.getState();
    if (!this.deps.programAllowsFtcDs) return this.no('Robot control is not available for this program. Teams start their own robots on the timer.');
    if (state.mode.official) return this.no("Robot control is off at official events. The event's own field system controls robots there.");
    if (state.mode.fieldMode === 'linked') return this.no('Robot control needs all-in-one mode. In linked mode the field system controls robots.');
    if (value === 'on') {
      return this.no('Students may drive under robot control only after safety test stages 1, 2, and 3 pass for this release. Use test, with adults only, until then.');
    }
    if (!this.deps.verifyAdminCode) return this.no('No admin code is set on this computer, so the experimental switch cannot be turned on.');
    const code = typeof body.adminCode === 'string' ? body.adminCode : '';
    if (!this.deps.verifyAdminCode(code)) return this.no('That admin code is not right.', 403);
    if (!reason) return this.no('Type the reason for turning on robot control. It goes in the log.', 400);
    if (body.acknowledgeUnverified !== true) return this.no(`Acknowledge first: ${UNVERIFIED_LABEL}`, 400);
    const transport: RobotTransportKind = body.transport === 'udp' ? 'udp' : 'sim';
    const team = body.team === undefined || body.team === null || body.team === '' ? null : typeof body.team === 'string' && TEAM_NUMBER.test(body.team) ? body.team : undefined;
    if (team === undefined) return this.no('A team number is digits, with an optional letter.', 400);

    if (this.engine) this.retire(byRole);
    try {
      this.engine = await this.startEngine(transport, team);
    } catch {
      return this.no('Fieldside could not open UDP port 20884 on this computer. Close any Driver Station software, check the firewall, and try again.');
    }
    this.log({ type: 'desk.robot.setting', data: { value, transport, byRole, reason, acknowledgedUnverified: true } });
    this.ensureLoop();
    return this.ok();
  }

  private async startEngine(transport: RobotTransportKind, team: string | null): Promise<Engine> {
    if (transport === 'sim') {
      const world = new ModeDWorld({ station: STATION_ID, team: team ?? '1001', onLog: this.log, stepMs: 2 });
      world.ds.start();
      return { transport, controller: world.ds, world, socket: null, lastPumpAt: systemClock.now() };
    }
    const socket = await (this.deps.openUdp ?? openUdpTransport)({ address: '0.0.0.0', port: 20884 });
    const controller = new ModeDController({ transport: socket, clock: systemClock, station: STATION_ID, team, log: this.log });
    controller.start();
    return { transport, controller, world: null, socket, lastPumpAt: systemClock.now() };
  }

  /** Stops the robot, then lets the link finish its STOP before closing. */
  private retire(byRole: Role): void {
    const e = this.engine;
    if (!e) return;
    this.engine = null;
    e.controller.disable(byRole);
    if (this.retiring) this.close(this.retiring.engine);
    this.retiring = { engine: e, until: systemClock.now() + RETIRE_MS };
  }

  private close(e: Engine): void {
    e.socket?.close();
  }

  private pumpEngine(e: Engine, now: number): void {
    if (e.world) {
      // The simulator runs on its own clock, advanced to keep pace with real time.
      const ms = Math.min(250, Math.max(0, now - e.lastPumpAt));
      e.world.run(ms);
    } else {
      e.controller.tick();
    }
    e.lastPumpAt = now;
  }

  /** One loop turn. The timer calls this every 10 ms; tests call it by hand. */
  pump(now = systemClock.now()): void {
    if (this.engine) this.pumpEngine(this.engine, now);
    const r = this.retiring;
    if (r) {
      this.pumpEngine(r.engine, now);
      const st = r.engine.controller.runner.state;
      if (now >= r.until || st.opModeEnded || st.silent || !r.engine.controller.link.ready) {
        this.close(r.engine);
        this.retiring = null;
      }
    }
    if (!this.engine && !this.retiring && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private ensureLoop(): void {
    if (this.deps.manualLoop || this.timer) return;
    this.timer = setInterval(() => this.pump(), LOOP_MS);
  }

  /** At shutdown: stop the robot and close the socket. */
  shutdown(): void {
    this.retire('admin');
    this.pump();
    if (this.retiring) this.close(this.retiring.engine);
    this.retiring = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/**
 * Builds the admin-code check for robot control from the environment, until
 * the code store lands. The code is held only as a salted scrypt hash.
 * Returns null (switch stays off) when no code is set or the code is too weak.
 */
export function adminCodeVerifierFromEnv(env: NodeJS.ProcessEnv = process.env): ((code: string) => boolean) | null {
  const raw = env.FIELDSIDE_ROBOT_ADMIN_CODE;
  if (!raw || codeProblems('admin', raw).length > 0) return null;
  const salt = randomBytes(16);
  const hash = scryptSync(raw, salt, 32);
  return (code: string) => {
    if (typeof code !== 'string' || code.length > 256) return false;
    return timingSafeEqual(scryptSync(code, salt, 32), hash);
  };
}

/** A fixed verifier for tests. */
export function adminCodeVerifierFor(code: string): (attempt: string) => boolean {
  const want = createHash('sha256').update(code).digest();
  return (attempt) => typeof attempt === 'string' && timingSafeEqual(createHash('sha256').update(attempt).digest(), want);
}
