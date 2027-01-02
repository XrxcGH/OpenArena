// @ts-check
/**
 * Tablet shell for the scorer and head referee pages: the top bar, the
 * emergency band, the says-why empty state, and touch controls built to the
 * Groundwork product look. Styling and layout only. The scoring logic (what
 * a scorer may enter, sending, acknowledging, and review) belongs to the
 * scoring pages that use these builders.
 */

import { connect, fetchSeason, markSimulation, showEmergency } from './client.js';
import { coreClock } from './core-clock.js';
import { h } from './dom.js';
import { TWICE_MS, guardPresses, shut } from './guard.js';
import { icon } from './icons.js';
import { stationLabel, sideLabel } from './model.js';
import { SAYS } from './says.js';
import { mountStrip, stripView } from './strip.js';

/** Link states in words, the same words the desk uses. */
export const LINK_WORDS = /** @type {const} */ ({
  connecting: 'Desk: connecting',
  live: 'Desk: connected',
  reconnecting: 'Desk: reconnecting',
});

/**
 * The icon drawn before each link state's words: an inline SVG, never a font glyph.
 * @type {Record<keyof typeof LINK_WORDS, import('./icons.js').IconName>}
 */
export const LINK_ICONS = {
  connecting: 'clock',
  live: 'check',
  reconnecting: 'bang',
};

/**
 * Sets the top bar: station chip, match chip, and link state.
 * `name` and `side`: of a crew's station, whose id does not say them.
 * @param {{ station?: string | null, name?: string | null, side?: string | null, match?: string | null, status?: keyof typeof LINK_WORDS, labels?: import('./model.js').SideLabel[] }} bar
 */
export function setBar(bar) {
  const station = document.getElementById('tb-station');
  if (station && bar.station !== undefined) {
    station.classList.toggle('fs-hidden', !bar.station);
    if (bar.station) {
      const side = bar.side ?? /^(.*?)\d*$/.exec(bar.station)?.[1] ?? '';
      station.dataset.side = side;
      station.textContent = bar.name ?? (/\d$/.test(bar.station) ? stationLabel(bar.station, bar.labels) : sideLabel(bar.station, bar.labels));
    }
  }
  const match = document.getElementById('tb-match');
  if (match && bar.match !== undefined) {
    match.classList.toggle('fs-hidden', !bar.match);
    match.textContent = bar.match ?? '';
  }
  const status = document.getElementById('tb-status');
  if (status && bar.status) {
    status.dataset.state = bar.status;
    status.replaceChildren(icon(LINK_ICONS[bar.status]), LINK_WORDS[bar.status]);
  }
}

/**
 * The says-why empty state, with its icon drawn as an inline SVG.
 * @param {{ what: string, todo: string }} line
 * @param {import('./icons.js').IconName} [name]
 */
export function emptyState(line, name = 'clock') {
  return h('div', { class: 'empty', role: 'status' }, h('div', { class: 'empty-icon', 'aria-hidden': 'true' }, icon(name)), h('p', { class: 'empty-title' }, line.what), line.todo ? h('p', { class: 'empty-sub' }, line.todo) : null);
}

/**
 * A card with the colored head.
 * @param {string} title
 * @param {...(Node | null)} children
 */
export function card(title, ...children) {
  return h('section', { class: 'card' }, h('div', { class: 'card-head' }, title), h('div', { class: 'card-body' }, ...children));
}

/**
 * A row with a label on the left and a control on the right.
 * @param {string} label
 * @param {Node} control
 * @param {string} [sub]
 */
export function fieldRow(label, control, sub) {
  const id = `f-${Math.random().toString(36).slice(2, 9)}`;
  const text = h('span', { class: 'field-label', id }, label, sub ? h('span', { class: 'field-sub' }, sub) : null);
  if (control instanceof HTMLElement) control.setAttribute('aria-labelledby', id);
  return h('div', { class: 'field-row' }, text, control);
}

/**
 * Minus, value, plus. Holds the value between `min` and `max`.
 * @param {{ value?: number, min?: number, max?: number, onChange?: (value: number) => void }} [options]
 */
