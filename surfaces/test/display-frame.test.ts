/**
 * The audience display's view models: the header, the two sides, the clock
 * plate, the period bar, and the posted result, from public state. They hold
 * the rules of a screen in a hall: nothing before the post, and no clock that
 * may be wrong.
 */
import { describe, expect, it } from 'vitest';
import demo from '@openarena/schemas/data/packs/demo-fictional-ftc.json';
import frc from '@openarena/schemas/data/packs/frc-2026-rebuilt.json';
import ftc from '@openarena/schemas/data/packs/ftc-2026-27-biobuzz.json';
import { barView, boardSides, cardFrame, clockTime, fieldTag, goLine, plateOf } from '../shared/board-view.js';
import type { Timing } from '../shared/clock.js';
import type { MatchRecord, MatchResult, PublicState } from '../shared/model.js';
import { asPostedPreview, beforeFirstMatch, comingUp, firstMatchWords, matchFrame, nextFrame, type BoardFrame, type NextFrame, type ResultFrame } from '../display/frame.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const pack = { periods: demo.periods, clockAxis: demo.clockAxis } as unknown as Timing;
const timingOf = (p: unknown) => p as Timing;
const start = T0 + 60 * 60_000;
const red = ['99901', '99902'];
const blue = ['99903', '99904'];
const running = (extra: Partial<MatchRecord> = {}) => record(1, 'running', red, blue, { startedAt: iso(start), period: 'auto', ...extra });
const live = { 'demo:qm1': [{ id: 'red', score: 12 }, { id: 'blue', score: 30 }] };
const board = (state: PublicState, r: MatchRecord, opts: object) => matchFrame(state, r, { pack, nowMs: start, ...opts } as never) as BoardFrame;
const scores = (f: BoardFrame) => f.sides.map((s) => s.score);

const result = (extra: Partial<MatchResult> = {}): MatchResult => ({
  matchKey: 'demo:qm1',
  official: true,
  source: 'openarena',
  sides: [
    { id: 'red', teams: red, score: 87, rankingPoints: { win: 2, bonus: 1 }, parts: [{ period: 'auto', points: 30 }, { period: 'teleop', points: 47 }, { period: 'penalty', points: 10 }] },
    { id: 'blue', teams: blue, score: 64, rankingPoints: { bonus: 1 }, parts: [{ period: 'auto', points: 20 }, { period: 'teleop', points: 44 }, { period: 'penalty', points: 0 }] },
  ],
  result: { winner: 'red', tie: false },
  ...extra,
});

