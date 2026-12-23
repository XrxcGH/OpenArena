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

describe('act.js and a silent link', () => {
  /** A fetch that never answers, and ends only when it is given up on. */
  const hang = (seen: string[] = []) =>
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      seen.push(url);
      return new Promise((_ok, no) => init.signal?.addEventListener('abort', () => no(new Error('aborted'))));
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
    expect(await r).toMatchObject({ status: 0, ok: false, says: 'OpenArena did not answer.' });
    expect(seen).toHaveLength(1);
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
    vi.stubGlobal('document', { documentElement: new El('html') });
    vi.stubGlobal('fetch', async (url: string) => {
      // The clock and season answers never land: the first picture must still be right.
      if (url !== '/api/public-state') return new Promise(() => undefined);
      return { ok: true, json: async () => structuredClone(state) };
    });
    const { startSurface } = await import('../shared/surface.js');
    const { displayRecord } = await import('../shared/model.js');
    const shown: Array<string | null> = [];
    const draw = (c: any) => shown.push(displayRecord(c.state, c.posted, c.now(), 30_000, null)?.match.matchKey ?? null);
    startSurface({ render: draw, tick: draw });
    last().receive(hello({ beatMs: 1000, now: T0 }));
    await vi.advanceTimersByTimeAsync(200);
    expect(shown[0]).toBe(key);
    expect(shown.at(-1)).toBe(key);
    await beats(last(), 26);
    expect(shown.at(-1)).toBeNull();
  });
});
