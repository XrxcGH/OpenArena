// @ts-check
/**
 * Every sentence a screen can show, copied word for word from the message
 * catalog in @openarena/domain (a test holds them equal). Surfaces are plain
 * files served as they are, so they cannot import the TypeScript catalog.
 */

/** @typedef {{ what: string, todo: string }} Line */

/** Lines that say what is happening and what to do. Keys are catalog ids without `surface.`. */
export const SAYS = {
  connecting: { what: 'Connecting to OpenArena.', todo: 'This screen joins on its own. If it stays here, check that this device is on the event network.' },
  reconnecting: { what: 'Reconnecting to the desk.', todo: 'The last picture stays up while this screen reconnects on its own.' },
  reconnectingScores: { what: 'Reconnecting. The scores shown may be old.', todo: 'The last picture stays up while this screen reconnects on its own.' },
  restarted: { what: 'This screen hit an error and restarted.', todo: 'Nothing to do. If it keeps happening, tell the desk.' },
  noMatch: { what: 'No match is loaded yet.', todo: 'The desk loads the next match from the console.' },
  firstMatch: { what: 'No match is loaded yet.', todo: 'The first match starts at {time}.' },
  firstMatchLate: { what: 'No match is loaded yet.', todo: 'The first match is running late.' },
  noEvent: { what: 'No event is open.', todo: 'Open an event, or set one up, in OpenArena on the event computer.' },
  noSchedule: { what: 'No match schedule is published yet.', todo: 'The desk publishes it on the Schedule page.' },
  allPlayed: { what: 'All matches are played.', todo: '' },
  noRankings: { what: 'Rankings appear after the first match is committed.', todo: '' },
  loaded: { what: 'Teams are setting up for this match.', todo: 'The match starts when the field is ready.' },
  running: { what: 'Match in progress.', todo: '' },
  scoring: { what: 'Scorers are entering this match.', todo: 'The final score shows when the head referee commits it.' },
  underReview: { what: 'The head referee is reviewing the scores.', todo: 'The final score shows when it is committed.' },
  committed: { what: 'Final score, committed.', todo: '' },
  committedHeld: { what: 'The score is committed.', todo: 'The final score shows when the desk posts it.' },
  posted: { what: 'Final score.', todo: '' },
  aborted: { what: 'This match was stopped.', todo: 'The head referee decides what happens next.' },
  replayPending: { what: 'This match will be played again.', todo: 'The earlier result does not count.' },
  liveScore: { what: 'Live score.', todo: 'It is unofficial until the head referee commits it.' },
  clockLost: { what: 'Clock lost: stop your robot.', todo: 'Wait for the head referee before you start again.' },
  linkLost: { what: 'This timer lost its link to the desk.', todo: 'The clock keeps counting, but it cannot show a stop. Follow the head referee.' },
  tabletClosed: { what: 'Score entry is not open on this tablet.', todo: 'It opens when the desk loads a match for this station.' },
  preview: { what: 'Preview only. Nothing entered here is saved.', todo: 'Use this page to check the layout on this tablet.' },
  practiceRunning: { what: 'Practice match in progress.', todo: 'It does not count toward rankings or results.' },
  practiceScoring: { what: 'Scorers are entering this practice match.', todo: 'The final score shows when the desk is done.' },
  practiceFinal: { what: 'Practice match, final score.', todo: 'It does not count toward rankings or results.' },
  practiceStopped: { what: 'This practice match was stopped.', todo: 'The desk runs it again or discards it.' },
  upNextEstimated: { what: 'Times are estimates from the pace of play.', todo: '' },
  upNextScheduled: { what: 'Times are from the published schedule.', todo: '' },
};

/** The linked-mode standby, from the catalog's `mode.linkedStandby`. */
export const LINKED_STANDBY = { what: 'This event is scored by its field system.', todo: 'Score entry is off in linked mode.' };

/** The record line every standings and results surface carries in all-in-one mode. */
export const RECORD_LINE = 'Results recorded by OpenArena for this event';

