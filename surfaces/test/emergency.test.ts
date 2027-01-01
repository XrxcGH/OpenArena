/** The emergency plate and a stopped match come straight from the live event: a slow state fetch never holds them back. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { El } from './el.js';
import { T0, iso, record, stateWith } from './fixtures.js';

class FakeSocket {
  static last: FakeSocket;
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
  drop() {
    for (const fn of this.listeners.get('close') ?? []) fn({});
  }
}

const STREAM = 'openarena:demo';
const EVACUATE = { kind: 'evacuate', message: 'Leave the building now.', raisedBy: 'desk' };
const SHELTER = { kind: 'shelter', message: 'Go to the shelter.', raisedBy: 'desk' };
const STORM = { kind: 'shelter', message: 'East hallway', place: 'East hallway', raisedBy: 'desk' };
const hello = (lastSeq: number, stream = STREAM) => ({ t: 'hello', stream, lastSeq, version: 'test' });
const ev = (seq: number, type: string, data: object, stream = STREAM) => ({ stream, seq, type, data, at: iso(T0 + 30_000) });
const live = (event: object) => FakeSocket.last.receive({ t: 'event', event });
const raised = (seq: number, data: object = EVACUATE) => ev(seq, 'emergency.raised', data);
const cleared = (seq: number, kind = 'evacuate') => ev(seq, 'emergency.cleared', { kind, clearedBy: 'desk' });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Every page that shows the plate runs in one of these shells. `plate`: the front page and the test card. */
const SHELLS = ['surface', 'tablet', 'plate'] as const;

/** Opens a page. Each state fetch waits until the test answers it with `land`. */
async function open(shell: (typeof SHELLS)[number]) {
  vi.useFakeTimers();
  vi.resetModules();
  vi.setSystemTime(T0);
  const plate = new El('div');
  plate.classList.add('fs-hidden');
  const waiting: Array<(state: unknown) => void> = [];
  vi.stubGlobal('location', { protocol: 'http:', host: 'desk.test', search: '' });
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('window', { addEventListener: () => undefined });
  vi.stubGlobal('document', { documentElement: new El('html'), createElement: (t: string) => new El(t), createTextNode: (t: string) => t, getElementById: (id: string) => (id === 'emergency' ? plate : null), body: new El('body'), addEventListener: () => undefined });
  vi.stubGlobal('fetch', (url: string) => new Promise((done) => url === '/api/public-state' && waiting.push((s) => done({ ok: true, json: async () => structuredClone(s) }))));
  const drawn: any[] = [];
  const scores: any[] = [];
  if (shell === 'surface') {
    const { startSurface } = await import('../shared/surface.js');
    startSurface({
      render: (c: any) => {
        drawn.push(c.state);
        scores.push(structuredClone(c.live));
      },
      emergency: plate as never,
    });
  } else if (shell === 'plate') {
    const { connectPlate } = await import('../shared/surface.js');
    const { markSimulation } = await import('../shared/client.js');
    connectPlate(plate as never, {
      onState: (s: any) => {
        markSimulation(s);
        drawn.push(s);
      },
    });
  } else {
    const { startTablet } = await import('../shared/tablet.js');
    startTablet({ onState: (s: any) => drawn.push(s) });
  }
  return {
    drawn,
    scores,
    waiting,
    shown: () => (plate.classList.contains('fs-hidden') ? null : plate.textContent),
    /** Answers the oldest fetch still waiting. */
    land: async (lastSeq: number, emergency: object | null = null, records = [record(1, 'running', ['99901'], ['99903'], { startedAt: iso(T0) })]) => {
      waiting.shift()!(stateWith(records, { meta: { stream: STREAM, lastSeq, eventKey: 'demo', program: 'ftc' }, alerts: { emergency, statusCard: null } } as object));
      await vi.advanceTimersByTimeAsync(0);
    },
    /** Lets the short wait before a fetch pass. */
    ask: () => vi.advanceTimersByTimeAsync(60),
  };
}

it.each(SHELLS)('marks a %s page of a made-up event, whatever its name, and over the emergency plate (12-31, S-1)', async (shell) => {
  const p = await open(shell);
  FakeSocket.last.receive(hello(10));
  await p.ask();
  p.waiting.shift()!(stateWith([], { meta: { stream: STREAM, lastSeq: 10, eventKey: 'demo', program: 'ftc' }, event: { name: 'Bay Area Regional' }, alerts: { emergency: EVACUATE, statusCard: null }, simulation: true } as object));
  await vi.advanceTimersByTimeAsync(0);
  expect(p.shown()).toContain(EVACUATE.message);
  expect((document.body as unknown as El).textContent).toBe('SIMULATION');
  expect(((document.body as unknown as El).children[0] as El & { className: string }).className).toBe(shell === 'surface' ? 'sim-mark venue' : 'sim-mark');
});

