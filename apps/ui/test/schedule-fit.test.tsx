import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialState, planScheduleFit, type DeskInfo, type OpenArenaState, type ScheduleDraft, type ScheduledMatch, type ScheduleFitInput, type Team } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { SchedulePage } from '../src/pages/Schedule.js';
import { eventTimeToIso } from '../src/lib/time.js';
import { FitFacts, fitFormFor, fitRequest, fitSentences, onSeveralDays } from '../src/pages/ScheduleFit.js';

const NOW = new Date('2027-03-01T12:00:00Z');
const teams = Array.from({ length: 26 }, (_, i) => String(99901 + i));
const SHAPE = { sideIds: ['red', 'blue'], teamsPerSide: 2 } as Parameters<typeof planScheduleFit>[1];

function eventState(startDate = '2027-03-13', endDate = '2027-03-14', fields = 2): OpenArenaState {
  const s = initialState();
  s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  s.teams = { byNumber: Object.fromEntries(teams.map((n) => [n, { number: n, displayName: `Fixture ${n}` } as Team])), order: teams };
  s.event = { settings: { startDate, endDate, timeZone: 'America/New_York', fields: Array.from({ length: fields }, (_, i) => ({ fieldId: String(i + 1), label: `Field ${i + 1}` })) } as unknown as NonNullable<OpenArenaState['event']['settings']> };
  return s;
}

function plan(over: Partial<ScheduleFitInput> = {}) {
  const input = { level: 'qualification', teams, fieldIds: ['1', '2'], cycleTimeSec: 300, matchSec: 158, resetSec: 120, turnaroundMin: 5, timeZone: 'America/New_York', seed: 'x', days: fitRequest(fitFormFor(eventState(), NOW)).days, ...over } as ScheduleFitInput;
  const r = planScheduleFit(input, SHAPE);
  if (!r.ok) throw new Error(r.problems.join(' '));
  return r.plan;
}

