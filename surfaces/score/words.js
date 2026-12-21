// @ts-check
/**
 * Words on the scorer tablet: the side strip, the period cards, the bands
 * for match over, sent, sent back, and closed, and the Send final button.
 * The surface sentences shared with the catalog stay in shared/says.js.
 */

export const SCORER_WORDS = {
  youScore: 'you score this side',
  youScoreField: 'you score the shared field',
  yourEntry: 'Your entry',
  wholeMatch: 'Whole match',
  scoring: 'Scoring',
  locked: 'Locked',
  change: 'Change',
  done: 'Done',
  none: 'None',
  yes: 'Yes',
  no: 'No',
  sendFinal: 'Send final to the head referee',
  sendNow: 'Send now',
  sending: 'Sending final',
  sent: 'Sent',
  closed: 'Entries are closed',
  reviewing: 'The head referee is reviewing.',
  committedHint: 'The head referee committed the final score.',
  foulsNote: 'Fouls are set by the head referee, not on this tablet.',
  steps: ['Sent final', 'Head referee reviewing', 'Final score'],
};

/** @typedef {{ what: string, todo: string }} Line */

/** At the end of the match: check, then send final. @type {Line} */
export const CHECK_BAND = {
  what: 'Check every value against the field.',
  todo: 'Change anything that is wrong, then send final. Send final works with nothing entered: zero is an answer.',
};

/**
 * The head referee sent the match back to the scorers, with what to check when they said.
 * @param {string} [reason]
 * @returns {Line}
 */
export function sentBackBand(reason = '') {
  const why = reason.trim().replace(/[.!?]+$/, '');
  return {
    what: why ? `The head referee sent this back: ${why}.` : 'The head referee sent this back.',
    todo: 'Check every value against the field, change anything that is wrong, then send final again.',
  };
}

/** Under review, and this tablet never sent final. @type {Line} */
export const REVIEW_BAND = {
  what: 'The head referee is reviewing this match.',
  todo: 'Entries are closed. If something is wrong, tell the head referee.',
};

/** A loaded match: entry waits for the start. @type {Line} */
export const CLOSED_BAND = { what: 'Entry opens when the match starts.', todo: '' };

/**
 * After Send final, once the desk has it.
 * @param {string} time the wall-clock time the final was entered
 * @param {number} rev the entry's revision
 * @returns {Line}
 */
export const sentBand = (time, rev) => ({
  what: time ? `Sent to the head referee at ${time}.` : 'Sent to the head referee.',
  todo: `${rev > 0 ? `Revision ${rev}. ` : ''}Entry is locked while they review it. If something is wrong, tell the head referee; they can send it back.`,
});

/**
 * Send final, saved here and not yet at the desk.
 * @param {string} status the queue's line, such as the offline line
 * @returns {Line}
 */
export const sendingBand = (status) => ({ what: 'Sending final to the head referee.', todo: status });

/** "Red alliance · you score this side". @param {string} side */
export const sideStripLabel = (side) => `${side} alliance \u00b7 ${SCORER_WORDS.youScore}`;

/** "Field · you score the shared field". @param {string} field */
export const fieldStripLabel = (field) => `${field} \u00b7 ${SCORER_WORDS.youScoreField}`;

/** "Opens at 0:30" on a card whose period has not started. @param {string} time */
export const opensAt = (time) => `Opens at ${time}`;

/** The disabled Send final before the match ends: "Send final opens at 0:00". @param {string} time */
export const sendFinalOpensAt = (time) => `Send final opens at ${time}`;

/** The last step once committed: "Final score: Red 87". @param {string} score */
export const finalScoreStep = (score) => (score ? `Final score: ${score}` : 'Final score');

/** The sign-in heading on a scorer tablet: "Sign in as the Red scorer". @param {string} station */
export const signInTitle = (station) => (station ? `Sign in as the ${station} scorer` : 'Sign in');

/**
 * The points hint under a field's label: "2 points each", "1 point each", "5 points".
 * Empty for a field worth nothing on its own.
 * @param {string} kind
 * @param {number} points
 */
export function pointsHint(kind, points) {
  if (!Number.isFinite(points) || points <= 0) return '';
  const word = points === 1 ? 'point' : 'points';
  return kind === 'count' ? `${points} ${word} each` : `${points} ${word}`;
}
