// @ts-check
/**
 * Pit display: the next matches with their start times, the rankings, and
 * each team's next match, turning one panel every 14 seconds. Every time says
 * whether it is an estimate from the pace of play or the published time.
 * Team numbers and team names only.
 *
 * The software credit shows in the footer and on the standby plate unless
 * the host turned it off on the Displays page.
 *
 * URL settings: `credit=off` hides the software credit on this screen, `motion=none`
 * removes fades, `dwell=<seconds>` sets how long each panel stays up.
 */

import { creditOn, h, setText, syncCredit, wallClock } from '../shared/dom.js';
import { showStandby } from '../shared/client.js';
import { deckRows, deckTimesNote, idlePlan, matchShort, nextMatchByTeam, pages, rankingsView, returnLine, sideLabel } from '../shared/model.js';
import { LIVE_SCORES_LINE, STATUS_CARD_LABELS } from '../shared/says.js';
import { byId, startSurface } from '../shared/surface.js';
import { Rotator, renderRankTable, showPanel } from '../shared/views.js';

const DECK_ROWS = 6;
const RANK_PAGE = 7;
const TEAM_ROWS = 7;
/** Seconds each panel stays up; `dwell=<seconds>` in the URL changes it (5 to 60). */
const DWELL_MS = Math.min(Math.max(Number(new URLSearchParams(location.search).get('dwell')) || 14, 5), 60) * 1000;

const panels = { deck: byId('deck-view'), rankings: byId('rank-view'), teams: byId('teams-view') };
const rotator = new Rotator(DWELL_MS);

/** @param {import('../shared/surface.js').SurfaceContext} ctx */
function render(ctx) {
  const { state, season, params } = ctx;
  const labels = season.profile?.sides ?? [];
  const now = ctx.now();
  const credit = creditOn(state, params);
  syncCredit(byId('credit'), credit);

  const plan = idlePlan(state);
  const deck = deckRows(state, now, null, ctx.live).slice(0, DECK_ROWS);
  const ranks = rankingsView(state);
  const rankPages = ranks ? pages(ranks.rows, RANK_PAGE) : [];
  const teamPages = pages(nextMatchByTeam(state, now, labels), TEAM_ROWS);

  const list = [];
  rankPages.forEach((_, i) => {
    if (deck.length) list.push('deck');
    list.push(`rank:${i}`);
  });
  teamPages.forEach((_, i) => {
    if (deck.length) list.push('deck');
    list.push(`teams:${i}`);
  });
  if (list.length === 0 && deck.length) list.push('deck');
  const active = rotator.current(dedupeAdjacent(list), now);

  const card = state.alerts.statusCard;
  const band = byId('card-band');
  band.classList.toggle('fs-hidden', !card);
  if (card) setText(band, `${STATUS_CARD_LABELS[card.kind] ?? 'Announcement'}: ${card.message} ${returnLine(card, now, wallClock)}`.trim());

  if (!active) {
    byId('venue').classList.toggle('fs-hidden', !card);
    if (card) {
      byId('standby').classList.add('fs-hidden');
      setText(byId('title'), STATUS_CARD_LABELS[card.kind] ?? 'Announcement');
      setText(byId('head-note'), '');
      setText(byId('wall'), wallClock(now));
      showPanel(panels, null);
      return;
    }
    showStandby(byId('standby'), plan.standby, credit);
    return;
  }
  byId('standby').classList.add('fs-hidden');
  byId('venue').classList.remove('fs-hidden');
  setText(byId('wall'), wallClock(now));

  if (active === 'deck') {
    showPanel(panels, 'deck');
    setText(byId('title'), 'Up next');
    setText(byId('head-note'), deckTimesNote(deck));
    renderDeck(/** @type {HTMLTableElement} */ (byId('deck-table')), deck, labels);
    setText(byId('record-line'), deck.some((r) => r.scoreKind === 'live') ? LIVE_SCORES_LINE : '');
    return;
  }
  if (active.startsWith('rank:')) {
    const page = Number(active.slice('rank:'.length));
    showPanel(panels, 'rankings');
    setText(byId('title'), 'Rankings');
    setText(byId('head-note'), rankPages.length > 1 ? `${page + 1} of ${rankPages.length}` : '');
    renderRankTable(/** @type {HTMLTableElement} */ (byId('rank-table')), rankPages[page] ?? []);
    setText(byId('record-line'), ranks?.label ?? '');
    return;
  }
  const page = Number(active.slice('teams:'.length));
  showPanel(panels, 'teams');
  setText(byId('title'), 'Your next match');
  setText(byId('head-note'), teamPages.length > 1 ? `${page + 1} of ${teamPages.length}` : '');
  renderTeams(byId('team-cols'), teamPages[page] ?? []);
  setText(byId('record-line'), '');
}

