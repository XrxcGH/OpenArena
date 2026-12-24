import { describe, expect, it } from 'vitest';
import { CoreSupervisor, RestartBudget, type CoreProcess, type SupervisorEvent, type Timers } from '../src/supervisor.js';

class FakeTimers implements Timers {
  now = 0;
  #queue: Array<{ at: number; fn: () => void; id: number }> = [];
  #id = 0;
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.#id;
    this.#queue.push({ at: this.now + ms, fn, id });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.#queue = this.#queue.filter((t) => t.id !== handle);
  }
  clock(): number {
    return this.now;
  }
  /** The whole computer stands still: time passes and no timer runs until it is over. */
  pause(ms: number): void {
    this.now += ms;
  }
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      this.#queue.sort((a, b) => a.at - b.at);
      const next = this.#queue[0];
      if (!next || next.at > end) break;
      this.#queue.shift();
      this.now = Math.max(this.now, next.at);
      next.fn();
    }
    this.now = end;
  }
}

class FakeProc implements CoreProcess {
  messageListeners: Array<(m: unknown) => void> = [];
  exitListeners: Array<(c: number | null) => void> = [];
  sent: unknown[] = [];
  killed = false;
  onMessage(l: (m: unknown) => void) {
    this.messageListeners.push(l);
  }
  onExit(l: (c: number | null) => void) {
    this.exitListeners.push(l);
  }
  send(m: unknown) {
    this.sent.push(m);
    if ((m as { t: string }).t === 'stop' && !(m as { update?: string }).update) this.exit(0);
  }
  kill() {
    this.killed = true;
    this.exit(null);
  }
  say(m: unknown) {
    for (const l of this.messageListeners) l(m);
  }
  exit(code: number | null) {
    for (const l of this.exitListeners) l(code);
  }
}

function setup(limit = 3) {
  const timers = new FakeTimers();
  const procs: FakeProc[] = [];
  const events: SupervisorEvent[] = [];
  const sup = new CoreSupervisor(
    () => {
      const p = new FakeProc();
      procs.push(p);
      return p;
    },
    (e) => events.push(e),
    timers,
    new RestartBudget(limit, 600_000, () => timers.now),
  );
  return { timers, procs, events, sup };
}

describe('restart budget', () => {
  it('allows 3 restarts in 10 minutes', () => {
    let t = 0;
    const b = new RestartBudget(3, 600_000, () => t);
    expect([b.take(), b.take(), b.take(), b.take()]).toEqual([true, true, true, false]);
    t = 600_001;
    expect(b.take()).toBe(true);
  });
});

