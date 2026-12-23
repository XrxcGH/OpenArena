/**
 * Every line of text on the audience display, the pit, the field timer, and
 * the station timer can be read in full, whatever the match is doing: the real
 * pages in a real browser, with five-digit teams, three-digit scores, and long
 * names. It takes about three minutes. Set LAYOUT_SHOTS to a folder to
 * keep a picture of each. Skipped only where no Chrome or Edge is installed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MatchRecord, PublicState } from '../shared/model.js';
import { findBrowser, startDisplay, type Display, type Page, type Shown } from './browser.js';
import { stateWith } from './fixtures.js';
import { PERIOD_NAMES, periodNames, textProblems } from './text-fit.js';

const readPack = (id: string) => JSON.parse(readFileSync(new URL(`../../packages/schemas/data/packs/${id}.json`, import.meta.url), 'utf8'));
const HD = { width: 1920, height: 1080 };
const TV = { width: 1280, height: 720 };
const MIN = 60_000;
/** As long as an event name may be: 80 letters. */
const EVENT = 'Northern California Regional Robotics Championship and Community Showcase Finals';
const FIELD = 'North practice field';
const FIELDS = [{ fieldId: '1', label: FIELD }, { fieldId: '2', label: 'South practice field' }];
const CARD = 'Please stay in your seats. The field crew is fixing the net and will be done soon';

type Opts = Partial<MatchRecord> & { level?: string; set?: number; number?: number; at?: number; field?: string };

/** One event at `each` teams a side, with the words and numbers that take the most room. */
function world(each: number, pack: any) {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const team = (i: number) => String(99900 + i);
  const teams = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [team(i), i % 2 ? 'The Mechanical Marmalade Collective' : 'Gearheads']));
  const side = (from: number) => Array.from({ length: each }, (_, i) => team(from + i));
  const red = side(1);
  const blue = side(1 + each);
  const rec = (key: string, state: string, o: Opts = {}): MatchRecord => {
    const { level = 'qualification', set, number = 128, at = 0, field = '1', ...extra } = o;
    return { match: { matchKey: key, level, number, ...(set ? { set } : {}), fieldId: field, scheduledStart: iso(now + at), sides: [{ id: 'red', teams: red }, { id: 'blue', teams: blue }] }, state, isReplay: false, period: null, startedAt: null, ...extra };
  };
  /** Three matches still to play, the first `at` ms from now. */
  const later = (at: number) => [1, 2, 3].map((i) => rec(`later${i}`, 'scheduled', { number: 128 + i, at: at + (i - 1) * 7 * MIN }));
  const league = { playoffs: { byMatch: Object.fromEntries(['now', 'later1', 'later2', 'later3'].map((k) => [k, { red: 8, blue: 7 }])) } };
  const show = (records: MatchRecord[], patch: Partial<PublicState> = {}, events: Shown['events'] = []): Shown => ({
    state: stateWith(records, {
      teams,
      event: { name: EVENT, fields: [{ fieldId: '1', label: FIELD }] },
      rankings: { standings: { asOfMatch: null, official: true, rows: Object.keys(teams).map((t, i) => ({ rank: i + 1, team: t, matchesCounted: 12, wins: 10, losses: 11, ties: 1, rankingScore: 12.34 })) } },
      ...patch,
    }),
    season: { pack, profile: { programId: 'x', displayName: 'Demo', sides: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }] } },
    events,
  });
  const live = (r = 287, b = 264) => ({ live: { now: [{ id: 'red', score: r }, { id: 'blue', score: b }] } });
  const parts = [...pack.periods.filter((p: any) => p.robotPhase).map((p: any) => p.id), 'penalty'].map((period: string) => ({ period, points: 123 }));
  const result = (r: number, b: number, outcome?: unknown) => ({
    results: {
      now: {
        matchKey: 'now', official: true, source: 'openarena', committedAt: iso(now),
        sides: [{ id: 'red', teams: red, score: r, rankingPoints: { win: 6 }, parts }, { id: 'blue', teams: blue, score: b, rankingPoints: { win: 10 }, parts }],
        result: { winner: r === b ? null : r > b ? 'red' : 'blue', tie: r === b },
        ...(outcome ? { outcome } : {}),
      },
    } as unknown as PublicState['results'],
  });
  const started = (sec: number) => ({ startedAt: iso(now - sec * 1000) });
  const posted = { ...started(300), postedAt: iso(now - 1000) };
  /** A match played a cycle ago, so start times are estimates. */
  const pace = [rec('past1', 'posted', { ...started(900), number: 126 }), rec('past2', 'posted', { ...started(420), number: 127 })];
  const M = { level: 'playoff', set: 13, number: 2 };
  const OT = { level: 'final', set: 6, number: 2 };
  const card = { alerts: { emergency: null, statusCard: { kind: 'technicalDelay', message: CARD, returnAt: iso(now + 42 * MIN) } } };
  /** The other field's match, so each screen says which field it means. */
  const other = rec('other', 'running', { ...started(5), number: 127, field: '2' });
  /** Alliance selection, `status` open with half the picks made, or final. */
  const selection = (status: 'open' | 'final') => {
    const t = Object.keys(teams);
    const alliances = Array.from({ length: 8 }, (_, i) => {
      const lineup = Array.from({ length: each }, (_, k) => t[(i * each + k) % t.length]!);
      return { alliance: i + 1, captain: lineup[0]!, picks: status === 'final' || i < 4 ? lineup.slice(1) : [], backup: null, lineup };
    });
    return { playoffs: { selection: { status, picksPerAlliance: each - 1, alliances, onClock: status === 'open' ? { alliance: 5 } : null, last: status === 'open' ? { team: '99905', response: 'declined', alliance: 4 } : null }, bracket: null, byMatch: {} } as never };
  };
  const dq = { winner: 'red', tie: false, reason: 'disqualification' };
  return { now, iso, red, blue, rec, later, league, show, live, result, started, posted, pace, M, OT, card, dq, other, selection };
}

