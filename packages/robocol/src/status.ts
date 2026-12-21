/**
 * Hub status: a Driver Station style read-out of one Robocol link, for the
 * robot page and the bench. EXPERIMENTAL and UNVERIFIED on hardware.
 *
 * Display only. Nothing here feeds the station reducer, a gate, or a latch,
 * and nothing here sends a packet. The tracker only listens to the link's
 * events and reads its public fields. Every handler is wrapped so a bad
 * packet or a bug here can never throw into RcLink.receive (which also sends
 * acks, STOP acks included).
 *
 * Telemetry lines stay in memory on this computer and are never logged.
 * The only log entry is one desk.robot.ftc.hub 'paired' per pairing.
 */

import { linkSays } from './runner.js';
import type { Clock } from './io.js';
import type { LinkEvent, RcLink } from './link.js';
import type { RobotLogSink } from './log.js';
import { NO_VOLTAGE_SENSOR, ROBOT_STATE_NAMES, STOP_OPMODE, SystemTelemetryKey, decodeTelemetry, isSystemOpMode, type SdkVersion } from './wire.js';

/** PROPOSED: display only, gates nothing; the robot keeps running whatever the reading. */
export const DEFAULT_BATTERY_WARN_V = 12.0;
export const PING_WINDOW_MS = 10_000;
export const MAX_TELEMETRY_LINES = 64;
export const MAX_TELEMETRY_LINE_CHARS = 200;
const MAX_SYSTEM_MESSAGE_CHARS = 200;
const DEFAULT_OPMODE_GROUP = '$$$$$$$';
const HIDDEN_PASSWORD = 'Hidden: this hub message may hold the hub Wi-Fi password.';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export type HubLinkState =
  | 'notStarted'
  | 'discovering'
  | 'rePairing'
  | 'paired'
  | 'stale'
  | 'lost'
  | 'refusedOtherDs'
  | 'refusedVersion'
  | 'silent'
  | 'halted';

export interface HubOpMode {
  name: string;
  /** Null for the SDK's default group. */
  group: string | null;
  /** The TeleOp an Autonomous hands over to (autoTransition). */
  next: string | null;
  source: string | null;
  active: boolean;
}

/** Plain JSON. Ages come from the monotonic clock, never wall time. */
export interface HubStatusView {
  link: {
    state: HubLinkState;
    says: string | null;
    lastPacketAgoMs: number | null;
    pairedForMs: number | null;
    commandsBlocked: boolean;
    rePairs: number;
  };
  ping: { lastMs: number | null; avgMs: number | null; maxMs: number | null; samples: number };
  packets: {
    sent: number;
    received: number;
    unreadable: number;
    telemetry: number;
    telemetryUnreadable: number;
    gaveUp: number;
    duplicates: number;
    pending: number;
    trackerErrors: number;
  };
  rc: {
    robocolVersion: number | null;
    /** As words, such as "12.0, built September 2026". */
    sdk: string | null;
    robotState: string | null;
    activeOpMode: { name: string; state: 'init' | 'running' } | null;
    isStopOpMode: boolean;
  };
  battery: { volts: number | null; noSensor: boolean; agoMs: number | null; low: boolean; warnBelowV: number };
  systemMessage: { kind: 'error' | 'warning'; text: string; agoMs: number } | null;
  opModes: { autonomous: HubOpMode[]; teleop: HubOpMode[]; other: HubOpMode[]; hiddenSystem: number };
  telemetry: { lines: string[]; opModeName: string | null; agoMs: number | null; stopped: boolean; truncated: boolean };
}

export interface HubStatusOptions {
  link: RcLink;
  clock: Clock;
  station?: string;
  team?: string | null;
  /** Receives the one 'paired' entry per pairing. Optional (the bench may not log through it). */
  log?: RobotLogSink;
  batteryWarnV?: number;
}

/** "12.0, built September 2026". */
export function sdkWords(sdk: SdkVersion | null): string | null {
  if (!sdk) return null;
  const month = MONTHS[sdk.month - 1];
  return `${sdk.major}.${sdk.minor}, built ${month ? `${month} ` : ''}${sdk.year}`;
}

/** Hub text that may hold the hub Wi-Fi password is replaced before display. A keyword match: best effort only. */
export function redactHubText(text: string): string {
  return /pass(word|phrase)/i.test(text) ? HIDDEN_PASSWORD : text;
}

function clip(text: string, max: number): { text: string; cut: boolean } {
  return text.length > max ? { text: text.slice(0, max), cut: true } : { text, cut: false };
}

function numberText(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  return String(Math.round(n * 1000) / 1000);
}

export class HubStatusTracker {
  readonly link: RcLink;
  private readonly clock: Clock;
  private readonly station: string;
  private readonly team: string | null;
  private readonly log: RobotLogSink | null;
  private readonly warnV: number;
  private disposed = false;

