// What the robot pages say after an action the core did while the event log could not take it yet.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { benchAction, robotAction } from '../src/pages/robotApi.js';

const answers = (body: object) => vi.stubGlobal('fetch', async () => ({ json: async () => body }));
afterEach(() => vi.unstubAllGlobals());

describe('robotAction', () => {
  it('tells an action that is not saved yet from one that is, and neither is a refusal', async () => {
    answers({ ok: true, saved: false });
    expect(await robotAction('team-stop')).toEqual({ refused: null, notSaved: 'Done, but not saved to the event log yet.' });
    answers({ ok: true });
    expect(await robotAction('team-stop')).toEqual({ refused: null, notSaved: null });
  });

  it('gives the sentence of a refusal', async () => {
    answers({ ok: false, says: 'No robot.' });
    expect(await robotAction('disable')).toEqual({ refused: 'No robot.', notSaved: null });
  });
});

it('says when a press was made that can start a robot, and leaves a stop as it is', async () => {
  const sent: any[] = [];
  vi.stubGlobal('fetch', async (_path: string, { body }: { body: string }) => (sent.push(JSON.parse(body)), { json: async () => ({ ok: true }) }));
  await robotAction('go');
  await benchAction('bench-mark', { mark: 'go' });
  await robotAction('team-stop');
  await benchAction('bench-mark', { mark: 'stop' });
  expect(sent.map((b) => Math.abs(Date.now() - b.pressedAt) < 2000)).toEqual([true, true, false, false]);
});

describe('an action with no answer', () => {
  let signals: AbortSignal[];
  beforeEach(() => {
    vi.useFakeTimers();
    signals = [];
    vi.stubGlobal('fetch', (_path: string, { signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      return new Promise((_, fail) => signal.addEventListener('abort', () => fail(new DOMException('Ended', 'AbortError'))));
    });
  });
  afterEach(() => vi.useRealTimers());
  const after = async (press: Promise<unknown>, ms: number) => {
    let got: unknown = null;
    void press.then((r) => (got = r));
    await vi.advanceTimersByTimeAsync(ms);
    return got;
  };
  const why = expect.stringMatching(/not known whether this worked. If a robot is moving, call for the team STOP/);

  it('ends after its time, so it never starts a robot later', async () => {
    const go = robotAction('go');
    expect(await after(go, 9000)).toBeNull();
    expect(await after(go, 1500)).toEqual({ refused: why, notSaved: null });
    expect(await after(benchAction('bench-start'), 10_500)).toEqual({ says: why });
    expect(signals.every((s) => s.aborted)).toBe(true);
    // The admin code may wait for its turn.
    expect(await after(robotAction('setting', { value: 'test', adminCode: 'x' }), 60_000)).toBeNull();
  });

  it('says so sooner for a stop, which stays on its way', async () => {
    for (const a of ['disable', 'team-stop']) expect(await after(robotAction(a), 4100), a).toEqual({ refused: why, notSaved: null });
    expect(await after(benchAction('bench-abort'), 4100)).toEqual({ says: why });
    expect(await after(benchAction('bench-mark', { mark: 'stop' }), 4100)).toEqual({ says: why });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(signals.some((s) => s.aborted)).toBe(false);
  });
});
