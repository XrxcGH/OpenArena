#!/usr/bin/env node
// Demo mode: builds OpenArena, then runs the core on a fictional FTC
// scrimmage in a fresh folder of its own. Open the printed address for the
// operator UI; tablets on the same network use the addresses it lists.
// Ctrl+C stops it. Nothing here touches a real event or real codes.

import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const shell = process.platform === 'win32';

if (!process.argv.includes('--no-build')) {
  const r = spawnSync(npm, ['run', 'build'], { cwd: root, stdio: 'inherit', shell });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const core = spawn(process.execPath, [join(root, 'apps', 'core', 'dist', 'core.cjs')], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    OPENARENA_DEMO: '1',
    ...(process.argv.includes('--play-all') ? { OPENARENA_DEMO_PLAY: 'all' } : {}),
    OPENARENA_SURFACES_DIR: join(root, 'surfaces'),
    OPENARENA_UI_DIR: join(root, 'apps', 'ui', 'dist'),
  },
});
core.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => core.kill(sig));
