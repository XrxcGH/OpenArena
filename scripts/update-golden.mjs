#!/usr/bin/env node
// Rewrites the golden all-in-one logs under packages/event-log/fixtures/golden/
// from demo mode. Review the diff before committing it.
import { spawnSync } from 'node:child_process';

const result = spawnSync('npx', ['vitest', 'run', 'packages/domain/test/golden.test.ts'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, UPDATE_GOLDEN: '1' },
});
process.exit(result.status ?? 1);