describe('core supervisor', () => {
  it('reports ready and restarts a crashed core', () => {
    const { timers, procs, events, sup } = setup();
    sup.start();
    procs[0]!.say({ t: 'ready', port: 8720, url: 'http://127.0.0.1:8720/', dataDir: 'events/shop' });
    expect(events[0]).toMatchObject({ t: 'ready', port: 8720, dataDir: 'events/shop' });
    procs[0]!.exit(1);
    expect(events[1]).toMatchObject({ t: 'restarting', restarts: 1 });
    timers.advance(1000);
    expect(procs).toHaveLength(2);
  });

  it('kills a core that stops sending heartbeats', () => {
    const { timers, procs, sup } = setup();
    sup.start();
    procs[0]!.say({ t: 'ready', port: 1 });
    timers.advance(9_000);
    procs[0]!.say({ t: 'heartbeat' });
    timers.advance(9_000);
    expect(procs[0]!.killed).toBe(false);
    timers.advance(1_001);
    expect(procs[0]!.killed).toBe(true);
  });

  it('never ends a core that restores a backup, however long that takes, and watches it again after that', () => {
    const { timers, procs, events, sup } = setup();
    sup.start();
    procs[0]!.say({ t: 'restoring', from: 'usb' });
    expect(events.at(-1)).toEqual({ t: 'restoring', from: 'usb' });
    expect(sup.restoring).toBe(true);
    timers.advance(20 * 60_000);
    sup.woke();
    sup.restart();
    timers.advance(20 * 60_000);
    expect(procs).toHaveLength(1);
    expect(procs[0]!.killed).toBe(false);
    expect(procs[0]!.sent).toEqual([]);
    procs[0]!.say({ t: 'restored' });
    expect(sup.restoring).toBe(false);
    timers.advance(9_000);
    expect(procs[0]!.killed).toBe(false);
    timers.advance(1_001);
    expect(procs[0]!.killed).toBe(true);
  });

  it('a stop waits for the restore to end, and only then for the core', async () => {
    const { timers, procs, sup } = setup();
    sup.start();
    procs[0]!.send = () => undefined;
    procs[0]!.say({ t: 'restoring', from: 'usb' });
    let stopped = false;
    const done = sup.stop().then(() => (stopped = true));
    timers.advance(20 * 60_000);
    await Promise.resolve();
    expect([procs[0]!.killed, stopped]).toEqual([false, false]);
    procs[0]!.say({ t: 'restored' });
    timers.advance(4_999);
    expect(procs[0]!.killed).toBe(false);
    timers.advance(1);
    expect(procs[0]!.killed).toBe(true);
    await done;
  });

  it('knows when a stop would lose a Stop All or banner change, until the core says it is kept or is gone', () => {
    const { timers, procs, sup } = setup();
    sup.start();
    expect(sup.restartLoses).toBe(false);
    procs[0]!.say({ t: 'heartbeat', restartLoses: true });
    expect(sup.restartLoses).toBe(true);
    procs[0]!.say({ t: 'heartbeat', restartLoses: false });
    expect(sup.restartLoses).toBe(false);
    procs[0]!.say({ t: 'heartbeat', restartLoses: true });
    procs[0]!.exit(1);
    expect(sup.restartLoses).toBe(false);
    timers.advance(1000);
    expect(sup.restartLoses).toBe(false);
  });

  it('knows which matches run, until the core says they ended or is gone', () => {
    const { procs, sup } = setup();
    sup.start();
    expect(sup.running).toEqual([]);
    procs[0]!.say({ t: 'heartbeat', running: ['Qualification 4'] });
    expect(sup.running).toEqual(['Qualification 4']);
    procs[0]!.say({ t: 'heartbeat', running: [] });
    expect(sup.running).toEqual([]);
    procs[0]!.say({ t: 'heartbeat', running: ['Qualification 5'] });
    procs[0]!.exit(1);
    expect(sup.running).toEqual([]);
  });

  it('gives up after 3 restarts in 10 minutes', () => {
    const { timers, procs, events, sup } = setup();
    sup.start();
    for (let i = 0; i < 4; i += 1) {
      procs[procs.length - 1]!.exit(1);
      timers.advance(1000);
    }
    expect(events.at(-1)).toMatchObject({ t: 'gaveUp' });
    expect(procs).toHaveLength(4);
    expect(sup.gaveUp).toBe(true);
  });

  it('does not restart a core that could not start for a stated reason', () => {
    const { procs, events, sup } = setup();
    sup.start();
    procs[0]!.say({ t: 'fatal', says: 'Another program is already using this port.' });
    procs[0]!.exit(1);
    expect(events.map((e) => e.t)).toEqual(['fatal']);
  });

  it('tries again every 5 seconds when the core could not write its folder, without spending the crash budget', () => {
    const { timers, procs, events, sup } = setup(1);
    sup.start();
    for (let i = 0; i < 20; i += 1) {
      procs[i]!.say({ t: 'fatal', says: 'OpenArena cannot write to its event folder.', retry: true });
      procs[i]!.exit(1);
      timers.advance(4_999);
      expect(procs).toHaveLength(i + 1);
      timers.advance(1);
      expect(procs).toHaveLength(i + 2);
    }
    expect(events.every((e) => e.t === 'fatal' && e.retry === true)).toBe(true);
    expect(sup.restartsInWindow).toBe(0);
    procs[20]!.say({ t: 'ready', port: 8720 });
    expect(events.at(-1)).toMatchObject({ t: 'ready' });
    timers.advance(6_000);
    expect(procs).toHaveLength(21);
  });

  it('a restart or a stop asked for while it waits starts one core or none', async () => {
    const { timers, procs, sup } = setup();
    sup.start();
    procs[0]!.exit(1);
    sup.restart();
    timers.advance(6_000);
    expect(procs).toHaveLength(2);
    procs[1]!.say({ t: 'fatal', says: 'x', retry: true });
    procs[1]!.exit(1);
    sup.restart();
    timers.advance(6_000);
    expect(procs).toHaveLength(3);
    procs[2]!.say({ t: 'fatal', says: 'x', retry: true });
    procs[2]!.exit(1);
    await sup.stop();
    timers.advance(6_000);
    expect(procs).toHaveLength(3);
  });

  it('stops cleanly without restarting', async () => {
    const { procs, events, sup } = setup();
    sup.start();
    await sup.stop();
    expect(procs[0]!.sent).toEqual([{ t: 'stop' }]);
    expect(events.map((e) => e.t)).toEqual(['stopped']);
  });
});

