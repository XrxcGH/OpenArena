// Words that must match what this beta can do: linked mode reads no field system, and there is no diagnostics bundle.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MESSAGES, MODE_CHOICES, modeSwitchEffects, readinessItems, type ReadinessInput } from '../src/index.js';

const input = (over: Partial<ReadinessInput> = {}): ReadinessInput => ({ teams: 4, qualMatches: 0, published: false, lan: { listening: [], pending: [], problem: null }, codes: { scorer: true, official: true }, scorers: null, screens: null, backup: null, robot: { offered: false, setting: 'off' }, ...over });

describe('linked mode words', () => {
  it('has a ready check row in linked mode only', () => {
    expect(readinessItems(input({ linked: true })).find((x) => x.id === 'fieldSystem')).toMatchObject({ tone: 'warn', says: expect.stringMatching(/cannot read a field system/) });
    expect(readinessItems(input()).some((x) => x.id === 'fieldSystem')).toBe(false);
  });

  it('never promises that OpenArena reads or links to the field system', () => {
    const words = [MODE_CHOICES.find((c) => c.mode === 'linked')!.answer, ...modeSwitchEffects('linked', 'FTC Live')].join(' ');
    expect(words).not.toMatch(/links to it|only reads it/);
    expect(words).toMatch(/cannot read/);
  });
});

describe('no message asks for a diagnostics bundle', () => {
  it.each(['apps/core/src/main.ts', 'apps/core/src/http.ts', 'apps/core/src/robot.ts', 'apps/desktop/src/main.ts', 'packages/domain/src/messages.ts'])('%s', (file) => {
    expect(readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8')).not.toMatch(/diagnostics/i);
  });

  it('says where the files to send are', () => {
    expect(MESSAGES['boot.coreFailed'].todo).toMatch(/logs folder/);
  });
});
