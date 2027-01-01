import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SeasonPack } from '@openarena/schemas';
import { computeStandings, initialState } from '@openarena/domain';
import { publicState } from '../../apps/core/src/http.js';
import {
  CLOCK_LOST_AFTER_MS,
  RECONNECT_BAND_AFTER_MS,
  compareTeams,
  cycleSeconds,
  idlePlan,
  matchOnField,
  matchShort,
  matchStatusLine,
  matchTitle,
  median,
  nextMatchByTeam,
  pages,
  plainSides,
  rankingsView,
  returnLine,
  scoreView,
  showReconnecting,
  sideLabel,
  stationLabel,
  timerPlate,
  upcomingWithTimes,
} from '../shared/model.js';
import { clockView } from '../shared/clock.js';
import { ESTIMATE, LATE, LINKED_STANDBY, RECORD_LINE, SAYS, SCHEDULED, unofficialLabel } from '../shared/says.js';
import { Rotator } from '../shared/views.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const labels = [
  { id: 'red', label: 'Red' },
  { id: 'blue', label: 'Blue' },
];

describe('names and titles', () => {
  it('titles matches by level and number', () => {
    const r = record(12, 'scheduled', ['99901', '99902'], ['99903', '99904']);
    expect(matchTitle(r.match)).toBe('Qualification 12');
    expect(matchShort(r.match)).toBe('Q12');
    expect(matchTitle({ ...r.match, level: 'playoff', number: 1, set: 2 })).toBe('Playoff match 2');
    expect(matchTitle({ ...r.match, level: 'final', number: 1, set: 1 })).toBe('Final 1');
    expect(matchTitle({ ...r.match, level: 'playoff', number: 2, set: 3 })).toBe('Playoff match 3 (tie replay)');
    expect(matchShort({ ...r.match, level: 'playoff', number: 2, set: 3 })).toBe('M3 replay');
    expect(matchShort({ ...r.match, level: 'final', number: 1, set: 2 })).toBe('F2');
  });

  it('names a playoff side by its alliance after the side word', () => {
    const q = record(1, 'scheduled', ['99901', '99902'], ['99903', '99904']);
    const p = record(2, 'scheduled', ['99901', '99905'], ['99904', '99908']);
    p.match = { ...p.match, matchKey: 'sf1m1', level: 'playoff', set: 1, number: 1 };
    const s = stateWith([q, p], { playoffs: { byMatch: { sf1m1: { red: 1, blue: 4 } } } });
    expect(plainSides(s, p, labels).map((x) => x.label)).toEqual(['Red, alliance 1', 'Blue, alliance 4']);
    expect(plainSides(s, q, labels).map((x) => x.label)).toEqual(['Red', 'Blue']);
  });

  it('labels sides and stations from the program, with a plain fallback', () => {
    expect(sideLabel('red', labels)).toBe('Red');
    expect(sideLabel('table3')).toBe('Table3');
    expect(stationLabel('blue2', labels)).toBe('Blue 2');
  });

  it('sorts team numbers as numbers', () => {
    expect(['100', '9', '100B', '25'].sort(compareTeams)).toEqual(['9', '25', '100', '100B']);
  });
});

describe('the match on the field', () => {
  it('picks the requested field, else any field with a match', () => {
    const a = record(1, 'running', ['99901', '99902'], ['99903', '99904']);
    const s = stateWith([a]);
    expect(matchOnField(s)?.match.matchKey).toBe('demo:qm1');
    expect(matchOnField(s, '1')?.match.matchKey).toBe('demo:qm1');
    expect(matchOnField(s, '2')).toBeNull();
  });

  it('always has a status line', () => {
    for (const state of ['scheduled', 'loaded', 'running', 'scoring', 'underReview', 'committed', 'posted', 'aborted', 'replayPending', 'unknown']) {
      const line = matchStatusLine(record(1, state, [], []));
      expect(line.what.length).toBeGreaterThan(0);
    }
    expect(matchStatusLine(null)).toEqual(SAYS.noMatch);
    // Committed and waiting for its post: nothing final is on the screen yet.
    expect(matchStatusLine(record(1, 'committed', [], []))).toEqual(SAYS.committedHeld);
    expect(matchStatusLine(record(1, 'scoring', [], []))).toEqual(SAYS.scoring);
  });
});

