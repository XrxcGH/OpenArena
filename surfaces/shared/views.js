// @ts-check
/**
 * Pieces the venue surfaces share: alliance plates, the rankings board, and
 * the panel rotation for screens nobody operates; and the arena frame's
 * pieces (halves, the period rail, the says-why row, review steps, the
 * center breakdown, the up-next ticker, and queue rows). Text always goes in
 * as text.
 */

import { h, wallClock } from './dom.js';
import { icon } from './icons.js';
import { halfWord } from './model.js';
import { ARENA_WORDS } from './says.js';

/**
 * Fills an alliance plate: the side word, its teams, and the score when there
 * is one. The plate's outer bar and the word carry the side; color is never
 * the only cue.
 * @param {HTMLElement} el
 * @param {import('./model.js').SideView} side
 * @param {{ showScore: boolean }} options
 */
export function renderPlate(el, side, options) {
  el.dataset.side = side.id;
  el.dataset.word = side.word;
  // Three teams a side (FRC) lay each team on one line, so the plate fits.
  el.dataset.teams = String(side.teams.length);
  const key = JSON.stringify([side, options.showScore]);
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  const head = h('div', { class: 'side-head' }, h('span', { class: 'side-word' }, side.label), h('span', { class: 'verdict' }, side.word));
  const teams = side.teams.map((t) =>
    h('div', { class: 'team' }, h('span', { class: 'team-number' }, t.number), t.name ? h('span', { class: 'team-name' }, t.name) : null, t.surrogate ? h('span', { class: 'team-sub' }, 'Surrogate') : null),
  );
  const score = options.showScore && side.score !== null ? h('div', { class: 'score-row' }, h('span', { class: 'score' }, String(side.score))) : null;
  el.replaceChildren(head, ...teams, ...(score ? [score] : []));
}

/**
 * Fills a rankings table with one page of rows. A row from rankingsView
 * carries `top` (rank cell data-top) and `played` (row data-played).
 * @param {HTMLTableElement} table
 * @param {Array<{ rank: number, team: string, name: string, score: string, record: string, matchesCounted: number, top?: boolean, played?: boolean }>} rows
 */
export function renderRankTable(table, rows) {
  const key = JSON.stringify(rows);
  if (table.dataset.key === key) return;
  table.dataset.key = key;
  const cols = h('colgroup', {}, h('col', { class: 'c-rank' }), h('col', { class: 'c-team' }), h('col', { class: 'c-name' }), h('col', { class: 'c-score' }), h('col', { class: 'c-record' }), h('col', { class: 'c-played' }));
  const head = h(
    'thead',
    {},
    h('tr', {}, h('th', { class: 'num', scope: 'col' }, 'Rank'), h('th', { class: 'num', scope: 'col' }, 'Team'), h('th', { scope: 'col' }, 'Name'), h('th', { class: 'num', scope: 'col' }, 'Score'), h('th', { class: 'num', scope: 'col' }, 'W-L-T'), h('th', { class: 'num', scope: 'col' }, 'Played')),
  );
  const body = h(
    'tbody',
    {},
    ...rows.map((r) =>
      h('tr', { 'data-played': Boolean(r.played) }, h('td', { class: 'num', 'data-top': Boolean(r.top) }, String(r.rank)), h('td', { class: 'num' }, r.team), h('td', { class: 'name' }, r.name), h('td', { class: 'num' }, r.score), h('td', { class: 'num' }, r.record), h('td', { class: 'num' }, String(r.matchesCounted))),
    ),
  );
  table.replaceChildren(cols, head, body);
}

/**
 * Turns through a list of panels, one every `dwellMs`. The list can change
 * between turns; the rotation keeps its place when it can.
 */
export class Rotator {
  /** @param {number} dwellMs */
  constructor(dwellMs) {
    this.dwellMs = dwellMs;
    /** @type {string[]} */
    this.list = [];
    this.index = 0;
    this.since = 0;
  }

