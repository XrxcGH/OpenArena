/**
 * Head referee words and the commit sheet (audit medium 21 and 29): the
 * first tap on Commit opens a sheet; only the sheet commits.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SCORES_CHANGED, commitSummary, dqLabel, stateWord } from '../ref/review-words.js';

const side = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);

describe('review words', () => {
  it('names states in words', () => {
    expect(stateWord('underReview')).toBe('Under review');
    expect(stateWord('aborted')).toBe('Stopped');
    expect(stateWord('somethingNew')).toBe('somethingNew');
  });

  it('labels the disqualify buttons both ways', () => {
    expect(dqLabel('99907', false)).toBe('Disqualify 99907');
    expect(dqLabel('99907', true)).toBe('\u2715 99907 disqualified');
  });

  it('lists the scores and any disqualified team on the commit sheet', () => {
    const one = commitSummary({ red: 48, blue: 39 }, side, ['99907']);
    expect(one).toEqual({ title: 'Commit this result?', scores: 'Red 48, Blue 39.', dq: 'Disqualified: 99907.' });
    expect(commitSummary({ red: 48, blue: 39 }, side, []).dq).toBe('No team is disqualified.');
  });

  it('writes no Winner and no dashes', () => {
    const all = JSON.stringify([commitSummary({ red: 1, blue: 2 }, side, ['99901']), SCORES_CHANGED, dqLabel('1', true), dqLabel('1', false)]);
    expect(all).not.toMatch(/Winner|[\u2013\u2014]/);
  });
});

describe('referee.js commit', () => {
  const src = readFileSync(new URL('../ref/referee.js', import.meta.url), 'utf8');
  it('posts a commit only from the sheet', () => {
    const posts = [...src.matchAll(/\/api\/review\/commit/g)];
    expect(posts).toHaveLength(1);
    const sheet = src.slice(src.indexOf('function commitSheet'));
    expect(sheet).toContain('/api/review/commit');
  });
  it('keeps the sheet inline, never a full-screen modal', () => {
    expect(src).toContain("class: 'fs-confirm', role: 'group'");
    expect(src).not.toContain("role: 'alertdialog'");
    expect(src).toContain("document.getElementById('commit-title')?.focus()");
    expect(src).not.toMatch(/showModal|<dialog/);
  });
});
