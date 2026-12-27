/**
 * The head referee panel holds its rebuild while a finger is down or a text
 * box has focus (audit medium 14, referee half), and runs it once after.
 */
import { describe, expect, it } from 'vitest';
import { SETTLE_MS, TWICE_MS, isDouble, isTyping, touchGuard } from '../shared/guard.js';

type El = { tagName: string; type?: string };

function fakes() {
  const handlers = new Map<string, Array<() => void>>();
  const on = (prefix: string) => (type: string, fn: () => void) => {
    const k = `${prefix}:${type}`;
    handlers.set(k, [...(handlers.get(k) ?? []), fn]);
  };
  const inside = new Set<El>();
  const root = { addEventListener: on('root'), contains: (el: El) => inside.has(el) };
  const doc = { addEventListener: on('doc'), activeElement: null as El | null };
  const fire = (k: string) => {
    for (const fn of handlers.get(k) ?? []) fn();
  };
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const later = (fn: () => void, ms: number) => {
    timers.push({ fn, ms });
  };
  const runTimers = () => {
    for (const t of timers.splice(0)) t.fn();
  };
  let draws = 0;
  const guard = touchGuard(root, doc, () => (draws += 1), later);
  return { root, doc, inside, fire, timers, runTimers, guard, draws: () => draws };
}

describe('touchGuard', () => {
  it('holds while the pointer is down and redraws once after it lifts', () => {
    const f = fakes();
    f.fire('root:pointerdown');
    expect(f.guard.busy()).toBe(true);
    expect(f.guard.busy()).toBe(true);
    f.fire('doc:pointerup');
    expect(f.timers.map((t) => t.ms)).toEqual([SETTLE_MS]);
    f.runTimers();
    expect(f.draws()).toBe(1);
    f.fire('doc:pointercancel');
    f.runTimers();
    expect(f.draws()).toBe(1);
  });

  it('holds while a text box inside the page has focus', () => {
    const f = fakes();
    for (const el of [{ tagName: 'INPUT', type: 'text' }, { tagName: 'TEXTAREA' }, { tagName: 'INPUT', type: 'number' }]) {
      f.inside.add(el);
      f.doc.activeElement = el;
      expect(f.guard.busy()).toBe(true);
    }
    // A text box outside the page does not hold it.
    f.doc.activeElement = { tagName: 'INPUT', type: 'text' };
    expect(f.guard.busy()).toBe(false);
  });

  it('never holds for a select or a button', () => {
    const f = fakes();
    for (const el of [{ tagName: 'SELECT' }, { tagName: 'BUTTON' }, { tagName: 'INPUT', type: 'checkbox' }]) {
      f.inside.add(el);
      f.doc.activeElement = el;
      expect(f.guard.busy()).toBe(false);
    }
    expect(isTyping(null)).toBe(false);
  });

  it('settles on focusout, and draws nothing when nothing was held', () => {
    const f = fakes();
    f.fire('root:focusout');
    f.runTimers();
    expect(f.draws()).toBe(0);
    const box = { tagName: 'INPUT', type: 'text' };
    f.inside.add(box);
    f.doc.activeElement = box;
    expect(f.guard.busy()).toBe(true);
    f.doc.activeElement = null;
    f.fire('root:focusout');
    f.runTimers();
    expect(f.draws()).toBe(1);
  });
});

describe('a double tap', () => {
  const tap = (at: number, x = 100, again = '') => ({ x, y: 100, at, again });
  it('is one tap, on any button, and quick taps in a row stay one', () => {
    expect(isDouble(null, tap(0))).toBe(false);
    expect(isDouble(tap(0), tap(TWICE_MS - 1, 110))).toBe(true);
    expect(isDouble(tap(0), tap(TWICE_MS))).toBe(false);
    expect(isDouble(tap(0), tap(100, 200))).toBe(false);
  });
  it('counts twice only on the same counter', () => {
    expect(isDouble(tap(0, 100, 'red+'), tap(100, 100, 'red+'))).toBe(false);
    expect(isDouble(tap(0, 100, 'red+'), tap(100, 100, 'blue+'))).toBe(true);
    expect(isDouble(tap(0, 100, 'red+'), tap(100))).toBe(true);
    // Small keys side by side: the first one still stands where it was, so the second tap was meant for its neighbor.
    expect(isDouble(tap(0, 100, 'key1'), tap(100, 130, 'key4'), true)).toBe(false);
    expect(isDouble(tap(0, 100, 'key1'), tap(100), true)).toBe(true);
  });
});