/** The line every practice score carries, from the domain's PRACTICE_LINE. */
export const PRACTICE_LINE = 'Practice. Not an official result.';

/** @param {string} recordSystem */
export const unofficialLabel = (recordSystem) => `Unofficial, entered at the desk; see ${recordSystem}`;

/** @param {string} recordSystem */
export const copiedLabel = (recordSystem) => `Copied from ${recordSystem}; the official result is there`;

/** @type {Record<string, string>} */
export const EMERGENCY_LABELS = {
  evacuate: 'Evacuate',
  shelter: 'Shelter in place',
  medical: 'Medical',
  hold: 'Hold',
  custom: 'Message',
};

/** @type {Record<string, string>} */
export const STATUS_CARD_LABELS = {
  fieldReset: 'Field reset',
  technicalDelay: 'Technical delay',
  lunch: 'Lunch',
  break: 'Break',
  custom: 'Announcement',
};

/** Label on every start time worked out from the pace of play. */
export const ESTIMATE = 'Estimate';

/** Label on a start time taken straight from the published schedule. */
export const SCHEDULED = 'Scheduled';

/** Label on a published start time that has passed. */
export const LATE = 'Running late';

/** What a match on a field is doing, in the pit deck's Starts column. @type {Record<string, string>} */
export const FIELD_NOW = {
  loaded: 'On the field',
  running: 'Playing now',
  scoring: 'Scoring',
  underReview: 'Scoring',
  committed: 'Final score',
  aborted: 'Stopped',
  replayPending: 'Replay next',
};

/** The pit deck's line while a match on a field shows a live score. */
export const LIVE_SCORES_LINE = 'Live scores are unofficial until the head referee commits them.';

/** Words on the scorer and referee tablets' clock strip. */
export const STRIP_WORDS = {
  pre: 'Setting up',
  over: 'Match over',
  stopped: 'Stopped',
  scoring: 'Scoring',
  underReview: 'Under review',
  committed: 'Committed',
  live: 'Live total',
  final: 'Final score',
};

/** The pit deck's head note when its times come from the published schedule. */
export const TIMES_SCHEDULED = 'Scheduled times';

/** The pit deck's head note when its times are worked out from the pace of play. */
export const TIMES_ESTIMATED = 'Estimated times';

/** Starts the audience display's line about another field's match. */
export const NOW_PLAYING = 'Now playing';

/** The crash overlay's first line. */
export const CRASH_WHAT = 'This screen hit an error.';

/**
 * The crash overlay: the seconds left before it restarts, or null while the
 * emergency plate holds the restart back.
 * @param {number | null} seconds
 * @returns {Line}
 */
export const crashLine = (seconds) => ({
  what: CRASH_WHAT,
  todo: seconds === null ? 'It restarts when the emergency message is cleared. If it keeps happening, tell the desk.' : `It restarts in ${seconds} s. If it keeps happening, tell the desk.`,
});

/** One line from a what and a todo, for places with room for a single string. @param {Line} line */
export const oneLine = (line) => (line.todo ? `${line.what} ${line.todo}` : line.what);

/**
 * Words on the arena frame (the redesigned audience display, pit, and field
 * timer): status tags, center words, the rail, queue rows, and the pit's now
 * strip. Short labels; the sentences are in SAYS.
 */
export const ARENA_WORDS = {
  liveScore: 'Live score',
  settingUp: 'Setting up',
  matchOver: 'Match over',
  underReview: 'Under review',
  scorersEntering: 'Scorers entering',
  committed: 'Committed',
  unofficial: 'Unofficial',
  final: 'Final',
  finalScore: 'Final score',
  stopped: 'Stopped',
  stop: 'STOP',
  replay: 'Replay',
  practiceTag: 'Practice \u00b7 does not count',
  practiceScore: 'Practice score',
  timeLeft: 'Time left',
  matchLength: 'Match length',
  rankPts: 'Rank pts',
  penalty: 'Penalty',
  points: 'Points',
  upNext: 'Up next',
  onDeck: 'On deck',
  then: 'Then',
  startsAt: 'Starts at',
  scheduledFor: 'Scheduled for',
  firstMatch: 'First match',
  nextOnStation: 'Next on this station',
  reportToQueuing: 'Report to queuing',
  now: 'Now',
  leading: 'Leading',
  tied: 'Tied',
};

