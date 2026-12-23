import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SeasonPack } from '@openarena/schemas';
import { initialState, type DeskInfo, type MatchResult, type OpenArenaState, type Team } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { PAGES } from '../src/pages/index.js';
import { RankingsTable, askToConfirm } from '../src/pages/Results.js';

const pack = JSON.parse(readFileSync(new URL('../../../packages/schemas/data/packs/demo-fictional-ftc.json', import.meta.url), 'utf8')) as SeasonPack;

const team = (number: string, displayName: string): Team =>
  ({ number, displayName, shortName: '', pronunciation: '', city: '', region: '', pitLocation: '' }) as unknown as Team;
const side = (id: string, teams: string[], score: number) => ({ id, teams, score, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} });

function eventState(): OpenArenaState {
  const s = initialState();
  s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  s.teams = { byNumber: { '99901': team('99901', 'Fixture Team 1'), '99902': team('99902', 'Fixture Team 2') }, order: ['99901', '99902'] };
  s.matches = {
    byKey: {
      qm1: {
        match: { matchKey: 'qm1', level: 'qualification', number: 1, fieldId: '1', scheduledStart: '', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] },
        state: 'committed',
        isReplay: false,
        period: null,
        startedAt: null,
      },
    },
    order: ['qm1'],
    onField: {},
  };
  s.schedule.publishedLevels = ['qualification'];
  const r: MatchResult = {
    matchKey: 'qm1',
    eventId: 'e1',
    official: true,
    source: 'openarena',
    sides: [side('red', ['99901'], 48), side('blue', ['99902'], 39)],
    result: { winner: 'red', tie: false },
    breakdown: { sides: {}, field: {} } as unknown as MatchResult['breakdown'],
    committedAt: '2027-02-06T09:10:00.000-08:00',
  };
  s.scoring.results = { qm1: r };
  s.scoring.disputes = [{ matchKey: 'qm1', team: '99902', state: 'disputed', at: '2027-02-06T09:12:00.000-08:00' }];
  s.rankings.standings = {
    asOfMatch: 'qm1',
    official: true,
    randomSeed: 'seed',
    rows: [
      { rank: 1, team: '99901', matchesCounted: 1, wins: 1, losses: 0, ties: 0, rankingScore: 3, tiebreakers: { rankingScore: 3, avgNoFouls: 48, avgGears: 3, avgAuto: 10, random: 0.4 } },
      { rank: 2, team: '99902', matchesCounted: 1, wins: 0, losses: 1, ties: 0, rankingScore: 0, tiebreakers: { rankingScore: 0, avgNoFouls: 39, avgGears: 1, avgAuto: 5, random: 0.7 } },
    ],
  };
  return s;
}

const value: DeskContextValue = { desk: {} as DeskInfo, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };

function render(id: string, state: OpenArenaState): string {
  const Page = PAGES.find((p) => p.id === id)!.component;
  return renderToString(
    <DeskContext.Provider value={value}>
      <Page state={state} />
    </DeskContext.Provider>,
  );
}

