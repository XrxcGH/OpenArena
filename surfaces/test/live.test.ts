import { afterEach, describe, expect, it, vi } from 'vitest';
import { MESSAGES } from '@openarena/domain';
import { connect } from '../shared/client.js';
import { deckRows } from '../shared/model.js';
import { LIVE_SCORES_LINE, SAYS, STRIP_WORDS } from '../shared/says.js';
import { T0, iso, record, stateWith } from './fixtures.js';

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

describe('client.js and the live score', () => {
  it('passes a live score to onEvent without reloading public state; a match event still reloads', async () => {
    vi.useFakeTimers();
    const fetched: string[] = [];
    vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test' });
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('fetch', async (url: string) => {
      fetched.push(url);
      return { ok: true, json: async () => ({ meta: { lastSeq: 5 } }) };
    });
    const events: string[] = [];
    connect({ onState: () => undefined, onEvent: (e: { type: string }) => events.push(e.type) });
    const ws = FakeSocket.last!;
    ws.receive({ t: 'hello', stream: 'openarena:shop-live', lastSeq: 5, version: 'test' });
    await vi.advanceTimersByTimeAsync(100);
    expect(fetched).toEqual(['/api/public-state']);
    ws.receive({ t: 'event', event: { stream: 'openarena:shop-live', seq: 6, type: 'score.realtime', data: { matchKey: 'pm1', sides: [{ id: 'red', score: 4 }] } } });
    await vi.advanceTimersByTimeAsync(100);
    expect(events).toEqual(['score.realtime']);
    expect(fetched).toEqual(['/api/public-state']);
    ws.receive({ t: 'event', event: { stream: 'openarena:shop-live', seq: 7, type: 'match.loaded', data: { matchKey: 'pm2' } } });
    await vi.advanceTimersByTimeAsync(100);
    expect(events).toEqual(['score.realtime', 'match.loaded']);
    expect(fetched).toEqual(['/api/public-state', '/api/public-state']);
  });
});

describe('deckRows with live scores', () => {
  it('gives an on-field running row its live score, a committed row its final, and upcoming rows none', () => {
    const running = record(3, 'running', ['99901', '99902'], ['99903', '99904'], { startedAt: iso(T0) });
    const done = { ...record(2, 'committed', ['99905', '99906'], ['99907', '99908']) };
    done.match = { ...done.match, fieldId: '2' };
    const next = record(4, 'scheduled', ['99901', '99905'], ['99903', '99907']);
    const state = stateWith([running, done, next], {
      results: { 'demo:qm2': { matchKey: 'demo:qm2', official: true, source: 'openarena', sides: [{ id: 'red', teams: [], score: 40 }, { id: 'blue', teams: [], score: 22 }], result: { winner: 'red', tie: false } } },
    });
    const live = { 'demo:qm3': [{ id: 'red', score: 12 }, { id: 'blue', score: 3 }] };
    const rows = deckRows(state, T0, null, live);
    const by = Object.fromEntries(rows.map((r) => [r.record.match.number, r]));
    expect(by[3]).toMatchObject({ scores: { red: 12, blue: 3 }, scoreKind: 'live' });
    expect(by[2]).toMatchObject({ scores: { red: 40, blue: 22 }, scoreKind: 'final' });
    expect(by[4]).toMatchObject({ scores: null, scoreKind: null });
    // Without a live score, the running row shows none.
    expect(deckRows(state, T0, null).find((r) => r.record.match.number === 3)).toMatchObject({ scores: null, scoreKind: null });
  });
});

describe('live score words', () => {
  it('match the domain catalog word for word', () => {
    expect(SAYS.scoring).toEqual({ what: MESSAGES['surface.scoring'].what, todo: MESSAGES['surface.scoring'].todo });
    expect(SAYS.underReview).toEqual({ what: MESSAGES['surface.underReview'].what, todo: MESSAGES['surface.underReview'].todo });
    expect(SAYS.scoring.todo).toBe('The final score shows when the head referee commits it.');
  });

  it('use no en or em dashes', () => {
    const all = [...Object.values(SAYS).flatMap((l) => [l.what, l.todo]), LIVE_SCORES_LINE, ...Object.values(STRIP_WORDS)];
    for (const s of all) expect(s, s).not.toMatch(/[\u2013\u2014]/);
  });
});
