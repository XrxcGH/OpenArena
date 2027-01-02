/**
 * The pit screen's strip, next matches, rankings, alliances, and pit list,
 * and the field timer: running, waiting, link lost, and stopped.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import demo from '@openarena/schemas/data/packs/demo-fictional-ftc.json';
import type { Timing } from '../shared/clock.js';
import type { MatchResult } from '../shared/model.js';
import { PIT_NEXT, PIT_RANKS, lateTag, noneLeft, pitAlliances, pitFun, pitListPages, pitNext, pitStrip, pitTurns, rankingsPages } from '../pit/pit-view.js';
import { stationView, timerView } from '../timer/timer-view.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const timing = { periods: demo.periods, clockAxis: demo.clockAxis } as unknown as Timing;
const labels = [
  { id: 'red', label: 'Red' },
  { id: 'blue', label: 'Blue' },
];
const season = { pack: timing, profile: { sides: labels } };
const clockText = (ms: number) => `t+${Math.round((ms - T0) / 60_000)}`;
const start = T0 + 60 * 60_000;
const opts = { timing, labels, clockText };

const result = (key: string, red: number, blue: number): MatchResult => ({
  matchKey: key,
  official: true,
  source: 'openarena',
  sides: [
    { id: 'red', teams: [], score: red },
    { id: 'blue', teams: [], score: blue },
  ],
  result: { winner: red > blue ? 'red' : 'blue', tie: false },
  committedAt: iso(T0),
});

/** Matches 1 to 14: 1 posted, `n` in `state`, the rest scheduled. */
function schedule(n: number, state: string, extra: Record<string, unknown> = {}) {
  const recs = Array.from({ length: 14 }, (_, i) => {
    const k = i + 1;
    const st = k === 1 ? 'posted' : k === n ? state : 'scheduled';
    return record(k, st, [`999${String(k).padStart(2, '0')}`, '99902'], ['99903', '99904'], k === n ? extra : {});
  });
  return stateWith(recs, { results: { 'demo:qm1': result('demo:qm1', 87, 64) }, event: { name: 'Demo Regional', fields: [{ fieldId: '1', label: 'Field 1' }] } });
}

describe('the fun match line of the pit screen', () => {
  const fun = { title: 'Mentor matches', from: start, to: start + 10 * 60_000 };
  const near = stateWith([], { screens: { resultSec: 8, leadSec: null, results: [], again: [], fun } });

  it('calls people to the field until the block is over', () => {
    expect(pitFun(near, T0 + 10 * 60_000, opts)).toBe('MENTOR MATCHES, MEET AT THE FIELD, ABOUT t+60');
    expect(pitFun(near, fun.to, opts)).toBe('');
    // The match of a planned block was played by the time the field is cleared.
    expect(pitFun(near, fun.to - 9 * 60_000, opts)).toBe('');
    expect(pitFun(stateWith([]), T0, opts)).toBe('');
  });

  it('says that a canceled one is not now, and never who canceled it', () => {
    const off = { ...near, screens: { ...near.screens, fun: { ...fun, notNow: true } } } as unknown as typeof near;
    expect(pitFun(off, T0, opts)).toBe('MENTOR MATCHES: NOT NOW');
    expect(pitFun(off, fun.to, opts)).toBe('');
  });

  it('is gone while a fun match is on the field, and stays during another match', () => {
    const on = (own: object) => {
      const r = record(9, 'running', ['99901'], ['99903'], { startedAt: iso(T0) });
      return { ...stateWith([{ ...r, match: { ...r.match, ...own } }]), screens: near.screens } as unknown as typeof near;
    };
    expect(pitFun(on({ level: 'practice', fun: { format: 'mentor', title: 'Mentor match', sideNames: {} } }), T0 + 1000, opts)).toBe('');
    expect(pitFun(on({}), T0 + 1000, opts)).not.toBe('');
  });

  it('gives way to an emergency, and leaves a status card in the strip', () => {
    const alerts = near.alerts;
    expect(pitFun({ ...near, alerts: { ...alerts, emergency: { kind: 'fire', message: 'Leave' } } }, T0, opts)).toBe('');
    const delayed = { ...near, alerts: { ...alerts, statusCard: { kind: 'lunch', message: 'Lunch' } } } as unknown as typeof near;
    expect(pitStrip(delayed, T0, opts).kind).toBe('card');
    expect(pitFun(delayed, T0, opts)).not.toBe('');
  });
});

