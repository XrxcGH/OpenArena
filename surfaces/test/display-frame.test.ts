/**
 * The audience display's view models: which header, halves, center column,
 * rail, says-why line, and foot each screen shows, from public state.
 */
import { describe, expect, it } from 'vitest';
import demo from '@openarena/schemas/data/packs/demo-fictional-ftc.json';
import type { Timing } from '../shared/clock.js';
import type { MatchResult } from '../shared/model.js';
import { ARENA_WORDS, LATE, PRACTICE_LINE, SAYS } from '../shared/says.js';
import { asPostedPreview, beforeFirstMatch, clockTime, fieldWord, headTag, matchFrame, matchOf, standbyFrame, upNextFrame } from '../display/frame.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const timing = { periods: demo.periods, clockAxis: demo.clockAxis } as unknown as Timing;
const start = T0 + 60 * 60_000;
const red = ['99901', '99902'];
const blue = ['99903', '99904'];
const running = (extra = {}) => record(1, 'running', red, blue, { startedAt: iso(start), period: 'auto', ...extra });

const result = (extra: Partial<MatchResult> = {}): MatchResult => ({
  matchKey: 'demo:qm1',
  official: true,
  source: 'openarena',
  sides: [
    { id: 'red', teams: red, score: 87, rankingPoints: { win: 2, bonus: 1 }, parts: [{ period: 'auto', points: 30 }, { period: 'teleop', points: 47 }, { period: 'penalty', points: 10 }] },
    { id: 'blue', teams: blue, score: 64, rankingPoints: { win: 0, bonus: 1 }, parts: [{ period: 'auto', points: 20 }, { period: 'teleop', points: 44 }, { period: 'penalty', points: 0 }] },
  ],
  result: { winner: 'red', tie: false },
  ...extra,
});

