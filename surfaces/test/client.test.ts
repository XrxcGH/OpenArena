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

describe('restartOnError', () => {
  it('waits 3 s, then longer for back-to-back crashes, and starts over after a quiet 10 min', async () => {
    const { nextRestart, RESTART_QUIET_MS } = await import('../shared/client.js');
    let last: { count: number; at: number } | null = null;
    const waits: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const next = nextRestart(last, 1000 * i);
      waits.push(next.delayMs);
      last = { count: next.count, at: 1000 * i };
    }
    expect(waits).toEqual([3000, 10000, 30000, 60000, 60000]);
    expect(nextRestart(last, 4000 + RESTART_QUIET_MS + 1).delayMs).toBe(3000);
    expect(nextRestart({ count: Number.NaN, at: 0 }, 1).delayMs).toBe(3000);
  });

  it('never wipes the page, so the emergency plate stays, and always schedules a reload', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../shared/client.js', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('export function restartOnError'));
    expect(src).not.toContain('body.replaceChildren');
    expect(body).toContain('location.reload()');
    expect(body).toContain('emergencyShowing()');
    expect(body).toContain('document.body.append(box)');
    // The overlay sits under the emergency plate on every page.
    const surface = readFileSync(new URL('../shared/surface.css', import.meta.url), 'utf8');
    const tablet = readFileSync(new URL('../shared/tablet.css', import.meta.url), 'utf8');
    const z = (css: string, sel: string) => Number(new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{[^}]*z-index:\\s*(\\d+)`).exec(css)?.[1]);
    expect(z(surface, '.fs-crash')).toBeLessThan(z(surface, '.fs-emergency'));
    expect(z(tablet, 'body.tablet .fs-crash')).toBeLessThan(z(tablet, 'body.tablet .fs-emergency'));
  });

  it('says when it restarts, with no dashes', async () => {
    const { crashLine } = await import('../shared/says.js');
    expect(crashLine(5).todo).toContain('restarts in 5 s');
    expect(crashLine(null).todo).toContain('when the emergency message is cleared');
    expect(JSON.stringify([crashLine(5), crashLine(null)])).not.toMatch(/[\u2013\u2014]/);
  });

  it('keeps the emergency plate and reloads only after it clears', async () => {
    vi.useFakeTimers();
    const listeners = new Map<string, () => void>();
    const appended: unknown[] = [];
    const emergency = { classList: { contains: (c: string) => c === 'fs-hidden' && hidden } };
    let hidden = false;
    let reloads = 0;
    const el = () => ({ classList: { remove: () => undefined, add: () => undefined }, dataset: {} as Record<string, string>, replaceChildren: () => undefined, append: () => undefined, setAttribute: () => undefined, textContent: '' });
    vi.stubGlobal('window', { addEventListener: (t: string, fn: () => void) => listeners.set(t, fn) });
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => undefined });
    vi.stubGlobal('location', { reload: () => (reloads += 1) });
    vi.stubGlobal('document', {
      body: { append: (n: unknown) => appended.push(n), replaceChildren: () => { throw new Error('wiped the page'); } },
      createElement: el,
      getElementById: (id: string) => (id === 'emergency' ? emergency : null),
    });
    const { restartOnError } = await import('../shared/client.js');
    restartOnError();
    restartOnError();
    listeners.get('error')!();
    listeners.get('error')!();
    expect(appended).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reloads).toBe(0);
    hidden = true;
    await vi.advanceTimersByTimeAsync(1500);
    expect(reloads).toBe(1);
  });
});

describe('client.js socket name', () => {
  it("says which surface it is, and marks the desk's projector preview so the core leaves it out of the screen count", () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ meta: { lastSeq: 0 } }) }));
    vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test', pathname: '/s/display/', search: '?field=1&preview=1' });
    connect({ onState: () => undefined });
    expect(FakeSocket.last!.url).toBe('ws://desk.test/ws?surface=display&field=1&preview=1');
    vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test', pathname: '/s/display/', search: '?field=1' });
    connect({ onState: () => undefined });
    expect(FakeSocket.last!.url).toBe('ws://desk.test/ws?surface=display&field=1');
  });
});
