// @ts-check
/**
 * Pit display: everything on one page for people walking past at 2 to 4
 * meters. A now strip (the match on the field with its score and clock, or
 * the last result between matches, and the match on deck), then the
 * rankings beside the schedule at the pit's dense tier. Every start time
 * says whether it is an estimate from the pace of play or the published time.
 * Team numbers and team names only, plus pits while the host has the pit list on.
 *
 * More teams than fit turn the rankings by page. After each page of them comes
 * a page of the pit list, in larger type; nothing else rotates.
 *
 * The software credit shows in the footer and on the standby plate unless
 * the host turned it off on the Displays page.
 *
 * URL settings: `credit=off` hides the software credit on this screen, `motion=none`
 * removes fades, `dwell=<seconds>` sets how long each page of rankings or pits stays up.
 */

import { creditOn, h, setFitText, setText, shortClock, syncCredit } from '../shared/dom.js';
import { showStandby } from '../shared/client.js';
import { PIT_LIST_ROWS, idlePlan } from '../shared/model.js';
import { PIT_WORDS, SAYS, allianceTag } from '../shared/says.js';
import { byId, startSurface } from '../shared/surface.js';
import { LONG_SHORT, Rotator } from '../shared/views.js';
import { deckCard, nowCard, pitListPages, pitTurns, rankingsNote, rankingsPages, scheduleView } from './pit-view.js';

/** Seconds each page of rankings or pits stays up; `dwell=<seconds>` in the URL changes it (5 to 60). */
const DWELL_MS = Math.min(Math.max(Number(new URLSearchParams(location.search).get('dwell')) || 14, 5), 60) * 1000;
/** A status card message longer than this takes two smaller lines. */
const LONG_LINE = 30;
/** Past this many letters the event's name, a card's line of words, and the foot line step down a size. */
const LONG_TITLE = 32;
const LONG_WORDS = 41;
const LONG_FOOT = 48;
/** Past this many letters the pit list's heading, which names the area, steps down a size. */
const LONG_AREA = 26;
/** A screen on its side: pit.css sets larger type there, so the list never holds four teams on a row. */
const onSide = matchMedia('(max-aspect-ratio: 3/4)');
const rotator = new Rotator(DWELL_MS);

/** @param {import('../shared/surface.js').SurfaceContext} ctx */
function render(ctx) {
  const { state, season, params } = ctx;
  const labels = season.profile?.sides ?? [];
  const now = ctx.now();
  const credit = creditOn(state, params);
  syncCredit(byId('credit'), credit);

  const opts = { timing: season.pack, live: ctx.live, stopped: ctx.stopped, labels, clockText: shortClock };
  const first = nowCard(state, now, opts);
  const deck = deckCard(state, now, opts);
  const schedule = scheduleView(state, now, opts);
  const ranks = rankingsPages(state);
  // Before there is a schedule, as teams load in, the pit list has the whole width.
  const alone = schedule.rows.length === 0 && !ranks;
  const pits = pitListPages(state, alone && !onSide.matches);
  const listed = pits.pages.length > 0;

  if (first.kind === 'none' && !deck && schedule.rows.length === 0 && !ranks && !listed) {
    showStandby(byId('standby'), idlePlan(state).standby, credit);
    byId('venue').classList.add('fs-hidden');
    return;
  }
  byId('standby').classList.add('fs-hidden');
  byId('venue').classList.remove('fs-hidden');

  setFitText(byId('title'), state.event?.name ?? '', LONG_TITLE);
  setText(byId('head-note'), schedule.timesNote);
  setText(byId('wall'), shortClock(now));

  renderNowCard(byId('now-card'), first);
  const deckEl = byId('deck-card');
  deckEl.classList.toggle('fs-hidden', !deck);
  byId('now-strip').toggleAttribute('data-single', !deck);
  if (deck) renderDeckCard(deckEl, deck);

  // A page of rankings, then a page of the pit list, so nobody waits through every page of the other.
  const turn = rotator.current(pitTurns(ranks?.pages.length ?? 0, pits.pages.length), now) ?? '0 0';
  const onPits = turn.startsWith('pits ');
  byId('venue').toggleAttribute('data-list', listed);
  byId('sched-col').classList.toggle('fs-hidden', listed && alone);
  byId('pit-table').classList.toggle('fs-hidden', !onPits);
  byId('pit-missing').classList.toggle('fs-hidden', !onPits || !pits.missing);
  const page = onPits ? 0 : Number(turn.split(' ')[0]);
  const rankTable = /** @type {HTMLTableElement} */ (byId('rank-table'));
  rankTable.classList.toggle('fs-hidden', !ranks || onPits);
  byId('rank-empty').classList.toggle('fs-hidden', Boolean(ranks) || onPits);
  const at = onPits ? Number(turn.split(' ')[1]) : -1;
  const pitPage = pits.pages[at];
  setFitText(byId('rank-title'), pitPage ? [PIT_WORDS.pits, pitPage.area].filter(Boolean).join(' \u00b7 ') : 'Rankings', LONG_AREA);
  if (pitPage) {
    setText(byId('rank-note'), rankingsNote('', at, pits.pages.length));
    renderPits(/** @type {HTMLTableElement} */ (byId('pit-table')), pitPage.teams, pits);
    setText(byId('pit-missing'), PIT_WORDS.notListed);
  } else if (ranks) {
    setText(byId('rank-note'), rankingsNote(ranks.asOf, page, ranks.pages.length));
    renderRanks(rankTable, ranks.pages[page] ?? []);
  } else {
    setText(byId('rank-note'), '');
    setText(byId('rank-empty'), SAYS.noRankings.what);
  }

  setText(byId('sched-note'), schedule.note);
  renderSchedule(/** @type {HTMLTableElement} */ (byId('sched-table')), schedule);
  setFitText(byId('record-line'), ranks?.label ?? '', LONG_FOOT);
}

