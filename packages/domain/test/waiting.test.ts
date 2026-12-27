import { describe, expect, it } from 'vitest';
import { waitingFor, type WaitFacts, type WaitTablet } from '../src/index.js';
import { CREW_EXAMPLES } from './crew-examples.js';

const NOW = Date.parse('2026-12-27T18:43:00.000Z');
const red: WaitTablet = { id: 'red', label: 'RED SCORER', here: true, done: true };
const blue: WaitTablet = { id: 'blue', label: 'BLUE SCORER', here: true, done: false };
const facts = (state: NonNullable<WaitFacts['match']>['state'] | null, more: Partial<WaitFacts> = {}): WaitFacts => ({
  programId: 'frc', match: state ? { short: 'Q14', state } : null, next: 'Q15', tablets: [red, blue], canStart: true, now: NOW, ...more,
});
const text = (f: WaitFacts) => {
  const w = waitingFor(f);
  return w ? `${w.tone} ${w.text}${w.more ? ` +${w.more}` : ''}` : null;
};

describe('who everyone is waiting for', () => {
  it('walks a match from load to post', () => {
    expect(text(facts(null))).toBe('normal DESK: LOAD Q15');
    expect(text(facts('loaded'))).toBe('normal DESK: START');
    expect(text(facts('running'))).toBeNull();
    expect(text(facts('scoring'))).toBe('normal BLUE SCORER TO SEND THE COUNT');
    expect(text(facts('underReview', { tablets: [red] }))).toBe('quiet HEAD REFEREE OR DESK: COMMIT');
    expect(text(facts('committed'))).toBe('normal DESK: POST');
    expect(text(facts('posted', { next: null }))).toBeNull();
  });

  it('goes yellow for a late count at the time of each program, and never for the head referee', () => {
    const at = (sec: number, programId = 'frc') => waitingFor(facts('scoring', { programId, overAt: NOW - sec * 1000 }))!;
    expect(at(44).tone).toBe('normal');
    expect(at(45)).toMatchObject({ tone: 'yellow', tell: false });
    expect(at(105).tell).toBe(true);
    expect(at(89, 'ftc').tone).toBe('normal');
    expect(at(90, 'ftc').tone).toBe('yellow');
    expect(waitingFor(facts('underReview', { tablets: [red], overAt: NOW - 3_600_000 }))!.tone).toBe('quiet');
  });

  it('names a tablet with no link before one that only counts', () => {
    expect(text(facts('scoring', { tablets: [{ ...red, done: false }, { ...blue, here: false }] }))).toBe('yellow BLUE SCORER TABLET: NO LINK +1');
    expect(text(facts('loaded', { tablets: [red, { ...blue, here: false }] }))).toBe('yellow BLUE SCORER TABLET: NO LINK');
  });

  it('puts an emergency and a stop before a hold, and a hold before the rest, never over a running match', () => {
    const hold = { heldBy: 'headReferee', reason: null, at: '2026-12-27T18:40:00.000Z' } as const;
    expect(text(facts('loaded', { hold, emergencyAt: hold.at }))).toBe('red EMERGENCY');
    expect(text(facts('aborted', { hold }))).toBe('red MATCH STOPPED');
    expect(text(facts('loaded', { hold }))).toBe('yellow HELD BY HEAD REFEREE');
    expect(text(facts('running', { hold }))).toBeNull();
  });

  it('follows the crew: Submit, the card read aloud, then the post', () => {
    const crew = (name: string) => CREW_EXAMPLES[name]!.desk;
    const over = (c: WaitFacts['crew']) => text(facts('underReview', { tablets: [red], crew: c }));
    expect(over(crew('afterTheMatch'))).toBe('quiet HEAD REFEREE: SUBMIT');
    expect(over(crew('submitted'))).toBe('quiet CARD: READ IT ALOUD');
    const read = { ...crew('submitted'), announce: { needed: true, done: true, lines: [] }, canPost: true };
    expect(over(read)).toBe('normal DESK: POST');
    expect(waitingFor(facts('underReview', { tablets: [red], crew: read, postableAt: NOW - 30_000 }))).toMatchObject({ tone: 'yellow', tell: true });
    expect(over({ ...read, submit: { ...read.submit, state: 'changed' }, canPost: false })).toBe('quiet HEAD REFEREE: SUBMIT');
  });
});
