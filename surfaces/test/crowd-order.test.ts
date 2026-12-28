/** Crowd items on a main screen: every match state times every feature times every button, and the answer worked out from the levels of the plan. */
import { CROWD_FEATURES, crowdView, type CrowdId } from '@openarena/domain';
import { describe, expect, it } from 'vitest';
import type { CrowdScreens, MatchRecord, PublicState } from '../shared/model.js';
import { PRACTICE_LEAVES_MS, screenOrder, waitingLoaded } from '../shared/screen-order.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const MIN = 60_000;
const key = (n: number) => `demo:qm${n}`;
const at = (n: number, state: string, fieldId = '1', extra: Partial<MatchRecord> = {}): MatchRecord => {
  const r = record(n, state, ['99901', '99902'], ['99903', '99904'], extra);
  return { ...r, match: { ...r.match, fieldId } };
};
const crowd = (more: Partial<CrowdScreens> = {}): CrowdScreens => ({ ...crowdView(undefined, { teams: 8, ranked: 8 }), ...more });
const everyOn = Object.fromEntries(CROWD_FEATURES.map((f) => [f.id, true]));
const world = (records: MatchRecord[], screens: object = {}, patch: Partial<PublicState> = {}) =>
  stateWith(records, { results: Object.fromEntries(records.filter((r) => ['posted', 'committed'].includes(r.state)).map((r) => [r.match.matchKey, { matchKey: r.match.matchKey, official: true, source: 'openarena', sides: [] }])), screens: { resultSec: 30, leadSec: null, results: [], again: [], ...screens }, ...patch });
const show = (s: PublicState, now = T0, fieldId: string | null = null) => screenOrder(s, now, { fieldId });
const item = (id: CrowdId, more = {}) => ({ id, n: 1, starts: 4, from: T0 - 1000, until: T0 + 12_000, ...more });
const card = { emergency: null, statusCard: { kind: 'technicalDelay', message: '', returnAt: null } };
const lunch = { kind: 'lunch', title: 'Lunch', from: T0 - MIN, to: T0 + 40 * MIN };

/** What the autopilot sends for one screen. */
const auto = (more: object = {}, more2: object = {}) => ({ main: { '': { part: 'between', base: 'upNext', since: T0, item: null, ...more } }, side: { part: 'between', base: 'board', since: T0, item: null }, time: null, first: { what: 'match', day: '', at: null, about: false }, selectionAt: null, ...more2 });

describe('the autopilot and a ceremony', () => {
  const crowdOf = (more: object) => ({ crowd: crowd({ on: everyOn as never, ...more }) });
  const own = (more: object = {}) => auto({ item: item('bestOfDay', { from: T0 - 1000 }), ...more });
  it('stands under everything else', () => {
    const screens = crowdOf({ auto: own() });
    const seen = (records: MatchRecord[], more: object = {}, patch = {}) => show(world(records, { ...screens, ...more }, patch)).kind;
    const before = { startedAt: iso(T0 - 10 * MIN), since: iso(T0 - 5000) };
    expect(seen([at(1, 'scheduled')])).toBe('item');
    for (const state of ['running', 'aborted', 'scoring', 'underReview', 'committed']) expect(seen([at(1, state, '1', before)]), state).toBe('match');
    expect(seen([at(1, 'posted', '1', before)], { results: [{ matchKey: key(1), from: T0 - 1000, until: T0 + 29_000 }] })).toBe('result');
    expect(seen([at(1, 'loaded')])).toBe('loaded');
    expect(seen([], {}, { playoffs: { screen: {} } })).toBe('selection');
    expect(seen([], crowdOf({ auto: own(), ceremony: { starts: 4 } }))).toBe('ceremony');
    expect(seen([], crowdOf({ auto: own(), item: item('thanks') }))).toBe('item');
    expect(seen([], {}, { alerts: card })).toBe('card');
    // Nobody waits for a match in a break, in the evening and in the morning: there the delay is a strip.
    expect(show(world([], { break: lunch, ...screens }, { alerts: card }))).toMatchObject({ kind: 'item', card: card.statusCard });
    expect(show(world([], crowdOf({ auto: auto({ part: 'dayEnd', base: 'first' }) }), { alerts: card }))).toMatchObject({ kind: 'turns', auto: { base: 'first' }, card: card.statusCard });
    // The bracket and the champions have no room for the strip.
    expect(show(world([], crowdOf({ auto: auto({ part: 'break', base: 'bracket' }) }), { alerts: card })).kind).toBe('card');
  });

  it('lets go of its item by itself: at its end, at a start, and when the feature goes off', () => {
    const s = world([at(1, 'scheduled')], crowdOf({ auto: own() }));
    expect(show(s, T0 + 12_000)).toMatchObject({ kind: 'turns', auto: { base: 'upNext' } });
    // By the order of the starts, also after the clock of the computer was set back.
    expect(show(world([at(1, 'posted', '1', { startedAt: iso(T0 - 20 * MIN), startedSeq: 5 })], crowdOf({ auto: own() }))).kind).toBe('turns');
    expect(show(world([at(1, 'posted', '1', { startedAt: iso(T0 + 20 * MIN), startedSeq: 4 })], crowdOf({ auto: own() }))).kind).toBe('item');
    expect(show(world([], { crowd: crowd({ on: { ...everyOn, bestOfDay: false } as never, auto: own() }) })).kind).toBe('turns');
  });

  it('keeps the page of a ceremony until SHOW MATCH or a start, whatever the clock says', () => {
    const s = (records: MatchRecord[], more: object = {}) => world(records, { leadSec: 90, ...crowdOf({ ceremony: { starts: 4 }, ...more }) });
    const wait = s([at(1, 'loaded')]);
    expect(show(wait, T0 + 30 * MIN).kind).toBe('ceremony');
    expect(waitingLoaded(wait, T0 + 30 * MIN)).toMatchObject([{ takesMs: null }]);
    expect(show(s([at(1, 'loaded')], { match: key(1) })).kind).toBe('loaded');
    expect(show(s([at(1, 'running', '1', { startedAt: iso(T0) })])).kind).toBe('match');
    expect(show(s([at(1, 'posted', '1', { startedAt: iso(T0 - 50 * MIN), startedSeq: 5 })]), T0 + 9 * MIN).kind).toBe('turns');
    // One that started before it does not end it.
    expect(show(s([at(1, 'posted', '1', { startedAt: iso(T0 + 50 * MIN), startedSeq: 4 })])).kind).toBe('ceremony');
  });
});

