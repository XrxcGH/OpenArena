/** What the crowd features put on a screen: turns with a rest, the beat of the core, and every team's next match. */
import { changeCrowd, crowdView, startingCrowd } from '@openarena/domain';
import { describe, expect, it } from 'vitest';
import { crowdOn } from '../shared/screen-order.js';
import { publicTimes } from '../shared/next-rows.js';
import { loadsAgain } from '../shared/surface.js';
import { TEAMS_PAGE, bestView, crowdTurn, firstWords, teamPages, thanksCard, withCrowd, withoutItem } from '../shared/crowd.js';
import type { MatchRecord, PublicState } from '../shared/model.js';
import { AGAIN_MS, teller } from '../shared/teller.js';
import { Rotator } from '../shared/views.js';
import { lateTag, pitStrip } from '../pit/pit-view.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const MIN = 60_000;
const view = (saved: unknown = startingCrowd('offSeason')) => crowdView(saved, { teams: 8, ranked: 8 });
const world = (records: MatchRecord[], saved?: unknown, patch: Partial<PublicState> = {}) => stateWith(records, { screens: { resultSec: 30, leadSec: null, results: [], again: [], crowd: view(saved) }, ...patch });
const live = { item: null, match: null, running: null, off: [] as string[] };

describe('turns with a length and a rest', () => {
  const own = { slow: { ms: 3000, rest: 10_000 } };
  it('skips a panel until it has rested', () => {
    const r = new Rotator(1000);
    const at = (t: number) => r.current(['a', 'slow', 'b'], t, own);
    expect([0, 1000, 3999, 4000, 5000, 6000, 7000].map(at)).toEqual(['a', 'slow', 'slow', 'b', 'a', 'b', 'a']);
    // Rested since 14000.
    expect([13_000, 14_000, 15_000].map(at)).toEqual(['b', 'a', 'slow']);
  });

  it('goes on with the longest waiting one when nothing has rested', () => {
    const r = new Rotator(1000);
    expect([0, 3000, 6000].map((t) => r.current(['slow'], t, own))).toEqual(['slow', 'slow', 'slow']);
  });

  it('has the lengths of the plan', () => {
    const s = world([]);
    expect(crowdTurn(s, 'rankings')).toEqual({ ms: 14_000, rest: 180_000 });
    expect(crowdTurn(s, 'teamsNext', 2)).toEqual({ ms: 30_000, rest: 120_000 });
    expect(crowdTurn(s, 'thanks')).toEqual({ ms: 12_000, rest: 600_000 });
  });
});

describe('what the desk chose, with each beat', () => {
  const item = { id: 'thanks', n: 1, starts: 0, from: T0, until: T0 + 12_000 };
  it('turns a feature off until the state is loaded again', () => {
    const s = withCrowd(world([]), { ...live, off: ['thanks'] });
    expect(crowdOn(s, 'thanks')).toBe(false);
    // Saved now: the beat no longer says so, and the old state must not bring it back.
    expect(crowdOn(withCrowd(s, live), 'thanks')).toBe(false);
  });

  it('puts an item on, and a screen that lost the core lets go of it', () => {
    const s = withCrowd(world([]), { ...live, item });
    expect(s.screens!.crowd!.item).toEqual(item);
    expect(withoutItem(s).screens!.crowd!.item).toBeNull();
    // A core from before the crowd features sends none of this.
    const old = stateWith([]);
    expect(withCrowd(old, { ...live, item })).toBe(old);
  });
});

