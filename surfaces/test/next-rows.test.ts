/**
 * The matches to come as the audience display and the pit show them: every
 * team of an alliance, no lineup before the match starts, matches in the order
 * they are played, and times that agree with how late the event is.
 */
import { describe, expect, it } from 'vitest';
import { nextFrame, matchFrame, type BoardFrame } from '../display/frame.js';
import { pitAlliances, pitNext, pitStrip } from '../pit/pit-view.js';
import { bracketBoard } from '../shared/bracket-view.js';
import { boardSides, clockTime } from '../shared/board-view.js';
import { timerView } from '../timer/timer-view.js';
import type { MatchRecord } from '../shared/model.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const MIN = 60_000;
const opts = { labels: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }], clockText: (ms: number) => `t+${Math.round((ms - T0) / MIN)}` };
const team = (a: number, n: number) => `999${a}${n}`;
/** Four teams of an alliance, captain first. Teams 2, 1, and 3 play, in that order of stations. */
const all = (a: number) => [1, 2, 3, 4].map((n) => team(a, n));
const plays = (a: number) => [2, 1, 3].map((n) => team(a, n));

type S = { id: string; red: number | null; blue: number | null; from?: [string, string]; at?: number; state?: string; winner?: number; column?: string };
/** A playoff with these series. One with a time is a match, `at` minutes after T0. */
function playoff(list: S[], patch: object = {}, champion: number | null = null) {
  const records: MatchRecord[] = list.filter((s) => s.at !== undefined).map((s) => {
    const r = record(1, s.state ?? 'scheduled', plays(s.red!), plays(s.blue!), s.state && s.state !== 'loaded' ? { startedAt: iso(T0 + s.at! * MIN), ...(s.state === 'posted' ? { postedAt: iso(T0 + s.at! * MIN) } : {}) } : {});
    Object.assign(r.match, { matchKey: s.id, level: s.column === 'finals' ? 'final' : 'playoff', set: Number(s.id.slice(1)), scheduledStart: iso(T0 + s.at! * MIN) });
    return r;
  });
  const series = list.map((s) => ({ seriesId: s.id, short: s.id, column: s.column ?? 'upper', red: s.red, blue: s.blue, redFrom: s.from?.[0] ?? '', blueFrom: s.from?.[1] ?? '', status: s.winner ? 'decided' : 'waiting', scores: null, winner: s.winner ?? null, matchKeys: s.at === undefined ? [] : [s.id] }));
  const alliances = [1, 2, 3, 4, 5, 6, 7, 8].map((a) => ({ alliance: a, captain: team(a, 1), picks: all(a).slice(1), backup: null, lineup: plays(a), members: all(a) }));
  const byMatch = Object.fromEntries(records.map((r) => { const s = list.find((x) => x.id === r.match.matchKey)!; return [s.id, { red: s.red, blue: s.blue, sitsOut: { red: [team(s.red!, 4)], blue: [team(s.blue!, 4)] } }]; }));
  return stateWith(records, { playoffs: { selection: { alliances }, bracket: { formatId: 'x', series, champion }, byMatch } as never, ...patch });
}
const two: S[] = [{ id: 'M1', red: 1, blue: 8, at: 0 }, { id: 'M2', red: 4, blue: 5, at: 7 }];

