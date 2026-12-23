import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ProgramProfile } from '@openarena/schemas';
import { generateSchedule, hashString, shapeFromProfile, type ScheduleRequest } from '../src/index.js';

const profile = (id: string) => JSON.parse(readFileSync(new URL(`../../schemas/data/profiles/${id}.json`, import.meta.url), 'utf8')) as ProgramProfile;
const lunch = { kind: 'lunch' as const, startsAt: '2027-02-06T10:00:00.000-08:00', endsAt: '2027-02-06T11:00:00.000-08:00', label: 'Lunch' };

/** Fingerprints taken before the fit was added: asking for a set number of matches must give the same draft for the same seed. */
const CASES: Array<[string, string, number, Partial<ScheduleRequest>, number]> = [
  ['ftc', 'a', 8, { matchesPerTeam: 5, minGapMatches: 1 }, 1412668286],
  ['ftc', 'b', 23, { matchesPerTeam: 6, breaks: [lunch] }, 3468906790],
  ['frc', 'c', 13, { matchesPerTeam: 7, fieldIds: ['1'] }, 713840411],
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
});
