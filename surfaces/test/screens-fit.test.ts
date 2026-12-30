/**
 * Every line of text on the audience display, the pit, the field timer, and
 * the station timer can be read in full, whatever the match is doing: the real
 * pages in a real browser, with five-digit teams, three-digit scores, and long
 * names. It takes about three minutes. Set LAYOUT_SHOTS to a folder to
 * keep a picture of each. Skipped only where no Chrome or Edge is installed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EMERGENCY_DEFAULT_TEXT, buildCommit, computeSideScores, emptyBreakdown } from '@openarena/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MatchRecord, PublicState } from '../shared/model.js';
import { findBrowser, startDisplay, type Display, type Page, type Shown } from './browser.js';
import { stateWith } from './fixtures.js';
import { barNames, textProblems } from './text-fit.js';
import { cardPoints } from '../../apps/core/src/score-cards.js';
import { publicSeason } from '../../apps/core/src/season.js';

const readPack = (id: string) => JSON.parse(readFileSync(new URL(`../../packages/schemas/data/packs/${id}.json`, import.meta.url), 'utf8'));
/** The season as the core sends it to a screen, with its score cards and ranking point goals. */
const readSeason = (id: string) => publicSeason(readPack(id).programId, id, [readPack(id)]).pack as any;
const HD = { width: 1920, height: 1080 };
const TV = { width: 1280, height: 720 };
const MIN = 60_000;
/** As long as an event name may be: 80 letters. */
const EVENT = 'Northern California Regional Robotics Championship and Community Showcase Finals';
const FIELD = 'North practice field';
const FIELDS = [{ fieldId: '1', label: FIELD }, { fieldId: '2', label: 'South practice field' }];
const CARD = 'Please stay in your seats. The field crew is fixing the net and will be done soon';

type Opts = Partial<MatchRecord> & { teams?: [string[], string[]]; level?: string; set?: number; number?: number; at?: number; field?: string };