function render(node: React.ReactNode, admin = true): string {
  const value: DeskContextValue = { desk: (admin ? { session: { role: 'admin' } } : {}) as DeskInfo, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
  return renderToString(<DeskContext.Provider value={value}>{node}</DeskContext.Provider>).replace(/<!-- -->/g, '');
}

describe('the schedule form filled in from the event', () => {
  it('has a row for each day, and leaves time for playoffs on the last', () => {
    const form = fitFormFor(eventState(), NOW);
    expect(form.days.map((d) => [d.date, d.start, d.lunchFrom, d.lunchTo, d.stop])).toEqual([
      ['2027-03-13', '09:00', '12:00', '13:00', '17:00'],
      ['2027-03-14', '09:00', '12:00', '13:00', '15:00'],
    ]);
    expect(fitFormFor(eventState('', ''), NOW).days).toHaveLength(1);
    expect(fitFormFor(eventState('2027-03-13', ''), NOW).days).toHaveLength(1);
    expect(fitFormFor(eventState('2027-01-01', '2027-12-31'), NOW).days).toHaveLength(14);
  });

  it('never starts in the past when the event is today, by the event clock', () => {
    const at = (utc: string) => fitFormFor(eventState('2027-03-13', '2027-03-13'), new Date(utc)).days[0]!;
    expect(at('2027-03-13T12:00:00Z').start).toBe('09:00');
    expect(at('2027-03-13T15:32:00Z')).toMatchObject({ start: '10:45', lunchFrom: '12:00', stop: '15:00' });
    expect(at('2027-03-13T19:00:00Z')).toMatchObject({ start: '14:15', lunchFrom: '', lunchTo: '', stop: '17:15' });
  });

  it('leaves out the days that are over, also from the last draft', () => {
    const second = new Date('2027-03-14T15:39:00Z');
    expect(fitFormFor(eventState(), second).days).toMatchObject([{ date: '2027-03-14', start: '12:00' }]);
    const s = eventState();
    const p = plan({ cycleTimeSec: 450 });
    s.schedule.drafts = { d1: { draftId: 'd1', seed: 'x', method: '', request: p.request, matches: [], quality: [], fit: p.facts } as ScheduleDraft };
    s.schedule.latestDraftId = 'd1';
    expect(fitFormFor(s, second)).toMatchObject({ days: [{ date: '2027-03-14', start: '12:00' }], cycleMin: '7.5' });
    // An event that is all over keeps its days.
    expect(fitFormFor(eventState(), new Date('2027-03-20T12:00:00Z')).days).toHaveLength(2);
  });

  it('moves the start of a draft from this morning, and leaves today out late in the evening', () => {
    const s = eventState();
    const p = plan();
    s.schedule.drafts = { d1: { draftId: 'd1', seed: 'x', method: '', request: p.request, matches: [], quality: [], fit: p.facts } as ScheduleDraft };
    s.schedule.latestDraftId = 'd1';
    expect(fitFormFor(s, new Date('2027-03-14T19:20:00Z')).days).toMatchObject([{ start: '15:30', lunchFrom: '', stop: '18:30' }]);
    expect(fitFormFor(s, new Date('2027-03-14T12:55:00Z')).days).toMatchObject([{ start: '09:00', lunchFrom: '12:00', stop: '15:00' }]);
    const late = new Date('2027-03-14T03:36:00Z');
    for (const x of [s, eventState()]) expect(fitFormFor(x, late).days.map((d) => d.date)).toEqual(['2027-03-14']);
  });

  it('asks before it publishes a start that has passed', () => {
    const s = eventState();
    const p = plan();
    const matches = [{ matchKey: 'qm1', level: 'qualification', number: 1, fieldId: '1', scheduledStart: '2020-03-13T09:00:00-05:00', sides: [] }] as unknown as ScheduleDraft['matches'];
    s.schedule.drafts = { d1: { draftId: 'd1', seed: 'x', method: '', request: p.request, matches, quality: [], fit: p.facts } as ScheduleDraft };
    s.schedule.latestDraftId = 'd1';
    const html = render(<SchedulePage state={s} />);
    expect(html).toContain('1 match starts at a time that has passed.');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Publish this schedule/);
    matches[0]!.scheduledStart = '2099-03-13T09:00:00-05:00';
    const ahead = render(<SchedulePage state={s} />);
    expect(ahead).not.toContain('has passed');
    expect(ahead).toMatch(/<button(?![^>]*disabled)[^>]*>Publish this schedule/);
  });

  it('does not take an offered time between starts for a typed one', () => {
    const s = eventState();
    const p = plan({ cycleTimeSec: 1260, cycleOffered: true });
    s.schedule.drafts = { d1: { draftId: 'd1', seed: 'x', method: '', request: p.request, matches: [], quality: [], fit: p.facts } as ScheduleDraft };
    s.schedule.latestDraftId = 'd1';
    expect(fitFormFor(s, NOW).cycleMin).toBeNull();
  });

  it('leaves the boxes nobody typed in to the settings, so new values on the Event page count', () => {
    const s = eventState();
    const p = plan({ turnaroundMin: 5, turnaroundOffered: true, maxMatchesPerTeam: 6, limitOffered: true });
    s.schedule.drafts = { d1: { draftId: 'd1', seed: 'x', method: '', request: p.request, matches: [], quality: [], fit: p.facts } as ScheduleDraft };
    s.schedule.latestDraftId = 'd1';
    expect(fitFormFor(s, NOW)).toMatchObject({ restMin: null, most: null });
  });

  it('shows where a draft leaves the settings before the first press, and wants a yes', () => {
    const s = eventState();
    const p = plan();
    s.schedule.drafts = { d1: { draftId: 'd1', seed: 'x', method: '', request: p.request, matches: [], quality: [], fit: p.facts, differs: ['The Event page says 6.'] } as ScheduleDraft };
    s.schedule.latestDraftId = 'd1';
    const html = render(<SchedulePage state={s} />);
    expect(html).toContain('The Event page says 6.');
    expect(html).toContain('Publish anyway. I read the lines marked Check.');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Publish this schedule/);
  });

  it('starts from the last draft made for these days', () => {
    const s = eventState();
    const p = plan({ cycleTimeSec: 450, turnaroundMin: 8, maxMatchesPerTeam: 6, takeTurns: true });
    s.schedule.drafts = { d1: { draftId: 'd1', seed: 'x', method: '', request: p.request, matches: [], quality: [], fit: p.facts } as ScheduleDraft };
    s.schedule.latestDraftId = 'd1';
    const form = fitFormFor(s, NOW);
    expect(form).toMatchObject({ cycleMin: '7.5', restMin: '8', most: '6', takeTurns: true });
    expect(form.days).toEqual(fitFormFor(eventState(), NOW).days);
    s.event.settings!.startDate = s.event.settings!.endDate = '2027-04-10';
    expect(fitFormFor(s, NOW)).toMatchObject({ days: [{ date: '2027-04-10' }], cycleMin: null });
  });
});

