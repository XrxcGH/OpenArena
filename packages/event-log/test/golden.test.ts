/**
 * The golden all-in-one logs (one per program) and the demo-mode writer.
 * Each golden log must validate against this package, keep one stream with
 * contiguous seq, carry every committed result as the event's record, and
 * use only fictional fixture team numbers.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ProgramRegistry,
  createSeededRandom,
  demoEventNdjson,
  demoScenarioProblems,
  parseNdjson,
  publicOnly,
  validateEnvelope,
  writeDemoEvent,
  type AnyEnvelope,
  type DemoScenario,
} from '../src/index.js';

const goldenDir = new URL('../fixtures/golden/', import.meta.url);
const files = readdirSync(goldenDir).filter((f) => f.endsWith('.ndjson')).sort();
const read = (file: string) => {
  const { events, badLines } = parseNdjson(readFileSync(new URL(file, goldenDir), 'utf8'));
  expect(badLines).toEqual([]);
  return events as AnyEnvelope[];
};
const json = (path: string) => JSON.parse(readFileSync(new URL(`../../schemas/data/${path}`, import.meta.url), 'utf8'));
const fixtureRange = (program: string) =>
  (json(`profiles/${program}.json`) as { fixtureTeamRange: { min: number; max: number } }).fixtureTeamRange;
const programs = new ProgramRegistry(['ftc', 'frc', 'table-play', 'fictional']);
const ROLE = /^(admin|desk|official|headReferee|scorer:[a-z0-9-]+)$/;
const MATCH_ORDER = ['match.loaded', 'match.started', 'match.ended', 'score.review.started', 'score.review.decided', 'score.final', 'match.committed', 'match.posted'];

describe('golden all-in-one logs', () => {
  it('has one log for each program', () => {
    expect(files).toEqual(['fictional-all-in-one.ndjson', 'frc-all-in-one.ndjson', 'ftc-all-in-one.ndjson', 'table-play-all-in-one.ndjson']);
  });

  describe.each(files)('%s', (file) => {
    const events = read(file);
    const program = file.replace('-all-in-one.ndjson', '');

    it('validates every event against the package, with known types only', () => {
      for (const ev of events) {
        const result = validateEnvelope(ev, { programs, requireKnownType: true });
        expect(result.problems, `seq ${ev.seq} ${ev.type}`).toEqual([]);
        expect(result.unknownKeys).toEqual([]);
        expect(ev.program).toBe(program);
      }
    });

    it('keeps one stream with contiguous seq, sorted ids, and time that never runs backward', () => {
      const stream = events[0]!.stream;
      events.forEach((ev, i) => {
        expect(ev.stream).toBe(stream);
        expect(ev.seq).toBe(i + 1);
        if (i > 0) {
          expect(ev.id > events[i - 1]!.id).toBe(true);
          expect(Date.parse(ev.at)).toBeGreaterThanOrEqual(Date.parse(events[i - 1]!.at));
        }
      });
    });

    it('opens in demo mode, all-in-one, and closes', () => {
      expect(events[0]!.type).toBe('log.opened');
      expect(events[0]!.data).toMatchObject({ mode: 'demo', fieldMode: 'allInOne', clockOffsetMs: null });
      expect(events[1]!.type).toBe('event.mode.set');
      expect(events[1]!.data).toMatchObject({ fieldMode: 'allInOne', official: false });
      expect(events.at(-1)!.type).toBe('log.closed');
    });

    it('writes every committed result as the event record from OpenArena', () => {
      const results = events.filter((e) => e.type === 'score.final' || e.type === 'score.corrected');
      expect(results.length).toBeGreaterThan(0);
      for (const ev of results) {
        expect(ev.source).toBe('openarena');
        expect(ev.confidence).toBe('authoritative');
        expect(ev.visibility).toBe('public');
        expect(ev.data.official).toBe(true);
      }
    });

    it('takes each match from load to post in order', () => {
      const keys = [...new Set(events.filter((e) => e.type === 'match.loaded').map((e) => e.data.matchKey as string))];
      expect(keys.length).toBeGreaterThan(0);
      for (const key of keys) {
        const seqOf = (type: string) => events.find((e) => e.type === type && e.data.matchKey === key)?.seq ?? -1;
        const order = MATCH_ORDER.map(seqOf);
        expect(order.every((s) => s > 0), `${key} is missing a step`).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
      }
    });

    it('corrects a result only with a reason and the id it replaces', () => {
      const corrections = events.filter((e) => e.type === 'score.corrected');
      expect(corrections).toHaveLength(1);
      for (const c of corrections) {
        const replaced = events.find((e) => e.id === c.data.supersedes);
        expect(replaced?.type).toBe('score.final');
        expect(replaced?.data.matchKey).toBe(c.data.matchKey);
        expect(String(c.data.reason).length).toBeGreaterThan(10);
        expect(c.by).toBe('official');
      }
    });

    it('keeps scorer entries, fouls, and desk audit entries off the public feed', () => {
      const pub = publicOnly(events).map((e) => e.type);
      for (const type of ['score.scorer.committed', 'foul.entered', 'desk.mode.changed', 'desk.score.dispute', 'log.opened', 'schedule.generated']) {
        expect(pub).not.toContain(type);
      }
    });

    it('names actors only by role, never by a person', () => {
      for (const ev of events) if (ev.by !== undefined) expect(ev.by).toMatch(ROLE);
    });

    it('uses only fictional fixture team numbers', () => {
      const range = fixtureRange(program);
      const published = events.find((e) => e.type === 'schedule.published')!;
      const teams = (published.data.matches as Array<{ sides: Array<{ teams: string[] }> }>).flatMap((m) => m.sides.flatMap((s) => s.teams));
      expect(teams.length).toBeGreaterThan(0);
      for (const t of teams) {
        expect(Number(t)).toBeGreaterThanOrEqual(range.min);
        expect(Number(t)).toBeLessThanOrEqual(range.max);
      }
    });

    it('writes the season pack periods, when the program has a pack', () => {
      const profile = json(`profiles/${program}.json`) as { defaultPackId?: string };
      const periods = events.filter((e) => e.type === 'match.period' && e.data.matchKey === 'qm1').map((e) => [e.data.period, e.matchClock]);
      const hasPack = events.some((e) => e.type === 'score.final' && e.data.pack !== undefined);
      // Only the FRC golden log was written with no pack (pack null), before FRC had a default pack.
      // Every other program with a default pack must carry it, so a lost pack fails here instead of skipping.
      if (program !== 'frc' && profile.defaultPackId) expect(hasPack).toBe(true);
      const writtenWithPack = program !== 'frc' || hasPack;
      if (!profile.defaultPackId || !writtenWithPack) {
        expect(periods).toEqual([]);
        return;
      }
      const pack = json(`packs/${profile.defaultPackId}.json`) as { periods: Array<{ id: string; startSec: number }> };
      expect(periods).toEqual(pack.periods.map((p) => [p.id, p.startSec]));
    });
  });
});

describe('demo-mode writer', () => {
  const scenario = (overrides: Partial<DemoScenario> = {}): DemoScenario => ({
    program: 'table-play',
    eventKey: 'demo-unit',
    sides: ['table1', 'table2'],
    teamsPerSide: 1,
    headToHead: false,
    teams: ['99801', '99802', '99803'],
    matchCount: 3,
    fieldId: '1',
    periods: [],
    matchSeconds: 150,
    cycleSec: 300,
    startMs: Date.UTC(2026, 5, 13, 16),
    offsetMinutes: -420,
    seed: 7,
    packId: null,
    writerVersion: 'test',
    ...overrides,
  });

  it('is deterministic for a seed and differs across seeds', () => {
    expect(demoEventNdjson(scenario())).toBe(demoEventNdjson(scenario()));
    expect(demoEventNdjson(scenario({ seed: 8 }))).not.toBe(demoEventNdjson(scenario()));
  });

  it('writes no result flag for table play and one for head-to-head play', () => {
    const tables = writeDemoEvent(scenario()).filter((e) => e.type === 'score.final');
    expect(tables.every((e) => !('result' in e.data))).toBe(true);
    const h2h = writeDemoEvent(scenario({ program: 'fictional', sides: ['red', 'blue'], headToHead: true, teams: ['901', '902', '903', '904'], teamsPerSide: 1 }));
    for (const e of h2h.filter((x) => x.type === 'score.final')) {
      const [a, b] = e.data.sides as Array<{ id: string; score: number }>;
      expect(e.data.result).toEqual(a!.score === b!.score ? { winner: null, tie: true } : { winner: a!.score > b!.score ? a!.id : b!.id, tie: false });
    }
  });

  it('puts no team twice in one match', () => {
    for (const e of writeDemoEvent(scenario({ teams: ['99801', '99802', '99803', '99804', '99805'], sides: ['table1', 'table2', 'table3', 'table4'], matchCount: 9 }))) {
      if (e.type !== 'match.loaded') continue;
      const teams = (e.data.sides as Array<{ teams: string[] }>).flatMap((s) => s.teams);
      expect(new Set(teams).size).toBe(teams.length);
    }
  });

  it('refuses a scenario that cannot run, with sentences', () => {
    expect(demoScenarioProblems(scenario({ teams: ['99801'], cycleSec: 100, periods: [{ id: 'a', startSec: 10 }, { id: 'b', startSec: 5 }] }))).toEqual([
      'A match needs 2 teams, but the demo has 1.',
      'The cycle must leave at least 90 s after a 150 s match for review and commit.',
      'Period "b" must start after the one before it and before the match ends.',
    ]);
    expect(() => writeDemoEvent(scenario({ matchCount: 0 }))).toThrow(/at least one match/);
  });

  it('skips the correction when asked', () => {
    expect(writeDemoEvent(scenario(), { correctMatch: 0 }).some((e) => e.type === 'score.corrected')).toBe(false);
  });

  it('makes seeded numbers in [0, 1)', () => {
    const r = createSeededRandom(1);
    const values = Array.from({ length: 1000 }, r);
    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(createSeededRandom(1)()).toBe(values[0]);
  });
});
