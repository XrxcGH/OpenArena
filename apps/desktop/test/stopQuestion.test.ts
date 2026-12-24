import { describe, expect, it } from 'vitest';
import { stopQuestion } from '../src/stopQuestion.js';

describe('the question before OpenArena stops', () => {
  it('names the match that is running, and says it does not stop with OpenArena', () => {
    const q = stopQuestion(['Qualification 4'], false);
    expect(q.message).toBe('Qualification 4 is running. Stop OpenArena?');
    expect(q.detail).toContain('Stopping OpenArena does not stop the match.');
    expect(q.detail).toContain('still shows as running');
    expect(q.detail).toContain('The event log is kept.');
  });

  it('names every match when more than one field runs', () => {
    const q = stopQuestion(['Qualification 4', 'Qualification 5'], false);
    expect(q.message).toBe('Qualification 4 and Qualification 5 are running. Stop OpenArena?');
    expect(q.detail).toContain('Stopping OpenArena does not stop the matches.');
    expect(stopQuestion(['Final 1', 'Practice 1', 'Practice 2'], false).message).toBe('Final 1, Practice 1, and Practice 2 are running. Stop OpenArena?');
  });

  it('says nothing about a match when none runs', () => {
    expect(stopQuestion([], false)).toEqual({ message: 'Stop OpenArena?', detail: 'Screens and tablets lose their connection until OpenArena starts again. The event log is kept.' });
  });

  it('says that a restore is never stopped in the middle', () => {
    expect(stopQuestion([], false, true).detail).toContain('It stops when the restore is done, never in the middle.');
  });

  it('says when an update installs after the stop', () => {
    expect(stopQuestion([], false, false, '0.1.0-beta.12').detail).toBe('Screens and tablets lose their connection until OpenArena starts again. The event log is kept. OpenArena then updates to 0.1.0-beta.12 and opens again by itself, in about a minute. Leave the computer on.');
  });

  it('still says what a stop would lose, also while a match runs', () => {
    expect(stopQuestion([], true).detail).toContain('The last Stop All, match end, or emergency banner change is not saved.');
    const both = stopQuestion(['Qualification 4'], true).detail;
    expect(both).toContain('Stopping OpenArena does not stop the match.');
    expect(both).toContain('The last Stop All, match end, or emergency banner change is not saved.');
    expect(both).not.toContain('The event log is kept.');
  });
});