describe('an alliance of four teams', () => {
  it('stands with all four in the pit rows, the list, up next, and the bracket, captain first', () => {
    const state = playoff(two);
    expect(pitNext(state, T0 - MIN, opts).rows.map((r) => r.sides.map((s) => s.teams))).toEqual([[all(1), all(8)], [all(4), all(5)]]);
    expect(pitAlliances(state)[0]?.teams).toEqual(all(1));
    const next = nextFrame(state, T0 - MIN, opts);
    expect(next.sides.map((s) => s.teams.map((t) => t.number))).toEqual([all(1), all(8)]);
    expect(next.later[0]?.sides.map((s) => s.teams)).toEqual([all(4), all(5)]);
    expect(bracketBoard(state).boxes[0]?.red.teams).toEqual(all(1));
  });

  it('takes captain, picks, and backup when nobody sits out, as the core then sends no list of members', () => {
    const state = playoff(two);
    for (const a of state.playoffs.selection.alliances) delete a.members, (a.picks = a.picks.slice(0, 2));
    expect(pitAlliances(state)[0]?.teams).toEqual(all(1).slice(0, 3));
  });

  it('shows who sits out only once the match has started: the lineup is secret before that', () => {
    const at = (state: string) => {
      const s = playoff([{ ...two[0]!, state }, two[1]!]);
      return boardSides(s, s.matches.byKey.M1!, opts.labels).map((x) => [x.hidden, x.out, x.teams.map((t) => t.number)]);
    };
    for (const state of ['scheduled', 'loaded']) expect(at(state), state).toEqual([[true, '', all(1)], [true, '', all(8)]]);
    expect(at('running')).toEqual([[false, team(1, 4), all(1).slice(0, 3)], [false, team(8, 4), all(8).slice(0, 3)]]);
  });

  it('shows an alliance of two captain first too, where nobody can sit out', () => {
    const state = playoff(two);
    for (const a of state.playoffs.selection.alliances) Object.assign(a, { picks: a.picks.slice(0, 1), members: undefined });
    for (const r of Object.values(state.matches.byKey)) r.match.sides.forEach((s) => (s.teams = s.teams.slice(0, 2)));
    for (const m of Object.values(state.playoffs.byMatch) as Array<{ sitsOut?: unknown }>) delete m.sitsOut;
    expect(boardSides(state, state.matches.byKey.M1!, []).map((s) => [s.hidden, s.teams.map((t) => t.number)])).toEqual([[false, all(1).slice(0, 2)], [false, all(8).slice(0, 2)]]);
  });

  it('is named in full beside the score of the last match', () => {
    const state = playoff([{ ...two[0]!, state: 'posted' }], { results: { M1: { matchKey: 'M1', official: true, source: 'openarena', sides: [{ id: 'red', teams: plays(1), score: 9 }, { id: 'blue', teams: plays(8), score: 1 }], result: { winner: 'red', tie: false } } } });
    expect(pitStrip(state, T0 + 9 * MIN, opts)).toMatchObject({ kind: 'last', sides: [{ out: '', teams: all(1).map((number) => ({ number })) }, { out: '', teams: all(8).map((number) => ({ number })) }] });
  });
});

describe('the yellow cards of the matches to come', () => {
  it('stand beside the alliance in the playoffs and beside the team before that, on the pit rows and under up next', () => {
    const state = playoff(two, { cards: { teams: {}, alliances: { 5: 'yellow' } } });
    expect(pitNext(state, T0 - MIN, opts).rows.map((r) => r.sides.map((s) => s.card))).toEqual([[null, null], [null, 'yellow']]);
    expect(nextFrame(state, T0 - MIN, opts).later[0]?.sides.map((s) => s.card)).toEqual([null, 'yellow']);
    const quals = stateWith([1, 2].map((n) => record(n, 'scheduled', ['99901', '99902'], ['99903', '99904'])), { cards: { teams: { '99904': 'yellow' }, alliances: {} } });
    expect(pitNext(quals, T0 - MIN, opts).rows[1]?.sides.map((s) => s.cards)).toEqual([[], ['99904']]);
  });
});

describe('the final that is played, and the one behind it', () => {
  const finals = (second: object): S[] => [{ id: 'F1', red: 1, blue: 2, at: 0, column: 'finals' }, { id: 'F2', red: 1, blue: 2, column: 'finals', ...second }];
  it('has a number only once a second one is planned', () => {
    expect(pitNext(playoff(finals({}).slice(0, 1)), T0 - MIN, opts).rows[0]?.code).toBe('FINAL');
    expect(pitNext(playoff(finals({ at: 9 })), T0 - MIN, opts).rows.map((r) => r.code)).toEqual(['FINAL 1', 'FINAL 2']);
  });
});

describe('the strip of an alliance in the pit', () => {
  it('has the captain first, as the rows under it, and says that a match is played again', () => {
    const state = playoff([{ ...two[0]!, state: 'running' }, two[1]!]);
    expect(pitStrip(state, T0, opts)).toMatchObject({ small: 'ON FIELD', sides: [{ teams: [1, 2, 3].map((n) => ({ number: team(1, n) })), out: team(1, 4) }, {}] });
    state.matches.byKey.M1!.match.number = 2;
    expect(pitStrip(state, T0, opts)).toMatchObject({ small: 'PLAYED AGAIN' });
  });
});

