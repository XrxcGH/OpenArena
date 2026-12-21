import { describe, expect, it } from 'vitest';
import { PadReader, padStatusWords, type PadEvent } from '../src/lib/gamepad.js';

const MAP = { start: 9, loadNext: 3 };
const buttons = (...down: number[]) => Array.from({ length: 16 }, (_, i) => down.includes(i));
const kinds = (events: PadEvent[]) => events.filter((e) => e.t !== 'press').map((e) => e.t);

describe('the gamepad reader', () => {
  it('loads once per press', () => {
    const r = new PadReader();
    expect(kinds(r.step(buttons(3), 0, true, MAP))).toEqual(['loadNext']);
    expect(kinds(r.step(buttons(3), 50, true, MAP))).toEqual([]);
    expect(kinds(r.step(buttons(), 100, true, MAP))).toEqual([]);
    expect(kinds(r.step(buttons(3), 150, true, MAP))).toEqual(['loadNext']);
  });

  it('starts once at 1000 ms, and needs a release before it can start again', () => {
    const r = new PadReader();
    expect(kinds(r.step(buttons(9), 0, true, MAP))).toEqual(['startHold']);
    expect(kinds(r.step(buttons(9), 999, true, MAP))).toEqual([]);
    expect(kinds(r.step(buttons(9), 1000, true, MAP))).toEqual(['start']);
    expect(kinds(r.step(buttons(9), 3000, true, MAP))).toEqual([]);
    expect(kinds(r.step(buttons(), 3050, true, MAP))).toEqual([]);
    expect(kinds(r.step(buttons(9), 3100, true, MAP))).toEqual(['startHold']);
  });

  it('cancels a start released at 999 ms', () => {
    const r = new PadReader();
    r.step(buttons(9), 0, true, MAP);
    expect(r.holdProgress(500)).toBe(0.5);
    expect(kinds(r.step(buttons(), 999, true, MAP))).toEqual(['startCanceled']);
    expect(r.holdProgress(999)).toBeNull();
  });

  it('pauses when OpenArena is not in front, clears the hold, and does not count a button still down on return', () => {
    const r = new PadReader();
    r.step(buttons(9), 0, true, MAP);
    expect(kinds(r.step(buttons(9), 500, false, MAP))).toEqual(['startCanceled', 'paused']);
    expect(kinds(r.step(buttons(9), 2000, true, MAP))).toEqual([]);
    expect(kinds(r.step(buttons(9), 4000, true, MAP))).toEqual([]);
  });

  it('does nothing with no mapping, but still shows presses', () => {
    const r = new PadReader();
    expect(r.armed).toBe(false);
    expect(r.step(buttons(4), 0, true, { start: null, loadNext: null })).toEqual([{ t: 'press', index: 4 }]);
    expect(r.armed).toBe(true);
  });

  it('a refused start ends the hold with no start and no cancel', () => {
    const r = new PadReader();
    r.step(buttons(9), 0, true, MAP);
    r.cancelHold();
    expect(kinds(r.step(buttons(9), 1500, true, MAP))).toEqual([]);
    expect(kinds(r.step(buttons(), 1600, true, MAP))).toEqual([]);
  });

  it('names its arming states', () => {
    expect(padStatusWords({ id: null, armed: false, focused: true, lastPress: null })).toBe('Not connected');
    expect(padStatusWords({ id: 'Pad', armed: false, focused: true, lastPress: null })).toBe('Not armed: press any button on it');
    expect(padStatusWords({ id: 'Pad', armed: true, focused: true, lastPress: null })).toBe('Armed while OpenArena is in front');
    expect(padStatusWords({ id: 'Pad', armed: true, focused: false, lastPress: null })).toBe('Paused: OpenArena is not in front');
  });
});
