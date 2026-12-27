// @ts-check
/**
 * Loads the page again when its own script did not arrive, such as while the
 * network changed. Nothing of the page runs then, so nothing else could. A
 * classic script, first in <head>: it has to be here before the others.
 */
(() => {
  const WAIT_MS = 3000;
  // As in client.js, for a script that arrives and fails each time: this file can ask no other one.
  const STEPS_MS = [WAIT_MS, 10000, 30000, 60000];
  const QUIET_MS = 600000;
  const KEY = 'openarena.again';
  let waits = false;
  const again = (ms = WAIT_MS) => {
    setTimeout(async () => {
      try {
        // Only once OpenArena answers: the browser's own error page never comes back.
        const page = await fetch(location.pathname, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
        if (page.ok) return location.reload();
      } catch {
        // Not there yet.
      }
      again();
    }, ms);
  };
  /** The wait after a script that failed: longer each time in a row. */
  const nextStep = () => {
    let count = 0;
    try {
      const last = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
      if (last && Date.now() - last.at < QUIET_MS) count = last.count + 1;
      sessionStorage.setItem(KEY, JSON.stringify({ count, at: Date.now() }));
    } catch {
      // A tablet with no storage waits the first step each time.
    }
    return STEPS_MS[Math.min(count, STEPS_MS.length - 1)] ?? 60000;
  };
  /** What Chrome, Firefox and Safari say of a script that did not arrive. Any other error comes from the script itself. @param {any} why */
  const didNotArrive = (why) => why?.name === 'TypeError' && /dynamically imported module|importing a module script/i.test(why.message);
  // A tablet asks for its pages later, and says so when they did not arrive or failed (client.js).
  window.addEventListener('openarena:lost', (e) => {
    if (waits) return;
    waits = true;
    again(didNotArrive(/** @type {CustomEvent} */ (e).detail) ? WAIT_MS : nextStep());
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
