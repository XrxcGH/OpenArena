// @ts-check
/**
 * The event theme on display surfaces: Iris (the default) or Graphite. The
 * host picks it per event on the Displays page; public state carries it as
 * display.theme. A screen's own ?theme= wins, so a laptop can preview the
 * other theme beside the venue screens.
 */

/** Where a screen remembers the event's theme, so its next load opens in it (theme-boot.js reads the same key). */
export const EVENT_THEME_KEY = 'openarena.eventTheme';

/** @typedef {'iris' | 'graphite'} EventTheme */

/** @param {unknown} v @returns {EventTheme} */
export const toEventTheme = (v) => (v === 'graphite' ? 'graphite' : 'iris');

/**
 * The theme this screen shows: ?theme=iris|graphite, else the event's.
 * @param {{ theme?: unknown } | null | undefined} display
 * @param {URLSearchParams} params
 * @returns {EventTheme}
 */
export function eventThemeOf(display, params) {
  const p = params.get('theme');
  if (p === 'iris' || p === 'graphite') return p;
  return toEventTheme(display?.theme);
}

/** @returns {Storage | null} */
function defaultStorage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * Applies a theme to <html> and remembers the event's own choice (never a
 * ?theme= override). Writes only when something changed.
 * @param {EventTheme} theme What this screen shows.
 * @param {EventTheme} eventTheme What the event picked.
 * @param {{ getAttribute(name: string): string | null, setAttribute(name: string, value: string): void }} [root]
 * @param {Pick<Storage, 'getItem' | 'setItem'> | null} [storage]
 */
export function applyEventTheme(theme, eventTheme, root = document.documentElement, storage = defaultStorage()) {
  if (root.getAttribute('data-event-theme') !== theme) root.setAttribute('data-event-theme', theme);
  if (!storage) return;
  try {
    if (storage.getItem(EVENT_THEME_KEY) !== eventTheme) storage.setItem(EVENT_THEME_KEY, eventTheme);
  } catch {
    // A screen with storage off still shows the theme; it opens in Iris next time.
  }
}