/** One event at `each` teams a side, with the words and numbers that take the most room. */
function world(each: number, pack: any) {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const team = (i: number) => String(99900 + i);
  const teams = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [team(i), i % 2 ? 'The Mechanical Marmalade Collective' : 'Gearheads']));
  const side = (from: number) => Array.from({ length: each }, (_, i) => team(from + i));
  const red = side(1);
  const blue = side(1 + each);
  const rec = (key: string, state: string, o: Opts = {}): MatchRecord => {
    const { level = 'qualification', set, number = 128, at = 0, field = '1', teams: [r, b] = [red, blue], ...extra } = o;
    return { match: { matchKey: key, level, number, ...(set ? { set } : {}), fieldId: field, scheduledStart: iso(now + at), sides: [{ id: 'red', teams: r }, { id: 'blue', teams: b }] }, state, isReplay: false, period: null, startedAt: null, ...(state === 'running' && pack.goalShifts ? { goalFirst: { side: 'red', by: 'count' } } : {}), ...extra };
  };
  /** Three matches still to play, the first `at` ms from now, each with other teams. */
  const later = (at: number) => [1, 2, 3].map((i) => rec(`later${i}`, 'scheduled', { number: 128 + i, at: at + (i - 1) * 7 * MIN, teams: [0, each].map((n) => side(1 + 2 * each * i + n).map((t) => team((Number(t) - 99900) % 24))) as [string[], string[]] }));
  const league = { playoffs: { byMatch: { now: { red: 8, blue: 5 }, later1: { red: 1, blue: 4 }, later2: { red: 6, blue: 2 }, later3: { red: 7, blue: 3 } } } };
  const show = (records: MatchRecord[], patch: Partial<PublicState> = {}, events: Shown['events'] = []): Shown => ({
    state: stateWith(records, {
      teams,
      event: { name: EVENT, fields: [{ fieldId: '1', label: FIELD }] },
      rankings: {
        standings: { asOfMatch: [...records].reverse().find((r) => r.state === 'posted' && r.match.level === 'qualification')?.match.matchKey ?? null, official: true, rows: Object.keys(teams).map((t, i) => ({ rank: i + 1, team: t, matchesCounted: 22, wins: i < 12 ? 11 : 10, losses: i < 12 ? 10 : 11, ties: 1, rankingScore: 5.96 - i * 0.18 })) },
        moves: { matchKey: 'now', before: { [red[0]!]: 14, [red[1]!]: 1, [blue[0]!]: blue.length + 2, [blue[1]!]: 23 } },
      },
      ...patch,
    }),
    season: { pack, profile: { ...publicSeason(readPack(pack.packId).programId).profile!, displayName: 'Demo' } },
    events,
  });
  /** The live score with its game pieces: three digits, the most a match has. */
  const live = (r = 287, b = 264) => ({ live: { now: [{ id: 'red', score: r, pieces: 158 }, { id: 'blue', score: b, pieces: 134 }] } });
  /** A match scored to these totals by the rules of the season, as the core commits it, so the points, the ranking points, and the score agree. A side with 0 scored nothing. */
  const scored = (totals: number[]) => {
    const raw = readPack(pack.packId);
    const sides = [{ id: 'red', teams: red }, { id: 'blue', teams: blue }];
    const b = emptyBreakdown(raw, sides);
    const total = (id: string) => computeSideScores(raw, ['red', 'blue'], b)[id]!.score;
    const own = (id: string) => b.sides[id]!;
    const has = (id: string) => own('red').values[id] !== undefined;
    sides.forEach(({ id }, i) => {
      // Fouls of the other side for 120 points, and robots that climb or park.
      if (!totals[i]) return;
      own(sides[1 - i]!.id).values.majorFouls = has('autoFuel') ? 8 : 6;
      own(id).robots.forEach((robot, n) => Object.assign(robot.values, has('autoFuel') ? { autoTower: n === 0, towerLevel: n ? 1 : 2 } : { autoLeave: true, autoPark: true, teleopPark: n === 0 }));
    });
    sides.forEach(({ id }, i) => {
      if (!totals[i]) return;
      const rest = totals[i]! - total(id);
      Object.assign(own(id).values, has('autoFuel') ? { autoFuel: Math.floor(rest / 3), teleopFuel: rest - Math.floor(rest / 3) } : { autoTips: 1, teleopTips: Math.floor(rest / 20) - 1, gardenElements: rest % 20 });
    });
    const commit = buildCommit(raw, sides, b, { headToHead: true });
    const full = computeSideScores(raw, ['red', 'blue'], b);
    expect(commit.sides.map((s) => s.score)).toEqual(totals);
    return commit.sides.map((s) => ({ ...s, rankingPoints: commit.pack.rp[s.id], aggregates: commit.pack.aggregates[s.id], parts: full[s.id]!.parts, cardPoints: cardPoints(raw, full[s.id]!.contributions) }));
  };
  const result = (r: number, b: number, outcome?: unknown) => ({
    results: {
      now: {
        matchKey: 'now', official: true, source: 'openarena', committedAt: iso(now),
        sides: scored([r, b]),
        result: { winner: r === b ? null : r > b ? 'red' : 'blue', tie: r === b },
        ...(outcome ? { outcome } : {}),
      },
    } as unknown as PublicState['results'],
  });
  /** The result with these alliances disqualified by a red card, as the core sends it: 0 in the score and in every part. */
  const without = (r: ReturnType<typeof result>, ids = ['blue']) => {
    for (const s of r.results.now!.sides as any[]) {
      if (ids.includes(s.id)) Object.assign(s, { disqualified: [...s.teams], score: 0, rankingPoints: {}, parts: s.parts.map((p: any) => ({ ...p, points: 0 })), cardPoints: s.cardPoints.map(() => 0) });
    }
    return withCards(r, ids.map((side) => ({ side, team: null, card: 'red' })));
  };
  const started = (sec: number) => ({ startedAt: iso(now - sec * 1000) });
  const posted = { ...started(300), postedAt: iso(now - 1000) };
  /** A match played a cycle ago, so start times are estimates. */
  const pace = [rec('past1', 'posted', { ...started(900), number: 126 }), rec('past2', 'posted', { ...started(420), number: 127 })];
  const M = { level: 'playoff', set: 13, number: 2 };
  /** The match of `bracket()`: alliance 8 against 5. */
  const M7 = { level: 'playoff', set: 7, number: 1 };
  const OT = { level: 'final', set: 6, number: 2 };
  const card = { alerts: { emergency: null, statusCard: { kind: 'technicalDelay', message: CARD, returnAt: iso(now + 42 * MIN) } } };
  /** The other field's match, so each screen says which field it means. */
  const other = rec('other', 'running', { ...started(5), number: 127, field: '2' });
  /** Alliance selection, `status` open with half the picks made, or final. */
  const selection = (status: 'open' | 'final') => {
    const t = Object.keys(teams);
    const alliances = Array.from({ length: 8 }, (_, i) => {
      const lineup = Array.from({ length: each }, (_, k) => t[(i * each + k) % t.length]!);
      return { alliance: i + 1, captain: lineup[0]!, picks: status === 'final' || i < 4 ? lineup.slice(1) : [], backup: null, lineup };
    });
    return { playoffs: { selection: { status, picksPerAlliance: each - 1, alliances, onClock: status === 'open' ? { alliance: 5 } : null, last: status === 'open' ? { team: '99905', response: 'declined', alliance: 4 } : null }, bracket: null, byMatch: {} } as never };
  };
  const dq = { winner: 'red', tie: false, reason: 'disqualification' };
  /** The eight alliance bracket after its first round, with this match, alliance 8 against 5, in the upper bracket. `m7` is who won it, and `end` plays the rest: alliance 8 is the champion. With `four` every alliance has a fourth team. */
  const bracket = (m7: 5 | 8 | null = null, end = false, four = false) => {
    // Alliances 8 and 5 play this match, so their teams are the ones on the field, with the team that sits out there.
    const lineup = (n: number) => (n === 8 ? red : n === 5 ? blue : Array.from({ length: each }, (_, i) => team(n * 10 + i)));
    const spare: Record<number, string> = { 8: '99980', 5: '99981' };
    /** Where the sides of the later matches come from. */
    const ref = (word: string, n: number) => `${word} of playoff match ${n}`;
    const FROM: Record<string, [string, string]> = {
      M9: [ref('Loser', 7), ref('Winner', 6)], M10: [ref('Loser', 8), ref('Winner', 5)], M11: [ref('Winner', 7), ref('Winner', 8)], M12: [ref('Winner', 10), ref('Winner', 9)],
      M13: [ref('Loser', 11), ref('Winner', 12)], M14: [ref('Winner', 11), ref('Winner', 13)], M15: [ref('Winner', 11), ref('Winner', 13)],
    };
    const row = (seriesId: string, column: string, r: number | null, b: number | null, winner: number | null, extra = {}) => ({ seriesId, short: seriesId, column, red: r, blue: b, redFrom: FROM[seriesId]?.[0] ?? '', blueFrom: FROM[seriesId]?.[1] ?? '', winner, status: winner ? 'decided' : 'scheduled', scores: winner ? { red: 1123, blue: 1123 } : null, decidedBy: winner ? 'tiebreak' : null, matchKeys: seriesId === 'M7' ? ['now'] : [], ...extra });
    const champion = end ? 8 : null;
    const lost = m7 && 13 - m7;
    /** A match of the rest: its alliances and its winner, once it is all over. */
    const late = (id: string, column: string, r: number, b: number, winner: number) => row(id, column, end ? r : null, end ? b : null, end ? winner : null);
    const upper = [row('M1', 'upper', 1, 8, 8), row('M2', 'upper', 4, 5, 5), row('M3', 'upper', 2, 7, 7), row('M4', 'upper', 3, 6, 3)];
    const rest = [
      row('M5', 'lower', 1, 4, end ? 1 : null), row('M6', 'lower', 2, 6, end ? 2 : null), row('M7', 'upper', 8, 5, m7), row('M8', 'upper', 7, 3, end ? 3 : null),
      row('M9', 'lower', lost, end ? 2 : null, end ? 5 : null), late('M10', 'lower', 7, 1, 1), row('M11', 'upper', m7, end ? 3 : null, end ? 8 : null),
      late('M12', 'lower', 1, 5, 5), late('M13', 'lower', 3, 5, 3), late('M14', 'finals', 8, 3, 8), late('M15', 'finals', 8, 3, 8),
    ];
    return { playoffs: { selection: { status: 'final', picksPerAlliance: each - 1, alliances: [1, 2, 3, 4, 5, 6, 7, 8].map((alliance) => ({ alliance, lineup: lineup(alliance), ...(four ? { members: [...lineup(alliance), spare[alliance] ?? team(alliance * 10 + each)] } : {}) })) }, bracket: { formatId: 'double-8', series: [...upper, ...rest], champion }, byMatch: league.playoffs.byMatch } as never };
  };
  /** This match with teams that sit out, as the core sends them from the lineups. */
  const sitting = (shown: Shown, sitsOut: { red: string[]; blue: string[] }): Shown => {
    const state = shown.state as PublicState;
    return { ...shown, state: { ...state, playoffs: { ...state.playoffs, byMatch: { ...state.playoffs.byMatch, now: { ...state.playoffs.byMatch.now, sitsOut } } } } };
  };
  /** A fourth team on each side that sits out. */
  const marked = (shown: Shown) => sitting(shown, { red: ['99980'], blue: ['99981'] });
  /** Both alliances and a team on each side with a yellow card from a match before, and the cards of this one. */
  const carried = { cards: { teams: { [red[0]!]: 'yellow' as const, [blue[1]!]: 'yellow' as const }, alliances: { 5: 'yellow' as const, 8: 'yellow' as const } } };
  type Given = { side: string; team: string | null; card: 'yellow' | 'red' };
  /** The result with the cards of its match. In a playoff match a card is the whole alliance's, and a red one leaves it with 0. */
  const withCards = (p: ReturnType<typeof result>, given: Given[]) => ({ results: { now: { ...p.results!.now!, cards: given } } as unknown as PublicState['results'] });
  return { now, iso, red, blue, rec, later, league, show, live, result, without, started, posted, pace, M, M7, OT, card, dq, other, selection, bracket, marked, sitting, carried, withCards };
}

