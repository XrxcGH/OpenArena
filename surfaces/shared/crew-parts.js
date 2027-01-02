// @ts-check
/**
 * The parts the scorer, referee, and head referee tablets share: the stage
 * that fits a drawing of 1180 by 820 to any tablet, buttons that ignore a tap
 * meant for the page before, the clock plate, the bars, robots with their
 * climb levels, fouls, and the question boxes.
 */

import { h } from './dom.js';
import { icon } from './crew-icons.js';
import { clockView, startMs } from './clock.js';
import { TWICE_MS, enters, holds, isTyping, openTaps as openShut, pressedAgo, questionClosed, repeats, shut, tapOk, touchGuard } from './guard.js';

/** @typedef {import('./crew-icons.js').CrewIcon} CrewIcon */
/** @typedef {Node | string | null | undefined | false} Kid */
/** @typedef {'red' | 'blue' | ''} Tone */
/** @typedef {'' | 'link' | 'stop'} Trouble no link, or a stopped match */

export const DRAWN = { width: 1180, height: 820 };
/** A page that follows a tap ignores taps this long: the finger was on its way to the page before. */
export const PAGE_MS = 1000;
let lastPress = { id: '', at: 0 };
/** Whether this press is a new one, and not the second half of a double tap. @param {string} id @param {number} [now] */
export function newPress(id, now = performance.now()) {
  if (lastPress.id === id && now - lastPress.at < TWICE_MS) return false;
  lastPress = { id, at: now };
  return true;
}
/** For tests. */
export const openTaps = () => {
  openShut();
  lastPress = { id: '', at: 0 };
};

/**
 * A button. No `act`: it cannot be pressed. `at` false: it always answers, for STOP.
 * @param {string} cls @param {(() => void) | null} act @param {...Kid} kids
 * @returns {HTMLButtonElement}
 */
export function btn(cls, act, ...kids) {
  const b = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', class: cls || undefined, disabled: !act }, ...kids));
  if (!act) b.disabled = true;
  else b.addEventListener('click', () => {
    if (tapOk(b)) act();
  });
  return b;
}

/** A button that enters something: it takes a tap at once after a question closed. @type {typeof btn} */
export const enterBtn = (cls, act, ...kids) => enters(btn(cls, act, ...kids));

/** The same button with a name for a screen reader. @param {string} label @param {HTMLButtonElement} b */
export function named(label, b) {
  b.setAttribute('aria-label', label);
  return b;
}

/**
 * Marks a button that keeps the keyboard when the page is drawn again. `id` says all that the button does, so on one page
 * no other button has it, and one that does something else has another. @param {string} id @param {HTMLButtonElement} b
 */
export function stays(id, b) {
  b.setAttribute('data-stays', id);
  return b;
}

/**
 * Marks a button that sends a decision, as READY does: for PAGE_MS after a question closed it takes no tap where that lay.
 * @param {HTMLButtonElement} b
 */
export function sends(b) {
  b.setAttribute('data-sends', '');
  return b;
}

export { h, icon };
/** @type {Array<() => void>} What changes by the clock alone, painted four times a second. */
let ticks = [];
/** Text that follows the clock. @param {() => string} text @param {string} [cls] */
export function live(text, cls) {
  const el = h('span', cls ? { class: cls } : {}, text());
  ticks.push(() => {
    const t = text();
    if (el.textContent !== t) el.textContent = t;
  });
  return el;
}

/**
 * The page: draws a view when something in it changed, never under a finger
 * or while somebody types, and scales it to the tablet.
 * @param {HTMLElement} app
 * @param {() => View} view
 *
 * @typedef {{ name: string, box?: string, key: unknown, cls: string, body: () => Kid[] }} View
 *   `name`: the page. `box`: the question box over it. Another one shuts taps for a moment.
 */