/**
 * Lines on the scorer tablet and the head referee panel, keyed by catalog id.
 * `{name}` marks a value the page fills in with `fill`.
 */
export const PANEL_SAYS = {
  'review.allSent': { what: 'All {count} stations sent final.', todo: '' },
  'review.bothSent': { what: 'Both stations sent final.', todo: '' },
  'review.commitNote': { what: 'Commit makes this the event\'s record.', todo: 'A change after this is a correction with a written reason.' },
  'review.commitPractice': { what: 'A practice match does not count.', todo: '' },
  'review.committed': { what: 'Committed. This result is now the event record.', todo: 'The desk posts it to the screens.' },
  'review.committedPractice': { what: 'Committed. Practice only, it does not count.', todo: '' },
  'review.diffMany': { what: '{count} values differ between stations.', todo: 'Settle each one, then commit.' },
  'review.diffOne': { what: 'One value differs between {stations}.', todo: 'Settle it, then commit.' },
  'review.diffOneStations': { what: 'One value differs between stations.', todo: 'Settle it, then commit.' },
  'review.elseAgrees': { what: 'Everything else agrees.', todo: '' },
  'review.tapLost': { what: 'The last foul tap got no answer.', todo: 'Check that the count is right, then tap again if it is not.' },
  'review.foulsAsk': { what: 'Fouls are not checked yet.', todo: 'Press Fouls checked once the counts and any disqualification are right. The desk sees it.' },
  'review.foulsDone': { what: 'Fouls checked at {time}.', todo: 'Changing a foul or a disqualification clears this.' },
  'review.lost': { what: '{station} was marked lost: {count} of its {values} not set.', todo: 'Set them below, or score them as zero with a reason.' },
  'review.lostNamed': { what: '{stations} {was} marked lost.', todo: '' },
  'review.lostPart': { what: 'The part {stations} sent will stand.', todo: '' },
  'review.noDiffs': { what: 'No values differed between stations.', todo: '' },
  'review.noShowOut': { what: 'No-show: {teams}.', todo: 'This match does not count for {them}.' },
  'review.noShowZero': { what: 'No-show: {teams}.', todo: 'Saved as disqualified: 0 points and 0 ranking points for this match.' },
  'review.oneSent': { what: 'The station sent final.', todo: '' },
  'review.otherWaiting': { what: '{match} is waiting for review.', todo: '' },
  'review.foulsOpen': { what: 'Fouls are not checked.', todo: '' },
  'review.notEntered': { what: '{values} not entered.', todo: '' },
  'review.ready': { what: 'Ready to commit.', todo: '' },
  'review.refOver': { what: 'Where a scorer sent another value, the score does not use it.', todo: '' },
  'review.refValues': { what: 'The head referee set {values}.', todo: 'Press Drop to let the scorer\'s value count again, or zero if no scorer sent one.' },
  'review.running': { what: 'The match is running. Fouls are open now.', todo: 'The screens show each foul at once, marked Unofficial. Disqualify, other values, and the commit open when the match ends.' },
  'review.sentCount': { what: '{sent} of {stations} stations sent final.', todo: '{names} {have} not sent final. The newest entry from each is in the totals.' },
  'review.settledAll': { what: 'All {count} differences are settled.', todo: '' },
  'review.settledBoth': { what: 'Both differences are settled.', todo: '' },
  'review.settledOne': { what: 'The one difference is settled.', todo: '' },
  'review.unfinished': { what: 'The commit did not finish, so no score is saved.', todo: 'Check any disqualified team below, then commit it again.' },
  'review.unfinishedRest': { what: 'The score is saved, but the commit did not finish.', todo: 'Commit it again to bring the rankings or the bracket up to date.' },
  'review.untouched': { what: 'No tablet entered these values, so they count as zero.', todo: 'If one is wrong, set it under Set a value, or send the match back.' },
  'review.waitingFinal': { what: 'Waiting for {stations} to send final.', todo: 'Ask the scorer to send final, or mark the station lost with a reason.' },
  'review.waitingSync': { what: 'Waiting for {stations} to send final.', todo: 'Wait for the entry to sync, or mark the station lost with a reason.' },
  'scorer.check': { what: 'Check every value against the field.', todo: 'Change anything that is wrong, then send final. Send final works with nothing entered: zero is an answer.' },
  'scorer.checkMissing': { what: 'Check every value against the field.', todo: 'Change anything that is wrong. {count} not entered: Send final lists them first.' },
  'scorer.closedStation': { what: 'Entry opens when the match starts.', todo: 'Wrong station? Change it at the bottom of this page.' },
  'scorer.held': { what: 'The desk refused an entry.', todo: 'It is at the bottom of this page. Send it again or discard it.' },
  'scorer.live': { what: 'Entry is open.', todo: 'Every change is saved on this tablet and sent to the desk.' },
  'scorer.missingMany': { what: '{count} values are not entered.', todo: 'They count as shown. Check them against the field, then send final.' },
  'scorer.missingOne': { what: 'One value is not entered.', todo: 'It counts as shown. Check it against the field, then send final.' },
  'scorer.taken': { what: 'Another tablet already scores this station.', todo: 'Use that tablet, or ask the desk to free this station on Matches.' },
  'scorer.closed': { what: 'Entry opens when the match starts.', todo: '' },
  'scorer.review': { what: 'The head referee is reviewing this match.', todo: 'Entries are closed. If something is wrong, tell the head referee.' },
  'scorer.sending': { what: 'Sending final to the head referee.', todo: '' },
  'scorer.sent': { what: 'Sent to the head referee.', todo: 'Entry is locked while they review it. If something is wrong, tell the head referee; they can send it back.' },
  'scorer.sentAt': { what: 'Sent to the head referee at {time}.', todo: 'Entry is locked while they review it. If something is wrong, tell the head referee; they can send it back.' },
  'scorer.sentBack': { what: 'The head referee sent this back.', todo: 'Check every value against the field, change anything that is wrong, then send final again.' },
  'scorer.sentBackWhy': { what: 'The head referee sent this back: {reason}.', todo: 'Check every value against the field, change anything that is wrong, then send final again.' },
};