describe('a match on the field', () => {
  it('is up next until it starts, with its teams and no score', () => {
    const r = record(1, 'loaded', red, blue);
    const f = nextOf(matchFrame(stateWith([r, record(2, 'scheduled', blue, red)]), r, { pack, nowMs: T0 - 60_000 }));
    expect(f.head).toMatchObject({ title: 'UP NEXT', round: 'QUALIFICATION', tag: null });
    expect(f).toMatchObject({ code: 'Q1', when: `STARTS ${clockTime(T0)}` });
    expect(f.sides.map((s) => s.teams.map((t) => t.number))).toEqual([red, blue]);
    expect(f.sides.map((s) => s.score)).toEqual([null, null]);
    expect(f.later.map((l) => l.code)).toEqual(['Q2']);
  });

  it('shows the live score, the clock with its period, and the bar, all unofficial', () => {
    const f = board(stateWith([running()]), running(), { nowMs: start + 10_000, live });
    expect(f.head).toMatchObject({ title: 'QUALIFICATION 1', tag: { word: 'UNOFFICIAL' } });
    expect(scores(f)).toEqual([12, 30]);
    expect(f.plate).toMatchObject({ clock: '2:20', per: 'AUTO', sec: ':20', dead: false, dark: false });
    expect(f.bar.map((b) => b.state)).toEqual(['now', 'next', 'next']);
    expect(f.alarm).toBe('');
  });

  it('shows 0 while no scorer has sent a score, and none for a field it only copies', () => {
    expect(scores(board(stateWith([running()]), running(), { nowMs: start + 10_000 }))).toEqual([0, 0]);
    const linked = { mode: { fieldMode: 'linked', fieldSystem: null, official: false } } as Partial<PublicState>;
    expect(scores(board(stateWith([running()], linked), running(), { nowMs: start + 10_000 }))).toEqual([null, null]);
  });

  it('says practice for a practice match, live and final', () => {
    const r = running({ match: { ...running().match, level: 'practice' } });
    expect(board(stateWith([r]), r, { live }).head.tag?.word).toBe('PRACTICE');
    const done = { ...r, state: 'committed' };
    expect(matchFrame(stateWith([done], { results: { 'demo:qm1': result() } }), done, { pack, nowMs: start })).toMatchObject({ kind: 'result', head: { tag: { word: 'PRACTICE' } } });
  });

  it('holds a committed match with the last live score, never the committed one, until the desk posts it', () => {
    const r = record(1, 'committed', red, blue, { startedAt: iso(start) });
    const state = stateWith([r], { results: { 'demo:qm1': result() } });
    const f = board(state, r, { nowMs: start + 300_000, live: { 'demo:qm1': [{ id: 'red', score: 80 }, { id: 'blue', score: 64 }] } });
    expect(f.kind).toBe('board');
    expect(f.head.tag?.word).toBe('UNOFFICIAL');
    expect(scores(f)).toEqual([80, 64]);
    // A screen that kept no live score shows no number: the committed 87 never goes on air before Post.
    const none = board(state, r, { nowMs: start + 300_000 });
    expect(scores(none)).toEqual([null, null]);
    expect(JSON.stringify(none)).not.toMatch(/87|WINNER|Winner/);
  });

  it("draws a committed match as posted only in the desk's after-post preview", () => {
    const r = record(1, 'committed', red, blue, { startedAt: iso(start) });
    const state = stateWith([r], { results: { 'demo:qm1': result() } });
    const preview = asPostedPreview(state, new URLSearchParams('field=1&preview=1&as=posted'));
    expect(matchFrame(preview, preview.matches.byKey['demo:qm1']!, { pack, nowMs: start }).kind).toBe('result');
    expect(asPostedPreview(state, new URLSearchParams('field=1&as=posted'))).toBe(state);
    expect(asPostedPreview(state, new URLSearchParams('field=1&preview=1'))).toBe(state);
    const going = stateWith([running()]);
    expect(asPostedPreview(going, new URLSearchParams('field=1&preview=1&as=posted'))).toBe(going);
  });

  it('stops with the time left and the last score this screen saw, and dashes when it saw no stop', () => {
    const r = running({ state: 'aborted' });
    const seen = board(stateWith([r]), r, { nowMs: start + 90_000, stoppedAt: start + 60_000, live });
    expect(seen).toMatchObject({ alarm: 'stop', plate: { clock: '1:38', dark: true, dead: false } });
    expect(scores(seen)).toEqual([12, 30]);
    const joined = board(stateWith([r]), r, { nowMs: start + 90_000 });
    expect(joined).toMatchObject({ alarm: 'stop', plate: { clock: '', dead: true } });
    expect(scores(joined)).toEqual([null, null]);
  });

  it('shows no clock once the link is lost while a match runs, and only then', () => {
    const f = board(stateWith([running()]), running(), { nowMs: start + 60_000, live, lost: true });
    expect(f).toMatchObject({ alarm: 'link', head: { tag: { word: 'LAST KNOWN' } }, plate: { clock: '', sec: '', dead: true } });
    const over = running({ state: 'scoring' });
    expect(board(stateWith([over]), over, { nowMs: start + 200_000, live, lost: true })).toMatchObject({ alarm: '', plate: { dead: false } });
  });

  it('names a linked screen as a copy of its field, and a field only when there are two', () => {
    const state = stateWith([running()], { mode: { fieldMode: 'linked', fieldSystem: null, official: false } });
    expect(board(state, running(), { live }).head.field).toBe('Copy of Field 1');
    const two = { event: { name: 'Demo', fields: [{ fieldId: '1', label: 'North field' }, { fieldId: '2', label: 'South field' }] } };
    expect(board({ ...state, ...two }, running(), { live }).head.field).toBe('Copy of North field');
    expect(fieldTag(stateWith([], two), '1')).toBe('North field');
    expect(fieldTag(stateWith([], { event: { name: 'Demo', fields: [{ fieldId: '1', label: 'North field' }] } }), '1')).toBe('');
  });

  it('marks the yellow a team or an alliance carries, and a team that sits out, and nothing before', () => {
    const plain = boardSides(stateWith([running()]), running(), []);
    expect(plain.map((s) => [s.card, s.out, ...s.teams.map((t) => t.card)])).toEqual([[null, '', null, null], [null, '', null, null]]);
    const r = running();
    const state = stateWith([r], { cards: { teams: { '99902': 'yellow' }, alliances: { 3: 'yellow' } }, playoffs: { byMatch: { 'demo:qm1': { red: 3, blue: 1, sitsOut: { red: ['99905'], blue: [] } } } } as never });
    expect(boardSides(state, r, [])).toMatchObject([{ card: 'yellow', out: '99905', teams: [{ card: null }, { card: 'yellow' }] }, { card: null, out: '' }]);
  });
});

