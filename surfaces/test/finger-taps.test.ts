/**
 * Every finger counts once on the tablets: two thumbs at the same time, taps
 * that never stop, and the taps just before a page goes away. In a real
 * browser, with real touches.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser, startDisplay, type Display } from './browser.js';
import { desk, FRC, PLAIN_SCENES, SCENES, type Desk, type Setup } from './tablets.js';

const browser = findBrowser();
const BIG = { width: 1180, height: 820 };
const PHONE = { width: 390, height: 780 };
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
type At = { x: number; y: number };

describe.skipIf(!browser)('fingers on a tablet', () => {
  let b: Display;
  let opened = false;
  /** Two fingers were down at once: after that, the browser's debugging link sends no finger to the next page. */
  let two = false;
  beforeAll(async () => {
    b = await startDisplay(browser!);
  }, 60_000);
  afterAll(() => b?.close(), 60_000);

  const open = async (name: string, size = BIG, more: Partial<Setup> = {}): Promise<Desk> => {
    const s = [...SCENES, ...PLAIN_SCENES].find((x) => x.name === name)!;
    const d = desk({ ...s.make(), ...more });
    if (more.at) {
      // The match clock stands still until the page asks for the time, so a slow start uses none of it.
      const made = Date.now();
      let asked = 0;
      d.now = () => made + Date.now() - (asked ||= Date.now());
    }
    if (two) {
      await b.close();
      b = await startDisplay(browser!);
      opened = two = false;
    }
    if (opened) await b.run('localStorage.clear()');
    opened = true;
    await b.open(d, size, s.query ?? '&station=redScorer', s.page);
    await wait(1200);
    return d;
  };
  /** The middle of the nth button with this name. */
  const spot = async (words: string, nth = 0) => {
    const at = await b.run<At | null>(`(() => { const t = (x) => (x.getAttribute('aria-label') ?? x.textContent).trim(); const el = [...(document.querySelector('.dlg') ?? document).querySelectorAll('button')].filter((x) => !x.disabled && x.offsetHeight > 0 && t(x) === ${JSON.stringify(words)})[${nth}]; if (!el) return null; if (!el.closest('.stage')) el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!at) throw new Error(`No button ${words}: ${await b.run('document.body.innerText')}`);
    return at;
  };
  const finger = async (at: At, hold = 25) => {
    await b.touch('touchStart', [{ ...at, id: 1 }]);
    await wait(hold);
    await b.touch('touchEnd', []);
  };
  /** Two fingers that are down at the same time. The second one lifts first when `inner`. */
  const both = async (first: At, second: At, inner = false) => {
    const [a, c] = [{ ...first, id: 1 }, { ...second, id: 2 }];
    two = true;
    await b.touch('touchStart', [a]);
    await wait(15);
    await b.touch('touchStart', [a, c]);
    await wait(15);
    await b.touch('touchEnd', [inner ? c : a]);
    await wait(15);
    await b.touch('touchEnd', []);
  };
  const lead = () => b.run<number>(`Number(document.querySelector('.cnt .lead1').textContent)`);
  const vals = () => b.run<string>(`[...document.querySelectorAll('.stage .val')].map((x) => parseInt(x.textContent)).join()`);
  const entries = (d: Desk) => d.posts.filter((p) => p.path === '/api/score/entry');
  const foot = () => b.run<string>(`document.querySelector('.ft .st').textContent`);

  it('send about once a second while the taps never stop', async () => {
    for (const [scene, name, path] of [['01-scorer-frc', '+1', 's.red.teleopFuel'], ['21-list-live', 'One more: TELEOP FUEL', 's.red.teleopFuel']] as const) {
      const d = await open(scene);
      const words = scene === '21-list-live' ? await b.run<string>(`[...document.querySelectorAll('[data-repeat$="teleopFuel +1"]')][0].getAttribute('aria-label')`) : name;
      const plus = await spot(words);
      const from = Date.now();
      let taps = 0;
      while (Date.now() - from < 4000) {
        await finger(plus);
        taps += 1;
        await wait(60);
      }
      const sent = entries(d).length;
      expect(sent, scene).toBeGreaterThanOrEqual(3);
      expect(sent, scene).toBeLessThanOrEqual(6);
      await wait(1300);
      expect(entries(d).at(-1)!.body.values[path], scene).toBe(118 + taps);
    }
  }, 60_000);

  it('count each of two fingers that overlap, on the FRC page', async () => {
    const d = await open('01-scorer-frc');
    const [one, five] = [await spot('+1'), await spot('+5')];
    for (let i = 0; i < 5; i += 1) await both(one, five);
    expect(await lead()).toBe(148);
    for (let i = 0; i < 5; i += 1) await both(one, five, true);
    expect(await lead()).toBe(178);
    // Two thumbs on the same button.
    for (let i = 0; i < 5; i += 1) await both(one, { x: one.x + 30, y: one.y + 60 }, i % 2 === 0);
    expect(await lead()).toBe(188);
    await both(await spot('Take one off'), one);
    expect(await lead()).toBe(188);
    // UNDO while a thumb is on the counter: the one more counts first, then it is taken back.
    const undo = await b.run<At>(`(() => { const r = [...document.querySelectorAll('.ft button')].find((x) => x.textContent.startsWith('UNDO')).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await both(undo, one, true);
    expect(await lead()).toBe(188);
    // The one more can go out before the UNDO. What is sent last counts.
    await wait(1300);
    await expect.poll(() => entries(d).at(-1)!.body.values['s.red.teleopFuel'], { timeout: 10_000 }).toBe(188);
  }, 60_000);

  it('count when the thumbs are never both up, and show it at once', async () => {
    await open('01-scorer-frc');
    const [one, five] = [{ ...(await spot('+1')), id: 1 }, { ...(await spot('+5')), id: 2 }];
    two = true;
    await b.touch('touchStart', [one]);
    for (let i = 1; i <= 8; i += 1) {
      const [down, up] = i % 2 ? [five, one] : [one, five];
      await b.touch('touchStart', [up, down]);
      await wait(20);
      await b.touch('touchEnd', [up]);
      await wait(20);
      expect(await lead()).toBe(118 + Math.ceil(i / 2) + 5 * Math.floor(i / 2));
    }
    await b.touch('touchEnd', []);
    expect(await lead()).toBe(118 + 5 + 20);
  }, 60_000);

  it('count each on the number keys, the FTC pages, and the list', async () => {
    await open('01f-scorer-frc-type');
    await finger(await b.run<At>(`(() => { const r = document.querySelector('.val').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
    await wait(900);
    await both(await spot('1'), await spot('9'));
    expect(await b.run(`document.querySelector('.nump .show b').textContent`)).toBe('19');

    await open('02-scorer-ftc');
    await both(await spot('Add one', 0), await spot('Add one', 1));
    expect(await vals()).toBe('10,5,3');
    await both(await spot('Take one off', 0), await spot('Add one', 2));
    expect(await vals()).toBe('9,5,4');
    await finger(await spot('FLOWERS'));
    await wait(1200);
    const was = (await vals()).split(',').map(Number);
    await both(await spot('Add one', 0), await spot('Add one', 3));
    expect(await vals()).toBe([was[0]! + 1, was[1], was[2], was[3]! + 1].join());

    for (const size of [BIG, PHONE]) {
      await open('21-list-live', size);
      const [less, more] = await b.run<At[]>(`(() => { const all = [...document.querySelectorAll('[data-repeat]')].filter((x) => x.dataset.repeat.includes('teleopFuel')); all[0].scrollIntoView({ block: 'center' }); return all.map((x) => { const r = x.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }); })()`);
      const n = () => b.run<string>(`document.querySelector('[data-count-path="s.red.teleopFuel"]').value`);
      await both(more!, more!);
      await both(more!, less!);
      await finger(more!);
      expect(await n()).toBe('121');
    }
  }, 90_000);

  it('count each on the fouls of a referee and of the head referee', async () => {
    const count = (d: Desk, path: string) => d.posts.filter((p) => p.path === path);
    let d = await open('05f-referee-count-only-thumbs');
    await both(await spot('One more', 0), await spot('One more', 3));
    await wait(300);
    expect(count(d, '/api/foul/count').map((p) => `${p.body.side} ${p.body.kind} ${p.body.by}`).sort()).toEqual(['blue major 1', 'red minor 1']);

    d = await open('04-referee-teleop');
    await both(await spot('MINOR', 0), await spot('MAJOR', 1));
    await wait(300);
    expect(count(d, '/api/foul/add').map((p) => `${p.body.side} ${p.body.kind}`).sort()).toEqual(['blue major', 'red minor']);

    d = await open('07f-head-count-only');
    // This desk keeps the total, as the core does.
    const api = d.api!;
    d.api = (path, body) => {
      if (path === '/api/foul/total') d.view.count.total[body.side][body.kind] = body.value;
      return api(path, body);
    };
    const red = await spot('One more', 0);
    await both(red, await spot('One more', 3));
    for (let i = 0; i < 3; i += 1) await finger(red);
    await wait(1200);
    expect(d.view.count.total).toEqual({ red: { minor: 6, major: 1 }, blue: { minor: 0, major: 1 } });

    d = await open('20f-panel-running');
    await both(await spot('One more: MINOR FOULS', 0).catch(() => spot('One more: Minor fouls', 0)).catch(async () => {
      const [name] = await b.run<string[]>(`[...document.querySelectorAll('[data-repeat$="+1"]')].map((x) => x.getAttribute('aria-label'))`);
      return spot(name!, 0);
    }), await b.run<At>(`(() => { const r = [...document.querySelectorAll('[data-repeat$="+1"]')].at(-1).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
    await wait(500);
    expect(count(d, '/api/review/adjust')).toHaveLength(2);
  }, 60_000);

  it('count nothing for a finger that slides off, one the browser takes, or a scroll', async () => {
    await open('01-scorer-frc');
    const [one, five] = [await spot('+1'), await spot('+5')];
    await b.touch('touchStart', [{ ...one, id: 1 }]);
    await b.touch('touchMove', [{ ...five, id: 1 }]);
    await b.touch('touchEnd', []);
    await b.touch('touchStart', [{ ...one, id: 1 }]);
    await b.touch('touchCancel', []);
    await wait(100);
    expect(await lead()).toBe(118);
    two = true;
    // One slides off, and the other one still counts.
    await b.touch('touchStart', [{ ...one, id: 1 }, { ...five, id: 2 }]);
    await b.touch('touchMove', [{ x: one.x, y: 20, id: 1 }, { ...five, id: 2 }]);
    await b.touch('touchEnd', []);
    await wait(100);
    expect(await lead()).toBe(123);

    await open('21-list-live', PHONE);
    const more = await b.run<At>(`(() => { const x = [...document.querySelectorAll('[data-repeat$="+1"]')].find((e) => !e.disabled); x.scrollIntoView({ block: 'center' }); const r = x.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const all = `[...document.querySelectorAll('input.fs-count-input')].map((x) => x.value).join()`;
    const [was, top] = await b.run<[string, number]>(`[${all}, scrollY]`);
    await b.touch('touchStart', [{ ...more, id: 1 }]);
    for (let dy = 10; dy <= 120; dy += 10) await b.touch('touchMove', [{ x: more.x, y: more.y - dy, id: 1 }]);
    await b.touch('touchEnd', []);
    await wait(300);
    expect(await b.run<number>('scrollY')).not.toBe(top);
    expect(await b.run(all)).toBe(was);
  }, 60_000);

  it('count nothing for a finger that stops a rolling page', async () => {
    await open('21-list-live', PHONE);
    // A long list of counters, so one is under the finger wherever the page rolls.
    await b.run(`(() => { window.n = 0; const w = document.createElement('div'); w.style = 'position:relative;z-index:99'; for (let i = 0; i < 200; i += 1) { const x = document.createElement('button'); x.dataset.repeat = 'z' + i; x.style = 'display:block;width:100%;height:80px'; x.addEventListener('click', () => { window.n += 1; }); w.append(x); } document.body.append(w); scrollTo(0, w.getBoundingClientRect().top + 6000); })()`);
    await wait(300);
    let stopped = 0;
    for (let i = 0; i < 40 && stopped < 5; i += 1) {
      const up = i % 2 ? -1 : 1;
      await b.touch('touchStart', [{ x: 200, y: 390 + up * 150, id: 1 }]);
      for (let k = 1; k <= 5; k += 1) {
        await b.touch('touchMove', [{ x: 200, y: 390 + up * (150 - k * 40), id: 1 }]);
        await wait(8);
      }
      await b.touch('touchEnd', []);
      await wait(30);
      const [was, y] = await b.run<[number, number]>('[window.n, scrollY]');
      await b.touch('touchStart', [{ x: 200, y: 390, id: 1 }]);
      const rolled = (await b.run<number>('scrollY')) !== y;
      await wait(40);
      await b.touch('touchEnd', []);
      await wait(250);
      if (rolled) {
        stopped += 1;
        expect(await b.run('window.n')).toBe(was);
      }
      await wait(400);
    }
    expect(stopped).toBeGreaterThan(0);
    // The page stands still again.
    const was = await b.run<number>('window.n');
    await wait(700);
    await finger({ x: 200, y: 390 });
    await wait(100);
    expect(await b.run('window.n')).toBe(was + 1);
    // A line that comes in moves the page a little. That is no roll: both fingers count.
    await wait(700);
    await b.run('scrollBy(0, 4)');
    await both({ x: 200, y: 390 }, { x: 208, y: 394 });
    await wait(100);
    expect(await b.run('window.n')).toBe(was + 3);
  }, 60_000);

  it('count every tap while AUTO becomes TELEOP', async () => {
    const all = () => b.run<number>(`[...document.querySelectorAll('.cnt .lead1, .cnt .au')].reduce((n, x) => n + Number(/\\d+/.exec(x.textContent)[0]), 0)`);
    const word = () => b.run<string>(`document.querySelector('.cnt .fu span').textContent`);
    const teleop = FRC.periods.find((p: any) => p.robotPhase === 'teleop').startSec;
    const at = { at: teleop - 10, flat: {} };
    await open('01d-scorer-frc-auto', BIG, at);
    let one = await spot('+1');
    expect(await word()).toBe('AUTO FUEL');
    let taps = 0;
    for (let until = Date.now() + 15_000, over = false; Date.now() < until; taps += 1) {
      if (!over && (await word()) === 'TELEOP FUEL') {
        over = true;
        until = Date.now() + 1000;
      }
      await finger(one, 40);
      await wait(20);
    }
    expect(await word()).toBe('TELEOP FUEL');
    expect(await all()).toBe(taps);

    // A finger that is down over the change counts where it came down.
    const d = await open('01d-scorer-frc-auto', BIG, at);
    one = await spot('+1');
    await finger(one);
    await b.touch('touchStart', [{ ...one, id: 1 }]);
    for (let left = 300; left > 0 && (await word()) !== 'TELEOP FUEL'; left -= 1) await wait(50);
    await b.touch('touchEnd', []);
    await wait(1300);
    expect(entries(d).at(-1)!.body.values).toEqual({ 's.red.autoFuel': 2 });
  }, 60_000);

  it('show each foul of the head referee once, also when the answers come late or out of order', async () => {
    const d = await open('07f-head-count-only');
    const api = d.api!;
    d.api = (path, body) => {
      if (path === '/api/foul/total') {
        if (d.view.count.total[body.side][body.kind] !== body.saw) return { status: 409, body: { ok: false, says: 'The number changed.' } };
        d.view.count.total[body.side][body.kind] = body.value;
      }
      return api(path, body);
    };
    // `late`: an answer that is held back this long, by the path it is for.
    await b.run(`(() => { window.late = {}; window.held = 0; const real = window.fetch; window.fetch = async (url, o) => { const r = await real(url, o); const path = String(url).split('?')[0]; const ms = window.late[path] ?? 0; if (ms) { window.held += 1; await new Promise((done) => setTimeout(done, ms)); } return r; }; window.seen = []; const look = () => { const n = document.querySelector('.k4 b').textContent; if (window.seen.at(-1) !== n) window.seen.push(n); requestAnimationFrame(look); }; look(); })()`);
    const red = await spot('One more', 0);
    // The page asked before the tap, and hears the answer after it.
    await b.run(`(window.late = { '/api/review': 1200 }, true)`);
    for (let left = 60; left > 0 && (await b.run<number>('window.held')) === 0; left -= 1) await wait(50);
    await b.run('(window.late = {}, true)');
    await finger(red);
    await wait(1500);
    await finger(red);
    await wait(500);
    // The core has the tap, and its answer takes long.
    await b.run(`(window.late = { '/api/foul/total': 2500 }, true)`);
    await finger(red);
    await wait(3500);
    expect(await b.run('window.seen')).toEqual(['2', '3', '4', '5']);
    expect(d.view.count.total.red.minor).toBe(5);
  }, 60_000);

  it('count on the button beside the last one, but not on one that the first tap brought up', async () => {
    const button = (label: string, word: string) => b.run<At>(`(() => { const r = [...document.querySelector('.yn[aria-label="${label}"]').querySelectorAll('button')].find((x) => x.textContent === '${word}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const d = await open('02b-scorer-ftc-auto', PHONE);
    const [leave, park] = [await button('25502 LEAVE', 'YES'), await button('25502 PARK', 'YES')];
    expect(Math.hypot(leave.x - park.x, leave.y - park.y)).toBeLessThan(40);
    await finger(leave);
    await wait(300);
    await finger(park);
    await wait(1300);
    expect(entries(d).at(-1)!.body.values).toMatchObject({ 'r.red.red2.autoLeave': true, 'r.red.red2.autoPark': true });

    // Buttons 20 px apart. The first one puts another one in the place of the second.
    await b.run(`(() => { window.hit = []; const w = document.createElement('div'); w.style = 'position:fixed;inset:0;z-index:99;background:#fff'; const add = (name, y) => { const x = document.createElement('button'); x.textContent = name; x.style = 'position:absolute;left:100px;width:100px;height:18px;top:' + y + 'px'; x.addEventListener('click', () => { window.hit.push(name); if (name === 'asks') { w.children[1].remove(); add('yes', 120); } }); w.append(x); }; add('asks', 100); add('there', 120); add('other', 140); document.body.append(w); })()`);
    await wait(700);
    await finger({ x: 150, y: 149 });
    await wait(60);
    await finger({ x: 150, y: 129 });
    expect(await b.run('window.hit')).toEqual(['other', 'there']);
    await wait(700);
    await finger({ x: 150, y: 109 });
    for (let i = 0; i < 3; i += 1) {
      await wait(60);
      await finger({ x: 150, y: 129 });
    }
    expect(await b.run('window.hit')).toEqual(['other', 'there', 'asks']);
    // A counter first, then the button beside it that does not count.
    await b.run(`(() => { window.hit = []; [...document.querySelectorAll('button')].find((x) => x.textContent === 'other').dataset.repeat = 'z'; })()`);
    await wait(700);
    await finger({ x: 150, y: 149 });
    await wait(60);
    await finger({ x: 150, y: 129 });
    await wait(60);
    expect(await b.run('window.hit')).toEqual(['other', 'yes']);
  }, 60_000);

  it('count right after an UNDO, and on DONE right after the counter beside it', async () => {
    const d = await open('04-referee-teleop');
    await finger(await spot('UNDO'));
    await wait(250);
    await finger(await spot('MAJOR', 1));
    await wait(500);
    expect(d.posts.filter((p) => p.path.startsWith('/api/foul/')).map((p) => [p.path, p.body.side, p.body.kind])).toEqual([['/api/foul/remove', undefined, undefined], ['/api/foul/add', 'blue', 'major']]);
    // A double tap on UNDO still takes one back.
    const undo = await spot('UNDO');
    await wait(700);
    await finger(undo);
    await wait(150);
    await finger(undo);
    await wait(500);
    expect(d.posts.filter((p) => p.path === '/api/foul/remove')).toHaveLength(2);

    // On a phone DONE is just under the counters, and UNDO beside it says what was tapped last.
    const s = await open('01g-scorer-frc-after', PHONE);
    const [plus, done] = await b.run<At[]>(`['+10', 'DONE'].map((w) => { const r = [...document.querySelectorAll('.stage button')].find((x) => x.textContent === w).getBoundingClientRect(); return { x: r.left + r.width / 2, y: w === 'DONE' ? r.top + 4 : r.bottom - 4 }; })`);
    expect(Math.hypot(plus!.x - done!.x, plus!.y - done!.y)).toBeLessThan(40);
    await finger(plus!);
    await wait(250);
    await finger(done!);
    await wait(900);
    expect(entries(s).at(-1)!.body).toMatchObject({ final: true, values: { 's.red.teleopFuel': 128 } });
  }, 60_000);

  it('never make the count of a referee jump', async () => {
    const d = await open('04c-referee-count-only');
    const api = d.api!;
    d.api = (path, body) => {
      if (path === '/api/foul/count') d.view.count[body.side][body.kind] += body.by;
      return api(path, body);
    };
    // Each answer to a tap takes long, so the page asks while the core has the tap already.
    await b.run(`(() => { const real = window.fetch; window.fetch = async (url, o) => { const r = await real(url, o); if (String(url).startsWith('/api/foul/count')) await new Promise((done) => setTimeout(done, 450)); return r; }; window.seen = []; const look = () => { const n = document.querySelector('.fh.red .maj b').textContent; if (window.seen.at(-1) !== n) window.seen.push(n); requestAnimationFrame(look); }; look(); })()`);
    const major = await b.run<At>(`(() => { const r = document.querySelector('.fh.red .maj').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    for (let i = 0; i < 8; i += 1) {
      await finger(major);
      await wait(680);
    }
    await wait(2500);
    expect(await b.run('window.seen')).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    expect(d.view.count.red.major).toBe(9);
  }, 60_000);

  it('go out when the link is back, for the totals of the head referee', async () => {
    const total = () => b.run<string>(`document.querySelector('.k4 b').textContent`);
    // The core never got the tap, or it got it and its answer was lost. The page may be loaded again.
    for (const [got, again] of [[false, false], [true, false], [false, true], [true, true]]) {
      const name = `got ${got}, again ${again}`;
      const d = await open('07f-head-count-only');
      const api = d.api!;
      let link: 'up' | 'down' | 'no totals' = 'up';
      d.api = (path, body) => {
        const count = path === '/api/foul/total';
        if (count && (link === 'up' || (link === 'down' && got))) {
          if (d.view.count.total[body.side][body.kind] !== body.saw) return { status: 409, body: { ok: false, code: 'changed', says: 'The number changed.' } };
          d.view.count.total[body.side][body.kind] = body.value;
        }
        return link === 'up' || (link === 'no totals' && !count) ? api(path, body) : null;
      };
      const more = await spot('One more', 0);
      await finger(more);
      await wait(600);
      link = 'down';
      for (let i = 0; i < 3; i += 1) {
        await finger(more);
        await wait(400);
      }
      await wait(1200);
      expect(await total(), name).toBe('6');
      expect(await foot(), name).toContain('SAVED ON THIS TABLET');
      if (again) {
        link = 'no totals';
        await b.reload(`document.querySelector('.k4 b')`);
        await wait(300);
        expect(await total(), name).toBe('6');
      }
      link = 'up';
      await wait(3000);
      expect(d.view.count.total.red.minor, name).toBe(6);
      expect(await total(), name).toBe('6');
      expect(await b.run<string>('document.body.innerText'), name).not.toMatch(/did not answer|changed/);
    }
  }, 90_000);

  it('call no foul before the start, and one at once after it', async () => {
    const d = await open('06c-head-places');
    const flags = () => b.run<boolean[]>(`[...document.querySelectorAll('.hh .fl button')].map((x) => x.disabled)`);
    expect(await flags()).toEqual([true, true, false, true, true, false]);
    // The feed says that the match runs before the next answer does.
    const startedAt = new Date().toISOString();
    Object.assign((d.state as any).matches.byKey['demo:qm14'], { state: 'running', startedAt });
    await b.reload(`document.querySelector('.hh .fl')`);
    await wait(1200);
    expect(await flags()).toEqual(Array(6).fill(false));
    await finger(await spot('MINOR'));
    await wait(200);
    expect(d.posts.filter((p) => p.path === '/api/foul/add').map((p) => p.body.startedAt)).toEqual([startedAt]);
  }, 60_000);

  it('count at once on a page that opened by itself, and a page that is not ready looks so', async () => {
    // The match starts: the page before had nothing to tap.
    const d = await open('01i-scorer-wait');
    const api = d.api!;
    const run = { state: 'running', startedAt: new Date().toISOString(), startedSeq: 1 };
    let runs = false;
    d.api = (path, body) => {
      const a = api(path, body) as any;
      if (runs && path.startsWith('/api/score/context')) Object.assign(a.body.matches[0], run);
      return a;
    };
    const ready = `document.querySelector('.cnt .lead1')`;
    runs = true;
    for (let left = 200; left > 0 && !(await b.run<boolean>(`Boolean(${ready})`)); left -= 1) await wait(20);
    await finger(await spot('+1'));
    expect(await lead()).toBe(1);
    await wait(1200);
    // The same after a reload in the match.
    await b.reload(ready);
    await finger(await spot('+1'));
    expect(await lead()).toBe(2);
    await wait(1200);

    // DONE opens the next page. Until it takes taps, its buttons look so.
    await open('01g-scorer-frc-after');
    const soon = () => b.run<string>(`(() => { const x = [...document.querySelectorAll('.ft button')].find((e) => e.textContent.includes('CHANGE MY COUNT')); return x ? getComputedStyle(x).opacity : ''; })()`);
    await finger(await spot('DONE'));
    let look = '';
    for (let left = 60; left > 0 && !(look = await soon()); left -= 1) await wait(20);
    expect(Number(look)).toBeLessThan(0.6);
    await wait(1100);
    expect(await soon()).toBe('1');
  }, 60_000);

  it('say SAVED only when something is saved', async () => {
    const d = await open('01-scorer-frc', BIG, { flat: {} });
    expect(await foot()).not.toContain('SAVED');
    d.down = true;
    await wait(2000);
    expect(await foot()).toContain('NO LINK');
    expect(await foot()).not.toContain('SAVED');
    d.down = false;
    await wait(2000);
    await finger(await spot('+1'));
    await wait(1300);
    expect(await foot()).toMatch(/^SAVED(?! ON)/);
  }, 60_000);

  it('count once with a finger, the mouse, a pen, the keyboard, and a screen reader', async () => {
    await open('01-scorer-frc');
    const one = await spot('+1');
    let want = 118;
    for (let i = 0; i < 3; i += 1) {
      for (const press of [() => finger(one), () => b.tap(one.x, one.y), () => b.pen(one.x, one.y), () => b.run(`[...document.querySelectorAll('.cnt button')].find((x) => x.textContent === '+1').focus()`).then(() => b.enter()), () => b.run(`[...document.querySelectorAll('.cnt button')].find((x) => x.textContent === '+1').click()`)]) {
        await press();
        await wait(40);
        expect(await lead()).toBe((want += 1));
      }
    }
    await wait(700);
    expect(await lead()).toBe(want);
  }, 60_000);

  it('leave the keyboard on a button that is still the same one', async () => {
    const at = () => b.run<string>(`document.activeElement.dataset.stays ?? document.activeElement.tagName`);
    /** As with the Tab key, so the ring shows. */
    const go = (sel: string) => b.run(`document.querySelector('${sel}').focus({ focusVisible: true })`);
    for (const scene of ['04a-referee-far', '06-head-match']) {
      const d = await open(scene);
      const fouls = () => d.posts.filter((p) => p.path === '/api/foul/add').length;
      await go('.red .fl .maj');
      for (let i = 1; i <= 3; i += 1) {
        await b.enter();
        await expect.poll(fouls, { timeout: 10_000 }).toBe(i);
        await wait(1300);
        expect(await at(), scene).toBe('red major');
      }
      // Held down, it is one press.
      await b.enter(40);
      await expect.poll(fouls, { timeout: 10_000 }).toBe(4);
      await wait(700);
      expect(fouls()).toBe(4);
    }

    // In a list it stays with its foul, wherever that moves, and goes to no other one that looks the same.
    const d = await open('06-head-match');
    const own = { ...d.view.fouls[0], foulId: 'f-keyboard1' };
    const rows = () => b.run<string>(`[...document.querySelectorAll('.log .r button')].map((x) => x.dataset.stays).join()`);
    d.view.fouls = [own];
    await expect.poll(rows, { timeout: 10_000 }).toBe('change f-keyboard1');
    // Somebody uses the keyboard: on a page that heard no key yet, the browser shows no ring.
    await b.enter();
    await go('.log .r button');
    d.view.fouls = [{ ...own, foulId: 'f-keyboard2' }, own];
    await expect.poll(rows, { timeout: 10_000 }).toBe('change f-keyboard2,change f-keyboard1');
    expect(await at()).toBe('change f-keyboard1');
    d.view.fouls = [{ ...own, foulId: 'f-keyboard2' }];
    await expect.poll(rows, { timeout: 10_000 }).toBe('change f-keyboard2');
    expect(await at()).toBe('BODY');

    // A question that opens never leaves it on the button behind.
    await go('.red .fl button:last-child');
    await b.enter();
    await expect.poll(() => b.run(`Boolean(document.querySelector('.dlg'))`), { timeout: 10_000 }).toBe(true);
    expect(await at()).toBe('BODY');
  }, 90_000);

  it('leave the keyboard on READY, DONE, SAVE and SUBMIT, and never bring it to a button that does something else', async () => {
    const at = () => b.run<string>(`(document.activeElement.closest('button')?.textContent ?? document.activeElement.tagName).trim()`);
    const go = (words: string) => b.run(`[...(document.querySelector('.dlg') ?? document).querySelectorAll('button')].find((x) => !x.disabled && x.textContent.trim() === '${words}').focus({ focusVisible: true })`);
    /** Something else on the page changes, so it is drawn again. */
    const drawn = async (change: () => void) => {
      await b.run(`document.querySelector('.stage main').dataset.old = ''`);
      change();
      await expect.poll(() => b.run(`Boolean(document.querySelector('.stage main:not([data-old])'))`), { timeout: 10_000 }).toBe(true);
    };
    const press = (words: string) => b.run(`[...(document.querySelector('.dlg') ?? document).querySelectorAll('button')].find((x) => x.textContent.trim() === '${words}').click()`);
    const more = (d: Desk) => () => d.view.fouls.push({ ...d.view.fouls[0], foulId: `f-more-${d.view.fouls.length}` });

    const own = await open('05-referee-thumbs');
    await b.enter();
    for (const words of ['READY', 'TALK FIRST']) {
      await go(words);
      await drawn(more(own));
      expect(await at()).toBe(words);
    }
    // READY that cannot go out comes back with the keyboard on it.
    await go('READY');
    own.down = true;
    await b.enter();
    await expect.poll(() => b.run(`document.querySelector('.toast')?.textContent ?? ''`), { timeout: 20_000 }).not.toBe('');
    await expect.poll(at, { timeout: 20_000 }).toBe('READY');

    const foul = await open('07b-head-ready');
    await b.enter();
    await go('SUBMIT TO DESK');
    await drawn(() => { foul.view.fouls[0].team = null; });
    expect(await at()).toBe('SUBMIT TO DESK');
    await press('CHANGE');
    await wait(700);
    await go('SAVE');
    await drawn(more(foul));
    expect(await at()).toBe('SAVE');
    // Another foul's SAVE is another button.
    await press('CANCEL');
    await wait(700);
    expect(await at()).toBe('BODY');
    await press('CHANGE');
    await wait(700);
    expect(await at()).toBe('BODY');

    // DONE that asks first is another button than DONE that sends.
    const ftc = await open('02d-scorer-ftc-end');
    await b.enter();
    const done = await b.run<string>(`document.querySelector('.ft .more2').textContent.trim()`);
    await go(done);
    await b.run(`document.querySelector('.stage main').dataset.old = ''`);
    await press('CHECK NOW');
    await expect.poll(() => b.run(`Boolean(document.querySelector('.stage main:not([data-old])'))`), { timeout: 10_000 }).toBe(true);
    expect(await at()).toMatch(/^DONE\d+ TO CHECK$/);
    expect(ftc.posts.filter((p) => p.body?.final)).toEqual([]);
  }, 120_000);

  /** Closes a question with a finger on `words`, waits `ms`, and taps `to(box)`. True once that second finger came down 0.6 s after the first at the earliest, and lifted within 1 s: the page goes by the lift. */
  const lateAfter = async (words: string, to: string, during: () => void = () => {}) => {
    const at = await spot(words);
    const p = await b.run<At>(`(() => { const box = document.querySelector('.dlg').getBoundingClientRect(); window.downs = []; window.addEventListener('pointerdown', (e) => window.downs.push(e.timeStamp), true); window.addEventListener('pointerup', (e) => (window.up = e.timeStamp), true); const seen = [...document.querySelectorAll('.stage button')].filter((x) => !x.closest('.dlg') && ${JSON.stringify(to)}.split('|').includes(x.textContent.trim())).map((x) => x.getBoundingClientRect()); const r = seen.find((x) => ${at.x} > x.left && ${at.x} < x.right && ${at.y} > x.top && ${at.y} < x.bottom); if (r) return { x: ${at.x}, y: ${at.y} }; const o = seen.map((x) => [Math.max(x.left, box.left), Math.max(x.top, box.top), Math.min(x.right, box.right), Math.min(x.bottom, box.bottom)]).find(([l, t, r2, b2]) => r2 - l > 10 && b2 - t > 10); if (!o) throw new Error('Nothing lies there'); return { x: (o[0] + o[2]) / 2, y: (o[1] + o[3]) / 2 }; })()`);
    await finger(at);
    await expect.poll(() => b.run(`Boolean(document.querySelector('.dlg'))`), { interval: 20 }).toBe(false);
    during();
    await b.run(`new Promise((done) => setTimeout(done, window.downs[0] + 760 - performance.now()))`);
    await finger(p);
    const [down, up] = await b.run<[number, number]>('[window.downs[1] - window.downs[0], window.up - window.downs[0]]');
    return { p, late: down > 600 && up < 990 };
  };
  const votes = (d: Desk) => d.posts.filter((x) => x.path === '/api/referee/vote').length;

  for (const [scene, nth, words] of [['05-referee-thumbs', 0, 'CANCEL'], ['05-referee-thumbs', 0, 'REMOVE'], ['05-referee-thumbs', 0, 'SAVE'], ['05j-referee-change-climbs', 0, 'DONE']] as const) {
    it(`never send a thumb with a late second tap on ${words}, and send it a second later`, async () => {
      let d: Desk;
      let p: At;
      for (let k = 0; ; k += 1) {
        d = await open(scene);
        await finger(await spot('CHANGE', nth));
        await wait(750);
        // The page is drawn again meanwhile: that makes it no longer.
        const r = await lateAfter(words, 'READY|TALK FIRST', () => { d.view.match.short = 'Q15'; });
        p = r.p;
        if (r.late) break;
        if (k === 5) throw new Error('This computer is too slow for a late tap');
      }
      const dim = await b.run<boolean>(`document.elementFromPoint(${p.x}, ${p.y}).closest('button').matches('.held')`);
      await wait(300);
      expect(votes(d)).toBe(0);
      expect(dim).toBe(true);
      await b.run(`new Promise((done) => setTimeout(done, window.downs[0] + 1200 - performance.now()))`);
      expect(await b.run(`Boolean(document.querySelector('.held'))`)).toBe(false);
      await finger(p);
      await expect.poll(() => votes(d), { timeout: 5000 }).toBe(1);
    }, 90_000);
  }

  it('count a foul at once after a question closed, but not with a finger that came down before', async () => {
    const d = await open('04e-referee-change-foul');
    const fouls = () => d.posts.filter((x) => x.path === '/api/foul/add').length;
    await finger(await spot('CHANGE').catch(() => spot('+ RULE')));
    await wait(750);
    const p = await b.run<At>(`(() => { const box = document.querySelector('.dlg').getBoundingClientRect(); for (const x of document.querySelectorAll('.fl button')) { const r = x.getBoundingClientRect(); const [l, t, r2, b2] = [Math.max(r.left, box.left), Math.max(r.top, box.top), Math.min(r.right, box.right), Math.min(r.bottom, box.bottom)]; if (r2 - l > 10 && b2 - t > 10) return { x: (l + r2) / 2, y: (t + b2) / 2 }; } throw new Error('No MINOR under it'); })()`);
    await b.touch('touchStart', [{ ...p, id: 1 }]);
    await b.run(`[...document.querySelectorAll('.dlg button')].find((x) => x.textContent.trim() === 'CANCEL').click()`);
    await wait(60);
    await b.touch('touchEnd', []);
    await wait(1200);
    expect(fouls()).toBe(0);

    await finger(await spot('+ RULE'));
    await wait(750);
    const cancel = await spot('CANCEL');
    const minor = await b.run<At>(`(() => { const r = [...document.querySelectorAll('.fl button')].at(-1).getBoundingClientRect(); return { x: r.right - 12, y: r.bottom - 12 }; })()`);
    await finger(cancel);
    await finger(minor);
    await expect.poll(fouls, { timeout: 5000 }).toBe(1);
  }, 60_000);

  it('take back one foul with a late second tap on UNDO, and the next one a second later', async () => {
    let d: Desk;
    const gone = () => new Set(d.posts.filter((x) => x.path === '/api/foul/remove').map((x) => x.body.foulId)).size;
    for (let k = 0; ; k += 1) {
      d = await open('04-referee-teleop');
      d.view.fouls = [1, 2].map((i) => ({ ...d.view.fouls[0], foulId: `f-undo000${i}` }));
      await expect.poll(() => b.run<string>(`document.querySelector('.last').textContent`), { timeout: 10_000 }).toContain('MY FOULS 2');
      await b.run(`window.downs = []; window.addEventListener('pointerdown', (e) => window.downs.push(e.timeStamp), true); true`);
      const at = await spot('UNDO');
      await finger(at);
      await b.run(`new Promise((done) => setTimeout(done, window.downs[0] + 760 - performance.now()))`);
      await finger(at);
      if ((await b.run<number>('window.downs[1] - window.downs[0]')) < 990) {
        await b.run(`new Promise((done) => setTimeout(done, window.downs[0] + 1200 - performance.now()))`);
        expect(gone()).toBe(1);
        // The desk has it.
        const first = d.posts.find((x) => x.path === '/api/foul/remove')!.body.foulId;
        d.view.fouls = d.view.fouls.filter((x: { foulId: string }) => x.foulId !== first);
        await wait(1300);
        await finger(at);
        await expect.poll(gone, { timeout: 5000 }).toBe(2);
        return;
      }
      if (k === 5) throw new Error('This computer is too slow for a late tap');
    }
  }, 90_000);

  it('leave the keyboard on the buttons of the panel without a crew when it is drawn again', async () => {
    const at = () => b.run<string>(`(document.activeElement.closest('button')?.textContent ?? document.activeElement.tagName).trim()`);
    const go = (words: string) => b.run(`[...(document.querySelector('.fs-confirm') ?? document.getElementById('app')).querySelectorAll('button')].find((x) => !x.disabled && x.textContent.trim().startsWith('${words}')).focus({ focusVisible: true })`);
    const drawn = async (change: () => void) => {
      await b.run(`document.getElementById('app').firstElementChild.dataset.old = ''`);
      change();
      await expect.poll(() => b.run(`Boolean(document.querySelector('#app > :first-child:not([data-old])'))`), { timeout: 10_000 }).toBe(true);
    };

    const d = await open('20-panel-review');
    await b.enter();
    const marks = [['25501'], ['25512']];
    for (const words of ['Mark fouls as checked', 'Set a value']) {
      await go(words);
      await drawn(() => { d.view.dqMarks = marks.pop(); });
      expect(await at()).toBe(words);
    }
    // Undo is another button than the one that marks them.
    await go('Mark fouls as checked');
    await drawn(() => { d.view.foulsChecked = { at: '2026-12-27T18:44:00.000Z', byRole: 'official' }; });
    expect(await at()).toBe('BODY');

    const asks = await open('20b-panel-dq-asks');
    await b.enter();
    for (const words of ['Disqualify a team', '25502']) {
      await b.run(`[...document.querySelectorAll('#app button')].find((x) => x.textContent.trim().startsWith('${words}')).click()`);
      await wait(700);
    }
    const yes = await b.run<string>(`document.querySelector('.fs-confirm button.primary').textContent.trim()`);
    await go(yes);
    await drawn(() => { asks.view.dqMarks = ['25512']; });
    expect(await at()).toBe(yes);
  }, 60_000);

  it('count every Enter, though the page is drawn again after each', async () => {
    await open('01-scorer-frc');
    await b.run(`[...document.querySelectorAll('.cnt button')].find((x) => x.textContent === '+1').focus()`);
    for (let i = 1; i <= 8; i += 1) {
      await b.enter();
      await wait(i % 2 ? 400 : 1300);
      expect(await lead()).toBe(118 + i);
    }
    // Held down, it is one press.
    await b.enter(40);
    await wait(400);
    expect(await lead()).toBe(127);
    await b.enter();
    await wait(400);
    expect(await lead()).toBe(128);
  }, 60_000);

  it('never answer a question that just came up, also with two fingers', async () => {
    const d = await open('20c-panel-commit');
    const sent = () => d.posts.filter((p) => p.path === '/api/review/commit').length;
    const at = await spot('Commit score');
    await both(at, { x: at.x + 4, y: at.y + 4 });
    await finger(at);
    await wait(100);
    await finger(await spot('Yes, commit it'));
    await wait(200);
    expect(sent()).toBe(0);
    await wait(900);
    await finger(await spot('Yes, commit it'));
    await wait(300);
    expect(sent()).toBe(1);
  }, 60_000);

  it('take a typed number first when the tap on the counter comes while it is typed', async () => {
    const d = await open('21-list-live');
    await b.run(`(() => { const x = document.querySelector('[data-count-path="s.red.teleopFuel"]'); x.scrollIntoView({ block: 'center' }); x.focus(); x.value = '40'; })()`);
    await finger(await b.run<At>(`(() => { const r = document.querySelector('[data-repeat$="teleopFuel +1"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
    await wait(1200);
    expect(entries(d).at(-1)!.body.values['s.red.teleopFuel']).toBe(41);
  }, 60_000);

  // ---- the page goes away

  const READY = `document.querySelector('.cnt .lead1, .sc-match')`;
  /** Keeps every entry from leaving the tablet, as a page that closes at once does. */
  const cut = (d: Desk) => {
    const api = d.api!;
    const lost: any[] = [];
    let on = true;
    d.api = (path, body) => (on && path === '/api/score/entry' ? (lost.push(body), null) : api(path, body));
    return { lost, back: () => void (on = false) };
  };

  it('go out when the page hides or closes, not 0.8 s later', async () => {
    for (const scene of ['01-scorer-frc', '21-list-live']) {
      for (const how of [`Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange'))`, `window.dispatchEvent(new Event('pagehide'))`]) {
        const d = await open(scene);
        const at = await b.run<At>(`(() => { const x = document.querySelector('[data-repeat$="teleopFuel +1"]'); if (!x.closest('.stage')) x.scrollIntoView({ block: 'center' }); const r = x.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await finger(at);
        expect(entries(d)).toHaveLength(0);
        await b.run(`${how}; true`);
        await wait(250);
        expect(entries(d).at(-1)?.body.values['s.red.teleopFuel'], `${scene} ${how}`).toBe(119);
      }
    }
  }, 60_000);

  it('go out after a reload, and the page never says SAVED before the desk has them', async () => {
    for (const scene of ['01-scorer-frc', '21-list-live']) {
      const d = await open(scene);
      const at = await b.run<At>(`(() => { const x = document.querySelector('[data-repeat$="teleopFuel +1"]'); if (!x.closest('.stage')) x.scrollIntoView({ block: 'center' }); const r = x.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      for (let i = 0; i < 4; i += 1) await finger(at);
      // The tablet died: only what the draft holds is left.
      const kept = await b.run<string>(`JSON.stringify(Object.fromEntries(Object.entries(localStorage)))`);
      const c = cut(d);
      await b.run(`window.addEventListener('beforeunload', () => 0); true`);
      await b.reload(READY);
      await b.run(`(() => { localStorage.clear(); for (const [k, v] of Object.entries(${kept})) localStorage.setItem(k, v); Storage.prototype.setItem = () => undefined; })()`);
      await b.reload(READY);
      await wait(1000);
      expect(c.lost.at(-1)?.values['s.red.teleopFuel'], scene).toBe(122);
      if (scene === '01-scorer-frc') {
        expect(await lead()).toBe(122);
        expect(await foot()).not.toContain('SAVEDSCORE');
        expect(await foot()).toMatch(/SENDING|SAVED ON THIS TABLET/);
      }
      c.back();
      await wait(6000);
      expect(entries(d).at(-1)!.body.values['s.red.teleopFuel'], scene).toBe(122);
      if (scene === '01-scorer-frc') expect(await foot()).toMatch(/^SAVED(?! ON)/);
    }
  }, 60_000);

  it('never go out after a reload when they are from an earlier run, another event, or a run nobody knows', async () => {
    for (const scene of ['01-scorer-frc', '21-list-live']) {
      for (const attempt of ['demo|2020-01-01T10:00:00.000Z', 'other|SAME', 'demo|', '|', '']) {
        const d = await open(scene);
        const startedAt = (d.state as any).matches.byKey['demo:qm14'].startedAt;
        const draft = { 'demo:qm14': { attempt: attempt.replace('SAME', startedAt), values: { 's.red.teleopFuel': 7 }, rev: 0, unsent: true } };
        await b.run(`(() => { const s = localStorage; s.setItem('openarena.score.drafts.v2', ${JSON.stringify(JSON.stringify(draft))}); Storage.prototype.setItem = () => undefined; })()`);
        await b.reload(READY);
        await wait(1500);
        expect(entries(d), `${scene} ${attempt}`).toEqual([]);
        // The next tap builds on what the desk has.
        await finger(await b.run<At>(`(() => { const x = document.querySelector('[data-repeat$="teleopFuel +1"]'); if (!x.closest('.stage')) x.scrollIntoView({ block: 'center' }); const r = x.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
        await wait(1200);
        expect(entries(d).at(-1)!.body.values['s.red.teleopFuel'], `${scene} ${attempt}`).toBe(119);
      }
    }
  }, 120_000);

  it('stay with a refused entry after a reload, and are gone when it is thrown away', async () => {
    const d = await open('01-scorer-frc', BIG, { answers: { '/api/score/entry': { status: 409, body: { ok: false, code: 'staleEntry', says: 'Another tablet changed these values.' } } } });
    await finger(await spot('+1'));
    await wait(1200);
    expect(entries(d)).toHaveLength(1);
    await b.reload(READY);
    await wait(1500);
    expect(entries(d)).toHaveLength(1);
    expect(await b.run('document.body.innerText')).toContain('Not taken');
    await finger(await spot('LOOK'));
    await wait(900);
    await finger(await spot('THROW AWAY'));
    await wait(900);
    expect(await lead()).toBe(118);
    await b.reload(READY);
    await wait(1500);
    expect(entries(d)).toHaveLength(1);
  }, 60_000);
});