  /**
   * The panel to show now.
   * @param {string[]} list
   * @param {number} nowMs
   */
  current(list, nowMs) {
    if (list.length === 0) {
      this.list = [];
      return null;
    }
    const was = this.list[this.index];
    if (list.join('|') !== this.list.join('|')) {
      const keep = was ? list.indexOf(was) : -1;
      this.list = list;
      this.index = keep >= 0 ? keep : 0;
      if (keep < 0) this.since = nowMs;
    }
    if (nowMs - this.since >= this.dwellMs) {
      this.index = (this.index + 1) % this.list.length;
      this.since = nowMs;
    }
    return this.list[this.index] ?? null;
  }
}

/**
 * Shows one panel and hides the rest.
 * @param {Record<string, HTMLElement>} panels
 * @param {string | null} active
 */
export function showPanel(panels, active) {
  for (const [id, el] of Object.entries(panels)) el.toggleAttribute('data-active', id === active);
}

// ---------------------------------------------------------------------------
// The arena frame (surface.css, scoped to .arena). Each renderer redraws only
// when its input changed, so a 4 Hz tick does not churn the page.
// ---------------------------------------------------------------------------

/** @typedef {import('./icons.js').IconName} IconName */

/** True when `el` already shows `input`; else remembers it. @param {HTMLElement} el @param {unknown} input */
function same(el, input) {
  const key = JSON.stringify(input);
  if (el.dataset.key === key) return true;
  el.dataset.key = key;
  return false;
}

/**
 * A tag: a word in a pill, with its icon. Tones: `out`, `inv` (on a wash),
 * `fill`, and `stop`.
 * @param {{ word: string, icon: IconName | null, tone: 'out' | 'inv' | 'fill' | 'stop' }} tag
 */
export function tagEl(tag) {
  return h('span', { class: `tag ${tag.tone}` }, tag.icon ? icon(tag.icon) : null, tag.word);
}

/**
 * Fills a status tag slot (the header's right side), or empties it.
 * @param {HTMLElement} el
 * @param {{ word: string, icon: IconName | null, tone: 'out' | 'inv' | 'fill' | 'stop' } | null} tag
 */
export function renderTag(el, tag) {
  if (same(el, tag)) return;
  el.replaceChildren(...(tag ? [tagEl(tag)] : []));
}

/**
 * Fills an alliance half (`<section class="half">`): the side word and its
 * pill, the score, and each team with its position chip (Red 1, Red 2).
 * The wash, the plain plate, and the 24 px bar come from the data attributes.
 * @param {HTMLElement} el
 * @param {import('./model.js').SideView} side
 * @param {{ score?: boolean, plain?: boolean, teamsOnly?: boolean, quiet?: boolean, pill?: { word: string, icon: IconName } | null, tag?: string }} [opts]
 *   `score` shows the score; `plain` draws the plate color instead of the wash; `teamsOnly` sets the teams at title size;
 *   `quiet` mutes the score; `pill` is sidePill(side); `tag` is a plain outline tag such as Unofficial.
 */
export function renderHalf(el, side, opts = {}) {
  el.dataset.side = side.id;
  el.dataset.teams = String(side.teams.length);
  const word = halfWord(side);
  if (word) el.dataset.word = word;
  else delete el.dataset.word;
  el.toggleAttribute('data-plain', Boolean(opts.plain));
  el.toggleAttribute('data-quiet', Boolean(opts.quiet));
  el.classList.add('half');
  el.classList.toggle('teams-only', Boolean(opts.teamsOnly));
  el.setAttribute('aria-label', side.label);
  if (same(el, [side, opts])) return;
  const pill = opts.pill ? h('span', { class: 'tag inv' }, icon(opts.pill.icon), opts.pill.word) : opts.tag ? h('span', { class: 'tag out' }, opts.tag) : null;
  // A playoff side's label names its alliance: "Red, alliance 1".
  const [sideWord = side.label, alliance] = side.label.split(', ');
  const top = h('div', { class: 'half-top' }, h('div', {}, h('span', { class: 'side-word' }, sideWord), alliance ? h('span', { class: 'side-alliance' }, alliance) : null), pill);
  const score = opts.score && side.score !== null ? h('div', { class: 'score', 'data-wide': String(side.score).length > 3 }, String(side.score)) : null;
  const teams = h(
    'div',
    { class: 'teams' },
    ...side.teams.flatMap((t, i) => [
      h('span', { class: 'st', 'aria-label': `${sideWord} ${i + 1}` }, String(i + 1)),
      h('span', { class: 'tn' }, t.number),
      h('span', { class: 'nm' }, t.name, t.surrogate ? h('span', { class: 'sur' }, ' Surrogate') : null),
    ]),
  );
  el.replaceChildren(top, ...(score ? [score] : []), teams);
}

