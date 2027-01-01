import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SeasonPack } from '@openarena/schemas';
import { blankEvent, initialState, type DeskInfo, type MatchResult, type OpenArenaState, type Team } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { PAGES } from '../src/pages/index.js';
import { ConfirmCorrection, CorrectionValues, RankingsTable, askToConfirm, correctionBody, correctionValues, dqAfter, dqLines, dqNote } from '../src/pages/Results.js';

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

  it('shows when a result was corrected and a review asked for by the event clock', () => {
    const s = eventState();
    s.event.settings = { ...blankEvent(), timeZone: 'Asia/Kolkata' };
    s.scoring.corrections = [{ eventId: 'c1', matchKey: 'qm1', at: '2027-02-06T17:20:00.000Z', beforeScores: { red: 48 }, afterScores: { red: 50 }, changes: [], reason: 'Counted again', byRole: 'headReferee' }] as unknown as OpenArenaState['scoring']['corrections'];
    const html = render('results', s);
    expect(html).toMatch(/>10:50:00\sPM</);
    expect(html).toMatch(/>10:42\sPM</);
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
    expect(html).toContain('random draw');
  });

  it('offers to correct anyway only when the core asks for a confirmation', () => {
    expect(askToConfirm({ status: 409, ok: false, says: 'Confirm to apply the correction.', code: 'confirm' })).toBe('Confirm to apply the correction.');
    expect(askToConfirm({ status: 409, ok: false, says: 'OpenArena cannot apply it.' })).toBeNull();
    expect(askToConfirm({ status: 200, ok: true })).toBeNull();
  });

  it('offers to keep the old result beside the button that corrects it', () => {
    const text = renderToString(<ConfirmCorrection question="Alliance 2 instead of Alliance 1." busy={false} onYes={() => {}} onNo={() => {}} />);
    expect(text).toContain('Alliance 2 instead of Alliance 1.');
    expect(text).toContain('>Keep the old result</button>');
    expect(text).toContain('>Yes, correct it anyway</button>');
  });

  it('shows each team in the correction form with its disqualified state, and a button to change it', () => {
    const s = eventState();
    s.scoring.results.qm1!.sides[0]!.disqualified = ['99901'];
    const html = render('results', s);
    expect(html).toContain('Team 99901 (Red)');
    expect(html).toContain('<span>Disqualified</span>');
    expect(html).toContain('aria-label="Take back the disqualification of 99901"');
    expect(html).toContain('Team 99902 (Blue)');
    expect(html).toContain('Not disqualified');
    expect(html).toContain('aria-label="Disqualify 99902"');
  });

  it('puts Red and Blue in columns of their own, with every value of the match once', () => {
    const at = (label: string, side: string | null, team: string | null = null) => ({ label, kind: 'count', min: 0, max: null, choices: null, side, team });
    const paths = {
      's.red.high': at('Red: High goal', 'red'),
      's.blue.high': at('Blue: High goal', 'blue'),
      'r.red.red1.leave': at('Red team 99901: Leave', 'red', '99901'),
      'r.red.red2.leave': at('Red team 99903: Leave', 'red', '99903'),
      'r.blue.blue1.leave': at('Blue team 99902: Leave', 'blue', '99902'),
      'f.center.0': at('Center goal', null),
    };
    const html = renderToString(<CorrectionValues sides={['red', 'blue']} paths={paths} valueOf={(p) => (p === 's.blue.high' ? '7' : undefined)} onEdit={() => {}} />);
    const rows = html.split('<tr>').slice(2).map((r) => ({ name: /<td>([^<]*)/.exec(r)![1], fields: [...r.matchAll(/aria-label="([^"]*)"[^>]*value="([^"]*)"/g)].map((m) => `${m[1]}=${m[2]}`) }));
    expect(rows).toEqual([
      { name: 'High goal', fields: ['Red: High goal=0', 'Blue: High goal=7'] },
      { name: 'Leave, robot 1', fields: ['Red team 99901: Leave=0', 'Blue team 99902: Leave=0'] },
      { name: 'Leave, robot 2', fields: ['Red team 99903: Leave=0'] },
      { name: 'Center goal', fields: ['Center goal=0'] },
    ]);
    // A core that names no sides still shows every value, in one list.
    const old = renderToString(<CorrectionValues sides={['red', 'blue']} paths={{ 's.red.high': { ...paths['s.red.high'], side: undefined } }} valueOf={() => '3'} onEdit={() => {}} />);
    expect(old).toContain('aria-label="Red: High goal"');
  });

  it('never takes an emptied number box for a 0, and offers only the choices the core takes', () => {
    const at = (label: string, kind: string) => ({ label, kind, min: 0, max: null, choices: kind === 'choice' ? ['red', 'blue', 'none'] : null, side: null, team: null });
    const paths = { 's.red.high': at('Red: High goal', 'count'), 's.red.low': at('Red: Low goal', 'count'), 's.red.park': at('Red: Park', 'boolean'), 'f.owner.0': at('Planter owner', 'choice') };
    const current = { 's.red.high': 7, 's.red.low': 2, 's.red.park': false, 'f.owner.0': 'red' };
    expect(correctionValues({ 's.red.high': '', 's.red.low': '12' }, current, paths)).toEqual({ changed: { 's.red.high': '', 's.red.low': 12 }, notWhole: ['Red: High goal'] });
    expect(correctionValues({ 's.red.high': '0', 's.red.low': '2', 's.red.park': 'true', 'f.owner.0': 'none' }, current, paths)).toEqual({ changed: { 's.red.high': 0, 's.red.park': true, 'f.owner.0': 'none' }, notWhole: [] });
    for (const odd of [' ', '1.5', '1e3', 'x']) expect(correctionValues({ 's.red.high': odd }, current, paths), odd).toEqual({ changed: { 's.red.high': odd }, notWhole: ['Red: High goal'] });
    const html = renderToString(<CorrectionValues sides={['red', 'blue']} paths={paths} valueOf={() => undefined} onEdit={() => {}} />);
    expect([...html.split('Planter owner"')[1]!.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1])).toEqual(['red', 'blue', 'none']);
  });

  it('sends the disqualified teams of a correction only when they change', () => {
    const r = eventState().scoring.results.qm1!;
    r.sides[0]!.disqualified = ['99901'];
    expect(dqAfter(r, {})).toEqual({ teams: ['99901'], changed: [] });
    expect(correctionBody('qm1', { a: 1 }, dqAfter(r, { '99901': true }), 'Recount', false)).toEqual({ matchKey: 'qm1', values: { a: 1 }, reason: 'Recount', confirm: false });
    expect(correctionBody('qm1', {}, dqAfter(r, { '99902': true }), 'Seen on video', false)).toEqual({ matchKey: 'qm1', values: {}, dq: ['99901', '99902'], reason: 'Seen on video', confirm: false });
    expect(correctionBody('qm1', {}, dqAfter(r, { '99901': false }), 'Wrong team', true)).toMatchObject({ dq: [], confirm: true });
  });

  it('says what the disqualified teams of a correction mean, in the words of the commit sheet', () => {
    const s = eventState();
    expect(dqLines(s, 'qm1', [])).toEqual(['No team disqualified.']);
    expect(dqLines(s, 'qm1', ['99902'])).toEqual(['Disqualified: 99902. That team gets 0 points and 0 ranking points for this match.']);
    s.playoffs.bracket = { ...s.playoffs.bracket, dqLosesForAlliance: true, matchSeries: { qm1: { seriesId: 'M1', red: 1, blue: 4 } } };
    expect(dqLines(s, 'qm1', ['99902'])[1]).toBe('Blue has a disqualified team, so it loses this playoff match.');
    expect(dqLines(s, 'qm1', ['99901', '99902'])[1]).toBe('Both sides have a disqualified team, so this playoff match is a tie.');
    // A no-show that counts as a zero is saved as disqualified until a correction takes it back.
    s.matches.byKey.qm1!.match.sides[0]!.noShows = [{ team: '99901', counts: 'zero' }];
    s.scoring.results.qm1!.sides[0]!.disqualified = ['99901'];
    expect(dqLines(s, 'qm1', ['99901']).join(' ')).toContain('No-show: 99901.');
    expect(dqLines(s, 'qm1', [])).toEqual(['No team disqualified.']);
  });

  it('calls a team disqualified, not absent, once a correction said it was there', () => {
    const s = eventState();
    s.matches.byKey.qm1!.match.sides[0]!.noShows = [{ team: '99901', counts: 'zero' }];
    s.scoring.results.qm1!.wasThere = ['99901'];
    expect(dqLines(s, 'qm1', ['99901'])).toEqual(['Disqualified: 99901. That team gets 0 points and 0 ranking points for this match.']);
    s.scoring.results.qm1!.sides[0]!.disqualified = ['99901'];
    expect(render('results', s)).toContain('99901 (DQ)');
    expect(render('results', s)).not.toContain('(no-show)');
  });

  it('offers no disqualification for a no-show that does not count, and shows both marks when it has both', () => {
    const s = eventState();
    s.matches.byKey.qm1!.match.sides[1]!.noShows = [{ team: '99902', counts: 'notCounted' }];
    expect(render('results', s)).not.toContain('aria-label="Disqualify 99902"');
    expect(render('results', s)).toContain('No-show. This match does not count for it.');
    expect(render('results', s)).toContain('99902 (no-show)');
    s.scoring.results.qm1!.sides[1]!.disqualified = ['99902'];
    expect(render('results', s)).toContain('99902 (no-show, DQ)');
    expect(render('results', s)).toContain('aria-label="Take back the disqualification of 99902"');
  });

  it('lists the disqualified teams a correction changed in the report', () => {
    const changes = [{ path: 'red.disqualified', before: '', after: '99901' }, { path: 's.red.x', before: 1, after: 2 }];
    expect(dqNote(changes, 'before')).toBe('. Red disqualified: none');
    expect(dqNote(changes, 'after')).toBe('. Red disqualified: 99901');
    expect(dqNote([changes[1]!], 'after')).toBe('');
    expect(dqNote(undefined, 'before')).toBe('');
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
