// @ts-check
/**
 * Audience display: the match on the field on two solid alliance halves with
 * the clock between them, up next, the posted result, the champion, and
 * between matches the rankings or the bracket in turn. With nothing to show
 * it stands by with the event name. Team numbers only, large.
 *
 * The software credit shows in the header unless the host turned it off on
 * the Displays page. Standby carries the name-only line instead.
 *
 * URL settings: `field=<id>` picks a field, `over=video` draws a running
 * match as a strip on a see-through page for a camera picture, `reversed=1`
 * swaps the sides, `credit=off` hides the software credit on this screen,
 * `motion=none` removes fades, `dwell=<seconds>` sets how long each panel
 * stays up, `hold=<seconds>` (up to 300) keeps a posted final score up longer
 * than the event set. A shorter time counts only in a simulation.
 *
 * What comes first is in one place: shared/screen-order.js.
 */

import { boardCredit, cardWord, ink, leftToRight, lineCells, outBox, renderAlarm, renderBar, renderHalves, renderHead, renderPlate, same, scoreText, sideName, teamNumber } from '../shared/board.js';
import { AGAIN, afterMatch, cardFrame, finalsLine } from '../shared/board-view.js';
import { bracketBoard } from '../shared/bracket-view.js';
import { bestView, crowdMs, crowdSet, crowdTurn, firstWords, stillWords, thanksCard } from '../shared/crowd.js';
import { renderBest, renderFirst, renderRoll, renderThanks } from '../shared/crowd-panels.js';
import { creditOn, h, setText, STARTUP_CREDIT, syncCredit } from '../shared/dom.js';
import { icon } from '../shared/icons.js';
import { RANK_PAGE, holdMs, idlePlan, pages, rankingsView, showReconnecting } from '../shared/model.js';
import { allianceRows, lastAnswerLine, playoffPanels } from '../shared/playoffs.js';
import { crowdOn, screenOrder } from '../shared/screen-order.js';
import { byId, startSurface } from '../shared/surface.js';
import { teller } from '../shared/teller.js';
import { Rotator, showPanel } from '../shared/views.js';
import { hideSelection, renderSelection } from './selection.js';
import { againFrame, asPostedPreview, beforeFirstMatch, breakFrame, comingUp, delayPart, firstMatchWords, leftText, matchFrame, nextFrame, stripFrame } from './frame.js';
import { renderBracket } from './bracket.js';

const PARAMS = new URLSearchParams(location.search);
/** Seconds each panel stays up; `dwell=<seconds>` in the URL changes it (5 to 60). */
const DWELL_MS = Math.min(Math.max(Number(PARAMS.get('dwell')) || 14, 5), 60) * 1000;
/** Over a camera picture: the match is a strip, and nothing else covers the picture. */
const OVER_VIDEO = PARAMS.get('over') === 'video';
document.documentElement.toggleAttribute('data-over-video', OVER_VIDEO);

/** A host's line longer than this steps down a size, so it stays on the screen. */
const LONG_LINE = 60;

const panels = {
  match: byId('match-view'),
  strip: byId('strip-view'),
  next: byId('next-view'),
  result: byId('result-view'),
  champion: byId('champion-view'),
  rankings: byId('rank-view'),
  roll: byId('roll-view'),
  thanks: byId('thanks-view'),
  best: byId('best-view'),
  first: byId('first-view'),
  fun: byId('fun-view'),
  alliances: byId('alliance-view'),
  bracket: byId('bracket-view'),
  card: byId('card-view'),
  pause: byId('pause-view'),
  idle: byId('idle-view'),
};
const rotator = new Rotator(DWELL_MS);
/** An item that stays longer than this has the next match under it. */
const STRIP_FROM_MS = 30_000;
/** How long each covered result stays in the strip, when there are more than one. */
const STRIP_MS = 5000;

/** @typedef {import('../shared/surface.js').SurfaceContext} SurfaceContext */
/** @typedef {import('../shared/model.js').SideLabel} SideLabel */
/** @typedef {import('../shared/icons.js').IconName} IconName */
/** @typedef {import('../shared/screen-order.js').StatusCard} StatusCard */

/**
 * Shows one panel on its background, with or without the header.
 * @param {keyof typeof panels} panel
 * @param {'field' | 'hall' | 'calm' | 'stop' | 'off' | 'rays-red' | 'rays-blue'} back
 * @param {{ title: string, round?: string, tag?: import('./frame.js').Tag | null, field?: string, fun?: boolean } | null} head
 * @param {string} event
 */
