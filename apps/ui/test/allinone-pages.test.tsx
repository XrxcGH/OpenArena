import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialState, RECORD_LINE, type DeskInfo, type OpenArenaState } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { PAGES } from '../src/pages/index.js';

function eventState(): OpenArenaState {
  const s = initialState();
  s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  s.teams = { byNumber: { '99901': { number: '99901', displayName: 'Fixture Team', shortName: 'Fixture', pronunciation: '', city: '', region: '', pitLocation: '' } }, order: ['99901'] };
  s.matches = {
    byKey: { qm1: { match: { matchKey: 'qm1', level: 'qualification', number: 1, fieldId: '1', scheduledStart: '', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] }, state: 'committed', isReplay: false, period: null, startedAt: null } },
    order: ['qm1'],
    onField: { '1': 'qm1' },
  };
  return s;
}

/** The scoring pages read state; from the desk context they take only go(), for the buttons that lead to another page. */
const SCORING_PAGES = PAGES.filter((p) => ['schedule', 'matches', 'results', 'reports'].includes(p.id));
const value: DeskContextValue = { desk: {} as DeskInfo, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };

function render(id: string, state: OpenArenaState): string {
  const Page = PAGES.find((p) => p.id === id)!.component;
  return renderToString(
    <DeskContext.Provider value={value}>
      <Page state={state} />
    </DeskContext.Provider>,
  );
}

describe('all-in-one pages', () => {
  it('render for a new event and for an event in progress', () => {
    expect(SCORING_PAGES).toHaveLength(4);
    for (const state of [initialState(), eventState()]) {
      for (const p of SCORING_PAGES) expect(() => render(p.id, state), p.id).not.toThrow();
    }
  });

  it('carry the record line on results in all-in-one mode, as a callout and not a headless card', () => {
    const html = render('results', eventState());
    expect(html).toContain(`${RECORD_LINE}.`);
    expect(html).toContain('cd-callout');
    expect(html).not.toContain('notice');
  });

  it('show one empty state with a way forward instead of dead controls', () => {
    const fresh = initialState();
    const matches = render('matches', fresh);
    expect(matches).toContain('No scheduled matches yet');
    expect(matches).toContain('Go to Schedule');
    expect(matches).not.toContain('<select');
    expect(matches).not.toContain('All matches');

    const schedule = render('schedule', fresh);
    expect(schedule).toContain('No teams yet');
    expect(schedule).toContain('Go to Teams');
    expect(schedule).not.toContain('Generate a draft');
    expect(render('schedule', eventState())).toContain('Generate a draft');

    const results = render('results', fresh);
    expect(results).toContain('No results yet');
    expect(results).toContain('No rankings yet');
    expect(results).not.toContain('<th>Match</th>');
  });

  it('say when a field has no match waiting, and label the match picker when one is', () => {
    const s = eventState();
    s.matches.onField = { '1': null };
    expect(render('matches', s)).toContain('No match is waiting for this field.');
    s.matches.byKey.qm1!.state = 'scheduled';
    const html = render('matches', s);
    expect(html).toContain('Match to load');
    expect(html).toContain('<select');
  });
});
