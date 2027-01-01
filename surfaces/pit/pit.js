// @ts-check
/**
 * Pit display, for people walking past at 2 to 4 meters: the match on the
 * field with its teams and clock (or the last result between matches), the
 * next matches, and the rankings by page, or the alliances in the playoffs.
 * Team numbers and team names only, plus pits while the host has the pit list on:
 * then the list takes the whole screen after each page of rankings.
 *
 * The software credit shows in the header and on the standby plate unless
 * the host turned it off on the Displays page.
 *
 * With the autopilot on, the core says which of its pages is up, so two pit screens turn together.
 *
 * URL settings: `credit=off` hides the software credit on this screen, `reversed=1`
 * swaps the sides, `dwell=<seconds>` sets how long each page of rankings or pits stays up.
 */

import { boardCredit, ink, leftToRight, lineCells, outBox, renderBar, renderHead, renderPlate, same, scoreText, sideName, teamNumber } from '../shared/board.js';
import { finalsLine } from '../shared/board-view.js';
import { bracketBoard } from '../shared/bracket-view.js';
import { bestView, crowdSet, crowdTurn, firstWords, showsMinutes, stillWords, teamPages, thanksCard } from '../shared/crowd.js';
import { renderBest, renderFirst, renderTeams, renderThanks } from '../shared/crowd-panels.js';
import { creditOn, h, setText, shortClock, syncCredit } from '../shared/dom.js';
import { showStandby } from '../shared/client.js';
import { icon } from '../shared/icons.js';
import { idlePlan, showReconnecting } from '../shared/model.js';
import { ceremonyOn, crowdOn } from '../shared/screen-order.js';
import { PIT_WORDS } from '../shared/says.js';
import { byId, startSurface } from '../shared/surface.js';
import { teller } from '../shared/teller.js';
import { Rotator } from '../shared/views.js';
import { PIT_LIST_COLUMNS, PIT_LIST_ROWS, lateTag, pitAlliances, noneLeft, pitFun, pitListPages, pitNext, pitStrip, pitTurns, rankingsPages } from './pit-view.js';

/** Seconds each page of rankings or pits stays up; `dwell=<seconds>` in the URL changes it (5 to 60). */
const DWELL_MS = Math.min(Math.max(Number(new URLSearchParams(location.search).get('dwell')) || 14, 5), 60) * 1000;
/** A status card message longer than this takes a smaller size. */
const LONG_LINE = 34;
/** A screen on its side: pit.css stacks the parts there, and the pit list has half the columns. */
const onSide = matchMedia('(max-aspect-ratio: 3/4)');
const rotator = new Rotator(DWELL_MS);

const tell = teller((msg) => link.tell(msg));

/** @param {import('../shared/surface.js').SurfaceContext} ctx */
function render(ctx) {
  const drawn = draw(ctx);
  tell({ what: ctx.state.alerts.emergency ? 'emergency' : drawn });
}

