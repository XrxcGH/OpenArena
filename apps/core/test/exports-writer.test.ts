import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ProgramProfile, SeasonPack } from '@openarena/schemas';
import { initialState, parseCsv, playoffWrites, type MatchResult, type OpenArenaState, type PlayoffAnswer, type ScheduledMatch, type Team } from '@openarena/domain';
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

  it('marks every CSV file as UTF-8 for Excel, and no other file', () => {
    for (const name of EXPORT_NAMES) expect(body(name).startsWith('\ufeff'), name).toBe(name.endsWith('.csv'));
    // The team list comes back in with the mark.
    expect(parseCsv(body('teams.csv'))[0]![0]).toBe('number');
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

/** The rows below the column header. */
const dataRows = (csv: string, first: string): string[][] => {
  const rows = parseCsv(csv);
  return rows.slice(rows.findIndex((r) => r[0] === first) + 1);
};

const SEEDS = ['99901', '99902', '99903', '99904'];

/** The fixture, with two alliances selected and the final-2 bracket played to a winner. */
function withPlayoffs(): OpenArenaState {
  const s = fixture();
  for (const t of SEEDS.slice(2)) {
    s.teams.byNumber[t] = team(t, `Fixture Team ${t.slice(-1)}`);
    s.teams.order.push(t);
  }
  const answers: PlayoffAnswer[] = [
    { eventId: 'a1', alliance: 1, team: '99903', response: 'accepted' },
    { eventId: 'a2', alliance: 2, team: '99904', response: 'accepted' },
  ];
  s.playoffs.selection = { ...s.playoffs.selection, status: 'final', allianceCount: 2, picksPerAlliance: 1, captainPromotion: true, declinedCannotBePicked: true, formatId: 'final-2', seedOrder: SEEDS, asOfMatch: 'qm1', answers };
  s.playoffs.bracket = { ...s.playoffs.bracket, published: true, format: pack.playoffFormats.find((f) => f.id === 'final-2')!, fieldId: '1', dqLosesForAlliance: true };
  for (let guard = 0; guard < 20; guard += 1) {
    for (const w of playoffWrites(s)) {
      if (w.kind === 'advance') s.playoffs.bracket.advanced.push({ eventId: `adv-${w.seriesId}`, seriesId: w.seriesId, winner: w.winner, loser: w.loser, matchKey: w.matchKey });
      else if (w.kind === 'schedule') {
        s.playoffs.bracket.matchSeries[w.matchKey] = { seriesId: w.seriesId, red: w.red, blue: w.blue };
        s.matches.byKey[w.matchKey] = { match: { ...match(w.matchKey, w.level, w.number), set: w.set }, state: 'scheduled', isReplay: false, period: null, startedAt: null };
        s.matches.order.push(w.matchKey);
      }
    }
    const key = s.matches.order.find((k) => s.matches.byKey[k]!.state === 'scheduled');
    if (!key) break;
    s.scoring.results[key] = { ...result(key, true), sides: [side('red', ['99901', '99903'], 61), side('blue', ['99902', '99904'], 44)] };
    s.matches.byKey[key]!.state = 'committed';
  }
  return s;
}

describe('playoff exports', () => {
  const played = { state: withPlayoffs(), pack: () => pack, profile: () => ftc } as unknown as Engine;
  const playedBody = (name: (typeof EXPORT_NAMES)[number]): string => buildExport(played, name, () => [])!.body;

  it('builds every export, before and after playoffs', () => {
    for (const name of EXPORT_NAMES) {
      expect(buildExport(engine, name, () => []), name).not.toBeNull();
      expect(buildExport(played, name, () => []), name).not.toBeNull();
    }
    expect(EXPORT_NAMES).toContain('alliances.csv');
    expect(EXPORT_NAMES).toContain('playoffs.csv');
  });

  it('says that an event of the simulator is made up, but not in the team list, which can be imported (12-31)', () => {
    const state = fixture();
    state.event.settings = { name: 'SIMULATION FTC test event', timeZone: 'America/Los_Angeles', tables: [] } as never;
    const file = (simulation: boolean, name: (typeof EXPORT_NAMES)[number]) => buildExport({ state, simulation, pack: () => pack, profile: () => ftc } as unknown as Engine, name, () => [])!.body;
    const made = (name: (typeof EXPORT_NAMES)[number]) => file(true, name);
    // A real event may have any name.
    for (const name of EXPORT_NAMES.filter((n) => n.endsWith('.csv'))) expect(file(false, name), name).not.toContain('A made-up event');
    for (const name of EXPORT_NAMES.filter((n) => n.endsWith('.csv') && n !== 'teams.csv')) expect(made(name), name).toMatch(/^\ufeffSIMULATION\. A made-up event\./);
    expect(JSON.parse(made('bundle.json')).simulation).toBe(true);
    expect(JSON.parse(file(false, 'bundle.json'))).not.toHaveProperty('simulation');
    expect(made('teams.csv')).not.toContain('SIMULATION');
    expect(body('results.csv')).not.toContain('SIMULATION');
  });

  it('writes the header alone with no playoffs', () => {
    expect(parseCsv(body('alliances.csv')).at(-1)).toEqual(['alliance', 'captain', 'pick 1', 'backup', 'lineup']);
    expect(parseCsv(body('playoffs.csv')).at(-1)).toEqual(['series', 'name', 'red alliance', 'blue alliance', 'matches', 'matchNames', 'results', 'winner', 'status']);
    expect(body('alliances.csv')).toContain('Results recorded by OpenArena for this event');
    expect(JSON.parse(body('bundle.json')).playoffs).toBeNull();
  });

  it('writes the alliances and the bracket after selection and play', () => {
    expect(dataRows(playedBody('alliances.csv'), 'alliance')).toEqual([
      ['1', '99901 Fixture Team 1', '99903 Fixture Team 3', '', '99901 99903'],
      ['2', '99902 Fixture Team 2', '99904 Fixture Team 4', '', '99902 99904'],
    ]);
    const rows = dataRows(playedBody('playoffs.csv'), 'series');
    expect(rows[0]!.slice(0, 4)).toEqual(['F1', 'Final 1', '1', '2']);
    expect(rows[0]![5]).toBe('Final 1');
    expect(rows[0]![6]).toBe('Red 61, Blue 44');
    expect(rows.filter((r) => r[8] === 'Decided').at(-1)![7]).toBe('Alliance 1');
  });

  it('puts the playoffs in the bundle, and still no practice', () => {
    const bundle = JSON.parse(playedBody('bundle.json'));
    expect(bundle.playoffs.selection.alliances[0].lineup).toEqual(['99901', '99903']);
    expect(bundle.playoffs.bracket.champion).toBe(1);
    expect(Object.keys(bundle.playoffs.byMatch).length).toBeGreaterThan(0);
    const text = playedBody('bundle.json').split('"log"')[0]!;
    expect(text).not.toContain('pm1');
    expect(text).not.toContain('Practice 1');
  });
});
