import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { opModeWords } from '../src/pages/robotApi.js';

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
  it('says Stopped for the stop OpMode', () => {
    expect(opModeWords({ name: '$Stop$Robot$', state: 'running' })).toBe('Stopped');
    expect(opModeWords({ name: 'Auto Near', state: 'init' })).toBe('Auto Near (INIT)');
  });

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
    expect(page).toContain('<Icon name="stop" size={18} /> Stop All');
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

describe('the robot tile link line', () => {
  const view = (o: Partial<{ link: string; linkFreshness: 'fresh' | 'stale' | 'lost' | 'never'; rttMs: number | null; silent: boolean }> = {}) => ({ link: 'paired', linkFreshness: 'fresh' as const, rttMs: 12.4, silent: false, ...o });

  it('is good only while OpenArena holds the robot over a fresh link', async () => {
    const { robotLink } = await import('../src/pages/Robot.js');
    expect(robotLink(view())).toEqual({ ok: true, text: 'Paired (12 ms)' });
    for (const link of ['idle', 'pairing', 'rejected', 'versionMismatch', 'silent', 'halted', 'somethingNew']) expect(robotLink(view({ link })).ok, link).toBe(false);
    for (const linkFreshness of ['stale', 'lost', 'never'] as const) expect(robotLink(view({ linkFreshness })).ok, linkFreshness).toBe(false);
    expect(robotLink(view({ silent: true })).ok).toBe(false);
  });

  it('stays the same while another Driver Station holds the robot and answers once a second', async () => {
    const { robotLink } = await import('../src/pages/Robot.js');
    const seen = (['fresh', 'stale', 'lost', 'fresh'] as const).map((linkFreshness, i) => robotLink(view({ link: 'rejected', linkFreshness, rttMs: i })));
    expect(new Set(seen.map((x) => JSON.stringify(x))).size).toBe(1);
    expect(seen[0]).toEqual({ ok: false, text: 'Refused: another Driver Station holds the hub' });
  });

  it('knows a word for every link state the core sends', async () => {
    const { robotLink } = await import('../src/pages/Robot.js');
    const link = readFileSync(new URL('../../../packages/robocol/src/link.ts', import.meta.url), 'utf8');
    const states = [.../export type LinkState = ([^;]+);/.exec(link)![1]!.matchAll(/'(\w+)'/g)].map((m) => m[1]!);
    expect(states.length).toBeGreaterThan(5);
    for (const s of states) expect(robotLink(view({ link: s })).text, s).not.toBe(s);
  });

  it('draws the tile from that line, never from packet age alone', () => {
    expect(files[0]!.text).toContain("link.ok ? 'link-ok' : 'link-bad'");
    expect(files[0]!.text).not.toMatch(/linkFreshness === 'fresh' \? /);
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