describe('scores never say Winner before an official final', () => {
  const r = record(3, 'scoring', ['99901', '99902'], ['99903', '99904']);

  it('shows no score and no word before anything is entered', () => {
    const v = scoreView(stateWith([r]), r, {}, labels);
    expect(v.kind).toBe('none');
    expect(v.sides.map((s) => s.score)).toEqual([null, null]);
    expect(v.sides.map((s) => s.word)).toEqual(['', '']);
    expect(v.sides[0]?.teams[0]).toEqual({ number: '99901', name: 'Gearheads', surrogate: false });
  });

  it('reads Leading or Level on a live score', () => {
    const lead = scoreView(stateWith([r]), r, { 'demo:qm3': [{ id: 'red', score: 40 }, { id: 'blue', score: 31 }] }, labels);
    expect(lead.kind).toBe('live');
    expect(lead.sides.map((s) => s.word)).toEqual(['Leading', '']);
    const level = scoreView(stateWith([r]), r, { 'demo:qm3': [{ id: 'red', score: 20 }, { id: 'blue', score: 20 }] }, labels);
    expect(level.sides.map((s) => s.word)).toEqual(['Level', 'Level']);
  });

  it('ignores a live score once the match is back to setup', () => {
    const loaded = { ...r, state: 'loaded' };
    expect(scoreView(stateWith([loaded]), loaded, { 'demo:qm3': [{ id: 'red', score: 5 }] }).kind).toBe('none');
  });

  it('reads Leading on an unofficial final and names the record system', () => {
    const s = stateWith([r], {
      mode: { fieldMode: 'linked', fieldSystem: 'FTC Live', official: false },
      results: { 'demo:qm3': { matchKey: 'demo:qm3', official: false, source: 'manual', sides: [{ id: 'red', teams: [], score: 10 }, { id: 'blue', teams: [], score: 50 }] } },
    });
    const v = scoreView(s, r, {}, labels);
    expect(v.kind).toBe('unofficial');
    expect(v.sides.map((x) => x.word)).toEqual(['', 'Leading']);
    expect(v.label).toBe(unofficialLabel('FTC Live'));
  });

  it('reads Winner or Tie only on an official committed result', () => {
    const committed = { ...r, state: 'committed' };
    const s = stateWith([committed], {
      results: { 'demo:qm3': { matchKey: 'demo:qm3', official: true, source: 'openarena', sides: [{ id: 'red', teams: [], score: 60 }, { id: 'blue', teams: [], score: 45 }], result: { winner: 'red', tie: false } } },
    });
    const v = scoreView(s, committed, {}, labels);
    expect(v.kind).toBe('final');
    expect(v.sides.map((x) => [x.score, x.word])).toEqual([
      [60, 'Winner'],
      [45, ''],
    ]);
    expect(v.label).toBe(RECORD_LINE);
    const tie = stateWith([committed], {
      results: { 'demo:qm3': { matchKey: 'demo:qm3', official: true, source: 'openarena', sides: [{ id: 'red', teams: [], score: 45 }, { id: 'blue', teams: [], score: 45 }], result: { winner: null, tie: true } } },
    });
    expect(scoreView(tie, committed).sides.map((x) => x.word)).toEqual(['Tie', 'Tie']);
  });

  it('marks surrogates', () => {
    const sur = record(4, 'loaded', ['99901', '99902'], ['99903', '99904']);
    sur.match.sides[0]!.surrogates = ['99902'];
    expect(scoreView(stateWith([sur]), sur).sides[0]?.teams[1]?.surrogate).toBe(true);
  });
});

