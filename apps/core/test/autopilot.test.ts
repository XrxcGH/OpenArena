/** The autopilot next to the desk: the marks, a restart, a chooser that fails, a ceremony, and a delay. */

import { describe, expect, it, vi } from 'vitest';
import { AGAIN_MS, LOOK_FREE_MS, LOOK_MS, NORMAL_MS } from '../src/autopilot.js';
import { EVERY_ON, MIN, autoWorld } from './auto-world.js';

const T = Date.parse('2027-03-13T10:00:00-08:00');
/** Six matches, 7 minutes apart, and the first one played. */
function playing(more: Parameters<typeof autoWorld>[1] = {}) {
  const x = autoWorld(T, more);
  const keys = Array.from({ length: 6 }, (_, i) => x.add(i + 1, T + (i + 1) * 7 * MIN));
  x.crowd.tick();
  const play = (key: string) => {
    x.load(key);
    x.step(5);
    x.start(key);
    x.step(150);
    x.set(key, 'scoring');
    x.step(5);
    x.set(key, 'committed');
    x.step(5);
    x.post(key);
    x.step(31);
  };
  return { ...x, get crowd() { return x.box.crowd; }, keys, play };
}
/** Steps until this is true, and how many seconds that took. */
const until = (x: { step: () => void }, what: () => boolean, most = 1200) => {
  for (let i = 1; i <= most; i += 1) {
    x.step();
    if (what()) return i;
  }
  return Infinity;
};
const autoItem = (x: ReturnType<typeof playing>) => x.crowd.live().auto?.main['']?.item ?? null;

describe('the autopilot', () => {
  it('chooses nothing while it is off', () => {
    const x = playing({ crowd: { on: EVERY_ON } });
    x.play(x.keys[0]!);
    expect(x.crowd.live()).not.toHaveProperty('auto');
    expect(x.order().auto).toBeNull();
    expect(x.crowd.strip()).toMatchObject({ autopilot: false, then: null, paused: null });
    expect(x.mark({ autopilot: true })).toBeNull();
    expect(x.crowd.live().auto).toBeDefined();
    x.mark({ autopilot: false });
    expect(x.crowd.live()).not.toHaveProperty('auto');
  });

  it('shows an item with an end, and SKIP takes it away or lets the next one wait', () => {
    const x = playing();
    x.play(x.keys[0]!);
    expect(until(x, () => autoItem(x) !== null)).toBeLessThan(200);
    const item = autoItem(x)!;
    expect(item.until).toBeGreaterThan(x.w.now);
    expect(x.order()).toMatchObject({ kind: 'item', item: { n: item.n } });
    expect(x.crowd.skip()).toMatchObject({ ok: true });
    expect(x.order().kind).toBe('turns');
    x.step();
    const { then } = x.crowd.strip();
    expect(then).not.toBeNull();
    x.crowd.skip();
    expect(x.crowd.strip().then).not.toEqual(then);
  });

  it('keeps what is pinned until a match starts, and Up next with no question', () => {
    const x = playing();
    expect(x.order().kind).toBe('turns');
    expect(x.crowd.pin()).toMatchObject({ ok: false, says: 'NOTHING TO PIN' });
    x.play(x.keys[0]!);
    until(x, () => autoItem(x) === null && x.order().kind === 'turns');
    expect(x.crowd.pin()).toMatchObject({ ok: true, item: { id: 'upNext', pin: true } });
    x.step(1200);
    expect(x.order()).toMatchObject({ kind: 'item', item: { id: 'upNext' } });
    x.crowd.unpin();
    expect(x.order().kind).not.toBe('match');
    expect(x.crowd.live().item).toBeNull();
    until(x, () => autoItem(x) !== null);
    x.crowd.pin();
    const { n, until: end } = x.crowd.live().item!;
    expect(end - x.w.now).toBe(200_000);
    expect(x.crowd.keep({ n }).ok).toBe(true);
    x.start(x.keys[1]!);
    expect(x.crowd.live().item).toBeNull();
  });

  it('waits when the clock of the computer jumps', () => {
    const x = playing();
    x.play(x.keys[0]!);
    x.w.now += 10 * MIN;
    x.step();
    expect(x.crowd.strip()).toMatchObject({ clock: true, paused: expect.any(Number) });
    x.mark({ pause: false });
    expect(x.crowd.strip()).toMatchObject({ clock: false, paused: null });
  });
});

