/**
 * Robocol wire format for FTC SDK 12.0 (Robocol version 124), reimplemented
 * from the published byte layouts. EXPERIMENTAL and UNVERIFIED on hardware.
 *
 * Plain UDP, big-endian. Every message but PEER_DISCOVERY has a 5-byte
 * header: type (u8), payload length (u16, bytes after the header), and a
 * sequence number (u16). There is no authentication and no stop-reason field.
 *
 * Decoding never throws: it returns `{ ok: true, msg }` or `{ ok: false, reason, raw }`.
 */

import { ROBOCOL_VERSION } from '@openarena/domain';

export const MsgType = {
  Empty: 0,
  Heartbeat: 1,
  Gamepad: 2,
  PeerDiscovery: 3,
  Command: 4,
  Telemetry: 5,
  KeepAlive: 6,
} as const;
export type MsgTypeValue = (typeof MsgType)[keyof typeof MsgType];

/** The peer type byte inside a PEER_DISCOVERY message (not a message type). */
export const PeerType = {
  NotSet: 0,
  Peer: 1,
  GroupOwner: 2,
  /** The Robot Controller already has another Driver Station. */
  RejectedOtherDs: 3,
} as const;

/** The Robot Controller's event loop state, as sent in heartbeat echoes and state notifies. */
export const RobotState = {
  Unknown: -1,
  NotStarted: 0,
  Init: 1,
  Running: 2,
  Stopped: 3,
  EmergencyStop: 4,
} as const;

export const ROBOT_STATE_NAMES: Record<number, string> = {
  [-1]: 'UNKNOWN',
  0: 'NOT_STARTED',
  1: 'INIT',
  2: 'RUNNING',
  3: 'STOPPED',
  4: 'EMERGENCY_STOP',
};

export const Cmd = {
  InitOpMode: 'CMD_INIT_OP_MODE',
  RunOpMode: 'CMD_RUN_OP_MODE',
  RequestOpModeList: 'CMD_REQUEST_OP_MODE_LIST',
  SetMatchNumber: 'CMD_SET_MATCH_NUMBER',
  NotifyInitOpMode: 'CMD_NOTIFY_INIT_OP_MODE',
  NotifyRunOpMode: 'CMD_NOTIFY_RUN_OP_MODE',
  NotifyRobotState: 'CMD_NOTIFY_ROBOT_STATE',
  NotifyOpModeList: 'CMD_NOTIFY_OP_MODE_LIST',
  /** Named only so it can be refused: see NEVER_SEND_COMMANDS. */
  RequestAboutInfo: 'CMD_REQUEST_ABOUT_INFO',
} as const;

/**
 * Commands OpenArena never sends, with the reason. The hub answers
 * CMD_REQUEST_ABOUT_INFO with its About info, whose network text carries the
 * hub Wi-Fi passphrase in clear text (SDK 12.0 AccessPointAssistant.getInfo).
 */
export const NEVER_SEND_COMMANDS: ReadonlyMap<string, string> = new Map([
  [Cmd.RequestAboutInfo, 'OpenArena never asks the hub for its About info: the reply carries the hub Wi-Fi password.'],
]);

/** Telemetry keys the Robot Controller's event loop sends on its own (SDK 12.0 EventLoopManager). */
export const SystemTelemetryKey = {
  None: '$System$None$',
  Error: '$System$Error$',
  Warning: '$System$Warning$',
  RobotBattery: '$Robot$Battery$Level$',
  RcBattery: '$RobotController$Battery$Status$',
} as const;

/** The battery value when the hub's active configuration has no voltage sensor. */
export const NO_VOLTAGE_SENSOR = '$no$voltage$sensor$';

/** The stop OpMode. Any command whose extra is this name stops the robot, whatever the command name. */
export const STOP_OPMODE = '$Stop$Robot$';

/** System OpModes start and end with `$`. OpenArena never INITs one except the stop OpMode. */
export function isSystemOpMode(name: string): boolean {
  return name.length >= 2 && name.startsWith('$') && name.endsWith('$');
}

export const HEADER_BYTES = 5;
export const DISCOVERY_BYTES = 13;
export const DISCOVERY_PAYLOAD_LENGTH = 10;
export const MAX_PACKET_BYTES = 65520;
export const MAX_TZ_BYTES = 127;
export const GAMEPAD_PAYLOAD_BYTES = 60;

