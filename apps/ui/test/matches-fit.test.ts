/**
 * The Matches page in a real browser at laptop and desk sizes, with the FRC
 * season's seven periods: both scores, the period names, and the buttons are
 * whole. Skipped only where no Chrome or Edge is installed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initialState, packWithRules, startingCrew, type MatchRecord } from '@openarena/domain';
import { CREW_EXAMPLES } from '../../../packages/domain/test/crew-examples.js';
import { findBrowser, startDisplay, type Display } from '../../../surfaces/test/browser.js';
import { PERIOD_NAMES, periodNames, textProblems } from '../../../surfaces/test/text-fit.js';

const ui = fileURLToPath(new URL('..', import.meta.url));
const readPack = (id: string) => JSON.parse(readFileSync(new URL(`../../../packages/schemas/data/packs/${id}.json`, import.meta.url), 'utf8'));

const html = (data: unknown) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${styles}\n#root { display: flex; height: 100vh; }</style></head><body><div id="root"></div><script>window.given = ${JSON.stringify(data).replaceAll('<', '\\u003c')};</script><script type="module">${script.replaceAll('</script', '<\\/script')}</script></body></html>`;

/** A playoff match at an event with a crew: alliances of `each`, the head referee on another device, and what a test changes. */
function crewGiven(at: MatchRecord['state'], each = 4, change: (crew: any, g: ReturnType<typeof given>) => void = () => {}) {
  const g = given(readPack('frc-2026-rebuilt'), each, at);
  const record = g.state.matches.byKey.qm1!;
  record.match = { ...record.match, level: 'final', number: 1 };
  if (at === 'aborted') record.stopped = { at: new Date().toISOString(), role: 'headReferee', device: 'HEAD REFEREE TABLET', driversTold: new Date().toISOString() } as never;
  delete g.state.matches.byKey.qm2;
  g.state.matches.order = ['qm1'];
  const crew = structuredClone(CREW_EXAMPLES[at === 'running' ? 'duringTheMatch' : 'aCard']!.desk) as any;
  crew.match = { ...crew.match, level: 'final', state: at, sides: crew.match.sides.map((s: any, i: number) => ({ ...s, alliance: i + 1, teams: record.match.sides[i]!.teams })) };
  change(crew, g);
  Object.assign(g.replies['/api/match/console'], { crew });
  return g;
}

/** What the page is given: one match on Field 1 in `at`, `each` teams a side, with three-digit scores. */
function given(pack: unknown, each: number, at: MatchRecord['state']) {
  const team = (i: number) => String(99900 + i);
  const sides = ['red', 'blue'].map((id, s) => ({ id, teams: Array.from({ length: each }, (_, i) => team(1 + i + s * each)) }));
  const record = (n: number, state: MatchRecord['state']): MatchRecord => ({
    match: { matchKey: `qm${n}`, level: 'qualification', number: n, fieldId: '1', scheduledStart: '2027-02-06T10:42:00.000-08:00', sides },
    state, isReplay: false, period: null, startedAt: state === 'scheduled' || state === 'loaded' ? null : new Date(Date.now() - 25_000).toISOString(),
  });
  const state = initialState();
  state.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  state.event = { settings: { eventKey: 'demo', name: 'Demo', seasonPackId: 'x', timeZone: 'America/Los_Angeles', hostKind: 'groundworkInHouse', fields: [{ fieldId: '1', label: 'Field 1' }], scorerStations: [], tables: [] } } as never;
  state.matches = { byKey: { qm1: record(1, at), qm2: record(2, 'scheduled') }, order: ['qm1', 'qm2'], onField: { '1': 'qm1' } };
  const names = ['Red scorer', 'Blue scorer', 'Field scorer'];
  const stations = names.map((label, i) => ({ stationId: label, label, side: ['red', 'blue', 'field'][i], lastSeenMsAgo: 400, here: true }));
  const view = { totals: { red: 287, blue: 264 }, blockers: [], missing: [], notFinal: [], differences: [], sentFinal: names, counts: { sentFinal: 3, stations: 3 }, foulsChecked: { byRole: 'headReferee', at: '2027-02-06T10:50:00.000-08:00' } };
  return {
    state,
    desk: { session: { role: 'desk', roles: ['desk'], expiresAt: '2099-01-01T00:00:00.000Z' }, roles: [], screens: [] },
    replies: {
      '/api/pack': { ok: true, pack, stations: [] },
      '/api/review': { ok: true, matchKey: 'qm1', view, stations, restoredAwaitingConfirm: false, nextUnplayed: 'qm2' },
      '/api/match/console': { ok: true, matchKey: 'qm1', state: at, deskDecides: false, stations, start: { missing: [], blockers: [] }, stopped: null },
    },
  };
}

