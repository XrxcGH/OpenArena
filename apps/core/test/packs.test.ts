import { describe, expect, it } from 'vitest';
import { BUILTIN, defaultPackFor, loadBuiltinData } from '../src/packs.js';

describe('built-in packs in the core', () => {
  it('loads every profile and pack with nothing refused', () => {
    expect(BUILTIN.refused).toEqual([]);
    expect(Object.keys(BUILTIN.profiles).sort()).toEqual(['fictional', 'frc', 'ftc', 'table-play']);
    expect(Object.keys(BUILTIN.packs).sort()).toEqual(['demo-fictional-ftc', 'fictional-demo', 'frc-2026-alliance-score', 'frc-2026-rebuilt', 'ftc-2026-27-biobuzz']);
  });

  it('starts an FTC event on the 2026-27 pack and a fictional event on the demo pack', () => {
    expect(defaultPackFor('ftc')?.gameName).toBe('BIOBUZZ');
    expect(defaultPackFor('fictional')?.packId).toBe('fictional-demo');
    expect(defaultPackFor('frc')?.packId).toBe('frc-2026-rebuilt');
    expect(defaultPackFor('nope')).toBeNull();
  });

  it('refuses a broken pack with a sentence instead of loading it', () => {
    const pack = structuredClone(BUILTIN.packs['ftc-2026-27-biobuzz']!) as unknown as Record<string, unknown>;
    (pack.clockAxis as { playSeconds: number }).playSeconds = 10;
    const loaded = loadBuiltinData(Object.values(BUILTIN.profiles), [pack]);
    expect(loaded.packs).toEqual({});
    expect(loaded.refused[0]).toMatch(/^Season pack ftc-2026-27-biobuzz: clockAxis.playSeconds playSeconds is 10/);
  });
});