export interface SdkVersion {
  month: number;
  year: number;
  major: number;
  minor: number;
}

/** PROPOSED default: the SDK 12.0.0 build month and year. Mirrored from the Robot Controller once it replies. */
export const DEFAULT_SDK_VERSION: Readonly<SdkVersion> = Object.freeze({ month: 9, year: 2026, major: 12, minor: 0 });

export interface DiscoveryMsg {
  kind: 'discovery';
  seq: number;
  version: number;
  peerType: number;
  sdk: SdkVersion;
}

export interface HeartbeatMsg {
  kind: 'heartbeat';
  seq: number;
  /** Sender's monotonic nanoseconds; echoed unchanged. */
  timestampNs: bigint;
  robotState: number;
  /** Sender wall clock ms (Unix epoch). */
  t0: number;
  /** Robot Controller wall clock ms at receipt (0 from a Driver Station). */
  t1: number;
  /** Robot Controller wall clock ms at send (0 from a Driver Station). */
  t2: number;
  tz: string;
}

export interface CommandMsg {
  kind: 'command';
  seq: number;
  /** Identity, not time: commands match on name plus timestamp. */
  timestampNs: bigint;
  ack: boolean;
  name: string;
  /** Present only when `ack` is false. */
  extra: string | null;
}

export interface OpaqueMsg {
  kind: 'gamepad' | 'telemetry' | 'keepalive' | 'empty';
  seq: number;
  typeByte: number;
  payload: Uint8Array;
}

export type RobocolMsg = DiscoveryMsg | HeartbeatMsg | CommandMsg | OpaqueMsg;

export type DecodeResult = { ok: true; msg: RobocolMsg } | { ok: false; reason: string; raw: Uint8Array };

const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

function view(buf: Uint8Array): DataView {
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
}

function u16(n: number): number {
  return n & 0xffff;
}

// ---------------------------------------------------------------------------
// Encoders
// ---------------------------------------------------------------------------

export function encodeDiscovery(opts: { seq: number; peerType?: number; version?: number; sdk?: SdkVersion }): Uint8Array {
  const sdk = opts.sdk ?? DEFAULT_SDK_VERSION;
  const out = new Uint8Array(DISCOVERY_BYTES);
  const v = view(out);
  v.setUint8(0, MsgType.PeerDiscovery);
  v.setUint16(1, DISCOVERY_PAYLOAD_LENGTH);
  v.setUint8(3, (opts.version ?? ROBOCOL_VERSION) & 0xff);
  v.setUint8(4, opts.peerType ?? PeerType.Peer);
  v.setUint16(5, u16(opts.seq));
  v.setUint8(7, sdk.month & 0xff);
  v.setUint16(8, sdk.year & 0xffff);
  v.setUint8(10, sdk.major & 0xff);
  v.setUint8(11, sdk.minor & 0xff);
  v.setUint8(12, 0);
  return out;
}

export function encodeHeartbeat(msg: Omit<HeartbeatMsg, 'kind'>): Uint8Array {
  let tz = utf8.encode(msg.tz);
  if (tz.length > MAX_TZ_BYTES) tz = utf8.encode('UTC');
  const payloadLength = 34 + tz.length;
  const out = new Uint8Array(HEADER_BYTES + payloadLength);
  const v = view(out);
  v.setUint8(0, MsgType.Heartbeat);
  v.setUint16(1, payloadLength);
  v.setUint16(3, u16(msg.seq));
  v.setBigInt64(5, msg.timestampNs);
  v.setInt8(13, msg.robotState);
  v.setBigInt64(14, BigInt(Math.trunc(msg.t0)));
  v.setBigInt64(22, BigInt(Math.trunc(msg.t1)));
  v.setBigInt64(30, BigInt(Math.trunc(msg.t2)));
  v.setUint8(38, tz.length);
  out.set(tz, 39);
  return out;
}

export function encodeCommand(msg: { seq: number; timestampNs: bigint; ack: boolean; name: string; extra?: string | null }): Uint8Array {
  const name = utf8.encode(msg.name);
  const extra = msg.ack ? null : utf8.encode(msg.extra ?? '');
  const payloadLength = 8 + 1 + 2 + name.length + (extra ? 2 + extra.length : 0);
  if (HEADER_BYTES + payloadLength > MAX_PACKET_BYTES) throw new RangeError('Robocol command is larger than the largest packet.');
  const out = new Uint8Array(HEADER_BYTES + payloadLength);
  const v = view(out);
  v.setUint8(0, MsgType.Command);
  v.setUint16(1, payloadLength);
  v.setUint16(3, u16(msg.seq));
  v.setBigInt64(5, msg.timestampNs);
  v.setUint8(13, msg.ack ? 1 : 0);
  v.setUint16(14, name.length);
  out.set(name, 16);
  if (extra) {
    const at = 16 + name.length;
    v.setUint16(at, extra.length);
    out.set(extra, at + 2);
  }
  return out;
}

