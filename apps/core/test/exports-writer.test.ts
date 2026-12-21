import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ProgramProfile, SeasonPack } from '@openarena/schemas';
import { initialState, type MatchResult, type OpenArenaState, type ScheduledMatch, type Team } from '@openarena/domain';
import { EXPORT_NAMES, buildExport } from '../src/allinone/exports-writer.js';
import type { Engine } from '../src/allinone/engine.js';

const pack = JSON.parse(readFileSync(new URL('../../../packages/schemas/data/packs/demo-fictional-ftc.json', import.meta.url), 'utf8')) as SeasonPack;
const ftc = JSON.parse(readFileSync(new URL('../../../packages/schemas/data/profiles/ftc.json', import.meta.url), 'utf8')) as ProgramProfile;

const team = (number: string, displayName: string): Team =>
  ({ number, programId: 'ftc', displayName, shortName: '', pronunciation: '', city: '', region: '', pitLocation: '' }) as unknown as Team;
const match = (matchKey: string, level: ScheduledMatch['level'], number: number): ScheduledMatch => ({
  matchKey,
  level,
  number,
  fieldId: '1',
  scheduledStart: '2027-02-06T09:00:00.000-08:00',
  sides: [
    { id: 'red', teams: ['99901'] },
    { id: 'blue', teams: ['99902'] },
  ],
});
const side = (id: string, teams: string[], score: number) => ({ id, teams, score, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} });
const result = (matchKey: string, official: boolean): MatchResult => ({
  matchKey,
  eventId: `e-${matchKey}`,
  official,
  source: 'openarena',
  sides: [side('red', ['99901'], 48), side('blue', ['99902'], 39)],
  result: { winner: 'red', tie: false },
  breakdown: { sides: {}, field: {} } as unknown as MatchResult['breakdown'],
  committedAt: '2027-02-06T09:10:00.000-08:00',
});

function fixture(): OpenArenaState {
  const s = initialState();
  s.teams = { byNumber: { '99901': team('99901', 'Fixture Team 1'), '99902': team('99902', 'Fixture Team 2') }, order: ['99901', '99902'] };
  s.matches = {
    byKey: {
      qm1: { match: match('qm1', 'qualification', 1), state: 'committed', isReplay: false, period: null, startedAt: null },
      pm1: { match: match('pm1', 'practice', 1), state: 'committed', isReplay: false, period: null, startedAt: null },
    },
    order: ['pm1', 'qm1'],
    onField: {},
  };
  s.scoring.results = { qm1: result('qm1', true), pm1: result('pm1', false) };
  s.scoring.disputes = [{ matchKey: 'qm1', team: '99902', state: 'disputed', at: '2027-02-06T09:12:00.000-08:00' }];
  s.rankings.standings = {
    asOfMatch: 'qm1',
    official: true,
    randomSeed: 'seed',
    rows: [
      { rank: 1, team: '99901', matchesCounted: 1, wins: 1, losses: 0, ties: 0, rankingScore: 2, tiebreakers: { rankingScore: 2, avgNoFouls: 48, avgGears: 3, avgAuto: 10, random: 0.4 } },
      { rank: 2, team: '99902', matchesCounted: 1, wins: 0, losses: 1, ties: 0, rankingScore: 0, tiebreakers: { rankingScore: 0, avgNoFouls: 39, avgGears: 1, avgAuto: 5, random: 0.7 } },
    ],
  };
  return s;
}

const engine = { state: fixture(), pack: () => pack, profile: () => ftc } as unknown as Engine;
const body = (name: (typeof EXPORT_NAMES)[number]): string => buildExport(engine, name, () => [])!.body;

describe('exports carry names a person reads', () => {
  it('names matches in the schedule and results', () => {
    expect(body('schedule.csv')).toContain('Qualification 1');
    expect(body('results.csv')).toContain('Qualification 1');
  });

  it('writes rankings with the match name, team names, and named tiebreakers', () => {
    const csv = body('rankings.csv');
    expect(csv).toContain('Rankings after Qualification 1');
    expect(csv).toContain('Fixture Team 1');
    expect(csv).toContain('Average match points without fouls');
    expect(csv).not.toContain('avgNoFouls');
    expect(csv).not.toContain('RANDOM');
    expect(csv).not.toMatch(/(^|,)random(,|\r?$)/m);
    expect(csv).not.toContain('Random draw');
  });

  it('writes a review request in words', () => {
    expect(body('corrections.csv')).toContain('Requested');
  });

  it('keeps practice out of every export but the bundle log', () => {
    for (const name of EXPORT_NAMES) {
      const text = name === 'bundle.json' ? body(name).split('"log"')[0]! : body(name);
      expect(text, name).not.toContain('pm1');
      expect(text, name).not.toContain('Practice 1');
    }
  });
});