/** @param {import('../shared/surface.js').SurfaceContext} ctx @returns {string} What it drew, in one word. */
function draw(ctx) {
  const { state, season, params } = ctx;
  const labels = season.profile?.sides ?? [];
  const now = ctx.now();
  const credit = creditOn(state, params);

  const lost = showReconnecting(ctx);
  // What this screen shows may be old: it goes grey, and no longer says ON TIME.
  byId('venue').toggleAttribute('data-stale', lost);
  const opts = { timing: season.pack, stopped: ctx.stopped, labels, lost, clockText: shortClock };
  const strip = pitStrip(state, now, { ...opts, breaks: crowdSet(state, 'breakClock') && crowdOn(state, 'breakClock') });
  const next = pitNext(state, now, opts);
  const alliances = pitAlliances(state);
  const winner = next.rows.length ? null : bracketBoard(state).champion;
  const champion = winner && { ...winner, finals: finalsLine(state) };
  const ranks = alliances.length || !crowdOn(state, 'rankings') ? null : rankingsPages(state);
  const pits = pitListPages(state, onSide.matches ? PIT_LIST_ROWS * 2 * (PIT_LIST_COLUMNS / 2) : undefined);

  const nothing = strip.kind === 'none' && next.rows.length === 0 && !ranks && !alliances.length;
  // The pages of the crowd features take a turn of their own between the others.
  const teams = crowdOn(state, 'teamsNext') ? teamPages(state, now, labels) : [];
  const extra = [...(teams.length ? ['teams'] : []), ...(crowdOn(state, 'thanks') && state.screens?.crowd?.thanks.length ? ['thanks'] : [])];
  const side = state.screens?.crowd?.auto?.side;
  const best = crowdOn(state, 'bestOfDay') ? bestView(state, now) : null;
  const item = side?.item && now < side.item.until ? side.item : null;
  // A page of the core's own, or '' for the one with the next matches and the rankings.
  const picked = (/** @type {string} */ id) => (id === 'teamsNext' && teams.length ? 'teams' : id === 'thanks' && extra.includes('thanks') ? 'thanks' : id === 'bestOfDay' && best ? 'best' : id === 'first' ? 'first' : '');
  const still = ctx.lobby() && ceremonyOn(state);
  const chosen = still ? 'still' : side ? picked(item?.id ?? side.base) : null;
  const from = item?.from ?? side?.since ?? 0;
  if (nothing && !pits.pages.length && !teams.length && !chosen) {
    showStandby(byId('standby'), idlePlan(state).standby, credit);
    byId('venue').classList.add('fs-hidden');
    return 'idle';
  }
  byId('standby').classList.add('fs-hidden');
  byId('venue').classList.remove('fs-hidden');

  // The pit list comes after each page of rankings, so nobody waits through every page of the other.
  const pagesNow = pitTurns(nothing ? 0 : (ranks?.pages.length ?? 1), pits.pages.length);
  // By the clock of the core, so every pit screen has the same page.
  const turn = chosen || (side ? pagesNow[Math.floor(now / DWELL_MS) % Math.max(1, pagesNow.length)] : rotator.current([...pagesNow, ...extra], now, { teams: crowdTurn(state, 'teamsNext', teams.length), thanks: crowdTurn(state, 'thanks') })) || '0 0';
  const since = chosen ? from : rotator.since;
  const list = turn.startsWith('pits ') ? pits.pages[Number(turn.split(' ')[1])] : undefined;
  const plain = turn === 'first' || turn === 'still';
  byId('back').dataset.back = list || plain ? 'hall' : 'field';
  byId('head').classList.toggle('fs-hidden', plain);
  const page = turn === 'teams' ? Math.min(teams.length - 1, Math.floor((now - since) / crowdTurn(state, 'teamsNext').ms) % (side ? teams.length : Infinity)) : Number(turn.split(' ')[0]);
  const own = extra.includes(turn) || turn === 'best' || plain ? turn : '';
  byId('best-view').classList.toggle('fs-hidden', own !== 'best');
  byId('first-view').classList.toggle('fs-hidden', !plain);
  byId('teams-view').classList.toggle('fs-hidden', own !== 'teams');
  byId('thanks-view').classList.toggle('fs-hidden', own !== 'thanks');
  byId('now-view').classList.toggle('fs-hidden', Boolean(list || own));
  byId('list-view').classList.toggle('fs-hidden', !list);
  // The long title of the teams page needs the room.
  syncCredit(byId('credit'), credit && own !== 'teams', boardCredit);
  renderHead({ title: byId('title'), round: byId('round'), tag: byId('tag'), event: byId('event') }, { title: own === 'teams' ? "EVERY TEAM'S NEXT MATCH" : own === 'best' ? 'BEST OF THE DAY' : own ? 'THANK YOU' : list ? 'PIT LIST' : 'PIT', round: own === 'teams' && teams.length > 1 ? `${page + 1} OF ${teams.length}` : list?.area.toUpperCase(), tag: list || (own && own !== 'teams') || lost ? null : lateTag(next.late, Boolean(state.alerts.statusCard), showsMinutes(state)), event: state.event?.name });
  setText(byId('wall'), shortClock(now));

  if (own === 'teams') {
    renderTeams(byId('teams'), teams[page] ?? [], onSide.matches ? 2 : 4);
    return 'teamsNext';
  }
  if (own === 'best' && best) {
    renderBest(byId('best'), best);
    return 'bestOfDay';
  }
  if (plain) {
    renderFirst(byId('first'), own === 'still' ? stillWords(state) : firstWords(state, now));
    return own === 'still' ? 'ceremony' : 'first';
  }
  if (own) {
    renderThanks(byId('thanks'), thanksCard(state, since));
    return 'thanks';
  }
  if (list) {
    renderList(byId('list'), list.teams);
    byId('missing').classList.toggle('fs-hidden', !pits.missing);
    setText(byId('missing'), PIT_WORDS.notListed);
    return 'pits';
  }
  renderStrip(byId('strip'), strip);
  const fun = pitFun(state, now, opts);
  byId('now-view').toggleAttribute('data-fun', Boolean(fun));
  byId('funnote').classList.toggle('fs-hidden', !fun);
  setText(byId('funnote'), fun);
  // A feature that is off leaves its place to the other one. The alliances and the champions have no switch.
  byId('now-view').toggleAttribute('data-no-ranks', !alliances.length && !crowdOn(state, 'rankings'));
  // Until the bracket is out there is no match to list, so the alliances take the whole width.
  const picking = alliances.length > 0 && !state.playoffs?.bracket && !next.rows.length;
  byId('now-view').toggleAttribute('data-no-next', !champion && (picking || !crowdOn(state, 'upNext')));
  renderNext(byId('next'), next, labels, champion, noneLeft(state));
  if (alliances.length) renderAlliances(byId('ranks'), alliances);
  else renderRanks(byId('ranks'), ranks?.pages[page] ?? [], ranks?.word ?? 'RP', [ranks?.asOf ?? '', (ranks?.pages.length ?? 0) > 1 ? `${page + 1} OF ${ranks?.pages.length}` : '']);
  const live = strip.kind === 'field' ? strip : null;
  byId('bar').classList.toggle('fs-hidden', !live);
  if (live) renderBar(byId('bar'), live.bar, live.lost);
  return 'pit';
}

