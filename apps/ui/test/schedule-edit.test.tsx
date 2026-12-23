import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialState, type DeskInfo, type MatchResult, type OpenArenaState, type Team } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { PAGES } from '../src/pages/index.js';
import { scheduleFormProblems } from '../src/pages/Schedule.js';

const team = (number: string, displayName: string): Team =>
  ({ number, displayName, shortName: '', pronunciation: '', city: '', region: '', pitLocation: '' }) as unknown as Team;

function eventState(): OpenArenaState {
  const s = initialState();
  s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  const numbers = ['99901', '99902', '99903', '99904', '99909'];
  s.teams = { byNumber: Object.fromEntries(numbers.map((n, i) => [n, team(n, `Fixture Team ${i + 1}`)])), order: numbers };
  const sides = [
    { id: 'red', teams: ['99901', '99902'], noShows: [{ team: '99902', counts: 'zero' as const }] },
    { id: 'blue', teams: ['99903', '99909'] },
  ];
  s.matches = {
    byKey: {
      qm1: { match: { matchKey: 'qm1', level: 'qualification', number: 1, fieldId: '1', scheduledStart: '2027-02-06T09:00:00.000-08:00', sides }, state: 'committed', isReplay: false, period: null, startedAt: null },
      qm2: {
        match: { matchKey: 'qm2', level: 'qualification', number: 2, fieldId: '1', scheduledStart: '2027-02-06T09:06:00.000-08:00', sides: [{ id: 'red', teams: ['99903', '99904'] }, { id: 'blue', teams: ['99901', '99909'] }] },
        state: 'scheduled',
        isReplay: false,
        period: null,
        startedAt: null,
      },
    },
    order: ['qm1', 'qm2'],
    onField: {},
  };
  s.schedule.publishedLevels = ['qualification'];
  s.schedule.edits = [
    { seq: 7, at: '2027-02-06T08:50:00.000-08:00', kind: 'swap', team: '99904', replacement: '99909', counts: null, surrogate: false, matchKeys: ['qm1'], reason: 'Shop test swap', byRole: 'admin' },
  ];
  const side = (id: string, teams: string[], score: number, disqualified: string[]) => ({ id, teams, score, disqualified, surrogates: [], rankingPoints: {}, aggregates: {} });
  const r: MatchResult = {
    matchKey: 'qm1',
    eventId: 'e1',
    official: true,
    source: 'openarena',
    sides: [side('red', ['99901', '99902'], 20, ['99902']), side('blue', ['99903', '99909'], 30, [])],
    result: { winner: 'blue', tie: false },
    breakdown: { sides: {}, field: {} } as unknown as MatchResult['breakdown'],
    committedAt: '2027-02-06T09:10:00.000-08:00',
  };
  s.scoring.results = { qm1: r };
  return s;
}

function render(id: string, state: OpenArenaState, admin: boolean): string {
  const value: DeskContextValue = { desk: (admin ? { session: { role: 'admin' } } : {}) as DeskInfo, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
  const Page = PAGES.find((p) => p.id === id)!.component;
  // React marks the joins between text parts with empty comments; the words read without them.
  return renderToString(
    <DeskContext.Provider value={value}>
      <Page state={state} />
    </DeskContext.Provider>,
  ).replace(/<!-- -->/g, '');
}

describe('changing the published schedule', () => {
  it('offers every change to the admin, marks no-shows and changed matches, and lists the changes', () => {
    const html = render('schedule', eventState(), true);
    expect(html).toContain('Change the schedule');
    for (const label of ['Swap a team in one match', 'Mark a no-show', 'Clear a no-show', 'Withdraw a team from its remaining matches', 'Put a withdrawn team back', 'Add a late team to remaining matches']) expect(html).toContain(label);
    expect(html).toContain('99902 (no-show)');
    expect(html).toContain('badge info">Changed');
    expect(html).toContain('Schedule changes');
    expect(html).toContain('Team swapped');
    expect(html).toContain('Shop test swap');
    expect(html).toContain('use Change the schedule below');
    expect(html).toContain('Qualification 2, ');
    expect(html).not.toMatch(/[\u2013\u2014]/);
  });

  it('asks for the admin code without a session', () => {
    const html = render('schedule', eventState(), false);
    expect(html).toContain('Sign in with the admin code to change the published schedule');
    expect(html).not.toMatch(/[\u2013\u2014]/);
  });

  it('shows a no-show on Results, not a DQ', () => {
    const html = render('results', eventState(), true);
    expect(html).toContain('99902 (no-show)');
    expect(html).not.toContain('99902 (DQ)');
    expect(html).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('generating a schedule with boxes left empty', () => {
  it('asks for the first match, and says so by the box', () => {
    const blank = { startAt: '', lunchFrom: '', lunchTo: '' };
    expect(scheduleFormProblems(blank)).toEqual({ startAt: 'Set the date and time of the first match.' });
    expect(scheduleFormProblems({ ...blank, startAt: '2026-12-26T09:00' })).toEqual({});
  });

  it('never drops a lunch break with only one time set', () => {
    const form = { startAt: '2026-12-26T09:00', lunchFrom: '2026-12-26T12:00', lunchTo: '' };
    expect(scheduleFormProblems(form)).toEqual({ lunch: 'Set both lunch times, or leave both empty.' });
    expect(scheduleFormProblems({ ...form, lunchTo: '2026-12-26T12:45' })).toEqual({});
  });

  it('says what an empty box means', () => {
    const s = eventState();
    s.schedule.publishedLevels = [];
    const html = render('schedule', s, true);
    expect(html).toContain('First match (required)');
    expect(html).toContain('First match is required.');
    expect(html).not.toContain('Leave a box empty to use');
  });
});