describe('a pause of the whole computer', () => {
  const beat = (p: FakeProc) => p.say({ t: 'heartbeat' });
  const start = () => {
    const s = setup();
    s.sup.start();
    s.procs[0]!.say({ t: 'ready', port: 1 });
    return s;
  };

  it('does not cost a healthy core, however long and however often', () => {
    const { timers, procs, events, sup } = start();
    for (const ms of [12_000, 14_000, 11_000, 3_600_000, 12_000, 10_001]) {
      beat(procs[0]!);
      timers.advance(400);
      timers.pause(ms);
      // The app's own timer runs before the waiting heartbeats are read.
      timers.advance(900);
      beat(procs[0]!);
      timers.advance(5_000);
      beat(procs[0]!);
    }
    expect(procs[0]!.killed).toBe(false);
    expect(procs).toHaveLength(1);
    expect(sup.restartsInWindow).toBe(0);
    expect(events.map((e) => e.t)).toEqual(['ready']);
  });

  it('leaves the core its full time to answer after it, and no longer', () => {
    const { timers, procs } = start();
    timers.advance(8_000);
    timers.pause(20_000);
    timers.advance(9_900);
    expect(procs[0]!.killed).toBe(false);
    timers.advance(1_200);
    expect(procs[0]!.killed).toBe(true);
  });

  it('does not save a core that hangs while this app is slow too', () => {
    const { timers, procs } = start();
    for (let i = 0; i < 25 && !procs[0]!.killed; i += 1) {
      timers.pause(3_000);
      timers.advance(0);
    }
    expect(procs[0]!.killed).toBe(true);
    expect(timers.now).toBeLessThanOrEqual(40_000);
  });

  it('the system says it woke: the count starts again, but never for a core that is stopping', () => {
    const { timers, procs, sup } = start();
    timers.advance(9_500);
    sup.woke();
    timers.advance(9_500);
    expect(procs[0]!.killed).toBe(false);
    timers.advance(501);
    expect(procs[0]!.killed).toBe(true);
    timers.advance(1_000);
    procs[1]!.send = () => undefined;
    sup.restart(60_000);
    sup.woke();
    timers.advance(30_000);
    expect(procs[1]!.killed).toBe(false);
  });
});

describe('planned restart', () => {
  it('a core that asks for a restart gets one, and an old core that asks late does not', () => {
    const { procs, events, sup } = setup(1);
    sup.start();
    procs[0]!.say({ t: 'ready', port: 8720, url: 'http://127.0.0.1:8720/' });
    procs[0]!.say({ t: 'restart' });
    expect(procs[0]!.sent).toEqual([{ t: 'stop' }]);
    expect(procs).toHaveLength(2);
    expect(events.map((e) => e.t)).toEqual(['ready', 'planned']);
    expect(sup.restartsInWindow).toBe(0);
    procs[0]!.say({ t: 'restart' });
    expect(procs).toHaveLength(2);
  });

  it('stops the core cleanly and starts it again without spending the crash budget', () => {
    const { procs, events, sup } = setup(1);
    sup.start();
    procs[0]!.say({ t: 'ready', port: 8720, url: 'http://127.0.0.1:8720/' });
    sup.restart();
    expect(procs[0]!.sent).toEqual([{ t: 'stop' }]);
    expect(procs).toHaveLength(2);
    expect(events.map((e) => e.t)).toEqual(['ready', 'planned']);
    sup.restart();
    sup.restart();
    expect(procs).toHaveLength(4);
    expect(sup.restartsInWindow).toBe(0);
    expect(sup.gaveUp).toBe(false);
  });

  it('starts a core that could not start, and passes on the suggested port', () => {
    const { procs, events, sup } = setup();
    sup.start();
    procs[0]!.say({ t: 'fatal', says: 'Port 8720 is in use.', suggestedPort: 8721 });
    procs[0]!.exit(1);
    expect(events.at(-1)).toEqual({ t: 'fatal', says: 'Port 8720 is in use.', suggestedPort: 8721 });
    expect(procs).toHaveLength(1);
    sup.restart();
    expect(procs).toHaveLength(2);
  });
});

