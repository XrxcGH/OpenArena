import { describe, expect, it, vi } from 'vitest';
import { initialState } from '@openarena/domain';
import { LoopLagMonitor, runningMatches, startHeartbeat } from '../src/watchdog.js';

describe('the heartbeat', () => {
  it('names the matches that run, as people read them', () => {
    const state = initialState();
    const match = (matchKey: string, number: number, s: string) => ({ match: { matchKey, level: 'qualification', number }, state: s });
    state.matches.byKey = { qm3: match('qm3', 3, 'posted'), qm4: match('qm4', 4, 'running'), qm5: match('qm5', 5, 'loaded') } as never;
    vi.useFakeTimers();
    try {
      const beats: unknown[] = [];
      const stop = startHeartbeat((b) => beats.push(b), new LoopLagMonitor(), () => 7, () => false, () => runningMatches(state));
      vi.advanceTimersByTime(1000);
      stop();
      expect(beats).toEqual([expect.objectContaining({ t: 'heartbeat', lastSeq: 7, restartLoses: false, running: ['Qualification 4'] })]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a heartbeat that cannot tell what an update waits for', () => {
  it('is sent without it, so the desktop app keeps this core', () => {
    vi.useFakeTimers();
    try {
      const beats: Array<{ update?: unknown }> = [];
      const stop = startHeartbeat((b) => beats.push(b), new LoopLagMonitor(), () => 7, () => false, () => [], 1000, () => {
        throw new Error('a damaged bracket');
      });
      vi.advanceTimersByTime(3000);
      stop();
      expect(beats).toHaveLength(3);
      expect(beats[0]).not.toHaveProperty('update');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('event loop lag', () => {
  it('lets one spike stop warning after 10 minutes, and keeps the lifetime worst', () => {
    let t = 0;
    const m = new LoopLagMonitor(500, () => t);
    m.start();
    m.stop();
    // The first tick is expected at 500 ms; it lands 562 ms late.
    t = 1062;
    m.tick();
    expect(m.lagMs).toBe(562);
    expect(m.maxLagMs).toBe(562);
    let most = 0;
    for (let i = 0; i < (11 * 60_000) / 500; i += 1) {
      t += 500;
      m.tick();
      most = Math.max(most, m.bucketCount);
    }
    expect(m.maxLagMs).toBeLessThanOrEqual(5);
    expect(m.lifetimeMaxLagMs).toBe(562);
    expect(most).toBeLessThanOrEqual(11);
  });

  it('still warns while the spike is inside the window', () => {
    let t = 0;
    const m = new LoopLagMonitor(500, () => t);
    m.start();
    m.stop();
    t = 800;
    m.tick();
    for (let i = 0; i < 9 * 120; i += 1) {
      t += 500;
      m.tick();
    }
    expect(m.maxLagMs).toBe(300);
  });
});
