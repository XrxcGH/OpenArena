/** Pages in a real browser that opens no link to the core, while the core answers their requests. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser, startDisplay, type Display, type Page } from './browser.js';
import { stateWith } from './fixtures.js';

const browser = findBrowser();
describe.skipIf(!browser)('a page that gets no link', () => {
  let page: Display;
  beforeAll(async () => {
    page = await startDisplay(browser!);
  }, 60_000);
  afterAll(() => page?.close(), 60_000);
  const words = () => page.run<string>("document.body?.innerText ?? ''").catch(() => '');
  const band = () => page.run<boolean>("document.getElementById('reconnect')?.classList.contains('fs-hidden') === false").catch(() => false);

  it('a scorer tablet with nothing saved opens the page of its season', async () => {
    const shown = { state: stateWith([], { event: { name: 'Demo', seasonPackId: 'frc-2026-rebuilt' } } as any), season: { pack: null, profile: null }, noLink: true };
    await page.open(shown, { width: 1280, height: 720 }, '&station=redScorer', 'score').catch(() => undefined);
    const asked = () => page.run<string[]>("performance.getEntriesByType('resource').map((r) => new URL(r.name).pathname).filter((p) => /score\\/(hand|scorer)\\.js$/.test(p))");
    await expect.poll(asked, { timeout: 15_000 }).toEqual(['/s/score/hand.js']);
  }, 60_000);

  it.each<Page>(['display', 'pit', 'timer'])('%s draws the state all the same, follows it, and says that the link is lost', async (at) => {
    const shown = { state: stateWith([]) as any, season: { pack: null, profile: null }, noLink: true };
    // Longer than open() waits: a link gets 8 s to say hello.
    await page.open(shown, { width: 1280, height: 720 }, '', at).catch(() => undefined);
    await expect.poll(async () => (await words()) || 'Connecting to OpenArena', { timeout: 15_000 }).not.toContain('Connecting to OpenArena');
    await expect.poll(band, { timeout: 5000 }).toBe(true);
    shown.state = { ...shown.state, meta: { ...shown.state.meta, lastSeq: shown.state.meta.lastSeq + 1 }, alerts: { ...shown.state.alerts, emergency: { kind: 'evacuate', message: 'Leave by the north doors.' } } };
    await expect.poll(words, { timeout: 8000 }).toContain('Leave by the north doors.');
    shown.noLink = false;
    await expect.poll(band, { timeout: 15_000 }).toBe(false);
  }, 60_000);
});
