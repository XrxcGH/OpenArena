import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialState, RECORD_LINE, type FieldsideState } from '@fieldside/domain';
import { PAGES } from '../src/pages/index.js';

function eventState(): FieldsideState {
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

/** The scoring pages read state only; the setup pages read the desk context and are tested with it. */
const SCORING_PAGES = PAGES.filter((p) => ['schedule', 'matches', 'results', 'reports'].includes(p.id));

describe('all-in-one pages', () => {
  it('render for a new event and for an event in progress', () => {
    expect(SCORING_PAGES).toHaveLength(4);
    for (const state of [initialState(), eventState()]) {
      for (const p of SCORING_PAGES) {
        const Page = p.component;
        expect(() => renderToString(<Page state={state} />), p.id).not.toThrow();
      }
    }
  });

  it('carry the record line on results in all-in-one mode', () => {
    const Results = PAGES.find((p) => p.id === 'results')!.component;
    expect(renderToString(<Results state={eventState()} />)).toContain(RECORD_LINE);
  });
});