/** True when `el` already shows `input`; else remembers it. @param {HTMLElement} el @param {unknown} input */
function same(el, input) {
  const key = JSON.stringify(input);
  if (el.dataset.key === key) return true;
  el.dataset.key = key;
  return false;
}

/** A card's line of words. @param {string} label */
const wordsLine = (label) => h('span', { class: 'nl', 'data-long': label.length > LONG_WORDS }, label);

/** A match's short name: "M13 replay" takes two small lines. @param {string} short */
const shortName = (short) => h('span', { class: 'qt', 'data-long': short.length > LONG_SHORT }, short);

/**
 * The first card: its line of words, then the match, the mini score with a
 * bar and the word on each side, and the clock or time at the right.
 * @param {HTMLElement} el
 * @param {import('./pit-view.js').NowCard} card
 */
function renderNowCard(el, card) {
  if (same(el, card)) return;
  el.dataset.kind = card.kind;
  const sides = card.sides;
  const mini = sides
    ? h(
        'span',
        { class: 'mini-score' },
        ...sides.flatMap((s, i) => {
          // The full label ("Red, alliance 1") is the side's name for a reader. In the playoffs the bar carries the
          // alliance number: the strip has no room for a tag beside the word once scores reach three digits.
          const word = h('span', { class: 'lbl ink', 'aria-label': s.label }, s.word);
          const score = h('span', { class: 'v' }, String(s.score));
          const bar = h('span', { class: 'chipbar', 'data-side': s.id, 'data-alliance': s.alliance === null ? undefined : String(s.alliance) });
          // The first side reads bar, word, score; the second score, word, bar, so the bars sit on the outer edges.
          const parts = i === 0 ? [bar, word, score] : [score, word, bar];
          return i > 0 ? [h('span', { class: 'vsep' }), ...parts] : parts;
        }),
      )
    : null;
  const right = card.time || card.timeLabel ? h('span', { class: 'pt' }, card.time ? h('b', { class: 'mono' }, card.time) : null, card.timeLabel ? h('span', { class: 'lbl' }, card.timeLabel) : null) : null;
  el.replaceChildren(
    wordsLine(card.label),
    h('div', { class: 'nr' }, card.short ? shortName(card.short) : null, mini, card.line ? h('span', { class: 'nline', 'data-long': card.line.length > LONG_LINE }, card.line) : null, right),
  );
}

/** @param {HTMLElement} el @param {import('./pit-view.js').DeckCard} card */
function renderDeckCard(el, card) {
  if (same(el, card)) return;
  el.replaceChildren(
    wordsLine(card.label),
    h('div', { class: 'nr' }, shortName(card.short), card.time ? h('span', { class: 'pt' }, h('b', { class: 'mono' }, card.time), card.timeLabel ? h('span', { class: 'lbl' }, card.timeLabel) : null) : null),
  );
}

/**
 * One page of rankings: Rank, Team, Name, Score, W-L-T. The top three rank
 * cells carry the accent fill.
 * @param {HTMLTableElement} table
 * @param {Array<{ rank: number, team: string, name: string, score: string, record: string, top: boolean }>} rows
 */
