/**
 * Every state of the crew tablets in a real browser at the sizes they are
 * used at, sideways and upright: nothing is cut off, buttons are big enough for a finger and never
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
const UPRIGHT = { width: 768, height: 1024 };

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
    if (!el.disabled && (r.width < 44 || r.height < 44)) out.push('small: ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' ' + name(el));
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
  // The words of a row stay on one line and beside each other.
  const words = (el) => { const g = document.createRange(); g.selectNodeContents(el); return g.getBoundingClientRect(); };
  for (const row of [...document.querySelectorAll('.stage .r, .stage .cl, .stage .last')].filter(shown)) {
    const kids = [...row.children].filter((c) => shown(c) && c.textContent.trim()).map((el) => ({ el, r: el.tagName === 'BUTTON' ? el.getBoundingClientRect() : words(el), up: el.closest('[data-scroll]') }));
    kids.forEach((a, i) => kids.slice(i + 1).forEach((b) => {
      const by = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      if (by > 1 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 1) out.push('over each other by ' + Math.round(by) + ': ' + name(a.el) + ' and ' + name(b.el));
    }));
    const edge = row.getBoundingClientRect();
    for (const k of kids) if (k.r.right > edge.right + 1 || k.r.bottom > edge.bottom + 1 || k.r.top < edge.top - 1) out.push('out of its row: ' + name(k.el));
  }
  for (const tile of [...document.querySelectorAll('.stage .okr > *')].filter(shown)) {
    const edge = tile.getBoundingClientRect();
    for (const c of tile.children) {
      const r = words(c);
      if (r.width && (r.bottom > edge.bottom - 3 || r.top < edge.top || r.left < edge.left + 4 || r.right > edge.right - 4)) out.push('out of its tile: ' + name(c));
    }
    const last = tile.lastElementChild?.getBoundingClientRect();
    if (last && last.bottom > edge.bottom - 3) out.push('on the edge of its tile: ' + name(tile));
  }
  // A page of one word is dark or in a color, and its small icons stay small.
  const said = document.querySelector('.here, .said');
  if (said && ['rgba(0, 0, 0, 0)', 'transparent'].includes(getComputedStyle(said).backgroundColor)) out.push('white words on a pale page');
  for (const i of document.querySelectorAll('.mv .i')) if (i.getBoundingClientRect().height > 60) out.push('an arrow of ' + Math.round(i.getBoundingClientRect().height));
  // EMERGENCY: the same place on every page of a referee and a scorer, over any question, and under no page.
  const call = document.getElementById('call-strip');
  const place = call && !call.classList.contains('fs-hidden') ? call.getBoundingClientRect() : null;
  const page = document.querySelector('.stage').getBoundingClientRect();
  if (window.CALLS !== Boolean(place)) out.push(window.CALLS ? 'no EMERGENCY' : 'EMERGENCY beside STOP');
  if (place) {
    if (place.left !== 0 || place.bottom !== innerHeight || place.height !== 56 || place.right !== innerWidth) out.push('EMERGENCY moved');
    if (page.bottom > place.top + 1) out.push('the page runs under EMERGENCY');
    const b = call.querySelector('button').getBoundingClientRect();
    if (document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) !== call.querySelector('button')) out.push('EMERGENCY is covered');
    const s = call.querySelector('.cs-says');
    if (s.scrollWidth > s.clientWidth + 1 || !/DOES NOT STOP THE MATCH/.test(s.textContent)) out.push('EMERGENCY words: ' + s.textContent);
    if (/STOP(?! THE MATCH)/.test(call.textContent)) out.push('STOP on this tablet');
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
      await b.run(`window.CALLS = ${!s.make().head}`);
      if (s.down) {
        d.down = true;
        await wait(1300);
      }
      for (const w of s.tap ?? []) await tap(w);
      if (s.tap) await wait(300);
      if (shots) writeFileSync(join(shots, `${s.name}.png`), await b.screenshot());
      expect(await b.run(PROBLEMS)).toEqual([]);
      for (const size of [SMALL, UPRIGHT]) {
        await b.resize(size);
        await wait(600);
        if (shots) writeFileSync(join(shots, `${s.name}-${size.width}.png`), await b.screenshot());
        expect(await b.run(PROBLEMS), String(size.width)).toEqual([]);
      }
    }, 30_000);
  }

  it.skipIf(Boolean(only))('shows every word of an emergency, also the longest one of our own, and the page starts below it', async () => {
    await open(desk(SCENES[0]!.make()), SCENES[0]!.page);
    for (const size of [BIG, SMALL, { width: 820, height: 1180 }, { width: 390, height: 780 }]) {
      await b.resize(size);
      for (const [kind, message] of [['custom', 'Everybody in the north stands: please walk to the main hall now and wait there for the event crew. Go.'.slice(0, 100)], ['custom', 'W'.repeat(100)], ['shelter', 'Go to the nearest inside room, away from windows. Follow staff directions.']]) {
        const [cut, page, band] = await b.run<[boolean, number, number]>(`import('/s/shared/client.js').then(async (m) => {
          const el = document.getElementById('emergency');
          m.showEmergency(el, ${JSON.stringify({ kind, message })});
          await new Promise((r) => setTimeout(r, 550));
          m.showEmergency(el, ${JSON.stringify({ kind, message })});
          const box = el.getBoundingClientRect();
          const out = [...el.querySelectorAll('p')].some((p) => { const r = document.createRange(); r.selectNodeContents(p); return [...r.getClientRects()].some((x) => x.width && (x.left < 0 || x.right > innerWidth || x.top < box.top || x.bottom > box.bottom + 1)); });
          return [out, document.querySelector('.stage').getBoundingClientRect().top, box.bottom];
        })`);
        expect(cut, `${kind} at ${size.width}`).toBe(false);
        expect(page, `${kind} at ${size.width}`).toBeGreaterThanOrEqual(band - 1);
      }
    }
  }, 30_000);

  it.skipIf(Boolean(only))('keeps CLOSE in the list of all fouls clear of MINOR, MAJOR and CARD', async () => {
    const out: string[] = [];
    for (const n of [0, 1, 3, 4, 12]) {
      const setup = SCENES.find((x) => x.name === '07s2-head-all-fouls-rules')!.make();
      setup.head!.fouls = Array.from({ length: n }, (_, i) => ({ ...setup.head!.fouls[0], foulId: `f-list000${i}` }));
      await open(desk(setup), 'ref');
      await tap('SEE ALL');
      for (const size of [BIG, SMALL, { width: 768, height: 1024 }, { width: 820, height: 1180 }]) {
        await b.resize(size);
        await wait(600);
        const at = `${n} fouls at ${size.width} x ${size.height}`;
        const got = await b.run<{ rows: number; under: string[] }>(`(() => { const c = [...document.querySelectorAll('.dlg button')].find((x) => x.textContent === 'CLOSE').getBoundingClientRect(); return { rows: document.querySelectorAll('.dlg .lst .r').length, under: [...document.querySelectorAll('.hh .fl button')].filter((x) => { const r = x.getBoundingClientRect(); return r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top; }).map((x) => x.textContent) }; })()`);
        expect(got.rows, at).toBe(n);
        if (n === 0) expect(await b.run("parseFloat(getComputedStyle(document.querySelector('.dlg .lst > p')).fontSize)"), at).toBeGreaterThanOrEqual(20);
        out.push(...got.under.map((w) => `${at}: ${w}`), ...(await b.run<string[]>(PROBLEMS.replace('window.CALLS !==', 'false !=='))).map((w) => `${at}: ${w}`));
        if (shots) writeFileSync(join(shots, `all-fouls-${n}-${size.width}.png`), await b.screenshot());
      }
    }
    expect(out).toEqual([]);
  }, 120_000);

  it.skipIf(Boolean(only))('has no button of the foul box where the button of the foul was, so a late second tap does nothing', async () => {
    const rows = `[...(document.querySelector('.dlg') ?? document).querySelectorAll(':is(.r:not(.cd, .ask, .od, .df), .last) button:not(.un, .dk)')]`;
    const out: string[] = [];
    for (const [name, first] of [['04-referee-teleop', null], ['05d-referee-thumbs-many', null], ['06-head-match', null], ['07b-head-ready', null], ['07s-head-all-fouls', 'SEE ALL']] as const) {
      await open(desk(SCENES.find((x) => x.name === name)!.make()), 'ref');
      for (const size of [BIG, SMALL, UPRIGHT]) {
        await b.resize(size);
        await wait(600);
        if (first) await tap(first);
        // The box has the same width for each foul, so one opened box stands for all of them.
        const spots = await b.run<Array<{ l: number; t: number; r: number; b: number }>>(`${rows}.map((x) => { const r = x.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; })`);
        expect(spots.length, name).toBeGreaterThan(0);
        await b.run(`${rows}[0].click()`);
        await wait(650);
        const hit = await b.run<string[]>(`(() => { const box = [...document.querySelectorAll('.dlg.ed button:enabled')].map((x) => [x.textContent, x.getBoundingClientRect()]); return box.length ? ${JSON.stringify(spots)}.flatMap((s) => box.filter(([, r]) => r.left < s.r && r.right > s.l && r.top < s.b && r.bottom > s.t).map(([w]) => w)) : ['no box']; })()`);
        out.push(...hit.map((w) => `${name} at ${size.width}: ${w}`));
        await tap('CANCEL');
      }
    }
    expect(out).toEqual([]);
  }, 120_000);

  it.skipIf(Boolean(only))('gives every place a scorer may take a background of its own, in the middle', async () => {
    const stations = [['redScorer', 'RED SCORER', 'red'], ['fieldScorer', 'FIELD SCORER', 'field']].map(([stationId, label, side]) => ({ stationId, label, side }));
    await open(desk({ at: null, state: 'loaded', crew: false, answers: { '/api/score/context': { status: 200, body: { ok: true, packName: 'Demo', stations, station: null, matches: [], says: null } } } }), 'score');
    const got = await b.run<{ bare: string[]; off: number; count: number }>(`(() => { const all = [...document.querySelectorAll('.idle .plc button')]; const r = all.map((x) => x.getBoundingClientRect()); return { count: all.length, bare: all.filter((x) => ['rgba(0, 0, 0, 0)', 'transparent'].includes(getComputedStyle(x).backgroundColor)).map((x) => x.textContent), off: all.length ? Math.abs(r[0].left - (innerWidth - r[r.length - 1].right)) : -1 }; })()`);
    expect(got.count).toBe(2);
    expect(got.bare).toEqual([]);
    expect(got.off).toBeLessThan(20);
  }, 30_000);

  it.skipIf(Boolean(only))('says what happened to a match that a scorer cannot score now', async () => {
    for (const [name, words] of [['01j-scorer-stopped', 'MATCH STOPPED'], ['01k-scorer-replay', 'REPLAY'], ['01l-scorer-no-match', 'NO MATCH YET']] as const) {
      await open(desk(SCENES.find((x) => x.name === name)!.make()), 'score');
      expect(await b.run(`document.querySelector('.here .num')?.textContent`)).toBe(words);
    }
  }, 30_000);

  it.skipIf(Boolean(only))('shows the head referee 0 for a red alliance in playoffs, and what it played', async () => {
    await open(desk(SCENES.find((x) => x.name === '08j-head-playoff-red-score')!.make()), 'ref');
    expect(await b.run(`document.querySelector('.sc.red .num')?.textContent`)).toBe('R0PLAYED 142');
  }, 30_000);

  it.skipIf(Boolean(only))('takes a double tap on a foul button as one foul, and counts the own fouls beside the last one', async () => {
    const twice = `(() => { const el = () => document.querySelector('.red .fl .maj'); el().click(); el().click(); })()`;
    for (const name of ['04a-referee-far', '06-head-match']) {
      const d = desk(SCENES.find((x) => x.name === name)!.make());
      await open(d, 'ref');
      await wait(700);
      const added = () => d.posts.filter((p) => p.path === '/api/foul/add').length;
      await b.run(twice);
      // At once: the made-up desk never lists this foul, so the next answer takes it away again.
      if (name === '04a-referee-far') expect(await b.run(`document.querySelector('.last .mine')?.textContent`)).toBe('MY FOULS 1');
      await wait(900);
      expect(added()).toBe(1);
      await b.run(twice);
      await wait(900);
      expect(added()).toBe(2);
    }
  }, 30_000);

  it.skipIf(Boolean(only))('sends how many taps a referee counted with READY', async () => {
    const d = desk(SCENES.find((x) => x.name === '05f-referee-count-only-thumbs')!.make());
    await open(d, 'ref');
    await wait(700);
    await tap('READY');
    await wait(600);
    expect(d.posts.find((p) => p.path === '/api/referee/vote')?.body).toMatchObject({ vote: 'ready', calls: 3 });
  }, 30_000);

  it.skipIf(Boolean(only))('calls the desk with one press, sends it again after a lost link, and says when the desk answered', async () => {
    const d = desk(SCENES.find((x) => x.page === 'score')!.make());
    const words = () => b.run(`document.querySelector('.cs-says').textContent`);
    const press = () => b.run(`document.querySelector('.cs-call').click()`);
    await open(d, 'score');
    d.down = true;
    await press();
    await wait(400);
    expect(await words()).toBe('NO LINK. GO TO THE DESK. IT KEEPS TRYING.');
    d.down = false;
    await wait(2300);
    expect(await words()).toBe('THE DESK IS CALLED. THE MATCH GOES ON.');
    // Pressed again, it is still the same call.
    await press();
    await wait(300);
    const calls = d.posts.filter((p) => p.path === '/api/emergency/call');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body.agoMs).toBeGreaterThan(300);
    d.answered = true;
    await wait(2300);
    expect(await words()).toBe('THE DESK ANSWERED.');
    expect(d.posts.some((p) => p.path === '/api/match/abort')).toBe(false);
  }, 30_000);
});
