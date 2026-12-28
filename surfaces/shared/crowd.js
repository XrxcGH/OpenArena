// @ts-check
/**
 * The crowd features on a screen: what the core's beat changes about them,
 * and the rows of every team's next match. Which picture a main screen has is
 * decided in screen-order.js. Pure, so tests run it in Node.
 */

import { codeOf, dayTime } from './board-view.js';
import { compareTeams, pages, sideLabel } from './model.js';
import { publicTimes } from './next-rows.js';

/**
 * @typedef {import('./model.js').PublicState} PublicState
 * @typedef {import('./model.js').CrowdLive} CrowdLive
 * @typedef {{ team: string, code: string, side: string, word: string, time: string, about: boolean, now: boolean }} TeamCard `now`: on the field. No code: no more matches.
 */

/** Teams on a page of every team's next match. */
export const TEAMS_PAGE = 24;

/** The state with what the desk chose just now. A feature that goes off is off here until the state is loaded again. @param {PublicState} state @param {CrowdLive | null | undefined} live @returns {PublicState} */
export function withCrowd(state, live) {
  const crowd = state.screens?.crowd;
  if (!live || !crowd || !state.screens) return state;
  const on = live.off.some((id) => crowd.on[id]) ? { ...crowd.on, ...Object.fromEntries(live.off.map((id) => [id, false])) } : crowd.on;
  return { ...state, screens: { ...state.screens, crowd: { ...crowd, ...live, on } } };
}

/** The state without the desk's item: a screen that lost the core cannot know that it is still wanted. @param {PublicState} state @returns {PublicState} */
export function withoutItem(state) {
  const crowd = state.screens?.crowd;
  return crowd?.item && state.screens ? { ...state, screens: { ...state.screens, crowd: { ...crowd, item: null } } } : state;
}

/** Whether somebody set the switch of a feature. Without that a screen looks as it did before there were switches. @param {PublicState} state @param {string} id */
export const crowdSet = (state, id) => state.screens?.crowd?.set?.includes(id) ?? false;

/** Milliseconds a feature stays up. @param {PublicState} state @param {string} id @param {number} fallback */
export const crowdMs = (state, id, fallback) => (state.screens?.crowd?.sec?.[id] ?? fallback) * 1000;

/** The length and the rest of a turn, for the Rotator. @param {PublicState} state @param {string} id @param {number} [count] Pages in one turn. */
export const crowdTurn = (state, id, count = 1) => ({ ms: crowdMs(state, id, 14) * count, rest: (state.screens?.crowd?.rest?.[id] ?? 0) * 1000 });

/** Whether the minutes behind may show. @param {PublicState} state */
export const showsMinutes = (state) => state.screens?.crowd?.minutesLate !== false;

/** The card of a turn: the next one each rest. @param {PublicState} state @param {number} sinceMs @param {string} [id] The card the desk's item names. */
export function thanksCard(state, sinceMs, id) {
  const cards = state.screens?.crowd?.thanks ?? [];
  const turn = crowdTurn(state, 'thanks');
  return cards.find((c) => c.id === id) ?? cards[Math.floor(sinceMs / Math.max(1, turn.ms + turn.rest)) % Math.max(1, cards.length)] ?? null;
}

/**
 * Every team with its next match, by number, in pages. Empty once the bracket
 * is out, and when no team has a match left.
 * @param {PublicState} state
 * @param {number} nowMs
 * @param {import('./model.js').SideLabel[]} labels
 * @returns {TeamCard[][]}
 */
export function teamPages(state, nowMs, labels) {
  if (state.playoffs?.bracket) return [];
  const times = state.screens?.crowd?.teamTimes !== false;
  /** @type {Map<string, TeamCard>} */
  const next = new Map();
  const add = (/** @type {import('./model.js').MatchRecord} */ record, /** @type {string} */ time, about = false, now = false) => {
    for (const side of record.match.sides) for (const team of side.teams) if (!next.has(team)) next.set(team, { team, code: codeOf(record.match), side: side.id, word: sideLabel(side.id, labels).toUpperCase(), time, about, now });
  };
  for (const key of Object.values(state.matches.onField)) {
    const record = state.matches.byKey[key ?? ''];
    if (record && ['loaded', 'running'].includes(record.state)) add(record, 'ON THE FIELD', false, true);
  }
  for (const u of publicTimes(state, nowMs)) add(u.record, times && u.shown !== null ? dayTime(u.shown, nowMs).toUpperCase() : '', times && u.about);
  if (next.size === 0) return [];
  const teams = [...new Set([...Object.keys(state.teams ?? {}), ...next.keys()])].sort(compareTeams);
  return pages(teams.map((team) => next.get(team) ?? { team, code: '', side: '', word: '', time: '', about: false, now: false }), TEAMS_PAGE);
}
