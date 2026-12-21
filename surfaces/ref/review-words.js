// @ts-check
/**
 * Words for the head referee panel: match states, the disqualify buttons, and
 * the commit sheet. No DOM here; tests run it in Node.
 */

/** Match states in words, never the raw ids. @type {Record<string, string>} */
export const STATE_WORDS = {
  scheduled: 'Scheduled',
  loaded: 'On the field',
  running: 'Running',
  scoring: 'Scoring',
  underReview: 'Under review',
  committed: 'Committed',
  posted: 'Posted',
  aborted: 'Stopped',
  replayPending: 'Replay next',
};

/** @param {string} state */
export function stateWord(state) {
  return STATE_WORDS[state] ?? state;
}

/**
 * A disqualify button's words. A disqualified team carries the stop glyph.
 * @param {string} team
 * @param {boolean} on
 */
export function dqLabel(team, on) {
  return on ? `\u2715 ${team} disqualified` : `Disqualify ${team}`;
}

/**
 * The commit sheet's lines: the final scores by side and any disqualified team.
 * @param {Record<string, number | unknown>} totals score by side id
 * @param {(id: string) => string} side a side's word
 * @param {string[]} dq disqualified team numbers
 */
export function commitSummary(totals, side, dq) {
  return {
    title: 'Commit this result?',
    scores: `${Object.entries(totals)
      .map(([id, n]) => `${side(id)} ${String(n)}`)
      .join(', ')}.`,
    dq: dq.length ? `Disqualified: ${dq.join(', ')}.` : 'No team is disqualified.',
  };
}

/** Shown when the scores move while the commit sheet is open. */
export const SCORES_CHANGED = 'The scores changed. Check them and commit again.';