function show(panel, back, head, event) {
  byId('standby').classList.add('fs-hidden');
  byId('arena').classList.remove('fs-hidden');
  showPanel(panels, panel);
  setText(byId('page-note'), '');
  byId('back').dataset.back = back;
  byId('head').classList.toggle('fs-hidden', !head);
  byId('arena').toggleAttribute('data-fun', Boolean(head?.fun));
  if (head) renderHead({ title: byId('title'), round: byId('round'), tag: byId('tag'), event: byId('event') }, { ...head, event: [head.field, event].filter(Boolean).join(' \u00b7 ') });
}

/** Over a camera picture with no match being played: only the picture. The emergency plate still covers it. */
function showNothing() {
  byId('standby').classList.add('fs-hidden');
  byId('arena').classList.add('fs-hidden');
}

for (const el of document.querySelectorAll('.fun b span')) el.replaceWith(icon('star'));

const tell = teller((msg) => link.tell(msg));
/** The desk's small picture shows the panel that the real screen has up. It gets that from the page around it. @type {{ turn: string, from: number } | null} */
let follow = null;
if (PARAMS.get('preview') === '1')
  addEventListener('message', (e) => {
    if (e.origin === location.origin && e.source === parent && e.data?.t === 'follow') follow = e.data.follow;
  });
/** What was drawn last, in one word. */
let drawnNow = '';
/** Pages that a name at the foot may lie on. */
const FREE = new Set(['upNext', 'rankings', 'thanks', 'break', 'breakClock', 'idle', 'bracket', 'alliances', 'champion', 'card', 'bestOfDay', 'first', 'event', 'ceremony']);

/** @param {SurfaceContext} live */
function render(live) {
  const drawn = draw(live);
  drawnNow = drawn.what;
  tell(live.state.alerts.emergency ? { what: 'emergency' } : drawn);
}

