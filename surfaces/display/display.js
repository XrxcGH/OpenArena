// @ts-check
/**
 * Audience display, in the arena frame: two alliance halves around a center
 * column (the clock, review steps, the final breakdown, or STOP), the period
 * rail, and a says-why row under them. Between matches it turns through Up
 * next and the rankings; with nothing to show it stands by with the event
 * name and the first match. Team numbers and team names only. It always
 * says why.
 *
 * The software credit shows in the footer unless the host turned it off on
 * the Displays page. Standby carries the name-only line instead.
 *
 * URL settings: `field=<id>` picks a field, `reversed=1` swaps the sides,
 * `credit=off` hides the software credit on this screen, `motion=none` removes fades,
 * `dwell=<seconds>` sets how long each panel stays up, `hold=<seconds>` (0 to
 * 300) sets how long a posted final score stays up after the desk posts it.
 */

import { creditOn, h, setFitText, setMono, setText, STARTUP_CREDIT, syncCredit, wallClock } from '../shared/dom.js';
import { icon } from '../shared/icons.js';
import { RANK_PAGE, displayRecord, idlePlan, pages, queueRows, rankingsView, resultHoldMs, returnLine, showReconnecting } from '../shared/model.js';
import { allianceRows, bracketColumns, championLine, lastAnswerLine, playoffPanels, renderAllianceTable, renderBracket, selectionHead } from '../shared/playoffs.js';
import { ARENA_WORDS, LATE, STATUS_CARD_LABELS, withDay } from '../shared/says.js';
import { byId, startSurface } from '../shared/surface.js';
import { Rotator, renderBreakdown, renderHalf, renderQueueRow, renderRail, renderSaysWhy, renderSteps, renderTag, renderTicker, showPanel } from '../shared/views.js';
import { hideSelection, renderSelection } from './selection.js';
import { selectionOf } from './selection-view.js';
import { asPostedPreview, beforeFirstMatch, clockTime, dayTime, matchFrame, standbyFrame, upNextFrame } from './frame.js';

/** Seconds each panel stays up; `dwell=<seconds>` in the URL changes it (5 to 60). */
const DWELL_MS = Math.min(Math.max(Number(new URLSearchParams(location.search).get('dwell')) || 14, 5), 60) * 1000;

/** A status card message longer than this steps down a size, so it stays inside the panel. */
const LONG_MESSAGE = 40;
/** A foot line or an event name longer than this steps down a size, so it stays whole. */
const LONG_LINE = 48;
/** The header holds this many letters of a match's name beside the tag and the field. */
const LONG_TITLE = 24;

/** The center column holds this many letters of the period word, and of the line under the clock, on one line. */
const LONG_PHASE = 11;
const LONG_SUB = 25;

const panels = {
  match: byId('match-view'),
  next: byId('next-view'),
  rankings: byId('rank-view'),
  card: byId('card-view'),
  alliances: byId('alliance-view'),
  bracket: byId('bracket-view'),
};
const rotator = new Rotator(DWELL_MS);

/** @typedef {import('../shared/surface.js').SurfaceContext} SurfaceContext */
/** @typedef {import('../shared/model.js').SideLabel} SideLabel */

/** Which frame is up: the arena, standby with the event, or neither (the connecting plate). @param {'arena' | 'idle'} which */
function showFrame(which) {
  byId('arena').classList.toggle('fs-hidden', which !== 'arena');
  byId('idle').classList.toggle('fs-hidden', which !== 'idle');
  byId('standby').classList.add('fs-hidden');
}

/**
 * The frame's optional rows: the period rail, the says-why line, and the
 * up-next ticker (which takes the says-why row's place).
 * @param {{ rail?: boolean, says?: boolean, ticker?: boolean }} rows
 */
function setRows(rows) {
  const arena = byId('arena');
  byId('rail').classList.toggle('fs-hidden', !rows.rail);
  byId('says').classList.toggle('fs-hidden', !rows.says);
  byId('ticker').classList.toggle('fs-hidden', !rows.ticker);
  const mid = Number(Boolean(rows.rail)) + Number(Boolean(rows.says || rows.ticker));
  arena.classList.toggle('no-rail', mid < 2);
  arena.classList.toggle('no-says', mid < 1);
}