  private pairings = 0;
  private pairedAt: number | null = null;
  private pings: Array<{ at: number; ms: number }> = [];
  private telemetryCount = 0;
  private telemetryUnreadable = 0;
  private errors = 0;
  private battery: { volts: number | null; noSensor: boolean; at: number } | null = null;
  private systemMessage: { kind: 'error' | 'warning'; text: string; at: number } | null = null;
  private frame: { lines: string[]; opModeName: string | null; at: number | null; stopped: boolean; truncated: boolean } = HubStatusTracker.emptyFrame();

  constructor(opts: HubStatusOptions) {
    this.link = opts.link;
    this.clock = opts.clock;
    this.station = opts.station ?? 'S1';
    this.team = opts.team ?? null;
    this.log = opts.log ?? null;
    this.warnV = opts.batteryWarnV ?? DEFAULT_BATTERY_WARN_V;
    this.link.on((e) => {
      if (this.disposed) return;
      try {
        this.handle(e);
      } catch {
        // Never throw into RcLink.receive: count it and carry on.
        this.errors += 1;
      }
    });
  }

  private static emptyFrame(): HubStatusTracker['frame'] {
    return { lines: [], opModeName: null, at: null, stopped: false, truncated: false };
  }

  /** Stops reading the link (it has no way to remove a listener). */
  dispose(): void {
    this.disposed = true;
  }

  /** Handles one link event. Protected so a test can prove a throwing handler is contained. */
  protected handle(e: LinkEvent): void {
    const now = this.clock.now();
    switch (e.t) {
      case 'state':
        if (e.state === 'paired') this.onPaired(now);
        else this.pairedAt = null;
        return;
      case 'rtt':
        this.pings.push({ at: e.at, ms: e.ms });
        this.prunePings(now);
        return;
      case 'telemetry':
        this.onTelemetry(e.payload, e.at);
        return;
      case 'notify':
        if (e.name === STOP_OPMODE) {
          // A STOP keeps the last OpMode's lines and marks them stopped.
          if (this.frame.opModeName !== null) this.frame.stopped = true;
        } else if (e.kind === 'init' && e.name !== this.frame.opModeName) {
          this.frame = { ...HubStatusTracker.emptyFrame(), opModeName: e.name };
        } else {
          this.frame.stopped = false;
        }
        return;
      default:
        return;
    }
  }

  private onPaired(now: number): void {
    this.pairings += 1;
    this.pairedAt = now;
    this.battery = null;
    this.systemMessage = null;
    this.frame = HubStatusTracker.emptyFrame();
    if (!this.log) return;
    try {
      this.log({
        type: 'desk.robot.ftc.hub',
        data: { station: this.station, team: this.team, kind: 'paired', robocolVersion: this.link.peerVersion, sdk: sdkWords(this.link.peerSdk) },
      });
    } catch {
      this.errors += 1;
    }
  }

  private onTelemetry(payload: Uint8Array, at: number): void {
    const d = decodeTelemetry(payload);
    if (!d.ok) {
      this.telemetryUnreadable += 1;
      return;
    }
    this.telemetryCount += 1;
    const t = d.telemetry;
    const user: Array<{ key: string; text: string }> = [];
    for (const [key, value] of t.strings) {
      switch (key) {
        case SystemTelemetryKey.RobotBattery: {
          if (value === NO_VOLTAGE_SENSOR) this.battery = { volts: null, noSensor: true, at };
          else {
            const volts = Number.parseFloat(value);
            if (Number.isFinite(volts)) this.battery = { volts, noSensor: false, at };
          }
          continue;
        }
        case SystemTelemetryKey.RcBattery:
          continue;
        case SystemTelemetryKey.Error:
        case SystemTelemetryKey.Warning:
          this.systemMessage = { kind: key === SystemTelemetryKey.Error ? 'error' : 'warning', text: clip(redactHubText(value), MAX_SYSTEM_MESSAGE_CHARS).text, at };
          continue;
        case SystemTelemetryKey.None:
          this.systemMessage = null;
          continue;
        default:
          // A key starting with NUL is hidden on the Driver Station; only the value shows.
          user.push({ key, text: key.startsWith('\u0000') ? value : `${key}: ${value}` });
      }
    }
    for (const [key, n] of t.numbers) user.push({ key, text: `${key}: ${numberText(n)}` });
    // A battery-only (or system-only) packet never clears the lines.
    if (user.length === 0) return;
    const active = this.link.opMode?.name ?? null;
    // A late packet after STOP must not replace the stopped OpMode's lines.
    if (active === STOP_OPMODE) return;
    if (t.sorted) user.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    let truncated = user.length > MAX_TELEMETRY_LINES;
    const lines = user.slice(0, MAX_TELEMETRY_LINES).map((u) => {
      const c = clip(u.text, MAX_TELEMETRY_LINE_CHARS);
      if (c.cut) truncated = true;
      return c.text;
    });
    this.frame = { lines, opModeName: active ?? this.frame.opModeName, at, stopped: false, truncated };
  }

