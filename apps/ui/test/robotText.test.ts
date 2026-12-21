import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const files = [
  '../src/pages/Robot.tsx',
  '../src/pages/Settings.tsx',
  '../src/pages/robotApi.ts',
  '../../core/src/robot.ts',
  '../src/pages/robot/HubStatus.tsx',
  '../src/pages/robot/Bench.tsx',
  '../../core/src/bench/service.ts',
  '../../core/src/bench/report.ts',
  '../../core/src/bench/store.ts',
  '../../core/src/bench/wifi.ts',
  '../../../packages/domain/src/bench.ts',
  '../../../packages/robocol/src/bench/scripts.ts',
  '../../../packages/robocol/src/bench/session.ts',
].map((f) => ({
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
    // Operator buttons are sentence case: the label matches the event bar's Stop All (guide C4, 3.5).
    expect(page).toContain('<span aria-hidden="true">✕</span> Stop All');
    expect(page).not.toContain('STOP ALL');
  });

  it('Team STOP stays above the view switch, and Stop test never asks to confirm', () => {
    const page = files[0]!.text;
    expect(page.indexOf('Team STOP')).toBeLessThan(page.indexOf('robot-view-switch'));
    const bench = files.find((x) => x.f.endsWith('Bench.tsx'))!.text;
    expect(bench).not.toMatch(/confirm\(/);
    expect(bench).toContain("act('bench-abort')");
  });
});

describe('robot control empty state', () => {
  it('says off only when the setting is off, and stopped when the setting is on but nothing runs after a restart', async () => {
    const { robotEmptyTitle } = await import('../src/pages/Robot.js');
    const setting = (value: 'off' | 'test' | 'on') => ({ setting: { value, transport: null, acknowledgedUnverified: true, changedAt: null } });
    expect(robotEmptyTitle(setting('off'))).toBe('Robot control is off');
    expect(robotEmptyTitle(setting('test'))).toBe('Robot control stopped');
    expect(robotEmptyTitle(setting('on'))).toBe('Robot control stopped');
  });
});
