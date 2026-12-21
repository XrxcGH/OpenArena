// @ts-check
/**
 * Audience display: the match on a field (clock, period, alliances, and the
 * committed or "Leading" score), then rankings and the next match between
 * matches. Team numbers and team names only. It always says why: a line
 * under the match, or the standby sentence when there is nothing to show.
 *
 * The software credit shows in the footer and on the standby plate unless
 * the host turned it off on the Displays page.
 *
 * URL settings: `field=<id>` picks a field, `reversed=1` swaps the sides,
 * `credit=off` hides the software credit on this screen, `motion=none` removes fades,
 * `dwell=<seconds>` sets how long each panel stays up, `hold=<seconds>` (0 to
 * 300) sets how long a posted final score stays up after the desk posts it.
 */

import { clockView } from '../shared/clock.js';
import { creditOn, setText, syncCredit, wallClock } from '../shared/dom.js';
import { showStandby } from '../shared/client.js';
import { displayRecord, idlePlan, matchOnField, matchStatusLine, matchTitle, nowPlaying, nowPlayingLine, pages, plainSides, rankingsView, resultHoldMs, returnLine, scoreView, upcomingWithTimes } from '../shared/model.js';
import { allianceRows, bracketColumns, championLine, lastAnswerLine, playoffPanels, renderAllianceTable, renderBracket, selectionHead } from '../shared/playoffs.js';
import { STATUS_CARD_LABELS } from '../shared/says.js';
import { byId, startSurface } from '../shared/surface.js';
import { Rotator, renderPlate, renderRankTable, showPanel } from '../shared/views.js';

const RANK_PAGE = 7;
/** Seconds each panel stays up; `dwell=<seconds>` in the URL changes it (5 to 60). */
const DWELL_MS = Math.min(Math.max(Number(new URLSearchParams(location.search).get('dwell')) || 14, 5), 60) * 1000;

const panels = {
  match: byId('match-view'),
  next: byId('next-view'),
  rankings: byId('rank-view'),
  card: byId('card-view'),
  alliances: byId('alliance-view'),
  bracket: byId('bracket-view'),
};
const rotator = new Rotator(DWELL_MS);

/** @param {boolean} on */
function showVenue(on) {
  byId('venue').classList.toggle('fs-hidden', !on);
  if (on) byId('standby').classList.add('fs-hidden');
}

/** @param {import('../shared/surface.js').SurfaceContext} ctx */
function render(ctx) {
  const { state, season, params } = ctx;
  const labels = season.profile?.sides ?? [];
  const credit = creditOn(state, params);
  syncCredit(byId('credit'), credit);

  // The match on the field, or a posted final score inside its hold, which beats a match that is only loaded.
  const shown = displayRecord(state, ctx.posted, ctx.now(), resultHoldMs(state, params), params.get('field'));
  if (shown) {
    showVenue(true);
    showPanel(panels, 'match');
    renderMatch(ctx, shown, labels);
    return;
  }

  // Nothing on the field: a status card, else the next match and rankings in turn.
  const card = state.alerts.statusCard;
  if (card) {
    showVenue(true);
    showPanel(panels, 'card');
    const kind = STATUS_CARD_LABELS[card.kind] ?? 'Announcement';
    setText(byId('title'), kind);
    setText(byId('head-note'), '');
    setText(byId('card-kind'), kind);
    setText(byId('card-message'), card.message);
    setText(byId('card-return'), returnLine(card, ctx.now(), wallClock));
    setText(byId('record-line'), '');
    return;
  }

  const plan = idlePlan(state, params.get('field'));
  const ranks = rankingsView(state);
  const rankPages = ranks ? pages(ranks.rows, RANK_PAGE) : [];
  const list = [];
  // Alliance selection holds the screen; once the bracket is out it takes the rankings' turn.
  const extra = playoffPanels(state);
  if (extra.includes('alliances')) list.push('alliances');
  else {
    if (plan.panels.includes('next')) list.push('next');
    if (extra.includes('bracket')) list.push('bracket');
    else rankPages.forEach((_, i) => list.push(`rank:${i}`));
  }
  const active = rotator.current(list, ctx.now());
  if (!active) {
    showVenue(false);
    showStandby(byId('standby'), plan.standby, credit);
    return;
  }
  showVenue(true);

  if (active === 'next') {
    showPanel(panels, 'next');
    const up = upcomingWithTimes(state, ctx.now(), params.get('field'))[0];
    if (!up) return;
    const playing = nowPlaying(state, params.get('field'))[0];
    const nowLine = byId('now-line');
    setText(nowLine, playing ? nowPlayingLine(playing) : '');
    nowLine.classList.toggle('fs-hidden', !playing);
    setText(byId('title'), matchTitle(up.record.match));
    setText(byId('head-note'), 'Up next');
    setText(byId('next-time-label'), up.atMs !== null ? up.label : '');
    setText(byId('next-time-clock'), up.atMs !== null ? wallClock(up.atMs) : '');
    const [a, b] = plainSides(state, up.record, labels);
    if (a) renderPlate(byId('next-a'), a, { showScore: false });
    if (b) renderPlate(byId('next-b'), b, { showScore: false });
    setText(byId('record-line'), '');
    return;
  }

  if (active === 'alliances') {
    showPanel(panels, 'alliances');
    setText(byId('title'), 'Alliance selection');
    setText(byId('head-note'), selectionHead(state));
    const choosing = state.playoffs?.selection?.onClock?.alliance ?? null;
    renderAllianceTable(/** @type {HTMLTableElement} */ (byId('alliance-table')), allianceRows(state), choosing);
    setText(byId('alliance-says'), lastAnswerLine(state));
    setText(byId('record-line'), '');
    return;
  }

  if (active === 'bracket') {
    showPanel(panels, 'bracket');
    setText(byId('title'), 'Playoff bracket');
    setText(byId('head-note'), state.playoffs?.bracket?.label ?? '');
    renderBracket(byId('bracket-grid'), bracketColumns(state));
    setText(byId('record-line'), championLine(state));
    return;
  }

  const page = Number(active.slice('rank:'.length));
  showPanel(panels, 'rankings');
  setText(byId('title'), 'Rankings');
  setText(byId('head-note'), rankPages.length > 1 ? `Page ${page + 1} of ${rankPages.length}` : ranks?.asOf ?? '');
  renderRankTable(/** @type {HTMLTableElement} */ (byId('rank-table')), rankPages[page] ?? []);
  setText(byId('record-line'), ranks?.label ?? '');
}