describe('the order of the matches to come', () => {
  const list: S[] = [
    { id: 'M4', red: 3, blue: 6, at: 0 }, { id: 'M5', red: 1, blue: 4, at: 6 },
    { id: 'M6', red: 2, blue: null, from: ['', 'Loser of playoff match 4'] }, { id: 'M7', red: 8, blue: 5, at: 12 }, { id: 'M8', red: 7, blue: null, from: ['', 'Winner of playoff match 4'] },
  ];
  it('is the order of play, also for a match that waits for a result, and a time that will move says ABOUT', () => {
    const { rows, late, about } = pitNext(playoff(list), T0 - 10 * MIN, opts);
    expect(rows.map((r) => [r.code, r.time])).toEqual([['M4', 'T+0'], ['M5', 'T+6'], ['M6', 'ABOUT T+15'], ['M7', 'ABOUT T+20'], ['M8', 'TIME LATER']]);
    expect([late, about]).toEqual([0, false]);
  });
  it('has a match whose alliances are known before the core planned it, so the one behind it is never NEXT', () => {
    const { rows } = pitNext(playoff(list.map((s) => (s.id === 'M5' ? { ...s, at: undefined } : s)).slice(1)), T0 - 10 * MIN, opts);
    expect(rows.map((r) => [r.code, r.first])).toEqual([['M5', true], ['M6', false], ['M7', false], ['M8', false]]);
    expect(rows[0]).toMatchObject({ time: 'TIME LATER', sides: [{ alliance: 1, from: '' }, { alliance: 4, from: '' }] });
  });
  it('keeps a match played again where the core put it, behind the next one of its round', () => {
    const list = [{ id: 'M2', red: 4, blue: 5, at: 9 }, { id: 'M1', red: 1, blue: 8, at: 20 }, { id: 'M3', red: 2, blue: 7, at: 26 }];
    const state = playoff([...list, { id: 'M5', red: null, blue: null, from: ['Loser of playoff match 1', 'Loser of playoff match 2'] }]);
    state.playoffs.bracket.series.sort((a: { seriesId: string }, b: { seriesId: string }) => a.seriesId.localeCompare(b.seriesId));
    state.matches.byKey.M1!.match.number = 2;
    expect(pitNext(state, T0, opts).rows.map((r) => [r.code, r.first])).toEqual([['M2', true], ['M1 AGAIN', false], ['M3', false], ['M5', false]]);
  });
  it('puts a match that waits for a result behind the one that is loaded before its turn', () => {
    const f = nextFrame(playoff(list.filter((s) => s.id !== 'M4' && s.id !== 'M5').map((s) => (s.id === 'M7' ? { ...s, state: 'loaded' } : s))), T0, opts);
    expect([f.code, ...f.later.map((r) => r.code)]).toEqual(['M7', 'M6', 'M8']);
  });
  it('gives up next its second row, with where the side comes from', () => {
    const f = nextFrame(playoff(list.map((s) => (s.id === 'M4' ? { ...s, state: 'posted', winner: 3 } : s))), T0 + 5 * MIN, opts);
    expect(f.code).toBe('M5');
    expect(f.later.map((r) => r.code)).toEqual(['M6', 'M7']);
    expect(nextFrame(playoff(list.slice(1, 3)), T0, opts).later[0]?.time).toBe('TIME LATER');
    expect(f.later[0]?.sides.map((s) => [s.alliance, s.from])).toEqual([[2, ''], [null, 'LOSER M4']]);
  });
});