describe('results read in words', () => {
  it('names the match, the teams, and the winner, and lists review requests', () => {
    const html = render('results', eventState());
    expect(html).toContain('>Q1<');
    expect(html).toContain('Fixture Team 1');
    expect(html).toContain('<strong>Red 48</strong>');
    expect(html).toContain('Red wins');
    expect(html).toContain('review requested');
    expect(html).toContain('Requests for review (1 open)');
    expect(html).toContain('Requested');
    expect(html).toContain('Rankings after Qualification 1');
    expect(html).toContain('Qualification results (1)');
    expect(html).not.toContain('Playoff results');
    expect(html).not.toContain('Qualification rankings');
    expect(html).not.toContain('>qm1<');
    expect(html).not.toContain('rankingScore');
    expect(html).not.toContain('48 to 39');
    expect(html).not.toContain('Leading');
  });

  it('splits qualification and playoff results, and names the qualification rankings once playoffs exist', () => {
    const s = eventState();
    s.matches.byKey.f1m1 = {
      match: { matchKey: 'f1m1', level: 'final', set: 1, number: 1, fieldId: '1', scheduledStart: '', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] },
      state: 'scheduled',
      isReplay: false,
      period: null,
      startedAt: null,
    };
    s.matches.order.push('f1m1');
    const waiting = render('results', s);
    expect(waiting).toContain('Qualification results (1)');
    expect(waiting).not.toContain('Playoff results');
    expect(waiting).toContain('Qualification rankings after Qualification 1');

    s.scoring.results.f1m1 = { ...s.scoring.results.qm1!, matchKey: 'f1m1', eventId: 'e2', sides: [side('red', ['99901'], 30), side('blue', ['99902'], 52)], result: { winner: 'blue', tie: false } };
    s.matches.byKey.f1m1!.state = 'committed';
    const html = render('results', s);
    expect(html).toContain('Qualification results (1)');
    expect(html).toContain('Playoff results (1)');
    expect(html).toContain('<strong>Blue 52</strong>');
    expect(html.indexOf('Qualification results')).toBeLessThan(html.indexOf('Playoff results'));
    expect(html.indexOf('Playoff results')).toBeLessThan(html.indexOf('Qualification rankings after'));
    expect(html).not.toContain('>Rankings after');

    s.rankings.standings!.asOfMatch = null as unknown as string;
    expect(render('results', s)).toContain('>Qualification rankings<');
  });

  it('keeps practice out of both result sections', () => {
    const s = eventState();
    s.matches.byKey.pm1 = { ...s.matches.byKey.qm1!, match: { ...s.matches.byKey.qm1!.match, matchKey: 'pm1', level: 'practice' } };
    s.matches.order.unshift('pm1');
    s.scoring.results.pm1 = { ...s.scoring.results.qm1!, matchKey: 'pm1', eventId: 'e3', official: false };
    const html = render('results', s);
    expect(html).toContain('Qualification results (1)');
    expect(html).not.toContain('Playoff results');
    expect(html).not.toContain('Qualification rankings');
  });

  it('shows the pack tiebreakers by name, one format per column', () => {
    const html = renderToString(<RankingsTable state={eventState()} pack={pack} />);
    expect(html).toContain('Average gears');
    expect(html).toContain('Ranking score (average RP)');
    expect(html).not.toContain('avgGears');
    expect(html).not.toContain('Random draw');
    expect(html).toContain('3.00');
    expect(html).toContain('seeded random draw');
  });

  it('offers to correct anyway only when the core asks for a confirmation', () => {
    expect(askToConfirm({ status: 409, ok: false, says: 'Confirm to apply the correction.', code: 'confirm' })).toBe('Confirm to apply the correction.');
    expect(askToConfirm({ status: 409, ok: false, says: 'OpenArena cannot apply it.' })).toBeNull();
    expect(askToConfirm({ status: 200, ok: true })).toBeNull();
  });

  it.each(['results', 'schedule', 'matches'])('drops the no-show label on %s once a correction took the zero back', (page) => {
    const s = eventState();
    s.matches.byKey.qm1!.match.sides[0]!.noShows = [{ team: '99901', counts: 'zero' }];
    s.scoring.results.qm1!.sides[0]!.disqualified = ['99901'];
    expect(render(page, s)).toContain('99901 (no-show)');
    s.scoring.results.qm1!.sides[0]!.disqualified = [];
    expect(render(page, s)).not.toContain('(no-show)');
  });

  it('shows the published schedule with short names and a state badge', () => {
    const html = render('schedule', eventState());
    expect(html).toContain('>Q1<');
    expect(html).toContain('Committed');
    expect(html).toContain('badge ok');
    expect(html).toContain('Fixture Team 2');
    expect(html).not.toContain('Change single matches');
  });
});
