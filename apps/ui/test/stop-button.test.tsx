import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEND_TIMEOUT_MS } from '../../desktop/src/stopLoop.js';
import { stopAll } from '../src/pages/robotApi.js';
import { StopWaiting } from '../src/shell/StopWaiting.js';

type Sent = { press: { id: string; at: number; copy: number } };
const sent: Sent[] = [];
/** A core that answers the n-th copy with this, or not at all. */
function core(answer: (n: number) => Response | 'broken' | null): void {
  vi.stubGlobal('fetch', (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body) as Sent);
    const a = answer(sent.length);
    if (a === 'broken') return Promise.reject(new TypeError('Failed to fetch'));
    return a ? Promise.resolve(a) : new Promise(() => undefined);
  });
}
const done = () => new Response(JSON.stringify({ ok: true, stops: [], aborted: ['qm1'], overrides: [] }));
const bar = () => renderToString(<StopWaiting />);

beforeEach(() => {
  sent.length = 0;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the Stop All button of the page', () => {
  it('says after 2 seconds that the stop is not confirmed, and keeps sending the same press until the core answers', async () => {
    core((n) => (n < 4 ? null : done()));
    const result = stopAll();
    expect(bar()).toBe('');
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
    expect(bar()).toContain('Stop All is not confirmed. Stop the robots by hand now.');
    await vi.advanceTimersByTimeAsync(2 * SEND_TIMEOUT_MS);
    expect((await result).says).toContain('Qualification 1 is stopped.');
    expect(sent.map((s) => s.press.copy)).toEqual([1, 2, 3, 4]);
    expect(new Set(sent.map((s) => `${s.press.id} ${s.press.at}`)).size).toBe(1);
    expect(bar()).toBe('');
  });

  it('keeps on while the core restarts, and through an error page', async () => {
    core((n) => (n < 3 ? 'broken' : n === 3 ? new Response('OpenArena hit an error', { status: 500 }) : done()));
    const result = stopAll();
    await vi.advanceTimersByTimeAsync(10);
    expect(bar()).toContain('not confirmed');
    await vi.advanceTimersByTimeAsync(5000);
    expect((await result).refused).toEqual([]);
    expect(sent).toHaveLength(4);
  });

  it('takes a plain refusal as the answer', async () => {
    core(() => new Response('This page opens only on the OpenArena computer.', { status: 403 }));
    expect((await stopAll()).refused).toEqual(['OpenArena refused Stop All.']);
    expect(sent).toHaveLength(1);
  });

  it('hands the press to the desktop app, and tells it when the answer is here', async () => {
    const app = { press: vi.fn(async () => undefined), done: vi.fn(async () => undefined) };
    vi.stubGlobal('window', { openarena: { desktop: { stopAll: app } } });
    core(() => done());
    await stopAll();
    const { id, at } = sent[0]!.press;
    expect(app.press).toHaveBeenCalledWith({ id, at });
    expect(app.done).toHaveBeenCalledWith(id);
  });

  it('says so when a match started after the press, and was not stopped', async () => {
    core(() => new Response(JSON.stringify({ ok: true, stops: [], aborted: [], overrides: [], later: true })));
    expect((await stopAll()).refused[0]).toContain('press Stop All again');
  });
});
