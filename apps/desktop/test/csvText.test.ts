import { describe, expect, it } from 'vitest';
import { csvText } from '../src/csvText.js';

describe('csvText', () => {
  it('reads UTF-8, and a windows-1252 file from Excel', () => {
    expect(csvText(new TextEncoder().encode('\u00c9quipe'))).toBe('\u00c9quipe');
    expect(csvText(Uint8Array.of(0xc9, 0x71))).toBe('\u00c9q');
  });
});
