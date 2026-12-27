/**
 * The playoff bracket of every format, and parts of the tablet pages, laid
 * out by a real browser: nothing runs under another part, off the screen, or
 * out of its box. The other audience screens are in screens-fit.test.ts. Set LAYOUT_SHOTS to a folder to
 * keep a picture of each. Skipped only where no Chrome or Edge is installed.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bracketColumn, seriesTitle } from '@openarena/domain';
import { findBrowser, startDisplay, type Display, type Shown } from './browser.js';
import { record, stateWith } from './fixtures.js';
import { textProblems } from './text-fit.js';

const PACKS = new URL('../../packages/schemas/data/packs/', import.meta.url);
const packs = readdirSync(PACKS).map((f) => JSON.parse(readFileSync(new URL(f, PACKS), 'utf8')));
const profile = { programId: 'frc', displayName: 'Demo', sides: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }] };

const HD = { width: 1920, height: 1080 };
const TV = { width: 1280, height: 720 };
const OLD = { width: 1024, height: 768 };

/** Parts of the bracket board that touch the header, the foot of the screen, or a box they do not belong to. */
const CLEAR = `(() => {
  const out = [];
  const box = (e) => e.getBoundingClientRect();
  const px = innerWidth / 1920 < innerHeight / 1080 ? innerWidth / 1920 : innerHeight / 1080;
  const top = box(document.getElementById('head')).bottom;
  for (const e of document.querySelectorAll('#bracket .cupbar, #bracket .winner, #bracket .bigcup svg, #bracket .mb')) if (box(e).top < top || box(e).bottom > innerHeight) out.push(e.className + ' is off the board');
  const boxes = [...document.querySelectorAll('#bracket .mb')];
  const gap = 6 * px;
  for (const t of document.querySelectorAll('#bracket .tag')) for (const b of boxes) {
    if (b.contains(t)) continue;
    const [p, q] = [box(t), box(b)];
    if (p.left < q.right && p.right > q.left && p.top < q.bottom + gap && p.bottom > q.top - gap) out.push(t.textContent + ' touches a box');
  }
  const line = document.querySelector('#bracket .stem');
  if (line) for (const t of document.querySelectorAll('#bracket [data-champion] .tt > *')) if (box(t).left < box(line).right + gap && box(t).right > box(line).left - gap) out.push(t.textContent + ' is under the line to the champion');
  return out;
})()`;

const browser = findBrowser();
let display: Display;

/** Runs the page's clocks fast until the bracket has its turn. */
const showBracket = () => display.run(`new Promise((done, fail) => {
  const now = Date.now;
  const steady = performance.now.bind(performance);
  const from = now();
  // The champion or the next match comes first: the page's clock runs on until the bracket has its turn.
  const look = () => {
    if (document.querySelector('#bracket-view[data-active]')) {
      // From here time runs as usual, so the bracket stays for its whole turn.
      const ahead = Date.now() - now();
      Date.now = () => now() + ahead;
      performance.now = () => steady() + ahead;
      return requestAnimationFrame(() => requestAnimationFrame(done));
    }
    if (now() - from > 8000) return fail(new Error('no bracket'));
    // Both clocks run fast: a wall clock that moves alone was set, and the page asks the core again.
    Date.now = () => now() + (now() - from) * 20;
    performance.now = () => steady() + (now() - from) * 20;
    setTimeout(look, 20);
  };
  look();
})`);

