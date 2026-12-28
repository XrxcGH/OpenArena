// @ts-check
/**
 * Field timer: one big steady clock with its period and the period bar, for
 * drive teams and referees. While waiting it names the next match. Bound to a
 * station it fills with that side's color: before a match the team number
 * alone, during one the clock beside the position and the number. Link lost:
 * the clock is dashes and the screen says so, because it could miss a stop.
 *
 * URL settings: `field=<id>` picks a field; `station=<id>` (such as red1)
 * makes this a station screen; `credit=off` hides the software credit on this
 * screen; `motion=none` removes fades.
 */

import { boardCredit, ink, renderAlarm, renderBar, renderHead, same } from '../shared/board.js';
import { startMs } from '../shared/clock.js';
import { creditOn, h, setText, shortClock } from '../shared/dom.js';
import { icon } from '../shared/icons.js';
import { TIMER_WORDS } from '../shared/says.js';
import { byId, startSurface } from '../shared/surface.js';
import { CuePlayer, endedFrom } from '../shared/cues.js';
import { matchLength } from '../shared/match-clock.js';
import { timerView } from './timer-view.js';

/** Sound cues from the season pack. Cues play only as their moment passes on this screen, never in a burst on reload. */
const cues = new CuePlayer();
const soundButton = byId('sound');
const soundPrompt = byId('sound-prompt');
const soundTest = byId('sound-test');
/** Until when the sound buttons stay up, by this device's clock: a public screen shows them only while somebody sets it up. */
let buttonsUntil = 0;
/** How long a touch, a mouse move, or a key keeps them up. */
const BUTTONS_MS = 5000;
/** After Turn on sound they go at once, and the hand that leaves the mouse does not bring them back. */
let quietUntil = 0;
for (const type of ['pointerdown', 'pointermove', 'keydown']) {
  addEventListener(type, () => {
    if (performance.now() < quietUntil) return;
    buttonsUntil = performance.now() + BUTTONS_MS;
    showSound();
  });
}
/** The sound is on: the screen is ready, so the buttons go. */
function soundIsOn() {
  if (cues.state === 'on') {
    buttonsUntil = 0;
    quietUntil = performance.now() + 1000;
  }
  showSound();
}
soundButton.addEventListener('click', () => {
  void (cues.state === 'on' ? cues.turnOff() : cues.turnOn()).then(soundIsOn);
});
soundPrompt.addEventListener('click', () => void cues.turnOn().then(soundIsOn));
soundTest.addEventListener('click', () => {
  // Never in a match: teams start and stop on these sounds.
  if (!playing) cues.tone('cue');
});
/** True while a match runs on this timer. */
let playing = false;
/** @type {boolean | null} What the desk was last told. */
let toldOn = null;

/**
 * Shows whether sound is on: the button until somebody pressed it, and after
 * that, or in a match, only for a moment after a touch. Asks for the tap a
 * browser needs after a reload, and tells the desk.
 */
function showSound() {
  const state = cues.state;
  const up = performance.now() < buttonsUntil;
  // The clock of a running match stays alone: the call for a tap comes before and after it, or after a touch.
  soundPrompt.classList.toggle('fs-hidden', state !== 'blocked' || (playing && !up));
  soundButton.classList.toggle('fs-hidden', state === 'blocked' || !(up || (state === 'off' && !playing)));
  soundButton.setAttribute('aria-pressed', String(state === 'on'));
  setText(soundButton, state === 'on' ? TIMER_WORDS.soundOn : TIMER_WORDS.soundOff);
  soundTest.classList.toggle('fs-hidden', state !== 'on' || playing || !up);
  const on = state === 'on';
  if (on === toldOn) return;
  toldOn = on;
  link.tell({ t: 'sound', on });
}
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
    sec = (ctx.now() - startMs(record.startedAt)) / 1000;
    // A start seen live plays the start cue at 0 s.
    const same = key === lastCue.key;
    const from = same && lastCue.sec !== null ? lastCue.sec : same && lastCue.state === 'loaded' && sec < 2 ? -0.001 : null;
    cues.passed(pack, from, sec);
  }
  lastCue = { key, sec, state };
}

