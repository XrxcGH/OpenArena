// @ts-check
/**
 * Sets the event theme on <html> before the first frame, so a screen never
 * flashes the wrong theme. A classic script: it loads in <head> after the
 * stylesheets, with no import or export. The order:
 *
 *   1. ?theme=iris or ?theme=graphite on this screen's address,
 *   2. else the event theme this screen last saw (saved by event-theme.js),
 *   3. else Iris.
 *
 * ?station= marks a station plate, which never shows the page glow.
 * Public state then applies the event's own choice (surface.js).
 */
(() => {
  const root = document.documentElement;
  const q = new URLSearchParams(location.search);
  let saved = null;
  try {
    saved = localStorage.getItem('openarena.eventTheme');
  } catch {
    // Storage can be off on a locked-down screen: Iris until public state says otherwise.
  }
  const p = q.get('theme');
  root.setAttribute('data-event-theme', p === 'iris' || p === 'graphite' ? p : saved === 'graphite' ? 'graphite' : 'iris');
  if (q.get('station')) root.setAttribute('data-station-plate', '');
})();