describe('the match frame', () => {
  it('sets up with teams only, the match length, and the event in the foot', () => {
    const r = record(1, 'loaded', red, blue);
    const f = matchFrame(stateWith([r, record(2, 'scheduled', blue, red)], { event: { name: 'Demo Scrimmage' } }), r, { timing, nowMs: start });
    expect(f).toMatchObject({ kind: 'setup', title: 'Qualification 1', of: 'of 2', field: 'Field 1', final: false, rec: 'Demo Scrimmage' });
    expect(f.center).toMatchObject({ mode: 'clock', phase: ARENA_WORDS.settingUp, quiet: true, clock: '2:30', sub: ARENA_WORDS.matchLength });
    expect(f.halves.map((h) => h.opts)).toEqual([{ teamsOnly: true }, { teamsOnly: true }]);
    expect(f.rail?.segments.length).toBeGreaterThan(0);
  });

  it('shows the live score on the washes with a leading pill, the period, and what comes next', () => {
    const r = running();
    const f = matchFrame(stateWith([r]), r, { timing, nowMs: start + 10_000, live: { 'demo:qm1': [{ id: 'red', score: 12 }, { id: 'blue', score: 30 }] } });
    expect(f.kind).toBe('live');
    expect(f.center).toMatchObject({ mode: 'clock', phase: 'AUTO', clock: '2:20', quiet: false });
    expect(f.center.sub).not.toBe('');
    expect(f.halves.map((h) => h.opts.score)).toEqual([true, true]);
    expect(f.halves[0]!.opts.pill ?? null).toBeNull();
    expect(f.halves[1]!.opts.pill?.word).toBe(ARENA_WORDS.leading);
  });

  it('keeps teams only while a live match has no score yet', () => {
    const r = running();
    const f = matchFrame(stateWith([r]), r, { timing, nowMs: start + 10_000 });
    expect(f.kind).toBe('live');
    expect(f.halves.map((h) => h.opts)).toEqual([{ teamsOnly: true }, { teamsOnly: true }]);
  });

  it('shows Practice score under the clock and the practice line in the foot', () => {
    const r = record(1, 'running', red, blue, { startedAt: iso(start), period: 'auto', match: { ...record(1, 'running', red, blue).match, matchKey: 'demo:pm1', level: 'practice' } });
    const f = matchFrame(stateWith([r]), r, { timing, nowMs: start + 10_000 });
    expect(f.center.sub).toBe(ARENA_WORDS.practiceScore);
    expect(f.of).toBe('');
    expect(f.rec).toBe(PRACTICE_LINE);
  });

  it('marks review halves plain and Unofficial, with the review steps in the center', () => {
    const r = running({ state: 'scoring' });
    const f = matchFrame(stateWith([r]), r, { timing, nowMs: start + 200_000, live: { 'demo:qm1': [{ id: 'red', score: 50 }, { id: 'blue', score: 40 }] } });
    expect(f.kind).toBe('review');
    expect(f.center).toMatchObject({ mode: 'review', phase: ARENA_WORDS.matchOver, quiet: true });
    expect(f.center.steps?.map((s) => s.state)).toEqual(['now', 'next', 'next']);
    // While scorers still enter, step 1 says so; it never claims their entries are in.
    expect(f.center.steps?.[0]?.label).toBe('Scorers are entering');
    expect(f.says).toEqual({ ...SAYS.scoring, icon: 'clock' });
    expect(f.halves.map((h) => h.opts)).toEqual([
      { score: true, plain: true, tag: ARENA_WORDS.unofficial },
      { score: true, plain: true, tag: ARENA_WORDS.unofficial },
    ]);
  });

  it('shows the final with the headline, the breakdown, no rail, and the result line', () => {
    const r = record(1, 'posted', red, blue, { startedAt: iso(start) });
    const f = matchFrame(stateWith([r], { results: { 'demo:qm1': result() } }), r, { timing, nowMs: start + 300_000 });
    expect(f.kind).toBe('final');
    expect(f.final).toBe(true);
    expect(f.rail).toBeNull();
    expect(f.center.mode).toBe('final');
    expect(f.center.headline).toBe('Red wins');
    expect(f.center.breakdown?.rows.length).toBeGreaterThan(0);
    expect(f.halves[0]!.opts.pill?.word).toBeTruthy();
    expect(f.rec).not.toBe('');
    expect(f.says).toEqual(expect.objectContaining({ what: expect.any(String) }));
  });

  it('holds a committed match under review with the last live score, never the committed one, until the desk posts it', () => {
    const r = record(1, 'committed', red, blue, { startedAt: iso(start) });
    const state = stateWith([r], { results: { 'demo:qm1': result() } });
    const f = matchFrame(state, r, { timing, nowMs: start + 300_000, live: { 'demo:qm1': [{ id: 'red', score: 80 }, { id: 'blue', score: 64 }] } });
    expect(f.kind).toBe('review');
    expect(f.tag?.word).toBe(ARENA_WORDS.committed);
    // The head referee is done: steps 1 and 2 are done, the final score is next, and the line says the desk posts it.
    expect(f.center.steps?.map((s) => s.state)).toEqual(['done', 'done', 'next']);
    expect(f.center.steps?.map((s) => s.label)).toEqual(['Scoring is closed', 'Score committed', 'Final score']);
    expect(f.says).toEqual({ ...SAYS.committedHeld, icon: 'clock' });
    expect(f.halves.map((h) => h.side.word)).toEqual(['', '']);
    expect(f.halves.map((h) => h.side.score)).toEqual([80, 64]);
    expect(f.halves[0]!.opts).toEqual({ score: true, plain: true, tag: ARENA_WORDS.unofficial });
    // A screen that kept no live score shows teams only: the committed 87 never goes on air before Post.
    const none = matchFrame(state, r, { timing, nowMs: start + 300_000 });
    expect(none.halves.map((h) => h.opts)).toEqual([{ plain: true, teamsOnly: true }, { plain: true, teamsOnly: true }]);
    expect(JSON.stringify(none.halves)).not.toContain('87');
  });

  it("draws a committed match as posted only in the desk's after-post preview", () => {
    const r = record(1, 'committed', red, blue, { startedAt: iso(start) });
    const state = stateWith([r], { results: { 'demo:qm1': result() } });
    const preview = asPostedPreview(state, new URLSearchParams('field=1&preview=1&as=posted'));
    const f = matchFrame(preview, preview.matches.byKey['demo:qm1']!, { timing, nowMs: start + 300_000 });
    expect(f.kind).toBe('final');
    expect(f.halves.map((h) => h.side.score)).toEqual([87, 64]);
    // A real screen, or the on-air preview, keeps the hold.
    expect(asPostedPreview(state, new URLSearchParams('field=1&as=posted'))).toBe(state);
    expect(asPostedPreview(state, new URLSearchParams('field=1&preview=1'))).toBe(state);
    const live = stateWith([running()]);
    expect(asPostedPreview(live, new URLSearchParams('field=1&preview=1&as=posted'))).toBe(live);
  });

  it('stops with the time left when this screen saw the stop, and no word when it did not', () => {
    const r = running({ state: 'aborted' });
    const seen = matchFrame(stateWith([r]), r, { timing, nowMs: start + 90_000, stoppedAt: start + 60_000 });
    expect(seen.kind).toBe('stopped');
    expect(seen.center).toMatchObject({ mode: 'stop', clock: '1:38', sub: ARENA_WORDS.timeLeft });
    expect(seen.halves.map((h) => h.opts)).toEqual([{ plain: true, teamsOnly: true }, { plain: true, teamsOnly: true }]);
    const late = matchFrame(stateWith([r]), r, { timing, nowMs: start + 90_000 });
    expect(late.center).toMatchObject({ clock: '', sub: '' });
  });

  it('names a linked screen as a copy of its field', () => {
    const r = record(1, 'loaded', red, blue);
    const state = stateWith([r], { mode: { fieldMode: 'linked', fieldSystem: null, official: false } });
    expect(headTag(state, 'setup', r)).toEqual({ word: 'Copy of Field 1', icon: null, tone: 'out' });
    expect(headTag(stateWith([r]), 'setup', r)?.word).toBe(ARENA_WORDS.settingUp);
    const named = { ...state, event: { name: 'Demo', fields: [{ fieldId: '1', label: 'North field' }] } };
    expect(headTag(named, 'setup', r)?.word).toBe('Copy of North field');
  });

  it('tags a match by its review step', () => {
    const word = (state: string) => headTag(stateWith([]), 'review', record(1, state, red, blue))?.word;
    expect(word('scoring')).toBe('Scorers entering');
    expect(word('underReview')).toBe('Under review');
  });
});

