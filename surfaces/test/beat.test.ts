/** What a screen does with the core's message of every second, and with a match that is loaded, started, or posted. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { behind, isLate, missedEmergency } from '../shared/beat.js';
import { El } from './el.js';
import { T0, iso, record, stateWith } from './fixtures.js';

class FakeSocket {
  static last: FakeSocket;
  listeners = new Map<string, Array<(e: { data?: string }) => void>>();
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  addEventListener(type: string, fn: (e: { data?: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  send() {}
  close() {}
  receive(msg: unknown) {
    for (const fn of this.listeners.get('message') ?? []) fn({ data: JSON.stringify(msg) });
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('beat.js', () => {
  const running = record(4, 'running', ['99901'], ['99903'], { startedAt: iso(T0) } as object);
  const key = running.match.matchKey;
  const state = stateWith([running], { matches: { byKey: { [key]: running }, order: [key], onField: { '1': key } } } as never);
  const field = { fieldId: '1', matchKey: key, state: 'running', startedAt: iso(T0) };
  const beat = { now: T0, n: 1, emergency: null, fields: [field] };

  it('is late once it is over 5 s old', () => {
    expect([isLate(beat, T0 + 5000), isLate(beat, T0 + 5001)]).toEqual([false, true]);
  });

  it('sees a match, an attempt, or an emergency the screen does not have', () => {
    expect(behind(state, beat)).toBe('');
    expect(behind(state, { now: T0 })).toBe('');
    expect(behind(state, { ...beat, fields: [{ ...field, state: 'aborted' }] })).not.toBe('');
    expect(behind(state, { ...beat, fields: [{ ...field, startedAt: iso(T0 + 1) }] })).not.toBe('');
    const emergency = { kind: 'storm', message: 'Go inside.' };
    expect(missedEmergency(state, { ...beat, emergency })).toEqual(emergency);
    // The core has none any more: the plate stays until the core's own state takes it away.
    const up = { ...state, alerts: { ...state.alerts, emergency } };
    expect(missedEmergency(up, beat)).toBeNull();
    expect(behind(up, beat)).not.toBe('');
  });
});

/** A page of the frame every screen runs in. With `hang` the core's state never answers. */
async function page(state: object) {
  vi.useFakeTimers();
  vi.resetModules();
  vi.setSystemTime(T0);
  vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test', search: '' });
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('window', { addEventListener: () => undefined });
  vi.stubGlobal('document', { documentElement: new El('html'), getElementById: () => null, createElement: (t: string) => new El(t) });
  const from = performance.now();
  const core = () => T0 + performance.now() - from;
  const p = { core, asked: 0, hang: false, last: null as any, emergency: new El('div'), band: new El('div'), n: 0 };
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/api/public-state') {
      p.asked += 1;
      if (p.hang) return new Promise(() => undefined);
    }
    return { ok: true, json: async () => (url === '/api/time' ? { now: core() } : url === '/api/public-state' ? structuredClone(state) : { pack: null, profile: null }) };
  });
  const { startSurface } = await import('../shared/surface.js');
  const draw = (c: any) => (p.last = c);
  startSurface({ render: draw, tick: draw, emergency: p.emergency as never, reconnectStrip: p.band as never, lastUpdated: () => true });
  FakeSocket.last.receive({ t: 'hello', stream: 'openarena:demo', lastSeq: 10, version: 'test', beatMs: 1000, now: T0 });
  await vi.advanceTimersByTimeAsync(200);
  const beat = async (count: number, extra: object = {}) => {
    for (let i = 0; i < count; i += 1) {
      await vi.advanceTimersByTimeAsync(1000);
      FakeSocket.last.receive({ t: 'beat', n: (p.n += 1), now: core(), emergency: null, ...extra });
    }
  };
  let seq = 10;
  const event = (type: string, data: object, extra: object = {}) => FakeSocket.last.receive({ t: 'event', event: { stream: 'openarena:demo', seq: (seq += 1), type, data, at: iso(core()), ...extra } });
  return { p, beat, event };
}

