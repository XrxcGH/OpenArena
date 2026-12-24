/** Stop All and the reads of a page on another computer: a plain http page, an older browser, a clock that is wrong. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let sent: Array<{ id: string; at: number | null }> = [];

beforeEach(() => {
  vi.resetModules();
  sent = [];
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    if (url === '/api/time') return Response.json({ now: 5_000_000 });
    sent.push(JSON.parse(init!.body!).press);
    return Response.json({ ok: true });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('gives no time of the press before the core told its own', async () => {
  const { sendStopAll } = await import('../src/lib/stopSend.js');
  const { followCore } = await import('../src/lib/coreClock.js');
  await sendStopAll();
  await followCore(5_000_000);
  await sendStopAll();
  expect(sent[0]!.at).toBeNull();
  expect(Math.abs(sent[1]!.at! - 5_000_000)).toBeLessThan(1000);
});

it('goes out from a page that has no randomUUID, each press with its own id', async () => {
  vi.stubGlobal('crypto', {});
  const { sendStopAll } = await import('../src/lib/stopSend.js');
  await sendStopAll();
  await sendStopAll();
  expect(new Set(sent.map((p) => p.id)).size).toBe(2);
  expect(sent.every((p) => typeof p.id === 'string' && p.id.length > 8)).toBe(true);
});

it('reads end with the link also in a browser that has no AbortSignal.any', async () => {
  const any = AbortSignal.any;
  (AbortSignal as { any?: unknown }).any = undefined;
  try {
    const { readSignal, saveSignal, setLinkDown } = await import('../src/lib/link.js');
    vi.useFakeTimers();
    const own = new AbortController();
    const [one, two, save] = [readSignal(), readSignal(own.signal), saveSignal()];
    own.abort();
    expect([one.aborted, two.aborted]).toEqual([false, true]);
    setLinkDown(true);
    expect([one.aborted, readSignal().aborted, save.aborted]).toEqual([true, true, false]);
    setLinkDown(false);
    expect(readSignal().aborted).toBe(false);
    // A save waits a little longer for its answer, and a new one is not ended with it.
    const next = saveSignal();
    vi.advanceTimersByTime(5000);
    expect([save.aborted, next.aborted]).toEqual([true, false]);
  } finally {
    vi.useRealTimers();
    AbortSignal.any = any;
  }
});
