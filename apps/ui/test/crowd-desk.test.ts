/**
 * The CROWD page on a real core, with a real audience display and pit page beside it: what the desk presses is what the
 * screens show. Set LAYOUT_SHOTS to a folder to keep pictures. Skipped only where no Chrome or Edge is installed.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CrowdNow } from '@openarena/domain';
import { startCore, type RunningCore } from '../../core/src/core.js';
import { Device } from '../../core/test/device.js';
import { findBrowser, startDisplay, type Display } from '../../../surfaces/test/browser.js';
import { textProblems } from '../../../surfaces/test/text-fit.js';

const browser = findBrowser();
const CODE = 'gw-admin-71x';
const SIZES = [{ width: 1366, height: 768 }, { width: 1024, height: 768 }];
const TV = { width: 1366, height: 768 };
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const ok = async (r: Promise<{ status: number; body: any }>) => {
  const { status, body } = await r;
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};

describe.skipIf(!browser)('the CROWD page on a real core', () => {
  let root: string;
  let core: RunningCore;
  let desk: Display;
  let tv: Display;
  let pit: Display;
  let admin: Device;
  let program = '';
  const url = (path: string) => `http://127.0.0.1:${core.port}${path}`;
  const until = async (page: Display, ready: string) => {
    for (const end = performance.now() + 12_000; !(await page.run<boolean>(`Boolean(${ready})`)); await wait(50)) if (performance.now() > end) throw new Error(`Never: ${ready} in ${(await page.run<string>('(document.querySelector("main") ?? document.body).innerText')).slice(0, 700)}`);
  };
  const says = (page: Display, words: string) => until(page, `document.body.innerText.replace(/\\s+/g, ' ').toUpperCase().includes(${JSON.stringify(words)})`);
  /** A press with the mouse, on the middle of the button that starts with these words. */
  const press = async (label: string, within = 'main', whole = label === 'SCREENS') => {
    const find = `[...document.querySelectorAll('${within} button')].filter((e) => e.checkVisibility() && !e.disabled).find((e) => (e.getAttribute('aria-label') ?? e.innerText).replace(/\\s+/g, ' ').trim().toUpperCase()${whole ? ' === ' : '.startsWith'}(${JSON.stringify(label)}))`;
    await until(desk, find);
    const p = await desk.run<{ x: number; y: number }>(`(() => { const el = ${find}; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await desk.mouse(p.x, p.y, 1);
  };
  const view = async (): Promise<CrowdNow> => (await admin.get('/api/crowd')).body;
  const found: string[] = [];
  /** The part that is open, at each size: every word whole, and STOP and EMERGENCY in view. */
  const look = async (name: string) => {
    for (const size of SIZES) {
      await desk.resize(size);
      await wait(400);
      const bad = await desk.run<string[]>(`(() => {
        const out = [];
        for (const words of ['EMERGENCY', 'STOP']) {
          const b = [...document.querySelectorAll('button')].find((e) => e.textContent.toUpperCase().includes(words) && !e.closest('main'));
          const r = b?.getBoundingClientRect();
          if (!r || r.top < 0 || r.right > innerWidth || !b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) out.push(words + ' is not in view');
        }
        const main = document.querySelector('main');
        if (main.scrollWidth > main.clientWidth + 1) out.push('the page is wider than its place');
        for (const b of main.querySelectorAll('.crowd button')) if (b.checkVisibility() && b.getBoundingClientRect().height < 45) out.push(b.innerText + ' is lower than 45 px');
        return out;
      })()`);
      found.push(...[...bad, ...(await textProblems(desk)).filter((p) => /\.(cr|crowd|evs)/.test(p) && !p.includes('is under #root .evs-foot'))].map((p) => `${name}, ${size.width}: ${p}`));
      const dir = process.env.LAYOUT_SHOTS;
      if (dir) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `desk-${program}-${name}-${size.width}.png`), await desk.screenshot());
      }
    }
    await desk.resize(SIZES[0]!);
    // The menu slides out again.
    await wait(400);
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-crowd-desk-'));
    const ui = fileURLToPath(new URL('..', import.meta.url));
    await build({ root: ui, configFile: join(ui, 'vite.config.ts'), logLevel: 'error', build: { outDir: join(root, 'ui'), emptyOutDir: true, sourcemap: false, minify: false } });
    [desk, tv, pit] = await Promise.all([startDisplay(browser!), startDisplay(browser!), startDisplay(browser!)]);
  }, 180_000);
  afterAll(async () => {
    await Promise.all([desk?.close(), tv?.close(), pit?.close()]);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 60_000);

  for (const [id, pack, each] of [['frc', 'frc-2026-rebuilt', 3], ['ftc', 'ftc-2026-27-biobuzz', 2]] as const)
    it(`puts on the screens what the desk chooses, ${id}`, { timeout: 240_000 }, async () => {
      program = id;
      found.length = 0;
      core = await startCore(
        { dataDir: join(root, id, 'data'), settingsDir: join(root, id, 'machine'), lan: false, surfacesDir: fileURLToPath(new URL('../../../surfaces', import.meta.url)), uiDir: join(root, 'ui'), host: '127.0.0.1', port: 0, eventKey: 'crowd-desk', program: id, version: 'test' },
        { loopbackIsDesk: false },
      );
      try {
        admin = new Device(() => `http://127.0.0.1:${core.port}`);
        await ok(admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
        const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(Date.now());
        await ok(admin.post('/api/event/settings', { settings: { eventKey: 'crowd-desk', name: 'Fern Hollow Scrimmage', shortName: 'Fern Hollow', startDate: day, endDate: day, timeZone: 'America/Los_Angeles', programId: id, seasonPackId: pack, eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'otherHost', hostName: 'A Host', fields: [{ fieldId: '1', label: 'Field 1' }] } }));
        await ok(admin.post('/api/wizard/finish'));
        await ok(admin.post('/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: each * 8 }, (_, i) => `${25501 + i},Fixture Team ${i + 1}`)].join('\n') }));
        const gen = await ok(admin.post('/api/schedule/generate', { matchesPerTeam: 3, minGapMatches: 0, seed: 'fixture', startAt: new Date(Date.now() + 20 * 60_000).toISOString(), iterations: 200 }));
        await ok(admin.post('/api/schedule/publish', { draftId: gen.result.draftId, acceptFailedChecks: true }));
        for (const role of ['desk', 'official']) await ok(admin.post('/api/session/sign-in', { role, code: CODE }));
        await tv.visit(url('/s/display/'), TV, 'document.body.innerText.length > 5', new Map());
        await pit.visit(url('/s/pit/'), TV, 'document.body.innerText.length > 5', new Map());
        await desk.visit(url('/app/'), SIZES[0]!, "document.querySelector('.nav-item')", admin.cookies);
        await desk.run(`[...document.querySelectorAll('.nav-item')].find((e) => e.textContent.trim() === 'Crowd').click()`);

        // SHOW NOW: on the audience display at once, and the desk counts the screens that really draw it.
        await says(desk, 'SHOW NOW');
        await press('THANK-YOU SLIDES');
        await says(tv, 'THANK YOU');
        await says(desk, 'ON 1 OF 1');
        await look('now-item');
        await press('BACK TO NORMAL');
        await until(tv, "!document.body.innerText.includes('THANK YOU')");
        await look('now');

        // The switches.
        await press('FEATURES');
        await says(desk, 'TURN OFF ALL FEATURES');
        await look('features');
        await press('SCROLLING RANKINGS');
        await says(desk, 'SAVED');
        await says(desk, 'UNDO: SCROLLING RANKINGS OFF');
        expect((await view()).settings.on!.rankings).toBe(false);
        await press('UNDO');
        await until(desk, `document.querySelector('[aria-label="SCROLLING RANKINGS"][role=switch]').ariaChecked === 'true'`);
        expect((await view()).settings.on!.rankings).toBe(true);
        await press('TURN OFF ALL FEATURES');
        await says(desk, 'TURN 4 BACK ON');
        await look('all-off');
        await press('TURN 4 BACK ON');
        await says(desk, 'TURN OFF ALL FEATURES');
        for (const [name, part] of [['UP NEXT', 'up-next'], ["EVERY TEAM'S NEXT MATCH", 'teams-next'], ['BREAK COUNTDOWN', 'break']] as const) {
          await press(`SETTINGS OF ${name}`);
          await until(desk, `document.querySelector('.crowd h1')?.innerText.toUpperCase() === ${JSON.stringify(name)}`);
          await look(`settings-${part}`);
          await press('BACK TO THE FEATURES');
        }

        // The slides: a new card, and its words on the desk.
        await press('MESSAGES');
        await press('SETTINGS OF THANK-YOU SLIDES');
        await says(desk, 'ADD A CARD');
        await look('slides');
        await press('ADD A CARD');
        await until(desk, "document.querySelector('.cr-form input')");
        await wait(700);
        await desk.run(`(() => { const [a, b] = document.querySelectorAll('.cr-form input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; for (const [el, v] of [[a, 'the kitchen'], [b, 'Thank you for lunch']]) { set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
        await press('SAVE', '.modal');
        await says(desk, 'UNDO: NEW CARD');
        expect((await view()).settings.thanks!.at(-1)).toMatchObject({ title: 'THE KITCHEN', line: 'Thank you for lunch' });
        await press('BACK TO THE FEATURES');

        // A name for the pit page of this device, and its group.
        await press('SCREENS');
        await says(desk, 'NO NAME YET');
        await press('LOBBY');
        await says(desk, 'LOBBY SCREEN');
        await look('screens');
        expect((await view()).seen.find((s) => s.kind === 'pit')).toMatchObject({ name: 'Lobby screen', group: 'lobby' });

        // A loaded match: SHOW MATCH gives it the screen, and only SHOW ANYWAY opens one pick over it.
        await press('SCREENS NOW');
        const matchKey = core.state().matches.order[0]!;
        await ok(admin.post('/api/match/load', { matchKey }));
        await until(desk, "[...document.querySelectorAll('.cr-acts button')].some((b) => /^SHOW Q/.test(b.innerText))");
        await press('SHOW Q');
        await says(desk, 'IS LOADED');
        await look('now-locked');
        await press('SHOW ANYWAY');
        await press('THANK-YOU SLIDES');
        await says(tv, 'THANK YOU');

        // START takes it back from the message alone, while the screen can fetch nothing. A SHOW from before it is refused.
        await tv.run('(() => { window.fetch = () => new Promise(() => {}); })()');
        const { seq } = await view();
        const started = performance.now();
        await ok(admin.post('/api/match/start', { matchKey, anyway: true, override: true }));
        expect((await admin.post('/api/crowd/show', { id: 'thanks', seq, anyway: true })).body.says).toBe('NOT SHOWN, Q1 STARTED');
        await until(tv, "!document.body.innerText.includes('THANK YOU')");
        expect(performance.now() - started).toBeLessThan(3000);
        await says(desk, 'HAS THE SCREEN');
        expect(await desk.run("[...document.querySelectorAll('.cr-tile')].every((b) => b.disabled) && !document.querySelector('.cr-any')")).toBe(true);
        await look('now-running');
        expect(found).toEqual([]);
      } finally {
        await core.close();
      }
    });
});
