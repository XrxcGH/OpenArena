import { describe, expect, it } from 'vitest';
import { LoopLagMonitor } from '../src/watchdog.js';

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
