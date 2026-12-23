import { describe, expect, it } from 'vitest';
import { PAGE_RELOAD_DELAY_MS, PageGuard, pageStoppedWords } from '../src/pageGuard.js';
import { RESTART_LIMIT, RESTART_WINDOW_MS, RestartBudget } from '../src/supervisor.js';

function setup() {
  let now = 0;
  let waiting: Array<{ at: number; fn: () => void }> = [];
  const did: string[] = [];
  const timers = {
    setTimeout: (fn: () => void, ms: number) => {
      const t = { at: now + ms, fn };
      waiting.push(t);
      return t;
    },
    clearTimeout: (t: unknown) => void (waiting = waiting.filter((x) => x !== t)),
  };
  const guard = new PageGuard(() => did.push('load'), () => did.push('gave up'), timers, () => new RestartBudget(undefined, undefined, () => now));
  const advance = (ms: number) => {
    now += ms;
    const due = waiting.filter((t) => t.at <= now);
    waiting = waiting.filter((t) => t.at > now);
    for (const t of due) t.fn();
  };
  return { guard, did, advance };
}

describe('a window whose page process ended', () => {
  it('loads its page again, a limited number of times, then says so once', () => {
    const { guard, did, advance } = setup();
    for (let i = 0; i < RESTART_LIMIT; i += 1) {
      guard.gone();
      advance(PAGE_RELOAD_DELAY_MS);
    }
    expect(did).toEqual(Array(RESTART_LIMIT).fill('load'));
    guard.gone();
    guard.gone();
    advance(PAGE_RELOAD_DELAY_MS);
    expect(did).toEqual([...Array(RESTART_LIMIT).fill('load'), 'gave up']);
    expect(guard.gaveUp).toBe(true);
  });

  it('loads it once for one end that is told twice, and forgets ends that are long ago', () => {
    const { guard, did, advance } = setup();
    guard.gone();
    guard.gone();
    advance(PAGE_RELOAD_DELAY_MS);
    expect(did).toEqual(['load']);
    for (let i = 0; i < RESTART_LIMIT * 2; i += 1) {
      advance(RESTART_WINDOW_MS);
      guard.gone();
      advance(PAGE_RELOAD_DELAY_MS);
    }
    expect(did).not.toContain('gave up');
  });

  it('loads it at once when a person asks, and by itself again after that', () => {
    const { guard, did, advance } = setup();
    for (let i = 0; i <= RESTART_LIMIT; i += 1) {
      guard.gone();
      advance(PAGE_RELOAD_DELAY_MS);
    }
    did.length = 0;
    guard.again();
    expect(did).toEqual(['load']);
    guard.gone();
    advance(PAGE_RELOAD_DELAY_MS);
    expect(did).toEqual(['load', 'load']);
  });

  it('says that the match goes on, how to stop the robots, and what to do', () => {
    const { detail } = pageStoppedWords(null, 'F13');
    expect(detail).toContain('a match that is running goes on');
    expect(detail).toContain('The Stop All key, F13, still works.');
    expect(detail).toContain('Press Load it again.');
    expect(pageStoppedWords(null, null).detail).toContain('Use the emergency stop at the field');
    expect(pageStoppedWords('Audience', null).message).toContain('Audience');
  });
});