describe('every match state, every feature, every button', () => {
  const before = { startedAt: iso(T0 - 10 * MIN), since: iso(T0 - 5000) };
  /** The level of the plan (4.2) each state has. */
  const states: Array<[string, number, PublicState]> = [
    ['running', 2, world([at(1, 'running', '1', before)])],
    ['stopped', 2, world([at(1, 'aborted', '1', before)])],
    ['scored', 2, world([at(1, 'scoring', '1', before)])],
    ['in review', 2, world([at(1, 'underReview', '1', before)])],
    ['not posted', 2, world([at(1, 'committed', '1', before)])],
    ['result', 2, world([at(1, 'posted', '1', before)], { results: [{ matchKey: key(1), from: T0 - 1000, until: T0 + 29_000 }] })],
    ['loaded', 3, world([at(1, 'loaded')])],
    ['played again', 3, world([at(1, 'replayPending', '1', before)], { again: [{ matchKey: key(1), until: T0 + 20_000 }] })],
    ['selection', 4, world([], {}, { playoffs: { screen: {} } })],
    ['loaded, not its time yet', 9, world([at(2, 'loaded')], { leadSec: 90 })],
    ['delay', 7, world([], {}, { alerts: card })],
    ['planned break', 7, world([], { break: lunch })],
    ['nothing', 9, world([at(3, 'scheduled')])],
    ['a second field running', 2, world([at(3, 'scheduled'), at(4, 'running', '2', before)])],
    ['a second field loaded', 3, world([at(3, 'scheduled'), at(4, 'loaded', '2')])],
  ];
  const buttons = {
    on: { item: null, on: everyOn, shows: (_level: number) => false },
    off: { item: null, on: Object.fromEntries(CROWD_FEATURES.map((f) => [f.id, false])), shows: () => false },
    'SHOW NOW': { item: {}, on: everyOn, shows: (level: number) => level > 5 },
    'SHOW ANYWAY': { item: { any: true }, on: everyOn, shows: (level: number) => level === 3 || level > 5 },
    // The core takes the item away: what is left is a state with none.
    'BACK TO NORMAL': { item: null, on: everyOn, shows: () => false },
    'switched off in use': { item: { any: true }, on: null, shows: () => false },
  };
  for (const [name, level, state] of states) {
    it(name, () => {
      for (const f of CROWD_FEATURES) {
        for (const [button, b] of Object.entries(buttons)) {
          const on = b.on ?? { ...everyOn, [f.id]: false };
          const s = { ...state, screens: { ...state.screens!, crowd: crowd({ on, item: b.item && item(f.id, b.item) }) } };
          const o = show(s);
          expect(o.kind === 'item', `${name}, ${f.id}, ${button}`).toBe(b.shows(level));
          // Whatever is above the item stays exactly as it is with no crowd setting at all.
          if (level <= 4 && !b.shows(level)) expect(o.kind, `${name}, ${f.id}, ${button}`).toBe(show(state).kind);
        }
      }
    });
  }
});

