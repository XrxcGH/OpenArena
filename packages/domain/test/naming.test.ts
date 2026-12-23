import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SeasonPack } from '@openarena/schemas';
import {
  MATCH_STATES,
  MATCH_STATE_LABELS,
  MATCH_STATE_TONE,
  correctionsCsv,
  disputeRows,
  matchName,
  matchShort,
  parseCsv,
  rankingColumns,
  rankingValue,
  rankingsCsv,
  resultWords,
  resultsCsv,
  scheduleCsv,
  teamLabel,
  winningSide,
  type MatchResult,
  type RankingRow,
  type ScheduledMatch,
  type Standings,
} from '../src/index.js';

const load = (id: string) => JSON.parse(readFileSync(new URL(`../../schemas/data/packs/${id}.json`, import.meta.url), 'utf8')) as SeasonPack;
const demoFtc = load('demo-fictional-ftc');
const fictional = load('fictional-demo');
const frcScore = load('frc-2026-alliance-score');

const side = (id: string, teams: string[], score: number) => ({ id, teams, score, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} });
const result = (over: Partial<MatchResult> = {}): MatchResult => ({
  matchKey: 'qm1',
  eventId: 'e1',
  official: true,
  source: 'openarena',
  sides: [side('red', ['99901'], 48), side('blue', ['99902'], 39)],
  result: { winner: 'red', tie: false },
  breakdown: { sides: {}, field: {} } as unknown as MatchResult['breakdown'],
  committedAt: '2027-02-06T09:00:00.000-08:00',
  ...over,
});
const row = (team: string, rankingScore: number, tiebreakers: Record<string, number>): RankingRow => ({
  rank: 1,
  team,
  matchesCounted: 2,
  wins: 1,
  losses: 1,
  ties: 0,
  rankingScore,
  tiebreakers,
});
const qm1: ScheduledMatch = {
  matchKey: 'qm1',
  level: 'qualification',
  number: 1,
  fieldId: '1',
  scheduledStart: '2027-02-06T09:00:00.000-08:00',
  sides: [
    { id: 'red', teams: ['99901'] },
    { id: 'blue', teams: ['99902'] },
  ],
};

describe('match names', () => {
  it('gives one long name and one short name per match', () => {
    expect(matchName({ matchKey: 'qm4', level: 'qualification', number: 4 })).toBe('Qualification 4');
    expect(matchName({ matchKey: 'pm2', level: 'practice', number: 2 })).toBe('Practice 2');
    expect(matchName({ level: 'playoff', set: 2, number: 1 })).toBe('Playoff match 2');
    expect(matchName({ level: 'playoff', set: 3, number: 2 })).toBe('Playoff match 3 (tie replay)');
    expect(matchName({ level: 'playoff', set: 3, number: 3 })).toBe('Playoff match 3 (tie replay 2)');
    expect(matchName({ level: 'final', set: 2, number: 1 })).toBe('Final 2');
    expect(matchName({ level: 'final', number: 1 })).toBe('Final 1');
    expect(matchShort({ matchKey: 'qm4', level: 'qualification', number: 4 })).toBe('Q4');
    expect(matchShort({ matchKey: 'pm2', level: 'practice', number: 2 })).toBe('Practice 2');
    expect(matchShort({ level: 'playoff', set: 2, number: 1 })).toBe('M2');
    expect(matchShort({ level: 'playoff', set: 3, number: 2 })).toBe('M3 replay');
    expect(matchShort({ level: 'playoff', set: 3, number: 3 })).toBe('M3 replay 2');
    expect(matchShort({ level: 'final', set: 2, number: 1 })).toBe('F2');
    expect(matchShort({ level: 'final', number: 1 })).toBe('F1');
  });

  it('falls back to the match key for a level it does not know', () => {
    const odd = { matchKey: 'xm9', level: 'exhibition', number: 9 } as unknown as ScheduledMatch;
    expect(matchName(odd)).toBe('xm9');
    expect(matchShort(odd)).toBe('xm9');
  });

  it('has a sentence-case label and a tone for every match state', () => {
    for (const s of MATCH_STATES) {
      const label = MATCH_STATE_LABELS[s];
      expect(label, s).toBeTruthy();
      expect(label[0], s).toBe(label[0]!.toUpperCase());
      expect(label, s).not.toMatch(/[\u2013\u2014]/);
      expect(['off', 'info', 'ok', 'warn', 'err']).toContain(MATCH_STATE_TONE[s]);
    }
    expect(Object.keys(MATCH_STATE_LABELS).sort()).toEqual([...MATCH_STATES].sort());
  });
});

