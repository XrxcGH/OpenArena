/**
 * The sound buttons of the field timer, in a real browser with a real press:
 * people on the field see the clock, so the buttons go as soon as the sound is on.
 * Skipped only where no Chrome or Edge is installed.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import frc from '@openarena/schemas/data/packs/frc-2026-rebuilt.json';
import { findBrowser, startDisplay, type Display } from './browser.js';
import { iso, record, stateWith } from './fixtures.js';

const browser = findBrowser();
let page: Display;
const HD = { width: 1920, height: 1080 };
const buttons = () => page.run<string[]>("['sound', 'sound-prompt', 'sound-test'].filter((id) => document.getElementById(id).checkVisibility())");
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const shown = (state: string) => ({
  state: stateWith([record(1, state, ['99901', '99902', '99903'], ['99904', '99905', '99906'], state === 'running' ? { startedAt: iso(Date.now() - 5000) } : {})]),
  season: { pack: frc, profile: { sides: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }] } },
});

describe.skipIf(!browser)('the sound buttons of a timer', () => {
  beforeAll(async () => {
    page = await startDisplay(browser!);
  }, 60_000);
  afterAll(async () => {
    await page?.close();
  }, 30_000);

  it('go away after one press, and come back for a moment when somebody uses the screen', { timeout: 30_000 }, async () => {
    for (const query of ['', '&station=blue2']) {
      await page.open(shown('loaded'), HD, query, 'timer');
      await page.run("localStorage.clear()");
      await page.open(shown('loaded'), HD, query, 'timer');
      expect(await buttons()).toEqual(['sound']);
      await page.press('#sound');
      await wait(300);
      expect(await buttons()).toEqual([]);
      await wait(1200);
      expect(await buttons()).toEqual([]);
      await page.run("dispatchEvent(new Event('pointermove'))");
      expect(await buttons()).toEqual(['sound', 'sound-test']);
    }
  });

  it('are never over a running match', { timeout: 30_000 }, async () => {
    await page.open(shown('running'), HD, '', 'timer');
    await page.run("localStorage.clear()");
    await page.open(shown('running'), HD, '', 'timer');
    expect(await buttons()).toEqual([]);
  });

  it('leave the clock its size and place when a running match asks for a tap', { timeout: 30_000 }, async () => {
    const box = (sel: string) => page.run<number[]>(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return [r.top, r.bottom, r.height].map(Math.round); })()`);
    for (const query of ['', '&station=blue2']) {
      await page.open(shown('running'), HD, query, 'timer');
      const before = await box('.tclk');
      await page.run("document.getElementById('sound-prompt').classList.remove('fs-hidden')");
      expect(await box('.tclk'), query).toEqual(before);
      // The line ends over the name of the period.
      expect((await box('#sound-prompt'))[1], query).toBeLessThanOrEqual((await box('.tper'))[0]!);
    }
  });
});