describe('a restart', () => {
  it('brings no item and no pin back, and the marks as they were', () => {
    const x = playing();
    x.play(x.keys[0]!);
    until(x, () => autoItem(x) !== null);
    x.crowd.pin();
    x.mark({ pause: true });
    const { paused } = x.crowd.strip();
    x.step(60);
    x.restart();
    expect(x.crowd.live().item).toBeNull();
    expect(autoItem(x)).toBeNull();
    expect(x.crowd.strip()).toMatchObject({ autopilot: true, paused });
    x.mark({ pause: false });
    x.mark({ hold: true });
    x.restart();
    expect(x.crowd.strip()).toMatchObject({ paused: null, held: expect.any(Number) });
  });

  it('keeps the pause of an emergency, and a ceremony that ended stays ended', () => {
    const x = playing();
    x.raise();
    x.step();
    x.clear();
    x.step(20);
    expect(x.crowd.strip().paused).not.toBeNull();
    x.restart();
    expect(x.crowd.strip().paused).not.toBeNull();
    x.mark({ pause: false });
    x.restart();
    expect(x.crowd.strip().paused).toBeNull();
    x.mark({ ceremony: true });
    x.restart();
    expect(x.order().kind).toBe('ceremony');
    x.mark({ ceremony: false });
    x.restart();
    expect(x.order().kind).toBe('turns');
  });
});

describe('a chooser that fails', () => {
  /** How long a start, a stop and a saved score take beside it. */
  const work = (x: ReturnType<typeof playing>) => {
    const from = performance.now();
    x.start(x.keys[1]!);
    x.set(x.keys[1]!, 'aborted');
    x.set(x.keys[1]!, 'committed');
    x.post(x.keys[1]!);
    return performance.now() - from;
  };

  it('is switched off when it throws, and the screens turn by themselves', () => {
    const told = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const x = playing();
    x.load(x.keys[1]!);
    x.w.inLook = () => {
      throw new Error('broken');
    };
    x.step();
    x.w.inLook = null;
    expect(told).toHaveBeenCalledOnce();
    expect(x.crowd.live()).not.toHaveProperty('auto');
    expect(x.crowd.strip()).toMatchObject({ autopilot: true, failed: true });
    expect(work(x)).toBeLessThan(LOOK_MS);
    x.mark({ autopilot: true });
    expect(x.crowd.strip().failed).toBe(false);
    expect(x.crowd.live().auto).toBeDefined();
    told.mockRestore();
  });

  it('never holds up a match when it hangs: one short look, and then it waits for the end of the match', () => {
    const told = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const x = playing({ lookMs: LOOK_MS });
    x.load(x.keys[1]!);
    x.step();
    let looks = 0;
    x.w.inLook = () => {
      looks += 1;
      for (;;);
    };
    // The events themselves never wait for it.
    expect(work(x)).toBeLessThan(LOOK_MS);
    x.load(x.keys[2]!);
    x.start(x.keys[2]!);
    const from = performance.now();
    x.step(30);
    expect(looks).toBe(1);
    expect(performance.now() - from).toBeLessThan(LOOK_MS * 5);
    x.set(x.keys[2]!, 'scoring');
    x.step(3);
    expect(looks).toBe(3);
    x.w.inLook = null;
    expect(x.crowd.strip().failed).toBe(true);
    expect(x.order().kind).toBe('match');
    told.mockRestore();
  });

  it('comes back by itself after a slow spell, with no press, and never tries during a match', () => {
    const told = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const x = playing({ lookMs: 300 });
    let looks = 0;
    x.w.inLook = () => {
      looks += 1;
      for (;;);
    };
    x.step(3);
    expect(looks).toBe(3);
    expect(x.crowd.auto.failed).toBe(true);
    // Still slow a minute later: one look, and then it waits again.
    x.step(AGAIN_MS / 1000 + 30);
    expect(looks).toBe(4);
    expect(x.crowd.auto.failed).toBe(true);
    // The computer is fast again, but a match runs.
    x.w.inLook = () => void (looks += 1);
    x.load(x.keys[0]!);
    x.start(x.keys[0]!);
    x.step(AGAIN_MS / 1000 + 60);
    expect(looks).toBe(4);
    x.set(x.keys[0]!, 'scoring');
    x.step(2);
    expect(looks).toBeGreaterThan(4);
    expect(x.crowd.auto.failed).toBe(false);
    x.w.inLook = null;
    expect(x.crowd.strip().failed).toBe(false);
    expect(x.crowd.live().auto).toBeDefined();
    expect(told.mock.calls.map((c) => c[0])).toEqual([expect.stringContaining('stopped'), 'The autopilot is back.']);
    told.mockRestore();
  });

  it('stays on when the computer is slow but every look ends, and still looks only once in a match', () => {
    const told = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // 0: the limits of the real app.
    const x = playing({ lookMs: 0 });
    let looks = 0;
    const slow = () => {
      looks += 1;
      for (const from = performance.now(); performance.now() - from < LOOK_MS * 2; );
    };
    x.w.inLook = slow;
    x.step(6);
    expect(looks).toBeGreaterThanOrEqual(6);
    expect(x.crowd.auto.failed).toBe(false);
    x.load(x.keys[0]!);
    x.start(x.keys[0]!);
    looks = 0;
    x.step(30);
    expect(looks).toBe(1);
    x.set(x.keys[0]!, 'scoring');
    x.step(4);
    expect(looks).toBeGreaterThan(4);
    expect(x.crowd.auto.failed).toBe(false);
    expect(told).not.toHaveBeenCalled();
    x.w.inLook = null;
    expect(x.crowd.live().auto).toBeDefined();
    told.mockRestore();
  });

  it('never holds up a robot: the short limit while robot control is on, and one slow look while one is driven', () => {
    const told = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const x = playing({ lookMs: 0 });
    let looks = 0;
    x.w.inLook = () => {
      looks += 1;
      for (;;);
    };
    // A bench test, with no match running.
    x.w.robot = { on: true, driving: true };
    const from = performance.now();
    x.step(AGAIN_MS / 1000 + 30);
    expect(looks).toBe(1);
    expect(performance.now() - from).toBeLessThan(LOOK_FREE_MS);
    // It is over, and robot control stays on: two more short looks, then off.
    x.w.robot = { on: true, driving: false };
    const then = performance.now();
    x.step(10);
    expect(looks).toBe(3);
    expect(x.crowd.auto.failed).toBe(true);
    expect(performance.now() - then).toBeLessThan(LOOK_FREE_MS * 2);
    // Another bench test: no try to come back. After it, it comes back while robot control is on.
    x.w.inLook = () => void (looks += 1);
    x.w.robot = { on: true, driving: true };
    x.step(AGAIN_MS / 1000 + 30);
    expect(looks).toBe(3);
    x.w.robot = { on: true, driving: false };
    x.step(2);
    expect(x.crowd.auto.failed).toBe(false);
    told.mockRestore();
  });

  it('stays off after an error, which would only come again', () => {
    const told = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const x = playing();
    let looks = 0;
    x.w.inLook = () => {
      looks += 1;
      throw new Error('broken');
    };
    x.step(AGAIN_MS / 1000 * 3);
    expect(looks).toBe(1);
    expect(x.crowd.auto.failed).toBe(true);
    told.mockRestore();
  });
});

