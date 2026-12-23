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
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      this.#queue.sort((a, b) => a.at - b.at);
      const next = this.#queue[0];
      if (!next || next.at > end) break;
      this.#queue.shift();
      this.now = next.at;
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
    if ((m as { t: string }).t === 'stop') this.exit(0);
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

  it('stops cleanly without restarting', async () => {
    const { procs, events, sup } = setup();
    sup.start();
    await sup.stop();
    expect(procs[0]!.sent).toEqual([{ t: 'stop' }]);
    expect(events.map((e) => e.t)).toEqual(['stopped']);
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
