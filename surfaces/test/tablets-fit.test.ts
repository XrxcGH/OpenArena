/**
 * Every state of the crew tablets in a real browser at the two sizes they are
 * used at: nothing is cut off, buttons are big enough for a finger and never
 * lie under each other. `OPENARENA_SHOTS=<folder>` also saves the pictures.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser, startDisplay, type Display } from './browser.js';
import { desk, SCENES, type Desk } from './tablets.js';

const browser = findBrowser();
const { OPENARENA_SHOTS: shots, OPENARENA_SCENE: only } = process.env;
const BIG = { width: 1180, height: 820 };
const SMALL = { width: 1024, height: 768 };

/** What does not fit, in words. Text in a list that scrolls may be below its edge. */
const PROBLEMS = `(() => {
  const out = [];
  const name = (el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40) + ' [' + el.className + ']';
  const box = document.querySelector('.dlg');
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const inList = (el) => el.closest('[data-scroll]');
  const all = [...document.querySelectorAll('.stage button, .stage .num, .stage .lab, .stage span, .stage b, .stage p, .stage h1, .stage h2, .stage small')].filter(shown).filter((el) => !el.closest('.art'));
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || (r.bottom > innerHeight + 1 && !inList(el))) out.push('off the screen: ' + name(el));
    const s = getComputedStyle(el);
    if (![...el.children].some((c) => getComputedStyle(c).position === 'absolute') && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && s.display !== 'inline' && !el.dataset.scroll) out.push('cut off: ' + name(el));
  }
  for (const el of [...document.querySelectorAll('.stage button .lead1, .stage button .fu')].filter(shown)) {
    const r = el.getBoundingClientRect(); const o = el.closest('button').getBoundingClientRect();
    if (r.left < o.left || r.right > o.right) out.push('wider than its button: ' + name(el));
  }
  for (const el of [...document.querySelectorAll('.stage button')].filter(shown)) {
    const r = el.getBoundingClientRect();
    if (!el.disabled && (r.width < 43.5 || r.height < 43.5)) out.push('small: ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' ' + name(el));
    if (el.disabled || (box && !box.contains(el) && !el.classList.contains('beside'))) continue;
    const list = inList(el)?.getBoundingClientRect();
    // The middle, and a point just inside each edge.
    for (const [x, y] of [[0.5, 0.5], [0.5, 0], [0.5, 1], [0, 0.5], [1, 0.5]].map(([i, j]) => [r.left + 5 + i * (r.width - 10), r.top + 5 + j * (r.height - 10)])) {
      if (list && (y < list.top || y > list.bottom)) continue;
      const hit = document.elementFromPoint(x, y);
      if (hit !== el && !el.contains(hit)) {
        out.push('under something: ' + name(el) + ' < ' + (hit ? name(hit) : 'nothing'));
        break;
      }
    }
  }
  if (document.body.innerText.includes('hit an error')) out.push('the page hit an error');
  return [...new Set(out)];
})()`;

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe.skipIf(!browser)('crew tablets in a browser', () => {
  let b: Display;
  beforeAll(async () => {
    b = await startDisplay(browser!);
    if (shots) mkdirSync(shots, { recursive: true });
  }, 60_000);
  afterAll(() => b?.close());

  /** Presses a button by its words, once the page takes taps. */
  const tap = async (words: string, after = 650) => {
    await b.run(`(() => { const w = ${JSON.stringify(words)}; const all = [...(document.querySelector('.dlg') ?? document.querySelector('.stage')).querySelectorAll('button')].filter((x) => !x.disabled); const el = all.find((x) => x.textContent.trim() === w) ?? all.find((x) => x.textContent.includes(w)); if (!el) throw new Error('No button ' + w); el.click(); })()`);
    await wait(after);
  };
  const open = async (d: Desk, page: 'ref' | 'score', size = BIG) => {
    await b.open(d, size, '', page);
    await b.run('localStorage.clear()');
    await b.open(d, size, '', page);
    // The first page takes taps at once; the next answer and the live scores arrive in the first second.
    await wait(400);
  };

  for (const s of SCENES.filter((x) => !only || x.name.startsWith(only))) {
    it(s.name, async () => {
      const d = desk(s.make());
      await open(d, s.page);
      if (s.down) {
        d.down = true;
        await wait(1300);
      }
      for (const w of s.tap ?? []) await tap(w);
      if (s.tap) await wait(300);
      if (shots) writeFileSync(join(shots, `${s.name}.png`), await b.screenshot());
      expect(await b.run(PROBLEMS)).toEqual([]);
      await b.resize(SMALL);
      await wait(600);
      if (shots) writeFileSync(join(shots, `${s.name}-1024.png`), await b.screenshot());
      expect(await b.run(PROBLEMS)).toEqual([]);
    }, 30_000);
  }
});
