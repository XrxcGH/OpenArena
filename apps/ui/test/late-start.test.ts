/**
 * A start and a Stop All close together, on the desk page in a real browser on a real core. Skipped only where no
 * Chrome or Edge is installed.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../../core/src/core.js';
import { Device } from '../../core/test/device.js';
import { findBrowser, startDisplay, type Display } from '../../../surfaces/test/browser.js';

const ui = fileURLToPath(new URL('..', import.meta.url));
const browser = findBrowser();
const CODE = 'gw-admin-71x';
const PAD = 'Fixture button box';

describe.skipIf(!browser)('a start and a Stop All at the desk', () => {
  let root: string;
  let core: RunningCore;
  let b: Display;
  let key: string;
  const desk = new Device(() => `http://127.0.0.1:${core.port}`);
  const ok = async (path: string, body: unknown = {}) => {
    const r = await desk.post(path, body);
    expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBe(200);
    return r.body;
  };
  const matchState = () => core.state().matches.byKey[key]!.state;
  /** Waits in the page itself, so what comes after it is as fast as the page. */
  const once = (what: string) => `await new Promise((done, no) => { const end = Date.now() + 15000; const look = () => (${what}) ? done() : Date.now() > end ? no(new Error(document.body.innerText)) : setTimeout(look, 5); look(); });`;
  const inPage = (steps: string) => b.run<string>(`(async () => { ${steps}; return document.body.innerText; })()`);
  const startKey = "document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));";

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-late-start-ui-'));
    await build({ root: ui, configFile: join(ui, 'vite.config.ts'), logLevel: 'error', build: { outDir: join(root, 'ui'), emptyOutDir: true, sourcemap: false, minify: false } });
    b = await startDisplay(browser!);
    core = await startCore({ dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: join(root, 'ui'), host: '127.0.0.1', port: 0, eventKey: 'shop-late', program: 'ftc', version: 'test' }, { defaultBackupDir: null });
    await ok('/api/wizard/admin-code', { code: CODE, confirm: CODE });
    await ok('/api/event/settings', { settings: { eventKey: 'shop-late', name: 'Fixture Event', shortName: 'Fixture', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] } });
    await ok('/api/wizard/finish');
  }, 90_000);
  afterAll(async () => {
    await b?.close();
    await core?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 30_000);
  beforeEach(async () => {
    if (key) {
      await ok('/api/robot/stop-all');
      await ok('/api/practice/discard', { matchKey: key });
    }
    key = (await ok('/api/practice/open', { fieldId: '1', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] })).result.matchKey;
    await b.visit(`http://127.0.0.1:${core.port}/app/`, { width: 1366, height: 900 }, "document.querySelector('.connbar-stop-all')", desk.cookies);
    // The page has the match, and is between two reads of the state.
    await new Promise((done) => setTimeout(done, 1500));
  });

  it('starts at the first press once the page says that Stop All went through', { timeout: 60_000 }, async () => {
    for (let i = 0; i < 5; i += 1) {
      const said = await inPage(`document.querySelector('.connbar-stop-all').click(); ${once("document.querySelector('.toast')")} await new Promise((done) => setTimeout(done, 150)); ${startKey} ${once("/started on|Start again/.test(document.body.innerText)")}`);
      expect(said).not.toContain('Start again if the field is clear.');
      expect(matchState()).toBe('running');
      await ok('/api/match/abort', { matchKey: key });
      key = (await ok('/api/practice/again', { matchKey: key })).result.matchKey;
      await b.run("new Promise((done) => setTimeout(done, 1300 + Math.random() * 700))");
      await b.run("document.querySelectorAll('.toast button').forEach((x) => x.click())");
      await inPage(once("!document.querySelector('.toast')"));
    }
  });

  it('refuses a press that was on its way, and says why', { timeout: 60_000 }, async () => {
    await b.run(`(() => { const real = window.fetch; window.fetch = async (to, how) => { if (String(to) === '/api/match/start') await new Promise((go) => (window.letGo = go)); return real(to, how); }; })()`);
    await inPage(startKey);
    await ok('/api/robot/stop-all');
    const said = await inPage(`await new Promise((done) => setTimeout(done, 1500)); window.letGo(); ${once("/started on|Start again/.test(document.body.innerText)")}`);
    expect(said).toContain('Stop All was pressed after this start. Start again if the field is clear.');
    expect(matchState()).toBe('loaded');
  });

  it('lets go of a held Start button when Stop All is pressed on another desk', { timeout: 60_000 }, async () => {
    const pad = (...down: number[]) => `window.padDown = ${JSON.stringify(down)};`;
    await b.run(`localStorage.setItem('openarena.fieldKeys', JSON.stringify({ keysOn: true, fieldId: null, pad: { padId: ${JSON.stringify(PAD)}, start: 9, loadNext: null } })), location.reload()`);
    await new Promise((done) => setTimeout(done, 1500));
    await inPage(`${pad()} document.hasFocus = () => true; navigator.getGamepads = () => [{ id: ${JSON.stringify(PAD)}, connected: true, buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: window.padDown.includes(i) })) }]; ${once("document.querySelector('.connbar-stop-all')")} await new Promise((done) => setTimeout(done, 1500));`);
    // Held across a Stop All, wherever in the second between two reads of the state it falls.
    for (let i = 0; i < 4; i += 1) {
      await inPage(`${pad(9)} ${once("document.querySelector('.pad-hold')")}`);
      await ok('/api/robot/stop-all');
      await b.run('new Promise((done) => setTimeout(done, 1700))');
      expect(matchState()).toBe('loaded');
      await inPage(`${pad()} await new Promise((done) => setTimeout(done, ${200 + i * 210}))`);
    }
    await inPage(`${pad(9)} ${once("/started on/.test(document.body.innerText)")}`);
    expect(matchState()).toBe('running');
  });
});