/** What each screen is asked to show, by name. */
function states(each: number, pack: any): Record<string, Shown> {
  const w = world(each, pack);
  const { rec, later, show, live, result, without, started, posted, league, M, M7, OT, card, other, selection, bracket, marked, carried, withCards, now, iso } = w;
  const two = { event: { name: EVENT, fields: FIELDS } };
  // The first championship has no goals yet: a win still gives points.
  const noGoals = (s: Shown): Shown => {
    for (const side of (s.state as any).results.now.sides) side.rankingPoints = side.rankingPoints.win ? { win: side.rankingPoints.win } : {};
    return { ...s, season: { ...(s.season as any), pack: { ...pack, rpGoals: [] } } };
  };
  /** A red card in a qualification match: the core disqualifies that team alone. */
  const oneOut = (r: ReturnType<typeof result>, out: string) => {
    for (const s of r.results.now!.sides as any[]) s.disqualified = s.teams.filter((t: string) => t === out);
    return r;
  };
  /** The bracket with four teams an alliance, and its fifth match planned. */
  const fourNext = () => {
    const p = bracket(null, false, true) as any;
    p.playoffs.byMatch = { m9: { red: 1, blue: 4, sitsOut: { red: ['99913'], blue: ['99943'] } } };
    p.playoffs.bracket.series.find((x: any) => x.seriesId === 'M5').matchKeys = ['m9'];
    p.playoffs.bracket.series.find((x: any) => x.seriesId === 'M7').matchKeys = [];
    return p;
  };
  /** The first final on the field, first to two wins. */
  const finals = () => {
    const p = bracket(null, true) as any;
    p.playoffs.bracket.champion = null;
    p.playoffs.bracket.series.forEach((x: any) => (x.matchKeys = []));
    p.playoffs.bracket.series.filter((x: any) => x.column === 'finals').forEach((x: any, i: number) => Object.assign(x, { short: `F${i + 1}`, winner: null, status: i ? 'scheduled' : 'onField', scores: null, matchKeys: i ? [] : ['now'] }));
    return p;
  };
  const every = { cards: { teams: Object.fromEntries(Array.from({ length: 24 }, (_, i) => [String(99900 + i), 'yellow' as const])), alliances: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((a) => [a, 'yellow' as const])) } };
  const mid = (p: any) => (p.startSec + p.endSec) / 2;
  const practice = { level: 'practice' };
  const lunch = { alerts: { emergency: null, statusCard: { kind: 'lunch', message: '', returnAt: null } } };
  /** The longest names a fun match has. */
  const fun = (r: MatchRecord, [red, blue] = ['NEW DRIVERS RED', 'NEW DRIVERS BLUE']): MatchRecord => ({ ...r, match: { ...r.match, fun: { format: 'volunteers', title: 'Volunteers against teams', sideNames: { red, blue } } } }) as MatchRecord;
  const out: Record<string, Shown> = {
    'before the first match': show(later(40 * MIN)),
    'before the first match, late': show(later(-60 * MIN)),
    'up next, scheduled': show([rec('now', 'posted', started(300)), ...later(11 * MIN)], result(287, 264)),
    'before the first match, tomorrow': show(later(24 * 60 * MIN)),
    'up next, tomorrow': show([rec('now', 'posted', started(300)), ...later(24 * 60 * MIN)], result(287, 264)),
    'up next, the last one today': show([rec('now', 'posted', started(300)), ...later(11 * MIN).map((r, i) => (i ? { ...r, match: { ...r.match, scheduledStart: iso(now + 24 * 60 * MIN + i * 7 * MIN) } } : r))], result(287, 264)),
    'final, next match tomorrow': show([rec('now', 'posted', posted), ...later(24 * 60 * MIN)], result(287, 264)),
    'up next, late': show([rec('now', 'posted', started(300)), ...later(-60 * MIN)], result(287, 264)),
    'up next, estimate': show([...w.pace, ...later(0)]),
    'up next in the playoffs': show([...w.pace, ...later(0).map((r, i) => ({ ...r, match: { ...r.match, level: 'playoff', set: 11 + i, number: i + 1 } }))], league),
    'up next, replay': show([rec('now', 'replayPending', { isReplay: true }), ...later(7 * MIN)]),
    rankings: show(w.pace),
    'setting up': show([rec('now', 'loaded'), ...later(7 * MIN)]),
    'setting up, playoff': show([rec('now', 'loaded', M), ...later(7 * MIN)], league),
    'setting up, status card': show([rec('now', 'loaded'), ...later(7 * MIN)], card),
    ...Object.fromEntries(pack.periods.map((p: any) => [`live, ${p.label}`, show([rec('now', 'running', started(mid(p))), ...later(7 * MIN)], live())])),
    ...Object.fromEntries(pack.periods.map((p: any) => [`live, no score yet, ${p.label}`, show([rec('now', 'running', started(mid(p))), ...later(7 * MIN)])])),
    ...(pack.goalShifts
      ? {
          'live, goal about to close': show([rec('now', 'running', started(56)), ...later(7 * MIN)], live()),
          'live, nobody said whose goal is first': show([rec('now', 'running', { ...started(45), goalFirst: undefined }), ...later(7 * MIN)], live()),
        }
      : {}),
    'two fields, setting up': show([rec('now', 'loaded'), other, ...later(7 * MIN)], two),
    'two fields, live': show([rec('now', 'running', started(5)), other, ...later(7 * MIN)], { ...live(), ...two }),
    'two fields, scorers entering': show([rec('now', 'scoring', started(200)), other, ...later(7 * MIN)], { ...live(), ...two }),
    'two fields, under review': show([rec('now', 'underReview', started(200)), other, ...later(7 * MIN)], { ...live(), ...two }),
    'two fields, committed': show([rec('now', 'committed', started(300)), other, ...later(7 * MIN)], { ...live(), ...two }),
    'two fields, practice live': show([rec('now', 'running', { ...started(5), level: 'practice' }), other, ...later(7 * MIN)], { ...live(), ...two }),
    'two fields, practice under review': show([rec('now', 'underReview', { ...started(200), level: 'practice' }), other, ...later(7 * MIN)], { ...live(), ...two }),
    'alliance selection, open': show([rec('now', 'posted', started(300))], selection('open')),
    'alliance selection, finished': show([rec('now', 'posted', started(300))], selection('final')),
    'live, level': show([rec('now', 'running', started(5)), ...later(7 * MIN)], live(287, 287)),
    'live, playoff': show([rec('now', 'running', { ...started(5), ...M }), ...later(7 * MIN)], { ...live(), ...league }),
    'live, played again': show([rec('now', 'running', { ...started(5), isReplay: true }), ...later(7 * MIN)], live()),
    'live, final played again': show([rec('now', 'running', { ...started(5), level: 'final', set: 2, number: 2 }), ...later(7 * MIN)], { ...live(), ...league }),
    'live, first of three finals': show([rec('now', 'running', { ...started(5), level: 'final', set: 1, number: 1 })], { ...live(), ...finals() }),
    'live, overtime': show([rec('now', 'running', { ...started(5), ...OT }), ...later(7 * MIN)], { ...live(), ...league }),
    'live, status card': show([rec('now', 'running', started(5)), ...later(7 * MIN)], { ...live(), ...card }),
    'live, next match tomorrow': show([rec('now', 'running', started(5)), ...later(24 * 60 * MIN)], live()),
    stopped: show([rec('now', 'aborted', started(60)), ...later(7 * MIN)], live(), [{ type: 'match.aborted', at: w.iso(w.now - 5000), data: { matchKey: 'now' } }]),
    'stopped, playoff': show([rec('now', 'aborted', { ...started(60), ...M }), ...later(7 * MIN)], league),
    'scorers entering': show([rec('now', 'scoring', started(200)), ...later(7 * MIN)], live()),
    'under review, playoff': show([rec('now', 'underReview', { ...started(200), ...M }), ...later(7 * MIN)], { ...live(), ...league }),
    committed: show([rec('now', 'committed', started(300)), ...later(7 * MIN)], { ...live(), ...result(287, 264) }),
    final: show([rec('now', 'posted', posted), ...later(7 * MIN)], result(287, 264)),
    'final, tie': show([rec('now', 'posted', posted), ...later(7 * MIN)], result(287, 287)),
    'final, no ranking point goals': noGoals(show([rec('now', 'posted', posted), ...later(7 * MIN)], result(287, 264))),
    'final, playoff': show([rec('now', 'posted', { ...posted, ...M }), ...later(7 * MIN)], { ...result(264, 287), ...league }),
    'final, disqualified': show([rec('now', 'posted', { ...posted, ...M7 })], { ...without(result(264, 287, w.dq)), ...bracket(8) }),
    'final, both disqualified': show([rec('now', 'posted', { ...posted, ...M }), ...later(7 * MIN)], { ...without(result(264, 287, { winner: null, tie: true, reason: 'disqualification' }), ['red', 'blue']), ...league }),
    'final, overtime on a tiebreaker': show([rec('now', 'posted', { ...posted, ...OT }), ...later(7 * MIN)], { ...result(287, 287, { winner: 'blue', tie: false, reason: 'tiebreak', criterion: 'major foul points' }), ...league }),
    'final, status card': show([rec('now', 'posted', posted), ...later(7 * MIN)], { ...result(287, 264), ...card }),
    'status card': show([rec('now', 'posted', started(300)), ...later(7 * MIN)], { ...result(287, 264), ...card }),
    'practice, live': show([rec('now', 'running', { ...started(5), level: 'practice' }), ...later(7 * MIN)], live()),
    'practice, final': show([rec('now', 'committed', { ...started(300), level: 'practice' }), ...later(7 * MIN)], result(287, 264)),
    'fun match, title card': show([fun(rec('now', 'loaded', practice)), ...later(7 * MIN)]),
    'fun match, title card, one word': show([fun(rec('now', 'loaded', practice), ['VOLUNTEERS', 'TEAMS']), ...later(7 * MIN)], two),
    'live, fun match': show([fun(rec('now', 'running', { ...started(5), ...practice })), ...later(7 * MIN)], live()),
    'live, fun match, four digits': show([fun(rec('now', 'running', { ...started(5), ...practice })), ...later(7 * MIN)], live(1287, 1264)),
    'stopped, fun match': show([fun(rec('now', 'aborted', { ...started(60), ...practice })), ...later(7 * MIN)], live(), [{ type: 'match.aborted', at: w.iso(w.now - 5000), data: { matchKey: 'now' } }]),
    'fun match, final': show([fun(rec('now', 'committed', { ...started(300), ...practice })), ...later(7 * MIN)], result(264, 287)),
    'fun match, final, status card': show([fun(rec('now', 'committed', { ...started(300), ...practice })), ...later(7 * MIN)], { ...result(264, 287), ...card }),
    'fun match, title card, lunch': show([fun(rec('now', 'loaded', practice)), ...later(7 * MIN)], lunch),
    'live, fun match, nobody counts': show([fun(rec('now', 'running', { ...started(5), ...practice })), ...later(7 * MIN)]),
    'fun match, tie': show([fun(rec('now', 'committed', { ...started(300), ...practice })), ...later(7 * MIN)], result(287, 287)),
    'fun match, thank you, lunch': show([fun(rec('now', 'scoring', { ...started(300), ...practice, endedAt: w.iso(w.now - 1000) })), ...later(7 * MIN)], lunch),
    'fun match, thank you': show([fun(rec('now', 'scoring', { ...started(300), ...practice, endedAt: w.iso(w.now - 1000) })), ...later(7 * MIN)]),
    'copy of a field system': show([rec('now', 'running', started(5)), ...later(7 * MIN)], { ...live(), mode: { fieldMode: 'linked', fieldSystem: 'FTC Live', official: false } }),
    'live, four digits': show([rec('now', 'running', started(5)), ...later(7 * MIN)], live(1287, 1264)),
    'final, four digits': show([rec('now', 'posted', posted), ...later(7 * MIN)], result(1287, 1264)),
    'final, four digits in the playoffs': show([rec('now', 'posted', { ...posted, ...M }), ...later(7 * MIN)], { ...result(1264, 1287), ...bracket(5) }),
    // In the playoffs a card is the alliance's. These two have a team's beside it, for the most marks a row can hold.
    'cards on every row and four teams, setting up': marked(show([rec('now', 'loaded', M), ...later(7 * MIN)], { ...league, ...carried })),
    'cards on every row and four teams, live': marked(show([rec('now', 'running', { ...started(5), ...M }), ...later(7 * MIN)], { ...live(1287, 1264), ...league, ...carried })),
    'cards and four teams, live': marked(show([rec('now', 'running', { ...started(5), ...M7 })], { ...live(1287, 1264), ...bracket(null, false, true), cards: { ...carried.cards, teams: {} } })),
    'cards and four teams, final': marked(show([rec('now', 'posted', { ...posted, ...M7 })], { ...withCards(without(result(1264, 264, w.dq)), [{ side: 'red', team: null, card: 'yellow' }, { side: 'blue', team: null, card: 'red' }]), ...bracket(8, false, true) })),
    'cards of two teams, live': show([rec('now', 'running', started(5)), ...later(7 * MIN)], { ...live(), cards: { ...carried.cards, alliances: {} } }),
    'cards of two teams, final': show([rec('now', 'posted', posted), ...later(7 * MIN)], withCards(oneOut(result(287, 264), w.blue[1]!), [{ side: 'red', team: w.red[0]!, card: 'yellow' }, { side: 'blue', team: w.blue[1]!, card: 'red' }])),
    // Every alliance and every team of the matches to come with a yellow card: the most a row can hold.
    'cards on the matches to come': show([...w.pace, ...later(7 * MIN)], every),
    'cards on the matches to come, late': show([...later(-60 * MIN)], every),
    'cards on the matches to come, alliances': show([...w.pace, ...later(7 * MIN)], { ...league, ...every }),
    'cards in the bracket': show([rec('past1', 'posted', { ...started(900), number: 126 })], { ...bracket(), ...every }),
    'cards and four teams, up next': show([...w.pace, rec('m9', 'scheduled', { at: 7 * MIN, level: 'playoff', set: 5, number: 1, teams: [['99910', '99911', '99912'].slice(0, each), ['99940', '99941', '99942'].slice(0, each)] as never })], { ...fourNext(), ...every }),
    'cards and four teams, late': show([...w.pace, rec('m9', 'scheduled', { at: -35 * MIN, level: 'playoff', set: 5, number: 1, teams: [['99910', '99911', '99912'].slice(0, each), ['99940', '99941', '99942'].slice(0, each)] as never })], { ...fourNext(), ...every }),
    'cards of two alliances, three digits': show([rec('now', 'posted', { ...started(300), ...M7 })], { ...withCards(result(287, 264), [{ side: 'red', team: null, card: 'yellow' }, { side: 'blue', team: null, card: 'yellow' }]), ...bracket(8) }),
    'cards and four teams, three digits': marked(show([rec('now', 'posted', { ...started(300), ...M7 })], { ...withCards(result(287, 264), [{ side: 'red', team: null, card: 'yellow' }, { side: 'blue', team: null, card: 'yellow' }]), ...bracket(8, false, true) })),
    'four teams, up next': show([...w.pace, rec('m9', 'scheduled', { at: 7 * MIN, level: 'playoff', set: 5, number: 1, teams: [['99910', '99911', '99912'].slice(0, each), ['99940', '99941', '99942'].slice(0, each)] as never })], fourNext()),
    'four teams, late': show([...w.pace, rec('m9', 'scheduled', { at: -35 * MIN, level: 'playoff', set: 5, number: 1, teams: [['99910', '99911', '99912'].slice(0, each), ['99940', '99941', '99942'].slice(0, each)] as never })], fourNext()),
    'four teams, champion': show([rec('now', 'posted', { ...started(300), ...M })], { ...result(287, 264), ...bracket(8, true, true) }),
    'four teams, bracket part way': show([rec('past1', 'posted', { ...started(900), number: 126 })], bracket(null, false, true)),
    'bracket, part way': show([rec('past1', 'posted', { ...started(900), number: 126 })], bracket()),
    'bracket, champion': show([rec('now', 'posted', { ...posted, ...M })], { ...result(1287, 1264), ...bracket(8, true) }),
    emergency: show([rec('now', 'loaded')], { alerts: { emergency: { kind: 'shelter', message: EMERGENCY_DEFAULT_TEXT.shelter }, statusCard: null } }),
  };
  return out;
}

