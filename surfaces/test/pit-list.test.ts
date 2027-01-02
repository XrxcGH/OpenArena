/**
 * The pit list on the pit display, in a real browser: every page of it can be
 * read in full, large enough for people walking past, in turn with the rankings.
 * Set LAYOUT_SHOTS to a folder to keep a picture of each. Skipped only where
 * no Chrome or Edge is installed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PublicState } from '../shared/model.js';
import { findBrowser, startDisplay, type Display, type Shown } from './browser.js';
import { record, stateWith } from './fixtures.js';
import { textProblems } from './text-fit.js';

const HD = { width: 1920, height: 1080 };
const TV = { width: 1280, height: 720 };
const TALL = { width: 1080, height: 1920 };
const TABLET = { width: 768, height: 1024 };
const LONG_AREA = 'Main gymnasium, beside the north entrance';
const NAMES = ['Gearheads', 'The Mechanical Marmalade Collective of Northern California'];

interface World {
  teams: number;
  areas?: string[];
  /** Teams at the end of the list with no pit. */
  without?: number;
  /** Nothing scheduled and nothing ranked yet. */
  early?: boolean;
  each?: number;
  off?: boolean;
}

function world({ teams: n, areas = ['Gym'], without = 0, early = false, each = 2, off = false }: World): Shown {
  const teams = Array.from({ length: n }, (_, i) => String(99900 + i));
  const side = (from: number) => Array.from({ length: each }, (_, i) => teams[(from + i) % n]!);
  const records = early ? [] : Array.from({ length: 14 }, (_, i) => record(i + 100, i ? 'scheduled' : 'loaded', side(i * 2 * each), side(i * 2 * each + each)));
  const placed = teams.slice(0, n - without);
  const state: PublicState = stateWith(records, {
    teams: Object.fromEntries(teams.map((t, i) => [t, NAMES[i % 2]!])),
    event: { name: 'Demo Regional', fields: [{ fieldId: '1', label: 'Field 1' }] },
    rankings: { standings: early ? null : { asOfMatch: null, official: true, rows: teams.map((team, i) => ({ rank: i + 1, team, matchesCounted: 12, wins: 10, losses: 11, ties: 1, rankingScore: 12.34 })) } },
    ...(off ? {} : { pits: { byTeam: Object.fromEntries(placed.map((t, i) => [t, { area: areas[i % areas.length]!, pit: i === 0 ? 'AA10048' : `W${i + 10}` }])) } }),
  });
  return { state, season: { pack: null, profile: { programId: 'x', displayName: 'Demo', sides: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }] } } };
}

const browser = findBrowser();
let page: Display;

/** What the screen shows now: the pit list or the rankings. */
const look = () =>
  page.run<{ title: string; list: boolean; teams: string[]; type: number; missing: boolean }>(`(() => {
    const seen = (el) => el.checkVisibility();
    const list = seen(document.getElementById('list-view'));
    const cells = [...document.querySelectorAll('#list p')].filter(() => list);
    return {
      title: document.getElementById('title').textContent + ' ' + document.getElementById('round').textContent + ' ' + (document.querySelector('#ranks .foot span:last-child')?.textContent ?? ''),
      list,
      teams: cells.map((el) => el.querySelector('b').textContent),
      type: Math.min(...cells.map((el) => parseFloat(getComputedStyle(el.querySelector('b')).fontSize))),
      missing: seen(document.getElementById('missing')),
    };
  })()`);

/** Moves the page's time past one turn, and waits until the tick has drawn. Both clocks move: a wall clock that moves alone was set, and the page asks the core for the time again. */
const turn = () => page.run(`new Promise((done) => { const now = Date.now; const steady = performance.now.bind(performance); Date.now = () => now() + 14000; performance.now = () => steady() + 14000; setTimeout(done, 600); })`);

async function check(name: string): Promise<string[]> {
  const out: string[] = [];
  for (const theme of ['iris', 'graphite']) {
    await page.run(`document.documentElement.setAttribute('data-event-theme', '${theme}')`);
    const dir = process.env.LAYOUT_SHOTS;
    if (dir) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `pit-list-${name}-${theme}.png`), await page.screenshot());
    }
    out.push(...(await textProblems(page)).map((p) => `${name} ${theme}: ${p}`));
  }
  return out;
}

const CASES: Record<string, World> = {
  '4 teams': { teams: 4 },
  '24 teams': { teams: 24, without: 3 },
  '24 teams, three a side': { teams: 24, each: 3 },
  '24 teams, three areas': { teams: 24, areas: ['Room 1', 'Room 2', LONG_AREA] },
  '60 teams, two areas': { teams: 60, areas: [LONG_AREA, 'Hall 2'] },
  '70 teams': { teams: 70, without: 1 },
  'loading in, 4 teams': { teams: 4, early: true },
  'loading in, 36 teams': { teams: 36, without: 2, early: true },
  'loading in, 70 teams, two areas': { teams: 70, areas: [LONG_AREA, 'Hall 2'], early: true },
};

