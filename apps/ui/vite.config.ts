import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const core = process.env.OPENARENA_CORE_URL ?? 'http://127.0.0.1:8720';

export default defineConfig({
  base: '/app/',
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^@openarena\/event-log$/, replacement: here('../../packages/event-log/src/index.ts') },
      { find: /^@openarena\/schemas$/, replacement: here('../../packages/schemas/src/index.ts') },
      { find: /^@openarena\/domain$/, replacement: here('../../packages/domain/src/index.ts') },
      // Brand tokens and fonts live with the surfaces, so the desk and every screen load one copy.
      { find: /^@brand\//, replacement: `${here('../../surfaces/shared/brand')}/` },
    ],
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    fs: { allow: [here('../..')] },
    proxy: {
      '/api': core,
      '/ws': { target: core.replace(/^http/, 'ws'), ws: true },
      '/cert': core,
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    // No inline scripts or third-party loads: the core serves a strict CSP.
    assetsInlineLimit: 0,
  },
});
