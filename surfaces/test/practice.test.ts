import { describe, expect, it } from 'vitest';
import { MESSAGES, PRACTICE_LINE as DOMAIN_PRACTICE_LINE } from '@openarena/domain';
import { isPractice, matchShort, matchStatusLine, matchTitle, scoreView, timerPlate, type MatchRecord } from '../shared/model.js';
import { PRACTICE_LINE, SAYS } from '../shared/says.js';
import { record, stateWith } from './fixtures.js';

/** A practice record: level practice, key pm<N>. */
function practice(n: number, state: string, red: string[], blue: string[]): MatchRecord {
  const r = record(n, state, red, blue);
  return { ...r, match: { ...r.match, matchKey: `pm${n}`, level: 'practice' } };
}

describe('practice matches on the screens', () => {
  it('the practice line and the four practice lines match the domain word for word', () => {
    expect(PRACTICE_LINE).toBe(DOMAIN_PRACTICE_LINE);
    for (const key of ['practiceRunning', 'practiceScoring', 'practiceFinal', 'practiceStopped'] as const) {
      const m = MESSAGES[`surface.${key}`];
      expect(SAYS[key]).toEqual({ what: m.what, todo: m.todo });
    }
  });

  it('titles a practice match "Practice 3", short form too', () => {
    const r = practice(3, 'loaded', ['99901'], []);
    expect(isPractice(r.match)).toBe(true);
    expect(matchTitle(r.match)).toBe('Practice 3');
    expect(matchShort(r.match)).toBe('Practice 3');
  });

  it('says practice in every state after load', () => {
    expect(matchStatusLine(practice(3, 'loaded', [], []))).toBe(SAYS.loaded);
    expect(matchStatusLine(practice(3, 'running', [], []))).toBe(SAYS.practiceRunning);
    expect(matchStatusLine(practice(3, 'scoring', [], []))).toBe(SAYS.practiceScoring);
    expect(matchStatusLine(practice(3, 'underReview', [], []))).toBe(SAYS.practiceScoring);
    expect(matchStatusLine(practice(3, 'committed', [], []))).toBe(SAYS.practiceFinal);
    expect(matchStatusLine(practice(3, 'posted', [], []))).toBe(SAYS.practiceFinal);
    expect(matchStatusLine(practice(3, 'aborted', [], []))).toBe(SAYS.practiceStopped);
    // A qualification match keeps its own lines.
    expect(matchStatusLine(record(3, 'running', [], []))).toBe(SAYS.running);
  });

  it('a practice final with official false shows Winner and the practice line', () => {
    const r = practice(3, 'committed', ['99901'], ['99902']);
    const state = stateWith([r], {
      results: { pm3: { matchKey: 'pm3', official: false, source: 'openarena', sides: [{ id: 'red', teams: ['99901'], score: 45 }, { id: 'blue', teams: ['99902'], score: 30 }], result: { winner: 'red', tie: false } } },
    });
    const v = scoreView(state, r);
    expect(v.kind).toBe('final');
    expect(v.label).toBe(PRACTICE_LINE);
    expect(v.sides.find((s) => s.id === 'red')!.word).toBe('Winner');
  });

  it('live practice scores carry the practice line', () => {
    const r = practice(3, 'running', ['99901'], []);
    const v = scoreView(stateWith([r]), r, { pm3: [{ id: 'red', score: 10 }, { id: 'blue', score: 0 }] });
    expect(v.kind).toBe('live');
    expect(v.label).toBe(PRACTICE_LINE);
  });

  it('the timer plate says practice while running and when stopped', () => {
    const r = practice(3, 'running', ['99901'], []);
    expect(timerPlate(r, { phase: 'play', periodLabel: 'AUTO' } as never, 0).line).toBe(SAYS.practiceRunning);
    expect(timerPlate({ ...r, state: 'aborted' }, { phase: 'stopped', periodLabel: '' } as never, 0).line).toBe(SAYS.practiceStopped);
  });
});
