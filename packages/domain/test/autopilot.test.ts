/** The autopilot over made-up days: which part of the day it is, what a screen gets, and that nothing comes back before its rest. */
import { describe, expect, it } from 'vitest';
import { BASE_MS, aboutTime, autoMain, autoSide, autoSkip, dayPart, firstView, type AboutState, type AutoFacts, type AutoNow, type AutoScreen, type CrowdId } from '../src/index.js';

const MIN = 60_000;
const T = Date.parse('2027-03-13T17:00:00Z');
const DAY = { from: T - 9 * 60 * MIN, to: T + 15 * 60 * MIN };
const facts = (more: Partial<AutoFacts> = {}): AutoFacts => ({
  day: DAY, break: null, playing: false, planned: true, willPlan: true, started: true, next: { key: 'm5', given: T + 7 * MIN, expected: T + 7 * MIN, back: null, loaded: false },
  allPosted: false, selection: { planned: true, today: true, opened: false, at: null }, bracket: false, champion: false, today: { what: 'match', at: T }, later: null, begun: true, left: true, results: 4, ...more,
});
const READY: AutoNow['ready'] = { upNext: 14, rankings: 45, breakClock: 0, thanks: 12, bestOfDay: 15, teamsNext: 30 };
const at = (now: number, more: Partial<AutoNow> = {}): AutoNow => ({ now, ready: READY, start: T - 60 * MIN, busy: false, quiet: false, leadMs: 90_000, starts: 3, ...more });

describe('the part of the day', () => {
  const lunch = { from: T - MIN, to: T + 40 * MIN };
  const done = { next: null, allPosted: true, left: false };
  it.each<[string, Partial<AutoFacts>, string]>([
    ['a break', { break: lunch }, 'break'],
    ['a break that waits for the last result', { break: lunch, playing: true }, 'between'],
    ['a practice day', { planned: false, willPlan: false, next: null, started: false }, 'noSchedule'],
    ['a schedule that is published late', { planned: false, next: null, started: false }, 'beforeFirst'],
    ['before the first match, also when it is late', { started: false, next: { key: 'a', given: T - 9 * MIN, expected: T - 9 * MIN, back: null, loaded: false } }, 'beforeFirst'],
    ['selection today', done, 'beforeSelection'],
    ['selection tomorrow, in the evening', { ...done, selection: { planned: true, today: false, opened: false, at: null }, later: { what: 'selection', at: DAY.to + 9 * 60 * MIN } }, 'dayEnd'],
    ['selection in the morning of the second day', { ...done, begun: false, left: true, today: { what: 'selection', at: T } }, 'beforeSelection'],
    ['matches tomorrow', { left: false, later: { what: 'match', at: DAY.to + 9 * 60 * MIN } }, 'dayEnd'],
    ['a later morning', { begun: false }, 'morning'],
    ['the champion', { bracket: true, champion: true, ...done, selection: { planned: true, today: true, opened: true, at: null } }, 'over'],
    ['the last match with no playoffs planned', { ...done, selection: { planned: false, today: false, opened: false, at: null } }, 'over'],
    ['late with nothing loaded', { next: { key: 'a', given: T - 9 * MIN, expected: T - MIN, back: null, loaded: false } }, 'late'],
    ['late with the match loaded', { next: { key: 'a', given: T - 9 * MIN, expected: T - MIN, back: null, loaded: true } }, 'between'],
    ['the bracket', { bracket: true }, 'playoffs'],
    ['a long gap', { next: { key: 'a', given: T + 30 * MIN, expected: T + 30 * MIN, back: null, loaded: false } }, 'longGap'],
  ])('%s', (_name, more, part) => expect(dayPart(facts(more), T)).toBe(part));
});

/** Every second of a while, with what was up. */
function play(from: number, sec: number, of: (now: number) => { f: AutoFacts; s?: Partial<AutoNow> }, pick = autoMain) {
  let was: AutoScreen | null = null;
  return Array.from({ length: sec }, (_, i) => {
    const now = from + i * 1000;
    const { f, s } = of(now);
    was = pick(was, f, at(now, s));
    return { now, ...was };
  });
}
/** Each item once, with its start and end. */
const items = (seen: ReturnType<typeof play>) => seen.filter((x, i) => x.item && x.item.n !== seen[i - 1]?.item?.n).map((x) => x.item!);

