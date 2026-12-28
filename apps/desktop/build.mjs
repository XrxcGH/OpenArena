// Bundles the Electron main and preload scripts to CommonJS.
import { cpSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { USUAL } from '../../scripts/simulator/programs.mjs';

// A test build takes its updates from a server on this computer (scripts/test-update.mjs). Never set for a release.
const test = process.env.OPENARENA_UPDATE_TEST_BUILD === '1';

const common = { bundle: true, platform: 'node', target: 'node20', format: 'cjs', sourcemap: true, external: ['electron'], logLevel: 'warning' };
await build({ ...common, entryPoints: ['src/main.ts'], outfile: 'dist/main.cjs', define: { __OPENARENA_UPDATE_TEST__: String(test) } });
if (readFileSync('dist/main.cjs', 'utf8').includes('OPENARENA_TEST_UPDATE_URL') !== test) throw new Error(test ? 'The update test hook is missing from the test build.' : 'The update test hook is in a normal build.');
await build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.cjs' });
// The event simulator: one file, with its pages and the profiles it plays next to it. It is packed beside the app, not in it.
const simulator = '../../scripts/simulator';
await build({ bundle: true, platform: 'node', target: 'node20', format: 'esm', logLevel: 'warning', entryPoints: [`${simulator}/app.mjs`], outfile: 'dist/simulator/app.mjs' });
cpSync(`${simulator}/page`, 'dist/simulator/page', { recursive: true });
for (const id of Object.keys(USUAL)) cpSync(`../../packages/schemas/data/profiles/${id}.json`, `dist/simulator/profiles/${id}.json`);
console.log('desktop: dist/main.cjs, dist/preload.cjs, dist/simulator');
