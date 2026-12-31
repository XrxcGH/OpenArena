/**
 * What the audience, pit and timer screens say about things that are not known
 * yet, and the names of a final: found when the screens were looked at again.
 */
import { describe, expect, it } from 'vitest';
import frc from '@openarena/schemas/data/packs/frc-2026-rebuilt.json';
import { boardSides, boardTitle, roundOf, withPieces } from '../shared/board-view.js';
import type { MatchRecord, PublicState } from '../shared/model.js';
import { matchFrame, type BoardFrame, type ResultFrame } from '../display/frame.js';
import { pitStrip } from '../pit/pit-view.js';
import { timerView } from '../timer/timer-view.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const pack = { ...frc, pieces: { label: 'FUEL', one: 'FUEL', icon: 'goal' } } as any;
const labels = [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }];
const red = ['99901', '99902', '99903'];
const blue = ['99904', '99905', '99906'];
const clockText = (ms: number) => String(ms);
const running = (extra: Partial<MatchRecord> = {}) => record(1, 'running', red, blue, { startedAt: iso(T0), ...extra });

/** Final `n` of a bracket with `finals` finals planned. */
function final(n: number, finals: number, state = 'running') {
  const r = record(1, state, red, blue, { startedAt: iso(T0) });
  r.match = { ...r.match, level: 'final', set: n, number: 1 } as never;
  const key = r.match.matchKey;
  const series = Array.from({ length: finals }, (_, i) => ({ seriesId: `F${i + 1}`, short: `F${i + 1}`, column: 'finals', red: 1, blue: 2, winner: null, status: 'open', scores: null, matchKeys: i + 1 === n ? [key] : [] }));
  const results = { [key]: { matchKey: key, official: true, source: 'openarena', sides: [{ id: 'red', teams: red, score: 9 }, { id: 'blue', teams: blue, score: 4 }], result: { winner: 'red', tie: false }, committedAt: iso(T0) } };
  return { r, state: stateWith([r], { ...(state === 'posted' ? { results } : {}), playoffs: { byMatch: {}, selection: { alliances: [] }, bracket: { formatId: 'none', champion: null, series } } } as unknown as Partial<PublicState>) };
}

describe('a goal that nobody named yet', () => {
  it('is marked as not known during a shift, and at no other time', () => {
    const known = (r: MatchRecord, sec: number | null) => withPieces(boardSides(stateWith([r]), r, []), pack, r, [{ id: 'red', pieces: 5 }, { id: 'blue', pieces: 1 }] as never, sec === null ? null : T0 + sec * 1000).map((s) => s.pieces?.known);
    expect(known(running(), 40)).toEqual([false, false]);
    expect(known(running(), 5)).toEqual([true, true]);
    expect(known(running({ goalFirst: { side: 'red', by: 'count' } } as never), 40)).toEqual([true, true]);
    // The clock may be wrong or the match stopped: those looks stay as they are.
    expect(known(running(), null)).toEqual([true, true]);
  });
});

