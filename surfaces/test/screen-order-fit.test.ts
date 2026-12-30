/**
 * The pages of the screen order in a real browser: the clock of a break, WILL BE
 * PLAYED AGAIN, a covered result, and a delay card beside each of them, for FRC and
 * FTC. Every line can be read, and nothing covers another part. Set
 * LAYOUT_SHOTS to a folder to keep a picture of each. Skipped only where no
 * Chrome or Edge is installed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publicSeason } from '../../apps/core/src/season.js';
import type { MatchRecord, PublicState } from '../shared/model.js';
import { findBrowser, startDisplay, type Display, type Page } from './browser.js';
import { stateWith } from './fixtures.js';
import { textProblems } from './text-fit.js';

const MIN = 60_000;
const SIZES = [{ width: 1920, height: 1080 }, { width: 1366, height: 768 }];
const readPack = (id: string) => JSON.parse(readFileSync(new URL(`../../packages/schemas/data/packs/${id}.json`, import.meta.url), 'utf8'));
const team = (i: number) => String(25501 + i);

type Times = NonNullable<PublicState['screens']>;

/** The pages, each with a word that proves it is the one on the screen. Made when it is asked, so times are fresh. */
function pages(each: number): Record<string, () => { state: PublicState; has: RegExp }> {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const rec = (n: number, state: string, fieldId = '1', extra: Partial<MatchRecord> = {}): MatchRecord => ({
    match: { matchKey: `q${n}`, level: 'qualification', number: n, fieldId, scheduledStart: iso(now + (n - 24) * 7 * MIN), sides: ['red', 'blue'].map((id, s) => ({ id, teams: Array.from({ length: each }, (_, i) => team(((n % 5) * 2 + s) * each + i)) })) },
    state, isReplay: false, period: null, startedAt: null, ...extra,
  });
  const score = (n: number, red: number, blue: number) => ({ [`q${n}`]: { matchKey: `q${n}`, official: true, source: 'openarena', sides: [{ id: 'red', teams: [], score: red }, { id: 'blue', teams: [], score: blue }], result: { winner: red > blue ? 'red' : 'blue', tie: false } } });
  const make = (records: MatchRecord[], screens: Partial<Times> = {}, patch: Partial<PublicState> = {}) =>
    stateWith(records, {
      event: { name: 'Fern Hollow Scrimmage', fields: [{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'Field 2' }] },
      results: { ...score(13, 173, 93), ...score(14, 1088, 1102) },
      screens: { resultSec: 30, leadSec: null, results: [], again: [], ...screens },
      ...patch,
    });
  const delay = (extra = {}) => ({ alerts: { emergency: null, statusCard: { kind: 'technicalDelay', message: '', returnAt: iso(now + 42 * MIN), ...extra } } });
  const long = delay({ message: 'Please stay in your seats. The field crew is fixing the net and will be done soon' });
  const lunch = { break: { kind: 'lunch', title: 'Lunch', from: now - 28 * MIN, to: now + 32 * MIN } };
  const posted = [rec(13, 'posted', '1', { postedAt: iso(now - 4000), postedSeq: 1 }), rec(14, 'posted', '2', { postedAt: iso(now - 2000), postedSeq: 2 })];
  const full = (n: number) => ({ matchKey: `q${n}`, from: now - 4000 + n, until: now + 60_000 });
  const live = rec(15, 'running', '2', { startedAt: iso(now - 40_000) });
  const liveScore = { live: { q15: [{ id: 'red', score: 87 }, { id: 'blue', score: 64 }] } };
  const next = rec(25, 'scheduled');
  const loaded = rec(25, 'loaded');
  const selection = { playoffs: { screen: { phase: 'pick', size: each === 2 ? 3 : 4, count: 8, down: [true, false, true], round: 1, now: 5, none: false, left: 26, alliances: [1, 2, 3, 4, 5, 6, 7, 8].map((a) => [team(a)]), wait: [], moved: {}, heirs: [team(9)], caps: [], list: Array.from({ length: 26 }, (_, i) => ({ team: team(i + 9), rank: i + 9, st: '' })), clock: { mode: 'pause', leftMs: 43_000, ofMs: 45_000, at: iso(now) }, invited: null, pickSec: 45, warnSec: 10, sound: false, backups: true, rollCall: null }, bracket: null, byMatch: {} } as never };
  return {
    'break clock': () => ({ state: make([next], lunch), has: /LUNCH[^]*3[12]:\d\d[^]*MATCHES START AT[^]*NEXT[^]*Q25/ }),
    'break clock, nothing next': () => ({ state: make([], { break: { ...lunch.break, to: now + 75 * MIN } }), has: /1:1[45]:\d\d[^]*LUNCH ENDS AT/ }),
    'break clock, delay': () => ({ state: make([next], lunch, delay()), has: /LUNCH ENDS AT[^]*TECHNICAL DELAY\s*\u00b7\s*BACK AT/ }),
    'played again': () => ({ state: make([rec(15, 'replayPending')], { again: [{ matchKey: 'q15', until: now + MIN }] }), has: /Q15[^]*WILL BE PLAYED AGAIN/ }),
    'live, result of the other field': () => ({ state: make([posted[0]!, live], { results: [full(13)] }, liveScore), has: /FIELD 1[^]*Q13[^]*RESULT[^]*173/ }),
    'live, result and delay': () => ({ state: make([posted[0]!, live], { results: [full(13)] }, { ...liveScore, ...long }), has: /Q13[^]*TECHNICAL DELAY/ }),
    'stopped, result of the other field': () => ({ state: make([posted[0]!, { ...live, state: 'aborted', stopped: { at: iso(now - 1000) } }], { results: [full(13)] }, liveScore), has: /Q13/ }),
    'two results': () => ({ state: make(posted, { results: [full(14), full(13)] }), has: /1102[^]*Q13[^]*RESULT/ }),
    'loaded, delay': () => ({ state: make([{ ...loaded, match: { ...loaded.match, scheduledStart: iso(now + MIN) } }], {}, delay({ returnAt: iso(now + MIN) })), has: /TECHNICAL DELAY/ }),
    'delay card with a field': () => ({ state: make([next], {}, delay({ fieldId: '1' })), has: /FIELD 1[^]*TECHNICAL DELAY[^]*NEXT/i }),
    'emergency, storm': () => ({ state: make([next], {}, { alerts: { emergency: { kind: 'shelter', message: 'East hallway', place: 'East hallway' }, statusCard: null } } as never), has: /GO TO[^]*SHELTER\s*East hallway/i }),
    'selection, delay': () => ({ state: make([], {}, { ...selection, ...long }), has: /TECHNICAL DELAY/ }),
  };
}

