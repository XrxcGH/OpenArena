/** A page whose script did not arrive loads itself again, in a real browser. */
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser, startDisplay, type Display, type Page } from './browser.js';
import { stateWith } from './fixtures.js';

const SURFACES = new URL('../', import.meta.url);

it('is the first script of every page', () => {
  const pages = readdirSync(SURFACES, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('index.html'));
  expect(pages.length).toBeGreaterThan(6);
  for (const f of pages) expect(/<script [^>]*>/.exec(readFileSync(new URL(f.replaceAll('\\', '/'), SURFACES), 'utf8'))?.[0], f).toBe('<script src="/s/shared/load-again.js">');
});

const browser = findBrowser();
describe.skipIf(!browser)('a page whose script did not arrive', () => {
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
    await expect.poll(async () => (await words()) || 'Connecting', { timeout: 15_000 }).not.toContain('Connecting to OpenArena');
    await new Promise((done) => setTimeout(done, 500));
    expect(await words()).not.toMatch(/^$|Connecting to OpenArena/);
  }, 60_000);
});