/** The acknowledgment of a received command: same name and timestamp, the received sequence number, no extra. */
export function encodeAck(cmd: { seq: number; timestampNs: bigint; name: string }): Uint8Array {
  return encodeCommand({ seq: cmd.seq, timestampNs: cmd.timestampNs, ack: true, name: cmd.name });
}

/** A resting gamepad packet (simulators only; OpenArena's Mode D sends no gamepad packets in the beta). */
export function encodeGamepad(seq: number, payload: Uint8Array = new Uint8Array(GAMEPAD_PAYLOAD_BYTES)): Uint8Array {
  const out = new Uint8Array(HEADER_BYTES + payload.length);
  const v = view(out);
  v.setUint8(0, MsgType.Gamepad);
  v.setUint16(1, payload.length);
  v.setUint16(3, u16(seq));
  out.set(payload, HEADER_BYTES);
  return out;
}

// ---------------------------------------------------------------------------
// Decoder
// ---------------------------------------------------------------------------

function fail(reason: string, raw: Uint8Array): DecodeResult {
  return { ok: false, reason, raw };
}

function readUtf8(buf: Uint8Array, start: number, length: number): string | null {
  try {
    return strictUtf8.decode(buf.subarray(start, start + length));
  } catch {
    return null;
  }
}

/** Reads only byte 0, as the Robot Controller does to classify a datagram. */
export function peekType(buf: Uint8Array): number | null {
  return buf.length > 0 ? buf[0]! : null;
}

export function decode(buf: Uint8Array): DecodeResult {
  try {
    return decodeUnsafe(buf);
  } catch {
    return fail('unreadable', buf);
  }
}

function decodeUnsafe(buf: Uint8Array): DecodeResult {
  if (buf.length === 0) return fail('empty datagram', buf);
  if (buf.length > MAX_PACKET_BYTES) return fail('oversized datagram', buf);
  const v = view(buf);
  const type = v.getUint8(0);

  if (type === MsgType.PeerDiscovery) {
    if (buf.length !== DISCOVERY_BYTES) return fail('discovery must be 13 bytes', buf);
    if (v.getUint16(1) !== DISCOVERY_PAYLOAD_LENGTH) return fail('discovery payload length must be 10', buf);
    return {
      ok: true,
      msg: {
        kind: 'discovery',
        version: v.getUint8(3),
        peerType: v.getUint8(4),
        seq: v.getUint16(5),
        sdk: { month: v.getUint8(7), year: v.getUint16(8), major: v.getUint8(10), minor: v.getUint8(11) },
      },
    };
  }

  if (buf.length < HEADER_BYTES) return fail('shorter than the header', buf);
  const payloadLength = v.getUint16(1);
  const seq = v.getUint16(3);
  if (HEADER_BYTES + payloadLength !== buf.length) return fail('payload length disagrees with the datagram length', buf);
  const payload = buf.subarray(HEADER_BYTES);

  switch (type) {
    case MsgType.Heartbeat: {
      if (payloadLength < 34) return fail('heartbeat too short', buf);
      const tzLen = v.getUint8(38);
      if (tzLen > MAX_TZ_BYTES) return fail('heartbeat time zone too long', buf);
      if (payloadLength !== 34 + tzLen) return fail('heartbeat time zone length disagrees', buf);
      const tz = readUtf8(buf, 39, tzLen);
      if (tz === null) return fail('heartbeat time zone is not UTF-8', buf);
      return {
        ok: true,
        msg: {
          kind: 'heartbeat',
          seq,
          timestampNs: v.getBigInt64(5),
          robotState: v.getInt8(13),
          t0: Number(v.getBigInt64(14)),
          t1: Number(v.getBigInt64(22)),
          t2: Number(v.getBigInt64(30)),
          tz,
        },
      };
    }
    case MsgType.Command: {
      if (payloadLength < 11) return fail('command too short', buf);
      const timestampNs = v.getBigInt64(5);
      const ackByte = v.getUint8(13);
      if (ackByte > 1) return fail('command ack flag is not 0 or 1', buf);
      const nameLen = v.getUint16(14);
      if (16 + nameLen > buf.length) return fail('command name runs past the end', buf);
      const name = readUtf8(buf, 16, nameLen);
      if (name === null) return fail('command name is not UTF-8', buf);
      const ack = ackByte === 1;
      if (ack) {
        if (16 + nameLen !== buf.length) return fail('command ack has trailing bytes', buf);
        return { ok: true, msg: { kind: 'command', seq, timestampNs, ack, name, extra: null } };
      }
      const at = 16 + nameLen;
      if (at + 2 > buf.length) return fail('command extra length missing', buf);
      const extraLen = v.getUint16(at);
      if (at + 2 + extraLen !== buf.length) return fail('command extra length disagrees', buf);
      const extra = readUtf8(buf, at + 2, extraLen);
      if (extra === null) return fail('command extra is not UTF-8', buf);
      return { ok: true, msg: { kind: 'command', seq, timestampNs, ack, name, extra } };
    }
    case MsgType.Gamepad:
      return { ok: true, msg: { kind: 'gamepad', seq, typeByte: type, payload } };
    case MsgType.Telemetry:
      return { ok: true, msg: { kind: 'telemetry', seq, typeByte: type, payload } };
    case MsgType.KeepAlive:
      return { ok: true, msg: { kind: 'keepalive', seq, typeByte: type, payload } };
    default:
      // The Robot Controller maps unknown type bytes to EMPTY.
      return { ok: true, msg: { kind: 'empty', seq, typeByte: type, payload } };
  }
}

