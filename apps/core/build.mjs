// Bundles the core into one CommonJS file so the desktop app needs no node_modules at runtime.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/core.cjs',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  conditions: ['fieldside-source'],
  // Optional native speedups for ws; ws works without them.
  external: ['bufferutil', 'utf-8-validate'],
  define: { __FIELDSIDE_VERSION__: JSON.stringify(pkg.version) },
  logLevel: 'warning',
});
console.log('core: dist/core.cjs');
