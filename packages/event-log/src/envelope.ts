/**
 * The shared event envelope (draft).
 *
 * One JSON object per line (NDJSON). Every draft of this package writes
 * `schemaVersion: 0`; only the frozen contract writes 1. A reader that sees 0
 * runs the package's 0-to-1 migration once it exists, and refuses a major
 * version it does not know.
 */

/** The schemaVersion every draft writes. Only the frozen contract writes 1. */
export const SCHEMA_VERSION = 0 as const;

/** Schema versions this reader understands. */
export const KNOWN_SCHEMA_VERSIONS: readonly number[] = [0];

/**
 * How certain a fact is. Whether a result is the event's record is the
 * separate `official` flag on score and ranking payloads, never a confidence.
 *
 * - `authoritative`: from the system of record, or a person's own recorded action.
 * - `derived`: computed, or a fallback entry standing in for a missing source.
 * - `estimated`: a projection (pace estimates, computed periods in linked mode).
 */
export type Confidence = 'authoritative' | 'derived' | 'estimated';
export const CONFIDENCES: readonly Confidence[] = ['authoritative', 'derived', 'estimated'];

/**
 * Who may see an event.
 * - `public`: may be served on the public feed.
 * - `team`: stays with the writing team (Kinetic streams).
 * - `private`: never leaves the writer.
 */
export type Visibility = 'public' | 'team' | 'private';
export const VISIBILITIES: readonly Visibility[] = ['public', 'team', 'private'];

/**
 * Known `source` values. The field is an open string; readers treat an
 * unknown value as an unnamed source.
 */
export const KNOWN_SOURCES = [
  'cheesy',
  'cheesylite',
  'ftclive',
  'fms-companion',
  'frcevents',
  'ftcevents',
  'tba',
  'nexus',
  'ftcscout',
  'statbotics',
  'manual',
  'timer',
  'csv',
  'computed',
  'kinetic',
  'replay',
  'demo',
  'fieldside',
] as const;
export type KnownSource = (typeof KNOWN_SOURCES)[number];
export type Source = KnownSource | (string & {});

/** Ed25519 signature over the event without `sig`, in RFC 8785 canonical form. */
export interface Signature {
  alg: 'Ed25519';
  keyId: string;
  /** Base64url signature bytes. */
  value: string;
}

/**
 * The envelope. `data` is typed per event type through {@link EventOf}.
 *
 * `by` is always opaque: an operator role (`scorer:red`, `headReferee`), a
 * paired device (`device:<id>`), or a person reference (`person:<localId>`).
 * It is never a person's name, at any visibility.
 */
export interface Envelope<TType extends string = string, TData = Record<string, unknown>> {
  schemaVersion: number;
  /** The log this event belongs to, such as `desk:<eventKey>`. Unique per writer. */
  stream: string;
  /** Starts at 1 per stream, increases by exactly 1, survives restarts. */
  seq: number;
  /** Sortable unique id (ULID). */
  id: string;
  /** Writer's wall clock, ISO 8601 with offset and milliseconds. */
  at: string;
  /** Signed seconds on the season's match clock; null outside a match. */
  matchClock?: number | null;
  /** Program profile id, lowercase (`ftc`, `frc`, ...), checked against the registry. */
  program: string;
  eventKey: string;
  matchKey?: string | null;
  source: Source;
  confidence: Confidence;
  by?: string;
  visibility: Visibility;
  type: TType;
  data: TData;
  sig?: Signature;
}

/** An envelope whose `data` is not yet narrowed. */
export type AnyEnvelope = Envelope<string, Record<string, unknown>>;

/** The fields a writer supplies; the log fills in schemaVersion, stream, seq, id, and at. */
export type EnvelopeInput<TType extends string = string, TData = Record<string, unknown>> = Omit<
  Envelope<TType, TData>,
  'schemaVersion' | 'stream' | 'seq' | 'id' | 'at'
> & { at?: string };

/** Required envelope keys, in the order the JSON Schema lists them. */
export const REQUIRED_ENVELOPE_KEYS = [
  'schemaVersion',
  'stream',
  'seq',
  'id',
  'at',
  'program',
  'eventKey',
  'source',
  'confidence',
  'visibility',
  'type',
  'data',
] as const;

/** Optional envelope keys. Anything else is an unknown field (kept, never dropped). */
export const OPTIONAL_ENVELOPE_KEYS = ['matchClock', 'matchKey', 'by', 'sig'] as const;

/**
 * ISO 8601 with an explicit offset (or Z) and exactly three fractional digits.
 * Example: 2026-12-20T09:30:00.000-08:00
 */
export const AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(Z|[+-]\d{2}:\d{2})$/;

/** Dotted lowercase type names, such as `match.loaded` or `desk.robot.stopAll`. */
export const TYPE_PATTERN = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;

/** Formats a Date as ISO 8601 with the local offset and milliseconds. */
export function formatAt(date: Date, offsetMinutes = -date.getTimezoneOffset()): string {
  const shifted = new Date(date.getTime() + offsetMinutes * 60_000);
  const base = shifted.toISOString().slice(0, 23);
  if (offsetMinutes === 0) return `${base}Z`;
  const sign = offsetMinutes > 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${base}${sign}${hh}:${mm}`;
}
