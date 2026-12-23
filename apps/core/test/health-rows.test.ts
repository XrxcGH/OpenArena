// The Sources rows in linked mode never send the desk to a manual entry page, because there is none.
import { describe, expect, it } from 'vitest';
import { blankEvent, initialState } from '@openarena/domain';
import { sourceRows } from '../src/desk/health.js';

describe('source rows in linked mode', () => {
  const rows = sourceRows(initialState(), { ...blankEvent(), fieldSystemMode: 'linked' }, [], 'FTC Live', 0);

  it('marks manual entry off and offers it as no fallback', () => {
    expect(rows.find((r) => r.id === 'manual')).toMatchObject({ state: 'off', says: expect.stringMatching(/no manual entry/) });
    expect(rows.map((r) => r.says).join(' ')).not.toMatch(/fallback|entered at the desk|Use manual entry/);
  });
});