describe('the lineup of four teams', () => {
  const four = (state: string, extra = {}, listed = true) => {
    const r = record(1, state, red, blue, extra);
    r.match = { ...r.match, level: 'playoff', set: 1 };
    const alliances = [{ alliance: 1, members: ['99901', '99907', '99902', '99903'] }, { alliance: 8, members: ['99904', '99905', '99906', '99908'] }];
    const playoffs = { byMatch: { [r.match.matchKey]: { red: 1, blue: 8, sitsOut: { red: ['99907'], blue: ['99908'] } } }, selection: { alliances }, bracket: { formatId: 'none', champion: null, series: [] } };
    if (!listed) playoffs.selection.alliances = [];
    return boardSides(stateWith([r], { playoffs } as unknown as Partial<PublicState>), r, []);
  };
  it('names all four and marks nobody before the match starts', () => {
    expect(four('loaded').map((s) => [s.hidden, s.out, s.teams.map((t) => t.number)])).toEqual([
      [true, '', ['99901', '99907', '99902', '99903']],
      [true, '', ['99904', '99905', '99906', '99908']],
    ]);
  });
  it('does not give it away when only the match itself names the fourth team', () => {
    // In the order of the numbers: the one that sits out must not stand last.
    expect(four('loaded', {}, false).map((s) => [s.hidden, s.out, s.teams.map((t) => t.number)])).toEqual([
      [true, '', ['99901', '99902', '99903', '99907']],
      [true, '', ['99904', '99905', '99906', '99908']],
    ]);
    expect(four('running', { startedAt: iso(T0) }, false).map((s) => s.out)).toEqual(['99907', '99908']);
  });
  it('keeps the order of the alliance once it runs, not that of the stations', () => {
    expect(four('running', { startedAt: iso(T0) }).map((s) => s.teams.map((t) => t.number))).toEqual([['99901', '99902', '99903'], ['99904', '99905', '99906']]);
  });
  it('says who sits out once it runs', () => {
    expect(four('running', { startedAt: iso(T0) }).map((s) => [s.hidden, s.out])).toEqual([[false, '99907'], [false, '99908']]);
  });
});

describe('the name of a final', () => {
  it('has no number while there may be only one', () => {
    const one = final(1, 1);
    const three = final(1, 3);
    expect(boardTitle(one.state, one.r.match)).toBe('FINAL');
    expect(boardTitle(three.state, three.r.match)).toBe('FINAL 1');
    expect((matchFrame(one.state, one.r, { pack, nowMs: T0 + 5000 } as never) as BoardFrame).head.title).toBe('FINAL');
  });
  it('is written out in the pit, where F2 reads as field 2', () => {
    const code = (n: number, finals: number, state: string) => (pitStrip(final(n, finals, state).state, T0 + 5000, { pack, labels, clockText } as never) as { code: string } | null)?.code;
    expect(code(2, 3, 'running')).toBe('FINAL 2');
    expect(code(1, 1, 'running')).toBe('FINAL');
  });
  it('is written out on up next too', () => {
    const code = (n: number, finals: number) => { const f = final(n, finals, 'loaded'); return (matchFrame(f.state, f.r, { pack, nowMs: T0 } as never) as unknown as { code: string }).code; };
    expect([code(1, 1), code(1, 3), code(2, 3)]).toEqual(['FINAL', 'FINAL 1', 'FINAL 2']);
  });
  it('keeps the round of a match that is played again', () => {
    const r = running({ isReplay: true });
    r.match = { ...r.match, level: 'playoff', set: 7, number: 2 };
    const state = stateWith([r], { playoffs: { byMatch: {}, bracket: { formatId: 'double-8', champion: null, series: [{ seriesId: 'M7', column: 'upper', matchKeys: [r.match.matchKey] }] } } as unknown as PublicState['playoffs'] });
    expect(roundOf(state, r)).toBe('UPPER ROUND 2, PLAYED AGAIN');
  });
});

describe('a station timer', () => {
  it('has room for the full name of the transition shift, the general timer has not', () => {
    const r = running();
    const per = (station?: string) => timerView(stateWith([r]), { pack, profile: { sides: labels } } as never, T0 + 25_000, station ? { station } : {}).plate.per;
    expect(per()).toBe('TRANSITION');
    expect(per('blue2')).toBe('TRANSITION SHIFT');
  });
});

describe('a season whose one part is the whole score', () => {
  it('has no card that only says the two large numbers again', () => {
    const cards = (red: number, blue: number) => {
      const { r, state } = final(1, 1, 'posted');
      (state as any).results[r.match.matchKey].sides.forEach((side: any, i: number) => (side.cardPoints = [[red, blue][i]]));
      const f = matchFrame(state, r, { pack: { ...frc, cards: [{ id: 'all', label: 'SCORE', icon: null }] }, nowMs: T0 } as never) as ResultFrame;
      return f.view.cards.length;
    };
    expect(cards(9, 4)).toBe(0);
    expect(cards(9, 3)).toBe(1);
  });
});
