/** What client.js, surface.js, and act.js do when the core goes quiet, with a stand-in socket and clock. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connect } from '../shared/client.js';
import { get, post } from '../shared/act.js';
import { El } from './el.js';
import { T0, iso, record, stateWith } from './fixtures.js';

class FakeSocket {
  static all: FakeSocket[] = [];
  sent: any[] = [];
  closed = false;
  listeners = new Map<string, Array<(e: { data?: string }) => void>>();
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  addEventListener(type: string, fn: (e: { data?: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  /** Like a browser on a dead link: close() waits for an answer that never comes. */
  close() {
    this.closed = true;
  }
  receive(msg: unknown) {
    for (const fn of this.listeners.get('message') ?? []) fn({ data: JSON.stringify(msg) });
  }
  drop() {
    for (const fn of this.listeners.get('close') ?? []) fn({});
  }
}
const last = () => FakeSocket.all.at(-1)!;
const hello = (extra: object = { beatMs: 1000 }) => ({ t: 'hello', stream: 'openarena:demo', lastSeq: 10, version: 'test', ...extra });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  FakeSocket.all = [];
});

function page() {
  vi.useFakeTimers();
  const p = { fetches: 0, status: [] as Array<[string, number | undefined]> };
  vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test' });
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', async () => {
    p.fetches += 1;
    return { ok: true, json: async () => ({ meta: { lastSeq: 10 } }) };
  });
  const link = connect({ onState: () => undefined, onStatus: (s: string, silentMs?: number) => p.status.push([s, silentMs]) });
  return { ...p, p, link };
}
const beats = async (ws: FakeSocket, n: number) => {
  for (let i = 0; i < n; i += 1) {
    await vi.advanceTimersByTimeAsync(1000);
    ws.receive({ t: 'beat' });
  }
};