/** @param {SurfaceContext} live @returns {{ what: string, item?: number, turn?: string, from?: number }} What it drew, in one word. */
function draw(live) {
  // The desk's after-post preview draws a committed match as posted; every real screen draws the state as it is.
  const ctx = { ...live, state: asPostedPreview(live.state, live.params) };
  const { state, season, params } = ctx;
  const labels = season.profile?.sides ?? [];
  const event = state.event?.name ?? '';
  const fieldId = params.get('field');
  const now = ctx.now();
  const credit = creditOn(state, params);
  syncCredit(byId('credit'), credit, boardCredit);
  const lost = showReconnecting(ctx);
  byId('arena').toggleAttribute('data-stale', lost);

  const order = screenOrder(state, now, { fieldId, posted: ctx.posted, holdMs: holdMs(params) });
  const { record, card } = order;
  // Results that something newer covers take turns in the strip.
  const strip = order.strips.length ? stripFrame(state, /** @type {import('../shared/model.js').MatchRecord} */ (order.strips[Math.floor(now / STRIP_MS) % order.strips.length]), labels) : null;
  if (order.kind !== 'selection' || OVER_VIDEO) hideSelection();
  const f = record && order.kind !== 'again' ? matchFrame(state, record, { live: ctx.live, labels, pack: /** @type {any} */ (season.pack), nowMs: now, stoppedAt: ctx.stopped[record.match.matchKey], lost }) : null;
  byId('arena').toggleAttribute('data-offline', f?.kind === 'board' && f.alarm === 'link');
  if (OVER_VIDEO && f?.kind !== 'board') {
    showNothing();
    return { what: 'camera' };
  }
  if (f?.kind === 'board') {
    renderBoard(f, card, strip, event, now, state);
    return { what: 'match' };
  }
  if (f?.kind === 'result') {
    show('result', 'field', f.head, event);
    renderResult(f.view, Boolean(f.head.fun));
    setText(byId('result-words'), f.sentence);
    renderStrip(byId('result-strip'), strip);
    renderNote(byId('result-note'), strip ? null : card, now, state);
    return { what: 'result' };
  }
  if (f?.kind === 'fun') {
    show('fun', 'field', f.head, event);
    renderFun(f);
    renderNote(byId('fun-note'), card, now, state);
    return { what: 'loaded' };
  }
  if (f) {
    show('next', 'field', f.head, event);
    renderNext(f);
    renderNote(byId('next-note'), card, now, state);
    return { what: 'loaded' };
  }
  if (record) {
    renderAgain(againFrame(state, record), event);
    return { what: 'again' };
  }
  // Roll call and alliance selection hold the screen with a page of their own.
  if (order.kind === 'selection' && renderSelection(ctx, credit, card ? noteWords(card, now, state) : '')) {
    byId('standby').classList.add('fs-hidden');
    byId('arena').classList.add('fs-hidden');
    return { what: 'selection' };
  }
  const note = () => renderNote(byId('page-note'), card, now, state);
  if (order.kind === 'ceremony') {
    show('first', 'hall', null, event);
    renderFirst(byId('first'), stillWords(state));
    note();
    return { what: 'ceremony' };
  }
  const pause = (/** @type {import('../shared/screen-order.js').PlannedBreak} */ b) => renderBreak(breakFrame(b, now, { next: comingUp(state, now, fieldId, labels), delay: card !== null }), card, event, now, state);
  const plan = idlePlan(state, fieldId);
  const hasNext = crowdOn(state, 'upNext') && plan.panels.includes('next');
  const upNext = () => {
    const f = nextFrame(state, now, { fieldId, labels });
    show('next', 'field', f.head, event);
    renderNext(f);
    renderNote(byId('next-note'), card, now, state);
  };
  const idle = () => {
    show('idle', 'calm', null, event);
    renderIdle(event || 'OpenArena', event ? (beforeFirstMatch(state) ? firstMatchWords(state, now, fieldId) : plan.standby.what) : [plan.standby.what, plan.standby.todo].filter(Boolean).join(' '), credit ? STARTUP_CREDIT : '');
    renderNote(byId('idle-note'), card, now, state);
  };
  /** The start of the pass that is on, where one follows the other. */
  const pass = (/** @type {number} */ from) => {
    const ms = crowdMs(state, 'rankings', 45);
    return from + Math.max(0, Math.floor((now - from) / ms)) * ms;
  };
  const roll = (/** @type {number} */ from, /** @type {import('./frame.js').Tag | null} */ tag = null) => {
    const { rows, word } = rankingsView(state) ?? { rows: [], word: 'RP' };
    const ms = crowdMs(state, 'rankings', 45);
    // Whatever stays longer than half a minute has the next match under it.
    const coming = ms > STRIP_FROM_MS ? comingUp(state, now, fieldId, labels) : null;
    show('roll', 'field', { title: 'RANKINGS', round: coming ? afterMatch(state) : '', tag }, event);
    byId('roll-foot').classList.toggle('fs-hidden', coming !== null);
    renderComing(byId('roll-next'), coming);
    setText(byId('roll-after'), afterMatch(state));
    setText(byId('roll-count'), `${rows.length} TEAMS`);
    renderNote(byId('roll-note'), card, now, state);
    renderRoll(byId('roll'), rows, { from, ms, now, jump: params.get('motion') === 'none', word });
  };
  const thanks = (/** @type {number} */ from, /** @type {string} */ id = '') => {
    show('thanks', 'field', { title: 'THANK YOU' }, event);
    renderThanks(byId('thanks'), thanksCard(state, from, id));
    renderNote(byId('thanks-note'), card, now, state);
  };
  const best = bestView(state, now);
  // A delay card stays in view under whatever the desk or the autopilot chose.
  const { item } = order;
  if (item) {
    if (item.id === 'rankings') roll(item.pin ? pass(item.from) : item.from);
    else if (item.id === 'thanks') thanks(item.from, item.card);
    else if (item.id === 'bestOfDay' && best) {
      show('best', 'field', { title: 'BEST OF THE DAY' }, event);
      renderBest(byId('best'), best);
      note();
    } else if (item.id === 'breakClock' && state.screens?.break) pause(state.screens.break);
    else if (hasNext) upNext();
    else idle();
    return { what: item.id, item: item.n };
  }
  if (order.kind === 'break' && order.break) {
    pause(order.break);
    return { what: 'break' };
  }
  if (order.kind === 'card' && state.alerts.statusCard) {
    renderCard(state.alerts.statusCard, comingUp(state, now, fieldId, labels), delayPart(state, now, fieldId), event, now, state);
    return { what: 'card' };
  }
  // The alliances hold the screen after a selection without a page of its own; once the bracket is out it takes the rankings' turn.
  const extra = playoffPanels(state);
  const champion = extra.includes('bracket') ? bracketBoard(state).champion : null;
  const bracket = () => {
    show('bracket', 'hall', { title: 'PLAYOFFS' }, event);
    renderBracket(byId('bracket'), bracketBoard(state));
  };
  const champions = (/** @type {NonNullable<typeof champion>} */ c) => {
    show('champion', c.side === 'red' ? 'rays-red' : 'rays-blue', null, event);
    renderChampion(byId('champ'), c, finalsLine(state));
  };
  const ranks = crowdOn(state, 'rankings') ? rankingsView(state) : null;
  const rankPages = ranks ? pages(ranks.rows, RANK_PAGE) : [];
  if (order.auto && !extra.includes('alliances')) {
    const { base, since } = order.auto;
    const at = state.screens?.crowd?.auto?.selectionAt ?? null;
    if (base === 'first') {
      show('first', 'hall', null, event);
      renderFirst(byId('first'), firstWords(state, now));
      note();
    } else if (base === 'rankings' && ranks) {
      roll(pass(since), at === null ? null : { word: at > now ? `SELECTION IN ${leftText(at - now)}` : 'SELECTION STARTS SOON', tone: 'late', icon: 'clock' });
    }
    else if (base === 'bracket' && extra.includes('bracket')) bracket();
    else if (base === 'champion' && champion) champions(champion);
    else if (base !== 'event' && hasNext) upNext();
    else {
      show('idle', 'calm', null, event);
      renderIdle(event || 'OpenArena', '', credit ? STARTUP_CREDIT : '');
      renderNote(byId('idle-note'), card, now, state);
    }
    return { what: base === 'breakClock' ? 'upNext' : base };
  }
  /** @type {string[]} */
  const list = [];
  if (extra.includes('alliances')) list.push('alliances');
  else if (!beforeFirstMatch(state) || extra.includes('bracket')) {
    if (champion) list.push('champion');
    if (hasNext) list.push('next');
    if (extra.includes('bracket')) list.push('bracket');
    // Once somebody turned them on they scroll. Before that they are the pages they always were.
    else if (ranks && crowdSet(state, 'rankings')) list.push('rankings');
    else rankPages.forEach((_, i) => list.push(`rank:${i}`));
  } else if (hasNext) list.push('idle', 'next');
  if (!extra.includes('alliances') && crowdOn(state, 'thanks') && state.screens?.crowd?.thanks.length) {
    // The slides rest, so something else has to be there.
    if (list.length === 0) list.push('idle');
    list.push('thanks');
  }
  const active = follow && rotator.follow(list, follow.turn, follow.from) ? follow.turn : rotator.current(list, now, { rankings: crowdTurn(state, 'rankings'), thanks: crowdTurn(state, 'thanks') }) ?? 'idle';

  if (active === 'next') upNext();
  else if (active === 'rankings') roll(rotator.since);
  else if (active === 'thanks') thanks(rotator.since);
  else if (active === 'alliances') {
    show('alliances', 'field', { title: 'ALLIANCE SELECTION', round: lastAnswerLine(state).replace(/\.$/, '').toUpperCase() }, event);
    renderAlliances(byId('alliances'), state);
  } else if (active === 'bracket') bracket();
  else if (active === 'champion' && champion) champions(champion);
  else if (active.startsWith('rank:')) {
    const page = Number(active.slice('rank:'.length));
    show('rankings', 'field', { title: 'RANKINGS' }, event);
    renderRanks(byId('rank-board'), rankPages[page] ?? [], ranks?.word ?? 'RP');
    setText(byId('rank-after'), afterMatch(state));
    setText(byId('rank-page'), rankPages.length > 1 ? `PAGE ${page + 1} OF ${rankPages.length}` : '');
  } else idle();
  return { what: active === 'next' ? 'upNext' : active.startsWith('rank:') ? 'rankings' : active, turn: active, from: rotator.since };
}

