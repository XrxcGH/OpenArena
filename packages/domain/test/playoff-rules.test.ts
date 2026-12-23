/**
 * The official playoff rules, played to the end on every shipped bracket.
 * FTC Competition Manual 13.7 (TU14): out at the second loss, one final if
 * required, ties replayed. FRC Game Manual 10.6.2: Table 10-3 breaks a tie
 * before the finals, a tied final stands, and overtime follows Final 3.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PlayoffFormat, SeasonPack } from '@openarena/schemas';
import {
  allianceCountChoices,
  answerProblem,
  bracketView,
  defaultChoice,
  emptyPlayoffs,
  finalGroup,
  initialState,
  matchName,
  matchShort,
  outcomeWords,
  playoffOutcome,
  playoffTeamCount,
  playoffWrites,
  selectionCanFinish,
  selectionRules,
  selectionView,
  takingPartProblem,
  withPlayoffRules,
  type MatchResult,
  type OpenArenaState,
  type PlayoffsSlice,
} from '../src/index.js';

const loadPack = (file: string) => JSON.parse(readFileSync(new URL(`../../schemas/data/packs/${file}`, import.meta.url), 'utf8')) as SeasonPack;
const biobuzz = loadPack('ftc-2026-27-biobuzz.json');
const demoFtc = loadPack('demo-fictional-ftc.json');
const rebuilt = loadPack('frc-2026-rebuilt.json');
const frcScore = loadPack('frc-2026-alliance-score.json');

type Side = 'red' | 'blue';
type Aggregates = Record<Side, Record<string, number>>;

/** One bracket, driven as the core drives it: writes, then a committed result, then writes again. */
class Sim {
  readonly s: OpenArenaState = initialState();
  readonly keys: string[] = [];
  constructor(
    readonly pack: SeasonPack,
    format: PlayoffFormat,
  ) {
    this.s.playoffs.selection.status = 'final';
    this.s.playoffs.selection.allianceCount = format.alliances;
    this.s.playoffs.bracket = { ...this.s.playoffs.bracket, published: true, format, fieldId: '1', dqLosesForAlliance: true };
    this.follow();
  }

  follow(): void {
    for (const w of playoffWrites(this.s)) {
      if (w.kind === 'advance') this.s.playoffs.bracket.advanced.push({ eventId: `adv-${w.seriesId}`, seriesId: w.seriesId, winner: w.winner, loser: w.loser, matchKey: w.matchKey });
      else if (w.kind === 'drop') {
        delete this.s.matches.byKey[w.matchKey];
        this.s.matches.order = this.s.matches.order.filter((k) => k !== w.matchKey);
      } else this.add(w.matchKey, w.seriesId, w.level, w.set, w.number, w.red, w.blue);
    }
  }

  add(key: string, seriesId: string, level: 'playoff' | 'final', set: number, number: number, red: number, blue: number): void {
    this.s.playoffs.bracket.matchSeries[key] = { seriesId, red, blue };
    this.s.matches.byKey[key] = { match: { matchKey: key, level, set, number, fieldId: '1', scheduledStart: '', sides: [] }, state: 'scheduled', isReplay: false, period: null, startedAt: null };
    this.s.matches.order.push(key);
  }

  get next(): string | undefined {
    return this.s.matches.order.find((k) => this.s.matches.byKey[k]!.state === 'scheduled');
  }

  record(key: string, winner: Side | 'tie', aggregates?: Aggregates): void {
    const side = (id: Side) => ({ id, teams: [], score: winner === id ? 50 : 40, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: aggregates?.[id] ?? {} });
    const base = { sides: [side('red'), side('blue')], result: winner === 'tie' ? { winner: null, tie: true } : { winner, tie: false } };
    const outcome = playoffOutcome(this.s.playoffs, key, base, this.pack.playoffTiebreakers);
    this.s.scoring.results[key] = { matchKey: key, eventId: `f-${key}`, official: true, source: 'openarena', ...base, ...(outcome ? { outcome } : {}), breakdown: { sides: {}, field: {} } as unknown as MatchResult['breakdown'], committedAt: '' };
    this.s.matches.byKey[key]!.state = 'committed';
    this.keys.push(key);
  }

  play(winner: Side | 'tie', aggregates?: Aggregates): string {
    const key = this.next!;
    this.record(key, winner, aggregates);
    this.follow();
    return key;
  }