/**
 * A catalog line with its `{name}` values filled in.
 * @param {string} text
 * @param {Record<string, string | number>} values
 */
export function fill(text, values) {
  return text.replace(/\{(\w+)\}/g, (_, k) => String(values[k] ?? ''));
}

/**
 * The three review steps on the air, each with its words while it is the
 * current step (`now`) and once it is behind (`done`).
 */
export const REVIEW_STEPS = [
  { now: 'Scorers are entering', done: 'Scoring is closed' },
  { now: 'Head referee is reviewing', done: 'Score committed' },
  { now: 'Final score', done: 'Final score' },
];

/** "Qualification 15 of 48" style note beside the title: "of 48". @param {number} total */
export const ofTotal = (total) => `of ${total}`;

/** The standby line when the first match has a time. @param {string} time */
export const firstMatchLine = (time) => ({ what: SAYS.firstMatch.what, todo: fill(SAYS.firstMatch.todo, { time }) });

/** The center line under a running clock: "ENDGAME in 0:42". @param {string} label @param {string} time */
export const nextPeriodIn = (label, time) => `${label} in ${time}`;

/** The center line when a transition comes first: "TELEOP next". @param {string} label */
export const nextPeriodNext = (label) => `${label} next`;

/** Up to this many minutes ahead a countdown says something. */
const COUNTDOWN_MAX_MIN = 12 * 60;