const nextOf = (f: unknown) => {
  expect((f as { kind: string }).kind).toBe('next');
  return f as NextFrame;
};

describe('the clock plate and the period bar', () => {
  /** Every second of a match, as the plate shows it. */
  const plates = (p: unknown) => {
    const timing = timingOf(p);
    const end = Math.max(...timing.periods.map((x) => x.endSec));
    const r = running();
    return Array.from({ length: end }, (_, t) => plateOf(timing, r, start + t * 1000 + 500)).filter((x, i, all) => x.per !== all[i - 1]?.per);
  };

  it('names each part of an FRC match as the crowd knows it', () => {
    expect(plates(frc).map((p) => p.per)).toEqual(['AUTO', 'TELEOP IN', 'TRANSITION', 'SHIFT 1', 'SHIFT 2', 'SHIFT 3', 'SHIFT 4', 'END GAME']);
    expect(plates(frc).at(-1)).toMatchObject({ sec: '' });
    expect(barView(timingOf(frc), running(), start).map((b) => b.label || b.icon)).toEqual(['AUTO', 'swap', '1', '2', '3', '4', 'END']);
  });

  it('counts down to the FLOWERS in an FTC match', () => {
    expect(plates(ftc).map((p) => p.per)).toEqual(['AUTO', 'TRANSITION', 'FLOWERS IN', 'FLOWERS OPEN']);
    const bar = barView(timingOf(ftc), running(), start);
    expect(bar.map((b) => b.label || b.icon)).toEqual(['AUTO', 'swap', 'TELEOP']);
    expect(bar[2]?.half).toBe('FLOWERS');
  });

  it('fills the bar with the match and leaves it full at the end', () => {
    for (const p of [frc, ftc, demo]) {
      const timing = timingOf(p);
      const end = Math.max(...timing.periods.map((x) => x.endSec));
      const done = (sec: number) => barView(timing, running(), start + sec * 1000).reduce((n, b) => n + b.fill * b.flex, 0);
      expect(done(0)).toBeCloseTo(0);
      expect(done(end / 2)).toBeCloseTo(end / 2, 3);
      expect(done(end)).toBeCloseTo(end, 3);
    }
  });
});

describe('up next', () => {
  it('goes to the first match still to play, with the two after it, and none when all are played', () => {
    const state = stateWith([record(1, 'posted', red, blue), ...[2, 3, 4, 5].map((n) => record(n, 'scheduled', blue, red))]);
    const f = nextFrame(state, T0 - 10 * 60_000);
    expect([f.code, ...f.later.map((l) => l.code)]).toEqual(['Q2', 'Q3', 'Q4']);
    expect(comingUp(state, T0, null, [])?.code).toBe('Q2');
    expect(comingUp(stateWith([record(1, 'posted', red, blue)]), T0, null, [])).toBeNull();
  });

  it('says how late it is from five minutes on, beside the time the teams were given', () => {
    const state = stateWith([record(1, 'scheduled', red, blue)]);
    const at = (min: number) => nextFrame(state, T0 + min * 60_000);
    expect(at(4).head.tag).toBeNull();
    expect(at(12)).toMatchObject({ head: { tag: { word: '12 MIN LATE' } }, when: `SCHEDULED ${clockTime(T0)}` });
    expect(at(200).head.tag?.word).toBe('RUNNING LATE');
  });

  it('says a match is played again', () => {
    const r = record(1, 'replayPending', red, blue, { isReplay: true });
    expect(nextOf(matchFrame(stateWith([r]), r, { pack, nowMs: T0 })).head).toMatchObject({ round: 'QUALIFICATION', tag: { word: 'PLAYED AGAIN' } });
  });

  it('knows when no match was ever loaded', () => {
    expect(beforeFirstMatch(stateWith([record(1, 'scheduled', red, blue)]))).toBe(true);
    expect(beforeFirstMatch(stateWith([record(1, 'posted', red, blue)]))).toBe(false);
    expect(beforeFirstMatch(stateWith([]))).toBe(false);
    const morning = stateWith([record(1, 'scheduled', red, blue)]);
    expect(firstMatchWords(morning, T0 - 60_000, null)).toBe(`First match: ${clockTime(T0)}`);
    expect(firstMatchWords(morning, T0 + 12 * 60_000, null)).toBe('The first match comes soon.');
  });
});