export function mountStage(app, view) {
  const el = h('div', { class: 'stage' });
  app.replaceChildren(el);
  let drawn = '';
  let name = '';
  let box = '';
  /** The button the keyboard was on when it was locked to send: it comes back there. @type {string | null | undefined} */
  let waits;
  /** Where the last question lay, and until when nothing is sent from there. @type {{ r: DOMRect, until: number } | null} */
  let closed = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let ready;
  /** A new page takes no taps for a moment, and looks so. @param {number} ms */
  const notYet = (ms) => {
    shut(ms);
    el.classList.add('soon');
    clearTimeout(ready);
    ready = setTimeout(() => el.classList.remove('soon'), ms);
  };
  const draw = () => {
    const v = view();
    const key = JSON.stringify([v.name, v.box, v.cls, v.key]);
    if (key !== drawn) {
      // The emptied box goes with its question; every other box keeps what is typed in it.
      const asks = (v.box ?? '') !== box;
      if (!asks && guard.busy()) return paint();
      const kept = scrolls(el);
      const could = el.querySelectorAll('button:not(:disabled)').length > 0;
      // The counter that the keyboard is on.
      const on = el.querySelector('[data-repeat]:focus-visible')?.getAttribute('data-repeat');
      // Any other button that says what it does, on the same page and in the same question. Never one behind a question.
      const top = () => el.querySelector('.dlg') ?? el;
      const stay = v.name === name && !asks ? top().querySelector('[data-stays]:focus-visible')?.getAttribute('data-stays') ?? (document.activeElement === document.body ? waits : null) : null;
      if (asks && box) {
        const r = el.querySelector('.dlg')?.getBoundingClientRect?.();
        questionClosed();
        closed = r ? { r, until: performance.now() + PAGE_MS } : null;
      }
      ticks = [];
      el.replaceChildren(h('main', { class: `tab c1 ${v.cls}` }, ...v.body()));
      restore(el, kept);
      if (closed && performance.now() < closed.until) {
        for (const b of /** @type {NodeListOf<HTMLElement>} */ (el.querySelectorAll('[data-sends]'))) {
          const r = b.getBoundingClientRect();
          if (r.left < closed.r.right && r.right > closed.r.left && r.top < closed.r.bottom && r.bottom > closed.r.top) holds(b, closed.until);
        }
      }
      if (on) /** @type {HTMLElement | null} */ (el.querySelector(`[data-repeat="${CSS.escape(on)}"]`))?.focus({ preventScroll: true });
      waits = null;
      if (!on && stay) {
        const same = /** @type {NodeListOf<HTMLButtonElement>} */ (top().querySelectorAll(`[data-stays="${CSS.escape(stay)}"]`));
        if (same.length === 1 && same[0]?.disabled) waits = stay;
        else if (same.length === 1) same[0]?.focus({ preventScroll: true });
      }
      drawn = key;
      if (v.name !== name) {
        // Nobody was on the way to a page with nothing to tap.
        if (name && pressedAgo() < PAGE_MS) notYet(PAGE_MS);
        else if (name && could) notYet(TWICE_MS);
      } else if ((v.box ?? '') !== box) shut(TWICE_MS, Boolean(v.box));
      name = v.name;
      box = v.box ?? '';
    }
    paint();
  };
  const paint = () => {
    for (const t of ticks) t();
  };
  const guard = touchGuard(el, document, () => draw());
  fitStage(el);
  const timer = setInterval(draw, 250);
  draw();
  return {
    draw,
    /** Draws at once, for a tap whose own button changes. */
    now() {
      drawn = '';
      draw();
    },
    stop() {
      clearInterval(timer);
    },
  };
}

/** Scales the stage: the drawing's width or height fits, and the rest of the screen is more room. @param {HTMLElement} el */
function fitStage(el) {
  if (typeof window === 'undefined' || !window.innerWidth) return;
  const fit = () => {
    const band = document.getElementById('emergency');
    const top = band && !band.classList.contains('fs-hidden') ? band.offsetHeight : 0;
    // EMERGENCY has its own strip under the page (call-desk.js).
    const call = document.getElementById('call-strip');
    const height = window.innerHeight - top - (call && !call.classList.contains('fs-hidden') ? call.offsetHeight : 0);
    const by = Math.min(window.innerWidth / DRAWN.width, height / DRAWN.height);
    el.style.top = `${top}px`;
    el.style.width = `${window.innerWidth / by}px`;
    el.style.height = `${height / by}px`;
    el.style.transform = `scale(${by})`;
    const more = height / by - DRAWN.height;
    el.style.setProperty('--xh', `${more}px`);
    // On an upright tablet the drawing is so small that a button for a finger needs more of it, and there is room for that.
    const tap = Math.ceil(44.2 / by);
    el.classList.toggle('up', tap > 52 && more >= 100);
    el.style.setProperty('--tap', `${Math.min(tap, 72)}px`);
  };
  window.addEventListener('resize', fit);
  setInterval(fit, 500);
  fit();
}