/** @param {HTMLElement} el @param {import('./pit-view.js').PitStrip} strip */
function renderStrip(el, strip) {
  el.dataset.kind = strip.kind;
  if (strip.kind === 'card') {
    if (same(el, strip)) return;
    el.replaceChildren(h('b', {}, icon('clock'), strip.word), ...(strip.message ? [h('p', { 'data-long': strip.message.length > LONG_LINE }, strip.message)] : []), ...(strip.back ? [h('span', {}, strip.back)] : []));
    return;
  }
  if (strip.kind === 'none') {
    if (!same(el, strip)) el.replaceChildren(h('b', {}, 'NO MATCH ON THE FIELD'));
    return;
  }
  const order = leftToRight(strip.sides);
  if (!same(el, [strip.kind, strip.small, strip.code, order])) {
    // The label of a card reaches over a score of three digits. Then both scores step down, so they stay level.
    const low = order.some((s) => s.given && (s.score ?? 0) > 99);
    el.replaceChildren(
      h('div', { class: 'm', 'data-long': strip.code.length > 3, 'data-word': strip.code.length > 5 }, h('small', {}, strip.small), ink(strip.code)),
      ...order.map((side, i) => {
        // A posted score takes the room of a team that sat out.
        const out = side.out && side.score === null ? outBox(side.out, 'SITS OUT') : null;
        const numbers = side.teams.map((t) => teamNumber(t.number, t.card));
        const score = side.score === null ? null : h('span', { class: 'n pts', 'data-long': side.score > 999 && (side.teams.length > 2 || side.given), 'data-low': low }, String(side.score));
        const words = h('div', { class: 'who' }, sideName(side), h('div', { class: 'tm n', 'data-count': String(numbers.length + (out ? 1 : 0)) }, ...(i && out ? [out] : []), ...numbers, ...(!i && out ? [out] : [])));
        return h('div', { class: 'h', 'data-side': side.id, 'data-at': i ? 'right' : 'left' }, ...(i && score ? [score, words] : [words, score]));
      }),
      h('div', { class: 'at' }),
    );
  }
  const plate = /** @type {HTMLElement | null} */ (el.lastElementChild);
  if (plate) renderPlate(plate, strip.plate, { ...(onSide.matches ? { w: 330, h: 116, p: 24 } : { w: 350, h: 178, p: 26 }), chars: / WINS$/.test(strip.plate.clock) ? 'BLUE WINS'.length : 0, bare: strip.plate.icon !== 'stop' && strip.plate.icon !== 'noscreen' });
}

/**
 * The next matches. On a late day the time is ABOUT, with the given one beside it. After the last match the champions stand here.
 * @param {HTMLElement} el
 * @param {ReturnType<typeof pitNext>} next
 * @param {import('../shared/model.js').SideLabel[]} labels
 * @param {{ alliance: number, teams: string[], finals: ReturnType<typeof finalsLine> } | null} champion
 * @param {string} none The words when no match is listed.
 */