describe('the marks', () => {
  const quiet = (x: ReturnType<typeof playing>, sec: number) => {
    const seen = new Set<string>();
    for (let i = 0; i < sec; i += 1) {
      x.step();
      const o = x.order();
      seen.add(o.kind === 'item' ? o.item.id : o.kind);
    }
    return [...seen].filter((k) => !['turns', 'break', 'rankings'].includes(k));
  };

  it('stop the pages, and RESUME takes away only PAUSED, in every order', () => {
    const press = { pause: { pause: true }, held: { hold: true }, hold: null };
    const off = { pause: { pause: false }, held: { hold: false }, hold: null };
    type Mark = keyof typeof press;
    const orders: Mark[][] = [['pause', 'held'], ['held', 'pause'], ['pause', 'hold'], ['hold', 'pause'], ['held', 'hold'], ['hold', 'held'], ['pause', 'held', 'hold'], ['pause', 'hold', 'held'], ['held', 'pause', 'hold'], ['held', 'hold', 'pause'], ['hold', 'pause', 'held'], ['hold', 'held', 'pause']];
    for (const order of orders) {
      const x = playing();
      x.play(x.keys[0]!);
      const set = (m: Mark, to: boolean) => {
        x.step();
        if (m === 'hold') x.state.hold = to ? { at: new Date(x.w.now).toISOString() } : null;
        else x.mark((to ? press : off)[m]!);
      };
      const on = () => {
        const s = x.crowd.strip();
        return [s.paused !== null && 'pause', s.held !== null && 'held', s.hold && 'hold'].filter(Boolean);
      };
      for (const m of order) set(m, true);
      expect(on().sort(), order.join()).toEqual([...order].sort());
      expect(quiet(x, 400), order.join()).toEqual([]);
      expect(x.crowd.normal().ok).toBe(true);
      expect(on().sort()).toEqual([...order].sort());
      expect(x.crowd.strip().normalUntil).toBeNull();
      order.forEach((m, i) => {
        set(m, false);
        expect(on().sort()).toEqual(order.slice(i + 1).sort());
      });
      expect(until(x, () => !['turns', 'rankings', 'item'].includes(x.order().kind) || (autoItem(x) !== null && autoItem(x)!.id !== 'rankings'), 1300), order.join()).toBeLessThan(1300);
    }
  }, 60_000);

  it('BACK TO NORMAL clears the screen and is quiet for 5 minutes, or until a result', () => {
    const x = playing();
    x.play(x.keys[0]!);
    until(x, () => autoItem(x) !== null);
    x.crowd.normal();
    expect(autoItem(x)).toBeNull();
    expect(x.crowd.strip()).toMatchObject({ paused: null, held: null, normalUntil: x.w.now + NORMAL_MS });
    expect(quiet(x, NORMAL_MS / 1000 - 1)).toEqual([]);
    x.step(2);
    expect(x.crowd.strip().normalUntil).toBeNull();
    x.crowd.normal();
    x.play(x.keys[1]!);
    expect(x.crowd.strip().normalUntil).toBeNull();
    // Another part of the day: lunch.
    x.crowd.normal();
    x.w.pause = { kind: 'lunch', title: 'Lunch', from: x.w.now, to: x.w.now + 40 * MIN };
    x.step();
    expect(x.crowd.strip().normalUntil).toBeNull();
    x.crowd.normal();
    expect(x.crowd.strip().normalUntil).not.toBeNull();
    expect(x.order().kind).toBe('break');
  });

  it('BACK TO NORMAL after an emergency leaves it paused', () => {
    const x = playing();
    x.play(x.keys[0]!);
    x.raise();
    x.step(5);
    x.clear();
    x.crowd.normal();
    expect(x.crowd.strip()).toMatchObject({ paused: expect.any(Number), normalUntil: null });
    x.mark({ pause: false });
    expect(x.crowd.strip().paused).toBeNull();
  });

  it('HELD ends when the next match starts, and all but HOLD EVENT at midnight', () => {
    const x = playing();
    x.mark({ hold: true });
    x.load(x.keys[0]!);
    x.step();
    x.start(x.keys[0]!);
    expect(x.crowd.strip().held).toBeNull();
    const y = playing();
    y.play(y.keys[0]!);
    y.crowd.pin();
    y.w.now = Date.parse('2027-03-13T23:50:00-08:00');
    y.w.steady = y.w.now;
    y.mark({ pause: true });
    y.mark({ hold: true });
    y.mark({ ceremony: true });
    y.state.hold = { at: new Date(y.w.now).toISOString() };
    y.step(599);
    expect(y.crowd.strip()).toMatchObject({ paused: expect.any(Number), held: expect.any(Number), ceremony: expect.any(Number), hold: true });
    y.step(1);
    expect(y.crowd.strip()).toMatchObject({ paused: null, held: null, ceremony: null, hold: true });
    expect(y.crowd.live().item).toBeNull();
  });
});

