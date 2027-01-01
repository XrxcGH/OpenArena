/**
 * The lines of the list tablets: things of one kind start, end and stand on
 * the same line. Measured in a real browser.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser, startDisplay, type Display } from './browser.js';
import { desk, PLAIN_SCENES } from './tablets.js';

const browser = findBrowser();
const shots = process.env.OPENARENA_SHOTS;
const BIG = { width: 1180, height: 820 };
const PHONE = { width: 390, height: 780 };

describe.skipIf(!browser)('the lines of the list tablets', () => {
  let b: Display;
  let opened = false;
  beforeAll(async () => {
    b = await startDisplay(browser!);
    if (shots) mkdirSync(shots, { recursive: true });
  }, 60_000);
  afterAll(() => b?.close(), 60_000);

  const open = async (name: string, size = BIG, more: object = {}) => {
    const s = PLAIN_SCENES.find((x) => x.name === name)!;
    if (opened) await b.run('localStorage.clear()');
    opened = true;
    await b.open(desk({ ...s.make(), ...more }), size, s.query ?? '', s.page);
    await new Promise((done) => setTimeout(done, 900));
    if (shots) writeFileSync(join(shots, `lines-${name}-${size.width}.png`), await b.screenshot());
  };
  /** One edge of every shown element, or of the words in it. */
  const edges = (css: string, edge: 'left' | 'right' | 'top' | 'bottom', words = false) =>
    b.run<number[]>(`[...document.querySelectorAll(${JSON.stringify(css)})].filter((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden').map((e) => { if (!${words}) return e.getBoundingClientRect()['${edge}']; const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect()['${edge}']; })`);
  const same = (xs: number[], off = 0.6) => {
    expect(xs.length).toBeGreaterThan(1);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(off);
  };

  it('scorer: one height for the two labels, one width for every control, one edge for bar and page', async () => {
    await open('21a-list-check');
    same(await edges('.mstrip .right .tlabel', 'top'));
    same(await edges('.frow .ctl > *', 'left'));
    same(await edges('.frow .ctl > *', 'right'));
    // The note starts where the words of the rows start.
    same([(await edges('.sc-match > .note', 'left', true))[0]!, (await edges('.card-body', 'left'))[0]! + 16], 1);
    await open('21a-list-check', PHONE);
    same([(await edges('.tb-mark', 'left'))[0]!, (await edges('.mstrip', 'left'))[0]!, (await edges('.tb-actions .btn', 'left'))[0]!]);
    // Whose side it is stays whole on a phone.
    expect(await b.run("(() => { const e = document.querySelector('.mstrip .who .tlabel'); return e.scrollWidth - e.clientWidth; })()")).toBe(0);
  }, 40_000);

  it('head referee: one left edge for card titles, table heads and rows, and heads end with their numbers', async () => {
    await open('20-panel-review', PHONE);
    // The words over one score take three lines there, over the other one.
    same(await edges('.tside .n', 'top'));
    await open('20-panel-review');
    same([...(await edges('.card-head', 'left', true)), ...(await edges('.ttable th:first-child', 'left', true)), ...(await edges('.checked > div', 'left', true))]);
    const space = await b.run<number>(`parseFloat(getComputedStyle(document.querySelector('.ttable th')).letterSpacing)`);
    const heads = (await edges('.ttable th.r', 'right', true)).map((x) => x - space);
    same([heads.at(-1)!, (await edges('.ttable td.r .sent', 'right', true)).at(-1)!]);
    same([(await edges('.tb-mark', 'left'))[0]!, (await edges('.tb-actions button', 'left'))[0]!]);
    // The check stands in the middle of its word.
    const [ic, cell] = await b.run<number[][]>(`(() => { const t = document.querySelector('.st-ok'); const m = (r) => [(r.top + r.bottom) / 2]; const r = document.createRange(); r.selectNodeContents(t.lastChild); return [m(t.querySelector('.ic').getBoundingClientRect()), m(r.getBoundingClientRect())]; })()`) as [number[], number[]];
    expect(Math.abs(ic[0]! - cell[0]!)).toBeLessThanOrEqual(1);
  }, 40_000);

  it('head referee: the strip keeps its height when a match is stopped', async () => {
    await open('20f-panel-running');
    const [running] = await b.run<number[]>(`[document.getElementById('tb-strip').offsetHeight]`);
    await open('20g-panel-stopped');
    expect(await b.run(`document.getElementById('tb-strip').offsetHeight`)).toBe(running);
  }, 40_000);

  it('scorer: something stands in the place of the band once the score is final', async () => {
    await open('21a-list-check', BIG, { state: 'committed' });
    expect(await b.run(`document.querySelector('.sc-slot > .sc-now > .band').innerText`)).toContain('Wait for the next match.');
    expect(await b.run(`(() => { const x = document.querySelector('.sc-slot > .sc-now'); return x.scrollHeight - x.clientHeight; })()`)).toBeLessThanOrEqual(0);
  }, 40_000);
});
