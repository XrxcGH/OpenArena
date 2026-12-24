import { expect, it } from 'vitest';
import type { OpenArenaState } from '@openarena/domain';
import { clockBackSays } from '../src/shell/ClockBack.js';

it('says that a running match started in the future, and nothing about any other match', () => {
  const at = Date.parse('2027-02-06T17:00:00Z');
  const matches = (state: string) => ({ matches: { byKey: { qm4: { state, startedAt: new Date(at).toISOString(), match: { matchKey: 'qm4', level: 'qualification', number: 4 } } } } }) as unknown as OpenArenaState;
  expect(clockBackSays(matches('running'), at - 90_000)).toContain('while Qualification 4 ran');
  expect(clockBackSays(matches('running'), at + 1000)).toBeNull();
  expect(clockBackSays(matches('running'), at - 500)).toBeNull();
  expect(clockBackSays(matches('posted'), at - 90_000)).toBeNull();
});
