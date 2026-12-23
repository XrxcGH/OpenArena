/**
 * A link that goes silent but stays open: a cable pulled past a switch, or a
 * tablet that walked out of range. Real sockets run through a small relay
 * that stops passing bytes and never closes, so neither end hears a close.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, connect as dial, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startCore, type RunningCore } from '../src/core.js';
import { El } from '../../../surfaces/test/el.js';
import { Device } from './device.js';

const CODE = 'gw-admin-71x';
const SETTINGS = {
  eventKey: 'shop-links',
  name: 'Shop links',
  shortName: 'Shop links',
  startDate: '2027-02-06',
  endDate: '2027-02-06',
  timeZone: 'America/Los_Angeles',
  programId: 'ftc',
  seasonPackId: 'demo-fictional-ftc',
  eventTier: 'standard',
  fieldSystemMode: 'allInOne',
  official: false,
  hostKind: 'groundworkInHouse',
  hostName: 'Groundwork Robotics',
  fields: [{ fieldId: '1', label: 'Field 1' }],
};

/** Passes bytes both ways until `cut()`: from then on every open link, and every new one until `mend()`, drops all bytes in silence. */
class Relay {
  dead = false;
  /** While set, the next link that asks for it goes silent, as an old connection a browser used again would. */
  swallow: string | null = null;
  #links = new Set<{ dead: boolean; ends: Socket[] }>();
  #server: Server;
  constructor(to: () => number) {
    this.#server = createServer((a) => {
      const link = { dead: this.dead, ends: [a, dial(to(), '127.0.0.1')] };
      const b = link.ends[1]!;
      this.#links.add(link);
      for (const [from, other] of [[a, b], [b, a]] as const) {
        from.on('data', (chunk) => {
          if (this.swallow && !link.dead && String(chunk).includes(this.swallow)) {
            this.swallow = null;
            link.dead = true;
          }
          if (!link.dead) other.write(chunk);
        });
        from.on('error', () => undefined);
        from.on('close', () => void (link.dead || other.destroy()));
      }
    });
  }
  async listen() {
    await new Promise<void>((done) => this.#server.listen(0, '127.0.0.1', done));
    return this;
  }
  get port() {
    return (this.#server.address() as AddressInfo).port;
  }
  cut() {
    this.dead = true;
    for (const l of this.#links) l.dead = true;
  }
  mend() {
    this.dead = false;
  }
  close() {
    for (const l of this.#links) for (const end of l.ends) end.destroy();
    this.#server.close();
  }
}

let root: string;
let core: RunningCore;
let relay: Relay;
let desk: Device;
let official: Device;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'openarena-links-'));
  core = await startCore(
    { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'shop-links', program: 'ftc', version: 'test' },
    { loopbackIsDesk: false },
  );
  const base = () => `http://127.0.0.1:${core.port}`;
  const admin = new Device(base);
  expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
  expect((await admin.post('/api/event/settings', { settings: SETTINGS })).status).toBe(200);
  expect((await admin.post('/api/wizard/finish')).status).toBe(200);
  desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
  official = new Device(base);
  expect((await official.post('/api/session/sign-in', { role: 'official', code: CODE })).status).toBe(200);
  relay = await new Relay(() => core.port).listen();
});

afterAll(async () => {
  relay?.close();
  await core?.close();
  // The page keeps trying to connect until this worker ends, so its stand-in globals stay.
  rmSync(root, { recursive: true, force: true });
}, 60_000);

/** Waits for `check`, and says how long it took. */
async function took(check: () => boolean | Promise<boolean>, ms: number): Promise<number> {
  const from = performance.now();
  while (!(await check())) {
    if (performance.now() - from > ms) throw new Error(`Still false after ${ms} ms: ${check}`);
    await new Promise((r) => setTimeout(r, 25));
  }
  return performance.now() - from;
}

const screens = async () => (await desk.get('/api/desk')).body.screens as Array<{ kind: string; sound?: boolean }>;
const count = async () => (await desk.get('/api/desk')).body.health.screensConnected as number;