/** Where each marked list is scrolled to. @param {HTMLElement} el @returns {Map<string, number>} */
function scrolls(el) {
  /** @type {Map<string, number>} */
  const at = new Map();
  for (const x of el.querySelectorAll('[data-scroll]')) at.set(/** @type {HTMLElement} */ (x).dataset.scroll ?? '', x.scrollTop);
  return at;
}
/** @param {HTMLElement} el @param {Map<string, number>} at */
function restore(el, at) {
  for (const x of el.querySelectorAll('[data-scroll]')) x.scrollTop = at.get(/** @type {HTMLElement} */ (x).dataset.scroll ?? '') ?? 0;
}

/**
 * A list that says how many rows are still below. `seen` hears once the last row was on the screen.
 * @param {string} id @param {string} cls @param {Kid[]} rows @param {(below: number) => void} seen
 */
export function scrollList(id, cls, rows, seen) {
  const el = h('div', { class: cls, 'data-scroll': id }, ...rows);
  let last = -1;
  const look = () => {
    const end = el.scrollTop + el.clientHeight;
    let below = 0;
    for (const c of el.children) if (/** @type {HTMLElement} */ (c).offsetTop - el.offsetTop + /** @type {HTMLElement} */ (c).offsetHeight / 2 > end) below += 1;
    if (below === last) return;
    last = below;
    // It may draw the page again, so this drawing ends first.
    queueMicrotask(() => seen(below));
  };
  el.addEventListener('scroll', look);
  // Rows have a height only once they are on the page.
  ticks.push(look);
  return { el, more: () => el.scrollBy({ top: el.clientHeight * 0.8, behavior: 'smooth' }) };
}

// ---------------------------------------------------------------------------
// The clock

/**
 * @typedef {{ startedAt: string | null, state: string, stoppedAt?: string | null }} Run
 * @typedef {import('./clock.js').ClockView & { elapsed: number }} Clock `elapsed`: seconds since the start.
 */

/** @param {any} season @param {Run | null} run @param {number} nowMs @returns {Clock} */
export function clockOf(season, run, nowMs) {
  const timing = season?.pack ?? null;
  const stopped = run?.stoppedAt ? Date.parse(run.stoppedAt) : NaN;
  // A stopped match that is scored as played keeps the clock of its stop.
  const state = Number.isFinite(stopped) && run?.state !== 'running' ? 'aborted' : (run?.state ?? 'loaded');
  const c = clockView(timing, { state, startedAt: run?.startedAt ?? null, period: null }, nowMs, Number.isFinite(stopped) ? stopped : undefined);
  const from = startMs(run?.startedAt);
  const to = state === 'running' ? nowMs : Number.isFinite(stopped) ? stopped : nowMs;
  return { ...c, elapsed: Number.isFinite(from) ? Math.max(0, (to - from) / 1000) : 0 };
}

/** When a period starts, in seconds from the start of the match. @param {any} season @param {(p: any) => boolean} is @returns {number} */
export function periodStart(season, is) {
  return (season?.pack?.periods ?? []).find(is)?.startSec ?? 0;
}

/** Whether the AUTO boxes are the ones to fill in: AUTO, and `extra` seconds of TELEOP. @param {any} season @param {Clock} c @param {number} [extra] */
export function inAuto(season, c, extra = 0) {
  const from = periodStart(season, (p) => p.robotPhase === 'teleop');
  return c.phase !== 'over' && c.elapsed < from + extra;
}

/**
 * The clock plate. With no link the clock is not known.
 * @param {{ y: number, w: number, h: number, size: number, clock: () => Clock, st?: Trouble, per?: string | ((c: Clock) => string), bar?: any }} o `bar`: the season, for a bar that fills over the match.
 */
