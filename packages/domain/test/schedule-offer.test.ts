import { describe, expect, it } from 'vitest';
import { offeredCycleSec, planScheduleFit, type ScheduleDay, type ScheduleFitInput, type ScheduleShape } from '../src/index.js';

const FTC: ScheduleShape = { sideIds: ['red', 'blue'], teamsPerSide: 2 };
const day = (date: string, from: string, to: string): ScheduleDay => {
  const at = (time: string) => `${date}T${time}:00-08:00`;
  return { firstMatchAt: at(from), endBy: at(to), breaks: [{ kind: 'lunch', label: 'Lunch', startsAt: at('12:00'), endsAt: at('13:00') }] };
};

describe('the time between starts that is offered over several days', () => {
  const days = (n: number) => [day('2027-02-06', '09:00', '17:00'), day('2027-02-07', '09:00', n === 2 ? '15:00' : '17:00'), day('2027-02-08', '09:00', '15:00')].slice(0, n);
  const split = (n: number, count: number, fieldIds = ['1']) => {
    const teams = Array.from({ length: n }, (_, i) => String(99901 + i));
    const input: ScheduleFitInput = { level: 'qualification', teams, days: days(count), fieldIds, cycleTimeSec: 340, matchSec: 160, resetSec: 180, turnaroundMin: 5, maxMatchesPerTeam: 5, timeZone: 'America/Los_Angeles', seed: 'fit' };
    const cycleTimeSec = offeredCycleSec(input, FTC);
    const r = planScheduleFit({ ...input, cycleTimeSec }, FTC);
    if (!r.ok) throw new Error(r.problems.join(' '));
    return r.plan.facts.days.map((d) => d.matches);
  };

  it('never leaves one or two matches for another day', () => {
    // 12 teams with 5 matches each: 15 matches, which was 14 and 1.
    expect(split(12, 2)).toEqual([15, 0]);
    // 24 teams: 30 matches, which was 28 and 2 on two fields, and 14, 14, and 2 on one.
    expect(split(24, 2, ['1', '2'])).toEqual([30, 0]);
    expect(split(24, 3)).toEqual([16, 14, 0]);
  });

  it('still uses every day when the matches fill them', () => {
    const used = split(20, 2);
    expect(used[0]! + used[1]!).toBe(25);
    expect(used[1]).toBeGreaterThan(8);
  });
});
