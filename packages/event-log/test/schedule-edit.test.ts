import { describe, expect, it } from 'vitest';
import { ProgramRegistry, SCHEMA_VERSION, createUlidFactory, validateEnvelope, type AnyEnvelope } from '../src/index.js';

const programs = new ProgramRegistry(['ftc']);

function edited(visibility: AnyEnvelope['visibility'], data: Record<string, unknown>): AnyEnvelope {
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
    visibility,
    type: 'desk.schedule.edited',
    data,
    by: 'admin',
  };
}

const data = {
  kind: 'swap',
  team: '99901',
  replacement: '99909',
  counts: null,
  surrogate: false,
  matchKeys: ['qm1'],
  changes: [{ matchKey: 'qm1', before: [{ id: 'red', teams: ['99901', '99902'] }], after: [{ id: 'red', teams: ['99909', '99902'] }] }],
  reason: 'Shop test swap',
  byRole: 'admin',
};

describe('desk.schedule.edited', () => {
  it('is a known private type', () => {
    const r = validateEnvelope(edited('private', data), { programs, requireKnownType: true });
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('is never public, because the reason may name a person', () => {
    const r = validateEnvelope(edited('public', data), { programs, requireKnownType: true });
    expect(r.ok).toBe(false);
    expect(r.problems.map((p) => p.path)).toEqual(['visibility']);
  });

  it('names each missing key', () => {
    const r = validateEnvelope(edited('private', {}), { programs, requireKnownType: true });
    expect(r.problems.map((p) => p.path)).toEqual(['data.kind', 'data.team', 'data.matchKeys', 'data.changes', 'data.reason', 'data.byRole']);
  });
});