describe('client.js and a silent link', () => {
  it('notices within 5 s, opens a new connection, and fetches the state again though nothing new was logged', async () => {
    const { p } = page();
    const first = last();
    first.receive(hello());
    await beats(first, 10);
    expect(p.fetches).toBe(1);
    expect(FakeSocket.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(p.status.map((s) => s[0])).toContain('reconnecting');
    // The page learns how long the link had been silent, so the band does not wait again.
    expect(p.status.find((s) => s[0] === 'reconnecting')![1]).toBeGreaterThanOrEqual(3000);
    expect(first.closed).toBe(true);
    expect(FakeSocket.all).toHaveLength(2);
    last().receive(hello());
    await vi.advanceTimersByTimeAsync(100);
    expect(p.fetches).toBe(2);
    // The old socket says nothing more, and its late close opens no third connection.
    first.receive({ t: 'reload' });
    first.drop();
    await beats(last(), 5);
    expect(FakeSocket.all).toHaveLength(2);
    expect(p.fetches).toBe(2);
  });

  it('never gives up on a core that sends no regular message (an older one)', async () => {
    page();
    last().receive(hello({}));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('gives a page that slept, or a background tab whose timers run late, a fresh look before it calls the link lost', async () => {
    page();
    const ws = last();
    ws.receive(hello());
    await beats(ws, 3);
    // The device sleeps for a minute: its clock moves on, its timers do not.
    const now = performance.now();
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => now + 60_000);
    await vi.advanceTimersByTimeAsync(500);
    expect(FakeSocket.all).toHaveLength(1);
    ws.receive({ t: 'beat' });
    spy.mockRestore();
    await vi.advanceTimersByTimeAsync(500);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('tries again when a new connection opens on a dead network and never says hello', async () => {
    page();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(FakeSocket.all.length).toBeGreaterThan(1);
  });

  it('never waits longer than 2 s to connect again, so a screen is not old for long once the core is back', async () => {
    page();
    last().receive(hello());
    for (let i = 0; i < 8; i += 1) {
      const n = FakeSocket.all.length;
      last().drop();
      await vi.advanceTimersByTimeAsync(2000);
      expect(FakeSocket.all).toHaveLength(n + 1);
    }
  });

  it('tells the core what it was told to, on this connection and on every later one', async () => {
    const { link } = page();
    link.tell({ t: 'sound', on: true });
    const first = last();
    expect(first.sent).toEqual([]);
    first.receive(hello());
    expect(first.sent.at(-1)).toEqual({ t: 'sound', on: true });
    link.tell({ t: 'sound', on: false });
    expect(first.sent.at(-1)).toEqual({ t: 'sound', on: false });
    first.drop();
    await vi.advanceTimersByTimeAsync(600);
    last().receive(hello());
    expect(last().sent.at(-1)).toEqual({ t: 'sound', on: false });
  });
});

describe('client.js in a browser that opens no link', () => {
  /** A page whose links never open, with what it drew and how often it asked. */
  function alone() {
    vi.useFakeTimers();
    const p = { down: false, seq: 10, asked: 0, reads: 0, log: [] as string[] };
    vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test' });
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('fetch', async () => {
      p.asked += 1;
      if (p.down) throw new TypeError('Failed to fetch');
      return { ok: true, json: async () => ({ meta: { lastSeq: p.seq } }) };
    });
    connect({ onState: (s: any) => p.log.push(`state ${s.meta.lastSeq}`), onStatus: (s: string) => p.log.push(s), onRead: () => (p.reads += 1) });
    return p;
  }
  const drawn = (p: { log: string[] }) => p.log.filter((l) => l.startsWith('state'));

  it('reads the state by itself and goes on, never calls that live, and stops once a link is there', async () => {
    const p = alone();
    await vi.advanceTimersByTimeAsync(2900);
    expect(drawn(p)).toEqual([]);
    await vi.advanceTimersByTimeAsync(600);
    expect(drawn(p)).toEqual(['state 10']);
    p.seq = 12;
    await vi.advanceTimersByTimeAsync(5000);
    expect(drawn(p).at(-1)).toBe('state 12');
    // Another event folder: its log is shorter.
    p.seq = 3;
    await vi.advanceTimersByTimeAsync(5000);
    expect(drawn(p).at(-1)).toBe('state 3');
    expect(p.log).not.toContain('live');
    expect(p.reads).toBe(p.asked);
    p.asked = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(p.asked).toBeGreaterThan(14);
    expect(p.asked).toBeLessThan(31);
    // A link that was just opened, not one that was given up on.
    const old = last();
    while (last() === old) await vi.advanceTimersByTimeAsync(100);
    last().receive({ ...hello(), lastSeq: 3 });
    await vi.advanceTimersByTimeAsync(100);
    expect(p.log.slice(-2)).toEqual(['state 3', 'live']);
    p.asked = 0;
    await beats(last(), 30);
    expect(p.asked).toBe(0);
  });

  it('does so for a page that had a link before, also one whose links are refused', async () => {
    const p = alone();
    last().receive(hello());
    await vi.advanceTimersByTimeAsync(100);
    p.seq = 14;
    for (let i = 0; i < 5; i += 1) {
      last().drop();
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(drawn(p).at(-1)).toBe('state 14');
    expect(p.log.slice(3)).not.toContain('live');
  });

  it('asks a core that is down less and less often', async () => {
    const p = alone();
    p.down = true;
    await vi.advanceTimersByTimeAsync(60_000);
    p.asked = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(p.asked).toBeGreaterThan(1);
    expect(p.asked).toBeLessThan(8);
    expect(p.reads).toBe(0);
  });

  it('loads everything again when the link comes while such a read is out', async () => {
    const p = alone();
    await vi.advanceTimersByTimeAsync(9000);
    p.down = true;
    await vi.advanceTimersByTimeAsync(5000);
    p.down = false;
    p.log.length = 0;
    last().receive(hello());
    await vi.advanceTimersByTimeAsync(100);
    expect(p.log).toEqual(['state 10', 'live']);
  });
});

describe('client.js when the link is back and the state is not', () => {
  /** A page whose state answers can hang: a new request can go out on an old connection that is already dead. */
  function slow() {
    vi.useFakeTimers();
    const p = { hang: false, asked: 0, gaveUp: 0, seq: 10, log: [] as string[] };
    vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test' });
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      p.asked += 1;
      if (!p.hang) return Promise.resolve({ ok: true, json: async () => ({ meta: { lastSeq: p.seq } }) });
      return new Promise((_ok, no) =>
        init.signal?.addEventListener('abort', () => {
          p.gaveUp += 1;
          no(new Error('aborted'));
        }),
      );
    });
    connect({ onState: (s: any) => p.log.push(`state ${s.meta.lastSeq}`), onStatus: (s: string) => p.log.push(s) });
    return p;
  }

  /** Loads once, goes silent, and stops at the new connection's hello. */
  async function backAgain(p: ReturnType<typeof slow>) {
    last().receive(hello());
    await vi.advanceTimersByTimeAsync(100);
    expect(p.log).toEqual(['connecting', 'live', 'state 10']);
    await vi.advanceTimersByTimeAsync(5500);
    p.log.length = 0;
    p.asked = 0;
    p.seq = 11;
    last().receive({ ...hello(), lastSeq: 11 });
  }

  it('gives up on a state request that never answers, asks again, and says it is back only with the new state', async () => {
    const p = slow();
    await backAgain(p);
    p.hang = true;
    await beats(last(), 4);
    expect(p.asked).toBe(1);
    expect(p.log).toEqual([]);
    await beats(last(), 2);
    expect(p.gaveUp).toBe(1);
    p.hang = false;
    await beats(last(), 6);
    expect(p.log).toEqual(['state 11', 'live']);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('keeps saying it is reconnecting for the moment the new state takes', async () => {
    const p = slow();
    await backAgain(p);
    expect(p.log).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(p.log).toEqual(['state 11', 'live']);
  });

  it('stays reconnecting through a second drop, though a new log was named and its state never came', async () => {
    const p = slow();
    await backAgain(p);
    p.hang = true;
    last().receive({ ...hello(), stream: 'openarena:other', lastSeq: 11 });
    await vi.advanceTimersByTimeAsync(100);
    last().drop();
    await vi.advanceTimersByTimeAsync(600);
    p.log.length = 0;
    last().receive({ ...hello(), stream: 'openarena:other', lastSeq: 11 });
    expect(p.log).toEqual([]);
  });

  it('waits longer on each try, so a slow network still gets its state', async () => {
    const p = slow();
    await backAgain(p);
    p.hang = true;
    const gaps: number[] = [];
    let from = performance.now();
    for (let n = 1; n <= 4; n += 1) {
      while (p.asked < n) await beats(last(), 1);
      from = performance.now();
      while (p.gaveUp < n) await beats(last(), 1);
      gaps.push(performance.now() - from);
    }
    expect(gaps[3]!).toBeGreaterThan(gaps[0]!);
  });

  it('is back at once when nothing changed while a closed link was down', async () => {
    const p = slow();
    last().receive(hello());
    await vi.advanceTimersByTimeAsync(100);
    last().drop();
    await vi.advanceTimersByTimeAsync(600);
    p.log.length = 0;
    last().receive(hello());
    expect(p.log).toEqual(['live']);
  });

  it('gives up on a clock or season request that never answers', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => new Promise((_ok, no) => init?.signal?.addEventListener('abort', () => no(new Error('aborted')))));
    const { fetchSeason, measureClockOffset } = await import('../shared/client.js');
    const ended = Promise.all([fetchSeason(), measureClockOffset()].map((r) => r.then(() => 'ok', () => 'gave up')));
    await vi.advanceTimersByTimeAsync(5000);
    expect(await Promise.race([ended, Promise.resolve('waiting')])).toEqual(['gave up', 'gave up']);
  });
});

describe('act.js and a silent link', () => {
  /** A fetch that never answers, and ends only when it is given up on. */
  const hang = (seen: string[] = []) =>
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      seen.push(url);
      return new Promise((_ok, no) => init.signal?.addEventListener('abort', () => no(new DOMException('Ended', 'AbortError'))));
    });

  it('a read that gets no answer says so within 5 s, so the tablet shows it is offline', async () => {
    vi.useFakeTimers();
    hang();
    const r = get('/api/review');
    await vi.advanceTimersByTimeAsync(5000);
    expect(await Promise.race([r, Promise.resolve('waiting')])).toMatchObject({ status: 0, ok: false });
  });

  it('an action waits longer, then says so, and is sent once', async () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    hang(seen);
    const r = post('/api/review/commit', {});
    await vi.advanceTimersByTimeAsync(5000);
    expect(await Promise.race([r, Promise.resolve('waiting')])).toBe('waiting');
    await vi.advanceTimersByTimeAsync(5000);
    expect(await r).toMatchObject({ status: 0, ok: false, says: 'OpenArena did not answer. It is not known whether this worked. Look at the page before you press again.' });
    expect(seen).toHaveLength(1);
  });

  it('waits while a code or a PIN waits for its turn in the core, then says so', async () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    hang(seen);
    for (const [path, body] of [['session/sign-in', { role: 'scorer', code: 'x' }], ['head-referee/claim', { fieldId: '1', pin: '4711' }]] as const) {
      const r = post(`/api/${path}`, body);
      await vi.advanceTimersByTimeAsync(61_000);
      expect(await Promise.race([r, Promise.resolve('waiting')]), path).toBe('waiting');
      await vi.advanceTimersByTimeAsync(5000);
      expect((await r).says, path).toContain('It is not known whether this worked.');
    }
    expect(seen).toHaveLength(2);
  });

  it('takes an answer that broke off for no answer', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => ({ ok: true, status: 200, json: () => new Promise((_ok, no) => init.signal?.addEventListener('abort', () => no(new DOMException('Ended', 'AbortError')))) }));
    const r = post('/api/review/commit', {});
    await vi.advanceTimersByTimeAsync(10_500);
    expect(await r).toMatchObject({ status: 0, ok: false });
  });
});

