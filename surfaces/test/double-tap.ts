/**
 * No question on a tablet is answered by a double tap. This test knows no
 * page and no button by name: it opens every state of every tablet page,
 * finds every button that can be pressed there, and taps it twice on the same
 * spot. Only a button that counts (data-repeat) may act on the second tap. A
 * question that opened may have no answer where the finger still is, also
 * later, and a question that closed may have none behind it for a second. A
 * new confirm step is found the same way.
 *
 * Each page has a test file of its own (double-tap-*.test.ts), so they run side by side.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser, startDisplay, type Display } from './browser.js';
import { desk, PLAIN_SCENES, SCENES, type Desk, type Scene } from './tablets.js';

const browser = findBrowser();
const { OPENARENA_SHOTS: shots, OPENARENA_SCENE: only } = process.env;
const BIG = { width: 1180, height: 820 };
const PHONE = { width: 390, height: 780 };
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** What a button that counts may be called. Anything else marked as one is a mistake. */
const COUNTS = /^([+\u2212-]?\d+|One (less|more)\b.*|Take one off|Add one|Less|More|Last number away)$/;

interface Btn { sig: string; name: string; x: number; y: number; w: number; h: number; repeat: boolean }

const PAGE = `window.T = {
  root: () => [...document.querySelectorAll('.dlg, .fs-confirm, .sc-missing')].find((x) => x.offsetHeight > 0) ?? document,
  name: (el) => (el.getAttribute('aria-label') ?? el.textContent).replace(/\\s+/g, ' ').trim(),
  list: () => [...T.root().querySelectorAll('button')].filter((el) => !el.disabled && el.offsetHeight > 0 && !el.closest('.call-strip') && !el.matches('.stm')).map((el) => {
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit || !(hit === el || el.contains(hit))) return null;
    const page = document.querySelector('.stage main')?.className ?? document.body.className;
    const under = el.closest('section, .fs-held, .card, footer, header');
    const name = T.name(el);
    return { sig: [page, T.root().getAttribute?.('aria-label') ?? '', under?.className ?? '', name.replace(/\\d+/g, '#')].join('|'), name, x, y, w: r.width, h: r.height, el: () => el, repeat: 'repeat' in el.dataset };
  }).filter(Boolean),
  show: (sig, nth) => { const o = T.list().filter((x) => x.sig === sig)[nth]; if (!o) return null; const el = o.el(); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; },
  where: () => (document.querySelector('.stage main')?.className ?? document.body.className) + '|' + (T.root().getAttribute?.('aria-label') ?? T.root().className ?? ''),
  look: () => JSON.stringify([...document.querySelectorAll('button')].filter((el) => el.offsetHeight > 0 && !el.closest('.call-strip')).map((el) => [T.name(el), el.disabled, el.getAttribute('aria-pressed'), el.className])),
  at: (x, y) => { const el = document.elementFromPoint(x, y)?.closest('button'); return el && !el.disabled ? T.name(el) : null; },
};
T.clicks = 0;
T.taps = [];
window.addEventListener('pointerdown', (e) => T.taps.push(e.timeStamp), true);
// Runs after the guard: a press that was held back never gets here.
document.addEventListener('click', () => { T.clicks += 1; }); true`;

const like = (all: Scene[], re: RegExp) => all.filter((s) => re.test(s.name));
type Part = [string, Scene[], typeof BIG];
/** The parts of each test file, and the questions that have to be found there. */
const FILES = {
  scorer: {
    parts: [
      ['the FRC scorer', like(SCENES, /^01[a-f]?-/), BIG],
      ['the FRC scorer after it', like(SCENES, /^01[g-z]-/), BIG],
      ['the FTC scorer', like(SCENES, /^02/), BIG],
    ],
    asks: ['DONE1 TO CHECK', 'SWITCH HUB...'],
  },
  referee: {
    parts: [
      ['the referee in a match', like(SCENES, /^0[34].*-referee-/), BIG],
      ['the referee in other matches', like(SCENES, /^1[012].*-referee-/), BIG],
      ['the referee after it', like(SCENES, /^05/), BIG],
    ],
    asks: [],
  },
  head: {
    parts: [
      ['the head referee in a match', like(SCENES, /^06.*-head-/), BIG],
      ['the head referee in a match that stopped', like(SCENES, /^1[01].*-head-/), BIG],
      ['the head referee with other teams', like(SCENES, /^12.*-head-/), BIG],
    ],
    asks: ['REPLAY...'],
  },
  review: {
    parts: [
      ['the head referee in the review', like(SCENES, /^07[a-f]?-/), BIG],
      ['the head referee with other reviews', like(SCENES, /^07[g-z]\d?-/), BIG],
      ['the head referee who gives a card', like(SCENES, /^08[abeh]?-/), BIG],
      ['the head referee with cards', like(SCENES, /^(08[cdfgij]|09.?)-/), BIG],
    ],
    asks: ['GO WITHOUT', 'TAKE BACK'],
  },
  panel: {
    parts: [
      ['the panel without a crew', like(PLAIN_SCENES, /^20/), BIG],
      ['the list scorer and the pages before a match', like(PLAIN_SCENES, /^2[123]/), BIG],
      ['the panel on a phone', like(PLAIN_SCENES, /^20/), PHONE],
      ['the list scorer on a phone', like(PLAIN_SCENES, /^21/), PHONE],
    ],
    asks: ['Commit score', 'Send back to scorers', '25502', 'Send final', 'Discard', 'START'],
  },
} satisfies Record<string, { parts: Part[]; asks: string[] }>;

