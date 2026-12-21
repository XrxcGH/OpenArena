// @ts-check
/**
 * Field timer: the match clock, the period word, and the teams on the field,
 * large and steady for drive teams and referees. During a skipped period
 * (a transition with robots still) the big number is that period's own
 * countdown and the main clock waits beside it.
 *
 * URL settings: `field=<id>` picks a field; `station=<id>` (such as red1)
 * puts that station's label and team in the corner; `reversed=1` swaps the
 * sides; `motion=none` removes fades.
 */

import { clockView } from '../shared/clock.js';
import { setText } from '../shared/dom.js';
import { matchOnField, matchTitle, plainSides, stationLabel, timerPlate } from '../shared/model.js';
import { byId, startSurface } from '../shared/surface.js';
import { h } from '../shared/dom.js';
import { renderPlate } from '../shared/views.js';
import { CuePlayer, endedFrom } from '../shared/cues.js';
import { matchLength } from '../shared/match-clock.js';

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

/** @param {import('../shared/surface.js').SurfaceContext} ctx */
function render(ctx) {
  const { state, season, params } = ctx;
  const labels = season.profile?.sides ?? [];
  const record = matchOnField(state, params.get('field'));
  const clock = record ? clockView(season.pack, record, ctx.now(), ctx.stopped[record.match.matchKey]) : null;
  const plate = timerPlate(record, clock, ctx.lostForMs);
  playCues(ctx, record);

  byId('standby').classList.add('fs-hidden');
  const el = byId('plate');
  el.classList.remove('fs-hidden');
  el.dataset.state = plate.state;

  setText(byId('match'), record ? matchTitle(record.match) + (record.isReplay ? ' (replay)' : '') : '');
  const station = params.get('station');
  let stationText = '';
  if (station) {
    stationText = stationLabel(station, labels);
    const m = /^(.*?)(\d+)$/.exec(station);
    const side = record?.match.sides.find((s) => s.id === m?.[1]);
    const team = side?.teams[Number(m?.[2] ?? 0) - 1];
    if (team) stationText += ` \u00b7 ${team}`;
  }
  setText(byId('station'), stationText);

  setText(byId('word'), plate.word);
  if (clock && plate.state === 'skip') {
    setText(byId('clock'), clock.skipText ?? '');
    setText(byId('main-clock'), `Match clock ${clock.text}`);
  } else {
    setText(byId('clock'), clock && plate.state !== 'waiting' ? clock.text : '');
    setText(byId('main-clock'), '');
  }

  const sub = byId('sub');
  const key = `${plate.line.what}|${plate.line.todo}`;
  if (sub.dataset.key !== key) {
    sub.dataset.key = key;
    sub.replaceChildren(plate.line.what, ...(plate.line.todo ? [h('span', { class: 'todo' }, plate.line.todo)] : []));
  }

  const teams = byId('teams');
  if (!record) {
    teams.replaceChildren();
    return;
  }
  const sides = plainSides(state, record, labels);
  if (teams.children.length !== 2) {
    teams.replaceChildren(h('div', { class: 'side-plate', 'data-edge': 'left' }), h('div', { class: 'side-plate', 'data-edge': 'right' }));
  }
  sides.slice(0, 2).forEach((side, i) => renderPlate(/** @type {HTMLElement} */ (teams.children[i]), side, { showScore: false }));
}

startSurface({
  render,
  tick: render,
  emergency: byId('emergency'),
  standby: byId('standby'),
  reconnectStrip: byId('reconnect'),
});
