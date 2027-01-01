/**
 * The whole desk in a real browser, with real presses of the mouse: a double tap never answers the question it opened,
 * a menu knows the field a person came from, no bar covers another, and a core that is silent shows on the page.
 * Skipped only where no Chrome or Edge is installed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blankEvent, initialState, type MatchRecord } from '@openarena/domain';
import { findBrowser, startDisplay, type Display } from '../../../surfaces/test/browser.js';

const ui = fileURLToPath(new URL('..', import.meta.url));
const readPack = (id: string) => JSON.parse(readFileSync(new URL(`../../../packages/schemas/data/packs/${id}.json`, import.meta.url), 'utf8'));
const SIZE = { width: 1366, height: 768 };
const GIB = 1024 ** 3;

/** An FTC event with one match in `at` on Field 1. */
function given(at: MatchRecord['state'], replies: Record<string, unknown> = {}) {
  const team = (i: number) => String(99900 + i);
  const sides = ['red', 'blue'].map((id, s) => ({ id, teams: [team(1 + s * 2), team(2 + s * 2)] }));
  const record = (n: number, state: MatchRecord['state']): MatchRecord => ({
    match: { matchKey: `qm${n}`, level: 'qualification', number: n, fieldId: '1', scheduledStart: '2027-02-06T10:42:00.000-08:00', sides },
    state, isReplay: false, period: null, startedAt: ['scheduled', 'loaded'].includes(state) ? null : new Date(Date.now() - 25_000).toISOString(),
  });
  const state = initialState();
  state.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  const settings = { eventKey: 'demo', name: 'Demo', programId: 'ftc', seasonPackId: 'x', timeZone: 'America/Los_Angeles', hostKind: 'groundworkInHouse', fields: [{ fieldId: '1', label: 'Field 1' }], scorerStations: [], tables: [] };
  state.event = { settings } as never;
  const numbers = [1, 2, 3, 4].map(team);
  state.teams = { byNumber: Object.fromEntries(numbers.map((number) => [number, { number, displayName: `Team ${number}`, shortName: '', pronunciation: '', city: '', region: '', pitLocation: '' }])), order: numbers };
  const first = record(1, at);
  if (at === 'aborted') first.stopped = { at: new Date().toISOString(), role: 'desk', device: 'DESK', driversTold: new Date().toISOString() } as never;
  state.matches = { byKey: { qm1: first, qm2: record(2, 'scheduled') }, order: ['qm1', 'qm2'], onField: { '1': 'qm1' } };
  const stations = ['Red scorer', 'Blue scorer', 'Field scorer'].map((label, i) => ({ stationId: label, label, side: ['red', 'blue', 'field'][i], lastSeenMsAgo: 400, here: true }));
  const view = { totals: { red: 87, blue: 64 }, blockers: [], missing: [], notFinal: [], differences: [], sentFinal: stations.map((s) => s.label), counts: { sentFinal: 3, stations: 3 }, foulsChecked: { byRole: 'headReferee', at: '2027-02-06T10:50:00.000-08:00' } };
  const desk = {
    version: 'test', dataDir: 'data', event: { ...blankEvent(), ...settings, wizardCompletedAt: '2026-01-01T00:00:00Z' }, teams: Object.values(state.teams.byNumber),
    programs: [{ programId: 'ftc', displayName: 'FTC', fieldSystems: [], teamNumberRule: 'digits', teamNumberPattern: '^\\d+$' }], packs: [],
    app: { port: 8911, bindings: [], experimental: { ftcRobotControlUnverified: false } }, adminCode: { set: true, isDefault: false },
    roles: [], session: { role: 'admin', roles: ['admin', 'desk', 'official'], expiresAt: '2099-01-01T00:00:00Z' }, sessions: [], screens: [{ kind: 'display' }, { kind: 'score' }, { kind: 'ref' }],
    lan: { port: 8911, loopbackUrl: 'http://127.0.0.1:8911/', endpoints: [], interfaces: [], tls: null, restartNeeded: false, restartReasons: [] }, sources: [],
    health: { startedAt: '2026-01-01T00:00:00Z', lastSeq: 10, logOk: true, loopLagMs: 1, maxLoopLagMs: 4, diskFreeBytes: 50 * GIB, diskTotalBytes: 100 * GIB, screensConnected: 3, lastBackupAt: null, restarts: 0 },
    wizard: { needed: false, missing: [] },
  };
  return {
    state, desk,
    replies: {
      '/api/pack': { ok: true, pack: readPack('ftc-2026-27-biobuzz'), stations: [] },
      '/api/crowd/strip': { ok: true, now: Date.now(), autopilot: false, failed: false, clock: false, busy: true, on: { kind: 'match', id: null, base: null, match: 'qm1', until: null }, then: null, paused: null, held: null, hold: false, ceremony: null, normalUntil: null, waits: null, next: null, late: null },
      '/api/agree': { ok: true, questions: [], no: {}, tablet: 'none', pinSet: true },
      '/api/recount': { ok: true, waits: null, choices: [], alliances: null, behind: false },
      '/api/review': { ok: true, matchKey: 'qm1', view, stations, restoredAwaitingConfirm: false, nextUnplayed: 'qm2' },
      '/api/match/console': { ok: true, matchKey: 'qm1', state: at, deskDecides: false, stations, start: { missing: [], blockers: [] }, stopped: null },
      ...replies,
    },
  };
}

const browser = findBrowser();
let page: Display;
let script = '';
let styles = '';

