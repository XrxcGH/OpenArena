/**
 * The audience display's final score and playoff bracket, laid out by a real
 * browser: nothing runs under another part, off the screen, or out of its box,
 * for every pack, screen shape, and theme. Set LAYOUT_SHOTS to a folder to
 * keep a picture of each. Skipped only where no Chrome or Edge is installed.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bracketColumn, seriesTitle } from '@openarena/domain';
import { findBrowser, startDisplay, type Display, type Shown } from './browser.js';
import { record, stateWith } from './fixtures.js';

const PACKS = new URL('../../packages/schemas/data/packs/', import.meta.url);
const packs = readdirSync(PACKS).map((f) => JSON.parse(readFileSync(new URL(f, PACKS), 'utf8')));
const pack = (id: string) => packs.find((p) => p.packId === id)!;
const profile = { programId: 'frc', displayName: 'Demo', sides: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }] };

const HD = { width: 1920, height: 1080 };
const TV = { width: 1280, height: 720 };
const OLD = { width: 1024, height: 768 };
const THEMES = ['iris', 'graphite'];

const browser = findBrowser();
let display: Display;

/** What is wrong with the picture, in words. */
const problems = (check: string) =>
  display.run<string[]>(`(() => {
    const out = [];
    const box = (el) => el.getBoundingClientRect();
    const name = (el) => (el.id || el.className) + ' "' + el.textContent.slice(0, 40) + '"';
    const seen = (sel) => [...document.querySelectorAll(sel)].filter((el) => box(el).width > 0 && box(el).height > 0);
    const type = (el) => parseFloat(getComputedStyle(el).fontSize);
    /** The letters themselves, wherever their box is: a line is empty above its capitals and under its descenders. */
    const ink = (el) => { const r = document.createRange(); r.selectNodeContents(el); const { left, right, top, bottom } = r.getBoundingClientRect(); return { left, right, top: top + 0.15 * type(el), bottom: bottom - 0.05 * type(el) }; };
    const inside = (a, b, what) => { if (a.left < b.left - 1 || a.right > b.right + 1 || a.top < b.top - 1 || a.bottom > b.bottom + 1) out.push(what + ' is outside'); };
    const apart = (a, b, what) => { if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) out.push(what + ' overlap'); };
    /** A tight line hangs out of its box by its empty foot, and no more. */
    const whole = (el) => { if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 0.2 * type(el)) out.push(name(el) + ' is cut off'); };
    const screen = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    const px = Math.min(innerWidth / 1920, innerHeight / 1080);
    /** Venue type: the smallest a line may be, at 1920 by 1080. */
    const readable = (el, min) => { const size = type(el) / px; if (size < min - 0.1) out.push(name(el) + ' is ' + size.toFixed(1) + ' px'); };
    ${check}
    return out;
  })()`);

