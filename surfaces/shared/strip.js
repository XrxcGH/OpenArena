// @ts-check
/**
 * The scorer and head referee tablets' clock strip: the match clock, the
 * period in words, and (on the scorer tablet) the live or final side totals.
 * `stripView` is pure, so tests run it in Node; `mountStrip` builds the
 * strip's elements once and only changes their text after that, so it never
 * moves focus or rebuilds the page under a scorer's finger.
 */

import { clockView } from './clock.js';
import { matchOnField, scoreView, sideLabel } from './model.js';
import { STRIP_WORDS } from './says.js';

/**
 * @typedef {{ id: string, label: string, score: number, own: boolean }} StripSide
 * @typedef {{ hidden: boolean, clock: string, period: string, kind: 'live' | 'final' | 'none', sides: StripSide[] }} StripView
 */

/** @type {StripView} */
const HIDDEN = { hidden: true, clock: '', period: '', kind: 'none', sides: [] };

/**
 * What the strip shows for the match on a field.
 * @param {import('./model.js').PublicState} state
 * @param {{ pack: any, profile: { sides: import('./model.js').SideLabel[] } | null }} season
 * @param {import('./model.js').LiveScores} live
 * @param {number} nowMs The core's clock.
 * @param {{ field: string | null, side: string | null, totals: boolean }} opts
 * @returns {StripView}
 */
export function stripView(state, season, live, nowMs, opts) {
  const record = matchOnField(state, opts.field);
  if (!record || record.state === 'scheduled' || record.state === 'posted') return HIDDEN;
  const c = clockView(season.pack ?? null, record, nowMs);
  /** @type {string} */
  let period;
  if (c.phase === 'pre') period = STRIP_WORDS.pre;
  else if (c.phase === 'play') period = c.periodLabel;
  else if (c.phase === 'skip') period = `${c.periodLabel} ${c.skipText}`;
  else if (c.phase === 'stopped') period = STRIP_WORDS.stopped;
  else if (record.state === 'scoring' || record.state === 'underReview' || record.state === 'committed') period = STRIP_WORDS[record.state];
  else period = STRIP_WORDS.over;

  /** @type {'live' | 'final' | 'none'} */
  let kind = 'none';
  /** @type {StripSide[]} */
  let sides = [];
  if (opts.totals) {
    const labels = season.profile?.sides ?? [];
    const v = scoreView(state, record, live, labels);
    kind = v.kind === 'final' || v.kind === 'unofficial' ? 'final' : v.kind === 'live' ? 'live' : 'none';
    // The plain side word, never a longer scoreView label, so a chip stays short.
    if (kind !== 'none') sides = v.sides.map((s) => ({ id: s.id, label: sideLabel(s.id, labels), score: s.score ?? 0, own: s.id === opts.side }));
  }
  return { hidden: false, clock: c.text, period, kind, sides };
}

/** A chip's words, such as "Red 12". @param {StripSide} side */
export function chipText(side) {
  return `${side.label} ${side.score}`;
}

/**
 * Builds the strip's children once and returns `paint(view)`, which only
 * sets text, toggles the strip, and rebuilds the chips when a total changes.
 * @param {HTMLElement} el
 * @returns {(view: StripView) => void}
 */
export function mountStrip(el) {
  const clock = document.createElement('span');
  clock.className = 'tb-clock num';
  clock.setAttribute('role', 'timer');
  clock.setAttribute('aria-live', 'off');
  const period = document.createElement('span');
  period.className = 'tb-period';
  const total = document.createElement('span');
  total.className = 'tb-total';
  const totalLabel = document.createElement('span');
  totalLabel.className = 'tb-total-label';
  const chips = document.createElement('span');
  chips.className = 'tb-chips';
  total.append(totalLabel, chips);
  el.replaceChildren(clock, period, total);
  let chipKey = '';

  return (view) => {
    el.classList.toggle('fs-hidden', view.hidden);
    if (view.hidden) return;
    if (clock.textContent !== view.clock) clock.textContent = view.clock;
    if (period.textContent !== view.period) period.textContent = view.period;
    const word = view.kind === 'live' ? STRIP_WORDS.live : view.kind === 'final' ? STRIP_WORDS.final : '';
    if (totalLabel.textContent !== word) totalLabel.textContent = word;
    total.classList.toggle('fs-hidden', view.sides.length === 0);
    const key = JSON.stringify(view.sides);
    if (key === chipKey) return;
    chipKey = key;
    chips.replaceChildren(
      ...view.sides.map((s) => {
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.dataset.side = s.id;
        chip.dataset.own = String(s.own);
        chip.textContent = chipText(s);
        // The outline marks this tablet's side by sight; a screen reader hears it in words.
        if (s.own) chip.setAttribute('aria-label', `${chipText(s)}, this tablet's side`);
        return chip;
      }),
    );
  };
}
