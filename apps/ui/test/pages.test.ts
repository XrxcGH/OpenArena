import { describe, expect, it } from 'vitest';
import { PAGES } from '../src/pages/index.js';

describe('page registry', () => {
  it('has unique ids and labels', () => {
    expect(new Set(PAGES.map((p) => p.id)).size).toBe(PAGES.length);
    expect(new Set(PAGES.map((p) => p.label)).size).toBe(PAGES.length);
  });
});