describe('the turns of the pit screen', () => {
  it('shows the pit list after every page of rankings, not after all of them', () => {
    expect(pitTurns(5, 3).slice(0, 6)).toEqual(['0 0', 'pits 0 0', '1 0', 'pits 1 0', '2 0', 'pits 2 0']);
    for (const [ranks, pits] of [[5, 3], [1, 4], [4, 2], [3, 3]] as const) {
      const turns = pitTurns(ranks, pits);
      expect(new Set(turns).size).toBe(turns.length);
      // Each kind keeps its own order, also from the last turn to the first.
      for (const [n, part] of [[ranks, turns.filter((t) => !t.startsWith('pits'))], [pits, turns.filter((t) => t.startsWith('pits')).map((t) => t.slice(5))]] as const) {
        expect(part.length % n).toBe(0);
        part.forEach((t, i) => expect(t.split(' ')[0]).toBe(String(i % n)));
      }
    }
  });

  it('never makes a pit page wait longer than one turn of all pages', () => {
    expect(pitTurns(1, 2)).toEqual(['0 0', 'pits 0 0', 'pits 1 0']);
    expect(pitTurns(2, 3)).toEqual(['0 0', 'pits 0 0', '1 0', 'pits 1 0', 'pits 2 0']);
    for (let ranks = 1; ranks <= 6; ranks += 1) {
      for (let pits = 1; pits <= 6; pits += 1) {
        const pages = pitTurns(ranks, pits).map((t) => t.replace(/ \d+$/, ''));
        const twice = [...pages, ...pages];
        pages.forEach((p, i) => p.startsWith('pits') && expect(twice.indexOf(p, i + 1) - i, `${ranks} and ${pits}, ${p}`).toBeLessThanOrEqual(ranks + pits));
      }
    }
  });

  it('turns through one kind alone', () => {
    expect(pitTurns(2, 0)).toEqual(['0 0', '1 0']);
    expect(pitTurns(0, 2)).toEqual(['pits 0 0', 'pits 1 0']);
    expect(pitTurns(0, 0)).toEqual([]);
  });
});

describe('the strip at the top of the pit', () => {
  it('shows the match on the field with its teams and clock, and never a live score', () => {
    const state = { ...schedule(5, 'running', { startedAt: iso(start) }), live: { 'demo:qm5': [{ id: 'red', score: 40 }, { id: 'blue', score: 30 }] } };
    const strip = pitStrip(state, start + 60_000, opts);
    expect(strip).toMatchObject({ kind: 'field', small: 'ON FIELD', code: 'Q5', plate: { clock: '1:38', per: 'TELEOP' }, lost: false });
    expect(JSON.stringify(strip)).not.toMatch(/40|"score":30/);
  });

  it('shows no clock while the link is lost, and the time left after a stop it saw', () => {
    const running = schedule(5, 'running', { startedAt: iso(start) });
    expect(pitStrip(running, start + 60_000, { ...opts, lost: true })).toMatchObject({ lost: true, plate: { clock: '', dead: true } });
    const stopped = schedule(5, 'aborted', { startedAt: iso(start) });
    expect(pitStrip(stopped, start + 90_000, { ...opts, stopped: { 'demo:qm5': start + 60_000 } })).toMatchObject({ plate: { clock: '1:38', per: 'STOPPED' } });
    // A screen opened after the stop does not know the time, and says the word in its place.
    expect(pitStrip(stopped, start + 90_000, opts)).toMatchObject({ plate: { clock: 'STOPPED', per: '', icon: 'stop', dead: false } });
  });

  it('never shows a committed score before the post', () => {
    const state = schedule(5, 'committed', { startedAt: iso(start) });
    state.results['demo:qm5'] = result('demo:qm5', 111, 22);
    expect(JSON.stringify(pitStrip(state, start + 200_000, opts))).not.toMatch(/111|WINS/);
  });

  it('shows the last posted result between matches, with who won', () => {
    const strip = pitStrip(schedule(0, 'scheduled'), T0, opts);
    expect(strip).toMatchObject({ kind: 'last', small: 'JUST PLAYED', code: 'Q1', plate: { clock: 'RED WINS', per: '' }, sides: [{ score: 87 }, { score: 64 }] });
  });

  it("puts the host's status card first", () => {
    const state = { ...schedule(5, 'running', { startedAt: iso(start) }), alerts: { emergency: null, statusCard: { kind: 'lunch', message: 'Lunch in the hall', returnAt: null } } };
    expect(pitStrip(state, start, opts)).toEqual({ kind: 'card', word: 'LUNCH', message: 'Lunch in the hall', back: '' });
    expect(pitStrip(stateWith([]), T0, opts)).toEqual({ kind: 'none' });
  });
});