  /** Red wins every match before the finals. */
  toFinals(): this {
    while (this.next && !this.next.startsWith('f')) this.play('red');
    return this;
  }

  get view() {
    return bracketView(this.s)!;
  }
}

const format = (pack: SeasonPack, alliances: number) => pack.playoffFormats.find((f) => f.alliances === alliances)!;
const equal: Aggregates = { red: { majorFoulPoints: 15, autoFuelPoints: 9, towerPoints: 20 }, blue: { majorFoulPoints: 15, autoFuelPoints: 9, towerPoints: 20 } };

describe('FTC playoffs, manual 13.7.2 and Tables 13-4 to 13-6', () => {
  const doubles = [4, 6, 8].map((n) => [`biobuzz ${n}`, biobuzz, format(biobuzz, n)] as const);
  const all = [...doubles, ['demo 4', demoFtc, format(demoFtc, 4)] as const];

  it.each(all)('%s: the upper bracket alliance wins it all in Final 1', (_n, pack, f) => {
    const sim = new Sim(pack, f).toFinals();
    const { red, blue } = sim.s.playoffs.bracket.matchSeries.f1m1!;
    sim.play('red');
    expect(sim.next).toBeUndefined();
    expect(sim.view).toMatchObject({ done: true, champion: red, finalist: blue });
    expect(sim.view.series.at(-1)!.status).toBe('notNeeded');
  });

  it.each(all)('%s: the lower bracket alliance needs both finals', (_n, pack, f) => {
    for (const second of ['red', 'blue'] as const) {
      const sim = new Sim(pack, f).toFinals();
      const sides = sim.s.playoffs.bracket.matchSeries.f1m1!;
      sim.play('blue');
      expect(sim.view.champion).toBeNull();
      expect(sim.play(second)).toBe('f2m1');
      expect(sim.next).toBeUndefined();
      expect(sim.view).toMatchObject({ done: true, champion: sides[second] });
      expect(sim.view.places.map((p) => p.alliance).sort((a, b) => a - b)).toEqual(Array.from({ length: f.alliances }, (_, i) => i + 1));
    }
  });

  // The rule itself, from the results alone: whatever the bracket did, the champion is the one alliance without two losses.
  it.each(all)('%s: on every path each alliance but the champion lost exactly twice', (_n, pack, f) => {
    const games = f.matches.length;
    const step = f.alliances === 8 ? 37 : f.alliances === 6 ? 3 : 1;
    for (let bits = 0; bits < 2 ** games; bits += step) {
      const sim = new Sim(pack, f);
      const losses = new Map<number, number>();
      for (let i = 0; sim.next; i += 1) {
        const winner: Side = (bits >> i) & 1 ? 'blue' : 'red';
        const m = sim.s.playoffs.bracket.matchSeries[sim.next]!;
        for (const a of [m.red, m.blue]) expect(losses.get(a) ?? 0).toBeLessThan(2);
        const loser = winner === 'red' ? m.blue : m.red;
        losses.set(loser, (losses.get(loser) ?? 0) + 1);
        sim.play(winner);
      }
      const alive = Array.from({ length: f.alliances }, (_, i) => i + 1).filter((a) => (losses.get(a) ?? 0) < 2);
      expect(alive).toEqual([sim.view.champion]);
    }
  }, 60_000);

  it('replays a tied final, and a tied match before the finals', () => {
    const sim = new Sim(biobuzz, format(biobuzz, 4));
    sim.play('tie');
    expect(sim.next).toBeDefined();
    expect(sim.s.matches.byKey.sf1m2).toBeDefined();
    const finals = new Sim(biobuzz, format(biobuzz, 4)).toFinals();
    finals.play('tie', equal);
    expect(finals.next).toBe('f1m2');
    expect(finals.view.champion).toBeNull();
  });

  it('plays two alliances first to two wins, Table 13-3', () => {
    const sim = new Sim(biobuzz, format(biobuzz, 2));
    sim.play('red');
    sim.play('blue');
    expect(sim.play('blue')).toBe('f3m1');
    expect(sim.view).toMatchObject({ done: true, champion: 2 });
  });
});