/** The name of the event, alone or with a line under it. @param {string} event @param {string} line @param {string} credit */
function renderIdle(event, line, credit) {
  const el = byId('idle');
  if (!same(el, [event, line, credit])) el.replaceChildren(h('b', { 'data-long': event.length > 34 }, event), ...(line ? [h('span', {}, line)] : []), ...(credit ? [h('small', {}, credit)] : []));
}

/**
 * The status card over the whole screen, with the next match under it.
 * @param {StatusCard} card
 * @param {import('./frame.js').LaterRow | null} next
 * @param {string} part QUALIFICATION or PLAYOFFS.
 * @param {string} event
 * @param {number} now
 * @param {import('../shared/model.js').PublicState} state
 */
function renderCard(card, next, part, event, now, state) {
  const c = cardFrame(card, now, state);
  show('card', 'field', { title: part, field: c.field }, event);
  const el = byId('card');
  el.toggleAttribute('data-again', false);
  if (!same(el, c)) {
    const line = c.message ? h('p', { 'data-long': c.message.length > LONG_LINE }, c.message) : null;
    el.replaceChildren(h('b', { 'data-long': c.kind.length > 9 }, icon('clock'), c.kind), ...(c.back ? [h('span', {}, c.back)] : []), ...(line ? [line] : []));
  }
  renderComing(byId('card-next'), next);
}

/** Between the parts of a strip. */
const DOT = '  \u00b7  ';

/** The status card in one line. @param {StatusCard} card @param {number} now @param {import('../shared/model.js').PublicState} state */
function noteWords(card, now, state) {
  const c = cardFrame(card, now, state);
  return [c.field, c.kind, c.message, c.back].filter(Boolean).join(DOT);
}

