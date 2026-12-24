/** Alliance selection step by step (skips, not here, captains who move up), its settings, and brackets with byes. */
import { describe, expect, it } from 'vitest';
import {
  bracketView,
  clockNow,
  emptyPlayoffs,
  forwardStep,
  initialState,
  inviteProblem,
  matchName,
  nextClock,
  officialAllianceCount,
  officialSelection,
  playoffWrites,
  runView,
  selectionPack,
  selectionView,
  settingsChange,
  sitsOutOf,
  stepProblem,
  type OpenArenaState,
  type SelectionRun,
  type SelectionStep,
} from '../src/index.js';
import { loadPack } from './data.js';

const frc = loadPack('frc-2026-rebuilt');
const ftc = loadPack('ftc-2026-27-biobuzz');
const AT = '2027-03-06T18:00:00.000Z';
const seedsOf = (n: number) => Array.from({ length: n }, (_, i) => String(99900 + i + 1));
const S24 = seedsOf(24);
/** The team at a rank. */
const T = (rank: number) => S24[rank - 1]!;
const run = (over: Partial<SelectionRun> = {}): SelectionRun => ({ size: 3, playing: 3, count: 8, down: [true, false, true], skippedCaptains: false, absent: [], steps: [], clock: { mode: 'off', leftMs: 0, ofMs: 0, at: AT }, invite: null, rev: 1, ...over });
/** J5: the team of rank 5 joins. N: no. A: not here. H: is here. S: skip. L: not ready yet. Z: no team left. */
const steps = (text: string, seeds = S24): SelectionStep[] =>
  text.split(' ').filter(Boolean).map((x) => {
    const team = seeds[Number(x.slice(1)) - 1];
    const kind = ({ J: 'join', N: 'no', A: 'notHere', H: 'here', S: 'skip', L: 'notReady', Z: 'noTeam' } as const)[x[0]!]!;
    return { kind, ...(team ? { team } : {}) };
  });
const after = (text: string, over: Partial<SelectionRun> = {}) => {
  const r = run({ ...over, steps: steps(text) });
  return { r, v: runView(S24, r) };
};

describe('a skipped alliance', () => {
  it('lets the lower one choose first, then picks, before the next clock', () => {
    expect(after('J9 J10 J11 S').v).toMatchObject({ now: 5, asked: false, wait: [4] });
    expect(after('J9 J10 J11 S J12').v).toMatchObject({ now: 4, asked: true, then: 6 });
    expect(after('J9 J10 J11 S J12 L').v).toMatchObject({ now: 6, asked: false, wait: [4] });
    expect(after('J9 J10 J11 S J12 J13').v).toMatchObject({ now: 6, asked: false, wait: [] });
  });

  it('may not invite a lower captain who was skipped too, unless the event allows it', () => {
    const strict = after('J9 J10 J11 S S');
    expect(strict.v).toMatchObject({ now: 4, asked: true });
    expect(strict.v.caps.find((c) => c.alliance === 5)!.st).toBe('skipped');
    expect(inviteProblem(S24, strict.r, T(5))).toContain('was skipped in this round');
    expect(inviteProblem(S24, strict.r, T(6))).toBeNull();
    expect(inviteProblem(S24, { ...strict.r, skippedCaptains: true }, T(5))).toBeNull();
    expect([officialSelection(frc).skippedCaptains, officialSelection(ftc).skippedCaptains]).toEqual([false, true]);
  });

  it('may not invite a captain who has a partner, or that partner', () => {
    const { r } = after('J9 J10 J11 S J12');
    expect(inviteProblem(S24, r, T(5))).toContain('already has a partner');
    expect(inviteProblem(S24, r, T(12))).toContain('already on alliance 5');
  });

  it('keeps its skip and its partner when captains move up', () => {
    // 4 and 5 are skipped, 6 picks, and 4 invites captain 5: alliance 6 becomes 5 and brings its partner.
    const { v } = after('J9 J10 J11 S S L J12 J5', { skippedCaptains: true });
    expect(v.alliances[3]).toEqual([T(4), T(5)]);
    expect(v.alliances[4]).toEqual([T(6), T(12)]);
    expect(v.alliances[7]).toEqual([T(13)]);
  });
});

