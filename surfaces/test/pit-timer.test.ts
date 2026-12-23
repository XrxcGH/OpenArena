/**
 * The pit screen's now strip, on-deck card, schedule, and rankings pages,
 * and the field timer's plates: running with a station chip, waiting with
 * the next match at this station, link lost, and stopped with time left.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import demo from '@openarena/schemas/data/packs/demo-fictional-ftc.json';
import type { Timing } from '../shared/clock.js';
import { PIT_LIST_ROWS, PIT_RANK_ROWS, PIT_SCHEDULE_ROWS, fieldLabel, type MatchResult } from '../shared/model.js';
import { ARENA_WORDS, ESTIMATE, PIT_WORDS, SAYS, SCHEDULED, TIMER_WORDS, allianceTag, stationNextLine } from '../shared/says.js';
import { deckCard, nowCard, pitListPages, pitTurns, rankingsNote, rankingsPages, scheduleView } from '../pit/pit-view.js';
import { stationChip, timerView } from '../timer/timer-view.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const timing = { periods: demo.periods, clockAxis: demo.clockAxis } as unknown as Timing;
const labels = [
  { id: 'red', label: 'Red' },
  { id: 'blue', label: 'Blue' },
];
const season = { pack: timing, profile: { sides: labels } };
const clockText = (ms: number) => `t+${Math.round((ms - T0) / 60_000)}`;
const start = T0 + 60 * 60_000;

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

describe('the turns of the left part of the pit screen', () => {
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

describe('the pit now strip', () => {
  it('shows the running match with its period, live score, and clock', () => {
    const state = schedule(2, 'running', { startedAt: iso(start) });
    const live = { 'demo:qm2': [{ id: 'red', score: 87 }, { id: 'blue', score: 64 }] };
    const card = nowCard(state, start + 98_000, { timing, live, labels, clockText });
    expect(card).toMatchObject({ kind: 'match', label: `Now \u00b7 TELEOP \u00b7 ${PIT_WORDS.scoreUnofficial}`, short: 'Q2', time: '1:00', timeLabel: '' });
    expect(card.sides).toEqual([
      { id: 'red', label: 'Red', word: 'Red', alliance: null, score: 87 },
      { id: 'blue', label: 'Blue', word: 'Blue', alliance: null, score: 64 },
    ]);
  });

  it('says setting up with the match length, and stopped with the time left', () => {
    const loaded = nowCard(schedule(2, 'loaded'), start, { timing, labels, clockText });
    expect(loaded).toMatchObject({ label: `Now \u00b7 ${ARENA_WORDS.settingUp}`, sides: null, time: '2:30', timeLabel: ARENA_WORDS.matchLength });
    const aborted = schedule(2, 'aborted', { startedAt: iso(start) });
    expect(nowCard(aborted, start + 90_000, { timing, labels, clockText, stopped: { 'demo:qm2': start + 60_000 } })).toMatchObject({ label: `Now \u00b7 ${ARENA_WORDS.stopped}`, time: '1:38', timeLabel: ARENA_WORDS.timeLeft });
    expect(nowCard(aborted, start + 90_000, { timing, labels, clockText })).toMatchObject({ time: '', timeLabel: '' });
  });

  it('holds a committed match under review with the last live score marked unofficial, never the committed score', () => {
    const base = schedule(2, 'committed', { startedAt: iso(start) });
    const state = { ...base, results: { ...base.results, 'demo:qm2': result('demo:qm2', 90, 60) } };
    const live = { 'demo:qm2': [{ id: 'red', score: 85 }, { id: 'blue', score: 60 }] };
    const card = nowCard(state, start + 200_000, { timing, live, labels, clockText });
    expect(card.label).toBe(`Now · ${ARENA_WORDS.committed} · ${PIT_WORDS.scoreUnofficial}`);
    expect(card.sides?.map((s) => s.score)).toEqual([85, 60]);
    expect(nowCard(state, start + 200_000, { timing, labels, clockText }).sides).toBeNull();
  });

  it('tells scorers still entering from the head referee reviewing and a committed score', () => {
    const label = (state: string) => nowCard(schedule(2, state, { startedAt: iso(start) }), start + 200_000, { timing, labels, clockText }).label;
    expect(label('scoring')).toBe('Now \u00b7 Scorers entering');
    expect(label('underReview')).toBe('Now \u00b7 Under review');
    expect(label('committed')).toBe('Now \u00b7 Committed');
  });

  it('says the score is unofficial or practice does not count before it names a state or a long field', () => {
    const live = { 'demo:qm2': [{ id: 'red', score: 85 }, { id: 'blue', score: 60 }] };
    const label = (state: string, field: string, level = 'qualification') => {
      const base = schedule(2, state, { startedAt: iso(start) });
      base.matches.byKey['demo:qm2']!.match.level = level;
      base.matches.onField['2'] = 'demo:qm3';
      base.event = { name: 'Demo Regional', fields: [{ fieldId: '1', label: field }, { fieldId: '2', label: 'Field 2' }] };
      return nowCard(base, start + 98_000, { timing, live, labels, clockText }).label;
    };
    for (const state of ['running', 'scoring', 'underReview', 'committed']) {
      expect(label(state, 'North practice field')).toBe('Now \u00b7 North practice field \u00b7 Score unofficial');
      expect(label(state, 'North practice field', 'practice')).toBe('Now \u00b7 Practice \u00b7 does not count');
      expect(label(state, 'The field beside the north door')).toBe('Now \u00b7 Score unofficial');
    }
    expect(label('underReview', 'Field 1')).toBe('Now \u00b7 Field 1 \u00b7 Under review \u00b7 Score unofficial');
    expect(label('loaded', 'The practice field beside the north door')).toBe('Now \u00b7 Setting up');
  });

  it('shows the last result with Final between matches', () => {
    const card = nowCard(schedule(0, 'scheduled'), T0, { timing, labels, clockText });
    expect(card).toMatchObject({ kind: 'last', label: `${PIT_WORDS.lastResult} \u00b7 ${ARENA_WORDS.final}`, short: 'Q1' });
    expect(card.sides?.map((s) => s.score)).toEqual([87, 64]);
  });

  it('says who won by disqualification on the last result', () => {
    const base = schedule(0, 'scheduled');
    const dq = { ...base.results['demo:qm1']!, outcome: { winner: 'blue', tie: false, reason: 'disqualification' as const } };
    const card = nowCard({ ...base, results: { ...base.results, 'demo:qm1': dq } }, T0, { timing, labels, clockText });
    expect(card.label).toBe(`${PIT_WORDS.lastResult} \u00b7 Blue wins by disqualification`);
  });

  it("puts the host's status card first, with its return line", () => {
    const state = { ...schedule(2, 'running', { startedAt: iso(start) }), alerts: { emergency: null, statusCard: { kind: 'lunch', message: 'Back after lunch.', returnAt: iso(start + 30 * 60_000) } } };
    expect(nowCard(state, start, { timing, labels, clockText })).toMatchObject({ kind: 'card', label: 'Lunch \u00b7 Back in 30:00', line: 'Back after lunch.', time: '', timeLabel: '' });
  });

  it('says no match is loaded when there is nothing to show', () => {
    expect(nowCard(stateWith([]), T0, { clockText })).toMatchObject({ kind: 'none', line: SAYS.noMatch.what });
  });
});

describe('the pit on-deck card and schedule', () => {
  it('names the first match not on the field, with its time and kind', () => {
    const state = schedule(2, 'running', { startedAt: iso(start) });
    expect(deckCard(state, T0, { clockText })).toEqual({ label: `${ARENA_WORDS.onDeck} \u00b7 ${ARENA_WORDS.reportToQueuing}`, short: 'Q3', time: clockText(T0 + 14 * 60_000), timeLabel: SCHEDULED });
    expect(deckCard(stateWith([record(1, 'posted', ['99901'], ['99902'])]), T0, { clockText })).toBeNull();
  });

  it('lists the matches not on the field, the on-deck one marked, capped at the dense rows', () => {
    const view = scheduleView(schedule(2, 'running', { startedAt: iso(start) }), start, { labels, clockText });
    expect(view.rows).toHaveLength(PIT_SCHEDULE_ROWS);
    expect(view.rows.map((r) => r.short).slice(0, 3)).toEqual(['Q3', 'Q4', 'Q5']);
    expect(view.rows.map((r) => r.here)).toEqual([true, ...Array(PIT_SCHEDULE_ROWS - 1).fill(false)]);
    expect(view.rows[0]?.sides).toEqual([
      { id: 'red', teams: ['99903', '99902'], alliance: null },
      { id: 'blue', teams: ['99903', '99904'], alliance: null },
    ]);
    expect(view.note).toBe('Field 1 \u00b7 Q3 on deck');
    expect(view.sides).toEqual(labels);
    expect(view.teams).toBe(2);
    expect(view.timesNote).toBe('Scheduled times');
  });

  it('reads the field name the host gave it', () => {
    const state = stateWith([], { event: { name: 'Demo Regional', fields: [{ fieldId: '2', label: 'North field' }] } });
    expect(fieldLabel(state, '2')).toBe('North field');
    expect(fieldLabel(state, '3')).toBe('Field 3');
  });
});

describe('the pit in the playoffs', () => {
  /** Playoff matches 1 to 3 on field 1: 1 posted, 2 in `state`, 3 scheduled, with the alliances by match. */
  function playoffs(state: string, extra: Record<string, unknown> = {}) {
    const m = (n: number, st: string, x: Record<string, unknown> = {}) => {
      const r = record(n, st, ['99901', '99902'], ['99903', '99904'], x);
      return { ...r, match: { ...r.match, matchKey: `demo:pl${n}`, level: 'playoff', set: n } };
    };
    const recs = [m(1, 'posted'), m(2, state, extra), m(3, 'scheduled')];
    return stateWith(recs, {
      results: { 'demo:pl1': result('demo:pl1', 87, 64) },
      event: { name: 'Demo Regional', fields: [{ fieldId: '1', label: 'Field 1' }] },
      playoffs: { byMatch: { 'demo:pl1': { red: 1, blue: 4 }, 'demo:pl2': { red: 2, blue: 3 }, 'demo:pl3': { red: 1, blue: 2 } } },
    });
  }

  it('names the alliance on the now card, with the side word and the tag apart', () => {
    const state = playoffs('running', { startedAt: iso(start) });
    const live = { 'demo:pl2': [{ id: 'red', score: 40 }, { id: 'blue', score: 30 }] };
    const card = nowCard(state, start + 98_000, { timing, live, labels, clockText });
    expect(card.sides).toEqual([
      { id: 'red', label: 'Red, alliance 2', word: 'Red', alliance: 2, score: 40 },
      { id: 'blue', label: 'Blue, alliance 3', word: 'Blue', alliance: 3, score: 30 },
    ]);
  });

  it('names the alliance on the last result between matches', () => {
    const card = nowCard(playoffs('scheduled'), T0, { timing, labels, clockText });
    expect(card.kind).toBe('last');
    expect(card.sides).toEqual([
      { id: 'red', label: 'Red, alliance 1', word: 'Red', alliance: 1, score: 87 },
      { id: 'blue', label: 'Blue, alliance 4', word: 'Blue', alliance: 4, score: 64 },
    ]);
  });

  it('gives each schedule row its alliance numbers', () => {
    const view = scheduleView(playoffs('scheduled'), T0, { labels, clockText });
    expect(view.rows.map((r) => r.sides.map((s) => s.alliance))).toEqual([
      [2, 3],
      [1, 2],
    ]);
    expect(allianceTag(2)).toBe('A2');
  });
});