describe('pace of play', () => {
  it('takes the median of the last 8 real cycles and drops short and long ones', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    const starts = [0, 420, 840, 870, 1290, 1290 + 1300, 1290 + 1300 + 400];
    const recs = starts.map((s, i) => record(i + 1, 'posted', ['99901'], ['99902'], { startedAt: iso(T0 + s * 1000) }));
    // Cycles: 420, 420, 30 (dropped), 420, 1300 (dropped), 400.
    expect(cycleSeconds(stateWith(recs))).toBe(420);
    expect(cycleSeconds(stateWith([]))).toBeNull();
  });

  it('labels every upcoming time as an estimate or the published time', () => {
    const played = [0, 400, 800].map((s, i) => record(i + 1, 'posted', ['99901'], ['99902'], { startedAt: iso(T0 + s * 1000) }));
    const next = [4, 5, 6].map((n) => record(n, 'scheduled', ['99903'], ['99904']));
    const s = stateWith([...played, ...next]);
    const now = T0 + 900_000;
    const times = upcomingWithTimes(s, now);
    expect(times.map((t) => t.label)).toEqual([ESTIMATE, ESTIMATE, ESTIMATE]);
    // Never earlier than now; then one cycle apart.
    expect(times[0]?.atMs).toBe(Math.max(T0 + 1_200_000, now, Date.parse(next[0]!.match.scheduledStart)));
    expect((times[1]?.atMs ?? 0) - (times[0]?.atMs ?? 0)).toBe(Math.max(400_000, Date.parse(next[1]!.match.scheduledStart) - (times[0]?.atMs ?? 0)));
    const fresh = upcomingWithTimes(stateWith(next), now);
    expect(fresh.map((t) => t.label)).toEqual([SCHEDULED, SCHEDULED, SCHEDULED]);
    expect(fresh[0]?.atMs).toBe(Date.parse(next[0]!.match.scheduledStart));
  });

  it('says a published time that has passed is running late', () => {
    const next = stateWith([record(1, 'scheduled', ['99903'], ['99904'])]);
    expect(upcomingWithTimes(next, T0 + 59_000).map((t) => t.label)).toEqual([SCHEDULED]);
    expect(upcomingWithTimes(next, T0 + 60_000).map((t) => [t.label, t.atMs])).toEqual([[LATE, T0]]);
  });

  it('does not call a playoff match late when OpenArena made its time', () => {
    const r = record(1, 'scheduled', ['99903'], ['99904']);
    const s = stateWith([{ ...r, match: { ...r.match, level: 'playoff', set: 1 } }]);
    const own = { ...s, mode: { ...s.mode, fieldMode: 'allInOne' as const } };
    const linked = { ...s, mode: { ...s.mode, fieldMode: 'linked' as const } };
    expect(upcomingWithTimes(own, T0 + 59_000).map((t) => [t.label, t.atMs])).toEqual([[SCHEDULED, T0]]);
    expect(upcomingWithTimes(own, T0 + 600_000).map((t) => [t.label, t.atMs])).toEqual([[ESTIMATE, T0 + 600_000]]);
    expect(upcomingWithTimes(linked, T0 + 600_000).map((t) => t.label)).toEqual([LATE]);
  });

  it('has a pace of play when the schedule plans long gaps between matches', () => {
    const planned = (n: number, state: string, startedAt: string | null = null) => {
      const r = record(n, state, ['99901'], ['99902'], { startedAt });
      return { ...r, match: { ...r.match, scheduledStart: iso(T0 + (n - 1) * 26 * 60_000) } };
    };
    const s = stateWith([...[1, 2, 3].map((n) => planned(n, 'posted', iso(T0 + (n - 1) * 26 * 60_000 + 20_000))), planned(4, 'scheduled'), planned(5, 'scheduled')]);
    expect(cycleSeconds(s)).toBe(26 * 60);
    expect(upcomingWithTimes(s, T0 + 81 * 60_000).map((t) => t.label)).toEqual([ESTIMATE, ESTIMATE]);
    // A night between two matches is never a cycle.
    const next = record(2, 'posted', ['99901'], ['99902'], { startedAt: iso(T0 + 86_400_000) });
    const night = stateWith([planned(1, 'posted', iso(T0)), { ...next, match: { ...next.match, scheduledStart: iso(T0 + 86_400_000) } }]);
    expect(cycleSeconds(night)).toBeNull();
  });

  it('spaces late playoff matches as OpenArena planned them, whatever the pace in qualification was', () => {
    const at = (n: number, min: number) => {
      const r = record(n, 'scheduled', ['99901'], ['99902']);
      return { ...r, match: { ...r.match, matchKey: `sf${n}m1`, level: 'playoff', set: n, number: 1, scheduledStart: iso(T0 + min * 60_000) } };
    };
    const qual = (n: number, min: number) => {
      const r = record(n, 'posted', ['99901'], ['99902'], { startedAt: iso(T0 + min * 60_000) });
      return { ...r, match: { ...r.match, scheduledStart: iso(T0 + min * 60_000) } };
    };
    for (const quals of [[], [qual(1, 0), qual(2, 26), qual(3, 52)]]) {
      const s = stateWith([...quals, at(1, 90), at(2, 99), at(3, 120)]);
      expect(upcomingWithTimes(s, T0 + 60 * 60_000).map((t) => [t.label, t.atMs])).toEqual([90, 99, 120].map((m) => [SCHEDULED, T0 + m * 60_000]));
      expect(upcomingWithTimes(s, T0 + 127 * 60_000).map((t) => [t.label, t.atMs])).toEqual([127, 136, 157].map((m) => [ESTIMATE, T0 + m * 60_000]));
    }
  });

  it('does not count planned playoff breaks as the pace of play', () => {
    // Four alliances, every match on plan: a break of 15 minutes and more before matches 3 and 4.
    const plan = [0, 9, 32, 50, 68];
    const s = stateWith(
      plan.map((min, i) => {
        const r = record(i + 1, i < 3 ? 'posted' : 'scheduled', ['99901'], ['99902'], i < 3 ? { startedAt: iso(T0 + min * 60_000) } : {});
        return { ...r, match: { ...r.match, matchKey: `sf${i + 1}m1`, level: 'playoff', set: i + 1, number: 1, scheduledStart: iso(T0 + min * 60_000) } };
      }),
    );
    expect(upcomingWithTimes(s, T0 + 36 * 60_000).map((t) => [t.label, t.atMs])).toEqual([50, 68].map((m) => [SCHEDULED, T0 + m * 60_000]));
    expect(upcomingWithTimes(s, T0 + 52 * 60_000).map((t) => [t.label, t.atMs])).toEqual([52, 70].map((m) => [ESTIMATE, T0 + m * 60_000]));
  });

  it('puts a loaded match first', () => {
    const s = stateWith([record(1, 'scheduled', ['99901'], ['99902']), record(2, 'loaded', ['99903'], ['99904'])]);
    expect(upcomingWithTimes(s, T0).map((t) => t.record.match.number)).toEqual([2, 1]);
  });

  it('gives each team its next match only', () => {
    const s = stateWith([record(1, 'posted', ['99901'], ['99902']), record(2, 'scheduled', ['99902', '99901'], ['99903', '99904']), record(3, 'scheduled', ['99901', '99903'], ['99905', '99906'])]);
    const rows = nextMatchByTeam(s, T0, labels);
    expect(rows.map((r) => [r.team, r.short, r.sideLabel])).toEqual([
      ['99901', 'Q2', 'Red'],
      ['99902', 'Q2', 'Red'],
      ['99903', 'Q2', 'Blue'],
      ['99904', 'Q2', 'Blue'],
      ['99905', 'Q3', 'Blue'],
      ['99906', 'Q3', 'Blue'],
    ]);
    expect(rows[0]?.name).toBe('Gearheads');
  });
});

