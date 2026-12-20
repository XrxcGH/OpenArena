import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '@fieldside/domain';

const client = readFileSync(new URL('../../../surfaces/shared/client.js', import.meta.url), 'utf8');

describe('surface client lines', () => {
  it('match the message catalog word for word', () => {
    for (const id of ['surface.connecting', 'surface.reconnecting', 'surface.restarted', 'surface.noMatch'] as const) {
      expect(client).toContain(MESSAGES[id].what);
      expect(client).toContain(MESSAGES[id].todo);
    }
  });
});
