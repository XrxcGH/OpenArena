// @ts-check
import { SAYS, connect, fetchSeason, restartOnError } from '../shared/client.js';
import { h } from '../shared/dom.js';
import { sideLabel, stationLabel } from '../shared/model.js';

restartOnError();
const status = /** @type {HTMLElement} */ (document.getElementById('status'));
const tabletLinks = /** @type {HTMLElement} */ (document.getElementById('tablet-links'));

/**
 * One link per scorer station this season has (each side, and the field
 * scorer when the pack has field-wide fields the scorers enter), then one
 * timer link per driver station. Mirrors the domain's default stations.
 */
async function fillTabletLinks() {
  /** @type {any} */
  let season;
  try {
    season = await fetchSeason();
  } catch {
    return; // The static hint stays.
  }
  /** @type {Array<{ id: string, label: string }>} */
  const sides = season?.profile?.sides ?? [];
  /** @type {Array<{ scope?: string, entry?: string }>} */
  const fields = season?.pack?.scoringFields ?? [];
  /** @type {string[]} */
  const stations = season?.pack?.stations ?? [];
  const items = sides.map((s) => h('li', {}, h('a', { href: `/s/score/?station=${encodeURIComponent(s.id)}` }, `${sideLabel(s.id, sides)} scorer`)));
  if (fields.some((f) => f.scope === 'field' && f.entry !== 'headReferee')) items.push(h('li', {}, h('a', { href: '/s/score/?station=field' }, 'Field scorer')));
  for (const st of stations) items.push(h('li', {}, h('a', { href: `/s/timer/?station=${encodeURIComponent(st)}` }, `${stationLabel(st, sides)} timer`)));
  tabletLinks.replaceChildren(...items);
}

connect({
  onState: (state) => {
    const name = state.event?.name || state.meta.eventKey;
    status.textContent = state.meta.eventKey ? `Event: ${name}` : 'No event is set up on this computer yet.';
  },
  onStatus: (s) => {
    if (s === 'reconnecting') status.textContent = SAYS.reconnecting.what;
    if (s === 'live') void fillTabletLinks();
  },
});