export function plate(o) {
  const no = o.st === 'link';
  const len = o.bar ? Math.max(1, ...(o.bar.pack?.periods ?? []).map((/** @type {any} */ p) => p.endSec)) : 0;
  const fill = h('i', {});
  if (len && !no) {
    const grow = () => {
      const c = o.clock();
      fill.setAttribute('style', `width:${Math.min(100, c.phase === 'over' ? 100 : (c.elapsed / len) * 100).toFixed(1)}%`);
    };
    grow();
    ticks.push(grow);
  }
  const per = o.per;
  return h(
    'div',
    { class: `plate${o.st === 'stop' ? ' dark' : ''}${no ? ' old' : ''}`, style: `--w:${o.w}px;--h:${o.h}px;--f:${o.size}px;--y:${o.y}px;left:50%` },
    h('div', { class: 'num', style: `font-size:${o.size}px` }, no ? '-:--' : live(() => o.clock().text || '-:--')),
    no ? h('div', { class: 'lab per' }, 'NOT LIVE') : per ? h('div', { class: 'lab per' }, typeof per === 'string' ? per : live(() => per(o.clock()))) : null,
    len && !no ? h('div', { class: 'pb' }, fill) : null,
  );
}

// ---------------------------------------------------------------------------
// Bars

/** @param {{ who: string, tone?: Tone, match: string, right?: Kid[], st?: Trouble, link?: boolean }} o `link` false: none, whatever else is wrong. */
export function bar(o) {
  const no = o.st === 'link' || o.link === false;
  return h(
    'header',
    { class: `tb ${o.tone ?? ''}` },
    h('div', { class: 'g' }, h('span', { class: 'sd' }, o.who), h('span', { class: 'num' }, o.match)),
    h('div', { class: 'g' }, ...(o.right ?? []), h('span', { class: `lk${no ? ' bad' : ''}`, role: 'img', 'aria-label': no ? 'No link' : 'Linked' }, icon(no ? 'nolink' : 'link'))),
  );
}

/** @param {Trouble} st @param {string} right @param {string} [left] */
export function band(st, right, left) {
  if (st === 'link') return h('div', { class: 'band link', role: 'alert' }, h('span', {}, icon('nolink'), left ?? 'NO LINK'), h('span', {}, right));
  if (st === 'stop') return h('div', { class: 'band stop', role: 'alert' }, h('span', {}, icon('stop'), 'MATCH STOPPED'));
  return null;
}

/** @param {Kid[]} left @param {Kid[]} right */
export const foot = (left, right) => h('footer', { class: 'ft' }, h('div', { class: 'st' }, ...left), h('div', { class: 'bt' }, ...right));
/** @param {string} a @param {string} [b] */
export const locked = (a, b) => btn('locked', null, icon('lock'), a, b ? h('span', { class: 'at' }, b) : null);
/** @param {Kid} l @param {Kid} [r] */
export const strip = (l, r) => h('div', { class: 'strip' }, h('div', {}, l), h('div', {}, r));
/** A word in the foot with its icon. @param {CrewIcon} name @param {string} text @param {'ok' | 'bad' | ''} [tone] */
export const note = (name, text, tone = 'ok') => (tone === 'bad' ? h('span', { class: 'bad' }, icon(name), text) : h('span', {}, h('span', { class: tone }, icon(name)), text));
/** The note while the desk's disk refuses what a tablet sends. It stays on the tablet and goes again by itself. */
export const DISK_NOTE = 'DESK DISK NOT SAVING';

/** @param {Array<[string, string]>} tabs id and word @param {string} on @param {(id: string) => void} pick */
export function tabs(tabs, on, pick) {
  return h('div', { class: 'seg', role: 'group' }, ...tabs.map(([id, word]) => {
    const b = stays(`tab ${id}`, btn(id === on ? 'on' : '', () => pick(id), word));
    b.setAttribute('aria-pressed', String(id === on));
    return b;
  }));
}

/** @param {'yellow' | 'red'} color @param {string} [more] */
export const cardMark = (color, more = '') => h('i', { class: `crd${color === 'red' ? ' rd' : ''}${more}`, 'aria-label': `${color} card` }, color === 'red' ? 'R' : 'Y');

/** The mark on what waits for the link. */
export const waits = (text = '') => h('span', { class: 'ns', title: 'Not sent' }, icon('clock'), text);

/** @param {string} side @returns {Tone} */
export const tone = (side) => (side === 'red' || side === 'blue' ? side : '');
/** @param {string} side */
export const other = (side) => (side === 'red' ? 'blue' : 'red');
/** @param {number} n @param {string} one @param {string} [many] */
export const some = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------
// Robots