describe('FRC playoffs, manual 10.6.2', () => {
  const all = [2, 4, 8].flatMap((n) => [[`rebuilt ${n}`, rebuilt, format(rebuilt, n)] as const, [`alliance score ${n}`, frcScore, format(frcScore, n)] as const]);

  /** Every sequence of finals results, played to the end. */
  it.each(all)('%s: finals end at two wins, ties stand, and overtime follows Final 3', (_n, pack, f) => {
    const outcomes = ['red', 'blue', 'tie'] as const;
    for (let code = 0; code < 3 ** 6; code += 1) {
      const sim = new Sim(pack, f).toFinals();
      const sides = sim.s.playoffs.bracket.matchSeries.f1m1!;
      const wins = { red: 0, blue: 0 };
      let c = code;
      let n = 0;
      while (sim.next && n < 6) {
        const key = sim.next;
        expect(key).toBe(`f${n + 1}m1`);
        // Overtime is never left tied: Table 10-3 decides it, or it is played again.
        const o = n >= 3 && outcomes[c % 3] === 'tie' ? 'red' : outcomes[c % 3]!;
        sim.play(o);
        if (o !== 'tie') wins[o] += 1;
        c = Math.floor(c / 3);
        n += 1;
        expect(sim.view.done).toBe(wins.red === 2 || wins.blue === 2);
      }
      expect(sim.view.champion).toBe(wins.red === 2 ? sides.red : sides.blue);
      expect(sim.next).toBeUndefined();
    }
  }, 60_000);

  it('breaks a tie before the finals by Table 10-3, in its order, and replays only when all are level', () => {
    const cases: Array<[Partial<Record<Side, Record<string, number>>>, Side, string]> = [
      [{ blue: { majorFoulPoints: 30, autoFuelPoints: 0, towerPoints: 0 } }, 'blue', 'major foul points'],
      [{ red: { majorFoulPoints: 15, autoFuelPoints: 10, towerPoints: 0 } }, 'red', 'auto fuel points'],
      [{ blue: { majorFoulPoints: 15, autoFuelPoints: 9, towerPoints: 30 } }, 'blue', 'tower points'],
    ];
    for (const [over, winner, criterion] of cases) {
      const sim = new Sim(rebuilt, format(rebuilt, 8));
      const key = sim.play('tie', { ...equal, ...over } as Aggregates);
      const r = sim.s.scoring.results[key]!;
      expect(r.outcome).toEqual({ winner, tie: false, reason: 'tiebreak', criterion });
      expect(r.result).toEqual({ winner: null, tie: true });
      expect(outcomeWords(r)).toBe(`${winner === 'red' ? 'Red' : 'Blue'} wins on ${criterion}`);
      expect(sim.s.matches.byKey.sf1m2).toBeUndefined();
      expect(sim.view.series[0]).toMatchObject({ status: 'decided', decidedBy: 'tiebreak', criterion });
    }
    const level = new Sim(rebuilt, format(rebuilt, 8));
    level.play('tie', equal);
    expect(level.s.matches.byKey.sf1m2).toBeDefined();
  });

  it('leaves a tied final a tie, and breaks a tied overtime match', () => {
    const blueFouls: Aggregates = { ...equal, blue: { ...equal.blue, majorFoulPoints: 45 } };
    const sim = new Sim(rebuilt, format(rebuilt, 4)).toFinals();
    const sides = sim.s.playoffs.bracket.matchSeries.f1m1!;
    sim.play('tie', blueFouls);
    expect(sim.s.scoring.results.f1m1!.outcome).toBeUndefined();
    expect(sim.view.series.find((x) => x.title === 'Final 1')).toMatchObject({ status: 'tied', winner: null });
    expect(sim.view.series.some((x) => x.title.startsWith('Overtime'))).toBe(false);
    sim.play('blue');
    sim.play('tie', blueFouls);
    expect(sim.next).toBe('f4m1');
    expect(sim.view.series.at(-1)).toMatchObject({ title: 'Overtime 1', short: 'OT1', status: 'scheduled' });
    expect(matchName(sim.s.matches.byKey.f4m1!.match)).toBe('Overtime 1');
    expect(matchShort(sim.s.matches.byKey.f4m1!.match)).toBe('OT1');
    sim.play('tie', equal);
    expect(sim.next).toBe('f4m2');
    sim.play('tie', blueFouls);
    expect(sim.view).toMatchObject({ done: true, champion: sides.blue });
  });

  it('names the overtime tie winner champion after one win each, as in the beta 7 audit run', () => {
    const blueFouls: Aggregates = { ...equal, blue: { ...equal.blue, majorFoulPoints: 45 } };
    const sim = new Sim(rebuilt, format(rebuilt, 4)).toFinals();
    const sides = sim.s.playoffs.bracket.matchSeries.f1m1!;
    sim.play('tie', blueFouls);
    sim.play('red');
    sim.play('blue');
    expect(sim.view.done).toBe(false);
    expect(sim.next).toBe('f4m1');
    sim.play('tie', blueFouls);
    expect(sim.view).toMatchObject({ done: true, champion: sides.blue });
    expect(sim.next).toBeUndefined();
  });

  it('lets a disqualification decide before the table, and never breaks a tie of two disqualified alliances', () => {
    const slice = new Sim(rebuilt, format(rebuilt, 4)).s.playoffs;
    const side = (id: Side, dq: string[], major: number) => ({ id, teams: ['1'], score: 40, disqualified: dq, surrogates: [], rankingPoints: {}, aggregates: { majorFoulPoints: major, autoFuelPoints: 0, towerPoints: 0 } });
    const tie = { winner: null, tie: true };
    expect(playoffOutcome(slice, 'sf1m1', { sides: [side('red', ['1'], 30), side('blue', [], 0)], result: tie }, rebuilt.playoffTiebreakers)).toEqual({ winner: 'blue', tie: false, reason: 'disqualification' });
    expect(playoffOutcome(slice, 'sf1m1', { sides: [side('red', ['1'], 30), side('blue', ['1'], 0)], result: tie }, rebuilt.playoffTiebreakers)).toBeUndefined();
  });
});

