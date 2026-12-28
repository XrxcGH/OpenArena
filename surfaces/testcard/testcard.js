// @ts-check
/**
 * Test card readouts: the real pixel size of the display and the time of
 * day, a live clock at the match clock's size that shows the picture is live,
 * a gray ramp, and the theme's colors. Needs no event and no feed, so it
 * works on a display before anything else is set up. It asks the core once
 * whether this is a simulation, and again only while no answer came.
 */

import { fetchPublicState, markSimulation } from '../shared/client.js';

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

let sizeText = '';
function size() {
  const dpr = window.devicePixelRatio || 1;
  sizeText = `${Math.round(innerWidth * dpr)} \u00d7 ${Math.round(innerHeight * dpr)} px`;
}

const ramp = $('ramp');
for (let i = 0; i <= 10; i += 1) {
  const v = Math.round((i / 10) * 255);
  const step = document.createElement('span');
  step.style.background = `rgb(${v}, ${v}, ${v})`;
  step.style.color = v > 140 ? 'rgb(28, 33, 38)' : 'rgb(247, 244, 239)';
  step.textContent = `${i * 10}%`;
  ramp.append(step);
}

const graphite = document.documentElement.getAttribute('data-event-theme') === 'graphite';
$('theme').textContent = graphite ? 'Graphite event theme' : 'Iris event theme';
$('swatch-label').textContent = graphite ? 'Graphite event theme and fixed colors' : 'Iris event theme and fixed colors';

/** Each swatch: its token, the name on the card, and whether its words go dark (on a light color). */
const SWATCHES = /** @type {Array<[string, string, boolean]>} */ ([
  ['--theme-surface', 'Surface', false],
  ['--theme-surface-alt', 'Plate', false],
  ['--theme-rule', 'Rule', false],
  ['--theme-accent-fill', 'Accent fill', false],
  ['--theme-accent', 'Accent', true],
  ['--theme-positive', 'Positive', false],
  ['--red-wash', 'Red wash', false],
  ['--blue-wash', 'Blue wash', false],
  ['--alliance-red', 'Alliance red', false],
  ['--alliance-blue', 'Alliance blue', false],
  ['--plate-stop', 'Stop', false],
  ['--emergency-fill', 'Emergency', true],
  ['--theme-ink-muted', 'Ink muted', true],
  ['--theme-ink', 'Ink', true],
]);
const swatches = $('swatches');
const css = getComputedStyle(document.documentElement);
for (const [name, word, dark] of SWATCHES) {
  const s = document.createElement('span');
  s.style.background = `var(${name})`;
  s.style.color = dark ? 'rgb(28, 33, 38)' : 'rgb(247, 244, 239)';
  const b = document.createElement('b');
  b.textContent = word;
  const v = document.createElement('span');
  v.textContent = css.getPropertyValue(name).trim();
  s.append(b, v);
  swatches.append(s);
}

const sweep = $('sweep');
const tick = () => {
  const now = new Date();
  // Minutes and seconds at the match clock's size, as a match clock reads; the full time sits in the size line.
  $('clock').textContent = `${now.getMinutes()}:${String(now.getSeconds()).padStart(2, '0')}`;
  $('size').textContent = `${sizeText} \u00b7 ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
  const t = (now.getTime() % 4000) / 4000;
  sweep.style.transform = `translateX(${t * 76}vw)`;
};
size();
tick();
addEventListener('resize', size);
setInterval(tick, 250);

const askCore = () => void fetchPublicState().then((state) => markSimulation(state), () => setTimeout(askCore, 5000));
askCore();
