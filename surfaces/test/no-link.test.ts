/** Pages in a real browser that opens no link to the core, while the core answers their requests. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser, startDisplay, type Display, type Page } from './browser.js';
import { stateWith } from './fixtures.js';
import { FTC, desk } from './tablets.js';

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

  const scorer = { stationId: 'redScorer', label: 'RED SCORER', side: 'red' };
  it.each([
    { name: 'FRC', at: 70, plus: '.cnt .act.one', path: 's.red.teleopFuel', setup: { station: { ...scorer, fields: ['autoFuel', 'teleopFuel'] }, flat: { 's.red.autoFuel': 34, 's.red.teleopFuel': 118 } } },
    { name: 'FTC', at: 70, plus: '.trio .act', path: 's.red.teleopTips', setup: { pack: FTC, station: { ...scorer, fields: [], sides: ['red', 'field'] }, flat: { 's.red.autoTips': 2, 's.red.teleopTips': 9, 's.red.cellElements': 4, 'f.flowerElements.0': 6 } } },
  ])('a scorer tablet loaded again in a match keeps its count: $name', async ({ at, plus, path, setup }) => {
    const shown = Object.assign(desk({ at, state: 'running', crew: false, ...setup }), { noLink: false });
    const flat = setup.flat as Record<string, unknown>;
    const from = Number(flat[path]);
    const entries = () => shown.posts.filter((p) => p.path === '/api/score/entry').map((p) => p.body.values);
    const there = `Boolean(document.querySelector('${plus}'))`;
    await page.open(shown, { width: 1280, height: 720 }, '&station=redScorer', 'score');
    await expect.poll(() => page.run<boolean>(there), { timeout: 10_000 }).toBe(true);
    await page.press(plus);
    await expect.poll(() => entries().at(-1), { timeout: 10_000 }).toEqual({ ...flat, [path]: from + 1 });
    shown.noLink = true;
    await page.reload(there);
    await page.press(plus);
    await expect.poll(() => entries().at(-1), { timeout: 10_000 }).toEqual({ ...flat, [path]: from + 2 });
    // No tap in between was counted from nothing.
    expect(entries().every((v) => Object.keys(flat).every((k) => v[k] >= Number(flat[k])))).toBe(true);
  }, 60_000);

  it.each([['the drawn page', ''], ['the list', '&look=list']])('a scorer tablet takes no tap until it knows the run of the match: %s', async (_name, look) => {
    let quiet = false;
    const flat = { 's.red.autoFuel': 34, 's.red.teleopFuel': 118 };
    const shown = Object.assign(desk({ at: 70, state: 'running', crew: false, station: { ...scorer, fields: ['autoFuel', 'teleopFuel'] }, flat }), { holds: (path: string) => quiet && path === '/api/public-state' });
    const count = "(document.body?.innerText ?? '').includes('118') || [...document.querySelectorAll('output,input')].some((x) => (x.value ?? x.textContent) === '118')";
    await page.open(shown, { width: 1280, height: 720 }, `&station=redScorer${look}`, 'score');
    await expect.poll(() => page.run<boolean>(count), { timeout: 10_000 }).toBe(true);
    quiet = true;
    await page.reload("(document.body?.innerText ?? '').includes('Your count is kept.')");
    expect(await page.run<boolean>(count)).toBe(false);
    quiet = false;
    await expect.poll(() => page.run<boolean>(count), { timeout: 20_000 }).toBe(true);
    expect(shown.posts.filter((p) => p.path === '/api/score/entry')).toEqual([]);
  }, 60_000);

  it('a scorer tablet takes no tap until it knows the periods of the season, and asks for them again', async () => {
    let lost = false;
    const flat = { 's.red.autoFuel': 3, 's.red.teleopFuel': 0 };
    const shown = Object.assign(desk({ at: 1, state: 'running', crew: false, station: { ...scorer, fields: ['autoFuel', 'teleopFuel'] }, flat }), { loses: (path: string) => lost && path === '/api/public-season' });
    const plus = '.cnt .act.one';
    const there = `Boolean(document.querySelector('${plus}'))`;
    const sent = () => shown.posts.filter((p) => p.path === '/api/score/entry').map((p) => p.body.values);
    await page.open(shown, { width: 1280, height: 720 }, '&station=redScorer', 'score');
    await expect.poll(() => page.run<boolean>(there), { timeout: 10_000 }).toBe(true);
    lost = true;
    await page.reload("(document.body?.innerText ?? '').includes('Your count is kept.')");
    expect(await page.run<boolean>(there)).toBe(false);
    lost = false;
    await expect.poll(() => page.run<boolean>(there), { timeout: 6000 }).toBe(true);
    await page.press(plus);
    await expect.poll(() => sent().at(-1), { timeout: 10_000 }).toEqual({ ...flat, 's.red.autoFuel': 4 });
  }, 60_000);

  it('a scorer tablet opens for a season that has no pack here', async () => {
    const shown = Object.assign(desk({ at: 70, state: 'running', crew: false, station: { ...scorer, fields: ['autoFuel', 'teleopFuel'] }, flat: { 's.red.autoFuel': 34, 's.red.teleopFuel': 118 } }), { season: { pack: null, profile: null } });
    await page.open(shown, { width: 1280, height: 720 }, '&station=redScorer', 'score');
    await expect.poll(() => page.run<boolean>("Boolean(document.querySelector('.cnt .act.one'))"), { timeout: 10_000 }).toBe(true);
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
