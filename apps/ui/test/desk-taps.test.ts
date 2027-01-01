/**
 * Double taps on the desk, on a real core and in a real browser: a press that makes its row or its button go away never
 * lands on what comes up in that place.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openCalls } from '@openarena/domain';
import { startCore, type RunningCore } from '../../core/src/core.js';
import { Device } from '../../core/test/device.js';
import { findBrowser, startDisplay, type Display } from '../../../surfaces/test/browser.js';

const browser = findBrowser();
const CODE = 'gw-admin-71x';
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe.skipIf(!browser)('a double tap on the desk', { timeout: 90_000 }, () => {
  let root: string;
  let core: RunningCore;
  let page: Display;
  let admin: Device;
  const device = () => new Device(() => `http://127.0.0.1:${core.port}`);
  const ok = async (r: Promise<{ status: number; body: any }>) => {
    const { status, body } = await r;
    expect(status, JSON.stringify(body)).toBe(200);
    return body;
  };
  const signIn = async () => {
    for (const role of ['desk', 'official', 'scorer']) await ok(admin.post('/api/session/sign-in', { role, code: CODE }));
  };
  const playoffs = () => core.state().playoffs;
  const open = async (on: string) => {
    await page.visit(`http://127.0.0.1:${core.port}/app/`, { width: 1366, height: 768 }, "document.querySelector('.nav-item')", admin.cookies);
    await page.run(`[...document.querySelectorAll('.nav-item')].find((e) => e.textContent.trim() === ${JSON.stringify(on)}).click()`);
    await wait(1500);
  };
  /** Two real presses on the first button with these words. With no gap the second comes as soon as something else stands there. */
  const twice = async (label: string, gap?: number, changed = `(document.elementFromPoint(x, y)?.closest('button')?.textContent.trim() || label).startsWith(label) === false`) => {
    const p = await page.run<{ x: number; y: number }>(`(() => { const all = [...document.querySelectorAll('button')].filter((e) => e.checkVisibility() && !e.disabled); const el = all.find((e) => (e.getAttribute('aria-label') ?? e.textContent.trim()).startsWith(${JSON.stringify(label)})); if (!el) throw new Error('No ' + ${JSON.stringify(label)} + ' in ' + all.map((e) => e.innerText).join(' | ')); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await page.mouse(p.x, p.y, 1);
    if (gap === undefined) await page.run(`new Promise((done) => { const from = performance.now(); const [x, y, label] = [${p.x}, ${p.y}, ${JSON.stringify(label)}]; const look = () => { if (${changed} || performance.now() - from > 2000) done(); else setTimeout(look, 20); }; look(); })`);
    else await wait(gap);
    await page.mouse(p.x, p.y, 1);
    await wait(1500);
  };

  /**
   * A main press that needs a scroll, with the page at its top, and any other button that something lies over also after
   * a scroll to it: teams may start out under START SELECTION, which stays in view.
   */
  const outOfReach = () =>
    page.run<string[]>(`(() => {
      const bad = (e) => { const r = e.getBoundingClientRect(); const hit = (y) => e.contains(document.elementFromPoint(r.left + r.width / 2, y)); return r.top >= 0 && r.bottom <= innerHeight && hit(r.top + 6) && hit(r.bottom - 6) ? [] : [e.innerText + ' at ' + Math.round(r.top) + ' to ' + Math.round(r.bottom) + ' of ' + innerHeight]; };
      const all = [...document.querySelectorAll('.ps button')].filter((e) => e.checkVisibility());
      const main = all.filter((e) => e.matches('.ps-big, .ps-btns button'));
      const out = main.flatMap(bad);
      for (const e of all) if (!main.includes(e)) { e.scrollIntoView({ block: 'center', behavior: 'instant' }); out.push(...bad(e)); }
      for (const e of document.querySelectorAll('*')) if (e.scrollTop) e.scrollTop = 0;
      return out;
    })()`);

  let seq = 0;
  const play = async (matchKey: string) => {
    await ok(admin.post('/api/match/load', { matchKey }));
    await ok(admin.post('/api/match/start', { matchKey, override: true }));
    await ok(admin.post('/api/match/end', { matchKey }));
    for (const { stationId } of core.engine.stations()) await ok(admin.post('/api/score/entry', { matchKey, stationId, device: `taps-${stationId}`, seq: (seq += 1), values: {}, final: true }));
    await ok(admin.post('/api/review/commit', { matchKey }));
    await ok(admin.post('/api/match/post', { matchKey }));
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-desk-taps-'));
    const ui = fileURLToPath(new URL('..', import.meta.url));
    await build({ root: ui, configFile: join(ui, 'vite.config.ts'), logLevel: 'error', build: { outDir: join(root, 'ui'), emptyOutDir: true, sourcemap: false, minify: false } });
    core = await startCore(
      { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: join(root, 'ui'), host: '127.0.0.1', port: 0, eventKey: 'desk-taps', program: 'frc', version: 'test' },
      { loopbackIsDesk: false },
    );
    admin = device();
    await ok(admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
    await ok(admin.post('/api/event/settings', { settings: { eventKey: 'desk-taps', name: 'Desk taps', shortName: 'Desk', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'frc', seasonPackId: 'frc-2026-rebuilt', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] } }));
    await ok(admin.post('/api/wizard/finish'));
    await ok(admin.post('/api/teams/import', { csv: ['Number,Team name', ...Array.from({ length: 30 }, (_, i) => `${25501 + i},${i % 3 ? 'Fixture Team' : 'The Extraordinarily Long Winded Robotics Team of Northern Placeholder'} ${i + 1}`)].join('\n') }));
    const gen = await ok(admin.post('/api/schedule/generate', { matchesPerTeam: 1, minGapMatches: 0, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 300 }));
    await ok(admin.post('/api/schedule/publish', { draftId: gen.result.draftId, acceptFailedChecks: true }));
    await signIn();
    for (const matchKey of core.state().matches.order) await play(matchKey);
    page = await startDisplay(browser!);
  }, 180_000);
  afterAll(async () => {
    await page?.close();
    await core?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 60_000);

  beforeEach(signIn);

  it('answers one emergency call, never the next one too', async () => {
    for (const callId of ['call-taps-1', 'call-taps-2']) {
      const tablet = device();
      await ok(tablet.post('/api/session/sign-in', { role: 'scorer', code: CODE }));
      await ok(tablet.post('/api/emergency/call', { callId }));
    }
    await open('Overview');
    await twice('Answer', 250);
    expect(core.state().calls!.filter((c) => !c.answeredAt).map((c) => c.callId)).toHaveLength(1);
  });

  it('signs out one device, never the next one too', async () => {
    for (let i = 0; i < 2; i += 1) await ok(device().post('/api/session/sign-in', { role: 'scorer', code: CODE }));
    const devices = async () => new Set((await ok(admin.get('/api/desk'))).sessions.map((s: { ref: string }) => s.ref)).size;
    const before = await devices();
    await open('Roles and access');
    // The first row is this desk.
    await page.run(`[...document.querySelectorAll('button')].filter((e) => e.textContent.trim() === 'Sign out')[1].setAttribute('aria-label', 'The first tablet')`);
    await twice('The first tablet', 250);
    expect(await devices()).toBe(before - 1);
  });

  it('says so when a device was not signed out, or when nobody knows', async () => {
    await ok(device().post('/api/session/sign-in', { role: 'scorer', code: CODE }));
    await open('Roles and access');
    // The core gets the press for a device that is gone, or its answer never comes.
    const said = async (send: string) => {
      await page.run(`(() => { window.asked ??= window.fetch; window.fetch = (to, init) => (String(to) === '/api/codes/sign-out' ? ${send} : window.asked(to, init)); [...document.querySelectorAll('button')].filter((e) => e.textContent.trim() === 'Sign out')[1].click(); })()`);
      await wait(1500);
      return page.run<string>('document.body.innerText');
    };
    expect(await said(`window.asked(to, { ...init, body: JSON.stringify({ ref: 'gone' }) })`)).toContain('That device is not signed in any more.');
    expect(await said(`Promise.reject(new DOMException('Ended', 'AbortError'))`)).toContain('It is not known whether this worked.');
  });

  it('records the outcome of one request for review, never of the next one too', async () => {
    const [matchKey] = core.state().matches.order as [string];
    const [red] = core.state().matches.byKey[matchKey]!.match.sides;
    for (const team of red!.teams.slice(0, 2)) await ok(admin.post('/api/dispute', { matchKey, team, state: 'disputed' }));
    await open('Results and rankings');
    // Two in the list and one in the form.
    await twice('Score stands', undefined, "[...document.querySelectorAll('button')].filter((e) => e.textContent.trim() === label).length < 3");
    const upheld = core.log.events.filter((e) => JSON.stringify(e.data).includes('upheld')).map((e) => (e.data as { team: string }).team);
    expect(new Set(upheld).size).toBe(1);
  });

  it('keeps wins, losses and ties on one line in the rankings', async () => {
    await open('Results and rankings');
    const lines = await page.run<number[]>(`[...document.querySelectorAll('.rank-table :is(th, td).num:nth-child(4)')].map((c) => { const r = document.createRange(); r.selectNodeContents(c); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; })`);
    expect(new Set(lines)).toEqual(new Set([1]));
  });

  it('shows the robots of the match it corrects, also when an older answer comes late', async () => {
    await open('Results and rankings');
    const [first, second] = core.state().matches.order as [string, string];
    // The answer about the first match comes after the one about the second.
    await page.run(`(() => { const ask = window.fetch; window.fetch = async (to, init) => { const r = await ask(to, init); if (String(to).includes('review?match=${first}')) await new Promise((done) => setTimeout(done, 1000)); return r; }; })()`);
    const pick = (key: string) => page.run(`(() => { const s = [...document.querySelectorAll('select')].find((e) => [...e.options].some((o) => o.value === '${key}')); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '${key}'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await pick(first);
    await wait(100);
    await pick(second);
    await wait(2000);
    const shown = await page.run<string[]>(`[...new Set([...document.querySelectorAll('.fix-table .num')].map((e) => e.textContent))]`);
    expect(shown.sort()).toEqual(core.state().matches.byKey[second]!.match.sides.flatMap((s) => s.teams).sort());
  });

  it('marks a team in the roll call once, and never takes that back', async () => {
    await open('Alliances and playoffs');
    expect(await outOfReach(), 'roll call, nobody here yet').toEqual([]);
    await twice('Team 25501, rank', 250);
    expect(playoffs().rollCall?.here).toEqual(['25501']);
    await twice('Team 25502 has left', 100);
    await twice('Yes, team 25502', 250);
    expect(playoffs().notPlaying).toEqual(['25502']);
    await twice('PAGE THESE TEAMS', 250);
    expect(playoffs().rollCall?.paged.length).toBeGreaterThan(0);
    await twice('START THE BREAK', 250);
    expect(playoffs().rollCall?.clock).toMatchObject({ mode: 'break', leftMs: playoffs().rollCall!.clock!.ofMs });
    expect(core.log.events.filter((e) => e.type === 'alliances.rollCall' && 'clock' in (e.data as object))).toHaveLength(1);
  });

  it('finishes alliance selection, and never publishes the bracket nobody checked', async () => {
    for (const { team } of core.state().rankings.standings!.rows) if (team !== '25502') await ok(admin.post('/api/playoffs/roll-call', { team, state: 'here' }));
    await open('Alliances and playoffs');
    expect(await outOfReach(), 'roll call, everybody here').toEqual([]);
    await ok(admin.post('/api/playoffs/selection/start'));
    const to = (path: string, body: object) => admin.post(`/api/playoffs/selection/${path}`, body);
    for (let i = 0; i < 100; i += 1) {
      const { mode } = playoffs().selection.run!.clock;
      if (mode === 'break' || mode === 'hold') await ok(to('clock', { action: 'endBreak' }));
      else if (mode === 'next' || mode === 'ask') await ok(to('clock', { action: 'start' }));
      else {
        let invited = false;
        for (const team of playoffs().selection.seedOrder) if (!invited && (await to('invite', { team })).status === 200) invited = true;
        if (!invited) break;
        await ok(to('step', { action: 'joins' }));
      }
    }
    await open('Alliances and playoffs');
    await twice('FINISH', 250);
    expect(playoffs().selection.status).toBe('final');
    await open('Alliances and playoffs');
    expect(await outOfReach(), 'alliances set').toEqual([]);
    expect(playoffs().bracket.published).toBe(false);
  });

  it('calls in one backup, never one for the next alliance too', async () => {
    await ok(admin.post('/api/playoffs/bracket/publish', { fieldId: '1' }));
    // No backup comes in before the first match of its alliance (FRC T608).
    await play(Object.keys(playoffs().bracket.matchSeries)[0]!);
    await open('Alliances and playoffs');
    await twice('Call in the backup', 250);
    expect(core.log.events.filter((e) => e.type === 'alliances.final' && 'backup' in (e.data as object))).toHaveLength(1);
  });

  it('shows the final score of a practice match, and never runs it again', async () => {
    const left = core.state().matches.onField['1'];
    if (left) await ok(admin.post('/api/practice/discard', { matchKey: left }));
    await ok(admin.post('/api/practice/open', {}));
    const matchKey = core.state().matches.onField['1']!;
    await ok(admin.post('/api/match/start', { matchKey }));
    await ok(admin.post('/api/match/end', { matchKey }));
    await open('Matches');
    await twice('Show final score');
    expect(core.state().matches.byKey[matchKey]?.state).toBe('committed');
    // And Run again only loads it.
    await twice('Run again');
    const now = core.state().matches.onField['1']!;
    expect(core.state().matches.byKey[now]!.state).toBe('loaded');
  });

  it('keeps the way out of a tall dialog clear of Emergency, Stop and the calls', async () => {
    if (openCalls(core.state().calls).length === 0) await ok(admin.post('/api/emergency/call', { callId: 'call-over-dialog' }));
    for (const size of [{ width: 1024, height: 640 }, { width: 1366, height: 768 }, { width: 768, height: 1024 }]) {
      await open('Overview');
      await page.resize(size);
      await wait(500);
      const at = (sel: string) => page.run<{ x: number; y: number }>(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      const p = await at('.connbar-stop-slot .btn.emergency, .connbar-stop-slot .btn:nth-child(2)');
      await page.mouse(p.x, p.y, 1);
      await wait(500);
      const x = await at('.modal-x');
      expect(await page.run(`Boolean(document.elementFromPoint(${x.x}, ${x.y}).closest('.modal-x'))`), JSON.stringify(size)).toBe(true);
      const over = await page.run<string[]>(`(() => { const m = document.querySelector('.modal').getBoundingClientRect(); return [...document.querySelectorAll('.connbar-stop-slot .btn, .desk-call')].filter((b) => { const r = b.getBoundingClientRect(); return r.right > m.left && r.left < m.right && r.bottom > m.top; }).map((b) => b.innerText); })()`);
      expect(over, JSON.stringify(size)).toEqual([]);
    }
  });

  it('names the match whole on an upright screen', async () => {
    const left = core.state().matches.onField['1'];
    if (left) await ok(admin.post('/api/practice/discard', { matchKey: left }));
    await ok(admin.post('/api/practice/open', {}));
    const matchKey = core.state().matches.onField['1']!;
    await ok(admin.post('/api/match/start', { matchKey, override: true }));
    await open('Matches');
    await page.resize({ width: 768, height: 1024 });
    await wait(800);
    const cut = await page.run<boolean>(`(() => { const chip = document.querySelector('.connbar-match .chip').getBoundingClientRect(); const next = document.querySelector('.connbar > .btn.ghost.icon').getBoundingClientRect(); const box = document.querySelector('.connbar-match').closest('.connbar > *').getBoundingClientRect(); return chip.right > Math.min(next.left, box.right) + 1; })()`);
    await ok(admin.post('/api/robot/stop-all', {}));
    await ok(admin.post('/api/practice/discard', { matchKey }));
    expect(cut).toBe(false);
  });

  it('fits every page on a window of 800 and of 1024', { timeout: 180_000 }, async () => {
    const out: string[] = [];
    await open('Overview');
    const pages = await page.run<string[]>("[...document.querySelectorAll('.nav-item')].map((e) => e.textContent.trim())");
    for (const width of [800, 1024]) {
      await page.resize({ width, height: 768 });
      for (const name of pages) {
        await page.run(`[...document.querySelectorAll('.nav-item')].find((e) => e.textContent.trim() === ${JSON.stringify(name)}).click()`);
        await wait(1200);
        const past = await page.run<string[]>(`(() => { const main = document.querySelector('.page'); const edge = main.getBoundingClientRect().left + main.clientWidth; /* Typing in the team list needs its width, so it goes sideways with the number and Remove in place. The preview is a picture. */ const visible = [...main.querySelectorAll('*')].filter((e) => !e.closest('.mc-preview') && !(e.closest('.team-table') || e.querySelector('.team-table') && e.matches('.table-box'))).filter((e) => e.checkVisibility() && !e.closest('.sr-only') && e.getBoundingClientRect().width > 0); return [...visible.filter((e) => /auto|scroll|hidden/.test(getComputedStyle(e).overflowX) && getComputedStyle(e).textOverflow !== 'ellipsis' && e.scrollWidth > e.clientWidth + 1).map((e) => Object.assign(e, { over: e.scrollWidth - e.clientWidth })), ...visible.filter((e) => e.getBoundingClientRect().right > edge + 1)].slice(0, 6).map((e) => e.tagName + '.' + (e.getAttribute('class') ?? '') + ' ' + (e.over ?? '') + ' ' + Math.round(e.getBoundingClientRect().right - edge) + ' ' + e.textContent.trim().slice(0, 40)); })()`);
        // What is on now stays beside the picture: its words never run under the buttons of SHOW NOW.
        if (name === 'Crowd') out.push(...(await page.run<string[]>(`[...document.querySelectorAll('.cr-pic dd')].filter((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().right > document.querySelector('.cr-side').getBoundingClientRect().left - 4; }).map((e) => e.innerText)`)).map((w) => `${width} Crowd: ${w}`));
        if (past.length > 0) out.push(`${width} ${name}: ${past.join(' | ')}`);
        if (process.env.LAYOUT_SHOTS) {
          mkdirSync(process.env.LAYOUT_SHOTS, { recursive: true });
          writeFileSync(join(process.env.LAYOUT_SHOTS, `fit-${width}-${name.replace(/\W+/g, '-')}.png`), await page.screenshot());
        }
      }
    }
    expect(out).toEqual([]);
  });

  it('warns at the desk of wrong codes while the Overview is open', async () => {
    const shot = async (name: string) => {
      await page.run(`[...document.querySelectorAll('.ready-item, .cd-callout')].find((e) => e.textContent.includes('wrong codes'))?.scrollIntoView({ block: 'center' })`);
      if (!process.env.LAYOUT_SHOTS) return;
      mkdirSync(process.env.LAYOUT_SHOTS, { recursive: true });
      writeFileSync(join(process.env.LAYOUT_SHOTS, `${name}.png`), await page.screenshot());
    };
    await open('Overview');
    const guesser = device();
    for (let i = 0; i < 30; i += 1) await guesser.post('/api/session/sign-in', { role: 'scorer', code: `wrong-${i}` });
    await wait(5000);
    expect(await page.run<string>('document.body.innerText')).toContain('Someone may be guessing. Check who is on this network.');
    await shot('ready-check-wrong-codes');
    await open('Roles and access');
    expect(await page.run<string>('document.body.innerText')).toContain('wrong codes in the last 10 minutes');
    await shot('roles-wrong-codes');
  });

  it('says what to do about a robot, and never that saving works, once the core is gone', async () => {
    await open('Matches');
    await core.close();
    await wait(4000);
    const says = await page.run<string>('document.body.innerText');
    expect(says).toContain('cannot reach its core');
    expect(says).toContain('If a robot must stop, stop it by hand now.');
    expect(says).not.toContain('Saving works');
    expect(says).toContain('Saving is not confirmed');
  });
});
