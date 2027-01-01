// @ts-check
/**
 * What the front page lists and says, as plain data: the screens, one
 * scorer link per station the season has, one timer link per driver
 * station (listed under the field timer), and the status line. Pure, so
 * tests run it in Node; front.js only turns it into elements.
 *
 * The link words live here, not in the tablets' word file.
 */

import { fieldLabel, sideLabel, stationLabel } from '../shared/model.js';
import { SAYS } from '../shared/says.js';

/**
 * @typedef {{ href: string, label: string, note: string, field?: string }} FrontLink
 * @typedef {'connecting' | 'live' | 'reconnecting'} LinkStatus
 * @typedef {{ icon: 'check' | 'clock' | 'bang', what: string, todo: string, event: string }} FrontStatus
 */

/** Words on the front page's links. */
export const FRONT_WORDS = {
  display: 'Audience display',
  displayNote: 'The match on a field, then rankings and the next match.',
  timer: 'Field timer',
  timerNote: 'The match clock for drive teams and referees.',
  pit: 'Pit display',
  pitNote: 'The next matches, the rankings, and each team\'s next match.',
  testcard: 'Test card',
  testcardNote: 'Checks a display for cropping, stretching, color, and type size.',
  referee: 'Head referee',
  refereeNote: 'Review and commit.',
  scorers: 'Scorers',
  scorersNote: 'Score entry, one tablet per station.',
  scorerNote: 'Score entry for this station.',
  crewScorersNote: 'Score entry. Each tablet joins with a code from the Crew page at the desk.',
  fieldScorer: 'Field scorer',
  stationTimerNote: 'The station screen for this driver station.',
  /** @param {string} side */
  scorer: (side) => `${side} scorer`,
  /** @param {string} station */
  stationTimer: (station) => `${station} timer`,
  /** @param {string} name */
  event: (name) => `Event: ${name}`,
};

/**
 * Every link on the front page for this season: the screens (the field
 * timer once, with no station), one scorer per side and the field scorer
 * when the pack has field-wide values the scorers enter, one timer per
 * driver station, and the head referee. Each appears once. With no season,
 * only the screens and the head referee. With more than one field, each
 * screen of a field has one link per field: without one it shows whichever
 * field has a match.
 * @param {any} season The public season, or null.
 * @param {any} [state] The public state, or null before the first. Only an event with a crew has its card list: the scorers join by code there, with no plain links.
 * @returns {{ screens: FrontLink[], scorers: FrontLink[], timers: FrontLink[], referee: FrontLink }}
 */
export function frontLinks(season, state = null) {
  const crew = Boolean(state?.cards);
  /** @type {Array<{ fieldId: string }>} */
  const places = state?.event?.fields ?? [];
  /** @param {string} path @param {string} label @param {string} note @param {string} [station] @returns {FrontLink[]} */
  const perField = (path, label, note, station) => {
    const own = station ? [`station=${encodeURIComponent(station)}`] : [];
    const link = (/** @type {string[]} */ q) => `${path}${q.length > 0 ? `?${q.join('&')}` : ''}`;
    if (places.length < 2) return [{ href: link(own), label, note }];
    return places.map(({ fieldId }) => ({ href: link([...own, `field=${encodeURIComponent(fieldId)}`]), label: `${label}, ${fieldLabel(state, fieldId)}`, note, field: fieldId }));
  };
  /** @type {Array<{ id: string, label: string }>} */
  const sides = season?.profile?.sides ?? [];
  /** @type {Array<{ scope?: string, entry?: string }>} */
  const fields = season?.pack?.scoringFields ?? [];
  /** @type {string[]} */
  const stations = season?.pack?.stations ?? [];
  const screens = [
    ...perField('/s/display/', FRONT_WORDS.display, FRONT_WORDS.displayNote),
    ...perField('/s/timer/', FRONT_WORDS.timer, FRONT_WORDS.timerNote),
    { href: '/s/pit/', label: FRONT_WORDS.pit, note: FRONT_WORDS.pitNote },
    { href: '/s/testcard/', label: FRONT_WORDS.testcard, note: FRONT_WORDS.testcardNote },
  ];
  const seen = new Set();
  /** @type {FrontLink[]} */
  const scorers = [];
  for (const s of crew ? [] : sides) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    scorers.push({ href: `/s/score/?station=${encodeURIComponent(s.id)}`, label: FRONT_WORDS.scorer(sideLabel(s.id, sides)), note: FRONT_WORDS.scorerNote });
  }
  if (!crew && fields.some((f) => f.scope === 'field' && f.entry !== 'headReferee')) scorers.push({ href: '/s/score/?station=field', label: FRONT_WORDS.fieldScorer, note: FRONT_WORDS.scorerNote });
  const timers = [...new Set(stations)].flatMap((st) => perField('/s/timer/', FRONT_WORDS.stationTimer(stationLabel(st, sides)), FRONT_WORDS.stationTimerNote, st));
  return { screens, scorers, timers, referee: { href: '/s/ref/', label: FRONT_WORDS.referee, note: FRONT_WORDS.refereeNote } };
}

/**
 * The status line: connecting, reconnecting, or the event this computer has
 * open. The last state stays, so the line goes back to the event as soon as
 * the link is live again, with no reload.
 * @param {any} state The last public state, or null before the first.
 * @param {LinkStatus} status
 * @returns {FrontStatus}
 */
export function frontStatus(state, status) {
  if (status === 'reconnecting') return { icon: 'clock', ...SAYS.reconnecting, event: '' };
  if (status === 'connecting' || !state) return { icon: 'clock', ...SAYS.connecting, event: '' };
  if (!state.meta?.eventKey) return { icon: 'bang', ...SAYS.noEvent, event: '' };
  const name = state.event?.name || state.meta.eventKey;
  return { icon: 'check', what: FRONT_WORDS.event(name), todo: '', event: name };
}
