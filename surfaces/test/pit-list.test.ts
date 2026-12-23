/**
 * The pit list on the pit display, in a real browser: every page of it can be
 * read in full, large enough for 5 m, beside a schedule that stays as it was.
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

/** What the left part shows now. */
const look = () =>
  page.run<{ title: string; note: string; teams: string[]; schedule: string; type: number; missing: boolean }>(`(() => {
    const seen = (el) => el.checkVisibility();
    const table = document.getElementById('pit-table');
    const cells = [...table.querySelectorAll('td.m:not(.pit-no)')].filter((el) => seen(el) && el.textContent);
    return {
      title: document.getElementById('rank-title').textContent,
      note: document.getElementById('rank-note').textContent,
      teams: cells.map((el) => el.textContent),
      schedule: seen(document.getElementById('sched-table')) ? document.getElementById('sched-table').textContent : '',
      type: Math.min(...[...table.querySelectorAll('td.m')].map((el) => parseFloat(getComputedStyle(el).fontSize))),
      missing: seen(document.getElementById('pit-missing')),
    };
  })()`);

/** Moves the page's clock past one turn, and waits until the tick has drawn. */
const turn = () => page.run(`new Promise((done) => { const now = Date.now; Date.now = () => now() + 14000; setTimeout(done, 600); })`);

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
  // Nothing hangs out of the two parts, where the page would cut it.
  const low = await page.run<number>("(() => { const cols = document.querySelector('.pit-cols'); return cols.scrollHeight - cols.clientHeight; })()");
  if (low > 1) out.push(`${name}: ${low} px too tall`);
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
        const schedule = (await look()).schedule;
        expect(schedule !== '').toBe(!w.early);
        const turns = (w.early ? 0 : Math.ceil(w.teams / 12)) + 8;
        for (let i = 0; i < turns; i += 1) {
          const now = await look();
          expect(now.schedule).toBe(schedule);
          if (now.title.startsWith('Pits') && !now.teams.some((t) => teams.includes(t))) {
            teams.push(...now.teams);
            expect(now.missing).toBe(Boolean(w.without));
            expect(now.type / Math.min(size.width / 1920, size.height / 1080)).toBeGreaterThanOrEqual(size.width > size.height ? 47.9 : 76.9);
            found.push(...(await check(`${name}, ${size.width}, ${now.title} ${now.note}`.replace(/[^\w]+/g, '-'))));
          } else if (now.title === 'Rankings' && i === 0) found.push(...(await check(`${name}, ${size.width}, rankings`.replace(/[^\w]+/g, '-'))));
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

  it('cuts a long right to left name at its end, in line with the other names', { timeout: 60_000 }, async () => {
    const shown = world({ teams: 10 });
    const names = Object.fromEntries(Object.entries((shown.state as PublicState).teams!).map(([t, n], i) => [t, i % 2 ? n : '\u05d4\u05e8\u05d5\u05d1\u05d5\u05d8\u05d9\u05dd '.repeat(12).trim()]));
    await page.open({ ...shown, state: { ...(shown.state as PublicState), teams: names } }, HD, '', 'pit');
    const cells = () => page.run<string[]>("[...document.querySelectorAll('td.dim')].filter((e) => e.checkVisibility() && e.textContent).slice(0, 2).map((e) => getComputedStyle(e).direction + ' ' + getComputedStyle(e).textAlign)");
    expect(await cells()).toEqual(['rtl left', 'ltr left']);
    if (process.env.LAYOUT_SHOTS) writeFileSync(join(process.env.LAYOUT_SHOTS, 'rtl.png'), await page.screenshot());
    await turn();
    expect((await look()).title).toContain('Pits');
    expect(await cells()).toEqual(['rtl left', 'ltr left']);
  });

  it('never turns to the list while it is off', { timeout: 60_000 }, async () => {
    await page.open(world({ teams: 24, off: true }), HD, '', 'pit');
    const notes: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const now = await look();
      expect(now.title).toBe('Rankings');
      notes.push(now.note);
      await turn();
    }
    expect(notes).toEqual(['1 of 2', '2 of 2', '1 of 2']);
    expect(await page.run("document.getElementById('venue').hasAttribute('data-list')")).toBe(false);
  });
});