it('has the look of the mark on every page, above the plate', () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const z = (css: string, rule: string) => Number(new RegExp(`${rule} \\{[^}]*z-index: (\\d+)`).exec(css)?.[1]);
  const pages = readdirSync(new URL('..', import.meta.url)).filter((dir) => existsSync(new URL(`../${dir}/index.html`, import.meta.url)));
  expect(pages.length).toBeGreaterThan(6);
  for (const dir of pages) {
    expect(read(`${dir}/index.html`), dir).toContain('/s/shared/simulation.css');
    // The front page and the test card have no shell, so they ask for it themselves.
    if (dir === 'front' || dir === 'testcard') {
      expect(read(`${dir}/${dir}.js`), dir).toMatch(/markSimulation\b(?!.*from)/);
      expect(read(`${dir}/${dir}.js`), dir).toMatch(/connectPlate\((byId|\$)\('emergency'\)/);
      expect(read(`${dir}/index.html`), dir).toContain('/s/shared/surface.css');
      expect(read(`${dir}/index.html`), dir).toContain('/s/shared/brand/theme.css');
    }
  }
  expect(z(read('shared/simulation.css'), '\\.sim-mark')).toBeGreaterThan(z(read('shared/surface.css'), '\\.fs-emergency'));
});

it.each(SHELLS)('never marks a real event on a %s page, whatever its name', async (shell) => {
  const p = await open(shell);
  FakeSocket.last.receive(hello(10));
  await p.ask();
  p.waiting.shift()!(stateWith([], { meta: { stream: STREAM, lastSeq: 10, eventKey: 'demo', program: 'ftc' }, event: { name: 'SIMULATION day' } } as object));
  await vi.advanceTimersByTimeAsync(0);
  expect((document.body as unknown as El).textContent).not.toContain('SIMULATION');
});