/**
 * Fills the period rail from railView: a segment per period, as wide as its
 * period, the period word over it with a check once it is done, the filled
 * track, and the playhead in the current segment.
 * @param {HTMLElement} el
 * @param {import('./model.js').RailView} rail
 */
export function renderRail(el, rail) {
  el.classList.add('rail');
  el.setAttribute('aria-hidden', 'true');
  el.toggleAttribute('data-stopped', rail.stopped);
  el.toggleAttribute('data-done', rail.done);
  // Fill moves every tick: redraw the segments only when the periods or their states change.
  const shape = rail.segments.map((s) => [s.id, s.label, s.flex, s.gap, s.state]);
  if (!same(el, shape)) {
    el.replaceChildren(
      ...rail.segments.map((s) => {
        const seg = h(
          'div',
          { class: 'seg', 'data-now': s.state === 'now', 'data-gap': s.gap },
          h('span', { class: 'seg-l' }, s.label ? h('b', {}, s.label) : null, s.label && s.state === 'done' ? icon('check') : null),
          h('div', { class: 'seg-t' }, h('div', { class: 'seg-f' }), s.state === 'now' ? h('i', { class: 'head-mark' }) : null),
        );
        seg.style.flexGrow = String(s.flex);
        return seg;
      }),
    );
  }
  rail.segments.forEach((s, i) => {
    const seg = /** @type {HTMLElement | undefined} */ (el.children[i]);
    const fill = /** @type {HTMLElement | null | undefined} */ (seg?.querySelector('.seg-f'));
    const mark = /** @type {HTMLElement | null | undefined} */ (seg?.querySelector('.head-mark'));
    const pct = `${(s.fill * 100).toFixed(2)}%`;
    if (fill && fill.style.width !== pct) fill.style.width = pct;
    if (mark && mark.style.left !== pct) mark.style.left = pct;
  });
}

/**
 * Fills the says-why row: the icon, the bold sentence, and the muted reason.
 * @param {HTMLElement} el
 * @param {{ what: string, todo: string, icon?: IconName }} says
 */
export function renderSaysWhy(el, says) {
  el.classList.add('sayswhy');
  if (same(el, says)) return;
  el.replaceChildren(...[says.icon ? icon(says.icon) : null, h('b', {}, says.what), says.todo ? h('span', {}, says.todo) : null].filter((x) => x !== null));
}

/**
 * Fills the review steps (an `<ol class="steps">`): a check when done, a
 * clock on the current step, the number otherwise.
 * @param {HTMLElement} el
 * @param {Array<{ label: string, state: 'done' | 'now' | 'next' }>} steps
 */
export function renderSteps(el, steps) {
  el.classList.add('steps');
  if (same(el, steps)) return;
  el.replaceChildren(
    ...steps.map((s, i) =>
      h('li', { 'data-done': s.state === 'done', 'data-now': s.state === 'now' }, h('span', { class: 'n' }, s.state === 'done' ? icon('check') : s.state === 'now' ? icon('clock') : String(i + 1)), s.label),
    ),
  );
}

/** A short match name longer than this ("M13 replay") takes two small lines. */
export const LONG_SHORT = 5;

/** A part name longer than this steps down a size and may take two lines, so it never pushes the points out. */
const LONG_PART = 11;

/**
 * Fills the center breakdown (`.bkc`): the left side's value, the part,
 * the right side's value, a row each. `order` is the sides left to right
 * (swap it on a reversed screen).
 * @param {HTMLElement} el
 * @param {import('./model.js').BreakdownView | null} view
 * @param {[string, string]} order
 */