/** Drops a panel that would follow itself, so the deck never shows twice in a row. @param {string[]} list */
function dedupeAdjacent(list) {
  return list.filter((id, i) => id !== list[i - 1] && !(i === list.length - 1 && id === list[0] && list.length > 1));
}

/**
 * The deck: matches on a field first, with what they are doing in words, then
 * the next matches with their start times. The head note says which kind of
 * times they are, so the Starts column holds only a time or a state.
 * @param {HTMLTableElement} table
 * @param {ReturnType<typeof deckRows>} deck
 * @param {import('../shared/model.js').SideLabel[]} labels
 */
function renderDeck(table, deck, labels) {
  const sideIds = deck[0]?.record.match.sides.map((s) => s.id) ?? [];
  const key = JSON.stringify([deck.map((d) => [d.record.match, d.record.state, d.atMs, d.label, d.now, d.scores]), sideIds]);
  if (table.dataset.key === key) return;
  table.dataset.key = key;
  const cols = h('colgroup', {}, h('col', { class: 'c-match' }), h('col', { class: 'c-time' }), ...sideIds.map(() => h('col', {})));
  const head = h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Match'), h('th', { scope: 'col' }, 'Starts'), ...sideIds.map((id) => h('th', { scope: 'col', class: 'side', 'data-side': id }, sideLabel(id, labels)))));
  const body = h(
    'tbody',
    {},
    ...deck.map(({ record, atMs, now, scores }) => {
      return h(
        'tr',
        { 'data-on-field': now !== '' },
        h('td', { class: 'num match' }, matchShort(record.match)),
        h('td', {}, now ? h('span', { class: 'when' }, now) : h('span', { class: 'when num' }, atMs !== null ? wallClock(atMs) : '')),
        ...sideIds.map((id) => {
          const teams = record.match.sides.find((s) => s.id === id)?.teams ?? [];
          const spans = teams.flatMap((t, i) => (i ? [' ', h('span', { class: 'tn' }, t)] : [h('span', { class: 'tn' }, t)]));
          return h('td', { class: 'teams', 'data-count': String(teams.length) }, ...spans, scores ? h('span', { class: 'score num' }, String(scores[id] ?? 0)) : null);
        }),
      );
    }),
  );
  table.replaceChildren(cols, head, body);
}

/**
 * One table of team, match and side, and start time.
 * @param {HTMLElement} el
 * @param {ReturnType<typeof nextMatchByTeam>} rows
 */
function renderTeams(el, rows) {
  const key = JSON.stringify(rows);
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.replaceChildren(
    ...[rows].map((col) =>
      h(
        'table',
        { class: 'board' },
        h('colgroup', {}, h('col', { class: 'c-team' }), h('col', { class: 'c-match' }), h('col', {})),
        h('thead', {}, h('tr', {}, h('th', { class: 'num', scope: 'col' }, 'Team'), h('th', { scope: 'col' }, 'Match'), h('th', { scope: 'col' }, 'Starts'))),
        h(
          'tbody',
          {},
          ...col.map((r) =>
            h(
              'tr',
              { 'data-on-field': r.onField },
              h('td', { class: 'num' }, r.team),
              h('td', { class: 'side-cell', 'data-side': r.side }, `${r.short} ${r.sideLabel}`),
              h('td', {}, r.onField ? h('span', { class: 'when' }, 'On the field') : h('span', { class: 'when num' }, r.atMs !== null ? wallClock(r.atMs) : ''), r.onField || r.atMs === null ? null : h('span', { class: 'kind' }, r.label)),
            ),
          ),
        ),
      ),
    ),
  );
}

startSurface({
  render,
  tick: render,
  emergency: byId('emergency'),
  standby: byId('standby'),
  reconnectStrip: byId('reconnect'),
});