describe('what the form asks the core', () => {
  it('leaves untouched and empty boxes to the season, and sends a wrong one as typed', () => {
    const form = fitFormFor(eventState(), NOW);
    const { days: _days, ...untouched } = fitRequest(form);
    expect(untouched).toEqual({ maxMatchesPerTeam: 'season' });
    // An emptied limit is no limit.
    expect(Object.keys(fitRequest({ ...form, cycleMin: '', restMin: ' ', most: '' }))).toEqual(['days']);
    expect(fitRequest({ ...form, cycleMin: '5.5', restMin: '0', most: '8', takeTurns: true })).toMatchObject({ cycleTimeSec: 330, turnaroundMin: 0, maxMatchesPerTeam: 8, takeTurns: true });
    expect(fitRequest({ ...form, cycleMin: 'five' }).cycleTimeSec).toBe('five');
  });

  it('sends times on the event clock, and never drops a break with only one time set', () => {
    const form = fitFormFor(eventState(), NOW);
    const day = { ...form.days[0]!, lunchTo: '', breaks: [{ label: ' ', from: '15:00', to: '15:15' }, { label: 'Unused', from: '', to: '' }] };
    expect(fitRequest({ ...form, days: [day] }).days).toEqual([
      {
        firstMatchAt: '2027-03-13T09:00',
        endBy: '2027-03-13T17:00',
        breaks: [
          { kind: 'lunch', label: 'Lunch', startsAt: '2027-03-13T12:00', endsAt: '' },
          { kind: 'break', label: 'Break', startsAt: '2027-03-13T15:00', endsAt: '2027-03-13T15:15' },
        ],
      },
    ]);
  });
});

describe('times on the event clock', () => {
  it('reads a typed time in the event zone, also around a clock change', () => {
    expect(eventTimeToIso('2027-03-13T09:00', 'America/New_York')).toBe('2027-03-13T14:00:00.000Z');
    expect(eventTimeToIso('2027-03-14T01:30', 'America/New_York')).toBe('2027-03-14T06:30:00.000Z');
    expect(eventTimeToIso('2027-03-14T09:00', 'America/New_York')).toBe('2027-03-14T13:00:00.000Z');
    expect(eventTimeToIso('2027-03-13T09:00', 'Asia/Kolkata')).toBe('2027-03-13T03:30:00.000Z');
    expect(eventTimeToIso('', 'Asia/Tokyo')).toBeUndefined();
    expect(eventTimeToIso('soon', 'Asia/Tokyo')).toBeUndefined();
  });

  it('counts the days by the event clock, not by the day in UTC', () => {
    const at = (...starts: string[]) => starts.map((scheduledStart) => ({ scheduledStart }) as ScheduledMatch);
    const oneDay = at('2027-03-13T22:00:00.000Z', '2027-03-14T01:00:00.000Z');
    expect(onSeveralDays(oneDay, 'America/Los_Angeles')).toBe(false);
    expect(onSeveralDays(oneDay, 'UTC')).toBe(true);
  });
});