export function counter(options = {}) {
  const min = options.min ?? 0;
  const max = options.max ?? Number.POSITIVE_INFINITY;
  let value = Math.min(Math.max(options.value ?? min, min), max);
  const out = h('output', { class: 'counter-value', 'aria-live': 'polite' }, String(value));
  const minus = h('button', { type: 'button', class: 'btn', 'aria-label': 'One less' }, '\u2212');
  const plus = h('button', { type: 'button', class: 'btn', 'aria-label': 'One more' }, '+');
  const set = (/** @type {number} */ v) => {
    value = Math.min(Math.max(v, min), max);
    out.textContent = String(value);
    /** @type {HTMLButtonElement} */ (minus).disabled = value <= min;
    /** @type {HTMLButtonElement} */ (plus).disabled = value >= max;
    options.onChange?.(value);
  };
  minus.addEventListener('click', () => set(value - 1));
  plus.addEventListener('click', () => set(value + 1));
  /** @type {HTMLButtonElement} */ (minus).disabled = value <= min;
  /** @type {HTMLButtonElement} */ (plus).disabled = value >= max;
  return h('div', { class: 'counter', role: 'group' }, minus, out, plus);
}

/**
 * A segmented choice. One option is pressed at a time.
 * @param {Array<{ value: string, label: string }>} options
 * @param {{ value?: string, onChange?: (value: string) => void }} [settings]
 */
export function segmented(options, settings = {}) {
  const group = h('div', { class: 'seg', role: 'group' });
  const buttons = options.map((o) => {
    const b = h('button', { type: 'button', 'aria-pressed': String(o.value === settings.value) }, o.label);
    b.addEventListener('click', () => {
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === b));
      settings.onChange?.(o.value);
    });
    return b;
  });
  group.append(...buttons);
  return group;
}

/** Yes or no. @param {{ value?: boolean, onChange?: (value: boolean) => void }} [settings] */
export function yesNo(settings = {}) {
  return segmented(
    [
      { value: 'no', label: 'No' },
      { value: 'yes', label: 'Yes' },
    ],
    { value: settings.value ? 'yes' : 'no', onChange: (v) => settings.onChange?.(v === 'yes') },
  );
}

/**
 * Yes and No as two buttons, one pressed. A tap sets the value; it never
 * flips it, so a double tap on Yes stays Yes. `set` updates the buttons in
 * place, so a page can keep the same control across polls.
 * @param {(value: boolean) => void} onPick
 * @param {string} label the scoring field the pair answers, read out by a screen reader
 * @returns {{ el: HTMLElement, set: (value: unknown, open: boolean, full?: boolean) => void }}
 */
export function yesNoControl(onPick, label) {
  const no = /** @type {HTMLButtonElement} */ (h('button', { type: 'button' }, 'No'));
  const yes = /** @type {HTMLButtonElement} */ (h('button', { type: 'button' }, 'Yes'));
  no.addEventListener('click', () => onPick(false));
  yes.addEventListener('click', () => onPick(true));
  const el = h('div', { class: 'seg', role: 'group', 'aria-label': label }, no, yes);
  return {
    el,
    /** @param {unknown} value @param {boolean} open @param {boolean} [full] as many robots as the season allows have a yes */
    set(value, open, full = false) {
      no.setAttribute('aria-pressed', String(value !== true));
      yes.setAttribute('aria-pressed', String(value === true));
      no.disabled = !open;
      yes.disabled = !open || (full && value !== true);
    },
  };
}

/** @type {any} The last public state the tablet shell saw, or null before the first. */
let tabletPub = null;
/** @type {Set<(state: any) => void>} */
const tabletListeners = new Set();

/** @type {import('./model.js').LiveScores} The last live score per open match, from public state and `score.realtime`. */
let tabletLiveScores = {};
const clock = coreClock();
/** @type {{ pack: any, profile: any }} The season's timing and side labels, for the clock strip. */
let season = { pack: null, profile: null };
/** @type {string | null} The side the clock strip marks as this tablet's. */
let stripSide = null;