describe('a ceremony', () => {
  it('stays past the time of the first match, which waits until SHOW MATCH or its end', () => {
    const x = playing();
    x.step(60);
    expect(x.mark({ ceremony: true })).toBeNull();
    x.load(x.keys[0]!);
    x.step(12 * 60);
    expect(x.order().kind).toBe('ceremony');
    expect(x.crowd.strip()).toMatchObject({ on: { kind: 'ceremony' }, waits: { name: 'Q1', sec: null } });
    // The pit keeps its page with the next matches and the rankings.
    expect(x.crowd.live().auto!.side.base).toBe('board');
    expect(x.crowd.show({ id: 'thanks', seq: 1e9 })).toMatchObject({ says: 'LOCKED: CEREMONY' });
    expect(x.crowd.showMatch({ matchKey: x.keys[0]! })).toMatchObject({ ok: true, save: true });
    expect(x.order().kind).toBe('loaded');
    expect(x.crowd.marks().ceremony).toBeNull();
  });

  it('ends with a match that starts and with alliance selection, and does not begin over either', () => {
    const x = playing();
    x.mark({ ceremony: true });
    x.load(x.keys[0]!);
    x.step();
    x.start(x.keys[0]!);
    expect(x.order().kind).toBe('match');
    expect(x.crowd.marks().ceremony).toBeNull();
    expect(x.mark({ ceremony: true })).toBe('NOT STARTED, Q1 IS RUNNING');
    x.set(x.keys[0]!, 'posted', { postedAt: new Date(x.w.now).toISOString(), postedSeq: 99 });
    x.step(40);
    expect(x.mark({ ceremony: true })).toBeNull();
    x.state.playoffs = { selection: { status: 'open' } };
    expect(x.order().kind).toBe('selection');
    expect(x.mark({ ceremony: true })).toBe('LOCKED: ALLIANCE SELECTION');
  });
});

