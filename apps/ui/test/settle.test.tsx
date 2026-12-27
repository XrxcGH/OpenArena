// The second half of a double tap never answers a question that came up under the first (11L-33).
import { describe, expect, it, vi } from 'vitest';
import { SETTLE_MS, dropPress, moveClear } from '../src/shell/Settle.js';

const screen = { top: 40, bottom: 760 };
const box = { top: 300, bottom: 500 };
const answer = { left: 600, right: 760, top: 440, bottom: 480 };

describe('a dialog moves clear of the finger that opened it', () => {
  it('stays where it is when no answer is under the finger', () => {
    expect(moveClear({ x: 100, y: 460 }, [answer], box, screen)).toBe(0);
  });
  it('moves the shorter way until the answer is clear, and stays on the screen', () => {
    for (const y of [430, 445, 460, 478, 490]) {
      const dy = moveClear({ x: 700, y }, [answer], box, screen);
      expect(dy).not.toBe(0);
      expect(y > answer.top + dy && y < answer.bottom + dy).toBe(false);
      expect(box.top + dy).toBeGreaterThanOrEqual(screen.top);
      expect(box.bottom + dy).toBeLessThanOrEqual(screen.bottom);
    }
  });
  it('stays on the screen when there is no room, and leaves the wait to do it', () => {
    expect(moveClear({ x: 700, y: 460 }, [answer], { top: 45, bottom: 755 }, screen)).toBe(0);
  });
});

describe('the wait', () => {
  it('is longer than a double tap', () => expect(SETTLE_MS).toBeGreaterThanOrEqual(600));
  it('drops a press, and never a stop', () => {
    const press = (stop: boolean) => ({ target: { closest: () => (stop ? {} : null) }, preventDefault: vi.fn(), stopPropagation: vi.fn() });
    const answerPress = press(false);
    const stopPress = press(true);
    dropPress(answerPress as never);
    dropPress(stopPress as never);
    expect(answerPress.stopPropagation).toHaveBeenCalledOnce();
    expect(stopPress.stopPropagation).not.toHaveBeenCalled();
  });
});