/** The status card as one gold line, beside a match or a result that keeps the screen. @param {HTMLElement} el @param {StatusCard | null} card @param {number} now @param {import('../shared/model.js').PublicState} state */
function renderNote(el, card, now, state) {
  const words = card ? noteWords(card, now, state) : '';
  setText(el, words);
  el.toggleAttribute('data-long', words.length > LONG_LINE);
}

/** A result that something newer covers, as a strip: its match and the two scores. @param {HTMLElement} el @param {import('./frame.js').StripFrame | null} f */
function renderStrip(el, f) {
  el.classList.toggle('fs-hidden', !f);
  if (!f || same(el, f)) return;
  el.replaceChildren(h('div', { class: 'who' }, f.field ? h('span', {}, f.field) : null, h('b', { class: 'n' }, f.code), h('small', {}, 'RESULT')), ...leftToRight(f.sides).map((s) => h('div', { class: 'sd', 'data-side': s.id }, h('span', {}, s.word), h('b', { class: 'n' }, ink(s.score)))));
}

/** A match that will be played again, for the time of a result. @param {import('./frame.js').AgainFrame} f @param {string} event */
function renderAgain(f, event) {
  show('card', 'field', f.head, event);
  const el = byId('card');
  el.toggleAttribute('data-again', true);
  if (!same(el, f.code)) el.replaceChildren(h('span', {}, f.code), h('b', {}, icon('redo'), 'WILL BE PLAYED AGAIN'));
  renderComing(byId('card-next'), null);
}

/**
 * The clock of a planned break, and the next match under it.
 * @param {import('./frame.js').BreakFrame} f
 * @param {StatusCard | null} card A delay card is a strip here, so the clock is never hidden.
 * @param {string} event
 * @param {number} now
 * @param {import('../shared/model.js').PublicState} state
 */
function renderBreak(f, card, event, now, state) {
  show('pause', 'field', { title: f.title }, event);
  const plate = byId('pause-plate');
  renderPlate(plate, { clock: f.clock, icon: 'clock', per: f.words, sec: '', dark: false, dead: false }, { w: 1100, h: 592, p: 62, bare: true, chars: 5 });
  // Room for the bar under the words.
  plate.style.setProperty('--dy', '-82');
  byId('pause-bar').style.width = `${(f.part * 100).toFixed(2)}%`;
  const c = card ? cardFrame(card, now, state) : null;
  renderComing(byId('pause-next'), f.next, c ? [c.field, c.kind, c.back].filter(Boolean).join(DOT) : '');
}

/**
 * A match being played, checked, or stopped.
 * @param {import('./frame.js').BoardFrame} f
 * @param {StatusCard | null} card A status card raised meanwhile: the stands still see it.
 * @param {import('./frame.js').StripFrame | null} strip A result that this match covers.
 * @param {string} event
 * @param {number} now
 * @param {import('../shared/model.js').PublicState} state
 */
function renderBoard(f, card, strip, event, now, state) {
  // The board makes room for the wide band of a stop, or for two lines under it.
  const small = f.alarm !== '' || (strip !== null && card !== null);
  const link = f.alarm === 'link';
  const playoff = f.sides.some((s) => s.alliance !== null);
  if (OVER_VIDEO) {
    show('strip', 'field', null, event);
    byId('arena').toggleAttribute('data-fun', Boolean(f.head.fun));
    // A match played again has a longer line: its short code, so the line ends before the clock.
    const again = f.head.round.endsWith(AGAIN);
    setText(byId('strip-title'), again ? f.code : f.head.title);
    setText(byId('strip-round'), again ? AGAIN : f.head.round);
    setText(byId('strip-tag'), f.head.tag?.word ?? '');
    renderHalves(byId('strip-halves'), f.sides, { outWord: 'OUT', stale: link });
    renderPlate(byId('strip-plate'), f.plate, { w: 400, h: 188, p: 26 });
    renderBar(byId('strip-bar'), f.bar, link);
    renderAlarm(byId('strip-alarm'), f.alarm);
    return;
  }
  show('match', link ? 'off' : f.alarm === 'stop' ? 'stop' : 'field', f.head, event);
  const big = byId('big');
  big.toggleAttribute('data-small', small);
  big.toggleAttribute('data-over-strip', strip !== null && !small);
  big.toggleAttribute('data-playoff', playoff);
  renderHalves(byId('halves'), f.sides, { outWord: 'SITS OUT', stale: link });
  renderPlate(byId('plate'), f.plate, small ? { w: 490, h: 300, p: 36 } : { w: 580, h: 370, p: 40 });
  renderAlarm(byId('alarm'), f.alarm);
  renderBar(byId('bar'), f.bar, link);
  const note = byId('note');
  note.toggleAttribute('data-high', f.alarm !== '');
  // Beside the band of a stop there is room for one line: the result goes first, for its short time.
  renderNote(note, f.alarm !== '' && strip ? null : card, now, state);
  const el = byId('match-strip');
  el.dataset.at = f.alarm !== '' ? 'high' : card ? 'over' : '';
  renderStrip(el, strip);
}