  private prunePings(now: number): void {
    const cutoff = now - PING_WINDOW_MS;
    if (this.pings.length > 0 && this.pings[0]!.at < cutoff) this.pings = this.pings.filter((p) => p.at >= cutoff);
  }

  /** Call on the link's timer loop. Never throws. */
  tick(): void {
    try {
      this.prunePings(this.clock.now());
    } catch {
      this.errors += 1;
    }
  }

  private linkState(): HubLinkState {
    switch (this.link.state) {
      case 'idle':
        return 'notStarted';
      case 'pairing':
        return this.pairings > 0 ? 'rePairing' : 'discovering';
      case 'paired': {
        const f = this.link.freshness();
        return f === 'stale' ? 'stale' : f === 'lost' ? 'lost' : 'paired';
      }
      case 'rejected':
        return 'refusedOtherDs';
      case 'versionMismatch':
        return 'refusedVersion';
      case 'silent':
        return 'silent';
      case 'halted':
        return 'halted';
    }
  }

  private opModes(): HubStatusView['opModes'] {
    const out: HubStatusView['opModes'] = { autonomous: [], teleop: [], other: [], hiddenSystem: 0 };
    const active = this.link.opMode?.name ?? null;
    for (const o of this.link.opModeList ?? []) {
      const flavor = String(o.flavor).toUpperCase();
      if (flavor === 'SYSTEM' || isSystemOpMode(o.name)) {
        out.hiddenSystem += 1;
        continue;
      }
      const next = typeof o.autoTransition === 'string' && o.autoTransition && !isSystemOpMode(o.autoTransition) ? o.autoTransition : null;
      const item: HubOpMode = {
        name: o.name,
        group: o.group && o.group !== DEFAULT_OPMODE_GROUP ? o.group : null,
        next,
        source: typeof o.source === 'string' ? o.source : null,
        active: o.name === active,
      };
      if (flavor === 'AUTONOMOUS') out.autonomous.push(item);
      else if (flavor === 'TELEOP') out.teleop.push(item);
      else out.other.push(item);
    }
    return out;
  }

  view(): HubStatusView {
    const now = this.clock.now();
    const link = this.link;
    const pings = this.pings.filter((p) => p.at >= now - PING_WINDOW_MS);
    const avg = pings.length > 0 ? Math.round((pings.reduce((a, p) => a + p.ms, 0) / pings.length) * 10) / 10 : null;
    const max = pings.length > 0 ? Math.max(...pings.map((p) => p.ms)) : null;
    const b = this.battery;
    return {
      link: {
        state: this.linkState(),
        says: linkSays(link),
        lastPacketAgoMs: link.lastRxAt === null ? null : now - link.lastRxAt,
        pairedForMs: this.pairedAt === null ? null : now - this.pairedAt,
        commandsBlocked: link.commandsBlocked,
        rePairs: Math.max(0, this.pairings - 1),
      },
      ping: { lastMs: link.rttMs, avgMs: avg, maxMs: max, samples: pings.length },
      packets: {
        sent: link.counters.sent,
        received: link.counters.received,
        unreadable: link.counters.unreadable,
        telemetry: this.telemetryCount,
        telemetryUnreadable: this.telemetryUnreadable,
        gaveUp: link.counters.gaveUp,
        duplicates: link.counters.duplicatesIgnored,
        pending: link.pendingCount(),
        trackerErrors: this.errors,
      },
      rc: {
        robocolVersion: link.peerVersion,
        sdk: sdkWords(link.peerSdk),
        robotState: link.robotState === null ? null : (ROBOT_STATE_NAMES[link.robotState] ?? String(link.robotState)),
        activeOpMode: link.opMode ? { name: link.opMode.name, state: link.opMode.state } : null,
        isStopOpMode: link.opMode?.name === STOP_OPMODE,
      },
      battery: {
        volts: b?.volts ?? null,
        noSensor: b?.noSensor ?? false,
        agoMs: b ? now - b.at : null,
        low: b?.volts !== null && b?.volts !== undefined && b.volts < this.warnV,
        warnBelowV: this.warnV,
      },
      systemMessage: this.systemMessage ? { kind: this.systemMessage.kind, text: this.systemMessage.text, agoMs: now - this.systemMessage.at } : null,
      opModes: this.opModes(),
      telemetry: {
        lines: [...this.frame.lines],
        opModeName: this.frame.opModeName,
        agoMs: this.frame.at === null ? null : now - this.frame.at,
        stopped: this.frame.stopped,
        truncated: this.frame.truncated,
      },
    };
  }
}

/** Attaches a hub status tracker to any link (Mode D's, or a bench run's). */
export function trackLink(link: RcLink, opts: Omit<HubStatusOptions, 'link'>): HubStatusTracker {
  return new HubStatusTracker({ ...opts, link });
}