describe('a bracket published by an earlier version', () => {
  /** The bracket as beta 7 and before saved it: three finals and no finals rule. */
  const old = (pack: SeasonPack): PlayoffFormat => {
    const { finals: _finals, ...f } = format(pack, 4);
    const before = f.matches.filter((m) => !finalGroup(f).includes(m.id));
    const [a] = f.matches.slice(before.length);
    return { ...f, matches: [...before, { ...a!, id: 'F1' }, { ...a!, id: 'F2' }, { ...a!, id: 'F3', ifNeeded: true }] } as PlayoffFormat;
  };
  /** Finals as the old version played them: first to two wins, each next final scheduled at once. */
  const oldFinals = (winners: Side[], scheduled: number): Sim => {
    const sim = new Sim(biobuzz, old(biobuzz)).toFinals();
    const m = sim.s.playoffs.bracket.matchSeries.f1m1!;
    for (let n = 1; n <= scheduled; n += 1) {
      if (n > 1) sim.add(`f${n}m1`, `F${n}`, 'final', n, 1, m.red, m.blue);
      const w = winners[n - 1];
      if (!w) continue;
      sim.record(`f${n}m1`, w);
      sim.s.playoffs.bracket.advanced.push({ eventId: `o${n}`, seriesId: `F${n}`, winner: m[w], loser: m[w === 'red' ? 'blue' : 'red'], matchKey: `f${n}m1` });
    }
    Object.assign(sim.s, withPlayoffRules(sim.s, sim.pack.playoffFormats));
    return sim;
  };
  it('keeps a champion the old rule already decided', () => {
    // The upper alliance won Final 1, and the old version still crowned the lower one after Final 3.
    const sim = oldFinals(['red', 'blue', 'blue'], 3);
    const m = sim.s.playoffs.bracket.matchSeries.f1m1!;
    expect(sim.view).toMatchObject({ done: true, champion: m.blue, finalist: m.red });
    expect(playoffWrites(sim.s)).toEqual([]);
  });

  it('ends a bracket still in play at the second loss, and takes the extra final off the schedule', () => {
    for (const [winners, scheduled, champion, dropped] of [
      [['red'], 2, 'red', 'f2m1'],
      [['red', 'blue'], 3, 'red', 'f3m1'],
      [['blue', 'red'], 3, 'red', 'f3m1'],
    ] as Array<[Side[], number, Side, string]>) {
      const sim = oldFinals(winners, scheduled);
      const m = sim.s.playoffs.bracket.matchSeries.f1m1!;
      expect(sim.view).toMatchObject({ done: true, champion: m[champion] });
      expect(playoffWrites(sim.s)).toEqual([{ kind: 'drop', seriesId: dropped === 'f2m1' ? 'F2' : 'F3', matchKey: dropped }]);
      // Playing the extra final anyway never changes the champion.
      sim.record(dropped, 'blue');
      sim.follow();
      expect(sim.view.champion).toBe(m[champion]);
      expect(sim.view.champion).not.toBeNull();
    }
    const open = oldFinals(['blue'], 2);
    expect(open.view.done).toBe(false);
    expect(playoffWrites(open.s)).toEqual([]);
  });

  it('gives an FRC bracket its overtime matches, and keeps the old rule without a season to read', () => {
    const s = new Sim(rebuilt, old(rebuilt)).s;
    const frc = withPlayoffRules(s, rebuilt.playoffFormats).playoffs.bracket.format!;
    expect(frc.finals).toEqual({ endsWhen: 'twoWins', tiesStand: true });
    expect(frc.matches.slice(-3).map((m) => m.label)).toEqual(['Overtime 1', 'Overtime 2', 'Overtime 3']);
    const other = withPlayoffRules(s).playoffs.bracket.format!;
    expect(other.finals).toEqual({ endsWhen: 'twoWins' });
    expect(other.matches).toHaveLength(8);
    const once = withPlayoffRules(s, rebuilt.playoffFormats);
    expect(withPlayoffRules(once, rebuilt.playoffFormats)).toBe(once);
  });
});

