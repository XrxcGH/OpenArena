// Bundles the core into one CommonJS file so the desktop app needs no node_modules at runtime.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// The bench gate keys on the robot code itself: a digest of every robot source file, so a rebuild with robot changes re-locks every hub.
function robotDigest() {
  const root = new URL('../../', import.meta.url);
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.ts')) files.push(p);
    }
  };
  for (const d of ['packages/robocol/src', 'apps/core/src/bench']) walk(fileURLToPath(new URL(d, root)));
  for (const f of ['apps/core/src/robot.ts', 'packages/domain/src/robot.ts', 'packages/domain/src/bench.ts']) files.push(fileURLToPath(new URL(f, root)));
  const h = createHash('sha256');
  for (const f of files) h.update(readFileSync(f, 'utf8').replace(/\r\n/g, '\n'));
  return h.digest('hex').slice(0, 12);
}

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/core.cjs',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  conditions: ['openarena-source'],
  // Optional native speedups for ws; ws works without them.
  external: ['bufferutil', 'utf-8-validate'],
  define: { __OPENARENA_VERSION__: JSON.stringify(pkg.version), __OPENARENA_ROBOT_DIGEST__: JSON.stringify(robotDigest()) },
  logLevel: 'warning',
});
console.log('core: dist/core.cjs');