describe('surface.js and a clock that is set', () => {
  it('asks the core for the time again when this computer moves its clock, and turns to the next second as it comes', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.setSystemTime(T0);
    const running = record(4, 'running', ['99901'], ['99903'], { startedAt: iso(T0 - 600) } as object);
    vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test', search: '' });
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('window', { addEventListener: () => undefined });
    vi.stubGlobal('document', { documentElement: new El('html') });
    /** The core's own clock: it runs with the steady one. */
    const from = performance.now();
    const core = () => T0 + performance.now() - from;
    let asked = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === '/api/time') asked += 1;
      return { ok: true, json: async () => (url === '/api/time' ? { now: core() } : url === '/api/public-state' ? structuredClone(stateWith([running])) : { pack: null, profile: null }) };
    });
    const { startSurface } = await import('../shared/surface.js');
    const drawn: number[] = [];
    let off = NaN;
    const draw = (c: any) => {
      drawn.push(Math.round(c.now() - (T0 - 600)));
      off = c.now() - core();
    };
    startSurface({ render: draw, tick: draw });
    last().receive(hello({ beatMs: 1000, now: T0 }));
    await beats(last(), 3);
    expect(asked).toBe(1);
    expect(off).toBe(0);
    // Every second of the match is drawn just as it begins.
    for (const s of [1000, 2000, 3000]) expect(drawn.some((t) => t >= s && t <= s + 20), String(s)).toBe(true);
    vi.setSystemTime(Date.now() + 30_000);
    await beats(last(), 2);
    expect(asked).toBe(2);
    expect(off).toBe(0);
    await beats(last(), 5);
    expect(asked).toBe(2);
  });
});

