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
    roles: [], session: { role: 'admin', roles: ['admin', 'desk', 'official'], expiresAt: '2099-01-01T00:00:00Z' }, sessions: [], lockouts: [], screens: [{ kind: 'display' }, { kind: 'score' }, { kind: 'ref' }],
    lan: { port: 8911, loopbackUrl: 'http://127.0.0.1:8911/', endpoints: [], interfaces: [], tls: null, restartNeeded: false, restartReasons: [] }, sources: [],
    health: { startedAt: '2026-01-01T00:00:00Z', lastSeq: 10, logOk: true, loopLagMs: 1, maxLoopLagMs: 4, diskFreeBytes: 50 * GIB, diskTotalBytes: 100 * GIB, screensConnected: 3, lastBackupAt: null, restarts: 0 },
    wizard: { needed: false, missing: [] },
  };
  return {
    state, desk,
    replies: {
      '/api/pack': { ok: true, pack: readPack('ftc-2026-27-biobuzz'), stations: [] },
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

  it('never delays a stop', { timeout: 60_000 }, async () => {
    await open(given('running'));
    const p = await spot('Stop All');
    await page.mouse(p.x, p.y, 1);
    await wait(50);
    expect((await posts()).map((x) => x.path)).toContain('/api/robot/stop-all');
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
});