describe('how the fit reads', () => {
  it('picks the sentence that says what limits it, whatever else the core says', () => {
    const short = [{ firstMatchAt: '2027-03-13T09:00', endBy: '2027-03-13T11:00', breaks: [] }];
    const cases: Array<[Partial<ScheduleFitInput>, string, RegExp]> = [
      [{}, 'most', /^OpenArena schedules at most 20/],
      [{ maxMatchesPerTeam: 7 }, 'limit', /^The limit of 7 matches/],
      [{ days: short, turnaroundMin: 0 }, 'time', /^Time stops it there\./],
      [{ days: short, turnaroundMin: 30 }, 'turnaround', /^The team rest stops it there\./],
    ];
    for (const [over, stoppedBy, words] of cases) {
      const { facts } = plan(over);
      expect(facts.stoppedBy).toBe(stoppedBy);
      const { stop, more } = fitSentences(facts);
      expect(stop).toMatch(words);
      expect(more.join(' ')).not.toMatch(/left over|off the field by|in all/);
      expect(more[more.length - 1]).toMatch(/^A match holds its field/);
      expect(more.some((l) => l.includes('surrogate'))).toBe(facts.surrogates > 0);
      expect(more.some((l) => l.startsWith('Fields start their matches'))).toBe(facts.fieldsTogether);
    }
  });

  it('shows matches per team, rest, each day end by the event clock, and the balance once there is a draft', () => {
    const { facts } = plan({ cycleTimeSec: 480 });
    const html = render(<FitFacts fit={facts} matchSec={158} timeZone="America/New_York" />);
    for (const text of [`>${facts.matchesPerTeam}<`, '5.3 min', 'Not yet', 'At least, from the end of a match to the start of the next', 'Field clear at', 'Sat, Mar 13', 'Sun, Mar 14', '9:00 AM']) expect(html).toContain(text);
    const made = render(<FitFacts fit={facts} matchSec={158} timeZone={undefined} quality={[{ rule: 'sideBalance', passed: true, says: '', worst: 1 }, { rule: 'minTurnaround', passed: true, says: '', worst: 12.5 }]} />);
    expect(made).toContain('1 apart');
    expect(made).toContain('12.5 min');
  });
});

describe('the schedule page', () => {
  it('offers the fit first, with the choices, and keeps the other way under a fold', () => {
    const html = render(<SchedulePage state={eventState()} />);
    for (const text of ['Make the schedule', 'Day 2: first match', 'Shortest team rest in minutes', 'Team rest runs from the end of one match to the start of the next.', 'Most matches per team (optional)', 'Fields take turns', 'Set the matches per team yourself']) expect(html).toContain(text);
    expect(html).not.toMatch(/[\u2013\u2014]/);
    expect(render(<SchedulePage state={eventState('2027-03-13', '2027-03-13', 1)} />)).not.toContain('Fields take turns');
    expect(render(<SchedulePage state={eventState()} />, false)).toContain('Sign in with the admin code to make the schedule');
  });

  it('says when the team list changed after the draft', () => {
    const s = eventState();
    const p = plan();
    s.schedule.drafts = { d1: { draftId: 'd1', seed: 'x', method: '', request: p.request, matches: [], quality: [], fit: p.facts } as ScheduleDraft };
    s.schedule.latestDraftId = 'd1';
    expect(render(<SchedulePage state={s} />)).not.toContain('The team list changed');
    s.teams.order = [...teams, '99999'];
    expect(render(<SchedulePage state={s} />)).toContain('The team list changed after this draft was made.');
  });
});