describe("surface.js and the core's clock that is set", () => {
  it.each([600_000, -600_000])('takes the new time within two seconds (%i ms), the match clock does not jump, and a posted result shows', async (by) => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.setSystemTime(T0);
    const startedAt = iso(T0 - 600);
    const running = record(4, 'running', ['99901'], ['99903'], { startedAt } as object);
    vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test', search: '' });
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('window', { addEventListener: () => undefined });
    vi.stubGlobal('document', { documentElement: new El('html') });
    const from = performance.now();
    let set = 0;
    const core = () => T0 + set + performance.now() - from;
    let asked = 0;
    let state = stateWith([running]);
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === '/api/time') asked += 1;
      return { ok: true, json: async () => (url === '/api/time' ? { now: core(), ...(set ? { moved: { [startedAt]: set } } : {}) } : url === '/api/public-state' ? structuredClone(state) : { pack: null, profile: null }) };
    });
    const { startSurface } = await import('../shared/surface.js');
    const { startMs } = await import('../shared/clock.js');
    const { screenOrder } = await import('../shared/screen-order.js');
    let elapsed = NaN;
    let off = NaN;
    let shown: string | null = null;
    const draw = (c: any) => {
      elapsed = c.now() - startMs(startedAt);
      off = c.now() - core();
      shown = screenOrder(c.state, c.now(), { posted: c.posted }).record?.state ?? null;
    };
    startSurface({ render: draw, tick: draw });
    last().receive(hello({ beatMs: 1000, now: T0 }));
    const beat = async (n: number) => {
      for (let i = 0; i < n; i += 1) {
        await vi.advanceTimersByTimeAsync(1000);
        last().receive({ t: 'beat', now: core() });
      }
    };
    await beat(3);
    // The beats of a core that keeps its clock ask for nothing.
    expect(asked).toBe(1);
    set = by;
    await beat(2);
    await vi.advanceTimersByTimeAsync(300);
    expect(asked).toBe(2);
    expect(Math.abs(off)).toBeLessThan(50);
    expect(Math.abs(elapsed - (performance.now() - from + 600))).toBeLessThan(1100);
    const posted = record(4, 'posted', ['99901'], ['99903'], { startedAt, postedAt: iso(core()) } as object);
    const key = posted.match.matchKey;
    state = stateWith([posted], { results: { [key]: { matchKey: key, official: true, source: 'openarena', sides: [] } } });
    last().receive({ t: 'reload' });
    await beat(2);
    expect(shown).toBe('posted');
  });
});