/** @param {import('../shared/surface.js').SurfaceContext} ctx */
function render(ctx) {
  const { state, season, params } = ctx;
  const now = ctx.now();
  const view = timerView(state, season, now, { fieldId: params.get('field'), station: params.get('station'), stoppedAt: ctx.stopped, lostForMs: ctx.lostForMs, clockText: shortClock });
  playCues(ctx, view.record);
  playing = view.record?.state === 'running';
  showSound();

  byId('standby').classList.add('fs-hidden');
  const el = byId('plate');
  el.classList.remove('fs-hidden');
  el.dataset.state = view.state;
  const { station, plate } = view;
  const before = view.state === 'waiting' || view.state === 'pre';
  // During a match the call for a tap is a thin line, so the clock keeps its size.
  soundPrompt.toggleAttribute('data-thin', !before);
  // Before a match a station screen is its team's number and nothing else.
  const alone = station !== null && before && station.team !== '';
  el.dataset.view = alone ? 'team' : station ? 'station' : 'field';
  if (station) el.dataset.side = station.side;
  else delete el.dataset.side;

  renderHead({ title: byId('title'), round: byId('round'), tag: byId('tag'), event: byId('event') }, { title: view.title, round: view.round, tag: view.tag ? { word: view.tag } : null, event: [view.field, state.event?.name ?? ''].filter(Boolean).join(' \u00b7 ') });
  const starts = byId('starts');
  if (!same(starts, view.starts)) starts.replaceChildren(...(view.starts ? [h('small', {}, view.starts.word), view.starts.time] : []));
  const credit = creditOn(state, params) && !view.starts;
  if (!same(byId('mark'), credit)) byId('mark').replaceChildren(...(credit ? [boardCredit()] : []));

  const own = byId('station');
  own.classList.toggle('fs-hidden', !station);
  if (station && !same(own, [alone, station])) {
    const name = station.noShow ? h('span', { class: 'nick' }, TIMER_WORDS.noShow.toUpperCase()) : h('span', { class: 'nick', dir: 'auto', 'data-long': station.name.length > 34 }, station.name);
    own.replaceChildren(
      ...(alone
        ? [h('div', { class: 'where' }, station.label), h('div', { class: 'team n', 'data-digits': String(station.team.length) }, ink(station.team, '', TEAM_TIGHT)), name]
        : [h('span', {}, station.label.replace(/ \d+$/, '')), h('span', { class: 'pos n' }, ink(station.position)), h('span', { class: 'num n' }, station.noShow ? TIMER_WORDS.noShow.toUpperCase() : station.team)]),
    );
  }

  const clock = byId('clock');
  const per = byId('per');
  clock.classList.toggle('fs-hidden', alone);
  per.classList.toggle('fs-hidden', alone);
  clock.toggleAttribute('data-one', plate.clock.startsWith('1'));
  if (!same(clock, [plate.clock, plate.dead])) clock.replaceChildren(plate.dead ? h('span', { class: 'none', 'aria-label': 'No time' }, h('i', {}, '-'), h('b', {}, ':'), h('i', {}, '-'), h('i', {}, '-')) : plate.clock);
  if (!same(per, [plate.icon, plate.per, plate.sec])) per.replaceChildren(...(plate.per ? [icon(plate.icon), h('span', {}, plate.per), ...(plate.sec ? [h('b', {}, plate.sec)] : [])] : []));
  const goal = byId('goal');
  goal.classList.toggle('fs-hidden', !view.goal);
  if (view.goal && !same(goal, view.goal)) renderGoal(goal, view.goal);
  const lost = view.state === 'lost';
  renderAlarm(byId('alarm'), lost ? 'link' : view.state === 'stop' ? 'stop' : '', lost ? 'LOOK AT THE BIG SCREEN' : '');
  byId('bar').classList.toggle('fs-hidden', view.bar.length === 0);
  renderBar(byId('bar'), view.bar, lost);
}

/** The letter spacing of the large team number (.own .team). */
const TEAM_TIGHT = 0.045;

/** The station's own goal, in a band under the clock. @param {HTMLElement} el @param {import('./timer-view.js').GoalBar} g */
function renderGoal(el, g) {
  el.toggleAttribute('data-off', !g.on);
  el.toggleAttribute('data-unknown', !g.known);
  el.toggleAttribute('data-warn', g.warn);
  el.replaceChildren(h('span', {}, g.on ? icon('aim') : null, icon('goal'), g.word), ...(g.sec ? [h('span', { class: 'nxt', 'data-only': !g.next }, g.next, h('b', {}, g.sec))] : []));
}

const link = startSurface({
  render,
  tick: render,
  emergency: byId('emergency'),
  standby: byId('standby'),
  reconnectStrip: byId('reconnect'),
  lastUpdated: () => true,
});
