#!/usr/bin/env node
// Development: builds the core and desktop shell, starts the Vite dev server
// for the operator UI, and opens Electron pointed at it. Ctrl+C stops all.

import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const shell = process.platform === 'win32';

for (const ws of ['apps/core', 'apps/desktop']) {
  const r = spawnSync(npm, ['run', 'build', '-w', ws], { cwd: root, stdio: 'inherit', shell });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const children = [];
const run = (args, env = {}) => {
  const child = spawn(npm, args, { cwd: root, stdio: 'inherit', shell, env: { ...process.env, ...env } });
  children.push(child);
  child.on('exit', (code) => {
    for (const c of children) if (c !== child) c.kill();
    process.exit(code ?? 0);
  });
  return child;
};

run(['run', 'dev', '-w', 'apps/ui']);
run(['run', 'start', '-w', 'apps/desktop'], { OPENARENA_UI_DEV_URL: 'http://127.0.0.1:5173/app/', OPENARENA_EVENTS_DIR: join(root, 'openarena-data', 'events') });

process.on('SIGINT', () => {
  for (const c of children) c.kill();
});