describe('the next matches in the pit', () => {
  it('lists the matches not on a field, the first one marked, with their times', () => {
    const { rows } = pitNext(schedule(2, 'loaded'), T0, opts);
    expect(rows.map((r) => r.code)).toEqual(['Q3', 'Q4', 'Q5', 'Q6', 'Q7']);
    expect(rows).toHaveLength(PIT_NEXT);
    expect(rows.map((r) => r.first)).toEqual([true, false, false, false, false]);
    expect(rows[0]).toMatchObject({ time: 'T+14', sides: [{ teams: ['99903', '99902'] }, { teams: ['99903', '99904'] }] });
  });

  it('says on time up to four minutes, then how late', () => {
    const late = (min: number) => lateTag(pitNext(schedule(2, 'running'), T0 + (14 + min) * 60_000, opts).late)?.word;
    expect(late(-10)).toBe('ON TIME');
    expect(late(4)).toBe('ON TIME');
    expect(late(12)).toBe('12 MIN LATE');
    expect(late(120)).toBe('RUNNING LATE');
    expect(lateTag(pitNext(stateWith([]), T0, opts).late)).toBeNull();
  });

  it('never says on time, or a start before play goes on, while a status card is up', () => {
    const card = (min: number | null) => ({ ...schedule(2, 'loaded'), alerts: { emergency: null, statusCard: { kind: 'technicalDelay', message: '', returnAt: min === null ? null : iso(T0 + min * 60_000) } } });
    // Match 3 is planned at 14 and match 4 at 21: they keep the 7 minutes between them, rounded up.
    const held = pitNext(card(40), T0, opts);
    expect(held.rows.map((r) => r.time)).toEqual(['T+50', 'T+55', 'T+65', 'T+70', 'T+75']);
    expect(lateTag(held.late, true)).toEqual({ word: '33 MIN LATE', tone: 'late' });
    // A return before the match is due, one that has passed, and none change no time.
    for (const min of [5, -5, null]) expect(pitNext(card(min), T0, opts).rows[0]?.time, String(min)).toBe('T+14');
    expect(lateTag(pitNext(card(null), T0, opts).late, true)).toBeNull();
  });

  it('adds the bracket matches to come, by where each side comes from', () => {
    const m1 = record(1, 'scheduled', ['99901', '99902'], ['99903', '99904']);
    Object.assign(m1.match, { level: 'playoff', set: 1 });
    const series = (seriesId: string, red: number | null, blue: number | null, redFrom: string, blueFrom: string) => ({ seriesId, short: seriesId, column: 'upper', red, blue, redFrom, blueFrom, status: 'waiting', scores: null, winner: null, matchKeys: seriesId === 'M1' ? ['demo:qm1'] : [] });
    const bracket = { formatId: 'x', series: [series('M1', 1, 4, '', ''), series('M4', null, 2, 'Winner of playoff match 1', '')], champion: null };
    const { rows } = pitNext(stateWith([m1], { playoffs: { selection: { alliances: [{ alliance: 2, lineup: ['99905', '99906'] }] }, bracket, byMatch: { 'demo:qm1': { red: 1, blue: 4 } } } as never }), T0, opts);
    expect(rows.map((r) => r.sides.map((s) => [r.code, s.alliance, s.from, s.teams.length]))).toEqual([[['M1', 1, '', 2], ['M1', 4, '', 2]], [['M4', null, 'WINNER M1', 0], ['M4', 2, '', 2]]]);
  });
});