describe('teams that say no, leave, or come late', () => {
  it('never invites a team again after a no, but it can still become captain', () => {
    const { r } = after('N9');
    expect(inviteProblem(S24, r, T(9))).toContain('declined');
    expect(after('N9 J10 J3').v.alliances[7]).toEqual([T(9)]);
  });

  it('moves the captains up when one is not here, and refuses it after a partner joined', () => {
    expect(after('A1').v.alliances.map((a) => a[0])).toEqual([2, 3, 4, 5, 6, 7, 8, 9].map(T));
    expect(stepProblem(S24, after('J9').r, { kind: 'notHere', team: T(1) })).toBeTruthy();
  });

  it('puts a team that comes late last in line for captain', () => {
    expect(after('H9 J10 J3', { absent: [T(9)] }).v.alliances[7]).toEqual([T(11)]);
  });
});

it('always has a press that leads to the end, with no team on two alliances and none left out', () => {
  let seed = 20261223;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const one = <X,>(a: X[]): X => a[Math.floor(rnd() * a.length)]!;
  for (const size of [2, 3, 4]) {
    for (const count of [2, 3, 4, 5, 6, 7, 8]) {
      for (let game = 0; game < 25; game += 1) {
        const seeds = seedsOf(count * size - 1 + Math.floor(rnd() * 8));
        const r = run({ size, count, skippedCaptains: game % 2 === 0, down: [game % 5 !== 0, game % 3 === 0, true], absent: game % 4 === 0 && seeds.length > count + 1 ? [one(seeds)] : [] });
        let v = runView(seeds, r);
        for (let i = 0; !v.done; i += 1) {
          expect(i).toBeLessThan(300);
          const free = seeds.filter((t) => inviteProblem(seeds, r, t) === null);
          expect(free.length).toBe(v.left);
          const kind = one(['join', 'join', 'no', 'notHere', 'forward'] as const);
          const step: SelectionStep = kind === 'forward' || free.length === 0 ? forwardStep(v)! : { kind, team: one(free) };
          expect(stepProblem(seeds, r, step)).toBeNull();
          r.steps = [...r.steps, step];
          v = runView(seeds, r);
          const on = v.alliances.flat();
          expect(new Set(on).size).toBe(on.length);
        }
        if (v.alliances.some((a) => a.length < size)) expect(v.list.filter((t) => !t.st)).toEqual([]);
      }
    }
  }
});

describe('the clock', () => {
  const s = officialSelection(frc);
  it('waits for START CLOCK, then runs down to 0:00 and stays there', () => {
    const next = nextClock(after('').v, s, AT);
    expect(next).toMatchObject({ mode: 'next', leftMs: 45_000 });
    expect(clockNow(next, Date.parse(AT) + 90_000).mode).toBe('next');
    expect(clockNow({ ...next, mode: 'run' }, Date.parse(AT) + 90_000)).toMatchObject({ mode: 'run', leftMs: 0 });
  });
  it('starts by itself after the wait the desk set', () => {
    const next = nextClock(after('').v, { ...s, autoSec: 10 }, AT);
    expect(clockNow(next, Date.parse(AT) + 4_000)).toMatchObject({ mode: 'next', startsInMs: 6_000 });
    expect(clockNow(next, Date.parse(AT) + 15_000)).toMatchObject({ mode: 'run', leftMs: 40_000 });
  });
  it('has a break between rounds in FRC, no clock for an alliance asked again, and none in FTC', () => {
    expect(nextClock(after('J9 J10 J11 J12 J13 J14 J15 J16').v, s, AT)).toMatchObject({ mode: 'break', leftMs: 120_000 });
    expect(nextClock(after('J9 J10 J11 S J12').v, s, AT).mode).toBe('ask');
    expect(nextClock(after('', { size: 2 }).v, officialSelection(ftc), AT).mode).toBe('off');
  });
});

describe('settings', () => {
  it('takes only values that fit, and locks the alliance part once selection started', () => {
    expect(settingsChange({ size: 4 }, frc, false)).toEqual({ ok: true, set: { size: 4 } });
    expect(settingsChange({ size: 5 }, frc, false).ok).toBe(false);
    expect(settingsChange({ count: 9 }, frc, false).ok).toBe(false);
    expect(settingsChange({ skippedCaptains: true }, frc, true).ok).toBe(false);
    expect(settingsChange({ pickSec: [30, 60, 60] }, frc, true).ok).toBe(true);
    expect(settingsChange({}, frc, false).ok).toBe(false);
  });
});