describe('header words', () => {
  it('counts matches at the same level, and none for a single match', () => {
    const a = record(1, 'loaded', red, blue);
    expect(matchOf(stateWith([a]), a)).toBe('');
    expect(matchOf(stateWith([a, record(2, 'scheduled', red, blue), record(3, 'scheduled', red, blue)]), a)).toBe('of 3');
    // The bracket adds matches as it goes, so a playoff count would be wrong.
    const playoff = (n: number) => ({ ...record(n, 'loaded', red, blue), match: { ...record(n, 'loaded', red, blue).match, level: 'playoff' } });
    expect(matchOf(stateWith([playoff(1), playoff(2)]), playoff(1))).toBe('');
  });

  it('takes the field label from the event, else Field N', () => {
    const state = stateWith([], { event: { name: 'Demo', fields: [{ fieldId: '2', label: 'North field' }] } });
    expect(fieldWord(state, '2')).toBe('North field');
    expect(fieldWord(state, '3')).toBe('Field 3');
    expect(fieldWord(state, null)).toBe('');
  });

  it('writes a clock time with no day period', () => {
    expect(clockTime(T0)).toMatch(/^\d{1,2}:\d{2}$/);
  });
});

describe('up next', () => {
  it("names the other field that is playing by the event's name for it", () => {
    const playing = record(1, 'running', red, blue);
    playing.match = { ...playing.match, fieldId: 'field2' };
    const next = record(2, 'scheduled', blue, red);
    const state = stateWith([playing, next], { event: { name: 'Demo', fields: [{ fieldId: '1', label: 'Field 1' }, { fieldId: 'field2', label: 'North field' }] } });
    expect(upNextFrame(state, T0, { fieldId: '1' })?.rec).toBe('Now playing on North field: Qualification 1');
  });

  it('shows the next match on the halves, its start, and the rows after it', () => {
    const state = stateWith([record(1, 'posted', red, blue), record(2, 'scheduled', blue, red), record(3, 'scheduled', red, blue), record(4, 'scheduled', blue, red)]);
    const f = upNextFrame(state, T0 - 10 * 60_000);
    expect(f).not.toBeNull();
    expect(f!.title).toBe('Qualification 2');
    expect(f!.tag.word).toBe(ARENA_WORDS.upNext);
    expect(f!.halves.map((h) => h.opts)).toEqual([{ teamsOnly: true }, { teamsOnly: true }]);
    expect(f!.time).toMatch(/^\d{1,2}:\d{2}$/);
    expect(f!.rows.map((r) => r.record.match.matchKey)).not.toContain('demo:qm2');
    expect(f!.rows.length).toBeLessThanOrEqual(3);
  });

  it('is null when nothing is left to play', () => {
    expect(upNextFrame(stateWith([record(1, 'posted', red, blue)]), T0)).toBeNull();
  });
});

