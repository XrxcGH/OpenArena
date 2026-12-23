/**
 * The audience display holds a posted final score (audit high 4), and the
 * pit deck and audience show what is on the field (audit 19, 35, low 9, 15).
 */
import { describe, expect, it } from 'vitest';
import { deckRows, deckTimesNote, displayRecord, heldResult, idlePlan, matchStatusLine, nowPlaying, nowPlayingLine, plainSides, resultHoldMs, scoreView, RESULT_HOLD_SEC } from '../shared/model.js';
import type { MatchRecord, MatchResult } from '../shared/model.js';
import { FIELD_NOW, PRACTICE_LINE, SAYS, TIMES_ESTIMATED, TIMES_SCHEDULED } from '../shared/says.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const result = (key: string, red: number, blue: number, extra: Partial<MatchResult> = {}): MatchResult => ({
  matchKey: key,
  official: true,
  source: 'openarena',
  sides: [
    { id: 'red', teams: [], score: red },
    { id: 'blue', teams: [], score: blue },
  ],
  result: { winner: red > blue ? 'red' : red < blue ? 'blue' : null, tie: red === blue },
  ...extra,
});

const onField = (r: MatchRecord, fieldId: string): MatchRecord => ({ ...r, match: { ...r.match, fieldId } });

describe('heldResult', () => {
  const posted = record(4, 'posted', ['99901', '99902'], ['99903', '99904']);
  const key = posted.match.matchKey;
  const state = stateWith([posted], { results: { [key]: result(key, 48, 39) } });
  const hold = RESULT_HOLD_SEC * 1000;

  it('keeps the posted result up inside the hold and lets it go at the hold', () => {
    expect(heldResult(state, { [key]: T0 }, T0 + hold - 1, hold, null)).toBe(posted);
    expect(heldResult(state, { [key]: T0 }, T0 + hold, hold, null)).toBeNull();
  });

  it('ignores a record that is not posted, has no result, was discarded, or is on another field', () => {
    const loaded = { ...posted, state: 'loaded' };
    expect(heldResult(stateWith([loaded], { results: state.results }), { [key]: T0 }, T0 + 1000, hold, null)).toBeNull();
    expect(heldResult(stateWith([posted]), { [key]: T0 }, T0 + 1000, hold, null)).toBeNull();
    expect(heldResult(stateWith([], { results: state.results }), { [key]: T0 }, T0 + 1000, hold, null)).toBeNull();
    expect(heldResult(state, { [key]: T0 }, T0 + 1000, hold, '2')).toBeNull();
    expect(heldResult(state, { [key]: T0 }, T0 + 1000, hold, '1')).toBe(posted);
  });

  it('never holds a time far in the future', () => {
    expect(heldResult(state, { [key]: T0 + 60_000 }, T0, hold, null)).toBeNull();
  });

  it('picks the latest of two posted results', () => {
    const other = record(5, 'posted', ['99905', '99906'], ['99907', '99908']);
    const k5 = other.match.matchKey;
    const s = stateWith([posted, other], { results: { [key]: result(key, 48, 39), [k5]: result(k5, 10, 20) } });
    expect(heldResult(s, { [key]: T0, [k5]: T0 + 5000 }, T0 + 6000, hold, null)).toBe(other);
    expect(heldResult(s, { [key]: T0 + 5000, [k5]: T0 }, T0 + 6000, hold, null)).toBe(posted);
  });

  it('shows the official final with the result words, and says Final score', () => {
    const view = scoreView(state, posted);
    expect(view.kind).toBe('final');
    expect(view.sides.map((s) => [s.score, s.word])).toEqual([
      [48, 'Winner'],
      [39, ''],
    ]);
    expect(matchStatusLine(posted)).toBe(SAYS.posted);
  });

  it('shows a held practice final with the practice line', () => {
    const p = { ...posted, match: { ...posted.match, level: 'practice', number: 1 } };
    const s = stateWith([p], { results: state.results });
    expect(heldResult(s, { [key]: T0 }, T0 + 1000, hold, null)).toBe(p);
    expect(scoreView(s, p).label).toBe(PRACTICE_LINE);
    expect(matchStatusLine(p)).toBe(SAYS.practiceFinal);
  });
});

describe('displayRecord', () => {
  const posted = record(4, 'posted', ['99901', '99902'], ['99903', '99904']);
  const key = posted.match.matchKey;
  const hold = RESULT_HOLD_SEC * 1000;
  const results = { [key]: result(key, 48, 39) };

  it('keeps the posted score up when the next match is loaded within the hold', () => {
    const next = record(5, 'loaded', ['99905', '99906'], ['99907', '99908']);
    const s = stateWith([posted, next], { results });
    expect(displayRecord(s, { [key]: T0 }, T0 + 5000, hold, null)).toBe(posted);
    expect(displayRecord(s, { [key]: T0 }, T0 + 5000, hold, '1')).toBe(posted);
    // After the hold, the loaded match takes the screen.
    expect(displayRecord(s, { [key]: T0 }, T0 + hold, hold, null)).toBe(next);
  });

  it('shows a running match over a held result', () => {
    const next = record(5, 'running', ['99905', '99906'], ['99907', '99908']);
    const s = stateWith([posted, next], { results });
    expect(displayRecord(s, { [key]: T0 }, T0 + 5000, hold, null)).toBe(next);
  });

  it('shows the held result with nothing on the field, and nothing after the hold', () => {
    const s = stateWith([posted], { results });
    expect(displayRecord(s, { [key]: T0 }, T0 + 5000, hold, null)).toBe(posted);
    expect(displayRecord(s, { [key]: T0 }, T0 + hold, hold, null)).toBeNull();
  });
});