describe('alliances of 4', () => {
  it('keeps all four on the alliance while three play, and names the one that sits out', () => {
    const s: OpenArenaState = initialState();
    const seeds = seedsOf(8);
    const p = emptyPlayoffs();
    p.selection = { ...p.selection, status: 'final', allianceCount: 2, picksPerAlliance: 3, seedOrder: seeds, run: run({ size: 4, count: 2, steps: steps('J3 J4 J5 J6 J7 J8', seeds) }) };
    s.playoffs = p;
    const a = selectionView(p)!.alliances[0]!;
    expect(a.members).toEqual([seeds[0], seeds[2], seeds[5], seeds[6]]);
    expect(a.lineup).toHaveLength(3);
    p.lineups = { 1: [seeds[6]!, seeds[0]!, seeds[2]!] };
    p.bracket.matchSeries = { p1m1: { seriesId: 'M1', red: 1, blue: 2 } };
    s.matches.byKey.p1m1 = { match: { matchKey: 'p1m1', sides: [{ id: 'red', teams: p.lineups[1]! }, { id: 'blue', teams: selectionView(p)!.alliances[1]!.lineup }] } } as never;
    expect(sitsOutOf(s, 'p1m1').red).toEqual([seeds[5]]);
    expect(sitsOutOf(s, 'p1m1').blue).toHaveLength(1);
  });
});

describe('brackets with byes', () => {
  const playAll = (pack: typeof frc, count: number, wins: (red: number, blue: number) => number) => {
    const format = selectionPack(pack, { size: 3 }).playoffFormats.find((f) => f.alliances === count)!;
    const s = initialState();
    s.playoffs.selection = { ...s.playoffs.selection, status: 'final', allianceCount: count };
    s.playoffs.bracket = { ...s.playoffs.bracket, published: true, format, dqLosesForAlliance: true };
    const played: Array<[number, number]> = [];
    for (let i = 0; i < 60; i += 1) {
      const writes = playoffWrites(s);
      if (writes.length === 0) break;
      for (const w of writes) {
        if (w.kind === 'advance') s.playoffs.bracket.advanced.push({ eventId: 'e', seriesId: w.seriesId, winner: w.winner, loser: w.loser, matchKey: w.matchKey });
        if (w.kind !== 'schedule') continue;
        played.push([w.red, w.blue]);
        const red = wins(w.red, w.blue) === w.red;
        const side = (id: string, won: boolean) => ({ id, teams: [], score: won ? 9 : 1, aggregates: {}, rankingPoints: {}, disqualified: [] });
        s.matches.byKey[w.matchKey] = { match: { matchKey: w.matchKey, level: w.level, set: w.set, number: w.number, sides: [] }, state: 'posted' } as never;
        s.matches.order.push(w.matchKey);
        s.playoffs.bracket.matchSeries[w.matchKey] = { seriesId: w.seriesId, red: w.red, blue: w.blue };
        s.scoring.results[w.matchKey] = { matchKey: w.matchKey, sides: [side('red', red), side('blue', !red)], result: { winner: red ? 'red' : 'blue', tie: false } } as never;
      }
    }
    return { view: bracketView(s)!, played, names: Object.values(s.matches.byKey).map((r) => matchName(r.match)) };
  };

  it.each([3, 5, 6, 7])('plays %i alliances to a champion, best seeds first, each out after two losses', (count) => {
    for (const pack of [frc, ftc]) {
      const best = playAll(pack, count, Math.min);
      expect(best.view.champion).toBe(1);
      expect(best.view.finalist).toBe(2);
      expect(best.view.places.map((p) => p.alliance).sort()).toEqual(Array.from({ length: count }, (_, i) => i + 1));
      expect(new Set(best.names).size).toBe(best.names.length);
      expect(best.names[0]).toBe('Playoff match 1');
      const worst = playAll(pack, count, Math.max);
      expect(worst.view.champion).toBe(count);
      for (let a = 1; a <= count; a += 1) expect(worst.played.filter((m) => m.includes(a)).length).toBeGreaterThanOrEqual(2);
    }
  });

  it('gives alliance 1 the bye and keeps the packs own brackets', () => {
    const format = (n: number) => selectionPack(frc, { size: 3 }).playoffFormats.find((f) => f.alliances === n)!;
    expect(format(7).matches[0]).toMatchObject({ label: 'Match 1', red: { seed: 4 }, blue: { seed: 5 } });
    expect(format(3).matches[0]).toMatchObject({ red: { seed: 2 }, blue: { seed: 3 } });
    expect(format(8)).toEqual(frc.playoffFormats.find((f) => f.alliances === 8));
    expect(format(5).label).toBe('Five alliances, double elimination');
    expect([24, 21, 18, 12, 40].map((n) => officialAllianceCount(frc, n))).toEqual([7, 6, 5, 3, 8]);
  });
});