function renderNext(el, { rows, about }, labels, champion, none) {
  if (same(el, [rows, about, labels, champion, none])) return;
  el.toggleAttribute('data-late', about);
  const heads = leftToRight(rows[0]?.sides.map((s) => s.id) ?? []);
  el.replaceChildren(
    h('div', { class: 'r sides' }, h('div', {}), h('div', { class: 'st' }, about ? 'ABOUT' : rows.some((r) => r.time) ? 'STARTS' : ''), about ? h('div', { class: 'gv' }, 'GIVEN') : null, ...heads.map((id) => h('div', { 'data-side': id }, (labels.find((l) => l.id === id)?.label ?? id).toUpperCase()))),
    ...rows.map((r) =>
      h(
        'div',
        { class: 'r', 'data-first': r.first },
        h('div', { class: 'm', 'data-four': r.code.length === 4, 'data-long': r.code.length > 4 }, r.code),
        h('div', { class: 'w', 'data-long': r.time.length > 5 }, r.first && !about ? h('small', {}, 'NEXT') : null, h('span', {}, r.time)),
        about ? h('div', { class: 'gv', 'data-long': r.given.length > 5 }, r.given) : null,
        ...leftToRight(r.sides).map((s) => h('div', { class: 'sd', 'data-side': s.id }, ...lineCells(s))),
      ),
    ),
    ...(rows.length
      ? []
      : champion
        ? [h('div', { class: 'none-left won' }, h('b', {}, icon('cup'), 'CHAMPIONS'), h('div', { class: 'n' }, h('span', { class: 'an' }, String(champion.alliance)), ...champion.teams.map((t) => h('span', {}, t))), champion.finals ? h('small', {}, ...scoreText(`${champion.finals.word} ${champion.finals.score}`)) : null)]
        : [h('p', { class: 'none-left' }, none)]),
  );
}

/** @param {HTMLElement} el @param {Array<{ rank: number, team: string, score: string }>} rows @param {string} word The heading of the score. @param {string[]} notes */
function renderRanks(el, rows, word, notes) {
  if (same(el, [rows, word, notes])) return;
  el.removeAttribute('data-alliances');
  el.replaceChildren(
    h('div', { class: 'r hd' }, h('span', {}, 'RANK'), h('span', {}, 'TEAM'), h('span', {}, word)),
    ...rows.map((r) => h('div', { class: 'r' }, h('span', { class: 'k' }, String(r.rank)), h('span', {}, r.team), h('span', { class: 'p' }, r.score))),
    ...(rows.length ? [h('div', { class: 'foot' }, ...notes.map((n) => h('span', {}, n)))] : [h('p', { class: 'none-left' }, 'NO RANKINGS YET')]),
  );
}

/** @param {HTMLElement} el @param {ReturnType<typeof pitAlliances>} rows */
function renderAlliances(el, rows) {
  if (same(el, rows)) return;
  el.toggleAttribute('data-alliances', true);
  el.replaceChildren(
    h('div', { class: 'r hd' }, h('span', {}, 'ALLIANCES')),
    ...rows.map((r) => h('div', { class: 'r', 'data-out': r.out }, h('span', { class: 'k' }, String(r.alliance)), h('span', { class: 'ts', 'data-count': String(r.teams.length) }, ...r.teams.map((t) => h('span', {}, t)), r.out ? h('b', {}, 'OUT') : null))),
  );
}

/** @param {HTMLElement} el @param {Array<{ team: string, name: string, pit: string }>} teams */
function renderList(el, teams) {
  const rows = onSide.matches ? PIT_LIST_ROWS * 2 : PIT_LIST_ROWS;
  const columns = Math.max(onSide.matches ? 2 : 3, Math.ceil(teams.length / rows));
  if (same(el, [teams, rows, columns])) return;
  // With three columns or fewer there is room for the names, and the word PIT stands over the place.
  const named = columns <= (onSide.matches ? 2 : 3);
  // A long pit label needs the room of the word PIT.
  const word = teams.some((t) => t.pit.length > 4) ? '' : 'PIT';
  el.style.setProperty('--columns', String(columns));
  el.style.setProperty('--rows', String(rows));
  el.replaceChildren(
    ...Array.from({ length: columns }, (_, c) =>
      h('div', {}, ...teams.slice(c * rows, (c + 1) * rows).map((t, _, all) => h('p', { 'data-tight': !named && all.some((x) => x.pit.length > 4) }, h('b', { class: 'n' }, t.team), h('small', { class: named ? 'nm' : '', dir: 'auto' }, named ? t.name : word), h('strong', { class: 'n', 'data-long': t.pit.length > 3, 'data-wrap': t.pit.length > 5 }, named ? h('em', {}, 'PIT') : null, h('span', {}, t.pit))))),
    ),
  );
}

const link = startSurface({
  render,
  tick: render,
  named: () => true,
  emergency: byId('emergency'),
  standby: byId('standby'),
  reconnectStrip: byId('reconnect'),
  lastUpdated: () => true,
});