describe('a clock that is set back', () => {
  it('leaves PAUSE working, also when RESUME was pressed a day ahead, and an emergency still pauses', () => {
    for (const back of [24 * 60 * MIN, 2 * 60 * MIN]) {
      const x = playing();
      x.w.now += back;
      x.mark({ pause: true });
      x.mark({ pause: false });
      x.w.now -= back;
      x.mark({ pause: true });
      expect(x.crowd.marks().paused).toBe(x.w.now);
      x.step(5);
      x.mark({ pause: false });
      expect(x.crowd.marks().paused).toBeNull();
    }
    const y = playing();
    y.w.now += 24 * 60 * MIN;
    y.mark({ pause: false });
    y.w.now -= 24 * 60 * MIN;
    y.raise();
    y.clear();
    expect(y.crowd.marks().paused).toBe(y.w.now);
  });

  it('leaves HELD and a ceremony in place, and the next start still ends them', () => {
    const x = playing();
    x.play(x.keys[0]!);
    x.w.now -= 20 * MIN;
    x.mark({ hold: true });
    x.mark({ ceremony: true });
    expect(x.crowd.marks()).toMatchObject({ held: x.w.now, ceremony: x.w.now });
    x.step();
    expect(x.order().kind).toBe('ceremony');
    x.load(x.keys[1]!);
    x.w.now -= 20 * MIN;
    x.start(x.keys[1]!);
    expect(x.crowd.marks()).toMatchObject({ held: null, ceremony: null });
    x.restart();
    expect(x.crowd.marks()).toMatchObject({ held: null, ceremony: null });
  });
});

describe('a delay', () => {
  const card = { kind: 'technicalDelay', message: '', returnAt: null };
  it('is a strip in lunch and overnight, and the whole screen between matches', () => {
    const x = playing();
    x.play(x.keys[0]!);
    x.state.alerts = { emergency: null, statusCard: card };
    x.step();
    expect(x.order().kind).toBe('card');
    x.w.pause = { kind: 'lunch', title: 'Lunch', from: x.w.now, to: x.w.now + 30 * MIN };
    x.step();
    expect(x.order()).toMatchObject({ kind: 'break', card });
    // A break by a press while a match has the screen changes nothing for that match.
    x.load(x.keys[1]!);
    x.start(x.keys[1]!);
    x.step();
    expect(x.order().kind).toBe('match');
    x.set(x.keys[1]!, 'replayPending');
    x.step();
    expect(['break', 'again']).toContain(x.order().kind);
  });

  it('is offered once the next match is long past its time, and not while a card is up', () => {
    const x = playing();
    x.play(x.keys[0]!);
    expect(x.crowd.strip().late).toBeNull();
    x.step(26 * 60);
    expect(x.crowd.strip().late).toMatchObject({ name: 'Q2' });
    x.state.alerts = { emergency: null, statusCard: card };
    x.step();
    expect(x.crowd.strip().late).toBeNull();
  });
});

describe('what the autopilot gives time to', () => {
  it('gives every page of every team\'s next match its time', () => {
    const x = playing({ teams: 40 });
    x.state.teams.order = Array.from({ length: 36 }, (_, i) => String(99800 + i));
    // With the 12 teams of the matches that is two pages of 15 seconds each.
    const side = () => x.crowd.live().auto?.side.item;
    expect(until(x, () => side()?.id === 'teamsNext')).toBeLessThan(1200);
    expect(side()!.until - side()!.from).toBe(2 * 15_000);
  });

  it('goes on with its pages after the clock was turned back and RESUME was pressed', () => {
    const x = playing();
    x.play(x.keys[0]!);
    x.step(300);
    x.w.now -= 10 * MIN;
    x.step(2);
    x.mark({ pause: false });
    expect(until(x, () => autoItem(x) !== null, 300)).toBeLessThan(300);
  });

  it('counts a late match to the end of a break, also just before the break begins', () => {
    const given = T + 2 * MIN;
    const x = playing();
    const lunch = { from: T + 9 * MIN, to: T + 70 * MIN };
    x.state.matches = { byKey: {}, order: [], onField: {} };
    x.add(1, given);
    x.w.plan = { matches: true, breaks: [lunch], selectionAt: null, fun: [] };
    // Rounded up, the late time is 10 minutes past: inside the break.
    x.w.now = T + 8 * MIN;
    x.step();
    expect(x.crowd.live().auto!.time).toEqual({ key: 'q1', at: lunch.to });
    x.step(600);
    expect(x.crowd.live().auto!.time).toEqual({ key: 'q1', at: lunch.to });
  });
});