/**
 * One box for each robot with its climb levels.
 * @param {{ side: string, teams: Array<{ team: string, level: number | null, wait?: boolean }>, cap?: number, full?: boolean, off?: boolean, what: string, pick: (i: number, level: number) => void }} o
 *   `what`: which climb the levels are for. `cap`: the highest level that can be tapped. `full`: as many robots as the season allows have one, so the others are locked.
 */
export function climbs(o) {
  const cap = o.cap ?? 3;
  return h('section', { class: `bots ${tone(o.side)}${o.teams.length > 3 ? ' n4' : ''}` }, ...o.teams.map((t, i) => {
    const on = t.level ?? 0;
    return h(
      'div',
      { class: 'bot' },
      h('div', { class: 'h num' }, t.team, h('span', { class: 'hi' }, t.wait ? waits() : null, icon('climb'))),
      h('div', { class: 'b', role: 'group', 'aria-label': `Climb of ${t.team}` }, ...[0, 1, 2, 3].map((j) => {
        const no = o.off || j > cap || (o.full && j > 0 && on === 0);
        const b = stays(`climb ${o.what} ${t.team} ${j}`, enterBtn(on === j ? 'act' : no ? 'na' : '', no && on !== j ? null : () => o.pick(i, j), o.full && j === 1 && on === 0 ? icon('lock') : null, j === 0 ? icon('dash') : `L${j}`));
        b.setAttribute('aria-pressed', String(on === j));
        if (j === 0) named('No climb', b);
        return b;
      })),
    );
  }));
}

/** Teams as buttons. @param {string[]} teams @param {(team: string) => { on?: boolean, card?: 'yellow' | 'red' | 'wait' }} look @param {(team: string) => void} pick */
export function teams(teams, look, pick) {
  return h('div', { class: `tms${teams.length > 3 ? ' t4' : ''}` }, ...teams.map((t) => {
    const l = look(t);
    const b = stays(`team ${t}`, enterBtn(l.on ? 'pick' : '', () => pick(t), l.card === 'wait' ? cardMark('red', ' wait') : l.card ? cardMark(l.card) : null, t));
    b.setAttribute('aria-pressed', String(Boolean(l.on)));
    return b;
  }));
}

// ---------------------------------------------------------------------------
// Fouls

/**
 * @typedef {{ foulId: string, version: number, side: string, kind: 'minor' | 'major', team: string | null, rule: { code: string, label: string } | null, points: number, to: string, place: string, clock: string | null, auto: boolean, removed: boolean, changedBy?: string | null, wait?: boolean }} Foul
 */

/** Minor or Major. @param {string} k */
export const kindWord = (k) => (k === 'major' ? 'Major' : 'Minor');
/** "+5 BLUE". @param {{ points: number, to: string }} f */
export const pointsWord = (f) => `+${f.points} ${f.to.toUpperCase()}`;
/** What the match clock showed, with AUTO before it. @param {Foul} f */
const when = (f) => (f.clock === null ? '' : `${f.auto ? 'AUTO ' : ''}${f.clock}`);

/**
 * One foul in a list.
 * @param {Foul} f
 * @param {{ mine?: boolean, change: (() => void) | null, undo: (() => void) | null }} o
 */
export function foulRow(f, o) {
  return h(
    'div',
    { class: `r ${tone(f.side)}${f.removed ? ' gone' : ''}` },
    h('span', { class: 's' }, f.side.toUpperCase()),
    h('span', { class: 'x' }, f.team ?? h('b', {}, 'No team')),
    h('span', { class: 'x' }, kindWord(f.kind)),
    o.mine ? null : h('span', { class: 'who' }, f.place),
    h('span', { class: 'at' }, when(f)),
    h('span', { class: 'to' }, f.removed ? 'REMOVED' : pointsWord(f), f.wait ? waits() : null, f.rule && !f.removed ? h('span', { class: 'rule' }, f.rule.code) : null),
    f.removed ? stays(`undo ${f.foulId}`, btn('un', o.undo, icon('undo'), 'UNDO')) : stays(`change ${f.foulId}`, btn('', o.change, icon('pen'), 'CHANGE')),
  );
}