describe('result words', () => {
  it('labels a team by short name, then by full name', () => {
    expect(teamLabel({ shortName: '', displayName: 'Fixture Team 1' })).toBe('Fixture Team 1');
    expect(teamLabel({ shortName: 'Fixture 1', displayName: 'Fixture Team 1' })).toBe('Fixture 1');
    expect(teamLabel({ shortName: 'Fixture 1', displayName: 'Fixture Team 1' }, 'full')).toBe('Fixture Team 1');
    expect(teamLabel(undefined)).toBe('');
  });

  it('names the winner, a tie, and an unofficial result, and never says Leading', () => {
    expect(resultWords(result())).toBe('Red wins');
    expect(resultWords(result({ result: { winner: null, tie: true } }))).toBe('Tie');
    expect(resultWords(result({ official: false }))).toBe('Red wins (unofficial)');
    const noFlag = result({ result: undefined, sides: [side('red', [], 10), side('blue', [], 12)] });
    expect(winningSide(noFlag)).toBe('blue');
    expect(resultWords(noFlag, (id) => id.toUpperCase())).toBe('BLUE wins');
    const level = result({ result: undefined, sides: [side('red', [], 10), side('blue', [], 10)] });
    expect(winningSide(level)).toBeNull();
    expect(resultWords(level)).toBe('Tie');
    const dq = result({ outcome: { winner: 'blue', tie: false, reason: 'disqualification' } });
    expect(winningSide(dq)).toBe('blue');
    expect(resultWords(dq)).toBe('Blue wins by disqualification');
    const bothDq = result({ outcome: { winner: null, tie: true, reason: 'disqualification' } });
    expect(winningSide(bothDq)).toBeNull();
    expect(resultWords(bothDq)).toBe('Tie, both sides disqualified');
    for (const r of [result(), result({ official: false }), noFlag, level]) expect(resultWords(r)).not.toContain('Leading');
  });

  it('folds review requests to one row per team and match, open first', () => {
    const rows = disputeRows([
      { matchKey: 'qm1', team: '99901', state: 'disputed', at: '2027-02-06T09:10:00.000-08:00' },
      { matchKey: 'qm1', team: '99901', state: 'corrected', at: '2027-02-06T09:20:00.000-08:00' },
      { matchKey: 'qm2', team: '99902', state: 'disputed', at: '2027-02-06T09:15:00.000-08:00' },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ matchKey: 'qm2', open: true });
    expect(rows[1]).toMatchObject({ matchKey: 'qm1', open: false, state: 'corrected', firstAt: '2027-02-06T09:10:00.000-08:00' });
  });
});

describe('ranking columns', () => {
  it('shows one score column and the named tiebreakers, with no random column', () => {
    const l = rankingColumns(demoFtc.ranking);
    expect(l.score).toEqual({ id: 'rankingScore', label: 'Ranking score (average RP)', decimals: 2 });
    expect(l.tiebreakers.map((c) => c.label)).toEqual(['Average match points without fouls', 'Average gears', 'Average AUTO points']);
    expect(l.tiebreakers.map((c) => c.id)).not.toContain('rankingScore');
    expect(l.draw).toBe(true);
  });

  it('uses whole numbers for total RP and for totals and bests', () => {
    const l = rankingColumns(fictional.ranking);
    expect(l.score.decimals).toBe(0);
    expect(l.tiebreakers.find((c) => c.id === 'sumNoFouls')!.decimals).toBe(0);
    expect(l.tiebreakers.find((c) => c.id === 'bestMatch')!.decimals).toBe(0);
  });

  it('ranks a score-order pack by its first named column', () => {
    const l = rankingColumns(frcScore.ranking);
    expect(l.score.label).toBe('Average alliance score');
    expect(l.tiebreakers).toEqual([]);
  });

  it('formats each column one way', () => {
    const r = row('99901', 3, { avgGears: 52.5 });
    expect(rankingValue(r, { id: 'rankingScore', label: '', decimals: 2 })).toBe('3.00');
    expect(rankingValue(r, { id: 'avgGears', label: '', decimals: 2 })).toBe('52.50');
    expect(rankingValue(r, { id: 'missing', label: '', decimals: 0 })).toBe('0');
    expect(rankingColumns(null).score.label).toBe('Ranking score');
  });
});

describe('CSV names', () => {
  it('writes rankings with team names, named tiebreakers, and the match name', () => {
    const standings: Standings = {
      asOfMatch: 'qm4',
      official: true,
      randomSeed: 's',
      rows: [row('99901', 2, { rankingScore: 2, avgNoFouls: 40, avgGears: 3, avgAuto: 10, random: 0.42 })],
    };
    const rows = parseCsv(rankingsCsv(demoFtc, standings, { teamNames: { '99901': 'Fixture Team 1' }, asOfName: 'Qualification 4' }));
    expect(rows[0]).toEqual(['Rankings after Qualification 4']);
    const header = rows.find((r) => r[0] === 'Rank')!;
    expect(header).toEqual([
      'Rank',
      'Team',
      'Team name',
      'Played',
      'Wins',
      'Losses',
      'Ties',
      'Ranking score (average RP)',
      'Average match points without fouls',
      'Average gears',
      'Average AUTO points',
    ]);
    for (const cell of header) expect(cell).not.toMatch(/^[a-z]+[A-Z]/);
    expect(rows.flat()).not.toContain('random');
    const data = rows[rows.indexOf(header) + 1]!;
    expect(data[2]).toBe('Fixture Team 1');
  });

  it('adds the match name beside the key in the schedule, results, and corrections', () => {
    const sched = parseCsv(scheduleCsv([qm1], ['red', 'blue'], 1));
    const sh = sched[2]!;
    expect(sched[3]![sh.indexOf('matchName')]).toBe('Qualification 1');
    expect(sched[3]![sh.indexOf('match')]).toBe('qm1');

    const res = parseCsv(resultsCsv(demoFtc, [result()], ['red', 'blue'], { qm1: 'Qualification 1' }));
    const rh = res[2]!;
    expect(rh).toContain('redScore');
    expect(res[3]![rh.indexOf('matchName')]).toBe('Qualification 1');

    const corr = parseCsv(correctionsCsv([], [{ matchKey: 'qm1', team: '99902', state: 'disputed', at: '2027-02-06T09:10:00.000-08:00' }], { qm1: 'Qualification 1' }));
    const ch = corr[2]!;
    expect(corr[3]![ch.indexOf('state')]).toBe('Requested');
    expect(corr[3]![ch.indexOf('matchName')]).toBe('Qualification 1');
    expect(corr[3]![ch.indexOf('kind')]).toBe('dispute');
  });
});