/** Where the middle of a button is, by its words. The last one, as a dialog is drawn after the page. */
const spot = (label: string) =>
  page.run<{ x: number; y: number }>(`(() => { const all = [...document.querySelectorAll('button, [role=menuitem]')].filter((e) => { const r = e.getBoundingClientRect(); return e.checkVisibility() && r.top >= 0 && r.bottom <= innerHeight; }); const el = all.filter((e) => e.textContent.trim().toUpperCase() === ${JSON.stringify(label.toUpperCase())}).at(-1); if (!el) throw new Error('No ' + ${JSON.stringify(label)} + ' in ' + all.map((e) => e.innerText).join(' | ')); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
const wait = (ms: number) => page.run(`new Promise((done) => setTimeout(done, ${ms}))`);
const until = (ready: string) => page.run(`new Promise((done, fail) => { const from = Date.now(); const look = () => { let ok = false; try { ok = ${ready}; } catch {} ok ? done() : Date.now() - from > 8000 ? fail(new Error('Never: ' + ${JSON.stringify(ready)} + ' in ' + document.body.innerText.slice(0, 900))) : setTimeout(look, 20); }; look(); })`);
const posts = () => page.run<Array<{ path: string; body: any }>>('window.posts');
const shot = async (name: string) => {
  if (!process.env.LAYOUT_SHOTS) return;
  mkdirSync(process.env.LAYOUT_SHOTS, { recursive: true });
  writeFileSync(join(process.env.LAYOUT_SHOTS, `desk-${name}.png`), await page.screenshot());
};
const go = async (name: string) => page.run(`(() => { const el = [...document.querySelectorAll('.nav-item')].find((e) => e.textContent.trim().startsWith(${JSON.stringify(name)})); if (!el) throw new Error([...document.querySelectorAll('.nav-item')].map((e) => e.textContent).join('|')); el.click(); })()`);
const open = async (data: unknown, on = 'Matches', ready = "document.querySelector('.mb-foot')") => {
  await page.openHtml(`<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${styles}</style></head><body><div id="root"></div><script>window.given = ${JSON.stringify(data).replaceAll('<', '\\u003c')};</script><script type="module">${script.replaceAll('</script', '<\\/script')}</script></body></html>`, SIZE);
  await until("document.querySelector('.nav-item')");
  await go(on);
  await until(`Boolean(${ready})`);
  await wait(700);
};
const covers = (dialog: string) => `(({ x, y }) => [...document.querySelectorAll('${dialog} .modal-actions button')].filter((b) => { const r = b.getBoundingClientRect(); return x > r.left && x < r.right && y > r.top && y < r.bottom; }).map((b) => b.innerText))`;

describe.skipIf(!browser)('the desk window', () => {
  beforeAll(async () => {
    const built = (await build({
      root: ui, configFile: join(ui, 'vite.config.ts'), logLevel: 'error', base: './',
      build: { write: false, sourcemap: false, minify: false, assetsInlineLimit: 1e9, cssCodeSplit: false, rollupOptions: { input: join(ui, 'test/pages/app.tsx') } },
    })) as { output: Array<{ type: string; fileName: string; code?: string; source?: string | Uint8Array }> };
    script = built.output.find((o) => o.type === 'chunk')!.code!;
    styles = String(built.output.find((o) => o.fileName.endsWith('.css'))!.source);
    page = await startDisplay(browser!);
  }, 90_000);
  afterAll(async () => {
    await page?.close();
  }, 30_000);

  // What opens each question, and its answer.
  const asks: Array<[MatchRecord['state'], string, string, string]> = [
    ['underReview', 'Commit score…', 'Yes, commit it', '/api/review/commit'],
    ['running', 'End early…', 'End match', '/api/match/end'],
  ];
  for (const [at, opener, answer, path] of asks)
    it(`a double tap on ${opener} only asks`, { timeout: 60_000 }, async () => {
      await open(given(at));
      const p = await spot(opener);
      await page.mouse(p.x, p.y, 2);
      await wait(150);
      expect(await page.run(`document.querySelectorAll('[role=dialog]').length`)).toBe(1);
      expect(await page.run(`${covers('[role=dialog]')}(${JSON.stringify(p)})`)).toEqual([]);
      const yes = await spot(answer);
      await page.mouse(yes.x, yes.y, 1);
      expect((await posts()).map((x) => x.path)).not.toContain(path);
      await wait(650);
      await shot(`asks-${at}`);
      await page.mouse(yes.x, yes.y, 1);
      await until(`window.posts.some((x) => x.path === '${path}')`);
      // The scores that the question showed go with the yes, so the core refuses it when they changed.
      if (at === 'underReview') expect((await posts()).find((x) => x.path === path)!.body.totals).toEqual({ red: 87, blue: 64 });
    });

  it('keeps three teams of a side in one row beside scores of 100 and more', { timeout: 60_000 }, async () => {
    const g = given('committed');
    const { sides } = g.state.matches.byKey.qm1!.match;
    sides.forEach((s, i) => (s.teams = [1, 2, 3].map((t) => String(25500 + i * 3 + t))));
    for (const scores of [[66, 113], [188, 188]]) {
      g.state.scoring.results = {
        qm1: {
          matchKey: 'qm1', eventId: 'qm1', official: true, source: 'openarena', result: { winner: 'blue', tie: false }, breakdown: { sides: {}, field: {} }, committedAt: '2027-02-06T10:42:30.000-08:00',
          sides: sides.map((s, i) => ({ ...s, score: scores[i], disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} })),
        },
      } as never;
      await open(g);
      for (const width of [1920, 1366, 1361, 1360, 1280]) {
        await page.resize({ width, height: 768 });
        await wait(150);
        const band = await page.run<{ scores: string[]; rows: number[] }>(`(() => { const half = [...document.querySelectorAll('.mb-half')]; return { scores: half.map((h) => h.querySelector('b').textContent), rows: half.map((h) => new Set([...h.querySelectorAll('.mb-teams > span')].map((e) => Math.round(e.getBoundingClientRect().top))).size) }; })()`);
        expect(band, `${width} px`).toEqual({ scores: scores.map(String), rows: [1, 1] });
      }
      await page.resize(SIZE);
      await wait(150);
      await shot(`score-${scores.join('-')}`);
    }
  });

  it('says who everybody waits for after a match above the footer', { timeout: 60_000 }, async () => {
    await open(given('scoring'));
    await until("document.querySelector('.mb-wait')");
    await shot('waiting-first');
    const at = await page.run<{ bottom: number; foot: number; first: boolean }>(`(() => { const w = document.querySelector('.mb-wait'); return { bottom: w.getBoundingClientRect().bottom, foot: document.querySelector('.mb-foot').getBoundingClientRect().top, first: w === document.querySelector('.mb-body').firstElementChild }; })()`);
    expect(at.first).toBe(true);
    expect(at.bottom).toBeLessThan(at.foot);
  });

  it('never puts an answer under the finger, wherever the opener stands', { timeout: 60_000 }, async () => {
    await open(given('underReview'));
    const p = await spot('Commit score…');
    await page.mouse(p.x, p.y, 1);
    await wait(500);
    const yes = await spot('Yes, commit it');
    await wait(300);
    await page.mouse((await spot('Go back')).x, yes.y, 1);
    await until("!document.querySelector('[role=dialog]')");
    // Emergency opens a dialog from the top of the window; the middle of it is where its answers are.
    await page.run(`(() => { const b = document.querySelector('.connbar-emergency'); b.style.cssText = 'position:fixed;left:${yes.x - 60}px;top:${yes.y - 20}px;min-width:0;width:120px;'; })()`);
    await page.mouse(yes.x, yes.y, 2);
    await wait(500);
    expect(await page.run(`document.querySelectorAll('[role=dialog]').length`)).toBe(1);
    expect(await page.run(`${covers('[role=dialog]')}(${JSON.stringify(yes)})`)).toEqual([]);
  });

  it('marks a made-up event on every page, over a dialog too, with Stop All in view, and never a real one', { timeout: 120_000 }, async () => {
    const real = given('running');
    (real.desk.event as { name: string }).name = 'SIMULATION day';
    await open(real);
    expect(await page.run(`document.querySelectorAll('.sim-band').length`)).toBe(0);
    const g = given('running');
    await open({ ...g, desk: { ...g.desk, simulation: true } });
    /** The band is on top across the whole width, and Stop All is all in the window with nothing over it. */
    const seen = () => page.run(`(() => { const on = (el, x, y) => { const t = document.elementFromPoint(x, y); return t === el || el.contains(t); }; const b = document.querySelector('.sim-band'); const r = b.getBoundingClientRect(); const s = [...document.querySelectorAll('.connbar-stop-all')].find((e) => e.checkVisibility()); const q = s.getBoundingClientRect(); return { band: r.top === 0 && r.left === 0 && r.width === innerWidth && b.scrollWidth <= b.clientWidth && [5, innerWidth / 2, innerWidth - 5].every((x) => on(b, x, r.height / 2)), under: q.top >= r.bottom, stop: q.left >= 0 && q.right <= innerWidth && q.bottom <= innerHeight && (document.querySelector('[role=dialog]') !== null || on(s, q.left + q.width / 2, q.top + q.height / 2)) }; })()`);
    const good = { band: true, under: true, stop: true };
    const names = await page.run<string[]>(`[...document.querySelectorAll('.nav-item')].map((e) => e.textContent.trim())`);
    expect(names.length).toBeGreaterThan(5);
    for (const size of [{ width: 1024, height: 680 }, SIZE, { width: 1600, height: 960 }]) {
      await page.resize(size);
      await wait(200);
      for (let i = 0; i < names.length; i += 1) {
        await page.run(`document.querySelectorAll('.nav-item')[${i}].click()`);
        await wait(60);
        expect(await seen(), `${names[i]} at ${size.width}`).toEqual(good);
      }
      await page.run(`document.querySelector('.connbar-emergency').click()`);
      await until("document.querySelector('[role=dialog]')");
      await wait(400);
      expect(await seen(), `dialog at ${size.width}`).toEqual(good);
      // What dims the page starts right below the title bar, so its menus stay in reach.
      expect(await page.run(`document.querySelector('.modal-backdrop').getBoundingClientRect().top - document.querySelector('.titlebar').getBoundingClientRect().bottom`)).toBe(0);
      await shot(`simulation-${size.width}`);
      await page.run(`[...document.querySelectorAll('[role=dialog] button')].find((b) => /^(cancel|go back|close)/i.test(b.textContent.trim())).click()`);
      await until("!document.querySelector('[role=dialog]')");
    }
    await page.resize(SIZE);
  });

  it('never delays a stop', { timeout: 60_000 }, async () => {
    await open(given('running'));
    const p = await spot('Stop All');
    await page.mouse(p.x, p.y, 1);
    await wait(50);
    expect((await posts()).map((x) => x.path)).toContain('/api/robot/stop-all');
  });

  it('says that one press stops 2 matches while two run, in the same place and size, and presses once with no question', { timeout: 90_000 }, async () => {
    const g = given('running');
    Object.assign(g.desk.programs[0]!, { robotControl: { offered: false, notOffered: null } });
    await open(g);
    const button = () => page.run<{ words: string; box: number[]; cut: boolean }>(`(() => { const b = document.querySelector('.connbar-stop-all'); const r = b.getBoundingClientRect(); return { words: b.innerText.replace(/\\s+/g, ' ').trim(), box: [r.left, r.top, r.width, r.height].map(Math.round), cut: b.scrollWidth > b.clientWidth || b.scrollHeight > b.clientHeight }; })()`);
    const run = async (state: string, words: string) => {
      await page.run(`void (window.given.state.matches.byKey.qm2.state = '${state}')`);
      await until(`document.querySelector('.connbar-stop-all').innerText.replace(/\\s+/g, ' ').trim() === '${words}'`);
    };
    for (const width of [1366, 1024, 800]) {
      await page.resize({ width, height: 768 });
      await run('scheduled', 'STOP MATCH');
      await wait(300);
      const one = await button();
      await run('running', 'STOP 2 MATCHES');
      await wait(300);
      await shot(`stop-2-${width}`);
      expect(await button(), String(width)).toEqual({ ...one, words: 'STOP 2 MATCHES', cut: false });
    }
    await page.resize(SIZE);
    await wait(300);
    await page.run(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', code: 'KeyA', shiftKey: true, bubbles: true }))`);
    await until("document.querySelector('[role=dialog] .btn.stop').textContent.trim() === 'Stop 2 matches'");
    const p = await page.run<{ x: number; y: number }>(`(() => { const r = document.querySelector('.connbar-stop-all').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await page.mouse(p.x, p.y, 1);
    await wait(50);
    expect((await posts()).map((x) => x.path)).toEqual(['/api/robot/stop-all']);
  });

  it('a double tap on an answer of Emergency never answers or closes the dialog under it, and the Stop All in that one never waits', { timeout: 60_000 }, async () => {
    await open(given('running'));
    await page.run(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', code: 'KeyA', shiftKey: true, bubbles: true }))`);
    await until("document.querySelector('[role=dialog]')");
    const at = await spot('Emergency');
    await page.mouse(at.x, at.y, 1);
    await wait(700);
    const cancel = await spot('Cancel');
    await page.mouse(cancel.x, cancel.y, 2);
    const stop = await page.run<{ x: number; y: number }>(`(() => { const r = document.querySelector('[role=dialog] .btn.stop').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await page.mouse(stop.x, stop.y, 1);
    await wait(100);
    expect(await page.run(`[...document.querySelectorAll('[role=dialog]')].map((d) => d.getAttribute('aria-label'))`)).toEqual(['Abort Q1?']);
    expect((await posts()).map((x) => x.path)).toEqual(['/api/robot/stop-all']);
  });

  it('Emergency opens also while another dialog has failed', { timeout: 60_000 }, async () => {
    await open(given('loaded'));
    // Only the status card asks for these words.
    await page.run(`(() => { const keys = Object.keys; Object.keys = (o) => { if (o && o.lunch && o.fieldReset) throw new Error('the status card failed'); return keys(o); }; })()`);
    await page.run(`[...document.querySelectorAll('.tb-menu-btn')].find((b) => b.textContent.trim() === 'Event').click()`);
    await until("document.querySelector('[role=menu]')");
    const card = await spot('Show a status card…');
    await page.mouse(card.x, card.y, 1);
    await until("document.body.innerText.includes('A dialog stopped working')");
    const at = await spot('Emergency');
    await page.mouse(at.x, at.y, 1);
    await wait(700);
    const raise = await spot('Raise banner');
    await page.mouse(raise.x, raise.y, 1);
    await until("window.posts.some((x) => x.path === '/api/emergency/raise')");
  });

  it('keeps Stop All at the far right, also when nothing else can be drawn', { timeout: 60_000 }, async () => {
    await open(given('loaded'));
    const right = `(() => { const all = [...document.querySelectorAll('.connbar-stop-slot button')]; const stop = document.querySelector('.connbar-stop-all').getBoundingClientRect(); return { last: all.at(-1).className.includes('stop-all'), left: Math.round(stop.left), right: Math.round(stop.right) }; })()`;
    const before = await page.run<{ last: boolean }>(right);
    expect(before.last).toBe(true);
    await shot('loaded');
    await page.run(`window.fetch = async () => { throw new Error('gone'); }`);
    await until("document.querySelector('.standby')");
    expect(await page.run(right)).toEqual(before);
  });

  it('Edit, Paste is on after a real press on the menu, and off beside every field', { timeout: 60_000 }, async () => {
    await open(given('loaded'), 'Teams', "document.querySelector('.page input')");
    const field = await page.run<{ x: number; y: number }>(`(() => { const el = [...document.querySelectorAll('.page input')].find((e) => e.checkVisibility() && ['text', 'search', ''].includes(e.type) && !e.disabled); el.id = 'the-field'; const r = el.getBoundingClientRect(); return { x: r.left + 10, y: r.top + r.height / 2 }; })()`);
    await page.mouse(field.x, field.y, 1);
    expect(await page.run('document.activeElement.id')).toBe('the-field');
    const edit = await spot('Edit');
    await page.mouse(edit.x, edit.y, 1);
    await until("document.querySelector('[role=menu]')");
    const item = (words: string) => `[...document.querySelectorAll('[role=menu] button')].find((e) => e.innerText.includes('${words}'))`;
    expect(await page.run(`${item('Select all')}.disabled`)).toBe(false);
    expect(await page.run(`${item('Paste')}.innerText`)).toContain('Press Ctrl+V in this browser');
    await shot('edit-menu');
    await page.run(`${item('Select all')}.click()`);
    expect(await page.run('document.activeElement.id')).toBe('the-field');
    // A press beside every field leaves it.
    const beside = await page.run<{ x: number; y: number }>(`(() => { const r = document.querySelector('.page h1').getBoundingClientRect(); return { x: r.left + 5, y: r.top + r.height / 2 }; })()`);
    await page.mouse(beside.x, beside.y, 1);
    await wait(400);
    await page.mouse(edit.x, edit.y, 1);
    await until("document.querySelector('[role=menu]')");
    expect(await page.run(`${item('Select all')}.disabled`)).toBe(true);
    await shot('edit-menu-off');
  });

  it('never covers the red strip of a stopped match, also while a message shows', { timeout: 60_000 }, async () => {
    await open(given('aborted', { '/api/robot/stop-all': { ok: true, stops: [], aborted: ['qm1'], overrides: ['qm1'] } }));
    const covered = `(() => { const w = document.querySelector('.mb-wait').getBoundingClientRect(); const f = document.querySelector('.mb-foot').getBoundingClientRect(); return [Math.max(0, Math.round(w.bottom - f.top)), Math.max(0, Math.round(f.bottom - document.querySelector('.page-wrap').getBoundingClientRect().bottom))]; })()`;
    expect(await page.run(covered)).toEqual([0, 0]);
    const p = await spot('Stop All');
    await page.mouse(p.x, p.y, 1);
    await until("document.querySelector('.toast')");
    await wait(600);
    await shot('stopped');
    expect(await page.run(covered)).toEqual([0, 0]);
    // What comes next can be pressed too.
    expect(await page.run(`(() => { const top = document.querySelector('.mb-foot').getBoundingClientRect().top; return [...document.querySelectorAll('.mb-decide .btn')].filter((b) => b.getBoundingClientRect().bottom > top).map((b) => b.innerText); })()`)).toEqual([]);
    expect(await page.run(`document.querySelector('.toast').innerText`)).toContain('Tell every drive team to stop its robot now.');
  });

  it('Correct score opens the form with that match chosen, in view', { timeout: 60_000 }, async () => {
    const g = given('committed');
    const result = (matchKey: string) => ({
      matchKey, eventId: matchKey, official: true, source: 'openarena', result: { winner: 'red', tie: false }, breakdown: { sides: {}, field: {} }, committedAt: '2027-02-06T10:42:30.000-08:00',
      sides: g.state.matches.byKey[matchKey]!.match.sides.map((s, i) => ({ ...s, score: 87 - i * 23, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} })),
    });
    // A later match has a result too: the form must not start on that one.
    g.state.matches.byKey.qm2!.state = 'posted';
    g.state.scoring.results = { qm1: result('qm1'), qm2: result('qm2') } as never;
    await open(g);
    const p = await spot('Correct score');
    await page.mouse(p.x, p.y, 1);
    await until("document.activeElement.tagName === 'SELECT'");
    await wait(400);
    await shot('correct');
    const at = await page.run<{ value: string; top: number }>(`(() => { const s = document.activeElement; return { value: s.value, top: s.getBoundingClientRect().top }; })()`);
    expect(at.value).toBe('qm1');
    expect(at.top).toBeGreaterThan(90);
    expect(at.top).toBeLessThan(400);
    // At an event with a crew the core asks for the head referee's PIN. It goes with the next press, and only once.
    await page.run("window.given.replies['/api/correction'] = { ok: false, status: 403, code: 'pinNeeded', says: 'The head referee types their PIN for this.' }");
    await page.run(`document.querySelector('[aria-label^="Disqualify "]').click()`);
    const type = (find: string, text: string) => page.run(`(() => { const e = ${find}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${JSON.stringify(text)}); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await type("[...document.querySelectorAll('input')].find((e) => e.size === 56)", 'Seen on video');
    const save = "[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Correct the score')";
    await page.run(`${save}.click()`);
    const pin = "document.querySelector('.page input[type=password]')";
    await until(pin);
    expect(await page.run(`${save}.disabled`)).toBe(true);
    await shot('correct-pin');
    await type(pin, '24680');
    await page.run("window.given.replies['/api/correction'] = { ok: true }");
    await page.run(`${save}.click()`);
    await until(`!${pin}`);
    const sent = (await posts()).filter((x) => x.path === '/api/correction').map((x) => x.body.pin);
    expect(sent).toEqual([undefined, '24680']);
  });

  it('a double tap on LEFT in the roll call only asks', { timeout: 60_000 }, async () => {
    const g = given('posted');
    g.state.matches.onField = { '1': null } as never;
    g.state.matches.byKey.qm2!.state = 'posted';
    const all = Array.from({ length: 12 }, (_, i) => String(99901 + i));
    g.state.teams = { byNumber: Object.fromEntries(all.map((number) => [number, { ...g.state.teams.byNumber['99901']!, number }])), order: all };
    g.state.rankings.standings = { asOfMatch: 'qm2', official: true, randomSeed: 's', rows: all.map((team, i) => ({ rank: i + 1, team, matchesCounted: 3, wins: 1, losses: 1, ties: 1, rankingScore: 12 - i, tiebreakers: {} })) } as never;
    await open(g, 'Alliances and playoffs', "document.querySelector('.ps-rt .lv')");
    const p = await page.run<{ x: number; y: number }>(`(() => { const r = document.querySelector('.ps-rt .lv').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await page.mouse(p.x, p.y, 2);
    await wait(150);
    await shot('roll-call');
    expect(await posts()).toEqual([]);
    // NO stands where LEFT stood; the answer is beside it.
    expect(await page.run(`document.elementFromPoint(${p.x}, ${p.y}).closest('button').innerText.trim()`)).toBe('NO');
    // A slow person who presses YES never marks that team HERE.
    const yes = await page.run<{ x: number; y: number }>(`(() => { const r = document.querySelector('.ps-rt.sure button').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await wait(5500);
    await page.mouse(yes.x, yes.y, 1);
    await wait(300);
    expect((await posts()).map((x) => x.body.state)).toEqual(['left']);
  });

  it('says within a few seconds that the core is silent, and takes it back with the next answer', { timeout: 60_000 }, async () => {
    await open(given('running'));
    expect(await page.run(`document.querySelector('.statusbar').innerText`)).toContain('Saving works');
    await page.run('window.given.hang = true');
    await until("document.querySelector('.statusbar').innerText.includes('is not answering')");
    await shot('silent');
    expect(await page.run(`document.querySelector('.statusbar').innerText`)).not.toContain('Saving works');
    expect(await page.run('document.body.innerText')).toContain('Nothing you press is confirmed.');
    // The match stays on the page, and so does Stop All. A browser keeps six questions open: some room is left for a stop.
    expect(await page.run(`Boolean(document.querySelector('.mb-foot') && document.querySelector('.connbar-stop-all'))`)).toBe(true);
    await wait(3000);
    expect(await page.run<number>('window.asked')).toBeLessThan(6);
    await page.run('window.given.hang = false');
    await until("document.querySelector('.statusbar').innerText.includes('Saving works')");
  });

  it('leaves room for a stop on every page while the core is silent, also with two fields in review', { timeout: 90_000 }, async () => {
    const two = given('underReview');
    const other = structuredClone(two.state.matches.byKey.qm1!);
    Object.assign(other.match, { matchKey: 'qm3', number: 3, fieldId: '2' });
    two.state.matches.byKey.qm3 = other;
    two.state.matches.order.push('qm3');
    two.state.matches.onField['2'] = 'qm3';
    const fields = [{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'Field 2' }];
    Object.assign(two.state.event.settings!, { fields });
    Object.assign(two.desk.event, { fields });
    const pages: Array<[ReturnType<typeof given>, string]> = [[two, 'Matches'], [given('running'), 'Robot control'], [given('running'), 'Pits'], [given('running'), 'Event']];
    const most: Record<string, number> = {};
    for (const [g, name] of pages) {
      await open(g, name, "document.querySelector('.page h1, .mb-foot, .page')");
      await page.run('window.given.hang = true');
      await wait(7000);
      most[name] = await page.run<number>('window.asked');
    }
    expect(Object.entries(most).filter(([, n]) => n > 5)).toEqual([]);
  });

  it('keeps the robot page and what is typed in it while the link is lost', { timeout: 60_000 }, async () => {
    const panel = { setting: { value: 'test' }, badge: null, unverified: 'Experimental and unverified.', benchTestsPending: [], transport: 'sim', stations: [], says: [], bench: null, hub: null };
    await open(given('loaded', { '/api/robot': panel }), 'Robot control', "document.querySelector('.robot-view-switch')");
    await page.run("window.part = document.querySelector('.robot-view-switch'); null");
    await page.run('window.given.hang = true');
    await until("document.querySelector('.standby')?.checkVisibility()");
    await page.run('window.given.hang = false');
    await until("!document.querySelector('.standby') && document.querySelector('.robot-view-switch')?.checkVisibility()");
    expect(await page.run("document.querySelector('.robot-view-switch') === window.part")).toBe(true);
  });

  it('asks for the desk again when one question never got an answer', { timeout: 60_000 }, async () => {
    await open(given('loaded'));
    await page.run(`window.given.deaf = '/api/desk'`);
    await wait(3500);
    await page.run(`(() => { window.given.deaf = ''; window.given.desk.version = 'later'; })()`);
    await page.run(`new Promise((done, fail) => { const from = Date.now(); const look = () => (document.querySelector('.statusbar').innerText.includes('later') ? done() : Date.now() - from > 15000 ? fail(new Error(document.querySelector('.statusbar').innerText)) : setTimeout(look, 50)); look(); })`);
  });

  it('gives the time of the last answer by the clock of the core', { timeout: 60_000 }, async () => {
    const g = given('running');
    const ahead = 3 * 3_600_000;
    await open({ ...g, ahead });
    await wait(1500);
    await page.run('window.given.hang = true');
    await until("document.body.innerText.includes('This page shows how things were at')");
    const at = new Date(Date.now() + ahead).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric' }).replace(/\s/g, ' ');
    const [hour, half] = at.split(' ');
    expect(await page.run<string>("document.body.innerText.match(/how things were at [^.]*/)[0]")).toMatch(new RegExp(`at ${hour}:\\d\\d.*${half}`));
  });

  it('a double tap on Remove takes out one team, and never saves', { timeout: 60_000 }, async () => {
    await open(given('posted'), 'Teams', "document.querySelector('[aria-label^=\"Remove team\"]')");
    const tap = async (n: number) => {
      const p = await page.run<{ x: number; y: number }>(`(() => { const e = [...document.querySelectorAll('[aria-label^="Remove team"]')].at(${n}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await page.mouse(p.x, p.y, 1);
      await wait(250);
      await page.mouse(p.x, p.y, 1);
      await wait(700);
      return page.run<number>(`document.querySelectorAll('[aria-label^="Remove team"]').length`);
    };
    expect(await tap(0)).toBe(3);
    expect(await tap(-1)).toBe(2);
    expect((await posts()).map((x) => x.path)).not.toContain('/api/teams/save');
  });

  it('a double tap on Arm this key leaves the stop key armed', { timeout: 60_000 }, async () => {
    // The desktop app's side of the key: `test` takes the key out of use again.
    const bridge = `(() => { const s = { state: 'testing', accelerator: 'F13', says: null }; window.calls = []; const to = (name, state) => async () => { window.calls.push(name); s.state = state; return { ...s }; }; window.openarena = { desktop: { platform: 'win32', stopKey: { get: async () => ({ ...s }), onPressed: (hear) => (setTimeout(() => hear({ at: Date.now(), focused: true, mode: 'test', says: '' }), 50), () => {}), arm: to('arm', 'armed'), test: to('test', 'testing'), off: to('off', 'off'), learn: to('learn', 'testing') } } }; })()`;
    await open(given('loaded'), 'Matches', "document.querySelector('.mb-foot')");
    await page.run(bridge);
    await go('Field tools');
    await until("[...document.querySelectorAll('.page button')].some((b) => b.innerText === 'Arm this key')");
    await page.run(`[...document.querySelectorAll('.page button')].find((b) => b.innerText === 'Arm this key').scrollIntoView({ block: 'center' })`);
    await wait(700);
    // The key was tried, as the page asks.
    await until("document.querySelector('.ft-press')");
    const p = await spot('Arm this key');
    await page.mouse(p.x, p.y, 1);
    await wait(200);
    await page.mouse(p.x, p.y, 1);
    await wait(300);
    expect(await page.run('window.calls')).toEqual(['arm']);
  });

  /** Two real presses in one place, `gap` ms apart, on the button or the switch that this finds. */
  const twice = async (find: string, gap = 250) => {
    const p = await page.run<{ x: number; y: number }>(`(() => { const e = ${find}; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await page.mouse(p.x, p.y, 1);
    await wait(gap);
    await page.mouse(p.x, p.y, 1);
    await wait(400);
  };
  const named = (label: string) => `[...document.querySelectorAll('.page button')].find((b) => b.checkVisibility() && b.textContent.trim() === ${JSON.stringify(label)})`;
  const press = async (label: string) => {
    const p = await spot(label);
    await page.mouse(p.x, p.y, 1);
  };
  const pick = (kind: string) => page.run(`[...document.querySelectorAll('input[name=emergency-kind]')].find((i) => i.parentElement.innerText.startsWith(${JSON.stringify(kind)})).click()`);
  const raises = async () => (await posts()).filter((x) => x.path === '/api/emergency/raise').map((x) => x.body);
  const raised = { kind: 'hold', message: 'Matches are on hold.', raisedBy: 'desk', raisedAt: '2027-02-06T18:00:00.000Z', eventId: 'e1' };
  /** The parts that are on the page now. A lost link hides the page behind the message. */
  const seen = () => page.run<string>(`document.body.innerText`);

  it('keeps Emergency while the core is silent, sends a banner until it is confirmed, and can take it back', { timeout: 90_000 }, async () => {
    await open(given('running'));
    await page.run('window.given.hang = true');
    await until("document.querySelector('.standby')?.checkVisibility()");
    const stop = await spot('Stop All');
    await press('Emergency');
    await wait(700);
    await pick('Evacuate');
    await press('Raise banner');
    await until("document.body.innerText.includes('Tell people by voice now.')");
    expect(await page.run("document.querySelectorAll('[role=dialog]').length")).toBe(0);
    await shot('banner-waiting');
    // The bar never moves Stop All, and one copy at a time leaves a stop its connection.
    expect(await spot('Stop All')).toEqual(stop);
    await wait(9500);
    const sent = await raises();
    expect(sent.length).toBeGreaterThan(2);
    expect(new Set(sent.map((b) => `${b.kind} ${b.press}`)).size).toBe(1);
    expect(await page.run<number>('window.asked')).toBeLessThan(4);
    await press('Take it back');
    await until("document.body.innerText.includes('It can still come up')");
    await shot('banner-back');
    await page.run('window.given.hang = false');
    await until("document.body.innerText.includes('The emergency banner was taken back.')");
    const all = await raises();
    expect(all.at(-1)).toEqual({ takeBack: [sent[0].press] });
    // Nothing raises it once it was taken back.
    expect(all.slice(all.findIndex((b) => b.takeBack)).every((b) => b.takeBack)).toBe(true);
    expect(await seen()).not.toContain('It can still come up');
  });

  it('keeps an open Emergency and its choice when the link is lost, and the banner goes up once the core is back', { timeout: 60_000 }, async () => {
    await open(given('running'));
    await press('Emergency');
    await wait(700);
    await pick('Evacuate');
    await page.run('window.given.hang = true');
    await until("document.querySelector('.standby')?.checkVisibility()");
    expect(await page.run("document.querySelector('input[name=emergency-kind]:checked').parentElement.innerText")).toContain('Evacuate');
    await press('Raise banner');
    await until("document.body.innerText.includes('Tell people by voice now.')");
    await page.run('window.given.hang = false');
    await until("document.body.innerText.includes('The emergency banner is up.')");
    expect(await seen()).not.toContain('Tell people by voice now.');
  });

  it('a press meant for one banner never clears the one that took its place', { timeout: 60_000 }, async () => {
    const data = given('running');
    (data.state as { alerts: { emergency: unknown } }).alerts.emergency = raised;
    await open(data);
    await press('Clear banner');
    await wait(700);
    // The other desk changes the banner, and the finger comes down right after the new words are drawn.
    await page.run(`window.given.state.alerts.emergency = ${JSON.stringify({ ...raised, kind: 'evacuate', message: 'Leave the building now.', eventId: 'e2' })}`);
    await until("document.querySelector('[role=dialog]').innerText.includes('Leave the building now.')");
    await press('Yes, clear it');
    await wait(700);
    const clears = async () => (await posts()).filter((x) => x.path === '/api/emergency/clear').map((x) => x.body.id);
    expect(await clears()).toEqual([]);
    await press('Yes, clear it');
    await wait(200);
    expect(await clears()).toEqual(['e2']);
  });
  it('goes on with a banner after the page loads again, as when the core restarts', { timeout: 60_000 }, async () => {
    await open(given('running'));
    await page.run('window.given.hang = true');
    await press('Emergency');
    await wait(700);
    await press('Raise banner');
    await until("document.body.innerText.includes('Tell people by voice now.')");
    const [first] = await raises();
    await open(given('running'));
    expect((await raises()).map((b) => b.press)).toEqual([first.press]);
    await open(given('running'));
    expect(await raises()).toEqual([]);
    // A window that comes back much later, such as a tab the browser restored, never raises it by surprise.
    await page.run("sessionStorage.setItem('openarena.banner', JSON.stringify({ kind: 'evacuate', message: 'Leave now.', id: 'old', instead: [], back: false, at: Date.now() - 3_600_000 }))");
    await open(given('running'));
    await until("document.body.innerText.includes('was never confirmed')");
    expect(await raises()).toEqual([]);
  });

  it('changes a banner that is up in one step, never with a clear', { timeout: 60_000 }, async () => {
    const g = given('running');
    g.state.alerts.emergency = raised as never;
    await open(g);
    await press('Emergency');
    await wait(700);
    await shot('banner-change');
    await pick('Evacuate');
    await press('Change banner');
    await until("window.posts.length > 0");
    expect((await posts()).map((x) => [x.path, x.body.kind])).toEqual([['/api/emergency/raise', 'evacuate']]);
    // It can still be cleared from here, after its own question.
    await until("!document.querySelector('[role=dialog]')");
    await press('Emergency');
    await wait(700);
    await press('Clear it…');
    await wait(700);
    await press('Yes, clear it');
    await until("window.posts.some((x) => x.path === '/api/emergency/clear')");
  });

  it('never says that a banner is up while the core does not answer', { timeout: 60_000 }, async () => {
    const g = given('running');
    g.state.alerts.emergency = raised as never;
    await open(g);
    await press('Emergency');
    await until("document.querySelector('[role=dialog]').innerText.includes('Up now:')");
    await page.run('window.given.hang = true');
    await until("document.querySelector('.standby')?.checkVisibility()");
    // Another desk may have cleared it since. A new one still goes out from here.
    expect(await page.run("document.querySelector('[role=dialog]').getAttribute('aria-label')")).toBe('Raise the emergency banner');
    expect(await page.run("document.querySelector('[role=dialog]').innerText")).not.toContain('Up now:');
    await press('Raise banner');
    await until("document.body.innerText.includes('Tell people by voice now.')");
    expect(await raises()).toHaveLength(1);
    await wait(700);
    await press('Take it back');
    await page.run('window.given.hang = false');
    await until("document.body.innerText.includes('taken back.')");
  });

  it('never moves the window sideways with a match on the field, at 800 and 1024', { timeout: 60_000 }, async () => {
    await open(given('running'));
    for (const width of [800, 1024]) {
      await page.resize({ width, height: 768 });
      await wait(500);
      expect(await page.run('(() => { scrollTo(99, 0); return scrollX; })()'), String(width)).toBe(0);
    }
    await page.resize(SIZE);
  });

  it('shows every kind of device to set up at 800', { timeout: 60_000 }, async () => {
    const g = given('loaded');
    Object.assign(g.desk.lan, { endpoints: [{ url: 'https://10.0.0.5:8911/', address: '10.0.0.5', port: 8911, label: 'Event', category: 'production', listening: true }], tls: { serverFingerprint: 'AA:BB', caFingerprint: 'CC:DD', createdAt: null, expiresAt: null } });
    await open(g, 'Displays', "document.querySelector('.device-steps .tabs')");
    await page.resize({ width: 800, height: 768 });
    await wait(500);
    const [needs, has] = await page.run<[number, number]>("(() => { const t = document.querySelector('.device-steps .tabs'); return [t.scrollWidth, t.clientWidth]; })()");
    expect(needs).toBeLessThanOrEqual(has);
    await page.resize(SIZE);
  });

  it('takes a quick press on Raise banner, and never the second half of a double tap', { timeout: 60_000 }, async () => {
    await open(given('running'));
    await press('Emergency');
    await until("document.querySelector('[role=dialog]')");
    await pick('Evacuate');
    await press('Raise banner');
    await until("window.posts.some((x) => x.path === '/api/emergency/raise')");
    expect((await raises())[0].kind).toBe('evacuate');
    await until("!document.querySelector('[role=dialog]')");
    // The press that opens it stands where Raise banner comes up, and there is no room to move.
    await press('Emergency');
    await wait(700);
    const at = await spot('Raise banner');
    await press('Cancel');
    await until("!document.querySelector('[role=dialog]')");
    await page.run(`(() => { document.head.insertAdjacentHTML('beforeend', '<style>.modal { translate: none !important; }</style>'); document.querySelector('.connbar-emergency').style.cssText = 'position:fixed;left:${at.x - 60}px;top:${at.y - 20}px;min-width:0;width:120px;'; document.querySelector('.connbar-stop-slot').style.zIndex = 50; })()`);
    await page.mouse(at.x, at.y, 2);
    await wait(500);
    expect(await page.run("document.querySelectorAll('[role=dialog]').length")).toBe(1);
    expect(await raises()).toHaveLength(1);
  });

  it('raises Shelter with Storm or Other, never without an answer, and with the place typed now', { timeout: 90_000 }, async () => {
    const at = (shelterPlace: string, up: object | null = null) => {
      const g = given('running');
      Object.assign(g.desk.event, { shelterPlace });
      g.state.alerts.emergency = up as never;
      return g;
    };
    const buttons = () => page.run<string[]>("[...document.querySelectorAll('[role=dialog] .modal-actions button')].map((b) => b.textContent)");
    const last = async () => {
      const { kind, message, storm, place } = (await raises()).at(-1);
      return { kind, message, storm, place };
    };
    await open(at('East hallway'));
    await press('Emergency');
    await wait(700);
    // A double tap on the kind answers nothing.
    const p = await page.run<{ x: number; y: number }>("(() => { const r = [...document.querySelectorAll('[role=dialog] .choice')].find((c) => c.innerText.startsWith('Shelter')).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
    await page.mouse(p.x, p.y, 2);
    await wait(100);
    expect(await buttons()).toEqual(['Cancel', 'Raise: Storm', 'Raise: Other']);
    expect(await raises()).toEqual([]);
    await shot('shelter');
    await press('Raise: Storm');
    await until("!document.querySelector('[role=dialog]')");
    expect(await last()).toEqual({ kind: 'shelter', message: 'East hallway', storm: true, place: 'East hallway' });
    await press('Emergency');
    await wait(700);
    await pick('Shelter');
    await press('Raise: Other');
    await until("!document.querySelector('[role=dialog]')");
    expect(await last()).toEqual({ kind: 'shelter', message: 'Stay inside. Follow staff directions.', storm: undefined, place: undefined });

    const up = { kind: 'shelter', message: 'East hallway', place: 'East hallway', raisedBy: 'desk', raisedAt: new Date().toISOString(), eventId: 'e1' };
    await open(at('Gym', up));
    await press('Emergency');
    await wait(700);
    expect(await buttons()).toEqual(['Cancel', 'Clear it…', 'Change: Storm', 'Change: Other']);
    await shot('shelter-change');
    await press('Change: Storm');
    await until("!document.querySelector('[role=dialog]')");
    expect(await last()).toEqual({ kind: 'shelter', message: 'Gym', storm: true, place: 'Gym' });

    const g = at('', up);
    await open({ ...g, replies: { ...g.replies, '/api/emergency/raise': { ok: true, noPlace: true } } });
    await press('Emergency');
    await wait(700);
    expect(await page.run("document.querySelector('[role=dialog]').innerText")).toContain('No place typed, tell people by voice where to go.');
    // The press that opens it stands where an answer comes up: the second half of a double tap is dropped here too.
    const yes = await spot('Change: Storm');
    await press('Cancel');
    await until("!document.querySelector('[role=dialog]')");
    await page.run(`(() => { document.head.insertAdjacentHTML('beforeend', '<style>.modal { translate: none !important; }</style>'); document.querySelector('.connbar-emergency').style.cssText = 'position:fixed;left:${yes.x - 60}px;top:${yes.y - 20}px;min-width:0;width:120px;'; document.querySelector('.connbar-stop-slot').style.zIndex = 50; })()`);
    await page.mouse(yes.x, yes.y, 2);
    await wait(700);
    expect(await page.run("document.querySelectorAll('[role=dialog]').length")).toBe(1);
    expect(await raises()).toEqual([]);
    // The button goes back to its own place in the bar.
    await page.run("document.querySelector('.connbar-emergency').style.cssText = ''; document.querySelector('.connbar-stop-slot').style.zIndex = ''; null");
    // The core raises it without a place.
    await page.run(`window.after = { '/api/emergency/raise': () => { window.given.state.alerts.emergency = ${JSON.stringify({ ...up, message: 'Stay inside. Follow staff directions.', place: undefined, eventId: 'e2' })}; } }; null`);
    // From here the page asks for the state only when something tells it to, not at its next turn.
    await page.run(`(() => { const { setTimeout: later } = window; window.setTimeout = (f, ms, ...a) => later(f, ms > 300 && ms <= 1000 ? 60000 : ms, ...a); })()`);
    await page.run('new Promise((done) => setTimeout(done, 1200))');
    await press('Change: Storm');
    await until("document.body.innerText.includes('No shelter place is typed. Tell people by voice where to go.')");
    expect(await last()).toEqual({ kind: 'shelter', message: 'Stay inside. Follow staff directions.', storm: true, place: undefined });
    await until("/SHELTER IN PLACE\\s+Stay inside\\. Follow staff directions\\./i.test(document.querySelector('.desk-emergency').innerText)");
    expect(await page.run("document.querySelector('.desk-emergency').innerText")).not.toContain('East hallway');
    await shot('shelter-no-place');
  });

  it('keeps Emergency and Stop All in view with nothing over them, on every page, with a banner and messages up', { timeout: 120_000 }, async () => {
    const g = given('running');
    g.state.alerts.emergency = { kind: 'shelter', message: 'East hallway', place: 'East hallway', raisedBy: 'desk', raisedAt: new Date().toISOString(), eventId: 'e1' } as never;
    await open({ ...g, replies: { ...g.replies, '/api/emergency/raise': { ok: true, noPlace: true } } });
    const names = await page.run<string[]>("[...document.querySelectorAll('.nav-item')].map((e) => e.textContent.trim())");
    const hidden = () => page.run<string[]>("['.connbar-emergency', '.connbar-stop-all'].filter((s) => { const e = [...document.querySelectorAll(s)].find((x) => x.checkVisibility()); if (!e) return true; const r = e.getBoundingClientRect(); return r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight || [0.1, 0.5, 0.9].some((x) => [0.2, 0.5, 0.8].some((y) => { const t = document.elementFromPoint(r.left + x * r.width, r.top + y * r.height); return !(t === e || e.contains(t)); })); })");
    for (const size of [{ width: 800, height: 600 }, { width: 1024, height: 680 }, SIZE, { width: 1920, height: 1080 }]) {
      await page.resize(size);
      await press('Emergency');
      await wait(700);
      await press('Change: Storm');
      await until("!document.querySelector('[role=dialog]') && document.body.innerText.includes('No shelter place is typed.')");
      for (let i = 0; i < names.length; i += 1) {
        await page.run(`document.querySelectorAll('.nav-item')[${i}].click()`);
        await wait(60);
        expect(await hidden(), `${names[i]} at ${size.width}`).toEqual([]);
      }
    }
    await page.resize(SIZE);
  });

  it('a switch that the other desk just turned takes no press meant for what it showed', { timeout: 60_000 }, async () => {
    for (const [on, label, key, first] of [['Pits', 'Show the pit list', 'pitList', false], ['Displays', 'Software credit', 'groundworkCredit', true]] as const) {
      const g = given('loaded', { '/api/pits': { ok: true, pits: { areas: [], unplaced: [], withdrawn: [], counts: { teams: 4, pits: 0, free: 0, taken: 0, missing: 4 }, reasons: [], pitList: false } } });
      Object.assign(g.desk.event, { [key]: first });
      const box = `[...document.querySelectorAll('.page .switch')].find((s) => s.innerText.includes(${JSON.stringify(label)}))`;
      await open(g, on, box);
      const p = await page.run<{ x: number; y: number }>(`(() => { const e = ${box}; e.scrollIntoView({ block: 'center' }); const r = e.querySelector('.switch-track').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await page.run(`window.given.desk = { ...window.given.desk, event: { ...window.given.desk.event, ${key}: ${!first} } }; null`);
      await until(`${box}.querySelector('input').checked === ${!first}`);
      await page.mouse(p.x, p.y, 1);
      await wait(300);
      expect(await posts(), label).toEqual([]);
      await wait(500);
      await page.mouse(p.x, p.y, 1);
      await until('window.posts.length > 0');
      expect((await posts())[0]!.body.settings).toEqual({ [key]: first });
    }
  });

  it('says that the next step asks for an Official only when it does', { timeout: 60_000 }, async () => {
    const g = given('aborted');
    await open(g);
    expect(await page.run("document.querySelector('.page').innerText")).toContain('unload it.');
    expect(await page.run("document.querySelector('.page').innerText")).not.toContain('Official sign-in');
    g.desk.session.roles = ['admin', 'desk'];
    await open(g);
    expect(await page.run("document.querySelector('.page').innerText")).toContain('Each asks for an Official sign-in');
  });

  it('Emergency stays when the keys help, the hold dialog, or the abort question fails', { timeout: 90_000 }, async () => {
    const key = (k: string, code: string) => page.run(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', code: '${code}', shiftKey: true, bubbles: true }))`);
    const break_ = (test: string) => page.run(`(() => { const map = Array.prototype.map; Array.prototype.map = function (...a) { if (${test}) throw new Error('this dialog failed'); return map.apply(this, a); }; })()`);
    const cases: Array<[string, () => Promise<unknown>]> = [
      ["this[0]?.key && this.some((r) => r?.key === 'Shift+A')", () => key('?', 'Slash')],
      ["this.length === 3 && this.includes('safety')", () => press('Event is held')],
      // It measures its answers against the last press.
      ["this[0]?.closest?.('.modal') && this.some((b) => b.textContent === 'Abort match')", async () => (await page.mouse(400, 400, 1), key('A', 'KeyA'))],
    ];
    for (const [test, openIt] of cases) {
      const g = given(test.includes('Abort') ? 'running' : 'loaded');
      if (test.includes('safety')) g.state.hold = { heldBy: 'desk', reason: null, at: new Date().toISOString() } as never;
      await open(g);
      await break_(test);
      await openIt();
      await until("document.body.innerText.includes('A dialog stopped working')");
      await shot(`fault-${test.length}`);
      expect(await page.run("Boolean(document.querySelector('.nav-item'))")).toBe(true);
      await press('Emergency');
      await wait(700);
      await press('Raise banner');
      await until("!document.querySelector('[role=dialog]')");
      expect((await raises()).length).toBe(1);
      await wait(300);
      await shot(`fault-toast-${test.length}`);
      await press('Close');
      await until("!document.body.innerText.includes('A dialog stopped working')");
    }
  });

  it('Hold event under an open Emergency holds at once, and asks why after it', { timeout: 60_000 }, async () => {
    await open(given('loaded'));
    await page.run(`(() => { const set = (hold) => { window.given.state = { ...window.given.state, hold }; }; window.setHold = set; window.after = { '/api/hold/start': () => set({ heldBy: 'desk', reason: null, at: new Date().toISOString() }) }; })()`);
    await press('Emergency');
    await wait(700);
    await press('Hold event');
    await until("document.querySelector('.connbar-hold').innerText.toUpperCase().includes('EVENT IS HELD')");
    await wait(300);
    await shot('hold-under-emergency');
    // Its question waits under Emergency, which still takes every press.
    expect(await page.run("[...document.querySelectorAll('[role=dialog]')].filter((d) => !d.parentElement.hasAttribute('inert')).map((d) => d.getAttribute('aria-label'))")).toEqual(['Raise the emergency banner']);
    expect(await page.run("document.querySelectorAll('[role=dialog]').length")).toBe(2);
    await press('Cancel');
    await wait(700);
    await shot('hold-after-emergency');
    expect(await page.run("[...document.querySelectorAll('[role=dialog]')].map((d) => [d.getAttribute('aria-label'), d.contains(document.activeElement)])")).toEqual([['Why is it held?', true]]);
    // The other desk ends the hold. The next one, by the head referee, opens nothing here by itself.
    await page.run('window.setHold(null)');
    await until("!document.querySelector('[role=dialog]')");
    await page.run("window.setHold({ heldBy: 'headReferee', reason: null, at: new Date().toISOString() })");
    await until("document.querySelector('.connbar-hold').innerText.toUpperCase().includes('EVENT IS HELD')");
    await wait(1200);
    expect(await page.run("document.querySelectorAll('[role=dialog]').length")).toBe(0);
  });

  it('a double tap on the second desk card turns it off once, and signs out one desk', { timeout: 60_000 }, async () => {
    const desks = ['Scorer table', 'Stage'].map((desk, i) => ({ role: 'desk', desk, ref: `d${i}`, address: '10.0.0.2', startedAt: '2027-02-06T18:00:00.000Z' }));
    const g = given('loaded');
    Object.assign(g.desk, { secondDesk: { on: true }, sessions: desks });
    const row = "document.querySelector('[aria-label^=\"Sign out \"]')";
    await open(g, 'Displays', row);
    await page.run(`window.after = { '/api/settings/second-desk/end': () => { window.given.desk = { ...window.given.desk, sessions: window.given.desk.sessions.slice(1) }; }, '/api/settings/second-desk': () => { window.given.desk = { ...window.given.desk, secondDesk: { on: !window.given.desk.secondDesk.on } }; } }; null`);
    await twice(row);
    expect((await posts()).map((x) => x.body.ref)).toEqual(['d0']);
    await twice("[...document.querySelectorAll('.page .switch')].find((s) => s.innerText.includes('Second desk')).querySelector('.switch-track')");
    expect((await posts()).slice(1).map((x) => [x.path, x.body.on])).toEqual([['/api/settings/second-desk', false]]);
  });

  it('a double tap in the recount saves the ranking, and never says that the teams were told', { timeout: 60_000 }, async () => {
    const g = given('posted');
    const recount = { eventId: 'r1', at: '2027-02-06T18:00:00.000Z', says: 'Movement RP: 21 to 16', moves: [], reason: 'Wrong level', told: false };
    g.state.scoring.recounts = [recount] as never;
    g.state.scoring.results = { qm1: { matchKey: 'qm1', eventId: 'q', official: true, source: 'openarena', result: { winner: 'red', tie: false }, breakdown: { sides: {}, field: {} }, committedAt: '2027-02-06T10:42:30.000-08:00', sides: g.state.matches.byKey.qm1!.match.sides.map((s) => ({ ...s, score: 5, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} })) } } as never;
    g.replies['/api/recount'] = { ok: true, waits: null, choices: [], alliances: null, behind: true } as never;
    await open(g, 'Results and rankings', named('Save the ranking'));
    // The answer takes the button away, and the next question moves up to where it stood.
    await page.run(`(() => { const told = (n) => { window.given.state = { ...window.given.state, scoring: { ...window.given.state.scoring, recounts: [{ ...window.given.state.scoring.recounts[0], told: n }] } }; }; window.after = { '/api/recount/finish': () => { window.given.replies['/api/recount'] = { ...window.given.replies['/api/recount'], behind: false }; }, '/api/recount/told': () => setTimeout(() => told(true), 400) }; })()`);
    const p = await page.run<{ x: number; y: number }>(`(() => { const e = ${named('Save the ranking')}; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`);
    await page.mouse(p.x, p.y, 1);
    await until(`!(${named('Save the ranking')})`);
    // The second half lands on each answer of what comes up.
    for (const label of ['Show it on the screens', 'The teams know']) {
      const at = await page.run<{ x: number; y: number }>(`(() => { const r = (${named(label)}).getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`);
      await page.mouse(at.x, at.y, 1);
    }
    await wait(300);
    expect((await posts()).map((x) => x.path)).toEqual(['/api/recount/finish']);
    await wait(500);
    // The answer is here before the page shows what it changed.
    await twice(named('Show it on the screens'), 90);
    expect((await posts()).slice(1).map((x) => [x.path, x.body.screens])).toEqual([['/api/recount/told', true]]);
  });

  it('keeps the match and Stop All when the strip of the screens fails', { timeout: 60_000 }, async () => {
    const data = given('running', { '/api/crowd/strip': { ok: true } });
    await open(data);
    await wait(1500);
    expect(await page.run("Boolean(document.querySelector('.mb-foot')) && document.querySelector('.autostrip') === null")).toBe(true);
    await spot('Stop All');
  });

  it('a double tap in setup goes one step on, and never finishes it', { timeout: 90_000 }, async () => {
    const g = given('loaded');
    Object.assign(g.desk, { wizard: { needed: true, missing: [] }, teams: [] });
    Object.assign(g.desk.event, { wizardCompletedAt: null, startDate: '2027-02-06', endDate: '2027-02-06', shortName: 'Demo', hostName: 'Shop', eventTier: 'standard', fieldSystemMode: 'allInOne', programId: 'ftc', seasonPackId: 'p' });
    Object.assign(g.replies, { '/api/event/settings': { ok: true, event: g.desk.event }, '/api/settings/network': { ok: true, restartNeeded: false } });
    const load = async (step: string) => {
      await page.run("sessionStorage.clear()");
      await page.run(`sessionStorage.setItem('openarena.kept.data|step', JSON.stringify('${step}'))`);
      await page.openHtml(`<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${styles}</style></head><body><div id="root"></div><script>window.given = ${JSON.stringify(g).replaceAll('<', '\\u003c')};</script><script type="module">${script.replaceAll('</script', '<\\/script')}</script></body></html>`, SIZE);
      await until("document.querySelector('.wizard .panel-head')");
      await wait(700);
    };
    const step = () => page.run<number>("Number(/Step (\\d)/i.exec(document.querySelector('.wizard .panel-head').innerText)[1])");
    await page.openHtml('<p>first</p>', SIZE);
    const went: Record<string, number> = {};
    for (const [name, label] of [['adminCode', 'Keep it and continue'], ['host', 'Save and continue'], ['program', 'Save and continue'], ['event', 'Save and continue'], ['network', 'Serve this computer only for now'], ['network', 'Save and continue']] as const) {
      await load(name);
      const from = await step();
      const p = await page.run<{ x: number; y: number }>(`(() => { const e = [...document.querySelectorAll('.wizard button')].find((b) => b.textContent.trim() === '${label}'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await page.mouse(p.x, p.y, 1);
      await until(`Number(/Step (\\d)/i.exec(document.querySelector('.wizard .panel-head').innerText)[1]) > ${from}`);
      // The second half meets the way on of the next step, wherever that one stands.
      const next = await page.run<{ x: number; y: number }>(`(() => { const e = [...document.querySelectorAll('.wizard .actions .btn.primary, .wizard .actions button')].filter((b) => !b.disabled && b.textContent.trim() !== 'Back').sort((a, b) => b.className.includes('primary') - a.className.includes('primary'))[0]; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: Math.min(r.top + r.height / 2, innerHeight - 5) }; })()`);
      await page.mouse(next.x, next.y, 1);
      await wait(400);
      went[`${name}: ${label}`] = (await step()) - from;
    }
    await load('ready');
    expect(await step()).toBe(7);
    expect(new Set(Object.values(went)), JSON.stringify(went)).toEqual(new Set([1]));
    expect((await posts()).map((x) => x.path)).not.toContain('/api/wizard/finish');
    await page.run('sessionStorage.clear()');
  });
});