describe('a team not taking part, FTC T701 and FRC T601', () => {
  const seeds = Array.from({ length: 12 }, (_, i) => String(99901 + i));
  let id = 0;
  const slice = (picked: Array<[number, string, ('accepted' | 'declined')?]>, out: string[] = [], over: Partial<PlayoffsSlice['selection']> = {}): PlayoffsSlice => {
    const p = emptyPlayoffs();
    p.selection = { ...p.selection, status: 'open', allianceCount: 4, picksPerAlliance: 1, captainPromotion: true, declinedCannotBePicked: true, incompleteAlliances: true, seedOrder: seeds, answers: picked.map(([alliance, team, response]) => ({ eventId: `a${(id += 1)}`, alliance, team, response: response ?? 'accepted' })), ...over };
    return out.length > 0 ? { ...p, notPlaying: out } : p;
  };
  const captains = (p: PlayoffsSlice) => selectionView(p)!.alliances.map((a) => a.captain);

  it('moves every lower lead up one, before a pick and between picks', () => {
    expect(captains(slice([], ['99901']))).toEqual(['99902', '99903', '99904', '99905']);
    expect(captains(slice([[1, '99905']], ['99903']))).toEqual(['99901', '99902', '99904', '99906']);
    const view = selectionView(slice([], ['99903']))!;
    expect(view.available).not.toContain('99903');
    expect(answerProblem(view, selectionRules(slice([])), { alliance: 1, team: '99903', response: 'accepted' })).toBe('Team 99903 is not taking part in the playoffs.');
  });

  it('allows it until the slot matters, both ways', () => {
    expect(takingPartProblem(slice([]), '99902', false)).toBeNull();
    expect(takingPartProblem(slice([[1, '99905']]), '99902', false)).toBeNull();
    expect(takingPartProblem(slice([[1, '99905']]), '99901', false)).toContain('Alliance 1 has already chosen');
    expect(takingPartProblem(slice([[1, '99905']]), '99905', false)).toContain('Team 99905 is already on alliance 1');
    expect(takingPartProblem(slice([], ['99901']), '99901', true)).toBeNull();
    expect(takingPartProblem(slice([[1, '99905']], ['99901']), '99901', true)).toContain('cannot come back');
    expect(takingPartProblem(slice([[1, '99905']], ['99903']), '99903', true)).toBeNull();
    expect(takingPartProblem(slice([]), '99950', false)).toBe('Team 99950 is not in the qualification rankings.');
    const locked = slice([]);
    locked.bracket.published = true;
    expect(takingPartProblem(locked, '99902', false)).toBe('The bracket is published, so the alliances are set.');
  });

  const state = (teams: number, out: string[] = []): OpenArenaState => {
    const s = initialState();
    s.rankings.standings = { asOfMatch: 'qm1', official: true, randomSeed: 's', rows: Array.from({ length: teams }, (_, i) => ({ rank: i + 1, team: String(99901 + i), matchesCounted: 5, wins: 0, losses: 0, ties: 0, rankingScore: 0, tiebreakers: {} })) };
    s.matches.byKey.qm1 = { match: { matchKey: 'qm1', level: 'qualification', number: 1, fieldId: '1', scheduledStart: '', sides: [{ id: 'red', teams: s.rankings.standings.rows.map((r) => r.team) }] }, state: 'committed', isReplay: false, period: null, startedAt: null };
    s.matches.order.push('qm1');
    if (out.length > 0) s.playoffs.notPlaying = out;
    return s;
  };

  it('keeps the bracket size of every team that played qualification matches, Table 13-2', () => {
    for (const [teams, count] of [[4, 2], [10, 2], [11, 4], [20, 4], [21, 6], [40, 6], [41, 8], [64, 8]] as const) {
      const n = playoffTeamCount(state(teams, ['99901']));
      expect(n).toBe(teams);
      expect(defaultChoice(biobuzz, n, null, teams - 1)?.count).toBe(count);
    }
    // A withdrawn team that played counts for the size as well, though it is never seated.
    const s = state(11);
    s.schedule.edits = [{ seq: 1, at: '', kind: 'withdraw', team: '99911', replacement: null, counts: null, surrogate: false, matchKeys: [], reason: 'Left early', byRole: 'admin' }];
    expect(playoffTeamCount(s)).toBe(11);
  });

  it('leaves out a team that never came, Table 13-2 note', () => {
    const s = state(11);
    const side = s.matches.byKey.qm1!.match.sides[0]!;
    side.noShows = [{ team: '99911', counts: 'zero' }];
    s.scoring.results.qm1 = { matchKey: 'qm1', eventId: 'f1', official: true, source: 'openarena', sides: [{ id: 'red', teams: side.teams, score: 0, disqualified: ['99911'], surrogates: [], rankingPoints: {}, aggregates: {} }], breakdown: { sides: {}, field: {} }, committedAt: '' };
    expect(playoffTeamCount(s)).toBe(10);
    // A correction took the zero back: the team was there.
    s.scoring.results.qm1.sides[0]!.disqualified = [];
    expect(playoffTeamCount(s)).toBe(11);
    side.noShows = [{ team: '99911', counts: 'notCounted' }];
    expect(playoffTeamCount(s)).toBe(10);
    // It came to a later match, which counts once that match is committed.
    s.matches.byKey.qm2 = { ...s.matches.byKey.qm1!, match: { ...s.matches.byKey.qm1!.match, matchKey: 'qm2', number: 2, sides: [{ id: 'red', teams: ['99911'] }] }, state: 'scheduled' };
    expect(playoffTeamCount(s)).toBe(10);
    s.matches.byKey.qm2.state = 'committed';
    expect(playoffTeamCount(s)).toBe(11);
  });

  it('forms only complete alliances in FRC, manual 10.6.6', () => {
    expect(allianceCountChoices(frcScore, 13, 13).map((c) => c.count)).toEqual([2, 4]);
    expect(allianceCountChoices(frcScore, 13, 11).map((c) => c.count)).toEqual([2]);
  });

  it('finishes with an alliance short of a team when no team is left, FTC 13.7.1', () => {
    const four = { seedOrder: seeds.slice(0, 4), allianceCount: 2 };
    const p = slice([[1, '99904']], ['99902'], four);
    const view = selectionView(p)!;
    expect(view.alliances.map((a) => a.lineup)).toEqual([['99901', '99904'], ['99903']]);
    expect(view.stuck).toBe(true);
    expect(selectionCanFinish(view, selectionRules(p))).toBe(true);
    const strict = slice([[1, '99904']], ['99902'], { ...four, incompleteAlliances: false });
    expect(selectionCanFinish(selectionView(strict)!, selectionRules(strict))).toBe(false);
    // Nobody is left to take the last captain's place, so it cannot be invited.
    const three = slice([], ['99903', '99904'], four);
    expect(answerProblem(selectionView(three)!, selectionRules(three), { alliance: 1, team: '99902', response: 'accepted' })).toContain('No team is left');
  });
});