/** The screens: the audience display, the same with the sides swapped, the pit, the field timer, and a timer at a station. `names` marks the ones that long period names are run on too. */
const SCREENS: Array<{ name: string; page: Page; query: string; names?: boolean }> = [
  { name: 'display', page: 'display', query: '', names: true },
  { name: 'display-swapped', page: 'display', query: '&reversed=1' },
  { name: 'display-video', page: 'display', query: '&over=video' },
  { name: 'pit', page: 'pit', query: '', names: true },
  { name: 'pit-on-its-side', page: 'pit', query: '&side' },
  { name: 'timer', page: 'timer', query: '' },
  { name: 'station', page: 'timer', query: '&station=blue2', names: true },
];

/** States that change nothing on the other screens, so only these run them. */
const ONLY: Array<[RegExp, string[]]> = [
  [/no score yet|^two fields/, ['display', 'pit', 'pit-on-its-side']],
  [/^alliance selection/, ['display']],
  [/^cards |^bracket|^four teams/, ['display', 'display-swapped', 'display-video', 'pit', 'pit-on-its-side']],
];
/** Over video only the strip shows, and only while a match is played or checked. */
const ON_STRIP = /^(live|stopped|scorers|under|committed|practice, live|two fields, (?!setting)|copy|cards .*, live|emergency)/;