/** A start time's kind and how soon: "Estimate \u00b7 in 11 min". A time that has passed, or is another day, has no countdown. @param {string} kind ESTIMATE, SCHEDULED, or LATE @param {number} minutes */
export const startsIn = (kind, minutes) => (kind === LATE ? LATE : minutes > COUNTDOWN_MAX_MIN ? kind : minutes < 1 ? `${kind} \u00b7 under 1 min` : `${kind} \u00b7 in ${minutes} min`);

/** A start time's line with its day, when that is a later one: "Scheduled \u00b7 Mon, Dec 28". @param {string} line @param {string} day laterDay() */
export const withDay = (line, day) => (day ? `${line} \u00b7 ${day}` : line);

/** Who plays at a station next: "Estimate \u00b7 Demo Team 6 at Red 2". @param {string} kind @param {string} who @param {string} station */
export const stationNextLine = (kind, who, station) => `${kind} \u00b7 ${who} at ${station}`;

/** "Red wins". @param {string} side */
export const winsWord = (side) => `${side} wins`;

/** "by 23 points", "by 1 point". @param {number} n */
export const byPoints = (n) => `by ${n} ${n === 1 ? 'point' : 'points'}`;

/** A tie's line: "87 each". @param {number} score */
export const tiedLine = (score) => `${score} each`;

/** How a playoff match was won or tied when a disqualification, not the score, decided it. */
export const DQ_OUTCOME = { won: 'by disqualification', tied: 'both sides disqualified' };

/** How a decided playoff match was won, after "Blue wins": "on major foul points" when a tiebreaker decided it, else "by disqualification". @param {{ reason?: string, criterion?: string } | null | undefined} outcome */
export const wonHow = (outcome) => (outcome?.reason === 'tiebreak' ? `on ${outcome.criterion ?? 'a tiebreaker'}` : DQ_OUTCOME.won);

/** "Blue wins by disqualification", or "Tied, both sides disqualified" with no winner. @param {string | null} side */
export const dqOutcomeLine = (side) => (side === null ? `Tied, ${DQ_OUTCOME.tied}` : `${winsWord(side)} ${DQ_OUTCOME.won}`);

/** "Last result: Qualification 14, Red 87, Blue 64", then how a disqualification decided it. @param {string} title @param {Array<{ label: string, score: number }>} sides @param {string} [how] */
export const lastResultLine = (title, sides, how = '') => `Last result: ${title}, ${[...sides.map((s) => `${s.label} ${s.score}`), how].filter(Boolean).join(', ')}`;

/** The header tag on a linked copy of another field's screen. @param {string} field The field's words, such as "Field 1". */
export const copyOfField = (field) => `Copy of ${field}`;

/** The pit's now card line: "Now \u00b7 TELEOP \u00b7 score unofficial". @param {string[]} parts */
export const nowCardLine = (parts) => parts.filter(Boolean).join(' \u00b7 ');

/** Words on the pit screen's header and now strip. */
export const PIT_WORDS = {
  lastResult: 'Last result',
  scoreUnofficial: 'Score unofficial',
  pits: 'Pits',
  notListed: 'Team not on this list? Ask the event staff.',
};

/** The pit's small playoff alliance tag beside a side's teams: "A1". @param {number} n */
export const allianceTag = (n) => `A${n}`;

/** The pit schedule's head note: "Q15 on deck". @param {string} short */
export const onDeckNote = (short) => `${short} on deck`;

/** A page count: "1 of 2". @param {number} page @param {number} total */
export const pageOf = (page, total) => `${page} of ${total}`;

/** Words on the field timer's plates. The sentences are in SAYS. */
export const TIMER_WORDS = {
  waiting: 'Waiting',
  linkLost: 'Link lost',
  matchClock: 'Match clock',
  noShow: 'No-show',
  soundOff: 'Turn on sound',
  soundOn: 'Sound is on. Tap to turn off.',
};