const browser = findBrowser();
let page: Display;
let script = '';
let styles = '';

describe.skipIf(!browser)('the Matches page', () => {
  beforeAll(async () => {
    const built = (await build({
      root: ui, configFile: join(ui, 'vite.config.ts'), logLevel: 'error', base: './',
      build: { write: false, sourcemap: false, minify: false, assetsInlineLimit: 1e9, cssCodeSplit: false, rollupOptions: { input: join(ui, 'test/pages/matches.tsx') } },
    })) as { output: Array<{ type: string; fileName: string; code?: string; source?: string | Uint8Array }> };
    script = built.output.find((o) => o.type === 'chunk')!.code!;
    styles = String(built.output.find((o) => o.fileName.endsWith('.css'))!.source);
    page = await startDisplay(browser!);
  }, 60_000);
  afterAll(async () => {
    await page?.close();
  }, 30_000);

  const packs: Array<[string, number]> = [['frc-2026-rebuilt', 3], ['ftc-2026-27-biobuzz', 2]];
  for (const [id, each] of packs) {
    it(`shows both scores, the period names, and the buttons whole: ${id}`, { timeout: 60_000 }, async () => {
      const found: string[] = [];
      for (const at of ['loaded', 'running', 'underReview'] as const) {
        for (const size of [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
          await page.openHtml(html(given(readPack(id), each, at)), size);
          await page.run(`new Promise((done, fail) => { const from = Date.now(); const look = () => (${at === 'loaded' ? "document.querySelector('.mc-stations')" : "document.querySelector('.mc-rail') && document.querySelector('.mb-half b')"} ? done() : Date.now() - from > 5000 ? fail(new Error('The page never drew.')) : setTimeout(look, 20)); look(); })`);
          if (process.env.LAYOUT_SHOTS) {
            mkdirSync(process.env.LAYOUT_SHOTS, { recursive: true });
            writeFileSync(join(process.env.LAYOUT_SHOTS, `matches-${id}-${at}-${size.width}.png`), await page.screenshot());
          }
          // The page scrolls, so the details are brought into view after the board; no part may be wider than its place.
          const spill = await page.run<string[]>(`[...document.querySelectorAll('.mb :is(.btn, b, small, .mb-teams span), .mc-card .btn')].filter((e) => { const box = e.closest('.mb-tile, .mb-half, .mb-foot, .mb-wait, .mb-plate, .mb-bar, .mc-card').getBoundingClientRect(); const r = e.getBoundingClientRect(); return e.checkVisibility() && (r.right > box.right + 0.5 || r.left < box.left - 0.5); }).map((e) => e.className + ' ' + e.textContent.slice(0, 30) + ' runs past its place')`);
          // The clock plate stands over both halves of the score band, and never over a number.
          const under = await page.run<string[]>(`[...document.querySelectorAll('.mb-half :is(b, small, .mb-teams span)')].filter((e) => { const p = document.querySelector('.mb-plate').getBoundingClientRect(); const r = e.getBoundingClientRect(); return r.right > p.left && r.left < p.right; }).map((e) => e.textContent + ' is under the clock')`);
          const foot = await page.run<boolean>(`document.querySelector('.mb-foot').getBoundingClientRect().bottom <= innerHeight + 0.5`);
          const texts = (await textProblems(page)).filter((p) => p.includes('.mb-'));
          await page.run(`document.querySelector('.mc-card')?.scrollIntoView()`);
          texts.push(...(await textProblems(page)).filter((p) => p.includes('.mc-')), ...under, ...(foot ? [] : ['the next press is below the window']));
          const seen = at === 'loaded' ? PERIOD_NAMES[id]! : await periodNames(page);
          const unnamed = PERIOD_NAMES[id]!.filter((p) => !seen.includes(p)).map((p) => `the rail does not name ${p}`);
          found.push(...[...spill, ...texts, ...unnamed].map((p) => `${at}, ${size.width}: ${p}`));
        }
      }
      expect(found).toEqual([]);
    });
  }

  it('follows match times that change while the page is open', { timeout: 60_000 }, async () => {
    const pack = readPack('frc-2026-rebuilt');
    const data = JSON.stringify(given(pack, 3, 'running')).replaceAll('<', '\\u003c');
    const size = { width: 1366, height: 768 };
    await page.openHtml(`<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${styles}\n#root { display: flex; height: 100vh; }</style></head><body><div id="root"></div><script>window.given = ${data};</script><script type="module">${script.replaceAll('</script', '<\\/script')}</script></body></html>`, size);
    const clock = (text: RegExp) => page.run(`new Promise((done, fail) => { const from = Date.now(); const look = () => (document.querySelector('.mb-plate')?.textContent.match(${text}) ? done() : Date.now() - from > 8000 ? fail(new Error('The clock says ' + document.querySelector('.mb-plate')?.textContent)) : setTimeout(look, 50)); look(); })`);
    await clock(/^\D*2:[01]/);
    const longer = JSON.stringify(packWithRules(pack, { 'match.autoSec': 40, 'match.teleopSec': 200 })).replaceAll('<', '\\u003c');
    await page.run(`(() => { given.replies['/api/pack'].pack = ${longer}; show({ ...given.state, event: { ...given.state.event, rulesSeq: 7 } }); })()`);
    await clock(/^\D*3:[2-4]/);
  });

  /** A question takes no answer right after it comes up (Settle.tsx). */
  const SETTLE = 650;
  const LAPTOP = { width: 1366, height: 768 };
  const open = async (data: unknown, ready: string, name: string) => {
    await page.openHtml(html(data), LAPTOP);
    await page.run(`new Promise((done, fail) => { const from = Date.now(); const look = () => (document.body.innerText.toUpperCase().includes(${JSON.stringify(ready.toUpperCase())}) ? done() : Date.now() - from > 5000 ? fail(new Error('The page never said ' + ${JSON.stringify(ready)} + ': ' + document.body.innerText)) : setTimeout(look, 20)); look(); })`);
    await page.run(`new Promise((done) => setTimeout(done, ${SETTLE}))`);
    if (process.env.LAYOUT_SHOTS) {
      mkdirSync(process.env.LAYOUT_SHOTS, { recursive: true });
      writeFileSync(join(process.env.LAYOUT_SHOTS, `crew-${name}.png`), await page.screenshot());
    }
  };
  const press = (label: string) => page.run(`(() => { const all = [...document.querySelectorAll('button')]; const el = all.filter((x) => x.innerText.trim().toUpperCase() === ${JSON.stringify(label.toUpperCase())}).at(-1); if (!el) throw new Error('No button in ' + all.map((x) => x.innerText).join(' | ')); el.click(); return new Promise((done) => setTimeout(done, SETTLE)); })()`.replace('SETTLE', String(SETTLE)));
  const buttons = () => page.run<string[]>(`[...document.querySelectorAll('button')].map((x) => x.textContent.trim())`);
  const posts = () => page.run<Array<{ path: string; body: any }>>('window.posts');

  it('waits for the head referee on a stopped match, and takes the job over with the PIN', { timeout: 60_000 }, async () => {
    await open(crewGiven('aborted'), 'Waiting for the head referee', 'stopped');
    expect((await buttons()).join('|')).not.toMatch(/Set for replay|Score what was played|Unload/i);
    await press('Take over here…');
    await page.run(`(() => { const i = document.querySelector('#mb-take-over input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '64813'); i.dispatchEvent(new Event('input', { bubbles: true })); return new Promise((done) => setTimeout(done, 100)); })()`);
    await press('Yes, take over');
    expect(await posts()).toEqual([{ path: '/api/head-referee/claim', body: { fieldId: '1', pin: '64813', takeOver: true } }]);
    // With the job here, the desk decides, and nobody asks for an Official as well.
    await open(crewGiven('aborted', 4, (crew) => void (crew.head.holder = 'you')), 'Set for replay', 'stopped-here');
    expect(await buttons()).toEqual(expect.arrayContaining(['Set for replay', 'Score what was played', 'Unload']));
  });

  it('never offers the desk to mark a tablet lost while the head referee has the job', { timeout: 60_000 }, async () => {
    const waits = (crew: any, g: any) => {
      g.replies['/api/review'].view = { ...g.replies['/api/review'].view, missing: ['Red scorer'], sentFinal: [], blockers: ['Waiting for Red scorer. Wait for the entry to sync, or mark the station lost with a reason.'] };
      g.replies['/api/match/console'].stations[0].here = false;
      crew.submit.state = 'open';
    };
    await open(crewGiven('underReview', 3, waits), 'or the head referee presses GO WITHOUT', 'missing');
    expect((await buttons()).join('|')).not.toMatch(/Go on without it|Mark .* lost/i);
    expect(await buttons()).toContain('Take over here…');
  });

  it('shows 0 with a red card in playoffs, whole beside four teams, and never calls a final the last match', { timeout: 60_000 }, async () => {
    const red = (crew: any) => Object.assign(crew.match.sides[0], { score: 0, played: 287 });
    await open(crewGiven('underReview', 4, red), 'Played 287', 'red-card');
    expect(await page.run(`document.querySelector('.mb-half b').textContent`)).toBe('0');
    const over = `(() => { const out = []; const p = document.querySelector('.mb-plate').getBoundingClientRect(); const band = document.querySelector('.mb-band').getBoundingClientRect(); for (const half of document.querySelectorAll('.mb-half')) { const all = [...half.querySelectorAll(':scope > small, b, .mb-red, .mb-teams span')]; all.forEach((e, i) => { const r = e.getBoundingClientRect(); if (r.right > p.left && r.left < p.right) out.push(e.textContent + ' is under the clock'); if (r.bottom > band.bottom + 0.5) out.push(e.textContent + ' is below the band'); for (const o of all.slice(i + 1)) { const q = o.getBoundingClientRect(); if (Math.min(r.right, q.right) - Math.max(r.left, q.left) > 1 && Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > 1) out.push(e.textContent + ' over ' + o.textContent); } }); } return out; })()`;
    expect(await page.run(over)).toEqual([]);
    expect(await page.run('document.body.innerText')).not.toMatch(/last match/i);
    await open(crewGiven('running'), 'Not known yet', 'final-runs');
    expect(await page.run(over)).toEqual([]);
    expect(await page.run('document.body.innerText')).not.toMatch(/last match/i);
    await open(crewGiven('loaded'), 'Start', 'four-loaded');
    expect(await page.run(over)).toEqual([]);
  });

  it('finishes a post that a full disk cut short', { timeout: 60_000 }, async () => {
    const g = crewGiven('posted', 3, (crew, x) => {
      Object.assign(crew, { canPost: true, submit: { state: 'posted', fingerprint: 'abc', at: null } });
      x.state.matches.onField = { '1': null };
      x.state.crew = { setup: {} } as never;
    });
    await open(g, 'Finish the post of', 'cut-post');
    await press((await buttons()).find((x) => /^Finish the post/i.test(x))!);
    expect(await posts()).toEqual([{ path: '/api/review/post', body: { matchKey: 'qm1', fingerprint: 'abc' } }]);
  });

  it('asks before it frees a working tablet, and not during a match', { timeout: 60_000 }, async () => {
    const seat = (seatId: string, label: string, link: string) => ({ seatId, role: 'referee', label, name: null, link, lastSeenMsAgo: 500 });
    const crewPage = (closed: string | null) => {
      const g = crewGiven('loaded', 3);
      const field = { fieldId: '1', label: 'Field 1', seats: [seat('ref1', 'RED NEAR', 'here'), seat('ref2', 'RED FAR', 'lost')], referees: [], now: [], next: null, rotation: { qualification: 2, playoff: 2, direction: 'clockwise' }, closed, head: { mode: 'tablet', holder: 'nobody', link: 'never', lastSeenMsAgo: null } };
      const pack = readPack('frc-2026-rebuilt');
      const setup = startingCrew('frc', pack, ['1']);
      return { ...g, crewPage: true, replies: { ...g.replies, '/api/crew': { ok: true, setup, starting: setup, pinSet: true, foulRecord: 'full', foulRecordLocked: false, countOnlyAllowed: true, seats: [], referees: [], fields: [field] } } };
    };
    const free = (i: number) => page.run<boolean>(`(() => { const el = [...document.querySelectorAll('.crew-seat button')].filter((x) => x.innerText.trim().toUpperCase() === 'FREE')[${i}]; el.click(); return new Promise((done) => setTimeout(() => done(el.disabled), ${SETTLE})); })()`);
    await open(crewPage(null), 'RED NEAR', 'free');
    await free(0);
    expect(await posts()).toEqual([]);
    await press('Free it');
    expect(await posts()).toEqual([{ path: '/api/crew/free', body: { seatId: 'ref1' } }]);
    await open(crewPage('Places change between matches.'), 'RED NEAR', 'free-closed');
    expect(await free(0)).toBe(true);
    expect(await posts()).toEqual([]);
    // One with no link can be replaced at any time.
    expect(await free(1)).toBe(false);
    expect(await posts()).toEqual([{ path: '/api/crew/free', body: { seatId: 'ref2' } }]);
  });
});