/** The words on the period bar of each season. The pause and the transition are an arrow. */
const BAR: Record<string, string[]> = {
  'frc-2026-rebuilt': ['AUTO', '1', '2', '3', '4', 'END'],
  'ftc-2026-27-biobuzz': ['AUTO', 'TELEOP', 'FLOWERS'],
};

/** The side names, left to right. */
const NAMES = `[...document.querySelectorAll('.panel[data-active] [data-side]')].filter((e) => e.checkVisibility()).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((e) => /(RED|BLUE) ALLIANCE \\d/.exec(e.textContent)?.[0]).filter((x, i, all) => x && all.indexOf(x) === i)`;

const browser = findBrowser();
let page: Display;

/** Each look of the open page: both themes at 1080 and 720 lines. The theme is a mark on the page, as event-theme.js sets it. */
async function check(name: string, periods: string[] = [], sizes = [HD, TV]): Promise<string[]> {
  const out: string[] = [];
  for (const size of sizes) {
    await page.resize(size);
    for (const theme of ['iris', 'graphite']) {
      await page.run(`document.documentElement.setAttribute('data-event-theme', '${theme}')`);
      const dir = process.env.LAYOUT_SHOTS;
      if (dir) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `${name.replace(/[^\w-]+/g, '-')}-${size.height}-${theme}.png`), await page.screenshot());
      }
      out.push(...(await textProblems(page)).map((p) => `${name}, ${size.height} ${theme}: ${p}`));
    }
    const seen = periods.length ? await barNames(page) : [];
    out.push(...periods.filter((p) => !seen.includes(p)).map((p) => `${name}, ${size.height}: the bar does not name ${p}`));
  }
  return out;
}