// ---------------------------------------------------------------------------
// Telemetry (display only)
// ---------------------------------------------------------------------------

/**
 * A TELEMETRY message (SDK 12.0 TelemetryMessage). Payload after the header:
 * int64 timestamp (wall ms), u8 sorted, i8 robot state, u8 tag length and
 * tag, u8 string count then each { u16 key length, key, u16 value length,
 * value }, u8 number count then each { u16 key length, key, float32 }.
 * Arrays keep packet order. Display only: nothing here gates a robot.
 */
export interface TelemetryMsg {
  timestampMs: number;
  sorted: boolean;
  robotState: number;
  tag: string;
  strings: Array<[string, string]>;
  numbers: Array<[string, number]>;
}

export type TelemetryDecodeResult = { ok: true; telemetry: TelemetryMsg } | { ok: false; reason: string };

const MAX_TELEMETRY_ENTRIES = 255;
const MAX_TELEMETRY_KEY_BYTES = 0xffff;
const MAX_TELEMETRY_TAG_BYTES = 0xff;
const lenientUtf8 = new TextDecoder('utf-8');

/** Decodes a TELEMETRY payload (header already stripped). Never throws; text is decoded leniently because it is display only. */
export function decodeTelemetry(payload: Uint8Array): TelemetryDecodeResult {
  try {
    return decodeTelemetryUnsafe(payload);
  } catch {
    return { ok: false, reason: 'unreadable telemetry' };
  }
}

function decodeTelemetryUnsafe(buf: Uint8Array): TelemetryDecodeResult {
  const v = view(buf);
  let at = 0;
  const need = (n: number): boolean => at + n <= buf.length;
  const text = (n: number): string => {
    const s = lenientUtf8.decode(buf.subarray(at, at + n));
    at += n;
    return s;
  };
  if (!need(11)) return { ok: false, reason: 'telemetry too short' };
  const timestampMs = Number(v.getBigInt64(0));
  const sorted = v.getUint8(8) !== 0;
  const robotState = v.getInt8(9);
  const tagLen = v.getUint8(10);
  at = 11;
  if (!need(tagLen)) return { ok: false, reason: 'telemetry tag runs past the end' };
  const tag = text(tagLen);
  if (!need(1)) return { ok: false, reason: 'telemetry string count missing' };
  const stringCount = v.getUint8(at);
  at += 1;
  const strings: Array<[string, string]> = [];
  for (let i = 0; i < stringCount; i += 1) {
    if (!need(2)) return { ok: false, reason: 'telemetry key length missing' };
    const keyLen = v.getUint16(at);
    at += 2;
    if (!need(keyLen)) return { ok: false, reason: 'telemetry key runs past the end' };
    const key = text(keyLen);
    if (!need(2)) return { ok: false, reason: 'telemetry value length missing' };
    const valueLen = v.getUint16(at);
    at += 2;
    if (!need(valueLen)) return { ok: false, reason: 'telemetry value runs past the end' };
    strings.push([key, text(valueLen)]);
  }
  if (!need(1)) return { ok: false, reason: 'telemetry number count missing' };
  const numberCount = v.getUint8(at);
  at += 1;
  const numbers: Array<[string, number]> = [];
  for (let i = 0; i < numberCount; i += 1) {
    if (!need(2)) return { ok: false, reason: 'telemetry key length missing' };
    const keyLen = v.getUint16(at);
    at += 2;
    if (!need(keyLen)) return { ok: false, reason: 'telemetry key runs past the end' };
    const key = text(keyLen);
    if (!need(4)) return { ok: false, reason: 'telemetry number runs past the end' };
    numbers.push([key, v.getFloat32(at)]);
    at += 4;
  }
  if (at !== buf.length) return { ok: false, reason: 'telemetry has trailing bytes' };
  return { ok: true, telemetry: { timestampMs, sorted, robotState, tag, strings, numbers } };
}

