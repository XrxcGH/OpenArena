import { describe, expect, it } from 'vitest';
import { restartRefusal } from '../src/restartRefusal.js';

const core = (armed: boolean, emergency: unknown) =>
  (async (url: string) => ({ json: async () => (url.endsWith('/api/backup') ? { staged: { armed } } : { alerts: { emergency } }) })) as unknown as typeof fetch;

describe('restartRefusal', () => {
  it('refuses only a prepared restore with the emergency banner up', async () => {
    expect(await restartRefusal('http://x', 's', core(true, { kind: 'shelter' }))).toMatch(/^The emergency banner is up\./);
    expect(await restartRefusal('http://x', 's', core(true, null))).toBeNull();
    expect(await restartRefusal('http://x', 's', core(false, { kind: 'shelter' }))).toBeNull();
  });
});
