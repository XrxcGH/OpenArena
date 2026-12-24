// Bundles the Electron main and preload scripts to CommonJS.
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

// A test build takes its updates from a server on this computer (scripts/test-update.mjs). Never set for a release.
const test = process.env.OPENARENA_UPDATE_TEST_BUILD === '1';

const common = { bundle: true, platform: 'node', target: 'node20', format: 'cjs', sourcemap: true, external: ['electron'], logLevel: 'warning' };
await build({ ...common, entryPoints: ['src/main.ts'], outfile: 'dist/main.cjs', define: { __OPENARENA_UPDATE_TEST__: String(test) } });
if (readFileSync('dist/main.cjs', 'utf8').includes('OPENARENA_TEST_UPDATE_URL') !== test) throw new Error(test ? 'The update test hook is missing from the test build.' : 'The update test hook is in a normal build.');
await build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.cjs' });
console.log('desktop: dist/main.cjs, dist/preload.cjs');