/**
 * @param {import('../shared/surface.js').SurfaceContext} ctx
 * @param {import('../shared/model.js').MatchRecord} record
 * @param {import('../shared/model.js').SideLabel[]} labels
 */
function renderMatch(ctx, record, labels) {
  const { state } = ctx;
  setText(byId('title'), matchTitle(record.match) + (record.isReplay ? ' (replay)' : ''));
  const view = scoreView(state, record, ctx.live, labels);
  const showScore = view.kind !== 'none';
  const [a, b] = view.sides;
  if (a) renderPlate(byId('plate-a'), a, { showScore });
  if (b) renderPlate(byId('plate-b'), b, { showScore });
  renderClock(ctx, record);

  const line = matchStatusLine(record);
  const says = byId('says');
  const key = `${line.what}|${line.todo}`;
  if (says.dataset.key !== key) {
    says.dataset.key = key;
    says.replaceChildren(line.what);
    if (line.todo) {
      const todo = document.createElement('span');
      todo.className = 'todo';
      todo.textContent = line.todo;
      says.append(todo);
    }
  }
  setText(byId('record-line'), view.label);

  const card = state.alerts.statusCard;
  const band = byId('card-band');
  band.classList.toggle('fs-hidden', !card);
  if (card) setText(band, `${STATUS_CARD_LABELS[card.kind] ?? 'Announcement'}: ${card.message} ${returnLine(card, ctx.now(), wallClock)}`.trim());
}

/**
 * @param {import('../shared/surface.js').SurfaceContext} ctx
 * @param {import('../shared/model.js').MatchRecord} record
 */
function renderClock(ctx, record) {
  const clock = clockView(ctx.season.pack, record, ctx.now(), ctx.stopped[record.match.matchKey]);
  setText(byId('clock'), clock.text);
  const word = clock.phase === 'pre' ? 'Setting up' : clock.phase === 'over' ? 'Match over' : clock.phase === 'stopped' ? 'Stopped' : clock.periodLabel;
  setText(byId('period'), word);
  setText(byId('skip'), clock.skipText ? `Ends in ${clock.skipText}` : '');
  setText(byId('head-note'), record.match.fieldId ? `Field ${record.match.fieldId}` : '');
}

startSurface({
  render,
  tick: (ctx) => {
    const record = matchOnField(ctx.state, ctx.params.get('field'));
    const shown = displayRecord(ctx.state, ctx.posted, ctx.now(), resultHoldMs(ctx.state, ctx.params), ctx.params.get('field'));
    if (record && shown === record) renderClock(ctx, record);
    else render(ctx);
  },
  emergency: byId('emergency'),
  standby: byId('standby'),
  reconnectStrip: byId('reconnect'),
});