describe('the times on a late day', () => {
  const day = (...states: string[]) => stateWith([1, 2, 3, 4].map((n) => record(n, states[n - 1] ?? 'scheduled', ['99901'], ['99902'])));

  it('move with the first match, rounded up to five minutes, under ABOUT', () => {
    const now = T0 + 60 * MIN;
    const f = nextFrame(day(), now);
    expect(f).toMatchObject({ head: { tag: { word: '60 MIN LATE' } }, when: `SCHEDULED ${clockTime(T0)}`, column: 'ABOUT' });
    expect(f.later.map((r) => r.time)).toEqual([70, 75].map((m) => clockTime(T0 + m * MIN)));
    const pit = pitNext(day(), now, opts);
    expect(pit).toMatchObject({ late: 60, about: true });
    expect(pit.rows.map((r) => [r.time, r.given])).toEqual([['T+60', 'T+0'], ['T+70', 'T+7'], ['T+75', 'T+14'], ['T+85', 'T+21']]);
  });

  it('are the given ones, exact, while the event is under five minutes late', () => {
    const f = nextFrame(day(), T0 + 4 * MIN);
    expect(f).toMatchObject({ head: { tag: null }, when: `STARTS ${clockTime(T0)}`, column: 'STARTS' });
    expect(f.later.map((r) => r.time)).toEqual([7, 14].map((m) => clockTime(T0 + m * MIN)));
    expect(pitNext(day(), T0 + 4 * MIN, opts)).toMatchObject({ late: 4, about: false });
  });

  it('count a loaded match that has not started', () => {
    expect(pitNext(day('loaded'), T0 + 12 * MIN, opts)).toMatchObject({ late: 12, about: true, rows: [{ code: 'Q2', time: 'T+20', given: 'T+7' }, {}, {}] });
  });

  it('do not take the time of a match that is loaded before its turn', () => {
    expect(pitNext(day('scheduled', 'scheduled', 'scheduled', 'loaded'), T0, opts)).toMatchObject({ late: 0, about: false, rows: [{ code: 'Q1', time: 'T+0' }, { time: 'T+7' }, { time: 'T+14' }] });
    // The same once there is a pace of play, and in the playoffs, where the core's plan is the pace.
    const paced = day('posted', 'posted', 'scheduled', 'loaded');
    [0, 7].forEach((m, i) => Object.assign(paced.matches.byKey[`demo:qm${i + 1}`]!, { startedAt: iso(T0 + m * MIN) }));
    paced.matches.byKey['demo:qm4']!.match.scheduledStart = iso(T0 + 60 * MIN);
    expect(pitNext(paced, T0 + 10 * MIN, opts)).toMatchObject({ late: 7, rows: [{ code: 'Q3', time: 'T+25' }] });
    const bracket = playoff([two[0]!, { ...two[1]!, state: 'loaded', at: 30 }], { mode: { fieldMode: 'allInOne' } });
    expect(pitNext(bracket, T0 - 5 * MIN, opts)).toMatchObject({ late: 0, about: false, rows: [{ code: 'M1', time: 'T+0' }] });
  });

  it('come back to the plan after a long break', () => {
    const state = day();
    state.matches.byKey['demo:qm3']!.match.scheduledStart = iso(T0 + 90 * MIN);
    state.matches.byKey['demo:qm4']!.match.scheduledStart = iso(T0 + 97 * MIN);
    expect(pitNext(state, T0 + 12 * MIN, opts).rows.map((r) => r.time)).toEqual(['T+15', 'T+20', 'T+90', 'T+97']);
  });

  it('are the same rule in the playoffs, on the audience display and in the pit', () => {
    const state = playoff(two);
    expect(nextFrame(state, T0 + 21 * MIN, opts)).toMatchObject({ head: { tag: { word: '21 MIN LATE' } }, when: `SCHEDULED ${clockTime(T0)}`, column: 'ABOUT' });
    expect(pitNext(state, T0 + 21 * MIN, opts).late).toBe(21);
  });

  it('say ABOUT on a field timer too, never STARTS with a time that has passed', () => {
    const season = { pack: null, profile: null };
    expect(timerView(day(), season, T0 + 12 * MIN, opts).starts).toEqual({ word: 'ABOUT', time: 'T+15' });
    expect(timerView(day('loaded'), season, T0 + 12 * MIN, opts).starts).toEqual({ word: 'ABOUT', time: 'T+15' });
    expect(timerView(day(), season, T0 - MIN, opts).starts).toEqual({ word: 'STARTS', time: 'T+0' });
  });
});

describe('a goal that nobody knows about yet', () => {
  const board = (first?: string, state = 'running') => {
    const pack = { periods: [{ id: 'shift1', label: 'SHIFT 1', startSec: 0, endSec: 60 }], clockAxis: {}, pieces: { label: 'FUEL', one: 'FUEL', icon: 'goal' }, goalShifts: { goal: 'HUB', periods: ['shift1'], graceSec: 3 } };
    const r = record(1, state, ['99901'], ['99902'], { startedAt: iso(T0), ...(first ? { goalFirst: { side: first, by: 'count' } } : {}) } as never);
    return (matchFrame(stateWith([r]), r, { pack: pack as never, nowMs: T0 + 9000, live: { 'demo:qm1': [{ id: 'red', score: 1, pieces: 1 }, { id: 'blue', score: 1, pieces: 2 }] } as never }) as BoardFrame).sides.map((s) => s.pieces?.known);
  };
  it('looks like neither an active nor an inactive one', () => {
    expect(board()).toEqual([false, false]);
    expect(board('red')).toEqual([true, true]);
    // A stop keeps its dark boxes, as decided.
    expect(board(undefined, 'aborted')).toEqual([true, true]);
  });
});

