import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    // Workspace packages resolve to their TypeScript source, so tests need no prebuild.
    // Exact-match patterns keep subpaths such as @fieldside/schemas/data/* on the package exports.
    alias: [
      { find: /^@fieldside\/event-log$/, replacement: here('./packages/event-log/src/index.ts') },
      { find: /^@fieldside\/schemas$/, replacement: here('./packages/schemas/src/index.ts') },
      { find: /^@fieldside\/domain$/, replacement: here('./packages/domain/src/index.ts') },
      { find: /^@fieldside\/robocol$/, replacement: here('./packages/robocol/src/index.ts') },
    ],
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.{ts,tsx}', 'surfaces/test/**/*.test.ts', 'scripts/test/**/*.test.mjs'],
    environment: 'node',
  },
});