/** Encodes a whole TELEMETRY packet, header included (the fake Robot Controller and tests). Throws RangeError past the SDK's limits. */
export function encodeTelemetry(msg: TelemetryMsg & { seq: number }): Uint8Array {
  if (msg.strings.length > MAX_TELEMETRY_ENTRIES || msg.numbers.length > MAX_TELEMETRY_ENTRIES) throw new RangeError('Telemetry holds at most 255 strings and 255 numbers.');
  const tag = utf8.encode(msg.tag);
  if (tag.length > MAX_TELEMETRY_TAG_BYTES) throw new RangeError('Telemetry tag is longer than 255 bytes.');
  const strings = msg.strings.map(([k, val]) => [utf8.encode(k), utf8.encode(val)] as const);
  const numbers = msg.numbers.map(([k, n]) => [utf8.encode(k), n] as const);
  for (const [k, val] of strings) if (k.length > MAX_TELEMETRY_KEY_BYTES || val.length > MAX_TELEMETRY_KEY_BYTES) throw new RangeError('Telemetry key or value is longer than 65535 bytes.');
  for (const [k] of numbers) if (k.length > MAX_TELEMETRY_KEY_BYTES) throw new RangeError('Telemetry key is longer than 65535 bytes.');
  let payloadLength = 8 + 1 + 1 + 1 + tag.length + 1 + 1;
  for (const [k, val] of strings) payloadLength += 2 + k.length + 2 + val.length;
  for (const [k] of numbers) payloadLength += 2 + k.length + 4;
  if (HEADER_BYTES + payloadLength > MAX_PACKET_BYTES) throw new RangeError('Robocol telemetry is larger than the largest packet.');
  const out = new Uint8Array(HEADER_BYTES + payloadLength);
  const v = view(out);
  v.setUint8(0, MsgType.Telemetry);
  v.setUint16(1, payloadLength);
  v.setUint16(3, u16(msg.seq));
  v.setBigInt64(5, BigInt(Math.trunc(msg.timestampMs)));
  v.setUint8(13, msg.sorted ? 1 : 0);
  v.setInt8(14, msg.robotState);
  v.setUint8(15, tag.length);
  out.set(tag, 16);
  let at = 16 + tag.length;
  v.setUint8(at, strings.length);
  at += 1;
  for (const [k, val] of strings) {
    v.setUint16(at, k.length);
    out.set(k, at + 2);
    at += 2 + k.length;
    v.setUint16(at, val.length);
    out.set(val, at + 2);
    at += 2 + val.length;
  }
  v.setUint8(at, numbers.length);
  at += 1;
  for (const [k, n] of numbers) {
    v.setUint16(at, k.length);
    out.set(k, at + 2);
    at += 2 + k.length;
    v.setFloat32(at, n);
    at += 4;
  }
  return out;
}

/** True when a command (of any name) carries the stop OpMode as its extra. Such a command is never held back. */
export function isStopCommand(msg: RobocolMsg): boolean {
  return msg.kind === 'command' && !msg.ack && msg.extra === STOP_OPMODE;
}

export function commandKey(name: string, timestampNs: bigint): string {
  return `${name}#${timestampNs.toString()}`;
}

export function toHex(buf: Uint8Array): string {
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join(' ');
}