const withField = (r: ReturnType<typeof record>, patch: object = {}) =>
  stateWith([r], { meta: { lastSeq: 10 }, matches: { byKey: { [r.match.matchKey]: r }, order: [r.match.matchKey], onField: { '1': null } }, screens: { resultSec: 30, leadSec: null, results: [], again: [] }, ...patch } as never);

describe('a screen that waits for no fetch', () => {
  it('shows a match that is loaded, started, and posted from the message', async () => {
    const r = record(4, 'scheduled', ['99901'], ['99903']);
    const key = r.match.matchKey;
    const card = { kind: 'technicalDelay', message: '', returnAt: null, raisedAt: iso(T0), fieldId: '1' };
    const { p, event } = await page(withField(r, { alerts: { emergency: null, statusCard: card } }));
    p.hang = true;
    const { screenOrder } = await import('../shared/screen-order.js');
    const shown = () => screenOrder(p.last.state, p.last.now(), { posted: p.last.posted });
    event('match.loaded', { matchKey: key, fieldId: '1', isReplay: false, sides: r.match.sides });
    expect(p.last.state.matches).toMatchObject({ onField: { '1': key }, byKey: { [key]: { state: 'loaded' } } });
    event('match.started', { matchKey: key, fieldId: '1' });
    expect(shown()).toMatchObject({ kind: 'match', record: { state: 'running', startedAt: iso(p.core()) } });
    // Play goes on there, so the delay is over.
    expect(p.last.state.alerts.statusCard).toBeNull();
    const result = { matchKey: key, official: true, source: 'openarena', sides: [{ id: 'red', teams: [], score: 9 }, { id: 'blue', teams: [], score: 4 }] };
    event('match.posted', { matchKey: key }, { result });
    expect(shown()).toMatchObject({ kind: 'result', record: { state: 'posted' } });
    expect(p.last.state.results[key]).toEqual(result);
    expect(p.last.state.matches.onField['1']).toBeNull();
  });

  it('waits for the state when an older core posts with no result', async () => {
    const r = record(4, 'committed', ['99901'], ['99903']);
    const { p, event } = await page(withField(r));
    p.hang = true;
    event('match.posted', { matchKey: r.match.matchKey });
    expect(p.last.state.matches.byKey[r.match.matchKey].state).toBe('committed');
  });
});

describe('a screen and the beat', () => {
  it('shows an emergency it missed at once, and loads the state again once', async () => {
    const { p, beat } = await page(withField(record(4, 'scheduled', ['99901'], ['99903'])));
    expect(p.asked).toBe(1);
    p.hang = true;
    const missed = { emergency: { kind: 'shelter', message: 'Stay.' }, fields: [] };
    await beat(1, missed);
    expect(p.last.state.alerts.emergency).toEqual(missed.emergency);
    await beat(3, missed);
    expect(p.asked).toBe(2);
  });

  it('loads the state again, once, when a field stays different', async () => {
    const { p, beat } = await page(withField(record(4, 'scheduled', ['99901'], ['99903'])));
    const fields = [{ fieldId: '1', matchKey: 'other', state: 'loaded', startedAt: null }];
    await beat(1, { fields });
    expect(p.asked).toBe(1);
    await beat(6, { fields });
    expect(p.asked).toBe(2);
  });

  it('says when it was last right once beats only come late, and is well again with a fresh one', async () => {
    const { p, beat } = await page(withField(record(4, 'scheduled', ['99901'], ['99903'])));
    await beat(3);
    expect(p.last.status).toBe('live');
    for (let i = 0; i < 7; i += 1) await beat(1, { now: p.core() - 8000 });
    expect(p.last.status).toBe('reconnecting');
    expect(p.band.classList.contains('fs-hidden')).toBe(false);
    expect(p.band.textContent).toMatch(/^LAST UPDATED \d+:\d\d/);
    await beat(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(p.last.status).toBe('live');
    expect(p.band.classList.contains('fs-hidden')).toBe(true);
  });
});
