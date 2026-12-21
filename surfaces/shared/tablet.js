// @ts-check
/**
 * Tablet shell for the scorer and head referee pages: the top bar, the
 * emergency band, the says-why empty state, and touch controls built to the
 * Groundwork product look. Styling and layout only. The scoring logic (what
 * a scorer may enter, sending, acknowledging, and review) belongs to the
 * scoring pages that use these builders.
 */

import { connect, showEmergency } from './client.js';
import { h } from './dom.js';
import { stationLabel, sideLabel } from './model.js';
import { SAYS } from './says.js';

/** Link states in words with a glyph, the same words the desk uses. */
export const LINK_WORDS = /** @type {const} */ ({
  connecting: '\u2026 Desk: connecting',
  live: '\u2713 Desk: connected',
  reconnecting: '\u27F2 Desk: reconnecting',
});

/**
 * Sets the top bar: station chip, match chip, and link state.
 * @param {{ station?: string | null, match?: string | null, status?: keyof typeof LINK_WORDS, labels?: import('./model.js').SideLabel[] }} bar
 */
export function setBar(bar) {
  const station = document.getElementById('tb-station');
  if (station && bar.station !== undefined) {
    station.classList.toggle('fs-hidden', !bar.station);
    if (bar.station) {
      const side = /^(.*?)\d*$/.exec(bar.station)?.[1] ?? '';
      station.dataset.side = side;
      station.textContent = /\d$/.test(bar.station) ? stationLabel(bar.station, bar.labels) : sideLabel(bar.station, bar.labels);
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
    status.textContent = LINK_WORDS[bar.status];
  }
}

/**
 * The says-why empty state.
 * @param {{ what: string, todo: string }} line
 * @param {string} [glyph]
 */
export function emptyState(line, glyph = '\u25F7') {
  return h('div', { class: 'empty', role: 'status' }, h('div', { class: 'empty-icon', 'aria-hidden': 'true' }, glyph), h('p', { class: 'empty-title' }, line.what), line.todo ? h('p', { class: 'empty-sub' }, line.todo) : null);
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
 * @returns {{ el: HTMLElement, set: (value: unknown, open: boolean) => void }}
 */
export function yesNoControl(onPick, label) {
  const no = /** @type {HTMLButtonElement} */ (h('button', { type: 'button' }, 'No'));
  const yes = /** @type {HTMLButtonElement} */ (h('button', { type: 'button' }, 'Yes'));
  no.addEventListener('click', () => onPick(false));
  yes.addEventListener('click', () => onPick(true));
  const el = h('div', { class: 'seg', role: 'group', 'aria-label': label }, no, yes);
  return {
    el,
    set(value, open) {
      no.setAttribute('aria-pressed', String(value !== true));
      yes.setAttribute('aria-pressed', String(value === true));
      no.disabled = !open;
      yes.disabled = !open;
    },
  };
}

/** @type {any} The last public state the tablet shell saw, or null before the first. */
let tabletPub = null;
/** @type {Set<(state: any) => void>} */
const tabletListeners = new Set();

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
  const emergency = document.getElementById('emergency');
  connect({
    onState: (state) => {
      last = state;
      tabletPub = state;
      // The safety band first, before anything below can throw.
      if (emergency) showEmergency(emergency, state.alerts.emergency);
      options.onState(state, status);
      for (const fn of tabletListeners) {
        try {
          fn(state);
        } catch {
          // One page's listener never stops the shell.
        }
      }
    },
    onStatus: (s) => {
      status = s;
      setBar({ status: s });
      if (last) options.onState(last, status);
    },
  });
}

export { SAYS };