export function renderBreakdown(el, view, order) {
  el.classList.add('bkc');
  el.hidden = !view;
  if (same(el, [view, order])) return;
  if (!view) {
    el.replaceChildren();
    return;
  }
  const long = view.rows.filter((r) => r.label.length > LONG_PART).length;
  el.setAttribute('style', `--short: ${Math.max(1, view.rows.length - long)}; --long: ${long}`);
  // Past seven rows the points step down a size with the rows.
  el.toggleAttribute('data-dense', view.rows.length > 7);
  el.replaceChildren(
    ...view.rows.flatMap((r) => [
      h('span', { class: `v l${r.total ? ' tot' : ''}` }, r.values[order[0]] ?? ''),
      h('span', { class: 'k', 'data-long': r.label.length > LONG_PART }, h('span', {}, r.label)),
      h('span', { class: `v r${r.total ? ' tot' : ''}` }, r.values[order[1]] ?? ''),
    ]),
  );
}

/** @param {import('./model.js').MatchRecord} record @param {string} side */
const teamsOf = (record, side) => record.match.sides.find((s) => s.id === side)?.teams.join(' ') ?? '';

/**
 * Fills the up-next ticker under the rankings: the Up next tag, then each
 * match with its time and both sides' team numbers behind their bars.
 * @param {HTMLElement} el
 * @param {Array<{ record: import('./model.js').MatchRecord, short: string, atMs: number | null }>} rows queueRows()
 * @param {(ms: number) => string} [timeText]
 */
export function renderTicker(el, rows, timeText = wallClock) {
  el.classList.add('ticker');
  const input = rows.map((r) => [r.short, r.atMs === null ? '' : timeText(r.atMs), teamsOf(r.record, 'red'), teamsOf(r.record, 'blue')]);
  if (same(el, input)) return;
  /** @type {HTMLElement[]} */
  const items = [];
  input.forEach(([short, time, red, blue], i) => {
    // The rule before a match rides with it, so a match that wraps out of sight takes its rule along.
    items.push(h('span', { class: 'it' }, i > 0 ? h('span', { class: 'sep' }) : null, h('span', { class: 'm' }, short ?? ''), time ? h('span', { class: 't' }, time) : null, h('span', { class: 'sd', 'data-side': 'red' }, red ?? ''), h('span', { class: 'sd', 'data-side': 'blue' }, blue ?? '')));
  });
  el.replaceChildren(h('span', { class: 'tag fill' }, ARENA_WORDS.upNext), ...items);
}

/**
 * One Up next queue row (`.qrow`): Red's teams behind the red bar, the word
 * (On deck, Then), the match, and its time, then Blue's teams.
 * @param {{ record: import('./model.js').MatchRecord, word: string, short: string, atMs: number | null }} row queueRows()
 * @param {import('./model.js').SideLabel[]} [labels]
 * @param {(ms: number) => string} [timeText]
 */
export function renderQueueRow(row, labels = [], timeText = wallClock) {
  const side = (/** @type {string} */ id) => {
    const s = row.record.match.sides.find((x) => x.id === id);
    const word = labels.find((l) => l.id === id)?.label ?? id.charAt(0).toUpperCase() + id.slice(1);
    const nums = (s?.teams ?? []).map((t) => h('span', { class: 'num' }, t));
    return id === 'red' ? h('div', { 'data-side': 'red', 'data-teams': String(nums.length) }, h('span', { class: 'sw' }, word), ...nums) : h('div', { 'data-side': id, 'data-teams': String(nums.length) }, ...nums, h('span', { class: 'sw' }, word));
  };
  return h(
    'div',
    { class: 'qrow' },
    side('red'),
    h('div', { class: 'qc' }, h('span', { class: 'lbl' }, row.word), h('span', { class: 'm', 'data-long': row.short.length > LONG_SHORT }, row.short), h('span', { class: 'tm' }, row.atMs === null ? '' : timeText(row.atMs))),
    side('blue'),
  );
}
