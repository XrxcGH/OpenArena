import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ProgramProfile } from '@openarena/schemas';
import { generateSchedule, hashString, shapeFromProfile, type ScheduleRequest } from '../src/index.js';

const profile = (id: string) => JSON.parse(readFileSync(new URL(`../../schemas/data/profiles/${id}.json`, import.meta.url), 'utf8')) as ProgramProfile;
const lunch = { kind: 'lunch' as const, startsAt: '2027-02-06T10:00:00.000-08:00', endsAt: '2027-02-06T11:00:00.000-08:00', label: 'Lunch' };

/** Fingerprints taken before the fit was added: asking for a set number of matches must give the same draft for the same seed. Seed c changed once, when its uneven sides were evened out. */
const CASES: Array<[string, string, number, Partial<ScheduleRequest>, number]> = [
  ['ftc', 'a', 8, { matchesPerTeam: 5, minGapMatches: 1 }, 1412668286],
  ['ftc', 'b', 23, { matchesPerTeam: 6, breaks: [lunch] }, 3468906790],
  ['frc', 'c', 13, { matchesPerTeam: 7, fieldIds: ['1'] }, 1420650069],
  ['frc', 'd', 30, { matchesPerTeam: 9 }, 1335829085],
  ['table-play', 'e', 11, { matchesPerTeam: 3, minGapMatches: 1 }, 1571897093],
];

describe('a schedule for a set number of matches', () => {
  it.each(CASES)('%s seed %s with %i teams is the draft it always was', (program, seed, n, extra, want) => {
    const shape = shapeFromProfile(profile(program), ['A', 'B', 'C', 'D']);
    const r = generateSchedule(
      { level: 'qualification', teams: Array.from({ length: n }, (_, i) => String(99901 + i)), matchesPerTeam: 5, fieldIds: ['1', '2'], cycleTimeSec: 420, startAt: '2027-02-06T09:00:00.000-08:00', breaks: [], minGapMatches: 2, seed, ...extra },
      shape,
      { iterations: 60_000, surrogateMatchIndex: 3 },
    );
    expect(hashString(JSON.stringify(r))).toBe(want);
  });

  it('gives every team as many red as blue matches, or one apart', () => {
    for (const [program, n, each] of [['frc', 13, 7], ['frc', 24, 10], ['ftc', 14, 6], ['frc', 40, 9]] as const)
      for (const seed of ['a', 'b', 'c']) {
        const teams = Array.from({ length: n }, (_, i) => String(99901 + i));
        const r = generateSchedule({ level: 'qualification', teams, matchesPerTeam: each, fieldIds: ['1'], cycleTimeSec: 420, startAt: '2027-02-06T09:00:00.000-08:00', breaks: [], minGapMatches: 1, seed }, shapeFromProfile(profile(program), []), { iterations: 30_000 });
        if (!r.ok) throw new Error('no draft');
        for (const t of teams) {
          const [red, blue] = [0, 1].map((side) => r.draft.matches.filter((m) => m.sides[side]!.teams.includes(t)).length);
          expect(Math.abs(red! - blue!), `${program} ${n} ${seed} ${t}`).toBeLessThanOrEqual(1);
        }
        expect(r.draft.matches.every((m) => new Set(m.sides.flatMap((x) => x.teams)).size === m.sides.flatMap((x) => x.teams).length)).toBe(true);
      }
  });
});