describe('the rankings and the alliances in the pit', () => {
  const rows = Array.from({ length: 14 }, (_, i) => ({ rank: i + 1, team: String(99901 + i), rankingScore: 3 - i / 10, wins: 2, losses: 1, ties: 0, matchesCounted: 3 }));

  it('pages the rankings and says after which match', () => {
    const ranks = rankingsPages({ ...schedule(2, 'loaded'), rankings: { standings: { rows, asOfMatch: 'demo:qm1', official: true } } });
    expect(ranks?.pages.map((p) => p.length)).toEqual([PIT_RANKS, 14 - PIT_RANKS]);
    expect(ranks?.pages[0]?.[0]).toEqual({ rank: 1, team: '99901', score: '3.00' });
    expect([ranks?.asOf, ranks?.word]).toEqual(['AFTER Q1', 'RP']);
    expect(rankingsPages(schedule(2, 'loaded'))).toBeNull();
  });

  it('marks an alliance out after its last match, and never a finalist or the champion', () => {
    const series = (column: string, red: number, blue: number, winner: number | null) => ({ column, red, blue, winner, status: winner === null ? 'scheduled' : 'decided' });
    const out = (champion: number | null, ...list: unknown[]) => pitAlliances(stateWith([], { playoffs: { selection: { alliances: [1, 2, 3].map((alliance) => ({ alliance, lineup: [] })) }, bracket: { series: list, champion }, byMatch: {} } as never })).map((a) => a.out);
    expect(out(null, series('lower', 3, 2, 2), series('finals', 1, 2, 1))).toEqual([false, false, true]);
    expect(out(1, series('lower', 3, 2, 2), series('finals', 1, 2, 1))).toEqual([false, true, true]);
    expect(pitAlliances(stateWith([]))).toEqual([]);
    // A final that was a tie stays without a winner, also when the event is over.
    const tied = { ...series('finals', 1, 2, null), status: 'tied' };
    expect(out(null, tied, series('finals', 1, 2, 1))).toEqual([false, false, false]);
    expect(out(1, series('lower', 3, 2, 2), tied, series('finals', 1, 2, 1), series('finals', 1, 2, 1))).toEqual([false, true, true]);
  });

  it('shows the alliances from the start of the selection, before there is a bracket', () => {
    const at = (status: string) => pitAlliances(stateWith([], { playoffs: { selection: { status, alliances: [{ alliance: 1, captain: '99901', picks: ['99902'], backup: null, lineup: [] }] }, bracket: null, byMatch: {} } as never }));
    expect(at('none')).toEqual([]);
    for (const status of ['open', 'final']) expect(at(status)).toEqual([{ alliance: 1, teams: ['99901', '99902'], out: false }]);
  });

  it('says NO MORE MATCHES only when nothing can follow', () => {
    const q = (state: string, level = 'qualification') => stateWith([Object.assign(record(1, state, ['99901'], ['99902']), {})].map((r) => ({ ...r, match: { ...r.match, level } })));
    expect(noneLeft(q('posted'))).toBe('QUALIFICATION DONE');
    expect(noneLeft(q('running'))).toBe('LAST QUALIFICATION MATCH');
    expect(noneLeft(q('posted', 'practice'))).toBe('PRACTICE DONE');
    expect(noneLeft({ ...q('posted'), playoffs: { selection: { status: 'none' }, bracket: null, byMatch: {} } } as never)).toBe('QUALIFICATION DONE, PLAYOFFS NEXT');
    expect(noneLeft(stateWith([]))).toBe('NO MORE MATCHES');
    /** Match 1 is the final number `n` of these. */
    const final = (state: string, n: number, ...winners: Array<number | null>) => noneLeft({ ...q(state, 'final'), playoffs: { bracket: { champion: null, series: winners.map((winner, i) => ({ seriesId: `F${i + 1}`, column: 'finals', winner, matchKeys: i === n - 1 ? ['demo:qm1'] : [] })) }, byMatch: {} } } as never);
    expect(final('running', 1, null, null, null)).toBe('NEXT FINAL TO FOLLOW');
    expect(final('running', 2, 1, null, null)).toBe('ONE MORE FINAL IF NEEDED');
    expect(final('committed', 1, null, null)).toBe('ONE MORE FINAL IF NEEDED');
    expect(final('posted', 1, 1, null, null)).toBe('NEXT MATCH TO FOLLOW');
  });
});

describe('the pit list', () => {
  const world = (n: number, area = (_i: number) => 'Gym') =>
    stateWith([], { teams: { ...Object.fromEntries(Array.from({ length: n }, (_, i) => [String(101 + i), `Team ${i}`])) }, pits: { byTeam: Object.fromEntries(Array.from({ length: n }, (_, i) => [String(100 + n - i), { area: area(i), pit: `A${i + 1}` }])) } });

  it('is empty while the list is off, or no team has a pit', () => {
    expect(pitListPages(stateWith([])).pages).toEqual([]);
    expect(pitListPages(stateWith([], { pits: { byTeam: {} } })).pages).toEqual([]);
  });

  it('goes by team number, one area at a time, and says when a team is missing', () => {
    const one = pitListPages(world(58));
    expect(one.pages.map((p) => p.teams.length)).toEqual([48, 10]);
    expect(one.pages[0]?.teams.slice(0, 2)).toEqual([{ team: '101', name: 'Team 0', pit: 'A58' }, { team: '102', name: 'Team 1', pit: 'A57' }]);
    expect(one.missing).toBe(false);
    const two = pitListPages(world(14, (i) => (i % 2 ? 'Hall 10' : 'Hall 2')));
    expect(two.pages.map((p) => [p.area, p.teams.length])).toEqual([['Hall 2', 7], ['Hall 10', 7]]);
    const state = world(5);
    expect(pitListPages({ ...state, teams: { ...state.teams, '99999': 'Late Team' } }).missing).toBe(true);
  });
});

