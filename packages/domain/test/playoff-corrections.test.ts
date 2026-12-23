/**
 * Corrections that change who won a playoff match, on every shipped bracket.
 * The check is always the same: the bracket after the correction is the one
 * that playing the corrected results from the start gives, and a correction
 * is refused only when a match on the field or played would not have been the same.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PlayoffFormat, SeasonPack } from '@openarena/schemas';
import { bracketView, correctionInTheWay, finalGroup, initialState, placeBracketMatch, playoffOutcome, playoffWrites, withCorrectedBracket, type MatchResult, type OpenArenaState } from '../src/index.js';

const packs = ['ftc-2026-27-biobuzz', 'demo-fictional-ftc', 'frc-2026-rebuilt', 'frc-2026-alliance-score', 'fictional-demo'].map((f) => JSON.parse(readFileSync(new URL(`../../schemas/data/packs/${f}.json`, import.meta.url), 'utf8')) as SeasonPack);

type Side = 'red' | 'blue';
interface Score {
  winner: Side | 'tie';
  /** Sides with a disqualified team. */
  dq?: Side[];
  auto?: Side;
}

/** One bracket, driven as the core drives it. */
class Sim {
  s: OpenArenaState = initialState();
  readonly scores = new Map<string, Score>();
  constructor(
    readonly pack: SeasonPack,
    readonly format: PlayoffFormat,
  ) {
    this.s.playoffs.selection = { ...this.s.playoffs.selection, status: 'final', allianceCount: format.alliances };
    this.s.playoffs.bracket = { ...this.s.playoffs.bracket, published: true, format, fieldId: '1', dqLosesForAlliance: pack.cardRules.playoffAppliesToAlliance };
    this.follow();
  }

  follow(): void {
    const { bracket } = this.s.playoffs;
    for (const w of playoffWrites(this.s)) {
      if (w.kind === 'advance') bracket.advanced.push({ eventId: w.seriesId, seriesId: w.seriesId, winner: w.winner, loser: w.loser, matchKey: w.matchKey });
      else if (w.kind === 'drop') {
        delete this.s.matches.byKey[w.matchKey];
        this.s.matches.order = this.s.matches.order.filter((k) => k !== w.matchKey);
      } else {
        bracket.matchSeries[w.matchKey] = { seriesId: w.seriesId, red: w.red, blue: w.blue };
        if (this.s.matches.byKey[w.matchKey]) continue;
        const match = { matchKey: w.matchKey, level: w.level, set: w.set, number: w.number, fieldId: '1', scheduledStart: '', sides: [] };
        this.s.matches.order = placeBracketMatch(this.s.matches.order, this.s.matches.byKey, match, this.format);
        this.s.matches.byKey[w.matchKey] = { match, state: 'scheduled', isReplay: false, period: null, startedAt: null };
      }
    }
    expect(playoffWrites(this.s)).toEqual([]);
  }

  result(key: string, x: Score): MatchResult {
    const side = (id: Side) => ({ id, teams: [`${id}1`], score: x.winner === id ? 50 : 40, disqualified: x.dq?.includes(id) ? [`${id}1`] : [], surrogates: [], rankingPoints: {}, aggregates: { autoFuelPoints: x.auto === id ? 5 : 0 } });
    const base = { sides: [side('red'), side('blue')], result: x.winner === 'tie' ? { winner: null, tie: true } : { winner: x.winner, tie: false } };
    const outcome = playoffOutcome(this.s.playoffs, key, base, this.pack.playoffTiebreakers);
    return { matchKey: key, eventId: `f-${key}`, official: true, source: 'openarena', ...base, ...(outcome ? { outcome } : {}), breakdown: { sides: {}, field: {} } as unknown as MatchResult['breakdown'], committedAt: '' };
  }

  waiting = () => this.s.matches.order.filter((k) => this.s.matches.byKey[k]!.state === 'scheduled');

  play(key: string, x: Score): void {
    this.scores.set(key, x);
    this.s.scoring.results[key] = this.result(key, x);
    this.s.matches.byKey[key]!.state = 'posted';
    this.s.matches.byKey[key]!.startedAt = 'then';
    this.follow();
  }

  way = (key: string, x: Score) => correctionInTheWay(this.s, key, this.result(key, x));

  correct(key: string, x: Score): void {
    const after = structuredClone(this.s);
    after.scoring.results[key] = this.result(key, x);
    this.s = structuredClone(withCorrectedBracket(this.s, after, key));
    this.scores.set(key, x);
    this.follow();
  }