function renderRanks(table, rows) {
  if (same(table, rows)) return;
  const cols = h('colgroup', {}, h('col', { class: 'c-rank' }), h('col', { class: 'c-team' }), h('col', {}), h('col', { class: 'c-score' }), h('col', { class: 'c-record' }));
  const head = h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Rank'), h('th', { scope: 'col' }, 'Team'), h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col', class: 'r' }, 'Score'), h('th', { scope: 'col', class: 'r' }, 'W-L-T')));
  const body = h(
    'tbody',
    {},
    ...rows.map((r) =>
      h(
        'tr',
        {},
        h('td', { class: 'm' }, h('span', { class: 'rkc', 'data-top': r.top }, String(r.rank))),
        h('td', { class: 'm' }, r.team),
        h('td', { class: 'dim', dir: 'auto' }, r.name),
        h('td', { class: 'm r' }, r.score),
        h('td', { class: 'r mono' }, r.record),
      ),
    ),
  );
  table.replaceChildren(cols, head, body);
}

/**
 * One page of the pit list: Team, the name when there is room, and Pit, for
 * each team in a row.
 * @param {HTMLTableElement} table
 * @param {Array<{ team: string, name: string, pit: string }>} teams
 * @param {{ names: boolean, across: number }} view
 */
function renderPits(table, teams, { names, across }) {
  if (same(table, [teams, names, across])) return;
  /** @type {Array<{ team: string, name: string, pit: string }[]>} */
  const stacks = Array.from({ length: across }, (_, i) => teams.slice(i * PIT_LIST_ROWS, (i + 1) * PIT_LIST_ROWS));
  const cols = h('colgroup', {}, ...stacks.flatMap(() => [h('col', { class: 'c-team' }), names ? h('col', {}) : null, h('col', { class: 'c-pit' })]));
  const head = h('thead', {}, h('tr', {}, ...stacks.flatMap(() => [h('th', { scope: 'col' }, 'Team'), names ? h('th', { scope: 'col' }, 'Name') : null, h('th', { scope: 'col', class: 'pit-no' }, 'Pit')])));
  const body = h(
    'tbody',
    {},
    ...(stacks[0] ?? []).map((_, row) =>
      h(
        'tr',
        {},
        ...stacks.flatMap((stack) => {
          const t = stack[row];
          return [h('td', { class: 'm' }, t?.team ?? ''), names ? h('td', { class: 'dim', dir: 'auto' }, t?.name ?? '') : null, h('td', { class: 'm pit-no' }, t?.pit ?? '')];
        }),
      ),
    ),
  );
  table.replaceChildren(cols, head, body);
}

/**
 * The schedule: Match, Starts, then each side's teams behind its bar. The
 * on-deck row carries the accent fill.
 * @param {HTMLTableElement} table
 * @param {ReturnType<typeof scheduleView>} view
 */
function renderSchedule(table, view) {
  if (same(table, view)) return;
  table.dataset.teams = String(view.teams);
  const cols = h('colgroup', {}, h('col', { class: 'c-match' }), h('col', { class: 'c-time' }), ...view.sides.map(() => h('col', {})));
  const head = h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Match'), h('th', { scope: 'col' }, 'Starts'), ...view.sides.map((s) => h('th', { scope: 'col' }, s.label))));
  const body = h(
    'tbody',
    {},
    ...view.rows.map((r) =>
      h(
        'tr',
        { 'data-here': r.here },
        h('td', { class: 'm', 'data-long': r.short.includes(' ') }, r.short.replace(' replay ', ' R').replace(' replay', ' R')),
        h('td', { class: 'm' }, r.time),
        ...view.sides.map((s) => {
          const side = r.sides.find((x) => x.id === s.id);
          const teams = side?.teams ?? [];
          // A playoff side carries its alliance in its bar: "A1", or the number alone where three teams leave no room.
          const alliance = side && side.alliance !== null ? side.alliance : null;
          return h(
            'td',
            {},
            h(
              'span',
              { class: 'sd', 'data-side': s.id, 'data-alliance': alliance === null ? undefined : allianceTag(alliance), 'data-alliance-n': alliance === null ? undefined : String(alliance) },
              ...teams.map((t) => h('span', { class: 'sn' }, t)),
            ),
          );
        }),
      ),
    ),
  );
  table.replaceChildren(cols, head, body);
}

startSurface({
  render,
  tick: render,
  emergency: byId('emergency'),
  standby: byId('standby'),
  reconnectStrip: byId('reconnect'),
});
