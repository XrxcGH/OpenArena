// @ts-check
/**
 * Loads the page again when its own script did not arrive, such as while the
 * network changed. Nothing of the page runs then, so nothing else could. A
 * classic script, first in <head>: it has to be here before the others.
 */
(() => {
  const WAIT_MS = 3000;
  let waits = false;
  const again = () => {
    setTimeout(async () => {
      try {
        // Only once OpenArena answers: the browser's own error page never comes back.
        const page = await fetch(location.pathname, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
        if (page.ok) return location.reload();
      } catch {
        // Not there yet.
      }
      again();
    }, WAIT_MS);
  };
  // A tablet asks for its pages later, and says so when they did not arrive (client.js).
  window.addEventListener('openarena:lost', () => {
    if (waits) return;
    waits = true;
    again();
  });
  window.addEventListener(
    'error',
    (e) => {
      const el = e.target;
      if (waits || !(el instanceof HTMLScriptElement) || el.type !== 'module') return;
      waits = true;
      again();
    },
    true,
  );
})();