  /** What anyone sees: the bracket, and each match with its alliances. */
  get shown() {
    return { view: bracketView(this.s), matches: Object.fromEntries([...this.s.matches.order].sort().map((k) => [k, this.s.playoffs.bracket.matchSeries[k]])) };
  }

  sides = (key: string) => JSON.stringify(this.s.playoffs.bracket.matchSeries[key]);
}

/** The bracket played from the start with these scores, and the keys that never came up. */
function afresh(sim: Sim, scores: ReadonlyMap<string, Score>): { sim: Sim; left: string[] } {
  const next = new Sim(sim.pack, sim.format);
  const left = new Set(scores.keys());
  for (let key = next.waiting().find((k) => left.has(k)); key; key = next.waiting().find((k) => left.has(k))) {
    left.delete(key);
    next.play(key, scores.get(key)!);
  }
  return { sim: next, left: [...left] };
}

/** A small seeded generator, so a failure repeats. */
function random(seed: number): (n: number) => number {
  let x = seed;
  return (n) => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return Math.floor((x / 2 ** 32) * n);
  };
}

const formats = packs.flatMap((pack) => pack.playoffFormats.map((f) => [`${pack.packId} ${f.id}`, pack, f] as const));

describe.each(formats)('corrections on %s', (_name, pack, format) => {
  it('gives the bracket the corrected results give from the start, or says which match is in the way', () => {
    let taken = 0;
    let refused = 0;
    for (let seed = 1; seed <= 12; seed += 1) {
      const r = random(seed);
      const score = (): Score => ({ winner: (['red', 'blue', 'red', 'blue', 'tie'] as const)[r(5)]!, ...(r(6) === 0 ? { dq: ([['red'], ['blue'], ['red', 'blue']] as Side[][])[r(3)]! } : {}), ...(r(3) === 0 ? { auto: r(2) ? ('red' as const) : ('blue' as const) } : {}) });
      const sim = new Sim(pack, format);
      for (let step = 0; step < 40 && sim.waiting().length > 0; step += 1) {
        const open = sim.waiting();
        sim.play(open[r(open.length)]!, score());
        for (let twice = 0; twice < 2; twice += 1) {
          // Sometimes the next match is already on the field.
          const loaded = r(3) === 0 ? sim.waiting()[0] : undefined;
          if (loaded) sim.s.matches.byKey[loaded]!.state = 'loaded';
          const played = [...sim.scores.keys()];
          const key = played[r(3) === 0 ? r(played.length) : played.length - 1]!;
          const x = score();
          const way = sim.way(key, x);
          const fresh = afresh(sim, new Map(sim.scores).set(key, x));
          // A final that is played in any case may come before the replay of the one ahead of it.
          const anyway = (k: string) => finalGroup(format).includes(sim.s.playoffs.bracket.matchSeries[k]!.seriesId) && !format.matches.find((m) => m.id === sim.s.playoffs.bracket.matchSeries[k]!.seriesId)!.ifNeeded;
          const early = fresh.left.some(anyway);
          const moved = [...played, ...(loaded ? [loaded] : [])].filter((k) => (played.includes(k) ? fresh.left.includes(k) : !fresh.sim.s.matches.byKey[k]) || fresh.sim.sides(k) !== sim.sides(k));
          if (way === null) expect(moved.filter((k) => !anyway(k))).toEqual([]);
          else if (!early && !(loaded && anyway(loaded))) expect([...way.started, ...way.loaded].length > 0, `${seed} ${key} ${JSON.stringify(x)} ${moved.join()}`).toBe(moved.length > 0);
          if (way && way.started.length + way.loaded.length > 0) refused += 1;
          else {
            if (way) taken += 1;
            sim.correct(key, x);
            if (loaded) sim.s.matches.byKey[loaded]!.state = 'scheduled';
            sim.follow();
            if (!early) expect(sim.shown, `${seed} ${key}`).toEqual(fresh.sim.shown);
          }
          if (loaded && sim.s.matches.byKey[loaded]?.state === 'loaded') sim.s.matches.byKey[loaded]!.state = 'scheduled';
          sim.follow();
        }
      }
      // However it was corrected, it ends as if every score had been right the first time.
      expect(bracketView(sim.s)?.champion ?? null).toBe(bracketView(afresh(sim, sim.scores).sim.s)?.champion ?? null);
    }
    expect(taken).toBeGreaterThan(4);
    expect(refused).toBeGreaterThan(0);
  });
});