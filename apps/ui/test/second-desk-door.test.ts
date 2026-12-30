/**
 * The desk on a second computer over the event network's HTTPS address, in a real browser with a real core: the switch
 * on the main desk, the sign-in, what stays on the OpenArena computer, and the page after its sign-in ended. Skipped
 * only where no Chrome or Edge is installed.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../../core/src/core.js';
import { Device } from '../../core/test/device.js';
import { findBrowser, startDisplay, type Display } from '../../../surfaces/test/browser.js';
import { logged } from '../../core/test/logged.js';

const CODE = 'gw-admin-71x';
const AWAY = '127.0.0.2';
const SIZE = { width: 1440, height: 900 };
const ui = fileURLToPath(new URL('..', import.meta.url));
const browser = findBrowser();

let root: string;
let core: RunningCore;
let page: Display;
let app: string;
const main = new Device(() => `http://127.0.0.1:${core.port}`);

const good = async (path: string, body: unknown = {}) => {
  const r = await main.post(path, body);
  expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(200);
  return r.body;
};
const until = async (what: string, ms = 8000) => {
  for (const from = performance.now(); !(await page.run(`Boolean(${what})`)); ) {
    if (performance.now() - from > ms) throw new Error(`Never came: ${what}\n${await page.run('document.body.innerText')}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const shown = (text: string) => until(`document.body.innerText.includes(${JSON.stringify(text)})`);
const button = (text: string) => `[...document.querySelectorAll('button')].find((b) => b.checkVisibility() && !b.closest('[role=menubar]') && !b.disabled && [b.textContent.trim()].some((t) => t.startsWith(${JSON.stringify(text)}) || t.endsWith(${JSON.stringify(text)})))`;
const press = async (text: string) => {
  await until(button(text));
  // A question takes no press right after it comes up.
  await page.run(`new Promise((r) => setTimeout(r, 650))`);
  await page.run(`${button(text)}.click()`);
};
const type = async (selector: string, value: string) => {
  await until(`document.querySelector(${JSON.stringify(selector)})`);
  await page.run(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
};
const shot = async (name: string, at?: string) => {
  if (!process.env.LAYOUT_SHOTS) return;
  if (at) await page.run(`void [...document.querySelectorAll('.card')].find((c) => c.innerText.toUpperCase().startsWith(${JSON.stringify(at.toUpperCase())}))?.scrollIntoView()`);
  mkdirSync(process.env.LAYOUT_SHOTS, { recursive: true });
  writeFileSync(join(process.env.LAYOUT_SHOTS, `${name}.png`), await page.screenshot());
};
const boot = async (lan: boolean) => {
  core = await startCore(
    { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan, surfacesDir: null, uiDir: join(root, 'ui'), host: '127.0.0.1', port: 0, eventKey: 'second-door', program: 'ftc', version: 'test' },
    { lanHooks: { interfaces: () => [{ name: 'test', address: AWAY, looksLikeField: false }], teamTools: () => [] } },
  );
};
const signIn = async () => {
  await type('#second-code', CODE);
  await press('Sign in');
};
const count = (kind: string) => core.log.events.filter((e) => e.type === kind).length;

describe.skipIf(!browser)('the door of the second desk', () => {
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-door-'));
    await build({ root: ui, configFile: join(ui, 'vite.config.ts'), logLevel: 'error', build: { outDir: join(root, 'ui'), sourcemap: false, minify: false } });
    await boot(false);
    await good('/api/wizard/admin-code', { code: CODE, confirm: CODE });
    await good('/api/event/settings', {
      settings: { eventKey: 'second-door', name: 'Shop scrimmage', shortName: 'Shop scrim', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] },
    });
    await good('/api/wizard/finish');
    await good('/api/settings/network', { bindings: [{ address: AWAY, category: 'production' }] });
    await core.close();
    await boot(true);
    app = `${core.lan().endpoints[0]!.url}app/`;
    page = await startDisplay(browser!);
  }, 120_000);
  afterAll(async () => {
    await page?.close();
    await core?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 60_000);

  it('the main desk turns it on with the admin code, and shows the address', { timeout: 60_000 }, async () => {
    await page.visit(`http://127.0.0.1:${core.port}/app/`, SIZE, "document.querySelector('.connbar-time')", main.cookies);
    await press('Displays');
    await until(`document.querySelector('[aria-label="Admin code to turn on the second desk"]')`);
    await shot('door-1-main-off', 'Second desk');
    await type('[aria-label="Admin code to turn on the second desk"]', CODE);
    await page.run(`new Promise((r) => setTimeout(r, 650))`);
    await page.run(`[...document.querySelectorAll('.switch')].find((s) => s.innerText.includes('Second desk')).querySelector('input').click()`);
    await until(`document.querySelector('[aria-label="QR code for ${app}"]')`);
    await shown('No second desk is signed in.');
    await shot('door-2-main-on', 'Second desk');
  });

  it('the second computer signs in, and is listed by its name', { timeout: 60_000 }, async () => {
    await page.visit(app, SIZE, "document.querySelector('#second-code')", new Map());
    expect(await page.run(`[...document.querySelectorAll('button')].filter((b) => b.textContent.includes('Stop All')).length`)).toBe(0);
    await shown('This page cannot stop a robot now. If one must stop, stop it by hand.');
    await shot('door-3-sign-in');
    await type('#second-name', 'Scorer table laptop');
    await type('#second-code', 'not-the-code');
    await press('Sign in');
    await shown('That code is not right.');
    await signIn();
    await until("document.querySelector('.connbar-time')");
    await shot('door-4-open');
    expect((await main.get('/api/desk')).body.sessions.map((s: { desk?: string }) => s.desk)).toContain('Scorer table laptop');
  });

  it('says where the rest is done', { timeout: 60_000 }, async () => {
    await press('Displays');
    await shown('Do this on the OpenArena computer.');
    await shot('door-5-displays', 'Second desk');
    expect(await page.run(`document.querySelector('#net-port')`)).toBeNull();
    await press('Settings');
    await shown('Do this on the OpenArena computer.');
    await shot('door-6-settings');
    await press('Reports and backup');
    await shown('Do this on the OpenArena computer.');
    expect(await page.run('document.body.innerText')).not.toContain(root);
  });

  it('keeps what was typed when it is signed out, and Stop All and Emergency still go through', { timeout: 90_000 }, async () => {
    const stop = () => page.run(`(() => { const r = document.querySelector('.connbar-stop-all').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; })()`);
    const stood = await stop();
    await press('Event');
    await press('EVENT DETAILS');
    await type('[aria-label="Admin code"]', CODE);
    await press('Sign in');
    await type('#ev-host', 'Half typed');
    const { sessions } = (await main.get('/api/desk')).body;
    await good('/api/settings/second-desk/end', { ref: sessions.find((s: { desk?: string }) => s.desk).ref });
    await shown('What you typed is still here.');
    await shown('Stop All and Emergency still go through.');
    expect(await page.run('document.body.innerText')).not.toContain('by hand');
    // Emergency must not come up where Stop All stood.
    expect(await stop()).toEqual(stood);
    await shot('door-7-ended');
    await press('Stop All');
    for (const from = performance.now(); count('desk.robot.stopAll') === 0 && performance.now() - from < 5000; ) await new Promise((r) => setTimeout(r, 50));
    expect(logged(core).filter((e) => e.type === 'desk.robot.stopAll').at(-1)?.data).toMatchObject({ via: 'secondDesk' });
    await press('Emergency');
    await until(button('Raise banner'));
    await shot('door-8-emergency');
    await press('Raise banner');
    await until("!document.querySelector('[role=dialog]')");
    expect(core.state().alerts.emergency?.kind).toBe('hold');
    await good('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId });
    await signIn();
    await until("document.querySelector('.connbar-time')?.checkVisibility()");
    expect(await page.run(`document.querySelector('#ev-host')?.value`)).toBe('Half typed');
  });

  it('says when it is turned off, and asks for the sign-in once it is on again', { timeout: 60_000 }, async () => {
    await good('/api/settings/second-desk', { on: false });
    await shown('The second desk is turned off.');
    await shot('door-9-off');
    await good('/api/settings/second-desk', { on: true, adminCode: CODE });
    await until("document.querySelector('#second-code')");
    await signIn();
    await until("document.querySelector('.connbar-time')?.checkVisibility()");
  });
});
