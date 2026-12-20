import { describe, expect, it } from 'vitest';
import demo from '@openarena/schemas/data/packs/demo-fictional-ftc.json';
import { clockView, formatClock, matchLengthSec, type Timing } from '../shared/clock.js';

const timing = { periods: demo.periods, clockAxis: demo.clockAxis } as unknown as Timing;
const start = Date.parse('2026-12-20T10:00:00.000-08:00');
const running = { state: 'running', startedAt: '2026-12-20T10:00:00.000-08:00', period: 'auto' };
const at = (sec: number) => clockView(timing, running, start + sec * 1000);

describe('match clock', () => {
  it('formats minutes and seconds and never goes negative', () => {
    expect(formatClock(150)).toBe('2:30');
    expect(formatClock(9)).toBe('0:09');
    expect(formatClock(-4)).toBe('0:00');
  });

  it('shows the full play time before the start', () => {
    const v = clockView(timing, { state: 'loaded', startedAt: null, period: null }, start);
    expect(v).toMatchObject({ text: '2:30', phase: 'pre' });
  });

  it('counts down through AUTO', () => {
    expect(at(0)).toMatchObject({ text: '2:30', phase: 'play', periodId: 'auto', periodLabel: 'AUTO', robotPhase: 'auto' });
    expect(at(0.4).text).toBe('2:30');
    expect(at(1).text).toBe('2:29');
    expect(at(29.5).text).toBe('2:01');
  });

  it('freezes the main clock in the skipped transition and counts the transition down', () => {
    const v = at(31);
    expect(v).toMatchObject({ phase: 'skip', periodId: 'transition', text: '2:00', skipText: '0:07', robotPhase: null });
    expect(at(37.2).text).toBe('2:00');
    expect(at(37.2).skipText).toBe('0:01');
  });

  it('resumes the main clock in TELEOP and ends at zero', () => {
    expect(at(38)).toMatchObject({ phase: 'play', periodId: 'teleop', text: '2:00' });
    expect(at(98).text).toBe('1:00');
    expect(at(157.5).text).toBe('0:01');
    expect(at(158)).toMatchObject({ phase: 'over', text: '0:00' });
    expect(matchLengthSec(timing)).toBe(158);
  });

  it('reads over once scoring starts and stopped after an abort', () => {
    expect(clockView(timing, { ...running, state: 'scoring' }, start + 60_000)).toMatchObject({ phase: 'over', text: '0:00' });
    expect(clockView(timing, { ...running, state: 'aborted' }, start + 60_000)).toMatchObject({ phase: 'stopped' });
  });

  it('counts up from the start with no season loaded', () => {
    expect(clockView(null, running, start + 65_000)).toMatchObject({ text: '1:05', phase: 'play', periodLabel: 'AUTO' });
    expect(clockView(null, { ...running, state: 'loaded', startedAt: null }, start)).toMatchObject({ text: '0:00', phase: 'pre' });
  });

  it('counts up on an up-counting axis', () => {
    const up: Timing = { periods: [{ id: 'match', label: 'MATCH', startSec: 0, endSec: 150, robotPhase: null }], clockAxis: { direction: 'up', zeroAt: 'matchStart', playSeconds: 150 } };
    expect(clockView(up, running, start + 61_900)).toMatchObject({ text: '1:01', phase: 'play' });
  });
});