describe('rankings and idle screens', () => {
  const standings = {
    asOfMatch: 'demo:qm1',
    official: true,
    randomSeed: 'x',
    rows: [
      { rank: 2, team: '99902', matchesCounted: 1, wins: 0, losses: 1, ties: 0, rankingScore: 0.5, tiebreakers: {} },
      { rank: 1, team: '99901', matchesCounted: 1, wins: 1, losses: 0, ties: 0, rankingScore: 3, tiebreakers: {} },
    ],
  };

  it('shows what each season ranks by, under its name', () => {
    const packs = new URL('../../packages/schemas/data/packs/', import.meta.url);
    const shown = Object.fromEntries(readdirSync(packs).map((f) => {
      const pack = JSON.parse(readFileSync(new URL(f, packs), 'utf8')) as SeasonPack;
      // Red wins 210 to 95, in a season with ranking points 3 to 0.
      const side = (id: string, team: string, total: number, won: number) => ({ id, teams: [team], score: total, disqualified: [], surrogates: [], rankingPoints: pack.ranking.rankingPointRules.length ? { win: won } : {}, aggregates: { total } });
      const result = { matchKey: 'qm1', sides: [side('red', '99901', 210, 3), side('blue', '99902', 95, 0)], result: { winner: 'red', tie: false } } as never;
      const s = initialState();
      s.mode = { ...s.mode, fieldMode: 'allInOne' };
      s.rankings.standings = computeStandings(pack, [result], ['99901', '99902'], { seed: 'x', asOfMatch: 'qm1', official: true });
      const v = rankingsView(publicState(s, {}, pack) as never)!;
      return [f.replace('.json', ''), [v.word, ...v.rows.map((r) => `${r.team} ${r.score}`)]];
    }));
    expect(shown).toEqual({
      'demo-fictional-ftc': ['RP', '99901 3.00', '99902 0.00'],
      'fictional-demo': ['RP', '99901 3', '99902 0'],
      'frc-2026-alliance-score': ['AVG SCORE', '99901 210.00', '99902 95.00'],
      'frc-2026-rebuilt': ['RP', '99901 3.00', '99902 0.00'],
      'ftc-2026-27-biobuzz': ['RP', '99901 3.00', '99902 0.00'],
    });
  });

  it('orders rows by rank and carries the record line', () => {
    const s = stateWith([record(1, 'posted', ['99901'], ['99902'])], { rankings: { standings } });
    const v = rankingsView(s);
    expect(v?.rows.map((r) => [r.rank, r.team, r.name, r.score, r.record])).toEqual([
      [1, '99901', 'Gearheads', '3.00', '1-0-0'],
      [2, '99902', 'Bolt Brigade', '0.50', '0-1-0'],
    ]);
    expect(v?.label).toBe(RECORD_LINE);
    expect(v?.asOf).toBe('After Qualification 1');
    expect(rankingsView(stateWith([]))).toBeNull();
  });

  it('labels standings that are not the record', () => {
    const s = stateWith([], { rankings: { standings: { ...standings, official: false } }, mode: { fieldMode: 'linked', fieldSystem: 'FTC Live', official: false } });
    expect(rankingsView(s)?.label).toBe(unofficialLabel('FTC Live'));
  });

  it('says why when there is nothing to show', () => {
    expect(idlePlan(stateWith([])).standby).toEqual(SAYS.noSchedule);
    expect(idlePlan(stateWith([], { meta: { stream: null, lastSeq: 0, eventKey: 'unconfigured', program: 'ftc' } })).standby).toEqual(SAYS.noEvent);
    // The Events home's lobby: no event is open.
    expect(idlePlan(stateWith([], { meta: { stream: null, lastSeq: 0, eventKey: 'home', program: 'ftc' } })).standby).toEqual(SAYS.noEvent);
    expect(idlePlan(stateWith([], { mode: { fieldMode: 'linked', fieldSystem: null, official: false } })).standby).toEqual(LINKED_STANDBY);
    expect(idlePlan(stateWith([record(1, 'posted', ['99901'], ['99902'])])).standby).toEqual(SAYS.noMatch);
    expect(idlePlan(stateWith([record(1, 'scheduled', ['99901'], ['99902'])])).panels).toEqual(['next']);
  });

  it('pages lists', () => {
    expect(pages([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(pages([], 3)).toEqual([]);
  });

  it('counts a status card down to its return time', () => {
    const card = { returnAt: iso(T0 + 252_000) };
    expect(returnLine(card, T0, () => '9:04 AM')).toBe('Back in 4:12');
    expect(returnLine(card, T0 + 300_000, () => '9:04 AM')).toBe('Back at 9:04 AM');
    expect(returnLine({ returnAt: iso(T0 + 2 * 3600_000) }, T0, () => '11:00 AM')).toBe('Back at 11:00 AM');
    expect(returnLine({ returnAt: null }, T0)).toBe('');
  });
});

describe('field timer plate', () => {
  const timing = {
    periods: [
      { id: 'auto', label: 'AUTO', startSec: 0, endSec: 30, robotPhase: 'auto' as const },
      { id: 'transition', label: 'Transition', startSec: 30, endSec: 38, robotPhase: null },
      { id: 'teleop', label: 'TELEOP', startSec: 38, endSec: 158, robotPhase: 'teleop' as const },
    ],
    clockAxis: { direction: 'down' as const, zeroAt: 'matchEnd' as const, playSeconds: 150, skipsPeriods: ['transition'] },
  };
  const start = T0;
  const run = record(1, 'running', ['99901'], ['99902'], { startedAt: iso(start) });

  it('waits with a reason when no match is loaded', () => {
    expect(timerPlate(null, null, 0)).toMatchObject({ state: 'waiting', line: SAYS.noMatch });
  });

  it('shows the period while running and the transition by name', () => {
    expect(timerPlate(run, clockView(timing, run, start + 5000), 0)).toMatchObject({ state: 'running', word: 'AUTO' });
    expect(timerPlate(run, clockView(timing, run, start + 33_000), 0)).toMatchObject({ state: 'skip', word: 'Transition' });
  });

  it('says the link is lost after the feed has been down a few seconds', () => {
    expect(timerPlate(run, clockView(timing, run, start + 5000), CLOCK_LOST_AFTER_MS - 1).state).toBe('running');
    expect(timerPlate(run, clockView(timing, run, start + 5000), CLOCK_LOST_AFTER_MS)).toMatchObject({ state: 'lost', line: SAYS.linkLost });
  });

  it('says the link is lost only while a match runs: no match, a stopped match, or one being scored keep their plate', () => {
    const long = CLOCK_LOST_AFTER_MS * 10;
    expect(timerPlate(null, null, long).state).toBe('waiting');
    const aborted = { ...run, state: 'aborted' };
    expect(timerPlate(aborted, clockView(timing, aborted, start + 5000), long).state).toBe('stop');
    const scoring = { ...run, state: 'scoring' };
    expect(timerPlate(scoring, clockView(timing, scoring, start + 200_000), long).state).toBe('over');
    const loaded = record(2, 'loaded', [], []);
    expect(timerPlate(loaded, clockView(timing, loaded, start), long).state).toBe('pre');
  });

  it('shows STOP after an abort and the reason after the match', () => {
    const aborted = { ...run, state: 'aborted' };
    expect(timerPlate(aborted, clockView(timing, aborted, start + 5000), 0)).toMatchObject({ state: 'stop', line: SAYS.aborted });
    const scoring = { ...run, state: 'scoring' };
    expect(timerPlate(scoring, clockView(timing, scoring, start + 200_000), 0)).toMatchObject({ state: 'over', line: SAYS.scoring });
    const loaded = record(2, 'loaded', [], []);
    expect(timerPlate(loaded, clockView(timing, loaded, start), 0)).toMatchObject({ state: 'pre', word: 'Setting up', line: SAYS.loaded });
  });
});

describe('panel rotation', () => {
  it('turns one panel per dwell and keeps its place when the list changes', () => {
    const r = new Rotator(1000);
    expect(r.current(['a', 'b'], 0)).toBe('a');
    expect(r.current(['a', 'b'], 999)).toBe('a');
    expect(r.current(['a', 'b'], 1000)).toBe('b');
    expect(r.current(['x', 'b', 'c'], 1500)).toBe('b');
    expect(r.current(['x', 'b', 'c'], 2000)).toBe('c');
    expect(r.current(['x', 'b', 'c'], 3000)).toBe('x');
    expect(r.current([], 3100)).toBeNull();
  });
});

describe('the Reconnecting band', () => {
  it('stays hidden through a brief blip and shows once the feed has been down past 3 s', () => {
    expect(RECONNECT_BAND_AFTER_MS).toBe(3000);
    expect(showReconnecting({ status: 'live', lostForMs: 0 })).toBe(false);
    expect(showReconnecting({ status: 'reconnecting', lostForMs: 500 })).toBe(false);
    expect(showReconnecting({ status: 'reconnecting', lostForMs: 3000 })).toBe(false);
    expect(showReconnecting({ status: 'reconnecting', lostForMs: 3001 })).toBe(true);
    // A first connect that never came up shows it too; a live feed never does, however long it was down before.
    expect(showReconnecting({ status: 'connecting', lostForMs: 3001 })).toBe(true);
    expect(showReconnecting({ status: 'live', lostForMs: 60_000 })).toBe(false);
  });
});

describe('a fun match and the times of the counted ones', () => {
  it('moves no estimate', () => {
    const played = [0, 20].map((min, i) => record(i + 1, 'posted', ['99901'], ['99902'], { startedAt: iso(T0 + min * 60_000) }));
    const next = record(3, 'scheduled', ['99903'], ['99904']);
    next.match.scheduledStart = iso(T0 + 40 * 60_000);
    const fun = record(9, 'running', ['99901'], ['99902'], { startedAt: iso(T0 + 30 * 60_000) });
    fun.match = { ...fun.match, matchKey: 'fun', level: 'practice' };
    expect(upcomingWithTimes(stateWith([...played, next, fun]), T0 + 31 * 60_000, null)[0]!.atMs).toBe(T0 + 40 * 60_000);
  });
});