describe('resultHoldMs', () => {
  const state = stateWith([]);
  it('reads ?hold= in seconds, from 0 to 300', () => {
    expect(resultHoldMs(state, new URLSearchParams('hold=0'))).toBe(0);
    expect(resultHoldMs(state, new URLSearchParams('hold=12'))).toBe(12_000);
    expect(resultHoldMs(state, new URLSearchParams('hold=999'))).toBe(300_000);
    expect(resultHoldMs(state, new URLSearchParams('hold=-5'))).toBe(0);
  });
  it('falls back to the host setting, then 30 s', () => {
    expect(resultHoldMs(stateWith([], { display: { credit: true, resultHoldSec: 45 } }), new URLSearchParams())).toBe(45_000);
    expect(resultHoldMs(state, new URLSearchParams())).toBe(30_000);
    expect(resultHoldMs(state, new URLSearchParams('hold=abc'))).toBe(30_000);
    expect(resultHoldMs(state, new URLSearchParams('hold='))).toBe(30_000);
  });
});

describe('deckRows', () => {
  it('lists the match on the field first with what it is doing, and never a match twice', () => {
    const running = record(3, 'running', ['99901', '99902'], ['99903', '99904'], { startedAt: iso(T0) });
    const next = record(4, 'scheduled', ['99905', '99906'], ['99907', '99908']);
    const rows = deckRows(stateWith([running, next]), T0);
    expect(rows.map((r) => [r.record.match.number, r.now])).toEqual([
      [3, FIELD_NOW.running],
      [4, ''],
    ]);
    expect(rows[0]!.now).toBe('Playing now');
  });

  it('says On the field for a loaded match and Stopped for an aborted one, and leaves posted matches out', () => {
    const loaded = record(4, 'loaded', ['99901', '99902'], ['99903', '99904']);
    const aborted = onField(record(2, 'aborted', ['99905', '99906'], ['99907', '99908']), '2');
    const posted = record(1, 'posted', ['99909', '99910'], ['99911', '99912']);
    const rows = deckRows(stateWith([posted, aborted, loaded]), T0);
    expect(rows.map((r) => [r.record.match.number, r.now])).toEqual([
      [4, 'On the field'],
      [2, 'Stopped'],
    ]);
    expect(new Set(rows.map((r) => r.record.match.matchKey)).size).toBe(rows.length);
  });

  it('names the kind of times in the head note', () => {
    const rows = deckRows(stateWith([record(4, 'scheduled', ['99901'], ['99902'])]), T0);
    expect(deckTimesNote(rows, T0)).toBe(TIMES_SCHEDULED);
    const rec = rows[0]!.record;
    expect(deckTimesNote([{ record: rec, atMs: T0, label: 'Estimate', now: '' }], T0)).toBe(TIMES_ESTIMATED);
    expect(deckTimesNote([{ record: rec, atMs: null, label: '', now: 'Playing now' }], T0)).toBe('');
  });
});

describe('fields', () => {
  it('idlePlan for field 2 ignores field 1\'s next match', () => {
    const next = record(4, 'scheduled', ['99901', '99902'], ['99903', '99904']);
    expect(idlePlan(stateWith([next]), '1').panels).toContain('next');
    expect(idlePlan(stateWith([next]), '2').panels).not.toContain('next');
  });

  it('nowPlaying leaves out this screen\'s own field and lists the others', () => {
    const one = record(3, 'running', ['99901', '99902'], ['99903', '99904']);
    const two = onField(record(4, 'scoring', ['99905', '99906'], ['99907', '99908']), '2');
    const state = stateWith([one, two]);
    expect(nowPlaying(state, '1').map((r) => r.match.number)).toEqual([4]);
    expect(nowPlaying(state, null).map((r) => r.match.number)).toEqual([3, 4]);
    expect(nowPlayingLine(state, two)).toBe('Now playing on Field 2: Qualification 4');
  });
});

describe('three-team alliances', () => {
  it('keeps every team of a three-team side', () => {
    const r = record(7, 'loaded', ['25500', '25501', '25502'], ['25503', '25504', '25505']);
    const sides = plainSides(stateWith([r]), r);
    expect(sides.map((s) => s.teams.map((t) => t.number))).toEqual([
      ['25500', '25501', '25502'],
      ['25503', '25504', '25505'],
    ]);
  });
});