describe('a link that goes silent and never closes', () => {
  it('the timer keeps counting, says it lost the link, and shows the stop once the network is back', { timeout: 60_000 }, async () => {
    const at = `127.0.0.1:${relay.port}`;
    class PageSocket extends WebSocket {
      constructor(url: string) {
        super(url);
        this.on('error', () => undefined);
      }
    }
    const realFetch = globalThis.fetch;
    vi.stubGlobal('location', { protocol: 'http:', host: at, pathname: '/s/timer/', search: '' });
    vi.stubGlobal('WebSocket', PageSocket);
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => realFetch(url.startsWith('/') ? `http://${at}${url}` : url, init));
    vi.stubGlobal('window', { addEventListener: () => undefined });
    vi.stubGlobal('document', { documentElement: new El('html'), getElementById: () => null, createElement: (t: string) => new El(t) });

    expect((await desk.post('/api/practice/open', { sides: [{ id: 'red', teams: ['99901', '99902'] }, { id: 'blue', teams: ['99903', '99904'] }] })).status).toBe(200);
    expect((await desk.post('/api/match/start', { matchKey: 'pm1' })).status).toBe(200);

    const surface = (await import(/* @vite-ignore */ '../../../surfaces/shared/surface.js' as string)) as { startSurface: (o: unknown) => void };
    const timer = (await import(/* @vite-ignore */ '../../../surfaces/timer/timer-view.js' as string)) as { timerView: (...a: unknown[]) => { state: string; clock: string; what: string; word: string } };
    const band = new El('div');
    band.classList.add('fs-hidden');
    let view: ReturnType<typeof timer.timerView> | null = null;
    const seen: string[] = [];
    const render = (ctx: any) => {
      view = timer.timerView(ctx.state, ctx.season, ctx.now(), { stoppedAt: ctx.stopped, lostForMs: ctx.lostForMs });
      seen.push(view.state);
    };
    surface.startSurface({ render, tick: render, reconnectStrip: band });
    await took(() => view?.state === 'running' && view.clock !== '', 5000);
    await took(async () => (await screens()).some((s) => s.kind === 'timer'), 2000);
    // A quiet link that still answers raises nothing.
    await new Promise((r) => setTimeout(r, 6000));
    expect(view!.state).toBe('running');
    expect(band.classList.contains('fs-hidden')).toBe(true);
    const before = await count();

    relay.cut();
    expect((await official.post('/api/match/abort', { matchKey: 'pm1' })).status).toBe(200);
    const [page, dropped] = await Promise.all([
      took(() => view!.state === 'lost' && !band.classList.contains('fs-hidden'), 9000),
      took(async () => (await count()) < before, 9000),
    ]);
    expect(page).toBeLessThan(5500);
    expect(dropped).toBeLessThan(7000);
    expect((await screens()).some((s) => s.kind === 'timer')).toBe(false);
    // The clock still counts, and nothing says the match is in progress.
    expect(`${view!.word} ${view!.what}`).not.toMatch(/in progress/i);
    const clock = view!.clock;
    expect(clock).toMatch(/^\d:\d\d$/);
    await took(() => view!.clock !== clock, 3000);

    // The network is back: old sockets stay dead, and so does the first state request. The event brings the stop at once, and the next request the rest.
    relay.swallow = 'GET /api/public-state';
    seen.length = 0;
    relay.mend();
    await took(() => view!.state === 'stop', 25_000);
    await took(() => relay.swallow === null && band.classList.contains('fs-hidden'), 15_000);
    // It never said the match was running in between.
    expect(new Set(seen)).toEqual(new Set(['lost', 'stop']));
    expect(band.classList.contains('fs-hidden')).toBe(true);
    await took(async () => (await screens()).filter((s) => s.kind === 'timer').length === 1, 2000);
  });

  it('keeps an old page that ignores the new message, and forgets one that stops answering', { timeout: 30_000 }, async () => {
    const steady = new WebSocket(`ws://127.0.0.1:${core.port}/ws?surface=pit`);
    const gone = new WebSocket(`ws://127.0.0.1:${relay.port}/ws?surface=testcard`);
    gone.on('error', () => undefined);
    const heard: Array<{ t: string }> = [];
    steady.on('message', (raw) => heard.push(JSON.parse(String(raw))));
    await took(async () => (await screens()).filter((s) => s.kind === 'pit' || s.kind === 'testcard').length === 2, 3000);
    relay.cut();
    expect(await took(async () => !(await screens()).some((s) => s.kind === 'testcard'), 9000)).toBeLessThan(7000);
    expect((await screens()).some((s) => s.kind === 'pit')).toBe(true);
    // The regular message pages watch for: about one a second.
    expect(heard.filter((m) => m.t === 'beat').length).toBeGreaterThanOrEqual(3);
    steady.close();
    gone.terminate();
    relay.mend();
  });

  it("keeps whether a timer's sound is on, and takes it from timers only", async () => {
    const timer = new WebSocket(`ws://127.0.0.1:${core.port}/ws?surface=timer&station=red1`);
    const pit = new WebSocket(`ws://127.0.0.1:${core.port}/ws?surface=pit`);
    await Promise.all([timer, pit].map((ws) => new Promise((r) => ws.once('open', r))));
    const mine = async () => (await desk.get('/api/desk')).body.screens.find((s: { station: string | null }) => s.station === 'red1');
    await took(async () => Boolean(await mine()), 2000);
    expect(await mine()).not.toHaveProperty('sound');
    pit.send(JSON.stringify({ t: 'sound', on: true }));
    timer.send(JSON.stringify({ t: 'sound', on: 'loud' }));
    timer.send(JSON.stringify({ t: 'sound', on: true }));
    await took(async () => (await mine()).sound === true, 2000);
    expect((await screens()).find((s) => s.kind === 'pit')).not.toHaveProperty('sound');
    timer.send(JSON.stringify({ t: 'sound', on: false }));
    await took(async () => (await mine()).sound === false, 2000);
    timer.close();
    pit.close();
  });
});
