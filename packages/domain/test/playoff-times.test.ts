/** The start times of whole brackets, played through on a clock: FRC and FTC, one and two fields, late starts and ties. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { matchLengthSec, type SeasonPack } from '@openarena/schemas';
import { initialState, newPlayoffStart, placeBracketMatch, playoffBreaks, playoffStarts, playoffWrites, seriesShort, type MatchResult, type OpenArenaState, type PlayoffPace } from '../src/index.js';

const loadPack = (id: string) => JSON.parse(readFileSync(new URL(`../../schemas/data/packs/${id}.json`, import.meta.url), 'utf8')) as SeasonPack;
const T0 = Date.parse('2027-02-06T21:00:20.000Z');
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

function paceOf(pack: SeasonPack, formatId?: string): PlayoffPace {
  const matchSec = matchLengthSec(pack);
  return { cycleMs: Math.max(matchSec + pack.fieldResetSec, 300) * 1000, matchMs: matchSec * 1000, resetMs: pack.fieldResetSec * 1000, restMs: (pack.schedule.playoffMinTurnaroundMin ?? pack.schedule.minTurnaroundMin) * MIN, breaksMs: playoffBreaks(pack.playoffFormats, formatId) };
}

interface Run {
  /** Matches in the order they were played, such as "M1". */
  played: string[];
  /** The waiting matches after each step, as the screens list them. */
  lists: string[][];
}

/** Plays a bracket in list order. `late` is how long each match starts after its time, and `tie` the matches that tie once. */
function run(pack: SeasonPack, formatId: string, o: { fields?: number; late?: (n: number) => number; tie?: string[]; winner?: (n: number) => 'red' | 'blue' } = {}): Run {
  const format = pack.playoffFormats.find((f) => f.id === formatId)!;
  const pace = paceOf(pack, formatId);
  const s: OpenArenaState = initialState();
  s.playoffs.bracket = { ...s.playoffs.bracket, published: true, format, fieldId: '1', dqLosesForAlliance: true };
  let now = T0;
  const series = s.playoffs.bracket.matchSeries;
  const short = (k: string) => seriesShort(format, series[k]!.seriesId) + (s.matches.byKey[k]!.match.number > 1 ? ' replay' : '');
  const waiting = () => s.matches.order.filter((k) => s.matches.byKey[k]!.state === 'scheduled');
  const starts = (k: string) => Date.parse(s.matches.byKey[k]!.match.scheduledStart);
  const retime = () => {
    for (const [k, at] of Object.entries(playoffStarts(s, pace, now))) {
      expect(at, `${short(k)} never moves earlier`).toBeGreaterThanOrEqual(starts(k));
      s.matches.byKey[k]!.match.scheduledStart = iso(at);
    }
    // Asking again changes nothing.
    for (const [k, at] of Object.entries(playoffStarts(s, pace, now))) expect(at).toBe(starts(k));
  };
  const follow = () => {
    for (const w of playoffWrites(s)) {
      if (w.kind === 'advance') s.playoffs.bracket.advanced.push({ eventId: w.seriesId, seriesId: w.seriesId, winner: w.winner, loser: w.loser, matchKey: w.matchKey });
      if (w.kind !== 'schedule') continue;
      const fieldId = String((w.set % (o.fields ?? 1)) + 1);
      const match = { matchKey: w.matchKey, level: w.level, set: w.set, number: w.number, fieldId, scheduledStart: iso(newPlayoffStart(s, pace, now, w, fieldId)), sides: [] };
      s.matches.order = placeBracketMatch(s.matches.order, s.matches.byKey, match, format);
      s.matches.byKey[w.matchKey] = { match, state: 'scheduled', isReplay: false, period: null, startedAt: null };
      series[w.matchKey] = { seriesId: w.seriesId, red: w.red, blue: w.blue };
    }
    retime();
  };
  const check = () => {
    const field = new Map<string, number>();
    const alliance = new Map<number, number>();
    for (const r of Object.values(s.matches.byKey)) {
      if (!r.startedAt) continue;
      field.set(r.match.fieldId, Math.max(field.get(r.match.fieldId) ?? 0, Date.parse(r.startedAt)));
      for (const a of [series[r.match.matchKey]!.red, series[r.match.matchKey]!.blue]) alliance.set(a, Math.max(alliance.get(a) ?? 0, Date.parse(r.startedAt)));
    }
    for (const k of waiting()) {
      const { fieldId } = s.matches.byKey[k]!.match;
      expect(starts(k) - (field.get(fieldId) ?? 0), `${short(k)} follows a full cycle`).toBeGreaterThanOrEqual(pace.cycleMs);
      field.set(fieldId, starts(k));
      for (const a of [series[k]!.red, series[k]!.blue]) {
        expect(starts(k) - (alliance.get(a) ?? 0), `alliance ${a} rests before ${short(k)}`).toBeGreaterThanOrEqual(pace.matchMs + pace.restMs);
        alliance.set(a, starts(k));
      }
      const r = s.matches.byKey[k]!;
      const pause = format.matches.find((x) => x.id === series[k]!.seriesId)!.breakBeforeMin;
      if (pause && r.match.number === 1) {
        const over = Object.values(s.scoring.results).map((x) => Date.parse(x.committedAt));
        expect(starts(k) - Math.max(...over), `the break before ${short(k)}`).toBeGreaterThanOrEqual(pause * MIN);
      }
    }
  };
  const out: Run = { played: [], lists: [] };
  follow();
  for (let n = 0; waiting().length > 0; n += 1) {
    expect(n).toBeLessThan(40);
    check();
    out.lists.push(waiting().map(short));
    const k = waiting()[0]!;
    const r = s.matches.byKey[k]!;
    now = Math.max(now, starts(k) + (o.late?.(n) ?? 0));
    r.startedAt = iso(now);
    r.state = 'running';
    out.played.push(short(k));
    retime();
    check();
    now += pace.matchMs + 40_000;
    const winner = (o.tie ?? []).includes(short(k)) ? null : (o.winner?.(n) ?? 'red');
    s.scoring.results[k] = { matchKey: k, sides: [], result: { winner, tie: winner === null }, committedAt: iso(now) } as unknown as MatchResult;
    r.state = 'posted';
    follow();
  }
  return out;
}