/** The title card of a fun match, or the thank you after it. @param {import('./frame.js').FunFrame} f */
function renderFun(f) {
  const el = byId('fun');
  const sides = leftToRight(f.sides);
  if (same(el, [f.thanks, sides])) return;
  el.className = f.thanks ? 'funthanks' : 'funtitle';
  if (f.thanks) return el.replaceChildren(h('h1', {}, 'THANK YOU'), h('div', {}, ...sides.map((s) => h('b', { 'data-side': s.id }, s.word))));
  // RED and BLUE take a line of their own, and both names have the size of the longer one.
  const lines = sides.map((s) => s.word.split(/ (?=(?:RED|BLUE)$)/));
  el.toggleAttribute('data-long', lines.flat().some((l) => l.length > 7));
  el.replaceChildren(
    ...sides.map((s, i) => h('section', { 'data-side': s.id, 'data-at': i ? 'right' : 'left', 'aria-label': s.word }, h('h2', {}, ...(lines[i] ?? []).map((l) => h('span', {}, l))), h('p', { class: 'n' }, ...s.teams.map((t) => teamNumber(t.number, null))))),
    h('div', { class: 'hex' }, h('i', {}, icon('star'))),
  );
}

/** @param {import('./frame.js').NextFrame} f */
function renderNext(f) {
  const el = byId('next');
  const order = leftToRight(f.sides);
  if (!same(el, [order, f.code, f.when])) {
    const plate = h('div', {});
    renderPlate(plate, { clock: f.code, icon: 'clock', per: f.when, sec: '', dark: false, dead: false }, { w: 520, h: 330, p: 42, gap: 0.09, bare: true });
    el.replaceChildren(
      ...order.map((side, i) => {
        const four = side.teams.length + (side.out ? 1 : 0) > 3;
        return h(
          'section',
          { class: 'half', 'data-side': side.id, 'data-at': i ? 'right' : 'left', 'aria-label': side.word },
          h('div', { class: 'hd' }, sideName(side)),
          h(
            'div',
            { class: 'ts n', 'data-four': four },
            ...side.teams.map((t, n) => h('div', { class: 't' }, side.hidden ? null : h('div', { class: 'pos', 'aria-label': `${side.word} ${n + 1}` }, String(n + 1)), teamNumber(t.number, t.card))),
            side.out ? h('div', { class: 't o' }, h('small', {}, 'SITS OUT'), h('span', {}, side.out)) : null,
          ),
        );
      }),
      plate,
    );
  }
  const later = byId('later');
  later.classList.toggle('fs-hidden', f.later.length === 0);
  if (same(later, [f.later, f.column, order.map((s) => s.id)])) return;
  later.replaceChildren(
    h('div', { class: 'r sides' }, h('span', {}), h('span', { class: 'st' }, f.column), ...order.map((s) => h('span', {}, s.word))),
    ...f.later.map((r) => h('div', { class: 'r' }, h('span', { 'data-long': r.code.length > 4 }, r.code), h('span', { class: 'w', 'data-long': r.time.length > 5 }, r.time), ...leftToRight(r.sides).map(lineBar))),
  );
}

/** A slanted bar with one side of a later match. @param {{ id: string, alliance: number | null, teams: string[], from: string }} side */
function lineBar(side) {
  return h('div', { class: 's', 'data-side': side.id }, ...lineCells(side));
}

/** The next match under a delay card or a break. With `delay` the words of a delay card take the place of its teams. @param {HTMLElement} el @param {import('./frame.js').LaterRow | null} row @param {string} [delay] */
function renderComing(el, row, delay = '') {
  el.classList.toggle('fs-hidden', !row && !delay);
  if ((!row && !delay) || same(el, [row, delay])) return;
  el.replaceChildren(...(row ? [h('small', {}, 'NEXT'), h('b', { class: 'n' }, row.code)] : [h('span', {})]), ...(delay || !row ? [h('div', { class: 'dl' }, icon('clock'), h('span', {}, delay))] : []), ...(delay || !row ? [] : leftToRight(row.sides).map((s) => h('div', { class: 's', 'data-side': s.id }, h('span', { class: 'sw' }, s.word), ...lineCells(s)))));
}