/** What each screen is asked to show, by name. */
function states(each: number, pack: any): Record<string, Shown> {
  const w = world(each, pack);
  const { rec, later, show, live, result, started, posted, league, M, OT, card, other, selection, now, iso } = w;
  const two = { event: { name: EVENT, fields: FIELDS } };
  const mid = (p: any) => (p.startSec + p.endSec) / 2;
  const out: Record<string, Shown> = {
    'before the first match': show(later(40 * MIN)),
    'before the first match, late': show(later(-60 * MIN)),
    'up next, scheduled': show([rec('now', 'posted', started(300)), ...later(11 * MIN)], result(287, 264)),
    'before the first match, tomorrow': show(later(24 * 60 * MIN)),
    'up next, tomorrow': show([rec('now', 'posted', started(300)), ...later(24 * 60 * MIN)], result(287, 264)),
    'up next, the last one today': show([rec('now', 'posted', started(300)), ...later(11 * MIN).map((r, i) => (i ? { ...r, match: { ...r.match, scheduledStart: iso(now + 24 * 60 * MIN + i * 7 * MIN) } } : r))], result(287, 264)),
    'final, next match tomorrow': show([rec('now', 'posted', posted), ...later(24 * 60 * MIN)], result(287, 264)),
    'up next, late': show([rec('now', 'posted', started(300)), ...later(-60 * MIN)], result(287, 264)),
    'up next, estimate': show([...w.pace, ...later(0)]),
    'up next in the playoffs': show([...w.pace, ...later(0).map((r, i) => ({ ...r, match: { ...r.match, level: 'playoff', set: 11 + i, number: i + 1 } }))], league),
    'up next, replay': show([rec('now', 'replayPending', { isReplay: true }), ...later(7 * MIN)]),
    rankings: show(w.pace),
    'setting up': show([rec('now', 'loaded'), ...later(7 * MIN)]),
    'setting up, playoff': show([rec('now', 'loaded', M), ...later(7 * MIN)], league),
    'setting up, status card': show([rec('now', 'loaded'), ...later(7 * MIN)], card),
    ...Object.fromEntries(pack.periods.map((p: any) => [`live, ${p.label}`, show([rec('now', 'running', started(mid(p))), ...later(7 * MIN)], live())])),
    ...Object.fromEntries(pack.periods.map((p: any) => [`live, no score yet, ${p.label}`, show([rec('now', 'running', started(mid(p))), ...later(7 * MIN)])])),
    'two fields, setting up': show([rec('now', 'loaded'), other, ...later(7 * MIN)], two),
    'two fields, live': show([rec('now', 'running', started(5)), other, ...later(7 * MIN)], { ...live(), ...two }),
    'two fields, scorers entering': show([rec('now', 'scoring', started(200)), other, ...later(7 * MIN)], { ...live(), ...two }),
    'two fields, under review': show([rec('now', 'underReview', started(200)), other, ...later(7 * MIN)], { ...live(), ...two }),
    'two fields, committed': show([rec('now', 'committed', started(300)), other, ...later(7 * MIN)], { ...live(), ...two }),
    'two fields, practice live': show([rec('now', 'running', { ...started(5), level: 'practice' }), other, ...later(7 * MIN)], { ...live(), ...two }),
    'two fields, practice under review': show([rec('now', 'underReview', { ...started(200), level: 'practice' }), other, ...later(7 * MIN)], { ...live(), ...two }),
    'alliance selection, open': show([rec('now', 'posted', started(300))], selection('open')),
    'alliance selection, finished': show([rec('now', 'posted', started(300))], selection('final')),
    'live, level': show([rec('now', 'running', started(5)), ...later(7 * MIN)], live(287, 287)),
    'live, playoff': show([rec('now', 'running', { ...started(5), ...M }), ...later(7 * MIN)], { ...live(), ...league }),
    'live, overtime': show([rec('now', 'running', { ...started(5), ...OT }), ...later(7 * MIN)], { ...live(), ...league }),
    'live, status card': show([rec('now', 'running', started(5)), ...later(7 * MIN)], { ...live(), ...card }),
    'live, next match tomorrow': show([rec('now', 'running', started(5)), ...later(24 * 60 * MIN)], live()),
    stopped: show([rec('now', 'aborted', started(60)), ...later(7 * MIN)], live(), [{ type: 'match.aborted', at: w.iso(w.now - 5000), data: { matchKey: 'now' } }]),
    'stopped, playoff': show([rec('now', 'aborted', { ...started(60), ...M }), ...later(7 * MIN)], league),
    'scorers entering': show([rec('now', 'scoring', started(200)), ...later(7 * MIN)], live()),
    'under review, playoff': show([rec('now', 'underReview', { ...started(200), ...M }), ...later(7 * MIN)], { ...live(), ...league }),
    committed: show([rec('now', 'committed', started(300)), ...later(7 * MIN)], { ...live(), ...result(287, 264) }),
    final: show([rec('now', 'posted', posted), ...later(7 * MIN)], result(287, 264)),
    'final, tie': show([rec('now', 'posted', posted), ...later(7 * MIN)], result(287, 287)),
    'final, playoff': show([rec('now', 'posted', { ...posted, ...M }), ...later(7 * MIN)], { ...result(264, 287), ...league }),
    'final, disqualified': show([rec('now', 'posted', { ...posted, ...M }), ...later(7 * MIN)], { ...result(264, 287, w.dq), ...league }),
    'final, both disqualified': show([rec('now', 'posted', { ...posted, ...M }), ...later(7 * MIN)], { ...result(264, 287, { winner: null, tie: true, reason: 'disqualification' }), ...league }),
    'final, overtime on a tiebreaker': show([rec('now', 'posted', { ...posted, ...OT }), ...later(7 * MIN)], { ...result(287, 287, { winner: 'blue', tie: false, reason: 'tiebreak', criterion: 'major foul points' }), ...league }),
    'final, status card': show([rec('now', 'posted', posted), ...later(7 * MIN)], { ...result(287, 264), ...card }),
    'status card': show([rec('now', 'posted', started(300)), ...later(7 * MIN)], { ...result(287, 264), ...card }),
    'practice, live': show([rec('now', 'running', { ...started(5), level: 'practice' }), ...later(7 * MIN)], live()),
    'practice, final': show([rec('now', 'committed', { ...started(300), level: 'practice' }), ...later(7 * MIN)], result(287, 264)),
    'copy of a field system': show([rec('now', 'running', started(5)), ...later(7 * MIN)], { ...live(), mode: { fieldMode: 'linked', fieldSystem: 'FTC Live', official: false } }),
    emergency: show([rec('now', 'loaded')], { alerts: { emergency: { kind: 'shelter', message: CARD }, statusCard: null } }),
  };
  return out;
}