const frc = loadPack('frc-2026-rebuilt');
const ftc = loadPack('ftc-2026-27-biobuzz');
const m = (n: number) => Array.from({ length: n }, (_, i) => `M${i + 1}`);

describe('playoff start times', () => {
  it('plays an FRC bracket of eight as M1 to M13, then the finals', () => {
    const r = run(frc, 'double-8');
    expect(r.played.slice(0, 13)).toEqual(m(13));
    expect(r.played.slice(13)).toEqual(['F1', 'F2']);
    // After M4 all four of the next round wait in order, though M5 and M7 were scheduled first.
    expect(r.lists).toContainEqual(['M5', 'M6', 'M7', 'M8']);
  });

  it.each([
    [frc, 'final-2'],
    [frc, 'double-4'],
    [frc, 'double-8'],
    [ftc, 'final-2'],
    [ftc, 'double-4'],
    [ftc, 'double-6'],
    [ftc, 'double-8'],
  ] as const)('keeps the cycle, the rest, and the order on one and two fields: %#', (pack, formatId) => {
    const format = pack.playoffFormats.find((f) => f.id === formatId)!;
    const order = format.matches.map((x) => seriesShort(format, x.id));
    for (const fields of [1, 2]) {
      for (const late of [() => 0, (n: number) => (n % 3) * 4 * MIN]) {
        for (const winner of [() => 'red' as const, (n: number) => (n % 2 ? ('red' as const) : ('blue' as const)), (n: number) => (n % 3 ? ('blue' as const) : ('red' as const))]) {
          const { played } = run(pack, formatId, { fields, late, winner });
          expect(played).toEqual(order.filter((x) => played.includes(x)));
        }
      }
    }
  });

  it("has the breaks of the manuals' brackets in the season data", () => {
    const breaks = (pack: SeasonPack) => Object.fromEntries(pack.playoffFormats.map((f) => [f.id, Object.fromEntries(f.matches.flatMap((x) => (x.breakBeforeMin ? [[x.id, x.breakBeforeMin]] : [])))]));
    // FTC Tables 13-3 to 13-6; FRC Table 10-2 and the district table for four alliances.
    expect(breaks(ftc)).toEqual({ 'final-2': { F1: 15, F2: 15, F3: 15 }, 'double-4': { M3: 15, M5: 15, M6: 15, M7: 15 }, 'double-6': { M9: 15, M10: 15, M11: 15 }, 'double-8': { M13: 15, M14: 15, M15: 15 } });
    expect(breaks(frc)).toEqual({ 'final-2': {}, 'double-4': { M3: 15, M5: 15, F1: 15, F2: 15, F3: 15 }, 'double-8': { M11: 6, M13: 15, M14: 15, M15: 15, M16: 15 } });
  });

  it('gives an FTC final of two alliances its break from the moment the bracket is published, once', () => {
    // T0 is 20 seconds past the minute, and a new time is a whole minute.
    expect(Math.floor(at(ftc, 'final-2', {}, { F1: { planned: null } }).F1!)).toBe(15);
    // A time it has already stays, whenever the times are looked at again.
    expect(at(ftc, 'final-2', {}, { F1: { planned: 15 } }).F1).toBe(15);
    expect(at(ftc, 'final-2', {}, { F1: { planned: -1 } }).F1).toBeLessThan(1);
    expect(at(frc, 'final-2', {}, { F1: { planned: null } }).F1).toBeLessThan(5);
  });

  it('puts a replay after the next match, and holds the ones that wait for it', () => {
    expect(run(ftc, 'double-8', { tie: ['M1', 'M7'] }).played.slice(0, 11)).toEqual(['M1', 'M2', 'M1 replay', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M7 replay', 'M9']);
    expect(run(frc, 'double-4', { tie: ['M5'] }).played.slice(0, 6)).toEqual(['M1', 'M2', 'M3', 'M4', 'M5', 'M5 replay']);
  });

  it.each([
    ['double-4', [2, 2, 1]],
    ['double-6', [2, 2, 2, 2, 1]],
    ['double-8', [4, 4, 2, 2, 1]],
  ] as const)('plays the replay of a tie before the next round starts: %s', (formatId, sizes) => {
    const round = (m: string) => {
      const n = /^M(\d+)/.exec(m)?.[1];
      let end = 0;
      return n ? sizes.findIndex((size) => Number(n) <= (end += size)) : sizes.length;
    };
    for (const pack of [frc, ftc]) {
      if (!pack.playoffFormats.some((f) => f.id === formatId)) continue;
      const matches = m(sizes.reduce((n: number, x) => n + x, 0));
      for (const tie of [...matches.map((x) => [x]), matches]) {
        const { played } = run(pack, formatId, { tie });
        expect(played.map(round), `${tie.join()} tied: ${played.join()}`).toEqual(played.map(round).sort((a, b) => a - b));
        for (const x of tie) expect(played).toContain(`${x} replay`);
      }
    }
  });

  it('counts a match on the field, and leaves another field alone', () => {
    const s = initialState();
    const add = (k: string, fieldId: string, set: number, red: number, blue: number, at: number) => {
      s.matches.byKey[k] = { match: { matchKey: k, level: 'playoff', set, number: 1, fieldId, scheduledStart: iso(at), sides: [] }, state: 'scheduled', isReplay: false, period: null, startedAt: null };
      s.matches.order.push(k);
      s.playoffs.bracket.matchSeries[k] = { seriesId: `M${set}`, red, blue };
    };
    s.matches.byKey.qm9 = { match: { matchKey: 'qm9', level: 'qualification', number: 9, fieldId: '1', scheduledStart: iso(T0), sides: [] }, state: 'running', isReplay: false, period: null, startedAt: iso(T0) };
    add('sf1m1', '1', 1, 1, 4, T0);
    add('sf2m1', '2', 2, 2, 3, T0);
    const at = playoffStarts(s, paceOf(ftc), T0);
    expect(at.sf1m1).toBeGreaterThanOrEqual(T0 + 300_000);
    expect(at.sf2m1).toBe(T0);
  });

  it('is not moved by a correction made long after the match', () => {
    const s = initialState();
    const match = (set: number) => ({ matchKey: `sf${set}m1`, level: 'playoff' as const, set, number: 1, fieldId: '1', scheduledStart: iso(T0 + set * 20 * MIN), sides: [] });
    s.matches.byKey.sf1m1 = { match: match(1), state: 'posted', isReplay: false, period: null, startedAt: iso(T0) };
    s.matches.byKey.sf2m1 = { match: match(2), state: 'scheduled', isReplay: false, period: null, startedAt: null };
    s.matches.order = ['sf1m1', 'sf2m1'];
    s.playoffs.bracket.matchSeries = { sf1m1: { seriesId: 'M1', red: 1, blue: 2 }, sf2m1: { seriesId: 'M2', red: 1, blue: 2 } };
    s.scoring.results.sf1m1 = { matchKey: 'sf1m1', sides: [], supersedes: 'e1', committedAt: iso(T0 + 39 * MIN) } as unknown as MatchResult;
    expect(playoffStarts(s, paceOf(ftc), T0 + 39 * MIN).sf2m1).toBe(T0 + 40 * MIN);
  });

  /** A bracket at the point where `played` matches have a result, by entry id. Times are minutes after T0; `corrected`: a correction replaced the result. */
  const at = (pack: SeasonPack, formatId: string, played: Record<string, { start: number; post: number; corrected?: number }>, waiting: Record<string, { planned: number | null; started?: number }>) => {
    const s = initialState();
    const format = pack.playoffFormats.find((f) => f.id === formatId)!;
    s.playoffs.bracket = { ...s.playoffs.bracket, published: true, format, fieldId: '1' };
    const add = (id: string, state: 'posted' | 'scheduled' | 'replayPending', planned: number | null, started: number | null, n: number) => {
      const matchKey = id;
      const final = id.startsWith('F') || !/^M(\d+)$/.test(seriesShort(format, id));
      const set = Number(/\d+$/.exec(seriesShort(format, id))![0]);
      s.matches.byKey[matchKey] = { match: { matchKey, level: final ? 'final' : 'playoff', set, number: 1, fieldId: '1', scheduledStart: planned === null ? '' : iso(T0 + planned * MIN), sides: [] }, state, isReplay: false, period: null, startedAt: started === null ? null : iso(T0 + started * MIN) };
      s.matches.order.push(matchKey);
      s.playoffs.bracket.matchSeries[matchKey] = { seriesId: id, red: n * 2 + 1, blue: n * 2 + 2 };
    };
    let n = 0;
    for (const [id, p] of Object.entries(played)) {
      add(id, 'posted', p.start, p.start, (n += 1));
      s.matches.byKey[id]!.postedAt = iso(T0 + p.post * MIN);
      s.scoring.results[id] = { matchKey: id, sides: [], committedAt: iso(T0 + (p.corrected ?? p.post - 1) * MIN), ...(p.corrected ? { supersedes: 'e1' } : {}) } as unknown as MatchResult;
    }
    for (const [id, w] of Object.entries(waiting)) add(id, w.started === undefined ? 'scheduled' : 'replayPending', w.planned, w.started ?? null, (n += 1));
    const now = Math.max(...(Object.keys(played).length ? [] : [0]), ...Object.values(played).map((p) => p.corrected ?? p.post));
    return Object.fromEntries(Object.entries(playoffStarts(s, paceOf(pack, formatId), T0 + now * MIN)).map(([k, ms]) => [k, (ms - T0) / MIN]));
  };

  it('counts a break from the post also when the result was corrected after it', () => {
    // FTC 13.7.2: a break begins once the results are posted. The post is at 10, so the final is at 25 or later.
    expect(at(ftc, 'double-4', { M6: { start: 0, post: 10, corrected: 11 } }, { M7: { planned: 0 } }).M7).toBeGreaterThanOrEqual(25);
    expect(at(frc, 'double-4', { F1: { start: -30, post: -20 }, F2: { start: 0, post: 10, corrected: 11 } }, { F3: { planned: 0 } }).F3).toBeGreaterThanOrEqual(25);
  });

  it('gives a break once, also when the second match of the round is played first', () => {
    const before = { M1: { start: -20, post: -15 }, M2: { start: -10, post: -5 } };
    // M3 waited, or was stopped and waits for its replay, and M4 was played: the break before the round is over.
    expect(at(ftc, 'double-4', { ...before, M4: { start: 15, post: 19 } }, { M3: { planned: 10 } }).M3).toBeLessThan(25);
    expect(at(ftc, 'double-4', { ...before, M4: { start: 15, post: 19 } }, { M3: { planned: 10, started: 10 } }).M3).toBeLessThan(25);
    expect(at(frc, 'double-8', { M10: { start: 0, post: 5 }, M12: { start: 12, post: 16 } }, { M11: { planned: 11 } }).M11).toBeLessThan(20);
    // The break before the round itself stays.
    expect(at(ftc, 'double-4', before, { M3: { planned: 0 } }).M3).toBeGreaterThanOrEqual(10);
  });

  it('gives a final that a second correction brings back the time it had', () => {
    const told = at(ftc, 'double-4', { M6: { start: 0, post: 10 } }, { M7: { planned: null } });
    expect(at(ftc, 'double-4', { M6: { start: 0, post: 10, corrected: 12 } }, { M7: { planned: null } })).toEqual(told);
  });
});

describe('a changed break or rest', () => {
  /** M1 of a small bracket is over, and M2 waits for its time. */
  const waiting = (pace: PlayoffPace, planned: string, now: number) => {
    const s: OpenArenaState = initialState();
    const format = ftc.playoffFormats.find((f) => f.id === 'final-2')!;
    s.playoffs.bracket = { ...s.playoffs.bracket, published: true, format, fieldId: '1', dqLosesForAlliance: true, matchSeries: { f1m1: { seriesId: 'F1', red: 1, blue: 2 }, f2m1: { seriesId: 'F2', red: 1, blue: 2 } } };
    s.matches.order = ['f1m1', 'f2m1'];
    s.matches.byKey.f1m1 = { match: { matchKey: 'f1m1', level: 'final', set: 1, number: 1, fieldId: '1', scheduledStart: iso(now), sides: [] }, state: 'posted', isReplay: false, period: null, startedAt: iso(now), postedAt: iso(now + 5 * MIN) } as never;
    s.scoring.results.f1m1 = { matchKey: 'f1m1', sides: [], result: { winner: 'red', tie: false }, committedAt: iso(now + 5 * MIN) } as unknown as MatchResult;
    s.matches.byKey.f2m1 = { match: { matchKey: 'f2m1', level: 'final', set: 2, number: 1, fieldId: '1', scheduledStart: planned, sides: [] }, state: 'scheduled', isReplay: false, period: null, startedAt: null };
    return (next: PlayoffPace, at: number, was?: PlayoffPace) => (playoffStarts(s, next, at, was).f2m1! - now) / MIN;
  };
  const base = paceOf(ftc, 'final-2');
  const start = Date.parse('2027-02-06T18:00:00.000Z');
  const min = (n: number) => iso(start + n * MIN);
  const pause = (n: number): PlayoffPace => ({ ...base, breaksMs: { ...base.breaksMs, F2: n * MIN } });

  it('moves the waiting match later, and earlier only when the desk changed it', () => {
    const at = waiting(base, min(20), start);
    const now = start + 5 * MIN;
    expect(at(base, now)).toBe(20);
    expect(at(pause(40), now, base)).toBe(45);
    expect(at(pause(1), now)).toBe(20);
    // The rest of 8 minutes is what is left to wait for.
    expect(at(pause(1), now, base)).toBe(13);
    expect(at({ ...pause(1), restMs: 0 }, now, base)).toBe((now + base.resetMs - start) / MIN);
  });

  it('keeps a time that something else set, less what the change frees', () => {
    // Planned for 60 minutes, 40 after the break would end: 5 minutes less break is 5 minutes earlier.
    expect(waiting(base, min(60), start)(pause(10), start + 5 * MIN, base)).toBe(55);
    expect(waiting(base, min(60), start)(base, start + 5 * MIN, base)).toBe(60);
  });
});
