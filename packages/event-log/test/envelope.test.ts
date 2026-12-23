import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AT_PATTERN,
  ProgramRegistry,
  REQUIRED_ENVELOPE_KEYS,
  SCHEMA_VERSION,
  canonicalize,
  createUlidFactory,
  formatAt,
  formatMatchKey,
  parseMatchKey,
  parseNdjson,
  publicOnly,
  toNdjsonLine,
  ulidTime,
  validateEnvelope,
  type AnyEnvelope,
} from '../src/index.js';

function sample(overrides: Partial<AnyEnvelope> = {}): AnyEnvelope {
  return {
    schemaVersion: SCHEMA_VERSION,
    stream: 'desk:demo-scrimmage',
    seq: 1,
    id: createUlidFactory(() => new Uint8Array(10))(1_766_000_000_000),
    at: '2026-12-20T09:30:00.000-08:00',
    program: 'ftc',
    eventKey: 'demo-scrimmage',
    source: 'openarena',
    confidence: 'authoritative',
    visibility: 'public',
    type: 'match.started',
    data: { matchKey: 'qm1', fieldId: '1' },
    ...overrides,
  };
}

describe('envelope', () => {
  it('drafts write schemaVersion 0', () => {
    expect(SCHEMA_VERSION).toBe(0);
  });

  it('accepts a valid event', () => {
    const programs = new ProgramRegistry(['ftc']);
    const result = validateEnvelope(sample(), { programs, requireKnownType: true });
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('reports each missing required field by name', () => {
    const result = validateEnvelope({});
    for (const key of REQUIRED_ENVELOPE_KEYS) {
      expect(result.problems.some((p) => p.path === key)).toBe(true);
    }
  });

  it('refuses an unregistered program and an unknown schema version', () => {
    const programs = new ProgramRegistry(['frc']);
    const result = validateEnvelope(sample({ schemaVersion: 1 }), { programs });
    expect(result.problems.map((p) => p.path).sort()).toEqual(['program', 'schemaVersion']);
  });

  it('checks required payload keys for catalog types', () => {
    const result = validateEnvelope(sample({ type: 'match.loaded', data: { matchKey: 'qm1' } }));
    expect(result.problems.map((p) => p.path)).toEqual(['data.fieldId', 'data.sides', 'data.isReplay']);
  });

  it('keeps robot-control events private', () => {
    const result = validateEnvelope(
      sample({ type: 'desk.robot.stopAll', visibility: 'public', data: { matchKey: 'qm1', byRole: 'fieldLead' } }),
    );
    expect(result.ok).toBe(false);
    expect(result.problems[0]?.path).toBe('visibility');
  });

  describe('desk types for events, practice, the hub panel, and the bench', () => {
    const programs = new ProgramRegistry(['ftc']);
    const samples: Array<{ type: string; visibility: AnyEnvelope['visibility']; data: Record<string, unknown> }> = [
      { type: 'desk.event.closed', visibility: 'private', data: { next: 'open', byRole: 'admin', robotStop: 'confirmed', matchesAborted: ['qm3'], sessionsEnded: 2 } },
      { type: 'desk.event.opened', visibility: 'private', data: { byRole: 'admin', fromEventKey: 'demo-practice-a' } },
      { type: 'desk.event.deleted', visibility: 'private', data: { eventKey: 'demo-practice-b', copies: 1, byRole: 'admin' } },
      { type: 'desk.practice.opened', visibility: 'private', data: { matchKey: 'pm1', byRole: 'desk', unlisted: ['88801'], repeatOf: null } },
      { type: 'desk.practice.closed', visibility: 'public', data: { matchKey: 'pm1', outcome: 'kept', byRole: 'desk' } },
      { type: 'desk.robot.ftc.hub', visibility: 'private', data: { station: 'S1', team: '1001', kind: 'paired', robocolVersion: 124, sdk: '12.0, built September 2026' } },
      { type: 'desk.robot.bench.rules', visibility: 'private', data: { hubKey: 'hub-1', hubLabel: 'Bench hub 1', items: ['blocks', 'clear', 'power'], byRole: 'admin' } },
      {
        type: 'desk.robot.bench.result',
        visibility: 'private',
        data: { hubKey: 'hub-1', hubLabel: 'Bench hub 1', test: 'B3', result: 'pass', runId: 'r1', trials: 50, planTrials: 50, measured: { stopAckMsMax: 42 }, sdk: '12.0', robocolVersion: 124, rcAppVersion: null, openArenaVersion: '0.1.0-beta.3+abc1234', byRole: 'admin' },
      },
      { type: 'desk.robot.stopAll', visibility: 'private', data: { matchKey: null, byRole: 'loopback', via: 'desktopKey' } },
      { type: 'desk.robot.stopAll', visibility: 'private', data: { matchKey: 'qm1', byRole: 'fieldLead' } },
      {
        type: 'desk.robot.setting',
        visibility: 'private',
        data: { value: 'test', transport: 'udp', byRole: 'admin', reason: 'Bench tests.', acknowledgedUnverified: true, purpose: 'bench', benchHubKey: 'hub-1' },
      },
    ];

    for (const s of samples) {
      it(`${s.type} validates as ${s.visibility}${s.data.via ? ' with via' : ''}${s.data.purpose ? ' with purpose' : ''}`, () => {
        const result = validateEnvelope(sample(s as Partial<AnyEnvelope>), { programs, requireKnownType: true });
        expect(result.problems).toEqual([]);
      });
    }

    it('refuses each new type at the wrong visibility', () => {
      for (const s of samples) {
        const wrong = s.visibility === 'public' ? 'private' : 'public';
        const result = validateEnvelope(sample({ ...s, visibility: wrong } as Partial<AnyEnvelope>), { programs, requireKnownType: true });
        expect(result.problems.some((p) => p.path === 'visibility')).toBe(true);
      }
    });

    it('refuses each new type without its required keys', () => {
      const missing: Record<string, string[]> = {
        'desk.event.closed': ['data.next', 'data.byRole', 'data.robotStop', 'data.matchesAborted', 'data.sessionsEnded'],
        'desk.event.opened': ['data.byRole', 'data.fromEventKey'],
        'desk.event.deleted': ['data.eventKey', 'data.copies', 'data.byRole'],
        'desk.practice.opened': ['data.matchKey', 'data.byRole', 'data.unlisted', 'data.repeatOf'],
        'desk.practice.closed': ['data.matchKey', 'data.outcome', 'data.byRole'],
        'desk.robot.ftc.hub': ['data.station', 'data.team', 'data.kind'],
        'desk.robot.bench.rules': ['data.hubKey', 'data.items', 'data.byRole'],
        'desk.robot.bench.result': ['data.hubKey', 'data.test', 'data.result', 'data.measured', 'data.openArenaVersion', 'data.byRole'],
      };
      for (const [type, paths] of Object.entries(missing)) {
        const visibility = type === 'desk.practice.closed' ? 'public' : 'private';
        const result = validateEnvelope(sample({ type, visibility, data: {} }), { programs, requireKnownType: true });
        expect(result.problems.map((p) => p.path)).toEqual(paths);
      }
      const noOutcome = validateEnvelope(sample({ type: 'desk.practice.closed', data: { matchKey: 'pm1', byRole: 'desk' } }));
      expect(noOutcome.problems.map((p) => p.path)).toEqual(['data.outcome']);
    });
  });

  it('keeps unknown envelope fields and ignores unknown types for readers', () => {
    const ev = { ...sample({ type: 'other.thing' }), extraField: 1 };
    const result = validateEnvelope(ev);
    expect(result.ok).toBe(true);
    expect(result.unknownKeys).toEqual(['extraField']);
    expect(validateEnvelope(ev, { requireKnownType: true }).ok).toBe(false);
  });

  it('matches the JSON Schema required list', () => {
    const schema = JSON.parse(readFileSync(new URL('../schema/envelope.schema.json', import.meta.url), 'utf8'));
    expect(schema.required).toEqual([...REQUIRED_ENVELOPE_KEYS]);
  });
});

describe('time and ids', () => {
  it('formats at with offset and milliseconds', () => {
    const at = formatAt(new Date(Date.UTC(2026, 11, 20, 17, 30, 0, 5)), -480);
    expect(at).toBe('2026-12-20T09:30:00.005-08:00');
    expect(AT_PATTERN.test(at)).toBe(true);
    expect(formatAt(new Date(0), 0)).toBe('1970-01-01T00:00:00.000Z');
  });

  it('makes sortable, monotonic ULIDs', () => {
    const make = createUlidFactory();
    const ids = [make(1000), make(1000), make(1000), make(2000)];
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(4);
    expect(ulidTime(ids[3]!)).toBe(2000);
  });
});

describe('canonical JSON', () => {
  it('sorts keys and drops undefined members', () => {
    expect(canonicalize({ b: 1, a: [true, null, 'x'], c: undefined, d: { z: 1, y: 2 } })).toBe(
      '{"a":[true,null,"x"],"b":1,"d":{"y":2,"z":1}}',
    );
  });

  it('refuses non-finite numbers', () => {
    expect(() => canonicalize({ a: Number.NaN })).toThrow();
  });

  it('is stable across key order', () => {
    const a = canonicalize({ x: 1, y: { b: 2, a: 1 } });
    const b = canonicalize({ y: { a: 1, b: 2 }, x: 1 });
    expect(createHash('sha256').update(a).digest('hex')).toBe(createHash('sha256').update(b).digest('hex'));
  });
});

describe('match keys', () => {
  it('round-trips each level', () => {
    for (const parts of [
      { level: 'qualification', number: 12 },
      { level: 'practice', number: 3 },
      { level: 'playoff', set: 2, number: 1 },
      { level: 'final', set: 1, number: 2 },
      { level: 'test', number: 1 },
      { level: 'scrimmage', number: 4 },
    ] as const) {
      expect(parseMatchKey(formatMatchKey(parts))).toEqual(parts);
    }
    expect(formatMatchKey({ level: 'qualification', number: 12 })).toBe('qm12');
    expect(parseMatchKey('nonsense')).toBeNull();
  });
});

describe('ndjson', () => {
  it('round-trips and filters to public', () => {
    const a = sample();
    const b = sample({ seq: 2, visibility: 'private', type: 'desk.config.changed', data: { section: 'event', byRole: 'admin' } });
    const text = toNdjsonLine(a) + '\n' + toNdjsonLine(b) + '{broken';
    const parsed = parseNdjson(text);
    expect(parsed.events).toHaveLength(2);
    expect(parsed.badLines).toEqual([4]);
    expect(publicOnly(parsed.events as AnyEnvelope[])).toHaveLength(1);
  });
});