async function shot(name: string) {
  const dir = process.env.LAYOUT_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.png`), await display.screenshot());
}

/** Where every series of a bracket is: the first `done` are decided, one of them by disqualification, and `next` is up next. */
function bracket(format: any, done: number, teamsEach: number, next = done): Shown {
  const from = (ref: any) => ('winnerOf' in ref ? `Winner of ${seriesTitle(format, ref.winnerOf)}` : 'loserOf' in ref ? `Loser of ${seriesTitle(format, ref.loserOf)}` : `Alliance ${ref.seed}`);
  const n = format.alliances;
  const total = format.matches.length;
  const up = record(1, 'scheduled', ['99901'], ['99902']);
  const series = format.matches.map((m: any, i: number) => {
    const known = i <= done;
    const red = known ? (i % n) + 1 : null;
    const blue = known ? ((i + 1) % n) + 1 : null;
    return {
      seriesId: m.id,
      short: m.id,
      title: seriesTitle(format, m.id),
      column: bracketColumn(format, m.id),
      red,
      blue,
      redFrom: from(m.red),
      blueFrom: from(m.blue),
      status: i < done ? 'decided' : known ? 'onField' : 'waiting',
      scores: i < done ? { red: 1123, blue: i % 3 === 0 ? 1123 : 987 } : null,
      winner: i < done ? (i % 2 ? blue : red) : null,
      decidedBy: i < done && i % 2 ? 'disqualification' : i % 3 === 0 ? 'tiebreak' : null,
      matchKeys: i === next ? ['next'] : [],
    };
  });
  const lineup = (a: number) => Array.from({ length: teamsEach }, (_, i) => String(99900 + a * 10 + i));
  const alliances = Array.from({ length: n }, (_, i) => ({ alliance: i + 1, captain: lineup(i + 1)[0]!, picks: lineup(i + 1).slice(1), backup: null, lineup: lineup(i + 1) }));
  return {
    state: stateWith([], {
      ...(next < total ? { matches: { byKey: { next: { ...up, match: { ...up.match, matchKey: 'next', level: 'playoff', set: next + 1, number: 1 } } }, order: ['next'], onField: {} } } : {}),
      event: { name: 'Demo', fields: [] } as never,
      playoffs: { selection: { status: 'final', picksPerAlliance: teamsEach - 1, alliances, onClock: null, last: null }, bracket: { formatId: format.id, label: format.label, columns: [], series, champion: done >= total ? series.at(-1).red : null }, byMatch: {} } as never,
    }),
    season: { pack: null, profile },
  };
}

describe.skipIf(!browser)('the audience display in a browser', () => {
  beforeAll(async () => {
    display = await startDisplay(browser!);
  }, 60_000);
  afterAll(async () => {
    await display?.close();
  }, 30_000);

  it('keeps every foul counter of the head referee panel inside its card on a phone', { timeout: 60_000 }, async () => {
    const css = ['shared/brand/fonts.css', 'shared/brand/tokens.css', 'shared/tablet.css', 'shared/work.css', 'ref/ref.css'].map((f) => `<link rel="stylesheet" href="/s/${f}">`).join('');
    const row = (side: string, label: string) => `<div class="frow" data-side="${side}"><span class="fl">${label} by ${side}<small>5 points each</small></span><span class="fs-count"><button>-</button><output>0</output><button>+</button></span></div>`;
    const rows = ['Minor fouls committed', 'Major fouls committed'].flatMap((l) => [row('red', l), row('blue', l)]).join('');
    for (const width of [390, 600, 768]) {
      await display.openHtml(`<!doctype html><meta name="viewport" content="width=device-width">${css}<body class="tablet"><main class="tb-page fs-work"><section class="card"><div class="card-body fgrid">${rows}</div></section></main>`, { width, height: 844 });
      const outside = await display.run(`[...document.querySelectorAll('.fs-count button')].filter((b) => b.getBoundingClientRect().right > document.querySelector('.card').getBoundingClientRect().right).length`);
      expect(outside, String(width)).toBe(0);
    }
  });

  it('wraps a long word or web address in the emergency band of a tablet page on a phone', { timeout: 60_000 }, async () => {
    const css = ['shared/brand/fonts.css', 'shared/brand/tokens.css', 'shared/tablet.css', 'shared/work.css'].map((f) => `<link rel="stylesheet" href="/s/${f}">`).join('');
    const address = 'www.springfieldrobotics.org/event/exits-map';
    for (const [kind, message] of [[`Go outside. Map: ${address}`, ''], ['Evacuate', `Map: ${address}`], ['Evacuate', 'W'.repeat(60)]]) {
      await display.openHtml(`<!doctype html><meta name="viewport" content="width=device-width">${css}<body class="tablet"><div class="fs-emergency"><p class="fs-emergency-kind">${kind}</p><p class="fs-emergency-message">${message}</p></div>`, { width: 390, height: 844 });
      expect(await display.run('document.documentElement.scrollWidth'), `${kind} ${message}`).toBe(390);
    }
  });

  const formats = new Map<string, { format: any; teams: number }>();
  for (const p of packs) for (const f of p.playoffFormats ?? []) formats.set(`${f.id} ${f.matches.length}`, { format: f, teams: p.packId.startsWith('ftc') ? 2 : 3 });
  it('keeps the mark of the next match clear of every other box, whichever match it is', { timeout: 120_000 }, async () => {
    for (const { format, teams } of formats.values()) {
      if (!format.id.startsWith('double')) continue;
      for (let i = 0; i < format.matches.length; i += 1) {
        await display.open(bracket(format, format.matches.length - 1, teams, i), HD, '&hold=0');
        await showBracket();
        expect(await display.run("document.querySelectorAll('#bracket .tag').length"), `${format.id} ${i}`).toBe(1);
        expect(await display.run(CLEAR), `${format.id} ${i}`).toEqual([]);
      }
    }
  });

  it('keeps the line to the champion clear of the count of ties', { timeout: 60_000 }, async () => {
    const { format, teams } = [...formats.values()].find(({ format: f }) => f.matches.filter((m: any) => bracketColumn(f, m.id) === 'finals').length >= 3)!;
    const shown = bracket(format, format.matches.length, teams) as any;
    const tied = shown.state.playoffs.bracket.series.filter((s: any) => s.column === 'finals').slice(0, 2);
    for (const s of tied) Object.assign(s, { status: 'tied', winner: null, decidedBy: null });
    await display.open(shown, HD, '&hold=0');
    await showBracket();
    expect(await display.run("document.querySelector('#bracket [data-champion] .drop')?.textContent")).toBe('2 TIES');
    expect(await display.run(CLEAR)).toEqual([]);
  });

  for (const { format, teams } of formats.values()) {
    it(`fits every match of the bracket of ${format.label.toLowerCase()}, with four digit scores`, { timeout: 180_000 }, async () => {
      const total = format.matches.length;
      const finals = format.matches.filter((m: any) => bracketColumn(format, m.id) === 'finals').length;
      for (const done of [0, Math.floor(total / 2), total]) {
        for (const each of [teams, teams + 1]) {
          for (const [size, theme] of [[HD, 'iris'], [HD, 'graphite'], [TV, 'iris'], [OLD, 'iris']] as const) {
            const name = `bracket-${format.id}-${total}-${done}done-${each}teams-${size.width}-${theme}`;
            await display.open(bracket(format, done, each), size, `&theme=${theme}&hold=0`);
            await showBracket();
            await shot(name);
            expect(await textProblems(display), name).toEqual([]);
            // The cup, every box, and the mark of the next match stand clear of the header and of each other.
            expect(await display.run(CLEAR), name).toEqual([]);
            expect(await display.run("document.querySelectorAll('#bracket .mb').length"), name).toBe(total - finals + 1);
          }
        }
      }
    });
  }
});
