// @ts-check
/**
 * Field timer: the period word, one big steady clock, and the period rail,
 * for drive teams and referees. During a skipped period (a transition with
 * robots still) the big number is that period's own countdown and the main
 * clock waits under it. While waiting it names the next match; bound to a
 * station, it names the team due there. Clock lost puts Gold bands top and
 * bottom and says to stop the robot.
 *
 * URL settings: `field=<id>` picks a field; `station=<id>` (such as red1)
 * makes this a station plate (flat, no glow) with that station's label and
 * team in the corner; `reversed=1` swaps the sides; `motion=none` removes fades.
 */

import { h, setText, shortClock } from '../shared/dom.js';
import { icon } from '../shared/icons.js';
import { byId, startSurface } from '../shared/surface.js';
import { renderRail } from '../shared/views.js';
import { CuePlayer, endedFrom } from '../shared/cues.js';
import { matchLength } from '../shared/match-clock.js';
import { timerView } from './timer-view.js';

/** Sound cues from the season pack. Cues play only as their moment passes on this screen, never in a burst on reload. */
const cues = new CuePlayer();
const soundButton = byId('sound');
soundButton.setAttribute('aria-pressed', 'false');
soundButton.addEventListener('click', () => {
  const on = cues.toggle();
  soundButton.setAttribute('aria-pressed', String(on));
  soundButton.textContent = on ? 'Sound is on. Tap to turn off.' : 'Turn on sound';
});
/** The match, its state, and its elapsed seconds at the last frame (null when its clock was not running). */
let lastCue = { key: '', sec: /** @type {number | null} */ (null), state: '' };

/**
 * @param {import('../shared/surface.js').SurfaceContext} ctx
 * @param {any} record
 */
function playCues(ctx, record) {
  const pack = /** @type {any} */ (ctx.season.pack);
  const key = record?.match.matchKey ?? '';
  const state = record?.state ?? '';
  if (key === lastCue.key && state === 'aborted' && lastCue.state === 'running') cues.abort();
  // The core ends the match at 0:00, usually between two frames: play what was left up to the end.
  const ended = endedFrom(lastCue, key, state);
  if (pack && ended !== null) cues.passed(pack, ended, matchLength(pack));
  let sec = null;
  if (pack && record && state === 'running' && record.startedAt) {
    sec = (ctx.now() - Date.parse(record.startedAt)) / 1000;
    // A start seen live plays the start cue at 0 s.
    const same = key === lastCue.key;
    const from = same && lastCue.sec !== null ? lastCue.sec : same && lastCue.state === 'loaded' && sec < 2 ? -0.001 : null;
    cues.passed(pack, from, sec);
  }
  lastCue = { key, sec, state };
}

/** True when `el` already shows `input`; else remembers it. @param {HTMLElement} el @param {unknown} input */
function same(el, input) {
  const key = JSON.stringify(input);
  if (el.dataset.key === key) return true;
  el.dataset.key = key;
  return false;
}

/** @param {import('../shared/surface.js').SurfaceContext} ctx */
function render(ctx) {
  const { state, season, params } = ctx;
  const now = ctx.now();
  const view = timerView(state, season, now, { fieldId: params.get('field'), station: params.get('station'), stoppedAt: ctx.stopped, lostForMs: ctx.lostForMs });
  playCues(ctx, view.record);

  byId('standby').classList.add('fs-hidden');
  const el = byId('plate');
  el.classList.remove('fs-hidden');
  el.dataset.state = view.state;
  const lost = view.state === 'lost';
  byId('lost-top').classList.toggle('fs-hidden', !lost);
  byId('lost-bot').classList.toggle('fs-hidden', !lost);

  setText(byId('field'), view.field);
  setText(byId('match'), view.title);

  const chip = byId('station');
  chip.classList.toggle('fs-hidden', !view.chip);
  if (view.chip && !same(chip, view.chip)) {
    chip.dataset.side = view.chip.side;
    chip.replaceChildren(h('span', { class: 'station-lbl' }, view.chip.label), ...(view.chip.team ? [h('span', { class: 'tn' }, view.chip.team), h('span', { class: 'nm' }, view.chip.name)] : []));
  }

  const word = byId('word');
  word.dataset.tone = view.tone;
  if (!same(word, [view.word, view.icon])) word.replaceChildren(...(view.icon ? [icon(view.icon)] : []), view.word);

  const headline = byId('headline');
  headline.classList.toggle('fs-hidden', !view.headline);
  setText(headline, view.headline);

  const clock = byId('clock');
  clock.classList.toggle('fs-hidden', !view.clock);
  clock.toggleAttribute('data-quiet', view.clockQuiet);
  setText(clock, view.clock);
  setText(byId('clock-label'), view.clockLabel);

  const next = byId('next');
  next.classList.toggle('fs-hidden', !view.next);
  if (view.next && !same(next, view.next)) {
    const time = view.next.atMs !== null ? [h('span', { class: 'timer-next-time' }, shortClock(view.next.atMs))] : [];
    next.replaceChildren(h('span', { class: 'lbl' }, view.next.label), h('span', { class: 'timer-next-title' }, view.next.title), ...time, h('span', { class: 'lbl' }, view.next.line));
  }

  const sub = byId('sub');
  if (!same(sub, [view.what, view.todo])) sub.replaceChildren(view.what, ...(view.todo ? [h('span', { class: 'todo' }, view.todo)] : []));

  const rail = byId('rail');
  rail.classList.toggle('fs-hidden', !view.rail || view.rail.segments.length === 0);
  if (view.rail) renderRail(rail, view.rail);
}

startSurface({
  render,
  tick: render,
  emergency: byId('emergency'),
  standby: byId('standby'),
  reconnectStrip: byId('reconnect'),
});