describe('an item on the screen', () => {
  const s = (records: MatchRecord[], it: object, screens = {}) => world(records, { ...screens, crowd: crowd({ on: everyOn, item: item('thanks', it) }) });

  it('is over at its end, and for good once a match started after it', () => {
    expect(show(s([], {}), T0 + 11_999).kind).toBe('item');
    expect(show(s([], {}), T0 + 12_000).kind).toBe('turns');
    // The message of its end is late: the match that started after it says enough, also when that match is over already.
    for (const state of ['running', 'scoring', 'replayPending', 'posted']) expect(show(s([at(1, state, '1', { startedAt: iso(T0), startedSeq: 5 })], {})).kind, state).not.toBe('item');
  });

  it('goes by the order of the starts, also after the clock of the computer was set back', () => {
    const played = (startedSeq: number, ms: number) => s([at(1, 'posted', '1', { startedAt: iso(ms), startedSeq })], {});
    // A match before the item, with a time that is still to come.
    expect(show(played(4, T0 + 20 * MIN)).kind).toBe('item');
    // One after it, with a time from before.
    expect(show(played(5, T0 - 20 * MIN)).kind).toBe('turns');
  });

  it('waits, as a break does, for the full time of a result', () => {
    const pause = { kind: 'break', title: 'Break', from: T0 - 20_000, to: T0 + 580_000 };
    const state = world([at(1, 'posted', '1')], { break: pause, results: [{ matchKey: key(1), from: T0 - 10_000, until: T0 + 20_000 }] });
    expect(show(state).kind).toBe('result');
    expect(show(state, T0 + 20_000)).toMatchObject({ kind: 'break', break: pause });
  });

  it('is for one field only when it says so', () => {
    const one = s([], { fieldId: '2' });
    expect([show(one, T0, '2').kind, show(one, T0, '1').kind, show(one, T0, null).kind]).toEqual(['item', 'turns', 'turns']);
  });

  it('leaves the delay card a strip', () => {
    expect(show({ ...s([], {}), alerts: card }).card).toEqual(card.statusCard);
  });
});

describe('SHOW MATCH', () => {
  const chosen = (n: number, screens = {}) => ({ ...screens, crowd: crowd({ match: key(n) }) });
  it('gives a loaded match the screen before its time, in a hold, and behind a delay with no end', () => {
    const wait = [at(2, 'loaded')];
    expect(show(world(wait, { leadSec: 90 })).kind).toBe('turns');
    expect(show(world(wait, chosen(2, { leadSec: 90 }))).kind).toBe('loaded');
    expect(show(world(wait, chosen(2, { leadSec: 90, heldAt: T0 }))).kind).toBe('loaded');
    expect(show(world(wait, chosen(2), { alerts: card })).kind).toBe('loaded');
  });

  it('keeps the chosen one of two, and lets a match that runs go first', () => {
    const two = [at(1, 'loaded'), at(2, 'loaded', '2')];
    expect(show(world(two)).record?.match.number).toBe(1);
    expect(show(world(two, chosen(2))).record?.match.number).toBe(2);
    expect(show(world([at(1, 'running'), at(2, 'loaded', '2')], chosen(2))).kind).toBe('match');
  });

  it('says how long a loaded match still waits', () => {
    const wait = world([at(2, 'loaded')], { leadSec: 90 });
    expect(waitingLoaded(wait, T0)[0]).toMatchObject({ takesMs: 7 * MIN - 90_000 });
    expect(waitingLoaded(world([at(2, 'loaded')], { leadSec: 90, heldAt: T0 }), T0)[0]!.takesMs).toBeNull();
    expect(waitingLoaded(world([at(2, 'loaded')], chosen(2, { leadSec: 90 })), T0)).toEqual([]);
  });
});

it('shows the running match the desk picked, and only while it runs', () => {
  const two = (state: string) => [at(1, state, '1', { startedAt: iso(T0 - 60_000) }), at(2, 'running', '2', { startedAt: iso(T0 - 1000) })];
  const pick = { crowd: crowd({ running: key(1) }) };
  expect(show(world(two('running'))).record?.match.number).toBe(2);
  expect(show(world(two('running'), pick)).record?.match.number).toBe(1);
  expect(show(world(two('scoring'), pick)).record?.match.number).toBe(2);
});

describe('UNTIL THE NEXT MATCH', () => {
  const posted = at(1, 'posted', '1', { startedAt: iso(T0 - 5 * MIN), postedAt: iso(T0 - MIN) });
  const until = (records: MatchRecord[], screens = {}, patch = {}) => world(records, { untilNext: true, results: [{ matchKey: key(1), from: T0 - MIN, until: T0 - 30_000 }], ...screens }, patch);

  it('leaves the last result up, under everything the desk or the day brings', () => {
    expect(show(until([posted]))).toMatchObject({ kind: 'result', base: true });
    expect(show(world([posted], { results: [{ matchKey: key(1), from: T0 - MIN, until: T0 - 30_000 }] })).kind).toBe('turns');
    expect(show(until([posted], { break: lunch })).kind).toBe('break');
    expect(show(until([posted], {}, { alerts: card })).kind).toBe('card');
    expect(show(until([posted], { crowd: crowd({ on: everyOn, item: item('thanks') }) })).kind).toBe('item');
  });

  it('ends with the next match, and never comes back after it', () => {
    expect(show(until([posted, at(2, 'loaded')])).kind).toBe('loaded');
    expect(show(until([posted, at(2, 'replayPending', '1', { startedAt: iso(T0 - 20_000), since: iso(T0 - PRACTICE_LEAVES_MS) })])).kind).toBe('turns');
    expect(show(until([posted], {}, { playoffs: { bracket: { champion: 1 } } })).kind).toBe('turns');
  });
});