describe('stopping the core for an update', () => {
  const hold = { match: false, emergency: false, restore: false, waits: null, event: 'finished', backedUp: true, backsUp: true, lastDayOver: true, nextStart: null };

  it('passes on what the core says about the event, and nothing from a core that is gone', () => {
    const { procs, sup, timers } = setup();
    expect(sup.hold).toBeNull();
    sup.start();
    expect(sup.hold).toBeNull();
    procs[0]!.say({ t: 'heartbeat', update: hold });
    expect(sup.hold).toEqual(hold);
    procs[0]!.exit(1);
    expect(sup.hold).toBeNull();
    timers.advance(1000);
    expect(sup.hold).toBeNull();
  });

  it('is done once the core said yes and is gone, and starts no other core', async () => {
    const { procs, events, sup, timers } = setup();
    sup.start();
    const stopped = sup.stopForUpdate(false);
    expect(procs[0]!.sent).toEqual([{ t: 'stop', update: 'auto' }]);
    procs[0]!.say({ t: 'updateReady' });
    procs[0]!.exit(0);
    expect(await stopped).toBeNull();
    expect(events.at(-1)).toEqual({ t: 'stopped' });
    timers.advance(60_000);
    expect(procs).toHaveLength(1);
  });

  it('keeps the core, and its watchdog, when the core refuses', async () => {
    const { procs, sup, timers } = setup();
    sup.start();
    const stopped = sup.stopForUpdate(true);
    expect(procs[0]!.sent).toEqual([{ t: 'stop', update: 'asked' }]);
    procs[0]!.say({ t: 'updateRefused', says: 'A match is loaded.' });
    expect(await stopped).toBe('A match is loaded.');
    procs[0]!.exit(1);
    timers.advance(1000);
    expect(procs).toHaveLength(2);
  });

  it('lets a backup keep the core busy for longer than its heartbeat, and watches it again after a refusal', async () => {
    const { procs, sup, timers } = setup();
    sup.start();
    const stopped = sup.stopForUpdate(true);
    // A heartbeat that was on its way does not start the watchdog again.
    procs[0]!.say({ t: 'heartbeat', update: hold });
    timers.advance(50_000);
    expect(procs[0]!.killed).toBe(false);
    procs[0]!.say({ t: 'updateRefused', says: 'No backup.', running: ['Qualification 1'] });
    expect(await stopped).toBe('No backup.');
    // A match that started since the last heartbeat is known at once.
    expect(sup.running).toEqual(['Qualification 1']);
    timers.advance(10_000);
    expect(procs[0]!.killed).toBe(true);
  });

  it('gives up on a core that ends, and refuses with none running', async () => {
    const { procs, sup } = setup();
    expect(await sup.stopForUpdate(true)).toContain('not running');
    sup.start();
    const stopped = sup.stopForUpdate(true);
    procs[0]!.exit(1);
    expect(await stopped).toContain('stopped');
  });

  it('ends a core that said yes and then does not close', async () => {
    const { procs, sup, timers } = setup();
    sup.start();
    const stopped = sup.stopForUpdate(true);
    procs[0]!.say({ t: 'updateReady' });
    await Promise.resolve();
    await Promise.resolve();
    timers.advance(20_000);
    expect(await stopped).toBeNull();
    expect(procs[0]!.killed).toBe(true);
  });
});