/** The screens: the audience display, the same with the sides swapped, the pit, the field timer, and a timer at a station. `names` marks the ones that long period names are run on too. */
const SCREENS: Array<{ name: string; page: Page; query: string; names?: boolean }> = [
  { name: 'display', page: 'display', query: '', names: true },
  { name: 'display-swapped', page: 'display', query: '&reversed=1' },
  { name: 'pit', page: 'pit', query: '', names: true },
  { name: 'timer', page: 'timer', query: '' },
  { name: 'station', page: 'timer', query: '&station=blue2', names: true },
];

/** States that change nothing on the other screens, so only these run them. */
const ONLY: Array<[RegExp, string[]]> = [
  [/no score yet|^two fields/, ['display', 'pit']],
  [/^alliance selection/, ['display']],
];

/** The alliance named on each half, left to right. */
const ALLIANCES = `[...document.querySelectorAll('.panel[data-active] .side-alliance')].filter((e) => e.checkVisibility()).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((e) => e.textContent.replace(/^a/, 'A'))`;
/** Station chips that are not straight above each other, or not beside their team's number. */
const LINED_UP = `[...document.querySelectorAll('.panel[data-active] .half')].flatMap((half) => {
  const box = (s) => [...half.querySelectorAll(s)].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect());
  const [chips, numbers] = [box('.st'), box('.tn')];
  return chips.some((c, i) => Math.abs(c.left - chips[0].left) > 1 || !numbers[i] || c.bottom < numbers[i].top || c.top > numbers[i].bottom) ? ['the station chips of ' + half.dataset.side + ' are out of line'] : [];
})`;

