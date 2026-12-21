import { afterEach, describe, expect, it, vi } from 'vitest';
import { connect } from '../shared/client.js';

/** A stand-in WebSocket: the test plays the core's side. */
class FakeSocket {
  static last: FakeSocket | null = null;
  sent: unknown[] = [];
  listeners = new Map<string, Array<(e: { data?: string }) => void>>();
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  addEventListener(type: string, fn: (e: { data?: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  receive(msg: unknown) {
    for (const fn of this.listeners.get('message') ?? []) fn({ data: JSON.stringify(msg) });
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('client.js hello', () => {
  it('reloads everything when the same stream name comes back with a lower sequence (another event folder)', async () => {
    vi.useFakeTimers();
    let fetches = 0;
    vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test' });
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('fetch', async () => {
      fetches += 1;
      return { ok: true, json: async () => ({ meta: { lastSeq: fetches === 1 ? 40 : 3 } }) };
    });
    const states: unknown[] = [];
    connect({ onState: (s: unknown) => states.push(s) });
    const ws = FakeSocket.last!;
    ws.receive({ t: 'hello', stream: 'openarena:unconfigured', lastSeq: 40, version: 'test' });
    await vi.advanceTimersByTimeAsync(100);
    expect(fetches).toBe(1);
    // The same stream name, but the log went backwards: a different folder. Load it all again.
    ws.receive({ t: 'hello', stream: 'openarena:unconfigured', lastSeq: 3, version: 'test' });
    await vi.advanceTimersByTimeAsync(100);
    expect(fetches).toBe(2);
    expect(ws.sent.at(-1)).toEqual({ t: 'resume', stream: 'openarena:unconfigured', afterSeq: 3 });
    // A reconnect to the same log resumes without a reload.
    ws.receive({ t: 'hello', stream: 'openarena:unconfigured', lastSeq: 3, version: 'test' });
    await vi.advanceTimersByTimeAsync(100);
    expect(fetches).toBe(2);
    expect(states).toHaveLength(2);
  });

  it('reloads everything when a new core start serves the same stream with a higher sequence', async () => {
    vi.useFakeTimers();
    let fetches = 0;
    vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test' });
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('fetch', async () => {
      fetches += 1;
      return { ok: true, json: async () => ({ meta: { lastSeq: fetches === 1 ? 10 : 25 } }) };
    });
    connect({ onState: () => undefined });
    const ws = FakeSocket.last!;
    ws.receive({ t: 'hello', stream: 'openarena:unconfigured', lastSeq: 10, version: 'test', startedAt: '2026-12-21T09:00:00.000Z' });
    await vi.advanceTimersByTimeAsync(100);
    expect(fetches).toBe(1);
    // A reconnect to the same core resumes without a reload.
    ws.receive({ t: 'hello', stream: 'openarena:unconfigured', lastSeq: 12, version: 'test', startedAt: '2026-12-21T09:00:00.000Z' });
    await vi.advanceTimersByTimeAsync(100);
    expect(fetches).toBe(1);
    expect(ws.sent.at(-1)).toEqual({ t: 'resume', stream: 'openarena:unconfigured', afterSeq: 10 });
    // Another setup event opened: same stream name, a higher sequence, a new core start. Load it all again.
    ws.receive({ t: 'hello', stream: 'openarena:unconfigured', lastSeq: 25, version: 'test', startedAt: '2026-12-21T09:05:00.000Z' });
    await vi.advanceTimersByTimeAsync(100);
    expect(fetches).toBe(2);
    expect(ws.sent.at(-1)).toEqual({ t: 'resume', stream: 'openarena:unconfigured', afterSeq: 25 });
  });
});
