// @ts-check
/**
 * Loads the page again when its own script did not arrive, or never got an
 * answer, such as while the network changed. Nothing of the page runs then, so nothing else could. A
 * classic script, first in <head>: it has to be here before the others.
 */
(() => {
  const WAIT_MS = 3000;
  // As in client.js, for a script that arrives and fails each time: this file can ask no other one.
  const STEPS_MS = [WAIT_MS, 10000, 30000, 60000];
  const QUIET_MS = 600000;
  const KEY = 'openarena.again';
  /** How long the files of a page may bring nothing new. Twice as long each time in a row, so a slow network gets there too. */
  const SILENT_MS = 20000;
  const SILENT_KEY = 'openarena.silent';
  const CHECK_MS = 1000;
  let waits = false;
  const again = (ms = WAIT_MS) => {
    setTimeout(async () => {
      try {
        // Only once OpenArena answers: the browser's own error page never comes back.
        const page = await fetch(location.pathname, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
        if (!waits) return;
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
  // A request on a connection that died gets no answer and no error for minutes. So the page looks at whether its files still arrive.
  let opening = true;
  let later = false;
  let silent = false;
  let files = 0;
  let heard = Date.now();
  let checked = heard;
  const arrived = () => performance.getEntriesByType('resource').filter((r) => /\.(js|css)$/.test(r.name)).length;
  /** How many times in a row the files went silent, not long ago. @param {number} [set] */
  const times = (set) => {
    try {
      if (set !== undefined) sessionStorage.setItem(SILENT_KEY, JSON.stringify({ count: set, at: Date.now() }));
      const last = JSON.parse(sessionStorage.getItem(SILENT_KEY) ?? 'null');
      return last && Date.now() - last.at < QUIET_MS ? last.count : 0;
    } catch {
      return 0;
    }
  };
  setInterval(() => {
    const at = Date.now();
    const n = arrived();
    // A look that comes late: the device slept.
    if (!opening || waits || n !== files || at - checked > CHECK_MS * 3) heard = at;
    files = n;
    checked = at;
    if (at - heard < SILENT_MS * 2 ** Math.min(times(), 3)) return;
    times(times() + 1);
    waits = silent = true;
    again();
  }, CHECK_MS);
  const asks = () => {
    opening = later = true;
    heard = Date.now();
  };
  const here = () => {
    opening = false;
    // It came after all: nothing to load again.
    if (silent) waits = silent = false;
  };
  window.addEventListener('openarena:asks', asks);
  window.addEventListener('openarena:here', () => {
    here();
    times(0);
  });
  // Fires once the page's own script has run. What it asks for while it runs goes on opening. It may still ask for more later, so the count stays.
  window.document?.addEventListener('load', (e) => {
    if (e.target instanceof HTMLScriptElement && e.target.type === 'module' && !later) here();
  }, true);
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
