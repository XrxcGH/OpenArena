// @ts-check
/**
 * Words on the scorer tablet: the side strip, the period cards, the bands
 * for match over, sent, sent back, and closed, and the Send final button.
 * Every full sentence comes from the message catalog through shared/says.js;
 * only short labels and the templates that fill catalog lines live here.
 */

import { PANEL_SAYS, fill } from '../shared/says.js';

export const SCORER_WORDS = {
  youScore: 'you score this side',
  youScoreField: 'you score the shared field',
  yourEntry: 'Your entry',
  wholeMatch: 'Whole match',
  scoring: 'Scoring',
  locked: 'Locked',
  notEntered: 'Not entered',
  goBack: 'Go back',
  confirmAll: 'These are right. Send final',
  none: 'None',
  yes: 'Yes',
  no: 'No',
  sendFinal: 'Send final to the head referee',
  sendNow: 'Send now',
  sending: 'Sending final',
  sent: 'Sent',
  closed: 'Entries are closed',
  reviewing: 'The head referee is reviewing.',
  committedHint: 'The final score is committed.',
  foulsNote: 'Fouls are set by the head referee, not on this tablet.',
  steps: ['Sent final', 'Head referee review', 'Final score'],
};

/**
 * Labels on both tablets' `?preview=1` layouts, the scorer's and the head
 * referee's. The preview note itself comes from the catalog.
 */
export const PREVIEW_WORDS = {
  sendingOff: 'Preview: sending is off.',
  commitOff: 'Preview: commit is off.',
  noFields: 'This season has no scoring fields to enter.',
  fouls: 'Fouls',
  stations: 'Stations',
  station: 'Station',
  tablet: 'Tablet',
  entry: 'Entry',
  sentFinal: 'Sent final',
};

/** The stations card's head: "0 of 3 final". @param {number} sent @param {number} stations */
export const finalCount = (sent, stations) => `${sent} of ${stations} final`;

/** @typedef {{ what: string, todo: string }} Line */

/** At the end of the match: check, then send final. @type {Line} */
export const CHECK_BAND = PANEL_SAYS['scorer.check'];

/** The check with values nobody entered. @param {number} count @returns {Line} */
export const checkMissingBand = (count) => ({ what: PANEL_SAYS['scorer.checkMissing'].what, todo: fill(PANEL_SAYS['scorer.checkMissing'].todo, { count: String(count) }) });

/** The list before Send final: how many values nobody entered, and that they count as shown. @param {number} count @returns {Line} */
export const missingAsk = (count) => {
  const line = PANEL_SAYS[count === 1 ? 'scorer.missingOne' : 'scorer.missingMany'];
  return { what: fill(line.what, { count: String(count) }), todo: line.todo };
};

/**
 * The head referee sent the match back to the scorers, with what to check when they said.
 * @param {string} [reason]
 * @returns {Line}
 */
export function sentBackBand(reason = '') {
  const why = reason.trim().replace(/[.!?]+$/, '');
  const line = PANEL_SAYS[why ? 'scorer.sentBackWhy' : 'scorer.sentBack'];
  return { what: fill(line.what, { reason: why }), todo: line.todo };
}

/** Under review, and this tablet never sent final. @type {Line} */
export const REVIEW_BAND = PANEL_SAYS['scorer.review'];

/** The score is final: nothing is left to do for this match. @type {Line} */
export const DONE_BAND = { what: 'This match is finished. Wait for the next match.', todo: '' };

/** A loaded match: entry waits for the start. @type {Line} */
export const CLOSED_BAND = PANEL_SAYS['scorer.closedStation'];

/** The match runs: entry is open. @type {Line} */
export const LIVE_BAND = PANEL_SAYS['scorer.live'];

/** The desk refused an entry; its card is under the rows. @type {Line} */
export const HELD_BAND = PANEL_SAYS['scorer.held'];

/** Another tablet holds this station. @type {Line} */
export const TAKEN_BAND = PANEL_SAYS['scorer.taken'];

/**
 * After Send final, once the desk has it.
 * @param {string} time the wall-clock time the final was entered
 * @param {number} rev the entry's revision
 * @returns {Line}
 */
export const sentBand = (time, rev) => {
  const line = PANEL_SAYS[time ? 'scorer.sentAt' : 'scorer.sent'];
  return { what: fill(line.what, { time }), todo: `${rev > 0 ? `Revision ${rev}. ` : ''}${line.todo}` };
};

/**
 * Send final, saved here and not yet at the desk.
 * @param {string} status the queue's line, such as the offline line
 * @returns {Line}
 */
export const sendingBand = (status) => ({ what: PANEL_SAYS['scorer.sending'].what, todo: status });

/** "Red alliance · you score this side". @param {string} side */
export const sideStripLabel = (side) => `${side} alliance \u00b7 ${SCORER_WORDS.youScore}`;

/** "Field · you score the shared field". @param {string} field */
export const fieldStripLabel = (field) => `${field} \u00b7 ${SCORER_WORDS.youScoreField}`;

/** "Opens at 0:30" on a card whose period has not started. @param {string} time */
export const opensAt = (time) => `Opens at ${time}`;

/** The disabled Send final before the match ends: "You can send at 0:00". @param {string} time */
export const sendFinalOpensAt = (time) => `You can send at ${time}`;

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