/**
 * @typedef {{ code: string, label: string, fouls: string[], card: boolean, cardNeedsMajor: boolean }} Rule
 * @typedef {{ side: string, team: string | null, kind: string, rule: string | null, typed: boolean, text: string }} FoulDraft
 */

/** Whether a foul can be saved, or why not. @param {FoulDraft} d */
export function draftProblem(d) {
  if (!d.side) return 'PICK RED OR BLUE';
  if (!d.kind) return 'PICK MINOR OR MAJOR';
  if (d.typed && !d.text.trim()) return 'TYPE THE RULE';
  return '';
}

/** The rule of a draft as it is sent. @param {FoulDraft} d */
export const draftRule = (d) => (d.typed ? d.text.trim() : d.rule);

/**
 * The box to add or change a foul.
 * @param {{ title: string, says: string, draft: FoulDraft, sides: Array<{ id: string, teams: string[] }>, points: { minor: number, major: number }, rules: readonly Rule[], sending?: boolean, change: () => void, cancel: () => void, remove: (() => void) | null, save: () => void }} o
 */
export function foulBox(o) {
  const d = o.draft;
  const set = (/** @type {Partial<FoulDraft>} */ x) => {
    Object.assign(d, x);
    // A rule that is never this kind of foul goes away with the old kind.
    if (d.kind && d.rule && !o.rules.find((r) => r.code === d.rule)?.fouls.includes(d.kind)) d.rule = null;
    o.change();
  };
  const teamsOf = o.sides.find((s) => s.id === d.side)?.teams ?? [];
  const to = d.side ? other(d.side).toUpperCase() : '';
  const rules = o.rules.filter((r) => (d.kind ? r.fouls.includes(d.kind) : r.fouls.length > 0));
  /** @param {string} l @param {Array<[Kid | Kid[], boolean, () => void]>} list */
  const line = (l, list) => h('div', { class: `ln3${list.length > 5 ? ' wrap' : ''}` }, h('span', { class: 'lab' }, l), ...list.map(([word, on, act]) => {
    const words = Array.isArray(word) ? word : [word];
    const b = stays(`${l} ${words[0]}`, btn(on ? 'on' : '', act, ...words));
    b.setAttribute('aria-pressed', String(on));
    return b;
  }));
  const problem = draftProblem(d);
  return [
    h('div', { class: 'dim' }),
    h(
      'section',
      { class: 'dlg sm ed', role: 'dialog', 'aria-label': o.title },
      h('h2', {}, o.title, h('span', {}, o.says)),
      line('FOUL BY', o.sides.map((s) => [s.id.toUpperCase(), d.side === s.id, () => set(d.side === s.id ? {} : { side: s.id, team: null })])),
      d.side ? line('TEAM', [...teamsOf.map((t) => /** @type {[Kid, boolean, () => void]} */ ([t, d.team === t, () => set({ team: t })])), ['NO TEAM', d.team === null, () => set({ team: null })]]) : null,
      line('KIND', ['minor', 'major'].map((k) => [[k.toUpperCase(), to ? h('small', {}, `+${o.points[/** @type {'minor' | 'major'} */ (k)]} ${to}`) : null], d.kind === k, () => set({ kind: k })])),
      line('RULE', [
        ...rules.map((r) => /** @type {[Kid[], boolean, () => void]} */ ([[r.code, r.label ? h('small', {}, r.label) : null], !d.typed && d.rule === r.code, () => set({ rule: r.code, typed: false })])),
        [['OTHER', h('small', {}, 'Type it')], d.typed, () => set({ typed: true })],
        ['NONE', !d.typed && d.rule === null, () => set({ rule: null, typed: false })],
      ]),
      d.typed ? typed('Rule number', d.text, 60, (t) => { d.text = t; }) : null,
      h(
        'div',
        { class: `da ${o.remove ? 'ed3' : 'two2'}` },
        btn('gh', o.cancel, 'CANCEL'),
        o.remove ? btn('rm', o.remove, icon('x'), 'REMOVE') : null,
        problem && problem !== 'TYPE THE RULE' ? btn('lockd', null, icon('lock'), problem) : stays(`save ${o.title} ${o.says}`, btn('go', o.save, 'SAVE')),
      ),
    ),
  ];
}