async function shot(name: string) {
  const dir = process.env.LAYOUT_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.png`), await display.screenshot());
}

/** A posted final, with three-digit points in every part of the pack. */
function final(p: any, opts: { level?: string; label?: string; dq?: boolean; points?: number } = {}): Shown {
  const periods = opts.label ? p.periods.map((x: any) => ({ ...x, label: opts.label, scoreLabel: undefined })) : p.periods;
  const ids = [...periods.filter((x: any) => x.robotPhase).map((x: any) => x.id), 'penalty'];
  const points = opts.points ?? 123;
  const side = (id: string, teams: string[], score: number, rp: number) => ({ id, teams, score, rankingPoints: { win: rp }, parts: ids.map((period) => ({ period, points })) });
  const red = ['99901', '99902', '99903'];
  const blue = ['99904', '99905', '99906'];
  const r = record(1, 'posted', red, blue);
  r.match.level = opts.level ?? 'qualification';
  Object.assign(r, { postedAt: new Date().toISOString() });
  const key = r.match.matchKey;
  return {
    state: stateWith([r], {
      results: { [key]: { matchKey: key, official: true, source: 'openarena', sides: [side('red', red, 387, 6), side('blue', blue, 1264, 10)], result: { winner: 'blue', tie: false }, ...(opts.dq ? { outcome: { winner: 'red', tie: false, reason: 'disqualification' } } : {}) } } as never,
      event: { name: 'Demo', fields: [{ fieldId: '1', label: 'Field 1' }] } as never,
    }),
    season: { pack: { packId: p.packId, gameName: 'Demo', fictional: true, periods, clockAxis: p.clockAxis, stations: [] }, profile },
  };
}

const FINAL = `
  const parts = seen('#breakdown > *');
  if (parts.length < 9) out.push('no breakdown');
  const halves = seen('#half-a, #half-b');
  const center = seen('#center > *');
  const says = box(document.getElementById('says'));
  for (const el of parts) { whole(el); readable(el, 28); const words = el.firstElementChild ?? el; whole(words); inside(box(words), box(document.getElementById('center')), name(el)); inside(box(words), box(el), name(el)); for (const half of halves) apart(ink(el), box(half), name(el) + ' and ' + half.id); }
  for (const half of halves) { const score = half.querySelector('.score'); inside(ink(score), { ...box(half).toJSON(), left: box(half).left + (half.dataset.side === 'red' ? 24 * px : 0), right: box(half).right - (half.dataset.side === 'blue' ? 24 * px : 0) }, name(score)); }
  for (const el of center) { inside(box(el), box(document.getElementById('stage')), name(el)); apart(box(el), says, name(el) + ' and says'); for (const other of center) if (el !== other) apart(box(el), box(other), name(el) + ' and ' + name(other)); }
  for (let i = 0; i < parts.length; i += 3) { apart(ink(parts[i]), ink(parts[i + 1]), 'row ' + i); apart(ink(parts[i + 1]), ink(parts[i + 2]), 'row ' + i); }
  inside(box(document.getElementById('says')), screen, 'says');
`;

/** Where every series of a bracket is: the first `done` are decided, one of them by disqualification. */
function bracket(format: any, finals: number, done: number, teamsEach: number): Shown {
  const isFinal = (id: string) => bracketColumn(format, id) === 'finals';
  const others = format.matches.filter((m: any) => !isFinal(m.id));
  const lastRef = format.matches.at(-1);
  const from = (ref: any) => ('winnerOf' in ref ? `Winner of ${seriesTitle(format, ref.winnerOf)}` : 'loserOf' in ref ? `Loser of ${seriesTitle(format, ref.loserOf)}` : `Alliance ${ref.seed}`).replace('P', 'p');
  const all = [...others.map((m: any) => ({ m, title: seriesTitle(format, m.id), column: bracketColumn(format, m.id) })), ...Array.from({ length: finals }, (_, i) => ({ m: lastRef, title: `Final ${i + 1}`, column: 'finals' }))];
  const n = format.alliances;
  const series = all.map((s, i) => {
    const decided = i < done;
    const known = decided || i === done;
    const red = known ? (i % n) + 1 : null;
    const blue = known ? ((i + 1) % n) + 1 : null;
    // One tie decided by its replay, one disqualification, one match on the field.
    return {
      seriesId: `S${i}`,
      title: s.title,
      column: s.column,
      red,
      blue,
      redFrom: from(s.m.red),
      blueFrom: from(s.m.blue),
      status: decided ? 'decided' : known ? 'onField' : i === all.length - 1 && finals > 1 ? 'notNeeded' : 'waiting',
      replays: i % 3 === 0 ? 1 : 0,
      scores: decided || (known && i % 2 === 0) ? { red: 1123, blue: i % 3 === 0 ? 1123 : 987 } : null,
      winner: decided ? (i % 2 ? blue : red) : null,
      decidedBy: decided && i % 2 ? 'disqualification' : null,
    };
  });
  const lineup = (a: number) => Array.from({ length: teamsEach }, (_, i) => String(99900 + a * 10 + i));
  const alliances = Array.from({ length: n }, (_, i) => ({ alliance: i + 1, captain: lineup(i + 1)[0]!, picks: lineup(i + 1).slice(1), backup: null, lineup: lineup(i + 1) }));
  return {
    state: stateWith([], {
      matches: { byKey: {}, order: [], onField: {} },
      event: { name: 'Demo', fields: [] } as never,
      playoffs: { selection: { status: 'final', picksPerAlliance: teamsEach - 1, alliances, onClock: null, last: null }, bracket: { label: format.label, columns: ['upper', 'lower', 'finals'].filter((c) => series.some((s) => s.column === c)), series, champion: done >= all.length ? 3 : null }, byMatch: {} } as never,
    }),
    season: { pack: null, profile },
  };
}

const BRACKET = `
  const body = box(document.querySelector('.arena-body'));
  const cards = seen('.bracket-card');
  if (cards.length !== EXPECTED) out.push(cards.length + ' cards');
  for (const card of cards) { inside(box(card), body, name(card)); inside(box(card), screen, name(card)); }
  cards.forEach((a, i) => cards.slice(i + 1).forEach((b) => apart(box(a), box(b), name(a) + ' and ' + name(b))));
  for (const card of cards) {
    const words = [...card.querySelectorAll('span')].filter((s) => s.textContent);
    for (const w of words) { whole(w); readable(w, 28); inside(ink(w), box(card), name(w)); }
    words.forEach((a, i) => words.slice(i + 1).forEach((b) => apart(ink(a), ink(b), name(a) + ' and ' + name(b))));
  }
  const line = document.getElementById('record-line');
  inside(box(line), screen, 'champion line');
  whole(line);
  for (const card of cards) apart(box(card), box(line), name(card) + ' and the champion line');
  if (CHAMPION && !/wins the playoffs/.test(line.textContent)) out.push('no champion line');
`;

describe.skipIf(!browser)('the audience display in a browser', () => {
  beforeAll(async () => {
    display = await startDisplay(browser!);
  }, 60_000);
  afterAll(async () => {
    await display?.close();
  }, 30_000);

  const looks = [HD, TV, OLD].flatMap((size) => THEMES.flatMap((theme) => ['', '&reversed=1'].map((side) => ({ size, theme, side }))));
  const at = (l: (typeof looks)[number]) => `${l.size.width}x${l.size.height}-${l.theme}${l.side ? '-reversed' : ''}`;

  for (const p of packs) {
    it(`keeps the whole breakdown of a ${p.packId} final in the open`, { timeout: 120_000 }, async () => {
      for (const l of looks) {
        for (const [what, shown] of [['qual', final(p)], ['playoff', final(p, { level: 'final', dq: true })]] as const) {
          await display.open(shown, l.size, `&theme=${l.theme}${l.side}`);
          await shot(`final-${p.packId}-${what}-${at(l)}`);
          expect(await problems(FINAL), `${what} ${at(l)}`).toEqual([]);
        }
      }
    });
  }

  it('holds period names of any length, with four-digit points', { timeout: 120_000 }, async () => {
    const names: Array<[string, number]> = [['A', 1234], ['TELEOP, transition shift', 1234], ['Autonomous period with the driver stations', 123], ['Supercalifragilisticexpialidocious', 123], ['W'.repeat(18), 1234]];
    for (const [label, points] of names) {
      for (const size of [HD, OLD]) {
        await display.open(final(pack('frc-2026-rebuilt'), { label, points }), size);
        await shot(`final-label-${label.length}-${size.width}`);
        expect(await problems(FINAL), `${label} ${size.width}`).toEqual([]);
      }
    }
    // A name no two lines could hold ends in an ellipsis, and still moves nothing.
    await display.open(final(pack('frc-2026-rebuilt'), { label: 'A very long period name '.repeat(6), points: 1234 }), HD);
    await shot('final-label-too-long');
    expect((await problems(FINAL)).filter((p) => !p.endsWith('is cut off'))).toEqual([]);
  });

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
  for (const p of packs) for (const f of p.playoffFormats ?? []) formats.set(`${f.alliances}-${f.matches.length}`, { format: f, teams: p.packId.startsWith('frc') ? 3 : 2 });
  for (const { format, teams } of formats.values()) {
    it(`fits every match, final, and the champion of ${format.label.toLowerCase()}`, { timeout: 180_000 }, async () => {
      const group = format.matches.filter((m: any) => bracketColumn(format, m.id) === 'finals').length;
      for (let finals = 1; finals <= 6; finals += 1) {
        const total = format.matches.length - group + finals;
        for (const done of [0, Math.floor(total / 2), total]) {
          for (const size of [HD, TV, ...(finals === 3 ? [OLD] : [])]) {
            for (const theme of finals === 3 ? THEMES : ['iris']) {
              const name = `bracket-${format.id}-${finals}finals-${done}done-${size.width}-${theme}`;
              await display.open(bracket(format, finals, done, Math.max(teams, 3)), size, `&theme=${theme}`);
              await shot(name);
              expect(await problems(BRACKET.replace('EXPECTED', String(total)).replace('CHAMPION', String(done === total))), name).toEqual([]);
            }
          }
        }
      }
    });
  }
});