describe('tablet.js and a clock that is set', () => {
  it("counts by the core's clock again when the tablet's own clock is set, with no clock strip on the page", async () => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.setSystemTime(T0);
    vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test', search: '' });
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('window', { addEventListener: () => undefined });
    vi.stubGlobal('document', { documentElement: new El('html'), getElementById: () => null, querySelector: () => null, addEventListener: () => undefined });
    const from = performance.now();
    const core = () => T0 + 90_000 + performance.now() - from;
    let asked = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === '/api/time') asked += 1;
      return { ok: true, json: async () => (url === '/api/time' ? { now: core() } : url === '/api/public-state' ? structuredClone(stateWith([])) : { pack: null, profile: null }) };
    });
    const tablet = (await import('../shared/tablet.js')) as any;
    tablet.startTablet({ onState: () => undefined });
    last().receive(hello({ beatMs: 1000, now: core() }));
    expect(tablet.tabletNow()).toBe(core());
    await beats(last(), 3);
    expect(asked).toBe(1);
    for (const ms of [-3_600_000, 30_000]) {
      vi.setSystemTime(Date.now() + ms);
      await beats(last(), 2);
      expect(tablet.tabletNow()).toBe(core());
    }
    expect(asked).toBe(3);
  });
});

describe('surface.js after a reload', () => {
  it("holds a posted final by the time the core saved and the core's clock, though this device's clock is 10 min off", async () => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.setSystemTime(T0 + 600_000);
    const posted = record(4, 'posted', ['99901'], ['99903'], { postedAt: iso(T0 - 5000) } as object);
    const key = posted.match.matchKey;
    const state = stateWith([posted], { results: { [key]: { matchKey: key, official: true, source: 'openarena', sides: [] } } });
    vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test', search: '' });
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('window', { addEventListener: () => undefined });
    vi.stubGlobal('document', { documentElement: new El('html'), getElementById: () => null });
    vi.stubGlobal('fetch', async (url: string) => {
      // The clock and season answers never land: the first picture must still be right.
      if (url !== '/api/public-state') return new Promise(() => undefined);
      return { ok: true, json: async () => structuredClone(state) };
    });
    const { startSurface } = await import('../shared/surface.js');
    const { screenOrder } = await import('../shared/screen-order.js');
    const shown: Array<string | null> = [];
    const draw = (c: any) => shown.push(screenOrder(c.state, c.now(), { posted: c.posted }).record?.match.matchKey ?? null);
    startSurface({ render: draw, tick: draw });
    last().receive(hello({ beatMs: 1000, now: T0 }));
    await vi.advanceTimersByTimeAsync(200);
    expect(shown[0]).toBe(key);
    expect(shown.at(-1)).toBe(key);
    await beats(last(), 26);
    expect(shown.at(-1)).toBeNull();
  });
});