describe.skipIf(!browser)('the pit list on the pit display', () => {
  beforeAll(async () => {
    page = await startDisplay(browser!);
  }, 60_000);
  afterAll(async () => {
    await page?.close();
  }, 60_000);

  for (const [name, w] of Object.entries(CASES)) {
    it(`shows every team once and in full: ${name}`, { timeout: 120_000 }, async () => {
      const found: string[] = [];
      for (const size of [HD, TV, TALL, TABLET]) {
        await page.open(world(w), size, '', 'pit');
        const teams: string[] = [];
        for (let i = 0; i < Math.ceil(w.teams / 8) + 8; i += 1) {
          const now = await look();
          const name2 = `${name}, ${size.width}, ${now.title} ${i}`.replace(/[^\w]+/g, '-');
          if (now.list && !now.teams.some((t) => teams.includes(t))) {
            teams.push(...now.teams);
            expect(now.missing).toBe(Boolean(w.without));
            expect(now.type / Math.min(size.width / 1920, size.height / 1080)).toBeGreaterThanOrEqual(41.9);
            found.push(...(await check(name2)));
          } else if (i === 0) found.push(...(await check(name2)));
          if (teams.length === w.teams - (w.without ?? 0)) break;
          await turn();
        }
        expect(teams.sort()).toEqual(Array.from({ length: w.teams - (w.without ?? 0) }, (_, i) => String(99900 + i)));
      }
      expect(found).toEqual([]);
    });
  }

  it('keeps the list up and turning while the link is lost', { timeout: 60_000 }, async () => {
    await page.open(world({ teams: 60, early: true, without: 1 }), HD, '', 'pit');
    await page.drop();
    const first = await look();
    expect(await check('link-lost')).toEqual([]);
    await turn();
    const second = await look();
    expect(second.teams.length).toBeGreaterThan(0);
    expect(second.teams).not.toEqual(first.teams);
  });

  it('has one edge for the pits of a column, whatever the length of a label', { timeout: 60_000 }, async () => {
    for (const teams of [10, 24, 48]) for (const size of [HD, TALL]) {
      await page.open(world({ teams, early: true }), size, '', 'pit');
      const edges = `[...document.querySelectorAll('#list > div:has(p)')].map((col) => new Set([...col.querySelectorAll('p')].flatMap((p) => [p.getBoundingClientRect(), p.querySelector('strong').getBoundingClientRect()]).map((b) => Math.round(b.left * 2) + ' ' + Math.round(b.right * 2))).size)`;
      // The row and its pit: two pairs of edges in every column that has teams.
      expect(new Set(await page.run<number[]>(edges)), `${teams} teams, ${size.width}`).toEqual(new Set([2]));
      expect(new Set(await page.run<number[]>("[...document.querySelectorAll('#list > div:has(p)')].map((c) => Math.round(c.querySelector('p').getBoundingClientRect().width - c.getBoundingClientRect().width))"))).toEqual(new Set([0]));
    }
  });

  it('keeps a short pit label large beside a long one', { timeout: 60_000 }, async () => {
    await page.open(world({ teams: 70, areas: ['Hall 1'], early: true }), HD, '', 'pit');
    const sizes = await page.run<Array<[string, number]>>(`(() => { const col = [...document.querySelectorAll('#list > div')].find((c) => c.textContent.includes('AA10048')); return [...col.querySelectorAll('strong')].map((s) => [s.textContent, parseFloat(getComputedStyle(s).fontSize)]); })()`);
    const size = (long: boolean) => sizes.filter(([t]) => t.length > 3 === long).map(([, px]) => px);
    expect(size(true).length).toBeGreaterThan(0);
    expect(Math.min(...size(false))).toBeGreaterThan(Math.max(...size(true)) * 1.5);
  });

  it('keeps a long right to left name inside its row, beside the team number', { timeout: 60_000 }, async () => {
    const shown = world({ teams: 10, early: true });
    const names = Object.fromEntries(Object.entries((shown.state as PublicState).teams!).map(([t, n], i) => [t, i % 2 ? n : '\u05d4\u05e8\u05d5\u05d1\u05d5\u05d8\u05d9\u05dd '.repeat(12).trim()]));
    await page.open({ ...shown, state: { ...(shown.state as PublicState), teams: names } }, HD, '', 'pit');
    expect(await check('rtl')).toEqual([]);
    expect(await page.run("[...document.querySelectorAll('#list p')].every((p) => p.scrollWidth <= p.clientWidth + 1)")).toBe(true);
  });

  it('never turns to the list while it is off', { timeout: 60_000 }, async () => {
    await page.open(world({ teams: 16, off: true }), HD, '', 'pit');
    const titles: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const now = await look();
      expect(now.list).toBe(false);
      titles.push(now.title.trim());
      await turn();
    }
    expect(titles).toEqual(['PIT  1 OF 2', 'PIT  2 OF 2', 'PIT  1 OF 2']);
  });
});