const browser = findBrowser();
let page: Display;

/** Each look of the open page: both themes at 1080 and 720 lines. The theme is a mark on the page, as event-theme.js sets it. */
async function check(name: string, periods: string[] = []): Promise<string[]> {
  const out: string[] = [];
  for (const size of [HD, TV]) {
    await page.resize(size);
    for (const theme of ['iris', 'graphite']) {
      await page.run(`document.documentElement.setAttribute('data-event-theme', '${theme}')`);
      const dir = process.env.LAYOUT_SHOTS;
      if (dir) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `${name.replace(/[^\w-]+/g, '-')}-${size.height}-${theme}.png`), await page.screenshot());
      }
      out.push(...(await textProblems(page)).map((p) => `${name}, ${size.height} ${theme}: ${p}`));
    }
    const seen = periods.length ? await periodNames(page) : [];
    out.push(...periods.filter((p) => !seen.includes(p)).map((p) => `${name}, ${size.height}: the rail does not name ${p}`));
  }
  return out;
}

describe.skipIf(!browser)('every line of text on the venue screens', () => {
  beforeAll(async () => {
    page = await startDisplay(browser!);
  }, 60_000);
  afterAll(async () => {
    await page?.close();
  }, 30_000);

  it('finds text under a bar that another part draws', async () => {
    const bar = (css: string) => `<!doctype html><body style="margin:0"><p style="margin:40px">Red 287</p><div id="rail" style="position:relative;margin-top:100px;height:20px"></div><style>#rail::after { content: ''; position: absolute; left: 0; width: 400px; height: 90px; background: #123; ${css} }</style></body>`;
    await page.openHtml(bar('top: -150px'), TV);
    expect(await textProblems(page)).toEqual(['p "Red 287" is under the bar of #rail']);
    await page.openHtml(bar('top: 10px'), TV);
    expect(await textProblems(page)).toEqual([]);
  });

  it('puts the emergency word large in the center and the message at the foot', { timeout: 60_000 }, async () => {
    const plate = `(() => {
      const ink = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); };
      const word = ink(document.querySelector('.fs-emergency-kind'));
      // The drawn letters, not their boxes: each line of the word.
      const pen = document.createElement('canvas').getContext('2d');
      const off = [...document.querySelectorAll('.fs-emergency:not([data-kind="custom"]) .fs-emergency-kind span')].map((line) => {
        const css = getComputedStyle(line);
        pen.font = css.fontWeight + ' ' + css.fontSize + ' ' + css.fontFamily;
        pen.letterSpacing = css.letterSpacing === 'normal' ? '0px' : css.letterSpacing;
        const m = pen.measureText(line.textContent.trim().toUpperCase());
        return Math.abs(ink(line).left + (m.actualBoundingBoxRight - m.actualBoundingBoxLeft) / 2 - innerWidth / 2);
      });
      const foot = document.querySelector('.fs-emergency-message').getBoundingClientRect();
      return { text: document.querySelector('.fs-emergency-kind').textContent, off: Math.max(0, ...off), wide: word.width / innerWidth, top: word.top, low: foot.top - word.bottom, foot: innerHeight - foot.bottom };
    })()`;
    // The words the box starts with, and the longest message (100).
    const START = 'Please stay in your seats. The event crew is fixing the field and will be done soon.';
    const LONGEST = 'Stay inside, away from the windows. Follow staff directions. We will tell you when it is safe to go.';
    // Older versions took 200 letters. Such a message can still be up after an update.
    const OLD = `${LONGEST} ${LONGEST.slice(0, 99)}`;
    expect([LONGEST.length, OLD.length]).toEqual([100, 200]);
    const found: string[] = [];
    for (const [kind, word, message] of [
      ['hold', 'Hold', 'Matches are on hold. Please stay where you are.'],
      ['evacuate', 'Evacuate', 'Leave the building now by the nearest safe exit. Follow staff directions.'],
      ['shelter', 'Shelter in place', 'Stay inside. Follow staff directions.'],
      ['shelter', 'Shelter in place', LONGEST],
      ['shelter', 'Shelter in place', OLD],
      ['medical', 'Medical', 'Medical response in progress. Keep the area clear.'],
      // Words too long for a line break inside, and never move the big word.
      ['evacuate', 'Evacuate', 'See https://example.org/venue/safety/evacuation-plan-main-hall-and-parking for the way out.'],
      ['evacuate', 'Evacuate', 'W'.repeat(100)],
      ['custom', START, START],
      ['custom', LONGEST, LONGEST],
    ] as const) {
      const shown = states(3, readPack('frc-2026-rebuilt')).emergency!;
      await page.open({ ...shown, state: { ...(shown as any).state, alerts: { emergency: { kind, message }, statusCard: null } } } as never, HD, '', 'timer');
      found.push(...(await check(`emergency, ${kind}, ${message.length}`)));
      const p = await page.run<{ text: string; off: number; wide: number; top: number; low: number; foot: number }>(plate);
      expect(p.text).toBe(word);
      expect(p.off, kind).toBeLessThan(2);
      if (kind !== 'custom') expect(p.wide, kind).toBeGreaterThan(0.6);
      expect(Math.min(p.top, p.low, p.foot), kind).toBeGreaterThanOrEqual(0);
    }
    expect(found).toEqual([]);
  });

  const long = readPack('frc-2026-rebuilt');
  const names = ['Autonomous period with the driver stations', 'Pause', 'Driver controlled period, first half'];
  const packs: Array<[string, number, any]> = [
    ['two teams a side', 2, readPack('ftc-2026-27-biobuzz')],
    ['three teams a side', 3, long],
    ['three teams a side and long period names', 3, { ...long, periods: long.periods.map((p: any, i: number) => ({ ...p, label: names[i] ?? p.label })) }],
  ];
  for (const [what, each, pack] of packs) {
    const names = what.includes('period names');
    for (const s of SCREENS.filter((x) => !names || x.names)) {
      it(`can be read on the ${s.name}, ${what}`, { timeout: 120_000 }, async () => {
        const found: string[] = [];
        for (const name of Object.keys(states(each, pack)).filter((n) => (names ? /^(setting|live, (?!no score))|^final/.test(n) : ONLY.every(([what, on]) => !what.test(n) || on.includes(s.name))))) {
          // Made now, so a posted final is still inside its hold.
          const shown = states(each, pack)[name]!;
          await page.open(shown, HD, s.query, s.page);
          if (shown.events?.length) await page.run(`new Promise((done) => { const look = () => (document.getElementById('clock')?.textContent !== '' ? done() : setTimeout(look, 20)); look(); })`);
          found.push(...(await check(`${s.name}, ${each} a side, ${name}`, s.page === 'display' && !names && /^live(?!.*status card)/.test(name) ? PERIOD_NAMES[pack.packId] : [])));
          if (s.page === 'display') found.push(...(await page.run<string[]>(LINED_UP)).map((p) => `${s.name}, ${each} a side, ${name}: ${p}`));
          if (s.page === 'display' && /playoff|overtime|disqualified/.test(name)) expect(await page.run(ALLIANCES), name).toEqual(s.query ? ['Alliance 7', 'Alliance 8'] : ['Alliance 8', 'Alliance 7']);
          // The Reconnecting band takes 3 s to show, so it is checked once on each screen.
          if (name === 'live, playoff' && each === 3 && !names) {
            await page.drop();
            found.push(...(await check(`${s.name}, ${each} a side, feed lost`)));
          }
        }
        expect(found).toEqual([]);
      });
    }
  }
});