describe.skipIf(!browser)('every line of text on the venue screens', () => {
  beforeAll(async () => {
    page = await startDisplay(browser!);
  }, 60_000);
  afterAll(async () => {
    await page?.close();
  }, 30_000);

  it('finds text under a bar that another part draws', async () => {
    const bar = (css: string) => `<!doctype html><body style="margin:0"><p style="margin:40px">Red 287</p><div id="rail" style="position:relative;margin-top:100px;height:20px"></div><style>#rail::after { content: ''; position: absolute; left: 0; width: 400px; height: 90px; background: #123; ${css} }</style></body>`;
    await page.openHtml(bar('top: -150px'), TV);
    expect(await textProblems(page)).toEqual(['p "Red 287" is under the bar of #rail']);
    await page.openHtml(bar('top: 10px'), TV);
    expect(await textProblems(page)).toEqual([]);
  });

  it('puts the emergency word large in the center and the message at the foot', { timeout: 60_000 }, async () => {
    const plate = `(() => {
      const ink = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); };
      const word = ink(document.querySelector('.fs-emergency-kind'));
      // The drawn letters, not their boxes: each line of the word.
      const pen = document.createElement('canvas').getContext('2d');
      const off = [...document.querySelectorAll('.fs-emergency:not([data-kind="custom"]) .fs-emergency-kind span')].map((line) => {
        const css = getComputedStyle(line);
        pen.font = css.fontWeight + ' ' + css.fontSize + ' ' + css.fontFamily;
        pen.letterSpacing = css.letterSpacing === 'normal' ? '0px' : css.letterSpacing;
        const m = pen.measureText(line.textContent.trim().toUpperCase());
        return Math.abs(ink(line).left + (m.actualBoundingBoxRight - m.actualBoundingBoxLeft) / 2 - innerWidth / 2);
      });
      const foot = document.querySelector('.fs-emergency-message').getBoundingClientRect();
      return { text: document.querySelector('.fs-emergency-kind').textContent, off: Math.max(0, ...off), wide: word.width / innerWidth, top: word.top, low: foot.top - word.bottom, foot: innerHeight - foot.bottom };
    })()`;
    /** The words of the plate that stand on two lines. A link may break. */
    const BROKEN = `[...document.querySelectorAll('.fs-emergency :is(.fs-emergency-kind, .fs-emergency-message)')].flatMap((e) => {
      const out = []; const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) for (const m of n.data.matchAll(/\\S+/g)) {
        const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
        if (!m[0].includes('://') && new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size > 1) out.push(m[0]);
      }
      return out;
    })`;
    // The words the box starts with, and the longest message (100).
    const START = 'Please stay in your seats. The event crew is fixing the field and will be done soon.';
    const LONGEST = 'Stay inside, away from the windows. Follow staff directions. We will tell you when it is safe to go.';
    // Older versions took 200 letters. Such a message can still be up after an update.
    const OLD = `${LONGEST} ${LONGEST.slice(0, 99)}`;
    expect([LONGEST.length, OLD.length]).toEqual([100, 200]);
    const up = (kind: string, word: string, message: string) => ({ kind, message, ...(word === 'Go to shelter' ? { place: message } : {}) });
    const found: string[] = [];
    for (const [kind, word, message] of [
      ['hold', 'Hold', 'Matches are on hold. Please stay where you are.'],
      ['evacuate', 'Evacuate', 'Leave the building now by the nearest safe exit. Follow staff directions.'],
      ['shelter', 'Shelter in place', 'Stay inside. Follow staff directions.'],
      ['shelter', 'Go to shelter', 'East hallway'],
      ['shelter', 'Go to shelter', 'WAREHOUSE '.repeat(4).trim()],
      ['shelter', 'Shelter in place', LONGEST],
      ['shelter', 'Shelter in place', OLD],
      ['medical', 'Medical', 'Medical response in progress. Keep the area clear.'],
      // Words too long for a line break inside, and never move the big word.
      ['evacuate', 'Evacuate', 'See https://example.org/venue/safety/evacuation-plan-main-hall-and-parking for the way out.'],
      ['evacuate', 'Evacuate', 'W'.repeat(100)],
      ['custom', START, START],
      ['custom', LONGEST, LONGEST],
    ] as const) {
      const shown = states(3, readSeason('frc-2026-rebuilt')).emergency!;
      await page.open({ ...shown, state: { ...(shown as any).state, alerts: { emergency: up(kind, word, message), statusCard: null } } } as never, HD, '', 'timer');
      found.push(...(await check(`emergency, ${kind}, ${message.length}`)));
      const p = await page.run<{ text: string; off: number; wide: number; top: number; low: number; foot: number }>(plate);
      expect(p.text).toBe(word);
      expect(p.off, kind).toBeLessThan(2);
      if (kind !== 'custom') expect(p.wide, kind).toBeGreaterThan(0.6);
      expect(Math.min(p.top, p.low, p.foot), kind).toBeGreaterThanOrEqual(0);
      // A pit screen on its side: no word breaks, and nothing leaves the screen.
      if (message === OLD || message.startsWith('W')) continue;
      const tall = { width: 1080, height: 1920 };
      await page.open({ ...shown, state: { ...(shown as any).state, alerts: { emergency: up(kind, word, message), statusCard: null } } } as never, tall, '', 'pit');
      found.push(...(await check(`emergency, pit on its side, ${kind}, ${message.length}`, [], [tall])));
      found.push(...(await page.run<string[]>(BROKEN)).map((x) => `${kind}: ${x} is broken`));
    }
    expect(found).toEqual([]);
  });

  it('keeps the names, card marks, and numbers of both sides on one line', { timeout: 120_000 }, async () => {
    const w = world(3, readSeason('frc-2026-rebuilt'));
    const { rec, later, show, live, result, started, posted, league, M, red, blue, bracket, sitting } = w;
    /** Each part of the red side, beside the same part of the blue one: how far apart their middles are. */
    const APART = `(() => {
      const mid = (e) => { const r = document.createRange(); r.selectNodeContents(e); const b = r.getBoundingClientRect(); return (b.top + b.bottom) / 2; };
      const text = (tn) => [...tn.childNodes].filter((n) => n.nodeType === 3)[0];
      const of = (side) => {
        const at = [...document.querySelectorAll('[data-side="' + side + '"]')].find((e) => e.checkVisibility() && e.querySelector('.side-alliance'));
        const name = at.querySelector('.side-alliance > span');
        const marks = [...at.querySelectorAll('.side-alliance :is(.cd, .cw)')].map((e) => { const b = e.getBoundingClientRect(); return (b.top + b.bottom) / 2 - mid(name); });
        const teams = [...at.querySelectorAll('.tn')].map((tn) => mid(text(tn)));
        return { name: mid(name), marks, teams, score: at.querySelector('.pts') ? mid(at.querySelector('.pts')) : 0 };
      };
      const [r, b] = [of('red'), of('blue')];
      return { name: Math.abs(r.name - b.name), marks: Math.max(0, ...[...r.marks, ...b.marks].map(Math.abs)), teams: Math.max(...r.teams.map((y, i) => Math.abs(y - b.teams[i]))), score: Math.abs(r.score - b.score) };
    })()`;
    const cards = { none: {}, 'red alliance': { alliances: { 8: 'yellow' } }, 'blue alliance': { alliances: { 5: 'yellow' } }, 'a red team': { teams: { [red[0]!]: 'yellow' } }, 'a blue team': { teams: { [blue[1]!]: 'yellow' } } };
    const given = { none: [], 'red alliance': [{ side: 'red', team: null, card: 'yellow' }], 'blue alliance': [{ side: 'blue', team: null, card: 'yellow' }], 'a red team': [{ side: 'red', team: red[0], card: 'yellow' }], 'a blue team': [{ side: 'blue', team: blue[1], card: 'yellow' }] };
    const found: string[] = [];
    for (const [which, c] of Object.entries(cards)) {
      const state = (r: MatchRecord, patch: object) => show([r, ...later(7 * MIN)], { ...league, ...patch, cards: { teams: {}, alliances: {}, ...c } } as never);
      const running = rec('now', 'running', { ...started(5), ...M });
      const tie = result(287, 287);
      const views: Array<[string, Shown, Page, string]> = [
        ['live', state(running, live()), 'display', ''],
        ['live, a red team sits out', sitting(state(running, live()), { red: ['99980'], blue: [] }), 'display', ''],
        ['stopped', state(rec('now', 'aborted', { ...started(60), ...M }), live()), 'display', ''],
        ['over video', state(running, live()), 'display', '&over=video'],
        ['up next', state(rec('now', 'loaded', M), {}), 'display', ''],
        ['a tie', state(rec('now', 'posted', { ...posted, ...M }), { results: { now: { ...tie.results!.now!, cards: given[which as keyof typeof given] } }, ...bracket() }), 'display', ''],
        ['pit', state(running, live()), 'pit', ''],
        ['pit, a blue team sits out', sitting(state(running, live()), { red: [], blue: ['99980'] }), 'pit', ''],
        ['pit, last', state(rec('now', 'posted', { ...started(300), ...M }), { results: { now: { ...result(287, 264).results!.now!, cards: given[which as keyof typeof given] } } }), 'pit', ''],
      ];
      for (const [name, shown, at, query] of views) {
        await page.open(shown, HD, query, at);
        for (const size of at === 'pit' ? [HD, { width: 1080, height: 1920 }] : [HD, TV]) {
          await page.resize(size);
          const p = await page.run<Record<string, number>>(APART);
          for (const [part, px] of Object.entries(p)) if (px > (part === 'marks' ? 1.5 : 0.5)) found.push(`${name}, card for ${which}, ${size.width}: ${part} ${px.toFixed(1)} px apart`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it('keeps four team numbers of the last match clear of its score in the pit', { timeout: 60_000 }, async () => {
    const w = world(4, readSeason('frc-2026-rebuilt'));
    const last = (r: number, b: number) => {
      const p = world(3, readSeason('frc-2026-rebuilt')).result(r, b).results!.now!;
      return w.show([w.rec('now', 'posted', w.started(300)), ...w.later(7 * MIN)], { results: { now: { ...p, sides: p.sides.map((s, i) => ({ ...s, teams: i ? w.blue : w.red })) } } } as never);
    };
    for (const size of [HD, TV, { width: 1080, height: 1920 }]) for (const [r, b] of [[78, 60], [1287, 1264]] as const) {
      // Low scores have no fouls and no climb, so the points are set by hand.
      const shown = last(1287, 1264);
      (shown.state as any).results.now.sides.forEach((s: any, i: number) => (s.score = i ? b : r));
      await page.open(shown, size, '', 'pit');
      expect(await page.run("document.querySelectorAll('#strip .tn').length")).toBe(8);
      expect(await textProblems(page), `${size.width}, ${r} to ${b}`).toEqual([]);
    }
  });

  it('keeps numbers, boxes and times apart, evenly, where the room is small', { timeout: 60_000 }, async () => {
    const UP = { width: 1080, height: 1920 };
    const w = world(3, readSeason('frc-2026-rebuilt'));
    /** The free pixels between the drawn text of neighbors, left to right. */
    const gaps = (parts: string) => page.run<number[]>(`(() => { const b = [...document.querySelectorAll('${parts}')].map((e) => { const r = document.createRange(); r.selectNodeContents(e); const t = r.getBoundingClientRect(); return e.matches('.out') ? e.getBoundingClientRect() : t; }).sort((x, y) => x.left - y.left); return b.slice(1).map((x, i) => x.left - b[i].right); })()`);
    const last = w.show([w.rec('now', 'posted', w.started(300))], w.result(287, 264) as never);
    (last.state as any).results.now.sides.forEach((s: any, i: number) => (s.score = i ? 2 : 9));
    await page.open(last, UP, '', 'pit');
    for (const side of ['red', 'blue']) {
      const [a, b, c] = (await gaps(`#strip [data-side="${side}"] :is(.tn, .pts)`)) as [number, number, number];
      const [near, one, two] = side === 'red' ? [c, a, b] : [a, b, c];
      expect(Math.abs(one - two), side).toBeLessThan(2);
      expect(near, side).toBeGreaterThan(one + 10);
    }
    const four = w.sitting(w.show([w.rec('now', 'running', { ...w.started(60), ...w.M }), ...w.later(7 * MIN)], { ...w.league, ...w.live() } as never), { red: ['99980'], blue: ['99981'] });
    await page.open(four, UP, '', 'pit');
    expect((await gaps('#strip .out'))[0]).toBeGreaterThan(20);
    // Ten minutes late, with two-digit hours.
    const late = w.show([...w.later(-10 * MIN)], {} as never);
    await page.open(late, UP, '', 'pit');
    expect((await gaps('#next .r:nth-child(2) :is(.w, .gv)'))[0]).toBeGreaterThan(14);
  });

  it('ends the line over video before the clock, and keeps the keys of the selection list in its panel', { timeout: 60_000 }, async () => {
    const pack = readSeason('frc-2026-rebuilt');
    for (const name of ['live, played again', 'live, final played again', 'live, first of three finals', 'live, playoff']) {
      await page.open(states(3, pack)[name]!, HD, '&over=video');
      const right = "Math.max(...['strip-title', 'strip-round'].map((id) => document.getElementById(id).getBoundingClientRect().right))";
      expect(await page.run(right), name).toBeLessThan(770);
    }
    const team = (i: number) => String(25500 + i);
    const at = new Date().toISOString();
    for (const st of ['', 'no']) {
      const screen = { phase: 'pick', size: 4, count: 8, down: [true, false, true], round: 1, now: 5, none: false, left: 26, alliances: [1, 2, 3, 4, 5, 6, 7, 8].map((a) => [team(a)]), wait: [], moved: {}, heirs: [team(9)], caps: [6, 7, 8].map((rank) => ({ team: team(rank), rank, st: st && 'captain' })), list: Array.from({ length: 26 }, (_, i) => ({ team: team(i + 9), rank: i + 9, st: i === 1 ? st : '' })), clock: { mode: 'pause', leftMs: 43_000, ofMs: 45_000, at }, invited: null, pickSec: 45, warnSec: 10, sound: false, backups: true, rollCall: null };
      await page.open({ ...world(3, pack).show([]), state: stateWith([], { playoffs: { screen, bracket: null, byMatch: {} } as never }) }, HD);
      const [panel, keys, n] = await page.run<[number, number, number]>("(() => { const b = (s) => [...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect().right); return [b('.as-list')[0], Math.max(...b('.as-list .key')), b('.as-list .key').length]; })()");
      expect(keys, `${n} keys`).toBeLessThanOrEqual(panel - 20);
      expect(await textProblems(page)).toEqual([]);
    }
  });

  it('marks a carried yellow card as its program does: beside the number in FRC, on the number in FTC', { timeout: 60_000 }, async () => {
    for (const [each, id, marks] of [[3, 'frc-2026-rebuilt', [2, 0]], [2, 'ftc-2026-27-biobuzz', [0, 2]]] as const) for (const program of ['ftc', 'frc']) {
      const shown = states(each, readSeason(id))['cards of two teams, live']!;
      // The program of the last event says nothing about this one.
      (shown.state as any).meta.program = program;
      for (const at of ['display', 'pit'] as const) {
        await page.open(shown, HD, '', at);
        expect(await page.run("['.tn .cd', '.tn[data-yellow]'].map((s) => [...document.querySelectorAll(s)].filter((e) => e.checkVisibility()).length)"), `${id}, ${at}`).toEqual(marks);
      }
    }
  });

  it('ends the title card of a fun match above a strip at the foot', { timeout: 60_000 }, async () => {
    for (const name of ['fun match, title card, lunch', 'fun match, thank you, lunch']) {
      await page.open(states(3, readSeason('frc-2026-rebuilt'))[name]!, HD, '', 'display');
      const [end, strip] = (await page.run(`[document.querySelector('#fun').matches('.funthanks') ? document.querySelector('#fun > div').getBoundingClientRect().bottom : document.querySelector('#fun').getBoundingClientRect().bottom, document.querySelector('#fun-note').getBoundingClientRect().top]`)) as [number, number];
      expect(strip, name).toBeGreaterThan(500);
      expect(strip - end, name).toBeGreaterThanOrEqual(20);
    }
  });

  it('calls people to a fun match between the strip and the panels of the pit', { timeout: 60_000 }, async () => {
    const all = states(3, readSeason('frc-2026-rebuilt'));
    for (const name of ['live, goal about to close', 'setting up, status card']) {
      const shown = structuredClone(all[name]!);
      const from = Date.now() + 40 * MIN;
      (shown.state as any).screens = { resultSec: 8, leadSec: null, results: [], again: [], ...(shown.state as any).screens, fun: { title: 'Mentor matches', from, to: from + 10 * MIN } };
      for (const size of [HD, { width: 1080, height: 1920 }]) {
        await page.open(shown, size, '', 'pit');
        expect(await check(`fun note, pit, ${name}`, [], [size]), name).toEqual([]);
        // The strip, the line and the next matches stand under each other with room between.
        const [strip, top, foot, next] = (await page.run("['#strip', '#funnote', '#funnote', '#next'].map((id, i) => document.querySelector(id).getBoundingClientRect()[['bottom', 'top', 'bottom', 'top'][i]])")) as [number, number, number, number];
        expect(top - strip, `${name} ${size.width}`).toBeGreaterThan(6);
        expect(next - foot, `${name} ${size.width}`).toBeGreaterThan(6);
      }
    }
  });

  it('draws the calm ground of a delay card over the lines of the background', { timeout: 60_000 }, async () => {
    await page.open(states(3, readSeason('frc-2026-rebuilt'))['status card']!, HD);
    // A ground with a negative z-index falls behind the page's background when the card is no layer of its own.
    expect(await page.run("getComputedStyle(document.getElementById('card')).isolation")).toBe('isolate');
  });

  const long = readSeason('frc-2026-rebuilt');
  const names = ['Autonomous period with the driver stations', 'Pause', 'Driver controlled period, first half'];
  const packs: Array<[string, number, any]> = [
    ['two teams a side', 2, readSeason('ftc-2026-27-biobuzz')],
    ['three teams a side', 3, long],
    ['three teams a side and long period names', 3, { ...long, periods: long.periods.map((p: any, i: number) => ({ ...p, label: names[i] ?? p.label })) }],
  ];
  for (const [what, each, pack] of packs) {
    const names = what.includes('period names');
    for (const s of SCREENS.filter((x) => !names || x.names)) {
      it(`can be read on the ${s.name}, ${what}`, { timeout: 240_000 }, async () => {
        const found: string[] = [];
        for (const name of Object.keys(states(each, pack)).filter((n) => (names ? /^(setting|live, (?!no score))|^final/.test(n) : ONLY.every(([what, on]) => !what.test(n) || on.includes(s.name))))) {
          // Made now, so a posted final is still inside its hold.
          const shown = states(each, pack)[name]!;
          // Opened at the size it is looked at: a page that turns is drawn again a tick later.
          await page.open(shown, s.query === '&side' ? { width: 1080, height: 1920 } : HD, s.query, s.page);
          if (s.query === '&over=video' && !ON_STRIP.test(name)) {
            expect(await page.run('document.body.innerText.trim()'), name).toBe('');
            continue;
          }
          if (shown.events?.length) await page.run(`new Promise((done) => { const look = () => ([...document.querySelectorAll('.plate, #clock')].some((e) => /\\d:\\d\\d/.test(e.textContent)) ? done() : setTimeout(look, 20)); look(); })`);
          found.push(...(await check(`${s.name}, ${each} a side, ${name}`, s.page === 'display' && !names && /^live(?!.*status card)/.test(name) ? BAR[pack.packId] : [], s.query === '&side' ? [{ width: 1080, height: 1920 }] : undefined)));
          if (s.page === 'display' && /^(?!up next).*(playoff|overtime|disqualified)/.test(name)) {
            const b = ['RED ALLIANCE 8', 'BLUE ALLIANCE 5'];
            expect(await page.run(NAMES), name).toEqual(s.query === '&reversed=1' ? b.reverse() : b);
          }
          // The crowd learns of a delay whatever the screen shows.
          if (s.page === 'display' && /status card/.test(name) && !s.query.includes('video')) expect(await page.run('document.body.innerText'), name).toMatch(/TECHNICAL DELAY[^]*BACK AT/);
          // The Reconnecting band takes 3 s to show, so it is checked once on each screen.
          if (name === 'live, playoff' && each === 3 && !names) {
            await page.drop();
            found.push(...(await check(`${s.name}, ${each} a side, feed lost`)));
          }
        }
        expect(found).toEqual([]);
      });
    }
  }
});