describe('the field timer', () => {
  const running = schedule(5, 'running', { startedAt: iso(start) });
  const at = (sec: number, o: object = {}, state = running) => timerView(state, season, start + sec * 1000, { clockText, ...o });

  it('runs with the clock, its period, the bar, and the station', () => {
    expect(at(60, { station: 'red1' })).toMatchObject({ state: 'running', title: 'QUALIFICATION 5', plate: { clock: '1:38', per: 'TELEOP' }, station: { side: 'red', label: 'RED 1', position: '1', team: '99905', name: '' } });
    expect(at(60).bar).toHaveLength(3);
    expect(at(33)).toMatchObject({ state: 'skip', plate: { clock: '0:05', per: 'TRANSITION' } });
  });

  it('waits with the next match, its start, and the team due at this station', () => {
    const waiting = { ...schedule(0, 'scheduled'), teams: { '99904': 'Demo Team 4' } };
    const v = timerView(waiting, season, T0, { station: 'blue2', clockText });
    expect(v).toMatchObject({ state: 'waiting', title: 'UP NEXT', round: 'Q2', starts: { word: 'STARTS', time: 'T+7' }, bar: [], station: { label: 'BLUE 2', team: '99904', name: 'Demo Team 4' } });
    expect(timerView(waiting, season, T0)).toMatchObject({ station: null, plate: { clock: 'Q2', per: 'QUALIFICATION' } });
    expect(timerView(stateWith([]), season, T0).plate).toMatchObject({ clock: '', per: 'NO MATCH LOADED' });
    expect(timerView(stateWith([record(1, 'posted', ['99901'], ['99902'])], { playoffs: { bracket: { series: [], champion: 1 }, byMatch: {} } as never }), season, T0)).toMatchObject({ title: '', plate: { per: 'ALL MATCHES PLAYED' } });
  });

  it('shows no clock once the link is lost while a match runs, from three seconds on', () => {
    expect(at(60, { lostForMs: 2999 })).toMatchObject({ state: 'running', plate: { clock: '1:38' } });
    expect(at(60, { lostForMs: 3000 })).toMatchObject({ state: 'lost', plate: { clock: '', sec: '', dead: true } });
    expect(timerView(schedule(0, 'scheduled'), season, T0, { lostForMs: 60_000 }).state).toBe('waiting');
  });

  it('shows the stop with the time left when it saw it, and no time when it joined later', () => {
    const stopped = schedule(5, 'aborted', { startedAt: iso(start) });
    expect(at(90, { stoppedAt: { 'demo:qm5': start + 60_000 }, lostForMs: 60_000 }, stopped)).toMatchObject({ state: 'stop', plate: { clock: '1:38', dead: false } });
    expect(at(90, {}, stopped)).toMatchObject({ state: 'stop', plate: { clock: '', dead: true } });
  });

  it('marks a no-show beside the team, on the field and while waiting, and only at that station', () => {
    const mark = (state: typeof running, key: string) => {
      const r = state.matches.byKey[key]!;
      const sides = r.match.sides.map((s) => (s.id === 'red' ? { ...s, noShows: [{ team: s.teams[0]!, counts: 'zero' }] } : s));
      return { ...state, matches: { ...state.matches, byKey: { ...state.matches.byKey, [key]: { ...r, match: { ...r.match, sides } } } } };
    };
    const live = mark(running, 'demo:qm5');
    expect(timerView(live, season, start + 1000, { station: 'red1' }).station).toMatchObject({ team: '99905', noShow: true });
    expect(timerView(live, season, start + 1000, { station: 'red2' }).station?.noShow).toBeUndefined();
    expect(timerView(live, season, start + 1000, { station: 'blue1' }).station?.noShow).toBeUndefined();
    const waiting = mark(schedule(0, 'scheduled'), 'demo:qm2');
    expect(timerView(waiting, season, T0, { station: 'red1' }).station).toMatchObject({ team: '99902', noShow: true });
  });

  it('reads no station from an id with no position', () => {
    expect(stationView(running, 'red', null, null, labels)).toBeNull();
  });
});

describe('the Reconnecting band', () => {
  it('spaces its glyph from the words with a margin, so a flex band never runs them together', () => {
    const css = readFileSync(new URL('../shared/surface.css', import.meta.url), 'utf8');
    const rule = /\.fs-reconnect::before\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/margin-right:\s*0\.6em/);
    expect(rule).not.toMatch(/content:\s*'[^']*\s+'/);
  });
});
