// Loaded into the core of a simulated day by scripts/sim-day.mjs, never by the app: it times each look of the autopilot,
// and makes looks slow while the file SIM_DAY_SLOW exists.
const vm = require('node:vm');
const { existsSync, writeFileSync } = require('node:fs');
const { SIM_DAY_SLOW: slow, SIM_DAY_LOOKS: file } = process.env;
const at = Symbol.for('openarena.autopilot');
const real = vm.runInThisContext;
const looks = [];
vm.runInThisContext = (code, options) => {
  const look = globalThis[at];
  if (typeof look !== 'function') return real(code, options);
  const slowed = existsSync(slow);
  if (slowed)
    globalThis[at] = () => {
      for (const from = performance.now(); performance.now() - from < 700; );
      look();
    };
  const from = performance.now();
  try {
    return real(code, options);
  } finally {
    if (!slowed) looks.push(Math.round((performance.now() - from) * 10) / 10);
  }
};
process.on('exit', () => looks.length > 0 && writeFileSync(`${file}-${process.pid}.json`, JSON.stringify(looks)));