describe('turns', () => {
  it('gives the base picture its time between two items, and each item its rest', () => {
    const seen = play(T, 3600, (now) => ({ f: facts({ break: { from: T, to: T + 120 * MIN }, results: Math.floor(now / MIN) }) }));
    const up = items(seen);
    expect(new Set(up.map((x) => x.id))).toEqual(new Set(['rankings', 'thanks', 'bestOfDay']));
    const rest: Partial<Record<CrowdId, number>> = { rankings: 180_000, thanks: 600_000, bestOfDay: 900_000 };
    up.forEach((x, i) => {
      expect(x.from - (up[i - 1]?.until ?? T)).toBeGreaterThanOrEqual(BASE_MS);
      const before = up.slice(0, i).filter((b) => b.id === x.id).at(-1);
      if (before) expect(x.from - before.until, x.id).toBeGreaterThanOrEqual(rest[x.id]!);
    });
    expect(seen.every((x) => x.base === 'breakClock')).toBe(true);
  });

  it('shows Up next at least once a minute beside the bracket, and in the last 5 minutes of a break only that', () => {
    const f = facts({ bracket: true, next: { key: 'm9', given: T + 60 * MIN, expected: T + 60 * MIN, back: null, loaded: false } });
    const up = items(play(T, 1200, () => ({ f })));
    expect(up.every((x) => x.id === 'upNext')).toBe(true);
    up.slice(1).forEach((x, i) => expect(x.from - up[i]!.from).toBeLessThanOrEqual(61_000));
    const last = items(play(T, 299, () => ({ f: facts({ break: { from: T - 60 * MIN, to: T + 5 * MIN } }) })));
    expect(last.length).toBeGreaterThan(2);
    expect(last.every((x) => x.id === 'upNext')).toBe(true);
  });

  it('shows the rankings between matches only after a new result', () => {
    const seen = play(T, 1800, (now) => ({ f: facts({ results: now < T + 15 * MIN ? 4 : 5 }), s: { ready: { upNext: 14, rankings: 45 } } }));
    expect(items(seen).map((x) => x.id)).toEqual(['rankings', 'rankings']);
    expect(items(seen)[1]!.from).toBeGreaterThanOrEqual(T + 15 * MIN);
  });

  it('starts no page that a loaded match would cut, and any page with none loaded', () => {
    const loaded = (min: number, is: boolean) => facts({ next: { key: 'a', given: T, expected: T + min * MIN, back: null, loaded: is } });
    // 45 seconds and 10 to spare, before the 1:30 of the lead time.
    const only = { ready: { upNext: 14, rankings: 45 } };
    expect(items(play(T, 160, () => ({ f: loaded(2.6, true), s: only })))).toHaveLength(0);
    expect(items(play(T, 40, () => ({ f: loaded(2.8, true), s: only })))).toHaveLength(1);
    expect(items(play(T, 40, () => ({ f: loaded(-3, false), s: only })))).toHaveLength(1);
  });

  it('leaves at once when something needs the screen, and the base picture has its time again after it', () => {
    const seen = play(T, 200, (now) => ({ f: facts(), s: { busy: now >= T + 20_000 && now < T + 60_000 } }));
    expect(seen[19]!.item).not.toBeNull();
    expect(seen.slice(20, 74).every((x) => x.item === null)).toBe(true);
    expect(seen[74]!.item).not.toBeNull();
  });

  it('has only the base picture and the rankings while it is quiet', () => {
    const f = facts({ break: { from: T, to: T + 60 * MIN } });
    const up = items(play(T, 1800, () => ({ f, s: { quiet: true } })));
    expect(new Set(up.map((x) => x.id))).toEqual(new Set(['rankings']));
    expect(items(play(T, 1800, () => ({ f: facts({ bracket: true, next: { key: 'm9', given: T + 60 * MIN, expected: T + 60 * MIN, back: null, loaded: false } }), s: { quiet: true } })))).toHaveLength(0);
    // An item that is not of the quiet list goes the moment it gets quiet.
    const was = play(T, 20, () => ({ f, s: { ready: { thanks: 12, breakClock: 0 } } })).at(-1)!;
    expect(was.item?.id).toBe('thanks');
    expect(autoMain(was, f, at(was.now + 1000, { quiet: true })).item).toBeNull();
  });

  it('drops a feature that goes off, and its base picture gives way to Up next', () => {
    const f = facts({ break: { from: T, to: T + 60 * MIN } });
    expect(autoMain(null, f, at(T, { ready: { upNext: 14 } })).base).toBe('upNext');
    expect(autoMain(null, f, at(T, { ready: {} })).base).toBe('event');
    const was = play(T, 20, () => ({ f, s: { ready: { thanks: 12, breakClock: 0 } } })).at(-1)!;
    expect(autoMain(was, f, at(was.now + 1000, { ready: { breakClock: 0 } })).item).toBeNull();
  });

  it('says what comes next and when, and SKIP takes that turn away', () => {
    const f = facts({ break: { from: T, to: T + 60 * MIN } });
    const s = autoMain(null, f, at(T));
    expect(s.then).toMatchObject({ at: T + BASE_MS });
    const skipped = autoMain(autoSkip(s, T), f, at(T + 1000));
    expect(skipped.then!.id).not.toBe(s.then!.id);
    const up = play(T, 16, () => ({ f })).at(-1)!;
    expect(up.item).not.toBeNull();
    expect(autoSkip(up, up.now).item).toBeNull();
  });

  it('rests everything after a start, so nothing comes twice over a restart', () => {
    const f = facts({ break: { from: T, to: T + 60 * MIN } });
    expect(items(play(T, 170, () => ({ f, s: { start: T } })))).toHaveLength(0);
  });

  it('has the same room late at a steady pace as on time', () => {
    const run = (lateMin: number) => items(play(T, 420, (now) => ({ f: facts({ results: Math.floor((now - T) / (7 * MIN)), next: { key: 'a', given: T + (7 - lateMin) * MIN, expected: T + 7 * MIN, back: null, loaded: now > T + 3 * MIN } }) }))).map((x) => [x.id, x.from]);
    expect(run(25)).toEqual(run(0));
    expect(run(0).length).toBeGreaterThan(0);
  });
});