describe('the autopilot on a screen', () => {
  const show = { part: 'between', base: 'upNext', since: T0, item: { id: 'thanks', n: 1, starts: 0, from: T0, until: T0 + 12_000 } };
  const auto = (more: object = {}) => ({ main: { '': show }, side: { ...show, base: 'board' }, time: null, first: { what: 'match', day: 'tomorrow', at: T0 + 24 * 60 * MIN, about: false }, selectionAt: null, ...more });
  it('keeps its base picture when the core is lost, and is gone when it is switched off', () => {
    const s = withCrowd(world([]), { ...live, auto: auto() });
    const lost = withoutItem(s).screens!.crowd!.auto!;
    expect([lost.main['']!.item, lost.side.item, lost.main['']!.base]).toEqual([null, null, 'upNext']);
    expect(withCrowd(s, live).screens!.crowd!.auto).toBeUndefined();
  });

  it('gives the next match the time that the core counted, or none', () => {
    const records = [record(1, 'scheduled', ['99901'], ['99902']), record(2, 'scheduled', ['99903'], ['99904'])];
    const first = (time: object | null) => publicTimes(withCrowd(world(records), { ...live, auto: auto({ time }) as never }), T0 + MIN)[0]!;
    const key = records[0]!.match.matchKey;
    expect(first(null)).toMatchObject({ about: false });
    expect(first({ key, at: T0 + 5 * MIN })).toMatchObject({ shown: T0 + 5 * MIN, about: true });
    expect(first({ key, at: null })).toMatchObject({ shown: null, about: false });
    const second = (at: number | null) => publicTimes(withCrowd(world(records), { ...live, auto: auto({ time: { key, at } }) as never }), T0 + MIN)[1]!;
    expect(second(null)).toMatchObject({ shown: null, about: false });
    expect(second(T0 + 60 * MIN)).toMatchObject({ shown: T0 + 60 * MIN, about: true });
  });

  it('leaves the given time of a match that the late one does not move: on another field, or not yet due', () => {
    const on = (n: number, fieldId: string, at: number) => {
      const r = record(n, 'scheduled', [`999${n}1`], [`999${n}2`]);
      Object.assign(r.match, { fieldId, scheduledStart: iso(at) });
      return r;
    };
    const times = (records: MatchRecord[], at: number | null, nowMs: number, field?: string) => {
      const s = withCrowd(world(records), { ...live, auto: auto({ time: { key: records[0]!.match.matchKey, at } }) as never });
      return publicTimes(s, nowMs, field).map((u) => [u.record.match.number, u.shown, u.about]);
    };
    // Field 1 waits, field 2 is on time.
    const two = [on(1, '1', T0), on(2, '2', T0 + 30 * MIN), on(3, '1', T0 + 7 * MIN)];
    for (const at of [null, T0 + 15 * MIN]) expect(times(two, at, T0 + 12 * MIN, '2')).toEqual([[2, T0 + 30 * MIN, false]]);
    expect(times(two, null, T0 + 12 * MIN, '1')).toEqual([[1, null, false], [3, null, false]]);
    // A screen for all fields says the same, also with the autopilot off.
    expect(times(two, null, T0 + 12 * MIN)).toEqual([[1, null, false], [2, T0 + 30 * MIN, false], [3, null, false]]);
    const near = [on(1, '1', T0), on(2, '2', T0 + 20 * MIN)];
    const all = publicTimes(world(near), T0 + 15 * MIN);
    expect(all.map((u) => [u.record.match.number, u.shown])).toEqual([1, 2].map((n) => [n, publicTimes(world(near), T0 + 15 * MIN, String(n))[0]!.shown]));
    expect(all[1]).toMatchObject({ shown: T0 + 20 * MIN, about: false });
    // One left over from the day before, and this morning on time.
    const next = [on(1, '1', T0 - 17 * 60 * MIN), ...[60, 67, 74].map((m, i) => on(i + 2, '1', T0 + m * MIN))];
    for (const at of [null, T0 + 5 * MIN]) expect(times(next, at, T0).slice(1)).toEqual([[2, T0 + 60 * MIN, false], [3, T0 + 67 * MIN, false], [4, T0 + 74 * MIN, false]]);
    // Those behind their own time have none either.
    expect(times(next, null, T0 + 70 * MIN).slice(1).map((t) => t[1])).toEqual([null, null, null]);
  });

  it('shows the best of today only', () => {
    const day = { from: T0 - 60 * MIN, to: T0 + 60 * MIN };
    const s = world([]);
    s.screens!.crowd!.best = { day, high: { score: 90, playoff: false, sides: [], more: 0 }, climb: null } as never;
    expect(bestView(s, T0)).toMatchObject({ score: '90' });
    expect(bestView(s, day.to)).toBeNull();
  });

  it('has the words of the first thing that comes', () => {
    const words = (first: object | null) => firstWords(withCrowd(world([]), { ...live, ...(first ? { auto: auto({ first }) as never } : {}) }), T0);
    const base = { what: 'match', day: 'tomorrow', at: T0, about: false };
    expect(words(base)).toMatchObject({ words: 'FIRST MATCH TOMORROW', time: expect.stringMatching(/^\d+:\d\d$/) });
    expect(words({ ...base, what: 'selection', day: 'today' }).words).toBe('ALLIANCE SELECTION TODAY');
    expect(words({ ...base, day: '', at: null })).toMatchObject({ words: 'TIMES WILL FOLLOW', time: '' });
    expect(words({ ...base, what: 'none', at: null }).words).toBe('SCHEDULE COMING');
  });
});