/** The tests of one page. */
export const doubleTaps = (file: keyof typeof FILES) => describe.skipIf(!browser)('a double tap on a tablet', () => {
  const { parts, asks }: { parts: Part[]; asks: string[] } = FILES[file];
  let b: Display;
  let opened = false;
  /** Every kind of button pressed so far, by its screen, and those that opened something else. */
  const done = new Set<string>();
  const questions = new Set<string>();
  /** Whether a button of a box sends something at once. */
  const sends = new Map<string, boolean>();
  let ran = 0;
  beforeAll(async () => {
    b = await startDisplay(browser!);
    if (shots) mkdirSync(shots, { recursive: true });
  }, 60_000);
  afterAll(() => b?.close(), 60_000);

  /** Opens a state and presses its way there. */
  const open = async (s: Scene, size: typeof BIG): Promise<Desk> => {
    const setup = s.make();
    const d = desk(setup);
    if (opened) await b.run('localStorage.clear()');
    opened = true;
    // A tablet that never picked its station sends nothing.
    await b.open(d, size, s.query ?? (s.page === 'score' && setup.station ? `&station=${setup.station.stationId}` : ''), s.page);
    await b.run(PAGE);
    await wait(250);
    if (s.down) {
      d.down = true;
      await wait(1300);
    }
    for (const w of s.tap ?? []) {
      await b.run(`(() => { const all = [...T.root().querySelectorAll('button')].filter((x) => !x.disabled); const w = ${JSON.stringify(w)}; (all.find((x) => T.name(x) === w) ?? all.find((x) => x.textContent.includes(w)) ?? (() => { throw new Error('No button ' + w + ' in ' + all.map(T.name)); })()).click(); })()`);
      // A refused entry goes out 800 ms after the tap.
      await wait(s.name.includes('refused') ? 1100 : 650);
    }
    return d;
  };
  const doubles = async (scenes: Scene[], size = BIG) => {
    const wrong: string[] = [];
    for (const s of scenes.filter((x) => !only || x.name.startsWith(only))) {
      let d = await open(s, size);
      if (shots) writeFileSync(join(shots, `${s.name}-${size.width}.png`), await b.screenshot());
      const found = await b.run<Btn[]>('T.list()');
      let fresh = true;
      for (const [i, one] of found.entries()) {
        if (one.repeat && !COUNTS.test(one.name)) wrong.push(`${s.name}: "${one.name}" is no counter, but acts on a double tap`);
        // Two buttons with one name in one place are one kind, but a list may move up: both the first and the second row count.
        const nth = found.slice(0, i).filter((x) => x.sig === one.sig).length;
        const sig = `${size.width}|${one.sig}|${Math.min(nth, 1)}`;
        if (done.has(sig) || one.repeat) continue;
        done.add(sig);
        if (!fresh) d = await open(s, size);
        fresh = false;
        // Scrolled into view once more: the list above scrolled every button in turn.
        const again = () => b.run<{ x: number; y: number } | null>(`T.show(${JSON.stringify(one.sig)}, ${nth})`);
        let spot = await again();
        for (let k = 0; !spot && k < 10; k += 1) {
          await wait(150);
          spot = await again();
        }
        // Such as "3 MORE", which goes once the last row was seen.
        if (!spot) {
          done.delete(sig);
          continue;
        }
        const { x, y } = spot;
        const rooted = await b.run<boolean>('T.root() !== document');
        // The scorer sends its HUB answer again by itself until this desk has it, which is never: the same answer once more is no press.
        const posts = () => {
          const hubs = d.posts.filter((p) => p.path === '/api/match/goal-first');
          return d.posts.length - hubs.filter((p, i) => p.body.first === hubs[i - 1]?.body.first).length;
        };
        let was = '';
        let once = '';
        let before = 0;
        let sent = 0;
        for (let k = 0; ; k += 1) {
          was = await b.run<string>('T.look()');
          const heard = await b.run<number>('T.clicks');
          before = posts();
          await b.tap(x, y);
          await wait(250);
          sent = posts();
          const then = await b.run<{ look: string; clicks: number; next: string | null }>(`({ look: T.look(), clicks: T.clicks, next: T.at(${x}, ${y}) })`);
          once = then.look;
          await b.tap(x, y);
          await wait(250);
          const now = await b.run<{ look: string; clicks: number; gap: number }>('({ look: T.look(), clicks: T.clicks, gap: T.taps.at(-1) - T.taps.at(-2) })');
          // A busy computer was too slow for a double tap, or the page was too new for the first one: once more.
          if ((now.gap >= 590 || then.clicks === heard) && k < 5) {
            d = await open(s, size);
            await again();
            await wait(500 * k);
            continue;
          }
          if (now.gap >= 590) throw new Error(`${s.name}: this computer is too slow for a double tap on "${one.name}"`);
          // A change without a press, or with no button there, is the desk's answer to the first tap.
          if (then.next !== null && now.clicks > then.clicks && (posts() !== sent || now.look !== once)) wrong.push(`${s.name}: a double tap on "${one.name}" also pressed "${then.next}"`);
          break;
        }
        // The desk may answer the first tap with a question of its own.
        if (once === was || (sent !== before && (rooted || !(await b.run<boolean>('T.root() !== document'))))) continue;
        const words = (t: string) => t.replace(/[\d.]+/g, '').trim().toLowerCase();
        if (await b.run<boolean>('T.root() !== document')) for (const o of await b.run<Btn[]>('T.list()')) if (!rooted && words(o.name) === words(one.name)) wrong.push(`${s.name}: the answer "${o.name}" says the same as "${one.name}", which asked`);
        // A question or another page opened, and nothing is sent yet: what lies under the old button now may not send either.
        questions.add(one.name);
        await wait(700);
        const under = await b.run<Array<{ name: string; x: number; y: number }>>(`(() => { const out = []; for (const i of [0.5, 0.02, 0.98, 0.25, 0.75]) for (const j of [0.5, 0.05, 0.95]) { const p = { x: ${x - one.w / 2} + i * ${one.w}, y: ${y - one.h / 2} + j * ${one.h} }; const name = T.at(p.x, p.y); if (name && !out.some((o) => o.name === name)) out.push({ name, ...p }); } return out; })()`);
        const where = await b.run<string>('T.where()');
        let moved = false;
        // A question closed: for a second nothing is sent from where it lay. After that a tap there is meant. Counts are not held back, and go out by themselves a moment later.
        const decided = () => posts() - d.posts.filter((p) => p.path === '/api/score/entry' && !p.body.final).length;
        const closes = rooted && !(await b.run<boolean>('T.root() !== document'));
        for (const u of under) {
          for (let k = 0; closes; k += 1) {
            d = await open(s, size);
            await again();
            await b.tap(x, y);
            await wait(620);
            const at = decided();
            await b.tap(u.x, u.y);
            const gap = await b.run<number>('T.taps.at(-1) - T.taps.at(-2)');
            fresh = false;
            if (gap < 600 || gap >= 980) {
              if (k < 5) continue;
              throw new Error(`${s.name}: this computer is too slow for a late tap after "${one.name}"`);
            }
            await wait(250);
            if (decided() > at) wrong.push(`${s.name}: "${u.name}" answers right after "${one.name}"`);
            break;
          }
          if (closes) continue;
          // Pressed in this box before: it sends or it does not, wherever it lies.
          const kind = `${where}|${u.name.replace(/\d+/g, '#')}`;
          if (sends.get(kind) === false) continue;
          if (moved) {
            d = await open(s, size);
            await again();
            await b.tap(x, y);
            await wait(1100);
          }
          const at = posts();
          moved = true;
          await b.tap(u.x, u.y);
          await wait(250);
          sends.set(kind, posts() > at);
          if (posts() > at) wrong.push(`${s.name}: "${u.name}" answers where "${one.name}" was`);
        }
      }
    }
    return wrong;
  };

  it('opens every state there is', () => {
    const opened = Object.values(FILES).flatMap((f) => (f.parts as Part[]).flatMap(([, scenes]) => scenes));
    expect([...SCENES, ...PLAIN_SCENES].filter((s) => !opened.includes(s)).map((s) => s.name)).toEqual([]);
  });
  for (const [name, scenes, size] of parts) {
    it(`acts once on ${name}`, async () => {
      expect(await doubles(scenes, size)).toEqual([]);
      if (process.env.ZZ) console.log([...questions].join(' ; '));
      ran += 1;
    }, 600_000);
  }
  it('found the questions it looks for', () => {
    if (only || ran < parts.length) return;
    const found = [...questions];
    expect(asks.filter((q) => !found.some((x) => x.replace(/\d/g, '#') === q.replace(/\d/g, '#') || x.startsWith(q))), found.join(' ; ')).toEqual([]);
  });
});
