// @ts-check
/**
 * The front page: the event this computer has open, and a link to every
 * screen and tablet. The links and the status line come from front-view.js.
 */
import { fetchSeason, markSimulation, restartOnError } from '../shared/client.js';
import { h } from '../shared/dom.js';
import { icon } from '../shared/icons.js';
import { byId, connectPlate } from '../shared/surface.js';
import { FRONT_WORDS, frontLinks, frontStatus } from './front-view.js';

restartOnError();
const status = /** @type {HTMLElement} */ (document.getElementById('status'));
const screens = /** @type {HTMLElement} */ (document.getElementById('screens'));
const tablets = /** @type {HTMLElement} */ (document.getElementById('tablets'));

/** The last public state: it stays when the link drops, so the line comes back with no reload. @type {any} */
let last = null;
/** @type {import('./front-view.js').LinkStatus} */
let link = 'connecting';

function showStatus() {
  const s = frontStatus(last, link);
  const key = JSON.stringify(s);
  if (status.dataset.key === key) return;
  status.dataset.key = key;
  status.dataset.icon = s.icon;
  status.replaceChildren(icon(s.icon), h('div', {}, h('p', { class: 'front-status-what' }, s.what), s.todo ? h('p', { class: 'front-status-todo' }, s.todo) : null));
}

/** @param {import('./front-view.js').FrontLink} l @param {HTMLElement | null} [sub] */
const item = (l, sub = null) => h('li', {}, h('a', { href: l.href }, l.label), h('span', { class: 'link-note' }, l.note), sub);

/** @type {any} */
let season = null;
/** What of the state the links on the page were drawn from. */
let drawnFor = '';
const linksKey = () => JSON.stringify([Boolean(last?.cards), last?.event?.fields]);

/**
 * Lists each screen, scorer, and station timer once, from this season. The
 * static hints stay only when the season cannot be read.
 */
async function fillLinks() {
  try {
    season = await fetchSeason();
  } catch {
    return; // The static hints stay.
  }
  drawLinks();
}

function drawLinks() {
  drawnFor = linksKey();
  const links = frontLinks(season, last);
  screens.replaceChildren(
    ...links.screens.map((l) => {
      const timers = l.href.startsWith('/s/timer/') ? links.timers.filter((t) => t.field === l.field) : [];
      return item(l, timers.length > 0 ? h('ul', { class: 'links sub' }, ...timers.map((t) => item(t))) : null);
    }),
  );
  // The scorers sit under one heading, as the station timers sit under the field timer.
  const scorers = links.scorers.length > 0 ? h('li', {}, h('span', { class: 'link-head' }, FRONT_WORDS.scorers), h('span', { class: 'link-note' }, FRONT_WORDS.scorersNote), h('ul', { class: 'links sub' }, ...links.scorers.map((l) => item(l)))) : null;
  const joinByCode = h('li', {}, h('span', { class: 'link-head' }, FRONT_WORDS.scorers), h('span', { class: 'link-note' }, FRONT_WORDS.crewScorersNote));
  tablets.replaceChildren(...(last?.cards ? [joinByCode] : scorers ? [scorers] : []), item(links.referee));
  for (const el of document.querySelectorAll('[data-fallback]')) /** @type {HTMLElement} */ (el).hidden = true;
}

showStatus();
connectPlate(byId('emergency'), {
  onState: (state) => {
    // The plate is at the top of the page, so somebody who reads further down sees a new one.
    if (state.alerts?.emergency && !last?.alerts?.emergency) scrollTo(0, 0);
    last = state;
    if (season && linksKey() !== drawnFor) drawLinks();
    markSimulation(state);
    showStatus();
  },
  onStatus: (s) => {
    link = s;
    showStatus();
    if (s === 'live') void fillLinks();
  },
});