describe("every team's next match", () => {
  const red = ['99901', '99902'];
  const blue = ['99903', '99904'];
  it('has one card for each team, by number, with the time the teams were given', () => {
    const s = world([record(1, 'running', red, blue), record(2, 'scheduled', ['99903', '99901'], ['99905', '99906'])], undefined, { teams: { '99906': 'F', '99907': 'G', '99901': 'A' } });
    const [cards] = teamPages(s, T0 - MIN, []);
    expect(cards!.map((c) => c.team)).toEqual(['99901', '99902', '99903', '99904', '99905', '99906', '99907']);
    expect(cards![0]).toMatchObject({ code: 'Q1', side: 'red', time: 'ON THE FIELD', now: true });
    expect(cards![4]).toMatchObject({ code: 'Q2', side: 'blue', about: false, now: false });
    expect(cards![4]!.time).toMatch(/^\d+:\d\d$/);
    expect(cards![6]).toMatchObject({ code: '', time: '' });
  });

  it('says ABOUT only on a late day, and hides the times when the host says so', () => {
    const records = [record(1, 'scheduled', red, blue)];
    expect(teamPages(world(records), T0 - MIN, [])[0]![0]!.about).toBe(false);
    // The word follows the same rule as up next: a time that moved.
    const back = { alerts: { emergency: null, statusCard: { kind: 'technicalDelay', message: '', returnAt: iso(T0 + 30 * MIN) } } };
    expect(teamPages(world(records, undefined, back), T0, [])[0]![0]!.about).toBe(true);
    const hidden = changeCrowd(startingCrowd('offSeason'), { teamTimes: false });
    expect(teamPages(world(records, hidden.ok && hidden.next, back), T0, [])[0]![0]).toMatchObject({ code: 'Q1', time: '', about: false });
  });

  it('has 24 teams a page, and none once the bracket is out or nothing is left', () => {
    const teams = Array.from({ length: 30 }, (_, i) => String(25501 + i));
    const all = world([record(1, 'scheduled', teams.slice(0, 15), teams.slice(15))]);
    expect(teamPages(all, T0, []).map((p) => p.length)).toEqual([TEAMS_PAGE, 6 + 2]);
    expect(teamPages({ ...all, playoffs: { bracket: { champion: null } } } as never, T0, [])).toEqual([]);
    expect(teamPages(world([record(1, 'posted', red, blue)]), T0, [])).toEqual([]);
  });
});

it('shows the card the desk item names, else the next one each turn', () => {
  const s = world([]);
  const cards = s.screens!.crowd!.thanks;
  expect(thanksCard(s, 0, 'host')!.title).toBe('OUR HOST');
  expect([0, 1, 2, 6].map((n) => thanksCard(s, n * 612_000)!.id)).toEqual([cards[0]!.id, cards[1]!.id, cards[2]!.id, cards[0]!.id]);
});

it('hides the minutes behind, and still says that it is late', () => {
  expect(lateTag(12)!.word).toBe('12 MIN LATE');
  expect(lateTag(12, false, false)!.word).toBe('RUNNING LATE');
  expect(lateTag(2, false, false)!.word).toBe('ON TIME');
});

it('says in the pit when a break ends, only where somebody set the switch', () => {
  const s = world([], undefined);
  s.screens!.break = { kind: 'lunch', title: 'Lunch', from: T0, to: T0 + 40 * MIN };
  expect(pitStrip(s, T0 + MIN, { clockText: () => '9:40', breaks: true })).toEqual({ kind: 'card', word: 'LUNCH', message: '', back: 'ENDS AT 9:40' });
  expect(pitStrip(s, T0 + MIN, { clockText: () => '9:40' }).kind).toBe('none');
});

describe('what a screen tells the core', () => {
  it('goes out at once on a change, and again every few seconds while nothing changes', () => {
    let now = 0;
    const sent: unknown[] = [];
    const tell = teller((m) => sent.push(m), () => now);
    const drawn = { what: 'thanks', turn: 'thanks', from: 5 };
    tell(drawn);
    now = AGAIN_MS - 1;
    tell(drawn);
    expect(sent).toEqual([{ t: 'shows', ...drawn }]);
    tell({ what: 'loaded' });
    expect(sent).toHaveLength(2);
    now += AGAIN_MS;
    tell({ what: 'loaded' });
    expect(sent.slice(1)).toEqual([{ t: 'shows', what: 'loaded' }, { t: 'shows', what: 'loaded' }]);
  });

  it('is the turn that the small picture takes over, with its start', () => {
    const r = new Rotator(1000);
    r.current(['a', 'b', 'c'], 0);
    expect(r.follow(['a', 'b', 'c'], 'c', 700)).toBe(true);
    expect([r.since, r.current(['a', 'b', 'c'], 1600)]).toEqual([700, 'c']);
    expect(r.follow(['a', 'b'], 'c', 900)).toBe(false);
  });
});