describe('side screens', () => {
  it('turn quiet pages all day, and leave Best of the day out while a match is played', () => {
    const seen = play(T, 3600, (now) => ({ f: facts({ playing: Math.floor(now / MIN) % 7 < 4 }) }), autoSide);
    expect(new Set(items(seen).map((x) => x.id))).toEqual(new Set(['teamsNext', 'thanks', 'bestOfDay']));
    expect(seen.some((x) => x.item?.id === 'teamsNext' && Math.floor(x.now / MIN) % 7 < 4)).toBe(true);
    expect(seen.some((x) => x.item?.id === 'bestOfDay' && Math.floor(x.now / MIN) % 7 < 4)).toBe(false);
  });

  it('have the first thing of a later day as their base, with the board in turn', () => {
    const f = facts({ left: false, later: { what: 'match', at: DAY.to + 9 * 60 * MIN } });
    const seen = play(T, 300, () => ({ f }), autoSide);
    expect(seen[0]!.base).toBe('first');
    expect(items(seen).some((x) => x.id === 'upNext')).toBe(true);
  });
});

describe('the time of a late match', () => {
  const next = (more: object = {}) => ({ key: 'a', given: T, expected: T, back: null, loaded: false, ...more });
  const run = (min: number, of: (now: number) => AutoFacts['next']) => {
    let was: AboutState | null = null;
    return Array.from({ length: min * 60 }, (_, i) => {
      const now = T - MIN + i * 1000;
      was = aboutTime(was, of(now), now);
      if (was?.at != null) expect(was.at).toBeGreaterThanOrEqual(now);
      return was === null ? 'given' : was.at === null ? 'later' : (was.at - T) / MIN;
    }).filter((x, i, all) => x !== all[i - 1]);
  };
  it('is the given one, then ABOUT, moves twice at most, and then says that times will follow', () => {
    expect(run(40, () => next())).toEqual(['given', 5, 10, 15, 'later']);
  });
  it('starts again when the match is loaded, or the desk gives a time', () => {
    expect(run(40, (now) => next({ loaded: now > T + 20 * MIN }))).toEqual(['given', 5, 10, 15, 'later', 'given']);
    expect(run(26, (now) => (now > T + 20 * MIN ? next({ expected: T + 33 * MIN, back: T + 33 * MIN }) : next()))).toEqual(['given', 5, 10, 15, 'later', 35]);
  });
  it('says ABOUT from 5 minutes late', () => {
    expect(aboutTime(null, next({ expected: T + 4 * MIN }), T - MIN)).toBeNull();
    expect(aboutTime(null, next({ expected: T + 6 * MIN }), T - MIN)!.at).toBe(T + 10 * MIN);
  });
  it('stands in the picture of the first thing of the day', () => {
    const f = facts({ later: { what: 'selection', at: DAY.to + 9 * 60 * MIN } });
    expect(firstView('morning', f, null)).toEqual({ what: 'match', day: 'today', at: T, about: false });
    expect(firstView('morning', f, { key: 'a', at: T + 5 * MIN })).toMatchObject({ at: T + 5 * MIN, about: true });
    expect(firstView('morning', f, { key: 'a', at: null })).toEqual({ what: 'match', day: '', at: null, about: false });
    expect(firstView('dayEnd', f, null)).toMatchObject({ what: 'selection', day: 'tomorrow' });
    expect(firstView('beforeFirst', facts({ planned: false, today: null }), null)).toMatchObject({ what: 'none', at: null });
  });
});
