/**
 * The envelope validator. Every event is checked before it is appended.
 *
 * Problems come back as plain sentences with the field path, so a person
 * reading a health panel or a test failure knows what to fix.
 */

import {
  AT_PATTERN,
  CONFIDENCES,
  KNOWN_SCHEMA_VERSIONS,
  OPTIONAL_ENVELOPE_KEYS,
  REQUIRED_ENVELOPE_KEYS,
  TYPE_PATTERN,
  VISIBILITIES,
  type AnyEnvelope,
} from './envelope.js';
import { REQUIRED_DATA_KEYS, TYPE_VISIBILITY, isCatalogType } from './catalog.js';
import type { ProgramRegistry } from './programs.js';
import { ULID_PATTERN } from './ulid.js';

export interface ValidationProblem {
  path: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  problems: ValidationProblem[];
  /** Envelope keys this reader does not know. They are kept, never dropped. */
  unknownKeys: string[];
}

export interface ValidateOptions {
  /** When given, `program` must be registered. */
  programs?: ProgramRegistry;
  /**
   * When true, a type outside the catalog is a problem. Readers leave this
   * off (they ignore unknown types); OpenArena's own writer turns it on.
   */
  requireKnownType?: boolean;
}

const KNOWN_KEYS = new Set<string>([...REQUIRED_ENVELOPE_KEYS, ...OPTIONAL_ENVELOPE_KEYS]);

export function validateEnvelope(value: unknown, options: ValidateOptions = {}): ValidationResult {
  const problems: ValidationProblem[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, problems: [{ path: '', message: 'An event must be a JSON object.' }], unknownKeys: [] };
  }
  const ev = value as Record<string, unknown>;

  for (const key of REQUIRED_ENVELOPE_KEYS) {
    if (!(key in ev) || ev[key] === undefined) add(key, `The required field "${key}" is missing.`);
  }

  if ('schemaVersion' in ev) {
    if (!Number.isInteger(ev.schemaVersion)) add('schemaVersion', 'schemaVersion must be a whole number.');
    else if (!KNOWN_SCHEMA_VERSIONS.includes(ev.schemaVersion as number)) {
      add('schemaVersion', `schemaVersion ${String(ev.schemaVersion)} is not one this reader knows.`);
    }
  }
  if ('stream' in ev && (typeof ev.stream !== 'string' || ev.stream.length === 0)) {
    add('stream', 'stream must be a non-empty string.');
  }
  if ('seq' in ev && (!Number.isInteger(ev.seq) || (ev.seq as number) < 1)) {
    add('seq', 'seq must be a whole number from 1.');
  }
  if ('id' in ev && (typeof ev.id !== 'string' || !ULID_PATTERN.test(ev.id))) {
    add('id', 'id must be a ULID (26 characters, Crockford base 32).');
  }
  if ('at' in ev && (typeof ev.at !== 'string' || !AT_PATTERN.test(ev.at))) {
    add('at', 'at must be ISO 8601 with milliseconds and an offset, such as 2026-12-20T09:30:00.000-08:00.');
  }
  if ('matchClock' in ev && ev.matchClock !== null && ev.matchClock !== undefined && typeof ev.matchClock !== 'number') {
    add('matchClock', 'matchClock must be a number of seconds or null.');
  }
  if ('program' in ev) {
    if (typeof ev.program !== 'string' || ev.program.length === 0) add('program', 'program must be a program id.');
    else if (options.programs && !options.programs.has(ev.program)) {
      add('program', `"${ev.program}" is not a registered program. Add its program profile first.`);
    }
  }
  if ('eventKey' in ev && (typeof ev.eventKey !== 'string' || ev.eventKey.length === 0)) {
    add('eventKey', 'eventKey must be a non-empty string.');
  }
  if ('matchKey' in ev && ev.matchKey !== null && ev.matchKey !== undefined && typeof ev.matchKey !== 'string') {
    add('matchKey', 'matchKey must be a string or null.');
  }
  if ('source' in ev && (typeof ev.source !== 'string' || ev.source.length === 0)) {
    add('source', 'source must be a non-empty string.');
  }
  if ('confidence' in ev && !CONFIDENCES.includes(ev.confidence as never)) {
    add('confidence', 'confidence must be authoritative, derived, or estimated.');
  }
  if ('by' in ev && ev.by !== undefined && typeof ev.by !== 'string') {
    add('by', 'by must be an opaque role, device, or person reference.');
  }
  if ('visibility' in ev && !VISIBILITIES.includes(ev.visibility as never)) {
    add('visibility', 'visibility must be public, team, or private.');
  }
  if ('data' in ev && (typeof ev.data !== 'object' || ev.data === null || Array.isArray(ev.data))) {
    add('data', 'data must be a JSON object.');
  }
  if ('sig' in ev && ev.sig !== undefined) {
    const sig = ev.sig as Record<string, unknown> | null;
    if (!sig || typeof sig !== 'object' || sig.alg !== 'Ed25519' || typeof sig.keyId !== 'string' || typeof sig.value !== 'string') {
      add('sig', 'sig must be {alg: "Ed25519", keyId, value}.');
    }
  }

  if ('type' in ev) {
    if (typeof ev.type !== 'string' || (!TYPE_PATTERN.test(ev.type) && ev.type !== 'announcement')) {
      add('type', 'type must be a dotted name such as match.loaded.');
    } else if (isCatalogType(ev.type)) {
      const required = REQUIRED_DATA_KEYS[ev.type];
      const data = (ev.data ?? {}) as Record<string, unknown>;
      if (typeof data === 'object' && data !== null) {
        for (const key of required) {
          if (!(key in data) || data[key] === undefined) {
            add(`data.${key}`, `${ev.type} needs data.${key}.`);
          }
        }
      }
      const fixed = TYPE_VISIBILITY[ev.type];
      if (fixed && ev.visibility !== fixed) {
        add('visibility', `${ev.type} must be written with visibility "${fixed}".`);
      }
      if (ev.type.startsWith('desk.robot.') && ev.visibility !== 'private') {
        add('visibility', 'Robot-control events are always private.');
      }
    } else if (options.requireKnownType) {
      add('type', `"${ev.type}" is not in the catalog.`);
    }
  }

  const unknownKeys = Object.keys(ev).filter((key) => !KNOWN_KEYS.has(key));
  return { ok: problems.length === 0, problems, unknownKeys };
}

/** Throws a readable error when the envelope is invalid. */
export function assertEnvelope(value: unknown, options?: ValidateOptions): asserts value is AnyEnvelope {
  const result = validateEnvelope(value, options);
  if (!result.ok) {
    const lines = result.problems.map((p) => (p.path ? `${p.path}: ${p.message}` : p.message));
    throw new EnvelopeError(lines.join(' '), result.problems);
  }
}

export class EnvelopeError extends Error {
  readonly problems: ValidationProblem[];
  constructor(message: string, problems: ValidationProblem[]) {
    super(message);
    this.name = 'EnvelopeError';
    this.problems = problems;
  }
}