describe('a planned break and the times on the screens', () => {
  const lunch = { from: T0 + 8 * MIN, to: T0 + 68 * MIN };
  const at = (n: number, min: number) => {
    const r = record(n, 'scheduled', [`999${n}1`], [`999${n}2`]);
    return { ...r, match: { ...r.match, scheduledStart: iso(T0 + min * MIN) } };
  };
  const times = (now: number) => publicTimes(withCrowd(world([at(1, 7)]), { ...live, breaks: [lunch] } as never), now).map((u) => [u.shown, u.about]);

  it('never names a time inside it, also once a late match would be in it', () => {
    expect(times(T0)).toEqual([[T0 + 7 * MIN, false]]);
    expect(times(T0 + 20 * MIN)).toEqual([[Math.ceil(lunch.to / (5 * MIN)) * 5 * MIN, true]]);
    // Rounded up, this time would be in the break.
    expect(publicTimes(withCrowd(world([at(1, 0)]), { ...live, breaks: [lunch] } as never), T0 + 7.5 * MIN)[0]!.shown).toBe(T0 + 70 * MIN);
  });

  it.each(['qualification', 'playoff'] as const)('keeps the matches after it as far apart as they were given: %s', (level) => {
    const long = { from: T0 + 45 * MIN, to: T0 + 105 * MIN };
    const shown = (...mins: number[]) => {
      const list = mins.map((min, i) => ((r) => ({ ...r, match: { ...r.match, level } }))(at(i + 1, min)) as MatchRecord);
      return publicTimes(withCrowd(world(list), { ...live, breaks: [long] } as never), T0).map((u) => (u.shown! - T0) / MIN);
    };
    expect(shown(50, 60, 70)).toEqual([105, 115, 125]);
    expect(shown(30, 40, 50, 60)).toEqual([30, 40, 105, 115]);
    // Given on both sides of the break: nothing moves.
    expect(shown(30, 40, 105, 115)).toEqual([30, 40, 105, 115]);
    expect(shown(100, 110)).toEqual([105, 115]);
    // The first runs late into the break, and the break itself is not a gap between the two.
    expect(shown(40, 110).slice(0, 1)).toEqual([40]);
    const late = [at(1, 40), at(2, 110)].map((r) => ({ ...r, match: { ...r.match, level: 'playoff' } }) as MatchRecord);
    expect(publicTimes(withCrowd(world(late), { ...live, breaks: [long] } as never), T0 + 55 * MIN).map((u) => (u.shown! - T0) / MIN)).toEqual([105, 115]);
  });

  it.each(['qualification', 'playoff'] as const)('moves every match when a late one no longer fits before it, and never the loaded one: %s', (level) => {
    const long = { from: T0 + 45 * MIN, to: T0 + 105 * MIN };
    const shown = (now: number, mins: number[], loaded = false, auto?: object) => {
      const list = mins.map((min, i) => ((r) => ({ ...r, state: loaded && i === 0 ? 'loaded' : r.state, match: { ...r.match, level } }))(at(i + 1, min)) as MatchRecord);
      return publicTimes(withCrowd(world(list), { ...live, breaks: [long], ...(auto ? { auto } : {}) } as never), T0 + now * MIN).map((u) => (u.shown! - T0) / MIN);
    };
    expect(shown(40, [36, 105, 115])).toEqual([36, 105, 115]);
    for (const now of [41, 43, 45, 47]) expect(shown(now, [36, 105, 115]), `now ${now}`).toEqual([105, 115, 125]);
    for (const now of [41, 43]) expect(shown(now, [36, 105, 115], true), `loaded, now ${now}`).toEqual([45, 105, 115]);
    expect(shown(56, [50, 105], true)).toEqual([60, 105]);
    // Hardly late, with another one far behind its time: it keeps the time it was given.
    expect(shown(43, [41, 50])).toEqual([41, 105]);
    const auto = (key: string) => ({ main: {}, side: {}, time: { key, at: T0 + 45 * MIN }, first: null, selectionAt: null });
    expect(shown(43, [41, 105], false, auto('demo:qm1'))).toEqual([41, 105]);
    expect(shown(41, [36, 105, 115], false, auto('demo:qm1'))).toEqual([105, 115, 125]);
  });

  it('is forgotten when the core sends none any more', () => {
    const had = withCrowd(world([at(1, 9)]), { ...live, breaks: [lunch] } as never);
    expect(publicTimes(withCrowd(had, live), T0)[0]!.shown).toBe(T0 + 9 * MIN);
  });
});

describe('a screen with old code after an update', () => {
  it('loads again only when no match runs and no emergency is up', () => {
    const r = record(1, 'running', ['99901'], ['99902']);
    const on = (state: string, emergency: unknown = null) => loadsAgain(world([{ ...r, state }], undefined, { matches: { byKey: { [r.match.matchKey]: { ...r, state } }, order: [r.match.matchKey], onField: { '1': r.match.matchKey } }, alerts: { emergency, statusCard: null } } as never));
    expect([on('running'), on('committed'), on('committed', { kind: 'medical', message: '' })]).toEqual([false, true, false]);
  });
});
