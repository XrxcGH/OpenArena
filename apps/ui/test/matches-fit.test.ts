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
import { initialState, packWithRules, type MatchRecord } from '@openarena/domain';
import { findBrowser, startDisplay, type Display } from '../../../surfaces/test/browser.js';
import { PERIOD_NAMES, periodNames, textProblems } from '../../../surfaces/test/text-fit.js';

const ui = fileURLToPath(new URL('..', import.meta.url));
const readPack = (id: string) => JSON.parse(readFileSync(new URL(`../../../packages/schemas/data/packs/${id}.json`, import.meta.url), 'utf8'));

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
        const data = JSON.stringify(given(readPack(id), each, at)).replaceAll('<', '\\u003c');
        for (const size of [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
          await page.openHtml(`<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${styles}\n#root { display: flex; height: 100vh; }</style></head><body><div id="root"></div><script>window.given = ${data};</script><script type="module">${script.replaceAll('</script', '<\\/script')}</script></body></html>`, size);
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
});
