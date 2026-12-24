// @ts-check
/**
 * Goals that take turns (the FRC 2026 HUBs), by the rule of the season pack
 * (`goalShifts`) and the one answer the core holds for the running match
 * (`goalFirst`): whose goal is active in the first shift. Pure, so the
 * audience display, the field timers, and the scorer tablets all say the same.
 */

/**
 * @typedef {{ goal: string, periods: string[], graceSec: number }} GoalRule The part of the pack's `goalShifts` a screen needs.
 * @typedef {{ id: string, startSec: number, endSec: number }} GoalPeriod
 * @typedef {{ on: boolean, late: boolean, sec: number, then: boolean | null }} GoalState
 *   `late`: just closed, and what flies still counts. `sec`: until it changes, or until the grace ends.
 *   `then`: what the goal is in the next period, or null when nobody knows, or no period follows.
 */

/**
 * Whether an alliance's goal is active. In the shifts the two goals take
 * turns; in every other period both are active. Null when that is not known:
 * in a shift before anybody said whose goal is first, or outside the match.
 * @param {GoalRule | null | undefined} rule
 * @param {GoalPeriod[]} periods
 * @param {number} elapsed Seconds since the start.
 * @param {string} side
 * @param {string | null | undefined} first The side whose goal is active in the first shift.
 * @returns {GoalState | null}
 */
export function goalAt(rule, periods, elapsed, side, first) {
  if (!rule) return null;
  const play = [...periods].sort((a, b) => a.startSec - b.startSec);
  const at = play.findIndex((p) => elapsed >= p.startSec && elapsed < p.endSec);
  const now = play[at];
  if (!now) return null;
  /** @param {GoalPeriod | undefined} p @returns {boolean | null} */
  const active = (p) => {
    if (!p) return null;
    const n = rule.periods.indexOf(p.id);
    return n < 0 ? true : first ? (n % 2 === 0) === (side === first) : null;
  };
  const on = active(now);
  if (on === null) return null;
  let to = at;
  while (play[to + 1] && active(play[to + 1]) === on) to += 1;
  const late = !on && active(play[at - 1]) === true && elapsed - now.startSec < rule.graceSec;
  const ends = late ? now.startSec + rule.graceSec : /** @type {GoalPeriod} */ (play[to]).endSec;
  return { on, late, sec: Math.max(0, Math.ceil(ends - elapsed)), then: active(play[at + 1]) };
}
