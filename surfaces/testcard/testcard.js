// @ts-check
/**
 * Test card readouts: the real pixel size of the display, a clock that shows
 * the picture is live, a gray ramp, and the theme's colors. Needs no event
 * and no feed, so it works on a display before anything else is set up.
 */

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

function size() {
  const dpr = window.devicePixelRatio || 1;
  $('size').textContent = `${Math.round(innerWidth * dpr)} \u00d7 ${Math.round(innerHeight * dpr)} px`;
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

$('theme').textContent = document.documentElement.getAttribute('data-event-theme') === 'graphite' ? 'Graphite event theme' : 'Iris event theme';

const swatches = $('swatches');
const names = ['--theme-surface', '--theme-surface-alt', '--theme-accent-fill', '--theme-accent', '--theme-positive', '--alliance-red', '--alliance-blue', '--plate-stop', '--emergency-fill', '--theme-ink-muted', '--theme-ink'];
const css = getComputedStyle(document.documentElement);
for (const name of names) {
  const s = document.createElement('span');
  s.style.background = `var(${name})`;
  s.style.color = name === '--theme-ink' || name === '--theme-ink-muted' || name === '--emergency-fill' ? 'rgb(28, 33, 38)' : 'rgb(247, 244, 239)';
  s.textContent = css.getPropertyValue(name).trim();
  swatches.append(s);
}

const sweep = $('sweep');
const tick = () => {
  const now = new Date();
  $('clock').textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const t = (now.getTime() % 4000) / 4000;
  sweep.style.transform = `translateX(${t * 76}vw)`;
};
size();
tick();
addEventListener('resize', size);
setInterval(tick, 250);