/**
 * The header: the title and its note, then the page dots and page note, the status tag, and the field.
 * @param {{ title: string, of?: string, tag?: import('./frame.js').Tag | null, field?: string, page?: { at: number, of: number } | null, note?: string }} head
 */
function setHead(head) {
  setFitText(byId('title'), head.title, LONG_TITLE);
  setText(byId('of'), head.of ?? '');
  renderTag(byId('tag'), head.tag ?? null);
  setText(byId('field'), head.field ?? '');
  setText(byId('head-note'), head.note ?? '');
  const pager = byId('pager');
  const page = head.page && head.page.of > 1 ? head.page : null;
  const key = page ? `${page.at}/${page.of}` : '';
  if (pager.dataset.key !== key) {
    pager.dataset.key = key;
    pager.replaceChildren(...(page ? Array.from({ length: page.of }, (_, i) => h('i', { 'data-on': i === page.at })) : []));
  }
}

/** @param {SurfaceContext} live */
function render(live) {
  // The desk's after-post preview draws a committed match as posted; every real screen draws the state as it is.
  const ctx = { ...live, state: asPostedPreview(live.state, live.params) };
  const { state, season, params } = ctx;
  const labels = season.profile?.sides ?? [];
  const credit = creditOn(state, params);
  syncCredit(byId('credit'), credit);
  setText(byId('idle-credit'), credit ? STARTUP_CREDIT : '');
  // Once the feed has been down past the threshold the last picture stays up and the clock dims; surface.js shows the band.
  byId('arena').toggleAttribute('data-stale', showReconnecting(ctx));
  byId('says').toggleAttribute('data-card', Boolean(state.alerts.statusCard));
  byId('says').toggleAttribute('data-long', (state.alerts.statusCard?.message.length ?? 0) > LONG_MESSAGE);

  // The match on the field, or a posted final score inside its hold, which beats a match that is only loaded.
  // Once selection has started, a posted score no longer holds the screen.
  const holdMs = selectionOf(state)?.phase === 'pick' ? 0 : resultHoldMs(state, params);
  const shown = displayRecord(state, ctx.posted, ctx.now(), holdMs, params.get('field'));
  if (shown || state.alerts.statusCard) hideSelection();
  if (shown) {
    renderMatch(ctx, shown, labels);
    return;
  }

  // Nothing on the field: a status card, else up next and the rankings in turn.
  const card = state.alerts.statusCard;
  if (card) {
    showFrame('arena');
    showPanel(panels, 'card');
    const kind = STATUS_CARD_LABELS[card.kind] ?? 'Announcement';
    setHead({ title: kind });
    setText(byId('card-kind'), kind);
    setText(byId('card-message'), card.message);
    byId('card-message').toggleAttribute('data-long', card.message.length > LONG_MESSAGE);
    setText(byId('card-return'), returnLine(card, ctx.now(), wallClock));
    setText(byId('record-line'), '');
    setRows({});
    return;
  }

  // Roll call and alliance selection hold the screen with a page of their own.
  if (renderSelection(ctx)) {
    byId('standby').classList.add('fs-hidden');
    return;
  }

  const fieldId = params.get('field');
  const plan = idlePlan(state, fieldId);
  const ranks = rankingsView(state);
  const rankPages = ranks ? pages(ranks.rows, RANK_PAGE) : [];
  /** @type {string[]} */
  const list = [];
  // Alliance selection holds the screen; once the bracket is out it takes the rankings' turn.
  const extra = playoffPanels(state);
  if (extra.includes('alliances')) list.push('alliances');
  else if (!beforeFirstMatch(state)) {
    if (plan.panels.includes('next')) list.push('next');
    if (extra.includes('bracket')) list.push('bracket');
    else rankPages.forEach((_, i) => list.push(`rank:${i}`));
  }
  const active = rotator.current(list, ctx.now());
  if (!active) {
    renderStandby(ctx, labels, plan.standby);
    return;
  }
  showFrame('arena');

  if (active === 'next') {
    const f = upNextFrame(state, ctx.now(), { fieldId, labels });
    if (!f) return;
    showPanel(panels, 'next');
    setHead({ title: f.title, of: ARENA_WORDS.upNext, tag: f.tag, field: f.field });
    const [a, b] = f.halves;
    if (a) renderHalf(byId('next-a'), a.side, a.opts);
    if (b) renderHalf(byId('next-b'), b.side, b.opts);
    setText(byId('next-label'), f.startsLabel);
    setText(byId('next-time'), f.time);
    setMono(byId('next-sub'), f.sub, LONG_SUB);
    const qrows = byId('qrows');
    const key = JSON.stringify(f.rows.map((r) => [r.record.match.matchKey, r.word, r.atMs === null ? '' : clockTime(r.atMs), r.record.match.sides]));
    if (qrows.dataset.key !== key) {
      qrows.dataset.key = key;
      qrows.replaceChildren(...f.rows.map((r) => renderQueueRow(r, labels, clockTime)));
    }
    if (f.says) renderSaysWhy(byId('says'), f.says);
    setFitText(byId('record-line'), f.rec, LONG_LINE);
    setRows({ says: Boolean(f.says) });
    return;
  }

  if (active === 'alliances') {
    showPanel(panels, 'alliances');
    setHead({ title: 'Alliance selection', note: selectionHead(state) });
    const choosing = state.playoffs?.selection?.onClock?.alliance ?? null;
    renderAllianceTable(/** @type {HTMLTableElement} */ (byId('alliance-table')), allianceRows(state), choosing);
    const line = lastAnswerLine(state);
    if (line) renderSaysWhy(byId('says'), { what: line, todo: '' });
    setText(byId('record-line'), '');
    setRows({ says: Boolean(line) });
    return;
  }

  if (active === 'bracket') {
    showPanel(panels, 'bracket');
    setHead({ title: championLine(state).replace('.', '') || 'Playoff bracket', note: state.playoffs?.bracket?.label ?? '' });
    renderBracket(byId('bracket-grid'), bracketColumns(state));
    setFitText(byId('record-line'), championLine(state), LONG_LINE);
    setRows({});
    return;
  }

  const page = Number(active.slice('rank:'.length));
  showPanel(panels, 'rankings');
  setHead({ title: 'Rankings', of: ranks?.asOf ?? '', page: { at: page, of: rankPages.length }, note: rankPages.length > 1 ? `Page ${page + 1} of ${rankPages.length}` : '' });
  renderRankBoard(byId('rank-board'), rankPages[page] ?? []);
  const next = queueRows(state, ctx.now(), { fieldId, count: 3 });
  if (next.length) renderTicker(byId('ticker'), next, (ms) => dayTime(ms, ctx.now()));
  setFitText(byId('record-line'), ranks?.label ?? '', LONG_LINE);
  setRows({ ticker: next.length > 0 });
}

