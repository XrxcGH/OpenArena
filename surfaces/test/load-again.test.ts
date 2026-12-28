/** A page whose script did not arrive loads itself again, in a real browser. */
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RESTART_QUIET_MS, RESTART_STEPS_MS } from '../shared/client.js';
import { findBrowser, startDisplay, type Display, type Page } from './browser.js';
import { stateWith } from './fixtures.js';

const SURFACES = new URL('../', import.meta.url);

it('is the first script of every page', () => {
  const pages = readdirSync(SURFACES, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('index.html'));
  expect(pages.length).toBeGreaterThan(6);
  for (const f of pages) expect(/<script [^>]*>/.exec(readFileSync(new URL(f.replaceAll('\\', '/'), SURFACES), 'utf8'))?.[0], f).toBe('<script src="/s/shared/load-again.js">');
});

it('waits longer each time a script fails, and never for one that did not arrive', async () => {
  vi.useFakeTimers();
  const code = readFileSync(new URL('shared/load-again.js', SURFACES), 'utf8');
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) };
  /** Loads the page with a script that ends like this, and counts the time until it loads again. */
  const waited = async (why: Error) => {
    const page = new EventTarget();
    let at = 0;
    const from = Date.now();
    new Function('window', 'sessionStorage', 'location', 'fetch', code)(page, storage, { pathname: '/s/ref/', reload: () => (at = Date.now()) }, async () => ({ ok: true }));
    page.dispatchEvent(new CustomEvent('openarena:lost', { detail: why }));
    while (!at) await vi.advanceTimersByTimeAsync(500);
    return at - from;
  };
  try {
    const broken = new TypeError("Cannot read properties of undefined (reading 'x')");
    const waits: number[] = [];
    for (let i = 0; i < 5; i += 1) waits.push(await waited(broken));
    expect(waits).toEqual([...RESTART_STEPS_MS, RESTART_STEPS_MS.at(-1)]);
    for (const says of ['Failed to fetch dynamically imported module: http://x/s/ref/crew.js', 'error loading dynamically imported module: http://x/s/ref/crew.js', 'Importing a module script failed.']) for (let i = 0; i < 3; i += 1) expect(await waited(new TypeError(says)), says).toBe(RESTART_STEPS_MS[0]);
    await vi.advanceTimersByTimeAsync(RESTART_QUIET_MS);
    expect(await waited(broken)).toBe(RESTART_STEPS_MS[0]);
  } finally {
    vi.useRealTimers();
  }
});

const browser = findBrowser();describe.skipIf(!browser)('a page whose script did not arrive', () => {
  let page: Display;
  beforeAll(async () => {
    page = await startDisplay(browser!);
  }, 60_000);
  afterAll(() => page?.close(), 60_000);

  const season = (id: string) => ({ event: { name: 'Demo', seasonPackId: id } }) as any;
  it.each<[string, Page, any]>([
    ['/s/timer/timer.js', 'timer', {}],
    ['/s/shared/model.js', 'timer', {}],
    // These a tablet asks for once it knows the event.
    ['/s/ref/crew.js', 'ref', { cards: {} }],
    ['/s/ref/referee-tablet.js', 'ref', { cards: {} }],
    ['/s/ref/referee.js', 'ref', {}],
    ['/s/score/hand.js', 'score', season('frc-2026-rebuilt')],
    ['/s/score/scorer.js', 'score', season('another')],
  ])('starts by itself once %s is there', async (file, at, patch) => {
    let there = false;
    let asked = 0;
    const lost = { state: stateWith([], patch), season: { pack: null, profile: null }, loses: (path: string) => path === file && !there && (asked += 1) > 0 };
    await page.open(lost, { width: 1280, height: 720 }, '', at).catch(() => undefined);
    const words = () => page.run<string>("document.body?.innerText ?? ''").catch(() => '');
    // It loads again and again, and stays on this line.
    await expect.poll(() => asked, { timeout: 15_000 }).toBeGreaterThan(4);
    await expect.poll(words).toContain('Connecting to OpenArena');
    there = true;
    await expect.poll(async () => (await words()) || 'Connecting to OpenArena', { timeout: 15_000 }).not.toContain('Connecting to OpenArena');
    await new Promise((done) => setTimeout(done, 500));
    expect(await words()).not.toMatch(/^$|Connecting to OpenArena/);
  }, 60_000);

  it.each<[string, Page, any]>([
    ['/s/shared/model.js', 'timer', {}],
    ['/s/ref/crew.js', 'ref', { cards: {} }],
    ['/s/score/hand.js', 'score', season('frc-2026-rebuilt')],
  ])('loads again when the request for %s gets no answer', async (file, at, patch) => {
    let asked = 0;
    const from = Date.now();
    const shown = { state: stateWith([], patch), season: { pack: null, profile: null }, holds: (path: string) => path === file && (asked += 1) === 1 };
    await page.open(shown, { width: 1280, height: 720 }, '', at).catch(() => undefined);
    const words = () => page.run<string>("document.body?.innerText ?? ''").catch(() => '');
    // Half a page, just loaded again, has not said it yet: the second request comes first.
    await expect.poll(() => asked, { timeout: 50_000, interval: 250 }).toBe(2);
    await expect.poll(async () => (await words()) || 'Connecting to OpenArena', { timeout: 15_000 }).not.toContain('Connecting to OpenArena');
    // A slow network had its time.
    expect(Date.now() - from).toBeGreaterThan(20_000);
    // It is open, so nothing loads it again.
    await page.run('window.stays = true');
    await new Promise((done) => setTimeout(done, 5000));
    expect(await page.run('window.stays')).toBe(true);
  }, 80_000);

  it('gives a script that always takes longer than the wait its time', async () => {
    let asked = 0;
    const shown = { state: stateWith([], { cards: {} } as any), season: { pack: null, profile: null }, holds: (path: string) => path === '/s/ref/crew.js' && (asked += 1) > 0 && 28_000 };
    await page.open(shown, { width: 1280, height: 720 }, '', 'ref').catch(() => undefined);
    const words = () => page.run<string>("document.body?.innerText ?? ''").catch(() => '');
    // Loaded again once, and then the wait is twice as long.
    await expect.poll(() => asked, { timeout: 50_000, interval: 250 }).toBe(2);
    await expect.poll(async () => (await words()) || 'Connecting to OpenArena', { timeout: 45_000 }).not.toContain('Connecting to OpenArena');
    expect(asked).toBe(2);
  }, 110_000);

  it('waits longer when the script arrives and fails, and is right once it works', async () => {
    let broken = true;
    const asked: number[] = [];
    const shown = { state: stateWith([], { cards: {} } as any), season: { pack: null, profile: null }, breaks: (path: string) => path === '/s/ref/crew.js' && asked.push(performance.now()) > 0 && broken };
    await page.open(shown, { width: 1280, height: 720 }, '', 'ref').catch(() => undefined);
    await expect.poll(() => asked.length, { timeout: 30_000 }).toBeGreaterThan(1);
    broken = false;
    await expect.poll(() => asked.length, { timeout: 30_000 }).toBeGreaterThan(2);
    expect(asked[2]! - asked[1]!).toBeGreaterThan(9000);
    const words = () => page.run<string>("document.body?.innerText ?? ''").catch(() => '');
    await expect.poll(async () => (await words()) || 'Connecting to OpenArena', { timeout: 15_000 }).not.toContain('Connecting to OpenArena');
  }, 90_000);});