/** The posted result: the two blocks, the band over a tie, and the score cards. @param {import('../shared/board-view.js').ResultView} v @param {boolean} fun Its frame says who won, and the word WINNER is for a match that counts. */
function renderResult(v, fun) {
  const blocks = byId('blocks');
  const order = leftToRight(v.sides);
  if (same(blocks, [order, v.band, v.cards, v.rp, fun])) return;
  const tie = v.band !== null && !v.band.small;
  blocks.dataset.band = v.band ? (v.band.small ? 'broke' : 'tie') : '';
  blocks.replaceChildren(
    ...(v.band ? [h('div', { class: 'band' }, h('b', {}, v.band.word), v.band.note ? h('span', {}, v.band.icon ? icon(v.band.icon) : null, h('bdi', {}, ...scoreText(v.band.note))) : null)] : []),
    ...order.map((side, i) => {
      const ranked = side.teams.some((t) => t.rank !== null);
      const out = side.out ? outBox(side.out, 'SAT OUT') : null;
      const cells = side.teams.map((t) =>
        // A card from this match turns the whole place into a card, in words. A card from an earlier match stays a small mark.
        h('div', { 'data-given': (t.given && t.card) || undefined }, t.given && t.card ? cardWord(t.card) : null, teamNumber(t.number, t.given ? null : t.card), ranked || (!side.dq && side.dqTeams.includes(t.number)) ? h('small', {}, ...(side.dqTeams.includes(t.number) ? ['0 RP'] : t.rank === null ? [] : [h('span', {}, `#${t.rank}`), t.move ? moveMark(t.move) : null])) : null),
      );
      const row = h('div', { class: 'tm n', 'data-ranked': ranked, 'data-tall': v.sides.some((s) => s.teams.some((t) => t.given)), 'data-out': Boolean(out) }, ...(i && out ? [out] : []), ...cells, ...(!i && out ? [out] : []));
      const each = `repeat(${cells.length}, minmax(0, 1fr))`;
      row.style.gridTemplateColumns = !out ? each : i ? `auto ${each}` : `${each} auto`;
      return h(
        'section',
        { class: 'rb', 'data-side': side.id, 'data-at': i ? 'right' : 'left', 'data-won': side.won, 'data-dq': side.dq, 'aria-label': side.word },
        side.dq ? h('div', { class: 'dqb' }, 'DISQUALIFIED') : null,
        h('div', { class: 'hd' }, sideName(side), side.won && !tie && !fun ? h('span', { class: 'wt' }, side.verdict) : null),
        h('div', { class: 'mid' }, h('span', { class: 'n pts', 'data-wide': String(side.score ?? '').length > 3 }, side.score === null ? '' : ink(side.score))),
        row,
        side.go ? h('div', { class: 'go' }, side.go.icon ? icon(side.go.icon) : null, h('span', {}, side.go.word), side.go.what ? h('b', {}, ...scoreText(side.go.what)) : null) : null,
      );
    }),
  );
  const why = byId('why');
  // Red is always the first row of a card, also on a screen with the sides swapped, so the rows never change places.
  const sides = v.sides.map((s) => s.id);
  const box = (/** @type {string} */ id, /** @type {string | Node} */ value, off = false) => h('div', { class: 'nb', 'data-side': id, 'data-off': off }, value);
  why.style.gridTemplateColumns = v.rp ? `repeat(${v.cards.length}, minmax(0, 1fr)) minmax(0, ${1 + v.rp.goals.length * 0.8}fr)` : '';
  if (v.rp && v.cards.length === 4) why.style.gridTemplateColumns = 'repeat(4, calc(238 * var(--px))) minmax(0, 1fr)';
  // Beside the ranking points the cards are narrow, so their headings are small.
  const small = v.rp !== null && v.cards.length > 3;
  why.dataset.cards = String(v.cards.length + (v.rp ? 1 : 0));
  why.toggleAttribute('data-small', small);
  blocks.toggleAttribute('data-alone', !v.cards.length && !v.rp);
  why.replaceChildren(
    ...v.cards.map((c) => h('div', { class: 'part' }, h('div', { class: 'l' }, c.icon ? icon(c.icon) : null, h('span', {}, ...(small ? twoLines(c.label) : [c.label]))), ...sides.map((id) => box(id, c.values[id] ?? '0')))),
    ...(v.rp ? [rpPart(v.rp, sides, box)] : []),
  );
}

/** How many places a team moved up or down after this match. @param {number} move */
function moveMark(move) {
  return h('span', { class: 'mv', 'data-up': move > 0, 'aria-label': `${move > 0 ? 'up' : 'down'} ${Math.abs(move)}` }, icon('up'), String(Math.abs(move)));
}

/** A heading too long for a narrow card, in two lines of its own words, so its icon stays beside them. @param {string} label @returns {Array<string | Node>} */
function twoLines(label) {
  const cuts = [...label.matchAll(/ /g)].map((m) => m.index).sort((a, b) => Math.abs(a - label.length / 2) - Math.abs(b - label.length / 2));
  return label.length < 12 || cuts[0] === undefined ? [label] : [label.slice(0, cuts[0]), h('br', {}), label.slice(cuts[0] + 1)];
}

