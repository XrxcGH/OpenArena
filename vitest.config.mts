import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  // Set by apps/desktop/build.mjs in a real build.
  define: { __OPENARENA_UPDATE_TEST__: 'false' },
  resolve: {
    // Workspace packages resolve to their TypeScript source, so tests need no prebuild.
    // Exact-match patterns keep subpaths such as @openarena/schemas/data/* on the package exports.
    alias: [
      { find: /^@openarena\/event-log$/, replacement: here('./packages/event-log/src/index.ts') },
      { find: /^@openarena\/schemas$/, replacement: here('./packages/schemas/src/index.ts') },
      { find: /^@openarena\/domain$/, replacement: here('./packages/domain/src/index.ts') },
      { find: /^@openarena\/robocol$/, replacement: here('./packages/robocol/src/index.ts') },
    ],
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.{ts,tsx}', 'surfaces/test/**/*.test.ts', 'scripts/test/**/*.test.mjs'],
    environment: 'node',
    // Tests that start a core take a few seconds alone, and more when every file runs at once.
    testTimeout: 20_000,
    // Opening and closing a browser, too.
    hookTimeout: 60_000,
    // One second is too short for a wait on a busy computer.
    expect: { poll: { timeout: 10_000 } },
  },
});