describe('the pit rankings', () => {
  const rows = Array.from({ length: 14 }, (_, i) => ({ rank: i + 1, team: String(99901 + i), rankingScore: 3 - i / 10, wins: 2, losses: 1, ties: 0, matchesCounted: 3 }));
  const state = { ...schedule(2, 'loaded'), rankings: { standings: { rows, asOfMatch: 'demo:qm1', official: true } } };

  it('pages by the dense rows and flags the top three', () => {
    const ranks = rankingsPages(state);
    expect(ranks?.pages.map((p) => p.length)).toEqual([PIT_RANK_ROWS, 2]);
    expect(ranks?.pages[0]?.slice(0, 4).map((r) => r.top)).toEqual([true, true, true, false]);
    expect(ranks?.pages[0]?.[0]).toMatchObject({ rank: 1, team: '99901', score: '3.00', record: '2-1-0' });
    expect(ranks?.asOf).toBe('After Q1');
    expect(rankingsNote('After Q1', 0, 2)).toBe('After Q1 \u00b7 1 of 2');
    expect(rankingsNote('After Q1', 0, 1)).toBe('After Q1');
  });

  it('is null before the first match is committed', () => {
    expect(rankingsPages(schedule(2, 'loaded'))).toBeNull();
  });
});

describe('the pit list', () => {
  const world = (n: number, area = (_i: number) => 'Gym') =>
    stateWith([], { teams: { ...Object.fromEntries(Array.from({ length: n }, (_, i) => [String(101 + i), `Team ${i}`])) }, pits: { byTeam: Object.fromEntries(Array.from({ length: n }, (_, i) => [String(100 + n - i), { area: area(i), pit: `A${i + 1}` }])) } });

  it('is empty while the list is off, or no team has a pit', () => {
    expect(pitListPages(stateWith([]), false).pages).toEqual([]);
    expect(pitListPages(stateWith([], { pits: { byTeam: {} } }), true).pages).toEqual([]);
  });

  it('goes by team number, with names while two pages hold them, then twice the teams on a row', () => {
    const few = pitListPages(world(12), false);
    expect(few).toMatchObject({ names: true, across: 1, missing: false });
    expect(few.pages.map((p) => p.teams.length)).toEqual([PIT_LIST_ROWS, 2]);
    expect(few.pages[0]).toMatchObject({ area: '', teams: [{ team: '101', name: 'Team 0', pit: 'A12' }, { team: '102' }, { team: '103' }, {}, {}, {}, {}, {}, {}, {}] });
    expect(pitListPages(world(60), false)).toMatchObject({ names: false, across: 2, pages: { length: 3 } });
    expect(pitListPages(world(40), true)).toMatchObject({ names: true, across: 2, pages: { length: 2 } });
    expect(pitListPages(world(70), true)).toMatchObject({ names: false, across: 4, pages: { length: 2 } });
  });

  it('keeps the names when leaving them out would not save a page', () => {
    const three = pitListPages(world(24, (i) => `Room ${(i % 3) + 1}`), false);
    expect(three).toMatchObject({ names: true, across: 1, pages: { length: 3 } });
    expect(pitListPages(world(36, (i) => `Room ${(i % 3) + 1}`), false)).toMatchObject({ names: false, across: 2, pages: { length: 3 } });
  });

  it('gives each area its own pages, and says when a team is missing', () => {
    const two = pitListPages(world(14, (i) => (i % 2 ? 'Hall 10' : 'Hall 2')), false);
    expect(two.pages.map((p) => [p.area, p.teams.length])).toEqual([['Hall 2', 7], ['Hall 10', 7]]);
    const state = world(5);
    expect(pitListPages({ ...state, teams: { ...state.teams, '99999': 'Late Team' } }, false).missing).toBe(true);
  });
});

