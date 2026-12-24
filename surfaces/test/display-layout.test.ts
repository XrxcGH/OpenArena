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
import { stateWith } from './fixtures.js';
import { textProblems } from './text-fit.js';

const PACKS = new URL('../../packages/schemas/data/packs/', import.meta.url);
const packs = readdirSync(PACKS).map((f) => JSON.parse(readFileSync(new URL(f, PACKS), 'utf8')));
const profile = { programId: 'frc', displayName: 'Demo', sides: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }] };

const HD = { width: 1920, height: 1080 };
const TV = { width: 1280, height: 720 };
const OLD = { width: 1024, height: 768 };

const browser = findBrowser();
let display: Display;

async function shot(name: string) {
  const dir = process.env.LAYOUT_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.png`), await display.screenshot());
}

/** Where every series of a bracket is: the first `done` are decided, one of them by disqualification. */
function bracket(format: any, done: number, teamsEach: number): Shown {
  const from = (ref: any) => ('winnerOf' in ref ? `Winner of ${seriesTitle(format, ref.winnerOf)}` : 'loserOf' in ref ? `Loser of ${seriesTitle(format, ref.loserOf)}` : `Alliance ${ref.seed}`);
  const n = format.alliances;
  const total = format.matches.length;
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
      matchKeys: [],
    };
  });
  const lineup = (a: number) => Array.from({ length: teamsEach }, (_, i) => String(99900 + a * 10 + i));
  const alliances = Array.from({ length: n }, (_, i) => ({ alliance: i + 1, captain: lineup(i + 1)[0]!, picks: lineup(i + 1).slice(1), backup: null, lineup: lineup(i + 1) }));
  return {
    state: stateWith([], {
      matches: { byKey: {}, order: [], onField: {} },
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
  for (const { format, teams } of formats.values()) {
    it(`fits every match of the bracket of ${format.label.toLowerCase()}, with four digit scores`, { timeout: 180_000 }, async () => {
      const total = format.matches.length;
      const finals = format.matches.filter((m: any) => bracketColumn(format, m.id) === 'finals').length;
      for (const done of [0, Math.floor(total / 2), total]) {
        for (const each of [teams, teams + 1]) {
          for (const [size, theme] of [[HD, 'iris'], [HD, 'graphite'], [TV, 'iris'], [OLD, 'iris']] as const) {
            const name = `bracket-${format.id}-${total}-${done}done-${each}teams-${size.width}-${theme}`;
            // Only the bracket turns up, and it stays.
            await display.open(bracket(format, done, each), size, `&theme=${theme}&hold=0`);
            await display.run(`new Promise((done, fail) => {
              const now = Date.now;
              const from = now();
              // The champion comes first: the page's clock runs on until the bracket has its turn.
              const look = () => {
                if (document.querySelector('#bracket-view[data-active]')) return requestAnimationFrame(() => requestAnimationFrame(done));
                if (now() - from > 8000) return fail(new Error('no bracket'));
                Date.now = () => now() + (now() - from) * 20;
                setTimeout(look, 20);
              };
              look();
            })`);
            await shot(name);
            expect(await textProblems(display), name).toEqual([]);
            expect(await display.run("document.querySelectorAll('#bracket .mb').length"), name).toBe(total - finals + 1);
          }
        }
      }
    });
  }
});