/** A box to type in. Each letter is kept, so a new drawing never loses it. @param {string} label @param {string} value @param {number} max @param {(t: string) => void} keep */
export function typed(label, value, max, keep) {
  const input = /** @type {HTMLInputElement} */ (h('input', { type: 'text', maxlength: String(max), autocomplete: 'off', 'aria-label': label, placeholder: label }));
  input.value = value;
  input.addEventListener('input', () => keep(input.value));
  return h('label', { class: 'say' }, input);
}

// ---------------------------------------------------------------------------
// Question boxes

/** @param {string} title @param {string} right @param {...Kid} kids */
export function ask(title, right, ...kids) {
  return [h('div', { class: 'dim' }), h('section', { class: 'dlg sm', role: 'dialog', 'aria-label': title }, h('h2', {}, title, right ? h('span', {}, right) : null), ...kids)];
}

/**
 * Two or three choices side by side.
 * @param {Array<[string, string]>} list @param {number} on @param {(i: number) => void} pick
 */
export function whys(list, on, pick) {
  return h('div', { class: 'wy' }, ...list.map(([a, b], i) => {
    const x = stays(`why ${a}`, btn(i === on ? 'on' : '', () => pick(i), a, h('small', {}, b)));
    x.setAttribute('aria-pressed', String(i === on));
    return x;
  }));
}

/**
 * Types a number with big keys, so no keyboard covers the page. The first key starts a new number.
 * @param {{ title: string, says: string, pad: { text: string, fresh: boolean }, max: number, change: () => void, cancel: () => void, save: (n: number) => void }} o
 */
export function numberBox(o) {
  const p = o.pad;
  const n = Math.min(o.max, Number(p.text || '0'));
  const key = (/** @type {string} */ k) => {
    const next = (p.fresh ? '' : p.text) + k;
    p.fresh = false;
    if (Number(next) <= o.max) p.text = String(Number(next));
    o.change();
  };
  return ask(
    o.title,
    '',
    h(
      'div',
      { class: 'nump' },
      h('div', { class: 'show' }, h('b', {}, p.text === '' ? '0' : p.text), o.says),
      h(
        'div',
        { class: 'keys' },
        ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => repeats(btn('', () => key(k), k), `key ${k}`)),
        named('Clear', btn('', () => { p.text = ''; p.fresh = false; o.change(); }, icon('x'))),
        repeats(btn('', () => key('0'), '0'), 'key 0'),
        repeats(named('Last number away', btn('', () => { p.text = p.fresh ? '' : p.text.slice(0, -1); p.fresh = false; o.change(); }, icon('back'))), 'key back'),
      ),
    ),
    h('div', { class: 'da two2' }, btn('gh', o.cancel, 'CANCEL'), stays(`set ${o.title} ${o.says} ${n}`, btn('go', () => o.save(n), `SET ${n}`))),
  );
}

/** A line over the foot that stays until it is closed. @param {{ bad?: boolean, text: string, more?: Kid[], close: () => void }} o */
export function toast(o) {
  return h('div', { class: `toast${o.bad ? ' bad1' : ''}`, role: o.bad ? 'alert' : 'status' }, icon(o.bad ? 'warn' : 'check'), h('span', {}, o.text), ...(o.more ?? []), btn('', o.close, 'OK'));
}

/** Turns the page to this look: crew.css in, the older sheets out, and an empty page for the stage. */
export function crewLook() {
  for (const l of document.querySelectorAll?.('link[rel="stylesheet"]') ?? []) {
    const link = /** @type {HTMLLinkElement} */ (l);
    const own = link.href.includes('/shared/brand/') || link.href.endsWith('/shared/crew.css') || link.href.endsWith('/shared/call-strip.css') || link.href.endsWith('/shared/simulation.css');
    link.disabled = !own;
    if (own) link.media = 'all';
  }
  document.body?.setAttribute('class', '');
  document.querySelector?.('.tb-bar')?.remove();
  document.getElementById('tb-strip')?.remove?.();
  document.getElementById('actions')?.classList.add('fs-hidden');
  document.getElementById('emergency')?.classList.add('crew');
  const app = /** @type {HTMLElement} */ (document.getElementById('app'));
  app.setAttribute('class', '');
  return app;
}

export { TWICE_MS, enters, holds, isTyping, repeats, shut, tapOk };
