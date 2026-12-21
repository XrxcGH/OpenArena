// The desktop app's standby page (standby.html): reads the theme, the title, the body, and the boot and done flags from
// the query the app passes to loadFile. The theme is set at once, before the first paint; the text goes in as text, never
// as markup.
(() => {
  const q = new URLSearchParams(location.search);
  document.documentElement.dataset.theme = q.get('theme') === 'light' ? 'light' : 'dark';
  const boot = q.get('boot') === '1';
  const done = q.get('done') === '1';
  const title = q.get('title') ?? 'OpenArena';
  const body = q.get('body') ?? '';
  document.addEventListener('DOMContentLoaded', () => {
    document.body.className = boot ? 'boot' : done ? 'standby done' : 'standby';
    const set = (/** @type {string} */ id, /** @type {string} */ text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    set('title', title);
    set('body', body);
    // At boot the status line is the title, the same line the UI's #boot shows, so the hand-off keeps its text.
    set('status', title);
  });
})();