describe('the posted result', () => {
  const posted = record(1, 'posted', red, blue, { startedAt: iso(start) });
  const show = (r: MatchResult, patch: Partial<PublicState> = {}, p: unknown = pack, rec = posted) => matchFrame(stateWith([rec], { results: { 'demo:qm1': r }, ...patch }), rec, { pack: p as never, nowMs: start }) as ResultFrame;

  it('names the winner, the points by period, and the ranking points', () => {
    const f = show(result(), { rankings: { standings: { asOfMatch: null, official: true, rows: [{ rank: 4, team: '99901' }] } } as never });
    expect(f.kind).toBe('result');
    expect(f.head.tag?.word).toBe('OFFICIAL');
    expect(f.view.sides.map((s) => [s.score, s.won])).toEqual([[87, true], [64, false]]);
    expect(f.view.sides[0]?.teams.map((t) => t.rank)).toEqual([4, null]);
    expect(f.view.cards.map((c) => c.values)).toEqual([{ red: '30', blue: '20' }, { red: '47', blue: '44' }, { red: '+10', blue: '+0' }]);
    expect(f.view.rp?.sides).toMatchObject({ red: { first: true, total: 3 }, blue: { first: false, total: 1 } });
    expect(f.view.band).toBeNull();
  });

  it("uses the pack's own cards and goals when the core sent them", () => {
    const p = { ...pack, cards: [{ id: 'auto-fuel', label: 'AUTO FUEL', icon: 'goal' }, { id: 'foul', label: 'FOUL PTS', icon: 'flag' }], rpGoals: [{ id: 'energized', label: 'FUEL', aggregate: 'fuel', need: 100 }] };
    const r = result();
    r.sides.forEach((s, i) => Object.assign(s, { cardPoints: [54, i ? 0 : 5], aggregates: { fuel: i ? 40 : 120 }, rankingPoints: i ? {} : { win: 3, energized: 1 } }));
    const { cards, rp } = show(r, {}, p).view;
    expect(cards.map((c) => [c.label, c.values.red, c.values.blue])).toEqual([['AUTO FUEL', '54', '54'], ['FOUL PTS', '+5', '0']]);
    expect(rp?.sides.red).toEqual({ first: true, bars: [{ have: 120, got: true, part: 1 }], total: 4 });
    expect(rp?.sides.blue).toEqual({ first: false, bars: [{ have: 40, got: false, part: 0.4 }], total: 0 });
    // The number alone, with something else it needs missing: never a full bar.
    Object.assign(r.sides[0]!, { rankingPoints: { win: 3 } });
    expect(show(r, {}, p).view.rp?.sides.red).toEqual({ first: true, bars: [{ have: 120, got: false, part: 0.9 }], total: 3 });
  });

  it('calls a tie a tie, with no winner', () => {
    const tie = result({ result: { winner: null, tie: true } });
    tie.sides[1]!.score = 87;
    const { view } = show(tie);
    expect(view.sides.map((s) => s.won)).toEqual([false, false]);
    expect(view.band?.word).toBe('TIE');
    expect(view.rp?.first).toBe('TIE');
  });

  it('says when a tied final is played again, and the wins only when the next one is another final', () => {
    const tie = result({ result: { winner: null, tie: true } });
    tie.sides[1]!.score = 87;
    const again = record(2, 'scheduled', red, blue);
    const finals = (matchKeys: string[]) => ({ playoffs: { bracket: { champion: null, series: ['F1', 'F2', 'F3'].map((seriesId, i) => ({ seriesId, short: seriesId, column: 'finals', red: 1, blue: 2, winner: null, status: 'scheduled', matchKeys: i ? [] : matchKeys })) }, byMatch: Object.fromEntries(matchKeys.map((k) => [k, 'F1'])) } }) as never;
    const rec = { ...posted, match: { ...posted.match, level: 'final', set: 1, number: 1 } } as MatchRecord;
    const band = (keys: string[], next = again) => (matchFrame(stateWith([rec, next], { results: { 'demo:qm1': tie }, ...(finals(keys) as object) }), rec, { pack, nowMs: start }) as ResultFrame).view.band;
    expect(band(['demo:qm1', 'demo:qm2'])).toMatchObject({ word: 'TIE', icon: 'redo', note: `PLAY AGAIN AT ${clockTime(Date.parse(again.match.scheduledStart))}` });
    expect(band(['demo:qm1', 'demo:qm2'], { ...again, state: 'loaded' })).toMatchObject({ word: 'TIE', icon: 'redo' });
    expect(band(['demo:qm1'])).toMatchObject({ word: 'TIE', icon: null, note: 'SERIES 0 - 0' });
  });

  it('gives a playoff match to the side a disqualification or a tiebreaker named', () => {
    const rec = { ...posted, match: { ...posted.match, level: 'playoff', set: 8, number: 1 } };
    const dq = result({ outcome: { winner: 'blue', tie: false, reason: 'disqualification' } } as never);
    Object.assign(dq.sides[0]!, { disqualified: ['99901'] });
    expect(show(dq, {}, pack, rec).view.sides.map((s) => [s.won, s.dq])).toEqual([[false, true], [true, false]]);
    const broken = result({ result: { winner: null, tie: true }, outcome: { winner: 'blue', tie: false, reason: 'tiebreak', criterion: 'major foul points' } } as never);
    broken.sides[1]!.score = 87;
    const { view } = show(broken, {}, pack, rec);
    expect(view.sides.map((s) => s.won)).toEqual([false, true]);
    expect(view.band).toMatchObject({ word: 'TIE BROKEN BY', note: 'MAJOR FOUL POINTS' });
    expect(view.rp).toBeNull();
  });

  it('gives a card of the match in words, and a yellow carried into it only its mark', () => {
    const cards = [{ side: 'red', team: '99901', card: 'yellow' as const }, { side: 'blue', team: null, card: 'red' as const }];
    const { sides } = show(result({ cards }), { cards: { teams: { '99902': 'yellow', '99903': 'yellow' }, alliances: {} } }).view;
    expect(sides.map((s) => [s.card, ...s.teams.map((t) => t.card)])).toEqual([[null, 'yellow', 'yellow'], ['red', 'yellow', null]]);
    expect(sides.map((s) => [Boolean(s.given), ...s.teams.map((t) => Boolean(t.given))])).toEqual([[false, true, false], [true, false, false]]);
  });

  it('says where each alliance goes next', () => {
    const series = (seriesId: string, column: string, redA: number | null, blueA: number | null, winner: number | null) => ({ seriesId, short: seriesId, column, red: redA, blue: blueA, winner, status: winner ? 'decided' : 'scheduled' });
    const m1 = series('M1', 'upper', 1, 4, 1);
    const at = (champion: number | null, ...rest: unknown[]) => stateWith([], { playoffs: { bracket: { series: [m1, ...rest], champion }, byMatch: {} } as never });
    const on = at(null, series('M3', 'lower', 4, 3, null), series('M4', 'upper', 1, 2, null));
    expect(goLine(on, m1, 1)).toMatchObject({ word: 'ADVANCES', what: 'M4' });
    expect(goLine(on, m1, 4)).toMatchObject({ word: 'TO LOWER BRACKET', what: 'M3' });
    expect(goLine(at(null), series('M3', 'lower', 4, 3, 3), 4)).toMatchObject({ word: 'ELIMINATED' });
    const f1 = series('F1', 'finals', 1, 2, 2);
    expect(goLine(at(2, f1), f1, 2)?.word).toBe('CHAMPIONS');
    // First to two: the wins so far.
    expect(goLine(at(null, f1, series('F2', 'finals', 1, 2, null), series('F3', 'finals', 1, 2, null)), f1, 2)).toMatchObject({ word: 'LEADS', what: '1 - 0' });
    // Double elimination with one loss each: a second final.
    expect(goLine(at(null, f1, series('F2', 'finals', 1, 2, null)), f1, 1)).toEqual({ icon: 'to', word: 'NEXT', what: 'FINAL 2' });
  });
});

describe('the status card', () => {
  it('gives the time play goes on, and never one that has passed', () => {
    const card = (returnAt: string | null) => cardFrame({ kind: 'lunch', message: 'Back soon', returnAt }, T0).back;
    expect(card(iso(T0 + 60_000))).toBe(`BACK AT ${clockTime(T0 + 60_000)}`);
    expect(card(iso(T0 - 60_000))).toBe('BACK SOON');
    expect(card(null)).toBe('');
  });
});
