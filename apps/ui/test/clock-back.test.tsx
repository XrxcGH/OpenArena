import { afterEach, expect, it, vi } from 'vitest';
import type { OpenArenaState } from '@openarena/domain';
import { fetchState } from '../src/api.js';
import { clockBackSays } from '../src/shell/ClockBack.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('says that a running match started in the future, and nothing about any other match', () => {
  const at = Date.parse('2027-02-06T17:00:00Z');
  const matches = (state: string) => ({ matches: { byKey: { qm4: { state, startedAt: new Date(at).toISOString(), match: { matchKey: 'qm4', level: 'qualification', number: 4 } } } } }) as unknown as OpenArenaState;
  expect(clockBackSays(matches('running'), at - 90_000)).toContain('while Qualification 4 ran');
  expect(clockBackSays(matches('running'), at + 1000)).toBeNull();
  expect(clockBackSays(matches('running'), at - 500)).toBeNull();
  expect(clockBackSays(matches('posted'), at - 90_000)).toBeNull();
});

it('goes by the time of the core, so a page on a computer that is behind warns of nothing', async () => {
  const at = Date.parse('2027-02-06T17:00:00Z');
  const running = { matches: { byKey: { qm4: { state: 'running', startedAt: new Date(at).toISOString(), match: { matchKey: 'qm4', level: 'qualification', number: 4 } } } } };
  vi.useFakeTimers({ now: at - 90_000, toFake: ['Date'] });
  const answer = async (coreTime: number | null) => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(running), coreTime === null ? {} : { headers: { Date: new Date(coreTime).toUTCString() } }));
    const { state, coreNow } = await fetchState();
    return clockBackSays(state, coreNow);
  };
  expect(await answer(at + 1000)).toBeNull();
  expect(await answer(at - 90_000)).toContain('The clock of the OpenArena computer was set back while Qualification 4 ran');
  expect(await answer(null)).toBeNull();
});