/**
 * The rankings board: a head row, then a row per team with its rank cell
 * (accent-filled for the top 3) and an accent edge for the teams that just played.
 * @param {HTMLElement} el
 * @param {Array<{ rank: number, team: string, name: string, score: string, record: string, matchesCounted: number, top?: boolean, played?: boolean }>} rows
 */
function renderRankBoard(el, rows) {
  const key = JSON.stringify(rows);
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  const head = h('div', { class: 'rank-row h' }, h('span', { class: 'c1' }, 'Rank'), h('span', {}, 'Team'), h('span', {}, 'Name'), h('span', { class: 's' }, 'Score'), h('span', { class: 'r' }, 'W-L-T'), h('span', { class: 'p' }, 'Played'));
  el.replaceChildren(
    head,
    ...rows.map((r) =>
      h(
        'div',
        { class: 'rank-row', 'data-played': Boolean(r.played) },
        h('span', { class: 'rk', 'data-top': Boolean(r.top) }, String(r.rank)),
        h('span', { class: 't' }, r.team),
        h('span', { class: 'n' }, r.name),
        h('span', { class: 's' }, r.score),
        h('span', { class: 'r' }, r.record),
        h('span', { class: 'p' }, String(r.matchesCounted)),
      ),
    ),
  );
}

/**
 * @param {SurfaceContext} ctx
 * @param {import('../shared/model.js').MatchRecord} record
 * @param {SideLabel[]} labels
 */
