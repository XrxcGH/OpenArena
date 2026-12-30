/** A real core with the built desk, and three browsers on it: the desk, an audience display, and a pit page. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';
import type { CrowdNow } from '@openarena/domain';
import { startCore, type RunningCore } from '../../core/src/core.js';
import { Device } from '../../core/test/device.js';
import { findBrowser, startDisplay, type Display } from '../../../surfaces/test/browser.js';
import { textProblems } from '../../../surfaces/test/text-fit.js';

export const browser = findBrowser();
export const CODE = 'gw-admin-71x';
const SIZES = [{ width: 1366, height: 768 }, { width: 1024, height: 768 }];
export const TV = { width: 1366, height: 768 };
export const PROGRAMS = [['frc', 'frc-2026-rebuilt', 3], ['ftc', 'ftc-2026-27-biobuzz', 2]] as const;
export const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
export const ok = async (r: Promise<{ status: number; body: any }>) => {
  const { status, body } = await r;
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};

export interface StandOptions {
  /** The folder and the pictures are named after it. */
  name: string;
  program: (typeof PROGRAMS)[number];
  fields?: number;
  settings?: object;
  startsInMin?: number;
}

/** Call it inside a describe: it builds the desk once and starts the browsers. */
export function crowdStand() {
  let root = '';
  let name = '';
  const stand = {
    core: null as unknown as RunningCore,
    desk: null as unknown as Display,
    tv: null as unknown as Display,
    pit: null as unknown as Display,
    admin: null as unknown as Device,
    /** What `look` found wrong. */
    found: [] as string[],
    /** How far the clock of the core is ahead. */
    aheadMs: 0,
    url: (path: string) => `http://127.0.0.1:${stand.core.port}${path}`,
    view: async (): Promise<CrowdNow> => (await stand.admin.get('/api/crowd')).body,
    async until(page: Display, ready: string, ms = 12_000) {
      for (const end = performance.now() + ms; !(await page.run<boolean>(`Boolean(${ready})`)); await wait(50)) if (performance.now() > end) throw new Error(`Never: ${ready} in ${(await page.run<string>('(document.querySelector("main") ?? document.body).innerText')).slice(0, 700)}`);
    },
    says: (page: Display, words: string) => stand.until(page, `document.body.innerText.replace(/\\s+/g, ' ').toUpperCase().includes(${JSON.stringify(words)})`),
    /** A press with the mouse, on the middle of the button that starts with these words. */
    async press(label: string, within = 'main', whole = label === 'SCREENS', times = 1) {
      const { desk } = stand;
      const find = `[...document.querySelectorAll('${within} button')].filter((e) => e.checkVisibility() && !e.disabled).find((e) => (e.getAttribute('aria-label') ?? e.innerText).replace(/\\s+/g, ' ').trim().toUpperCase()${whole ? ' === ' : '.startsWith'}(${JSON.stringify(label)}))`;
      await stand.until(desk, find);
      // A button that just came up drops a press (shell/Settle.tsx). A person is slower than that.
      if (await desk.run<boolean>(`${find}.closest('.settle') !== null`)) await wait(700);
      const at = (scroll: string) => desk.run<{ x: number; y: number }>(`(() => { const el = ${find}; ${scroll} const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      let p = await at("el.scrollIntoView({ block: 'center' });");
      // The page can still scroll or slide by itself just after a change, and the press then lands beside the button.
      for (let still = 0, left = 40; still < 2 && left > 0; left -= 1) {
        await wait(50);
        const next = await at('');
        still = Math.abs(next.x - p.x) < 1 && Math.abs(next.y - p.y) < 1 ? still + 1 : 0;
        p = next;
      }
      await desk.mouse(p.x, p.y, times);
    },
    /** The part that is open, at each size: every word whole, and STOP and EMERGENCY in view. */
    async look(part: string) {
      const { desk } = stand;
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
          const foot = main.querySelector('.evs-foot')?.getBoundingClientRect().top ?? innerHeight;
          main.scrollTop = 0;
          for (const b of main.querySelectorAll('.cr-main button')) if (b.getBoundingClientRect().bottom > foot + 1) out.push(b.innerText + ' is under the foot');
          for (const b of main.querySelectorAll('.crowd button')) if (b.checkVisibility() && b.getBoundingClientRect().height < 45) out.push(b.innerText + ' is lower than 45 px');
          return out;
        })()`);
        stand.found.push(...[...bad, ...(await textProblems(desk)).filter((p) => /\.(cr|crowd|evs)/.test(p) && !/is under (#root button and )?#root \.evs-foot|and #root button "(TURN OFF ALL FEATURES|TURN \d BACK ON|UNDO[^"]*)" overlap/.test(p))].map((p) => `${part}, ${size.width}: ${p}`));
        await stand.keep(desk, `desk-${name}-${part}-${size.width}`);
      }
      await desk.resize(SIZES[0]!);
      // The menu slides out again.
      await wait(400);
    },
    /** A picture in the folder LAYOUT_SHOTS, where that is set. */
    async keep(page: Display, file: string) {
      const dir = process.env.LAYOUT_SHOTS;
      if (!dir) return;
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${file}.png`), await page.screenshot());
    },
    /** An event with teams and a published schedule. */
    async open({ name: called, program: [id, pack, each], fields = 1, settings = {}, startsInMin = 20 }: StandOptions) {
      name = called;
      stand.found = [];
      stand.aheadMs = 0;
      stand.core = await startCore(
        { dataDir: join(root, called, 'data'), settingsDir: join(root, called, 'machine'), lan: false, surfacesDir: fileURLToPath(new URL('../../../surfaces', import.meta.url)), uiDir: join(root, 'ui'), host: '127.0.0.1', port: 0, eventKey: 'crowd-desk', program: id, version: 'test' },
        { loopbackIsDesk: false, now: () => new Date(Date.now() + stand.aheadMs) },
      );
      const admin = (stand.admin = new Device(() => stand.url('')));
      await ok(admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
      // An event where it is about 10:00 now: near midnight the matches would be on the next day.
      const ahead = ((10 - new Date().getUTCHours() + 36) % 24) - 12;
      const timeZone = `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
      const day = new Intl.DateTimeFormat('en-CA', { timeZone }).format(Date.now());
      await ok(admin.post('/api/event/settings', { settings: { eventKey: 'crowd-desk', name: 'Fern Hollow Scrimmage', shortName: 'Fern Hollow', startDate: day, endDate: day, timeZone, programId: id, seasonPackId: pack, eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'otherHost', hostName: 'A Host', fields: Array.from({ length: fields }, (_, i) => ({ fieldId: String(i + 1), label: `Field ${i + 1}` })), ...settings } }));
      await ok(admin.post('/api/wizard/finish'));
      await ok(admin.post('/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: each * 8 }, (_, i) => `${25501 + i},Fixture Team ${i + 1}`)].join('\n') }));
      const gen = await ok(admin.post('/api/schedule/generate', { matchesPerTeam: 3, minGapMatches: 0, seed: 'fixture', startAt: new Date(Date.now() + startsInMin * 60_000).toISOString(), iterations: 200 }));
      await ok(admin.post('/api/schedule/publish', { draftId: gen.result.draftId, acceptFailedChecks: true }));
      for (const role of ['desk', 'official']) await ok(admin.post('/api/session/sign-in', { role, code: CODE }));
    },
    /** The CROWD page on the desk. */
    async openDesk(before = '') {
      const { desk } = stand;
      await desk.visit(stand.url('/app/'), SIZES[0]!, "document.querySelector('.nav-item')", stand.admin.cookies);
      if (before) {
        await desk.run(before);
        await desk.reload("document.querySelector('.nav-item')");
      }
      await desk.run(`[...document.querySelectorAll('.nav-item')].find((e) => e.textContent.trim() === 'Crowd').click()`);
    },
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-crowd-desk-'));
    const ui = fileURLToPath(new URL('..', import.meta.url));
    await build({ root: ui, configFile: join(ui, 'vite.config.ts'), logLevel: 'error', build: { outDir: join(root, 'ui'), emptyOutDir: true, sourcemap: false, minify: false } });
    [stand.desk, stand.tv, stand.pit] = await Promise.all([startDisplay(browser!), startDisplay(browser!), startDisplay(browser!)]);
  }, 180_000);
  afterEach(() => stand.core?.close());
  afterAll(async () => {
    await Promise.all([stand.desk?.close(), stand.tv?.close(), stand.pit?.close()]);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 60_000);
  return stand;
}