describe('standby', () => {
  const standby = SAYS.noMatch;

  it('shows the first match card only before any match is loaded', () => {
    const before = stateWith([record(1, 'scheduled', red, blue), record(2, 'scheduled', blue, red)], { event: { name: 'Demo Scrimmage' } });
    expect(beforeFirstMatch(before)).toBe(true);
    const f = standbyFrame(before, T0 - 30 * 60_000, { game: 'Demo game', standby });
    expect(f).toMatchObject({ event: 'Demo Scrimmage', game: 'Demo game', field: 'Field 1' });
    expect(f.first?.title).toBe('Qualification 1');
    expect(f.first?.sides.map((s) => s.teams)).toEqual([red, blue]);
    expect(f.says.todo).toContain(f.first!.time);
    expect(f.says.icon).toBe('clock');
  });

  it('says the first match, and a match up next, is running late once its published time has passed', () => {
    const before = stateWith([record(1, 'scheduled', red, blue)]);
    const f = standbyFrame(before, T0 + 20 * 60_000, { standby });
    expect(f.first?.label).toBe(LATE);
    expect(f.says).toMatchObject(SAYS.firstMatchLate);
    const up = upNextFrame(before, T0 + 20 * 60_000);
    expect(up).toMatchObject({ startsLabel: ARENA_WORDS.scheduledFor, sub: LATE });
    expect(up?.time).toBe(f.first?.time);
  });

  it('names no game while no event is open', () => {
    expect(standbyFrame(stateWith([]), T0, { game: 'Demo game', standby: SAYS.noEvent }).game).toBe('');
    expect(standbyFrame(stateWith([]), T0, { game: 'Demo game', standby: SAYS.noSchedule }).game).toBe('Demo game');
  });

  it('falls back to the standby line once play has begun or nothing is published', () => {
    const played = stateWith([record(1, 'posted', red, blue)]);
    expect(beforeFirstMatch(played)).toBe(false);
    expect(beforeFirstMatch(stateWith([]))).toBe(false);
    const f = standbyFrame(played, T0, { standby });
    expect(f.first).toBeNull();
    expect(f.says).toMatchObject({ what: standby.what, todo: standby.todo, icon: 'clock' });
  });
});