describe.each(SHELLS)('the emergency plate on a %s page', (shell) => {
  const ready = async () => {
    const p = await open(shell);
    FakeSocket.last.receive(hello(10));
    await p.ask();
    await p.land(10);
    return p;
  };

  it('shows and clears from the event, before any fetch answers', async () => {
    const p = await ready();
    live(raised(11));
    expect(p.shown()).toContain('Leave the building now.');
    live(raised(12, SHELTER));
    expect(p.shown()).toContain('Go to the shelter.');
    live(cleared(13, 'shelter'));
    expect(p.shown()).toBeNull();
  });

  it('sends people to the shelter place in a storm, also from the state', async () => {
    const p = await ready();
    live(raised(11, STORM));
    expect(p.shown()).toBe('Go to shelterEast hallway');
    live(raised(12, { ...SHELTER, message: 'Stay inside.' }));
    expect(p.shown()).toBe('Shelter in placeStay inside.');
    await p.ask();
    await p.land(13, STORM);
    expect(p.shown()).toBe('Go to shelterEast hallway');
  });

  it('shows before the first state has landed', async () => {
    const p = await open(shell);
    FakeSocket.last.receive(hello(10));
    live(raised(11));
    expect(p.shown()).toContain('Leave the building now.');
  });

  it('an older fetch that lands later neither removes a new emergency nor brings back a cleared one', async () => {
    const p = await ready();
    live(ev(11, 'match.loaded', { matchKey: 'x' }));
    await p.ask();
    live(raised(12));
    await p.land(11);
    expect(p.shown()).toContain('Leave the building now.');
    await p.ask();
    live(cleared(13));
    await p.land(12, EVACUATE);
    expect(p.shown()).toBeNull();
    // The state that has the clear takes over, and a later one is believed.
    await p.ask();
    await p.land(13);
    expect(p.shown()).toBeNull();
    live(ev(14, 'match.loaded', { matchKey: 'x' }));
    await p.ask();
    await p.land(15, SHELTER);
    expect(p.shown()).toContain('Go to the shelter.');
  });

  it('missed events sent again after a reconnect end in the right state', async () => {
    const p = await ready();
    live(raised(11));
    FakeSocket.last.drop();
    await vi.advanceTimersByTimeAsync(600);
    FakeSocket.last.receive(hello(14));
    FakeSocket.last.receive({ t: 'events', stream: STREAM, events: [raised(11), cleared(12), raised(13, SHELTER), cleared(14, 'shelter')] });
    expect(p.shown()).toBeNull();
    FakeSocket.last.receive({ t: 'events', stream: STREAM, events: [raised(15), cleared(16), raised(17, SHELTER)] });
    expect(p.shown()).toContain('Go to the shelter.');
  });

  it('a new event folder starts clean', async () => {
    const p = await ready();
    live(raised(500));
    FakeSocket.last.receive(hello(3, STREAM));
    await p.ask();
    // The first fetch belongs to the old log.
    while (p.waiting.length > 1) await p.land(499, EVACUATE);
    await p.land(3);
    expect(p.shown()).toBeNull();
    live(raised(4, SHELTER));
    expect(p.shown()).toContain('Go to the shelter.');
  });

  it('a stopped match is drawn from its event, and an older fetch does not start it again', async () => {
    const p = await ready();
    const state = () => p.drawn.at(-1).matches.byKey['demo:qm1'].state;
    live(ev(11, 'score.review.started', { matchKey: 'other' }));
    await p.ask();
    live(ev(12, 'match.aborted', { matchKey: 'demo:qm1' }));
    expect(state()).toBe('aborted');
    await p.land(11);
    expect(state()).toBe('aborted');
    await p.ask();
    await p.land(13, null, [record(1, 'replayPending', ['99901'], ['99903'])]);
    expect(state()).toBe('replayPending');
  });

  it('missed events that come in lots are drawn only where the last lot ends', async () => {
    const p = await ready();
    FakeSocket.last.drop();
    await vi.advanceTimersByTimeAsync(600);
    FakeSocket.last.receive(hello(150));
    const lot = (events: object[], more = false) => FakeSocket.last.receive({ t: 'events', stream: STREAM, ...(more ? { more } : {}), events });
    lot([raised(11)], true);
    expect(p.shown()).toBeNull();
    // The link drops again between two lots: what came is still waiting for the end.
    FakeSocket.last.drop();
    await vi.advanceTimersByTimeAsync(1100);
    FakeSocket.last.receive(hello(150));
    lot([cleared(111), raised(112, SHELTER)], true);
    expect(p.shown()).toBeNull();
    // The last lot may hold nothing a screen may see.
    lot([]);
    expect(p.shown()).toContain('Go to the shelter.');
  });

  it('a match stopped and started again while the link was down is never drawn as stopped', async () => {
    const p = await ready();
    const before = p.drawn.length;
    FakeSocket.last.drop();
    await vi.advanceTimersByTimeAsync(600);
    FakeSocket.last.receive(hello(14));
    const k = { matchKey: 'demo:qm1' };
    FakeSocket.last.receive({ t: 'events', stream: STREAM, events: [ev(11, 'match.aborted', k), ev(12, 'score.review.decided', { ...k, decision: 'replay' }), ev(13, 'match.loaded', k), ev(14, 'match.started', k)] });
    await p.ask();
    await p.land(14);
    expect(p.drawn.slice(before).map((s) => s.matches.byKey['demo:qm1'].state)).not.toContain('aborted');
    // Stopped once more, it is.
    live(ev(15, 'match.aborted', k));
    expect(p.drawn.at(-1).matches.byKey['demo:qm1'].state).toBe('aborted');
  });

  it('a fetch from before a stopped match moved on does not show it running again', async () => {
    const p = await ready();
    const k = { matchKey: 'demo:qm1' };
    live(ev(11, 'score.review.started', { matchKey: 'other' }));
    await p.ask();
    live(ev(12, 'match.aborted', k));
    live(ev(13, 'match.unloaded', k));
    await p.land(11);
    expect(p.drawn.at(-1).matches.byKey['demo:qm1'].state).toBe('aborted');
    await p.ask();
    await p.land(13, null, [record(1, 'scheduled', ['99901'], ['99903'])]);
    expect(p.drawn.at(-1).matches.byKey['demo:qm1'].state).toBe('scheduled');
  });
});

describe('the emergency plate and the rest of the page', () => {
  it('hands the page the emergency, and keeps the live score', async () => {
    const p = await open('surface');
    FakeSocket.last.receive(hello(10));
    await p.ask();
    await p.land(10);
    const score = [{ id: 'red', score: 12 }, { id: 'blue', score: 3 }];
    live(ev(11, 'score.realtime', { matchKey: 'demo:qm1', sides: score }));
    live(raised(12));
    expect(p.drawn.at(-1).alerts.emergency).toEqual({ kind: 'evacuate', message: 'Leave the building now.' });
    expect(p.scores.at(-1)).toEqual({ 'demo:qm1': score });
  });
});

it('shows the emergency of a beat on a screen that has no state yet, and lets the state take it away', async () => {
  const p = await open('surface');
  FakeSocket.last.receive(hello(10));
  await p.ask();
  expect(p.shown()).toBeNull();
  FakeSocket.last.receive({ t: 'beat', now: T0, emergency: { kind: EVACUATE.kind, message: EVACUATE.message } });
  expect(p.shown()).toContain(EVACUATE.message);
  expect(p.drawn).toEqual([]);
  FakeSocket.last.receive({ t: 'beat', now: T0, emergency: null });
  expect(p.shown()).toContain(EVACUATE.message);
  await p.land(12);
  expect(p.shown()).toBeNull();
});