describe('the field timer', () => {
  const running = schedule(5, 'running', { startedAt: iso(start) });

  it('runs with the period word, the clock, the next period, the rail, and the station chip', () => {
    const v = timerView(running, season, start + 60_000, { station: 'red1' });
    expect(v).toMatchObject({ state: 'running', field: 'Field 1', title: 'Qualification 5', word: 'TELEOP', tone: 'accent', clock: '1:38', what: SAYS.running.what, todo: '' });
    expect(v.chip).toEqual({ side: 'red', label: 'Red 1', team: '99905', name: '' });
    expect(v.rail?.current).toBe(2);
    expect(timerView(running, season, start + 20_000).todo).toBe('TELEOP next');
  });

  it('counts a skipped period down on its own and keeps the match clock under it', () => {
    const v = timerView(running, season, start + 33_000);
    expect(v).toMatchObject({ state: 'skip', clock: '0:05', clockLabel: `${TIMER_WORDS.matchClock} 2:00`, todo: 'TELEOP in 0:05' });
  });

  it('waits with the next match at this station and the team due there, and no operator line', () => {
    const state = { ...schedule(0, 'scheduled'), teams: { '99906': 'Demo Team 6' } };
    const v = timerView(state, season, T0, { station: 'blue2' });
    expect(v).toMatchObject({ state: 'waiting', word: TIMER_WORDS.waiting, icon: 'clock', title: 'Demo Regional', clock: '', what: SAYS.noMatch.what, todo: '', rail: null });
    expect(v.next).toEqual({ label: ARENA_WORDS.nextOnStation, title: 'Qualification 2', atMs: T0 + 7 * 60_000, line: stationNextLine(SCHEDULED, '99904', 'Blue 2') });
    expect(v.chip).toEqual({ side: 'blue', label: 'Blue 2', team: '99904', name: '' });
    expect(timerView(state, season, T0, { station: 'red1' }).chip?.team).toBe('99902');
  });

  it('waits with the next match on the field when it has no station, and keeps the desk line', () => {
    const v = timerView(schedule(0, 'scheduled'), season, T0);
    expect(v.next).toMatchObject({ label: ARENA_WORDS.upNext, title: 'Qualification 2', line: SCHEDULED });
    expect(v.todo).toBe(SAYS.noMatch.todo);
    expect(v.chip).toBeNull();
  });

  it('keeps counting once the feed is gone mid-match, says the link is lost, and never says the match is in progress', () => {
    const v = timerView(running, season, start + 60_000, { station: 'red1', lostForMs: 5000 });
    expect(v).toMatchObject({ state: 'lost', word: TIMER_WORDS.linkLost, icon: 'bang', clock: '1:38', clockLabel: 'TELEOP \u00b7 Match clock', what: SAYS.linkLost.what, todo: SAYS.linkLost.todo, rail: null });
    expect(JSON.stringify(v)).not.toContain(SAYS.running.what);
    expect(timerView(running, season, start + 61_000, { lostForMs: 6000 }).clock).toBe('1:37');
    // A skipped period still counts itself down, over the match clock.
    expect(timerView(running, season, start + 33_000, { lostForMs: 5000 })).toMatchObject({ state: 'lost', clock: '0:05', clockLabel: `Transition \u00b7 ${TIMER_WORDS.matchClock} 2:00` });
    // At the end it stays at 0:00 and still says the link is lost.
    expect(timerView(running, season, start + 600_000, { lostForMs: 500_000 })).toMatchObject({ state: 'lost', clock: '0:00', word: TIMER_WORDS.linkLost });
    expect(timerView(running, season, start + 60_000, { lostForMs: 1000 }).state).toBe('running');
    // At exactly the threshold the plate turns: the reconnect band and the link-lost plate come up together.
    expect(timerView(running, season, start + 60_000, { lostForMs: 3000 }).state).toBe('lost');
  });

  it('never says link lost with no match running: a waiting or stopped timer keeps its plate when the feed drops', () => {
    expect(timerView(schedule(0, 'scheduled'), season, T0, { station: 'red1', lostForMs: 60_000 }).state).toBe('waiting');
    const stopped = schedule(5, 'aborted', { startedAt: iso(start) });
    expect(timerView(stopped, season, start + 90_000, { lostForMs: 60_000 }).state).toBe('stop');
  });

  it('shows STOP with the time left when it saw the stop, and no time when it joined later', () => {
    const stopped = schedule(5, 'aborted', { startedAt: iso(start) });
    expect(timerView(stopped, season, start + 90_000, { stoppedAt: { 'demo:qm5': start + 60_000 } })).toMatchObject({ state: 'stop', word: ARENA_WORDS.stop, icon: 'x', clock: '1:38', clockLabel: ARENA_WORDS.timeLeft });
    expect(timerView(stopped, season, start + 90_000)).toMatchObject({ state: 'stop', clock: '', clockLabel: '' });
  });

  it('shows setting up with a quiet match length', () => {
    expect(timerView(schedule(5, 'loaded'), season, T0)).toMatchObject({ state: 'pre', word: ARENA_WORDS.settingUp, tone: 'quiet', clock: '2:30', clockQuiet: true, clockLabel: ARENA_WORDS.matchLength });
  });

  it('marks a no-show beside the team, on the field and while waiting, and only at that station', () => {
    const mark = (state: typeof running, key: string) => {
      const r = state.matches.byKey[key]!;
      const sides = r.match.sides.map((s) => (s.id === 'red' ? { ...s, noShows: [{ team: s.teams[0]!, counts: 'zero' }] } : s));
      return { ...state, matches: { ...state.matches, byKey: { ...state.matches.byKey, [key]: { ...r, match: { ...r.match, sides } } } } };
    };
    const live = mark(running, 'demo:qm5');
    expect(timerView(live, season, start + 1000, { station: 'red1' }).chip).toMatchObject({ team: '99905', noShow: true });
    expect(timerView(live, season, start + 1000, { station: 'red2' }).chip?.noShow).toBeUndefined();
    expect(timerView(live, season, start + 1000, { station: 'blue1' }).chip?.noShow).toBeUndefined();
    const waiting = mark(schedule(0, 'scheduled'), 'demo:qm2');
    expect(timerView(waiting, season, T0, { station: 'red1' }).chip).toMatchObject({ team: '99902', noShow: true });
  });

  it('reads no chip from a station id with no position', () => {
    expect(stationChip(running, 'red', null, null, labels)).toBeNull();
  });

  it('labels estimates as estimates', () => {
    expect(stationNextLine(ESTIMATE, 'Demo Team 6', 'Red 2')).toBe('Estimate \u00b7 Demo Team 6 at Red 2');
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

describe('the field timer under the Reconnecting band', () => {
  it('keeps its bottom line above the band on every plate but link lost, which clears it with its own band', () => {
    const css = readFileSync(new URL('../timer/timer.css', import.meta.url), 'utf8');
    expect(css).toMatch(/body:has\(#reconnect:not\(\.fs-hidden\)\) \.arena\.timer:not\(\[data-state='lost'\]\) \{ padding-bottom: calc\(var\(--d-margin\) \+ 72 \* var\(--px\)\); \}/);
    expect(css).toMatch(/\.arena\.timer\[data-state='lost'\] \{ padding-top: calc\(48 \* var\(--px\) \+ var\(--d-margin\)\); padding-bottom: calc\(48 \* var\(--px\) \+ var\(--d-margin\)\); \}/);
  });
});
