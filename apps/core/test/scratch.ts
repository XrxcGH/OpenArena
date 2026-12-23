import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { startCore, type RunningCore } from '../src/core.js';

/** Folders and cores one test makes for itself, closed and removed when it ends. */
export function scratch() {
  const dirs: string[] = [];
  const cores: RunningCore[] = [];
  afterEach(async () => {
    for (const c of cores.splice(0)) await c.close();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  return {
    dir(name: string): string {
      const d = mkdtempSync(join(tmpdir(), `openarena-${name}-`));
      dirs.push(d);
      return d;
    },
    async start(...args: Parameters<typeof startCore>): Promise<RunningCore> {
      const c = await startCore(...args);
      cores.push(c);
      return c;
    },
  };
}
