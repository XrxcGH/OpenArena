/**
 * Fast taps that are meant all count on the tablets, and a double tap on a
 * slow tablet is still one tap. In a real browser, with real presses.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser, startDisplay, type Display } from './browser.js';
import { desk, PLAIN_SCENES, SCENES, type Desk } from './tablets.js';

const browser = findBrowser();
const BIG = { width: 1180, height: 820 };
const PHONE = { width: 390, height: 780 };
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe.skipIf(!browser)('quick taps on a tablet', () => {
  let b: Display;
  let opened = false;
  beforeAll(async () => {
    b = await startDisplay(browser!);
  }, 60_000);
  afterAll(() => b?.close(), 60_000);

  const open = async (name: string, size = BIG): Promise<Desk> => {
    const s = [...SCENES, ...PLAIN_SCENES].find((x) => x.name === name)!;
    const d = desk(s.make());
    if (opened) await b.run('localStorage.clear()');
    opened = true;
    await b.open(d, size, s.query ?? '', s.page);
    await wait(1200);
    return d;
  };
  /** The middle of a button, by its words or its name. */
  const spot = async (words: string) => {
    const at = await b.run<{ x: number; y: number } | null>(`(() => { const t = (x) => (x.getAttribute('aria-label') ?? x.textContent).trim(); const all = [...(document.querySelector('.dlg') ?? document).querySelectorAll('button')].filter((x) => !x.disabled && x.offsetHeight > 0); const el = all.find((x) => t(x) === ${JSON.stringify(words)}) ?? all.find((x) => t(x).startsWith(${JSON.stringify(words)})); if (!el) return null; if (!el.closest('.stage')) el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!at) throw new Error(`No button ${words}: ${await b.run('document.body.innerText')}`);
    return at;
  };
  const tap = async (words: string, after = 700) => {
    const { x, y } = await spot(words);
    await b.tap(x, y);
    await wait(after);
  };

  it('are one tap when the tablet is too slow to answer the first one in time', async () => {
    await open('21-list-live');
    await b.run(`window.clicks = 0; document.addEventListener('click', () => { window.clicks += 1; const to = performance.now() + 800; while (performance.now() < to); }); true`);
    const { x, y } = await spot('No');
    await Promise.all([b.tap(x, y), wait(150).then(() => b.tap(x, y))]);
    await wait(300);
    expect(await b.run('window.clicks')).toBe(1);
  }, 60_000);

  it('all count on the number keys of a phone, where the keys are small', async () => {
    await open('01g-scorer-frc-after', PHONE);
    await tap('Type the number', 900);
    // 4 is under 1, about 34 px away.
    const [one, two] = [await spot('1'), await spot('4')];
    await b.tap(one.x, one.y);
    await b.tap(two.x, two.y);
    await wait(100);
    expect(await b.run(`document.querySelector('.nump .show b').textContent`)).toBe('14');
  }, 60_000);

  it('count right after the HUB was switched', async () => {
    await open('01b-scorer-frc-hub-off');
    await tap('BLUE');
    await tap('SWITCH HUB', 900);
    const plus = await spot('+1');
    await tap('SWITCH', 100);
    for (let i = 0; i < 3; i += 1) await b.tap(plus.x, plus.y);
    await wait(100);
    expect(await b.run(`document.querySelector('.cnt .lead1').textContent`)).toBe('121');
  }, 60_000);

  it('are not lost for ever when the first one came too soon after a page opened', async () => {
    const d = await open('06-head-match');
    await b.run(`document.querySelector('.log .all').click()`);
    await wait(900);
    await tap('CLOSE', 200);
    const minor = await spot('MINOR');
    await b.tap(minor.x, minor.y);
    await wait(500);
    await b.tap(minor.x, minor.y);
    await wait(300);
    expect(d.posts.filter((p) => p.path === '/api/foul/add')).toHaveLength(1);
  }, 60_000);

  it('count on the fouls of the panel while the scorers of the running match disagree and agree again', async () => {
    const d = await open('20f-panel-running');
    const api = d.api!;
    const differ = { path: 's.red.teleopFuel', label: 'FUEL', settled: false, values: [{ stationId: 'red', value: 1 }, { stationId: 'blue', value: 2 }] };
    let on = false;
    d.api = (path, body) => {
      const a = api(path, body) as any;
      if (path.startsWith('/api/review') && body === null) Object.assign(a.body.view, { differences: on ? [differ] : [], flat: { ...a.body.view.flat, 's.red.teleopFuel': on ? 1 : 2 } });
      return a;
    };
    const taps = () => d.posts.filter((p) => p.path === '/api/review/adjust').length;
    for (let i = 1; i <= 4; i += 1) {
      on = !on;
      const seen = `document.body.innerText.includes('to settle') === ${on}`;
      for (let k = 0; k < 40 && !(await b.run(seen)); k += 1) await wait(50);
      expect(await b.run(seen)).toBe(true);
      await tap('One more', 0);
      await wait(700);
      expect(taps()).toBe(i);
    }
  }, 60_000);

  it('never answer a question of the panel that just came up, wherever the second one lands', async () => {
    for (const [ask, yes, path] of [
      ['Commit score', 'Yes, commit it', '/api/review/commit'],
      ['Send back to scorers', 'Yes, send it back', '/api/review/return'],
      ['25502', 'Disqualify 25502', '/api/review/disqualify'],
    ] as const) {
      const d = await open('20c-panel-commit');
      const sent = () => d.posts.filter((p) => p.path === path).length;
      if (ask === '25502') await tap('Disqualify a team');
      await tap(ask, 0);
      for (const second of [yes, 'Go back']) {
        await tap(second, 50);
        expect(sent(), `${second} after ${ask}`).toBe(0);
        expect(await b.run(`document.querySelector('.fs-confirm') !== null`), `${second} after ${ask}`).toBe(true);
      }
      await wait(900);
      await tap(yes, 200);
      expect(sent(), yes).toBe(1);
    }
  }, 60_000);

  it('stay in the number box while the tablet sends its HUB answer again', async () => {
    // This desk never says that it has the answer, as after a lost link.
    const d = await open('01b-scorer-frc-hub-off');
    await tap('BLUE');
    await tap('Type the number', 900);
    await tap('1', 0);
    const sent = () => d.posts.filter((p) => p.path === '/api/match/goal-first').length;
    const before = sent();
    for (let k = 0; k < 100 && sent() < before + 2; k += 1) await wait(100);
    expect(sent()).toBeGreaterThanOrEqual(before + 2);
    expect(await b.run(`document.querySelector('.nump .show b')?.textContent`)).toBe('1');
  }, 60_000);
});