function renderMatch(ctx, record, labels) {
  const { state } = ctx;
  const f = matchFrame(state, record, { live: ctx.live, labels, timing: ctx.season.pack, nowMs: ctx.now(), stoppedAt: ctx.stopped[record.match.matchKey] });
  showFrame('arena');
  showPanel(panels, 'match');
  setHead({ title: f.title, of: f.of, tag: f.tag, field: f.field });

  const [a, b] = f.halves;
  if (a) renderHalf(byId('half-a'), a.side, a.opts);
  if (b) renderHalf(byId('half-b'), b.side, b.opts);
  byId('stage').classList.toggle('final', f.final);

  const c = f.center;
  const center = byId('center');
  center.classList.toggle('stop', c.mode === 'stop');
  const phase = byId('phase');
  setMono(phase, c.mode === 'clock' || c.mode === 'review' ? c.phase : '', LONG_PHASE);
  phase.classList.toggle('quiet', c.quiet);
  setText(byId('center-label'), c.mode === 'final' ? c.label : '');
  const big = byId('big-word');
  if (c.mode === 'stop') {
    if (big.dataset.key !== 'stop') {
      big.dataset.key = 'stop';
      big.replaceChildren(icon('x'), ARENA_WORDS.stop);
    }
  } else {
    delete big.dataset.key;
    setText(big, c.mode === 'final' ? c.headline : '');
  }
  const clock = byId('clock');
  setText(clock, c.mode === 'final' ? '' : c.clock);
  clock.classList.toggle('quiet', c.quiet);
  setMono(byId('sub'), c.sub, LONG_SUB);
  setText(byId('line'), c.line);
  renderSteps(byId('steps'), c.steps ?? []);
  const order = /** @type {[string, string]} */ ([a?.side.id ?? '', b?.side.id ?? '']);
  if (document.documentElement.hasAttribute('data-reversed')) order.reverse();
  renderBreakdown(byId('breakdown'), c.breakdown, order);

  if (f.rail) renderRail(byId('rail'), f.rail);

  // A status card raised during a match takes the says-why row, so the stands still see it.
  const card = state.alerts.statusCard;
  if (card) {
    const kind = STATUS_CARD_LABELS[card.kind] ?? 'Announcement';
    renderSaysWhy(byId('says'), { what: card.message ? `${kind}: ${card.message}` : `${kind}.`, todo: returnLine(card, ctx.now(), wallClock), icon: 'bang' });
  }
  else renderSaysWhy(byId('says'), f.says);
  setFitText(byId('record-line'), f.rec, LONG_LINE);
  setRows({ rail: Boolean(f.rail), says: true });
}

/**
 * Standby with nothing to rotate: the event, the time now, the first match
 * card before play begins, and the says-why line. Name-only in the foot.
 * @param {SurfaceContext} ctx
 * @param {SideLabel[]} labels
 * @param {{ what: string, todo: string }} standby
 */
function renderStandby(ctx, labels, standby) {
  const f = standbyFrame(ctx.state, ctx.now(), { fieldId: ctx.params.get('field'), labels, game: ctx.season.pack?.gameName ?? '', standby });
  showFrame('idle');
  setText(byId('idle-field'), f.field);
  setFitText(byId('idle-event'), f.event, LONG_LINE);
  setText(byId('idle-game'), f.game);
  setText(byId('idle-wall'), clockTime(ctx.now()));
  const first = byId('first');
  first.classList.toggle('fs-hidden', !f.first);
  if (f.first) {
    setText(byId('first-word'), ARENA_WORDS.firstMatch);
    setText(byId('first-title'), f.first.title);
    setText(byId('first-starts'), !f.first.time ? '' : f.first.label === LATE ? ARENA_WORDS.scheduledFor : ARENA_WORDS.startsAt);
    setText(byId('first-time'), f.first.time);
    setText(byId('first-label'), withDay(f.first.label, f.first.day));
    const sides = byId('first-sides');
    const key = JSON.stringify(f.first.sides);
    if (sides.dataset.key !== key) {
      sides.dataset.key = key;
      sides.replaceChildren(...f.first.sides.map((s) => h('span', { class: 'first-side', 'data-side': s.id }, h('em', {}, s.label), s.teams.join(' '))));
    }
  }
  renderSaysWhy(byId('idle-says'), f.says);
}

startSurface({
  render,
  tick: render,
  emergency: byId('emergency'),
  standby: byId('standby'),
  reconnectStrip: byId('reconnect'),
});
