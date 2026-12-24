/**
 * For scripts/test-update.mjs only: a test build takes its updates from a
 * server on this computer. build.mjs leaves this file out of every normal
 * build, and scripts/dist-win.mjs checks that the packaged app has no trace
 * of it.
 */

import { GITHUB, type UpdateSource } from './updatePlan.js';

export function testSource(): UpdateSource {
  const base = process.env.OPENARENA_TEST_UPDATE_URL;
  if (!base) return GITHUB;
  const { origin } = new URL(base);
  return { api: `${origin}/releases`, one: (tag) => `${origin}/releases/tags/${tag}`, file: (tag, name) => `${origin}/download/${tag}/${name}`, allowed: (url) => url.origin === origin && url.hostname === '127.0.0.1' };
}