/** The last live scores by match key. */
export function tabletLive() {
  return tabletLiveScores;
}

/** The core's clock, in ms. */
export function tabletNow() {
  return clock.now();
}

/** Marks a side's chip on the clock strip as this tablet's. The field station marks none. @param {string | null} side */
export function setStripSide(side) {
  stripSide = side && side !== 'field' ? side : null;
}

/** The last public state, or null before it loads. Pages use it for start times and the event key. */
export function tabletState() {
  return tabletPub;
}

/**
 * Calls `fn` with every public state the shell sees. Returns the unsubscribe.
 * @param {(state: any) => void} fn
 */
export function onTabletState(fn) {
  tabletListeners.add(fn);
  return () => {
    tabletListeners.delete(fn);
  };
}

/**
 * Starts the shell: the link state in the bar and the emergency band. Calls
 * `onState` with each public state.
 * @param {{ onState: (state: any, status: keyof typeof LINK_WORDS) => void }} options
 */
export function startTablet(options) {
  /** @type {keyof typeof LINK_WORDS} */
  let status = 'connecting';
  /** @type {any} */
  let last = null;
  guardPresses(document);
  const emergency = document.getElementById('emergency');
  /** @param {any} state */
  const show = (state) => {
    // The band pushes the page down or lets it up again: no tap counts just then.
    if (last && JSON.stringify(last.alerts?.emergency ?? null) !== JSON.stringify(state.alerts?.emergency ?? null)) shut(TWICE_MS);
    last = state;
    tabletPub = state;
    // The safety band first, before anything below can throw.
    if (emergency) showEmergency(emergency, state.alerts.emergency);
    markSimulation(state);
    options.onState(state, status);
    for (const fn of tabletListeners) {
      try {
        fn(state);
      } catch {
        // One page's listener never stops the shell.
      }
    }
  };
  connect({
    onClock: clock.hello,
    onState: (state) => {
      if (state.live && typeof state.live === 'object') tabletLiveScores = { ...state.live };
      const rules = last && state.event?.rulesSeq !== last.event?.rulesSeq;
      show(state);
      // The event changed its own lengths or points: read the season again.
      if (rules) fetchSeason().then((v) => { season = v; if (last) show(last); }, () => undefined);
    },
    onUrgent: (change) => {
      if (last) show(change(last));
      else if (emergency) showEmergency(emergency, change({}).alerts?.emergency ?? null);
    },
    onEvent: (ev) => {
      const k = typeof ev.data?.matchKey === 'string' ? ev.data.matchKey : null;
      if (!k) return;
      if (ev.type === 'score.realtime') {
        tabletLiveScores = { ...tabletLiveScores, [k]: /** @type {Array<{ id: string, score: number, pieces?: number }>} */ (ev.data.sides) };
      } else if (ev.type === 'match.loaded' || ev.type === 'match.started') {
        const { [k]: _gone, ...rest } = tabletLiveScores;
        tabletLiveScores = rest;
      }
    },
    onRead: () => {
      if (season.pack) return;
      void clock.measure();
      fetchSeason().then((v) => { season = v; }, () => undefined);
    },
    onStatus: (s) => {
      status = s;
      setBar({ status: s });
      if (s === 'live') {
        void clock.measure();
        fetchSeason().then((v) => { season = v; }, () => undefined);
      }
      if (last) options.onState(last, status);
    },
  });

  setInterval(() => {
    if (status === 'live') clock.watch();
  }, 250);

  // The clock strip paints on its own tick, never inside onState, so the emergency band always comes first.
  const el = document.getElementById('tb-strip');
  if (el) {
    const paint = mountStrip(el);
    const field = new URLSearchParams(location.search).get('field');
    const totals = el.dataset.totals !== 'off';
    setInterval(() => {
      if (tabletPub) paint(stripView(tabletPub, season, tabletLiveScores, tabletNow(), { field, side: stripSide, totals }));
    }, 250);
  }
}

export { SAYS };