const browser = findBrowser();

describe.skipIf(!browser)('the pages of the screen order', () => {
  let page: Display;
  beforeAll(async () => {
    page = await startDisplay(browser!);
  }, 60_000);
  afterAll(() => page?.close(), 120_000);

  for (const [program, each, id] of [['frc', 3, 'frc-2026-rebuilt'], ['ftc', 2, 'ftc-2026-27-biobuzz']] as const) {
    it(`can be read, ${program}`, { timeout: 240_000 }, async () => {
      const pack = readPack(id);
      const season = publicSeason(pack.programId, id, [pack]);
      const found: string[] = [];
      for (const name of Object.keys(pages(each))) {
        const { state, has } = pages(each)[name]!();
        await page.open({ state, season }, SIZES[0]!);
        for (const size of SIZES) {
          await page.resize(size);
          await page.run('new Promise((done) => setTimeout(done, 300))');
          expect(await page.run('document.body.innerText'), name).toMatch(has);
          const dir = process.env.LAYOUT_SHOTS;
          if (dir) {
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, `${program}-${name.replace(/[^a-z0-9]+/g, '-')}-${size.width}.png`), await page.screenshot());
          }
          // The selection page is one drawing scaled to the screen; its letters are measured at its own size.
          if (name.startsWith('selection') && size !== SIZES[0]) continue;
          found.push(...(await textProblems(page)).map((p) => `${name}, ${size.width}: ${p}`));
        }
      }
      expect(found).toEqual([]);
    });
  }

  for (const [program, each, id] of [['frc', 3, 'frc-2026-rebuilt'], ['ftc', 2, 'ftc-2026-27-biobuzz']] as const) {
    it(`makes room for the band of a lost link, and says a time where no score shows, ${program}`, { timeout: 120_000 }, async () => {
      const pack = readPack(id);
      const season = publicSeason(pack.programId, id, [pack]);
      const now = Date.now();
      const coming = (n: number, state: string): MatchRecord => ({ match: { matchKey: `q${n}`, level: 'qualification', number: n, fieldId: '1', scheduledStart: new Date(now + (n - 24) * 7 * MIN).toISOString(), sides: ['red', 'blue'].map((side, s) => ({ id: side, teams: Array.from({ length: each }, (_, i) => team(((n % 5) * 2 + s) * each + i)) })) }, state, isReplay: false, period: null, startedAt: null });
      const loaded = [coming(25, 'loaded'), coming(26, 'scheduled'), coming(27, 'scheduled')];
      const shown: Array<[string, Page, PublicState, RegExp]> = [
        ['opening', 'display', stateWith([]), /OpenArena by/],
        ['loaded', 'display', stateWith(loaded), /Q26[^]*Q27/],
        ['delay', 'display', pages(each)['delay card with a field']!().state, /TECHNICAL DELAY[^]*NEXT/],
        ['break', 'display', pages(each)['break clock']!().state, /NEXT[^]*Q25/],
        ['selection', 'display', pages(each)['selection, delay']!().state, /TECHNICAL DELAY/],
        ['timer', 'timer', stateWith(loaded), /READY/],
      ];
      const found: string[] = [];
      for (const [name, on, state, has] of shown) {
        await page.open({ state, season }, SIZES[0]!, '', on);
        await page.drop();
        for (const size of SIZES) {
          await page.resize(size);
          await page.run('new Promise((done) => setTimeout(done, 300))');
          const text = await page.run<string>('document.body.innerText');
          expect(text, name).toMatch(has);
          expect(text, name).toMatch(/LAST UPDATED \d+:\d\d/);
          // Nothing with words reaches under the band.
          found.push(...(await page.run<string[]>(`(() => { const top = document.getElementById('reconnect').getBoundingClientRect().top; return [...document.querySelectorAll('.brd *, .as *')].filter((e) => e.checkVisibility({ checkOpacity: true }) && !e.children.length && e.textContent.trim() && e.getBoundingClientRect().bottom > top + 1).map((e) => e.textContent); })()`)).map((t) => `${name}, ${size.width}: ${t} is under the band`));
          if (name !== 'selection' || size === SIZES[0]) found.push(...(await textProblems(page)).map((p) => `${name}, ${size.width}: ${p}`));
        }
      }
      expect(found).toEqual([]);
    });
  }

  it('keeps three numbers of five digits on one line in a delay, as large as on the pit page without one', { timeout: 60_000 }, async () => {
    const pack = readPack('frc-2026-rebuilt');
    const season = publicSeason(pack.programId, 'frc-2026-rebuilt', [pack]);
    const now = Date.now();
    const rows = Array.from({ length: 12 }, (_, i) => ({ rank: i + 1, team: team(i), matchesCounted: 6, wins: 4, losses: 1, ties: 1, rankingScore: 3.2 }));
    const at = (from: number, alerts: object) => stateWith(Array.from({ length: 5 }, (_, n) => ({ match: { matchKey: `q${104 + n}`, level: 'qualification', number: 104 + n, fieldId: '1', scheduledStart: new Date(from + n * 7 * MIN).toISOString(), sides: ['red', 'blue'].map((id, s) => ({ id, teams: [0, 1, 2].map((i) => String(28888 + n * 6 + s * 3 + i)) })) }, state: 'scheduled', isReplay: false, period: null, startedAt: null })), { rankings: { standings: { asOfMatch: null, official: true, rows } }, ...alerts } as never);
    const look = () => page.run<{ sizes: string[]; lines: number[]; gap: number }>(`(() => {
      const all = [...document.querySelectorAll('.sch .sd .tts')].map((e) => [...e.children].map((c) => c.getBoundingClientRect()));
      return { sizes: [...new Set([...document.querySelectorAll('.sch .sd .tts')].map((e) => getComputedStyle(e).fontSize))], lines: all.map((r) => new Set(r.map((b) => Math.round(b.top))).size), gap: Math.min(...all.flatMap((r) => [r[1].left - r[0].right, r[2].left - r[1].right])) / innerWidth * 1920 };
    })()`);
    const plain = [];
    await page.open({ state: at(now + 10 * MIN, {}), season }, SIZES[0]!, '', 'pit');
    for (const size of SIZES) {
      await page.resize(size);
      plain.push((await look()).sizes);
    }
    await page.open({ state: at(now - 40 * MIN, { alerts: { emergency: null, statusCard: { kind: 'technicalDelay', message: '', returnAt: new Date(now + 42 * MIN).toISOString() } } }), season }, SIZES[0]!, '', 'pit');
    for (const [i, size] of SIZES.entries()) {
      await page.resize(size);
      expect(await page.run('document.body.innerText')).toMatch(/ABOUT[^]*GIVEN/);
      const { sizes, lines, gap } = await look();
      expect(sizes).toEqual(plain[i]);
      expect(lines).toEqual(Array(10).fill(1));
      // Closer than this they read as one long number.
      expect(gap).toBeGreaterThan(13);
      expect(await textProblems(page)).toEqual([]);
    }
  });

  it('keeps long words under the clock as far from the slanted ends as SHIFT 1, with the seconds larger than the words', { timeout: 60_000 }, async () => {
    const pack = readPack('ftc-2026-27-biobuzz');
    await page.open({ state: stateWith([]), season: publicSeason(pack.programId, 'ftc-2026-27-biobuzz', [pack]) }, SIZES[0]!);
    // The space between the words and the white of the plate, at the foot of the letters, for each size of plate and each word.
    const plates = await page.run<Array<Array<[number, number, number]>>>(`import('/s/shared/board.js').then(({ renderPlate }) => [{ w: 490, h: 300, p: 36 }, { w: 580, h: 370, p: 40 }].map((o) => [['SHIFT 1', ':12'], ['FLOWERS IN', '1:12'], ['FLOWERS IN', ':12'], ['TELEOP IN', ':05']].map(([per, sec]) => {
      const el = document.createElement('div');
      document.getElementById('big').append(el);
      renderPlate(el, { clock: '1:22', icon: 'tele', per, sec, dark: false, dead: false }, o);
      const words = [...el.querySelector('.per').children].map((c) => c.getBoundingClientRect());
      const sizes = [...el.querySelector('.per').children].map((c) => parseFloat(getComputedStyle(c).fontSize));
      const box = el.getBoundingClientRect();
      el.remove();
      const edge = 0.028 * box.height;
      const half = box.height / 2 - edge;
      const low = Math.max(...words.map((r) => r.bottom)) - box.top - box.height / 2;
      return [words[0].left - box.left - edge - (low / half) * 0.288 * box.height, ...sizes];
    })))`);
    for (const [[side, words, seconds], ...long] of plates as Array<[[number, number, number], ...Array<[number, number, number]>]>) {
      expect(seconds).toBe(words);
      for (const [s, w, sec] of long) {
        expect(s).toBeGreaterThan(side - 2);
        expect(w).toBeGreaterThanOrEqual(words * 0.66);
        expect(sec).toBeGreaterThan(w * 1.15);
      }
      // Under a minute the seconds are nearly as large as beside SHIFT 1.
      for (const [, , sec] of long.slice(1)) expect(sec).toBeGreaterThan(seconds * 0.9);
    }
  });
});
