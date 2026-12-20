import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const files = ['../src/pages/Robot.tsx', '../src/pages/Settings.tsx', '../src/pages/robotApi.ts', '../../core/src/robot.ts'].map((f) => ({
  f,
  text: readFileSync(new URL(f, import.meta.url), 'utf8'),
}));

describe('robot control wording', () => {
  it('never claims robot control is safe, and uses no em or en dashes', () => {
    for (const { f, text } of files) {
      const claims = text.split('\n').filter((l) => /\bsafe(ly|ty)?\b/i.test(l) && !/safety test stages|robot or a person safe\.$/i.test(l));
      expect(claims, f).toEqual([]);
      expect(text, f).not.toMatch(/[\u2013\u2014]/);
    }
  });

  it('Stop All and Disable never ask to confirm', () => {
    const page = files[0]!.text;
    expect(page).not.toMatch(/confirm\(/);
    expect(page).toContain('STOP ALL');
  });
});
