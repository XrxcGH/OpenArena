/** A page whose script did not arrive loads itself again, in a real browser. */
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser, startDisplay, type Display } from './browser.js';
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

  it.each(['/s/timer/timer.js', '/s/shared/model.js'])('starts by itself once %s is there', async (file) => {
    let there = false;
    let asked = 0;
    const lost = { state: stateWith([]), season: { pack: null, profile: null }, loses: (path: string) => path === file && !there && (asked += 1) > 0 };
    await page.open(lost, { width: 1280, height: 720 }, '', 'timer').catch(() => undefined);
    const words = () => page.run<string>("document.body?.innerText ?? ''").catch(() => '');
    // It loads again and again, and stays on this line.
    await expect.poll(() => asked, { timeout: 15_000 }).toBeGreaterThan(4);
    await expect.poll(words).toContain('Connecting to OpenArena');
    there = true;
    await expect.poll(words, { timeout: 15_000 }).toContain('NO MATCH LOADED');
  }, 60_000);
});