/**
 * The ranking points: what the match gave, a bar toward each bonus, and the total.
 * @param {import('../shared/board-view.js').RpCard} rp
 * @param {string[]} sides
 * @param {(id: string, value: string | Node, off?: boolean) => HTMLElement} box
 */
function rpPart(rp, sides, box) {
  const el = h('div', { class: 'part rp' }, h('div', { class: 'h' }, rp.first), ...rp.goals.map((g) => h('div', { class: 'h', 'data-goal': true, 'data-long': g.label.length > 9 }, `${g.need} ${g.label}`)), h('div', { class: 'h' }, 'RP'));
  // Without goals the two end columns share the card: repeat(0, ...) is not valid CSS.
  el.style.gridTemplateColumns = rp.goals.length ? `${GOAL_ENDS} repeat(${rp.goals.length}, minmax(0, 1fr)) ${GOAL_ENDS}` : 'repeat(2, minmax(0, 1fr))';
  for (const id of sides) {
    const s = rp.sides[id];
    if (!s) continue;
    const bars = s.bars.map((b) => {
      const fill = h('i', {});
      fill.style.width = `${(b.part * 100).toFixed(1)}%`;
      return h('div', { class: 'pg', 'data-side': id, 'data-got': b.got }, h('div', { class: 'have' }, String(b.have), b.got ? icon('check') : null), h('div', { class: 'meter' }, fill));
    });
    el.append(box(id, icon(s.first ? 'check' : 'dash'), !s.first), ...bars, box(id, String(s.total)));
  }
  return el;
}
/** The width of the first and the last column of the ranking point card. */
const GOAL_ENDS = 'calc(80 * var(--px))';

/** @param {HTMLElement} el @param {NonNullable<import('../shared/bracket-view.js').BracketBoard['champion']>} champion @param {ReturnType<typeof finalsLine>} finals */
function renderChampion(el, champion, finals) {
  if (same(el, [champion, finals])) return;
  el.replaceChildren(
    h('div', { class: 'cup' }, icon('cup')),
    h('h1', {}, 'CHAMPIONS'),
    h('div', { class: 'who n', 'data-count': String(champion.teams.length) }, h('div', { class: 'a' }, h('small', { class: 'lab' }, 'ALLIANCE'), ink(champion.alliance)), ...champion.teams.map((t) => h('span', { class: 't' }, t))),
    ...(finals ? [h('div', { class: 'sub' }, h('span', {}, finals.word), h('b', {}, ...scoreText(finals.score)))] : []),
  );
}

/** @param {HTMLElement} el @param {Array<{ rank: number, team: string, score: string, record: string }>} rows @param {string} word The heading of the score. */
function renderRanks(el, rows, word) {
  if (same(el, [rows, word])) return;
  el.replaceChildren(
    h('div', { class: 'rank-row h' }, ...['RANK', 'TEAM', word, 'W-L-T'].map((t) => h('span', {}, t))),
    ...rows.map((r) => h('div', { class: 'rank-row' }, h('span', { class: 'rk' }, String(r.rank)), h('span', {}, r.team), h('span', {}, r.score), h('span', {}, r.record))),
  );
}

/** The alliances: the captain and each pick, and gold for the alliance that is choosing. @param {HTMLElement} el @param {import('../shared/model.js').PublicState} state */
function renderAlliances(el, state) {
  const view = allianceRows(state);
  const choosing = state.playoffs?.selection?.onClock?.alliance ?? null;
  if (same(el, [view, choosing])) return;
  el.style.setProperty('--picks', String(view.columns.length));
  el.style.setProperty('--rows', String(Math.max(4, view.rows.length)));
  el.replaceChildren(
    h('div', { class: 'r hd' }, h('div', {}), ...view.columns.map((c) => h('div', {}, c.toUpperCase()))),
    ...view.rows.map((r) => {
      const open = r.alliance === choosing ? r.cells.findIndex((c) => !c.number) : -1;
      return h('div', { class: 'r', 'data-now': r.alliance === choosing }, h('div', { class: 'a' }, String(r.alliance)), ...r.cells.map((c, i) => h('div', { class: c.number ? 't' : 'e', 'data-pick': i === open }, c.number || (i === open ? 'PICKING' : ''))));
    }),
  );
}

const link = startSurface({
  render,
  tick: render,
  named: () => FREE.has(drawnNow),
  emergency: byId('emergency'),
  standby: byId('standby'),
  reconnectStrip: byId('reconnect'),
  lastUpdated: ({ state, params, now, posted }) => !['match', 'result'].includes(screenOrder(state, now(), { fieldId: params.get('field'), posted, holdMs: holdMs(params) }).kind),
});
