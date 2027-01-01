/**
 * The desk page on a second computer, in a real browser with a real core: its clock is 7 minutes off and in another
 * zone, and its link goes silent. Skipped only where no Chrome or Edge is installed.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setDayCount } from '@openarena/domain';
import { startCore, type RunningCore } from '../../core/src/core.js';
import { Device } from '../../core/test/device.js';
import { Relay } from '../../core/test/relay.js';
import { findBrowser, startDisplay, type Display } from '../../../surfaces/test/browser.js';
import { areasOf, draftOf } from '../src/lib/pits.js';
import { timeOf } from '../src/lib/time.js';

const CODE = 'gw-admin-71x';
const TZ = 'Asia/Kolkata';
const SIZE = { width: 1440, height: 900 };
const ui = fileURLToPath(new URL('..', import.meta.url));
const browser = findBrowser();

let root: string;
let core: RunningCore;
let relay: Relay;
let page: Display;
let first: Device;
let second: Device;

const good = async (d: Device, path: string, body: unknown = {}) => {
  const r = await d.post(path, body);
  expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(200);
  return r.body;
};
const until = async (what: string, ms = 8000) => {
  for (const from = performance.now(); !(await page.run(`Boolean(${what})`)); ) {
    if (performance.now() - from > ms) throw new Error(`Never came: ${what}\n${await page.run('document.body.innerText')}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const button = (text: string) => `[...document.querySelectorAll('button')].find((b) => b.checkVisibility() && !b.closest('[role=menubar]') && b.textContent.trim().startsWith(${JSON.stringify(text)}))`;
const press = async (text: string) => {
  await until(button(text));
  // A question takes no press right after it comes up.
  await page.run('new Promise((r) => setTimeout(r, 650))');
  await page.run(`${button(text)}.click()`);
};
const type = (selector: string, value: string) =>
  page.run(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
/** What a refused save says, on the page. */
const PROBLEM = "document.querySelector('.page .cd-callout.err[role=alert]')";
const value = (selector: string) => page.run<string>(`document.querySelector(${JSON.stringify(selector)})?.value`);
const shot = async (name: string) => {
  if (!process.env.LAYOUT_SHOTS) return;
  mkdirSync(process.env.LAYOUT_SHOTS, { recursive: true });
  writeFileSync(join(process.env.LAYOUT_SHOTS, `${name}.png`), await page.screenshot());
};
const open = async () => {
  await page.visit(`http://127.0.0.1:${relay.port}/app/`, SIZE, "document.querySelector('.connbar-clock-wall') && !document.getElementById('boot')", second.cookies);
  await until("document.querySelector('.connbar-time')");
};

describe.skipIf(!browser)('the desk on a second computer', () => {
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-second-'));
    const uiDir = join(root, 'ui');
    await build({ root: ui, configFile: join(ui, 'vite.config.ts'), logLevel: 'error', build: { outDir: uiDir, sourcemap: false, minify: false } });
    // This computer's clock is 7 minutes ahead.
    writeFileSync(join(uiDir, 'skew.js'), 'const Real = Date; const off = 7 * 60_000; window.Date = class extends Real { constructor(...a) { super(...(a.length ? a : [Real.now() + off])); } static now() { return Real.now() + off; } };');
    const index = join(uiDir, 'index.html');
    writeFileSync(index, readFileSync(index, 'utf8').replace('<head>', '<head><script src="./skew.js"></script>'));
    core = await startCore({ dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir, host: '127.0.0.1', port: 0, eventKey: 'two-desk', program: 'frc', version: 'test' });
    relay = await new Relay(() => core.port).listen();
    const base = () => `http://127.0.0.1:${core.port}`;
    [first, second] = [new Device(base), new Device(base)];
    await good(first, '/api/wizard/admin-code', { code: CODE, confirm: CODE });
    const day = new Date().toISOString().slice(0, 10);
    await good(first, '/api/event/settings', {
      settings: { eventKey: 'two-desk', name: 'Shop scrimmage', shortName: 'Shop scrim', startDate: day, endDate: day, timeZone: TZ, programId: 'frc', seasonPackId: 'frc-2026-rebuilt', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] },
    });
    await good(first, '/api/wizard/finish');
    await good(second, '/api/session/sign-in', { role: 'admin', code: CODE });
    page = await startDisplay(browser!);
  }, 120_000);
  afterAll(async () => {
    await page?.close();
    relay?.close();
    await core?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 60_000);

  it("shows the core's time in the event's zone, also before the exact time was read", { timeout: 60_000 }, async () => {
    // The first answer to "what time is it" never comes.
    relay.swallow = 'GET /api/time';
    await open();
    const wall = () => page.run<string>("document.querySelector('.connbar-clock-wall').textContent");
    const near = (ms: number) => [-60_000, 0, 60_000].map((d) => timeOf(ms + d, TZ, false, 'en-US'));
    expect(relay.swallow).toBeNull();
    expect(near(Date.now())).toContain(await wall());
    await until("performance.now() > 9000", 12_000);
    expect(near(Date.now())).toContain(await wall());
    await shot('second-desk-clock');
  });

  it('says that the link is lost, keeps what was typed, and Stop All gets through', { timeout: 90_000 }, async () => {
    await open();
    await good(first, '/api/practice/open', { sides: [{ id: 'red', teams: ['25501', '25502', '25503'] }, { id: 'blue', teams: ['25504', '25505', '25506'] }] });
    await good(first, '/api/match/start', { matchKey: 'pm1', withoutTablets: true });
    await press('Event');
    await press('EVENT DETAILS');
    await until("document.querySelector('#ev-host')");
    await type('#ev-host', 'Fixture host');
    relay.cut();
    await until("document.querySelector('.standby')?.checkVisibility()", 9000);
    // Only Emergency and Stop All are left to press.
    expect(await page.run("[...document.querySelectorAll('.page button, .page input, .side-nav button, .connbar button')].filter((b) => b.checkVisibility()).map((b) => b.textContent.trim())")).toEqual([expect.stringContaining('Emergency'), expect.stringContaining('Stop All')]);
    await shot('second-desk-lost');
    await page.run("document.querySelector('.connbar-stop-all:not([hidden] *)').click()");
    await until("document.querySelector('.desk-emergency')");
    await new Promise((r) => setTimeout(r, 16_000));
    expect(core.state().matches.byKey.pm1!.state).toBe('running');
    await shot('second-desk-stop-waiting');
    relay.mend();
    for (const from = performance.now(); core.state().matches.byKey.pm1!.state === 'running'; await new Promise((r) => setTimeout(r, 50))) {
      if (performance.now() - from > 5000) throw new Error('Stop All did not get through');
    }
    await until("document.querySelector('#ev-host')?.checkVisibility()", 8000);
    expect(await value('#ev-host')).toBe('Fixture host');
    await shot('second-desk-back');
  });

  it('says that another desk changed the same field, and saves only after that', { timeout: 60_000 }, async () => {
    await open();
    await press('Event');
    await press('EVENT DETAILS');
    await until("document.querySelector('#ev-host')");
    await type('#ev-host', 'Second host');
    await good(first, '/api/event/settings', { settings: { hostName: 'First host' } });
    // The page has read the change by now, and still tells of it.
    await new Promise((r) => setTimeout(r, 4000));
    // The second half of a double tap comes the moment the page has the answer: it never saves over what nobody read.
    await until(button('Save'));
    await page.run(`new Promise((done) => { ${button('Save')}.click(); const look = () => (${PROBLEM} && !${button('Save')}.disabled ? done(${button('Save')}.click()) : setTimeout(look, 5)); look(); })`);
    await new Promise((r) => setTimeout(r, 500));
    expect(await page.run(`${PROBLEM}.textContent`)).toContain('host name, now "First host"');
    expect(core.state().event.settings!.hostName).toBe('First host');
    await shot('second-desk-changed');
    await press('Save');
    await until(`!${PROBLEM}`);
    expect(core.state().event.settings!.hostName).toBe('Second host');
  });

  it('takes back only its own change of the crew', { timeout: 60_000 }, async () => {
    await good(first, '/api/practice/discard', { matchKey: 'pm1' });
    const { starting } = (await first.get('/api/crew')).body;
    await good(first, '/api/crew/setup', { setup: starting });
    await open();
    await press('Crew');
    await press('At the desk');
    await until(button('Undo: back to'));
    // Another desk changes something else: the undo would put that back too.
    const { setup } = (await first.get('/api/crew')).body;
    expect(setup.headReferee).toBe('desk');
    await good(first, '/api/crew/setup', { setup: { ...setup, missingTablet: 'askDesk' }, from: setup });
    await until(`!${button('Undo: back to')}`);
    await press('Do not start');
    await press('Undo: back to');
    await until(`!${button('Undo: back to')}`);
    expect(core.state().crew!.setup).toMatchObject({ headReferee: 'desk', missingTablet: 'askDesk' });
  });

  it('says what a setting is now when another desk changed it at the same moment', { timeout: 60_000 }, async () => {
    await open();
    await press('Event');
    await press('MATCH TIMES');
    const plus = `document.querySelector('[aria-label="Raise AUTO"]')`;
    await until(plus);
    await page.run(`${plus}.click()`);
    await good(first, '/api/event/rules', { changes: [{ key: 'match.autoSec', value: 27 }], keepTimes: true });
    await until("document.body.innerText.includes('CHANGED IN ANOTHER WINDOW')");
    expect(await page.run('document.body.innerText')).toContain('AUTO WAS CHANGED IN ANOTHER WINDOW. IT IS 0:27 NOW');
    expect(core.state().event.rules).toMatchObject({ 'match.autoSec': 27 });
    await shot('second-desk-rule');
    await press('TRY AGAIN');
    await until("!document.body.innerText.includes('CHANGED IN ANOTHER WINDOW')");
    expect(core.state().event.rules).toMatchObject({ 'match.autoSec': 21 });
  });

  it('takes back only its own change of the day plan', { timeout: 60_000 }, async () => {
    await good(first, '/api/teams/import', { csv: ['number', ...Array.from({ length: 24 }, (_, i) => 25501 + i)].join('\n') });
    await open();
    await press('Day plan');
    await press('Make my day');
    await press('Questions');
    await press('More');
    const rest = 'document.querySelector(\'[aria-label="More"] button:last-of-type\')';
    await until(rest);
    await page.run(`${rest}.click()`);
    await until(button('Undo'));
    await shot('second-desk-day');
    const day = core.state().schedule.day!;
    await good(first, '/api/day/save', { plan: { ...day.plan, crewLunchMin: 60 }, rev: day.rev, change: "The crew's lunch" });
    await until(`!${button('Undo')}`);
    expect(core.state().schedule.day!.plan.crewLunchMin).toBe(60);
  });

  it('brings the day of selection back when None for the playoffs is undone by choosing a day again', { timeout: 60_000 }, async () => {
    const day = core.state().schedule.day!;
    await good(first, '/api/day/save', { plan: setDayCount(day.plan, 2), rev: day.rev, change: '2 days' });
    const plan = () => core.state().schedule.day!.plan;
    const saved = async (what: () => boolean) => {
      for (const from = performance.now(); !what(); await new Promise((r) => setTimeout(r, 20))) if (performance.now() - from > 8000) throw new Error(`Never saved: ${what}`);
    };
    await open();
    await press('Day plan');
    await press('Questions');
    const select = "[...document.querySelectorAll('select')].find((e) => [...e.options].some((o) => o.text === 'The day before'))";
    await until(select);
    await page.run(`(() => { const e = ${select}; e.value = '0'; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await saved(() => plan().selection?.day === 0 && plan().playoffs?.day === 1);
    const { selection, playoffs } = plan();
    await press('None');
    await saved(() => plan().playoffs === null);
    await press('Last day');
    await saved(() => plan().playoffs !== null);
    expect([plan().selection, plan().playoffs]).toEqual([selection, playoffs]);
    await good(first, '/api/day/save', { plan: day.plan, rev: core.state().schedule.day!.rev, change: '1 day' });
  });
  it('has no undo for what another desk had just set to the same', { timeout: 60_000 }, async () => {
    const crew = (await first.get('/api/crew')).body;
    const setup = crew.setup ?? crew.starting;
    await good(first, '/api/crew/setup', { setup: { ...setup, headReferee: 'tablet' } });
    await open();
    await press('Crew');
    await until(button('At the desk'));
    await good(first, '/api/crew/setup', { setup: { ...setup, headReferee: 'desk' }, from: { ...setup, headReferee: 'tablet' } });
    await press('At the desk');
    await new Promise((r) => setTimeout(r, 2500));
    expect(await page.run(`Boolean(${button('Undo: back to')})`)).toBe(false);
    // The same for a setting of the event.
    await press('Event');
    await press('MATCH TIMES');
    const plus = `document.querySelector('[aria-label="Raise AUTO"]')`;
    await until(plus);
    await page.run(`${plus}.click()`);
    await good(first, '/api/event/rules', { changes: [{ key: 'match.autoSec', value: 22 }], keepTimes: true });
    await new Promise((r) => setTimeout(r, 2500));
    expect(core.state().event.rules).toMatchObject({ 'match.autoSec': 22 });
    expect(await page.run(`Boolean(${button('UNDO')})`)).toBe(false);
  });

  it('a save whose answer was lost does not hold the page, and is not taken for a change of another desk', { timeout: 90_000 }, async () => {
    await open();
    await press('Day plan');
    await press('Questions');
    await press('More');
    const rest = 'document.querySelector(\'[aria-label="Rest between matches: more"]\')';
    await until(rest);
    const before = core.state().schedule.day!;
    // The core saves this one, and its answer never comes.
    relay.swallow = '{"ok":true,"seq":';
    await page.run(`${rest}.click()`);
    const sent = performance.now();
    for (const from = performance.now(); core.state().schedule.day!.rev === before.rev && performance.now() - from < 5000; ) await new Promise((r) => setTimeout(r, 20));
    expect(core.state().schedule.day!.rev).toBe(before.rev + 1);
    relay.cut();
    await until("document.querySelector('.standby')?.checkVisibility()", 9000);
    // The save gives up after 10 s. With the link back by then, the page would send it again by itself.
    await new Promise((r) => setTimeout(r, Math.max(0, sent + 12_000 - performance.now())));
    relay.mend();
    // The browser first tries its other old connections, which this relay never brings back.
    await until(`${rest}?.checkVisibility()`, 30_000);
    await until("document.body.innerText.toUpperCase().includes('NOT SAVED YET')", 9000);
    await shot('second-desk-answer-lost');
    await page.run(`${rest}.click()`);
    for (const from = performance.now(); core.state().schedule.day!.rev < before.rev + 2 && performance.now() - from < 30_000; ) await new Promise((r) => setTimeout(r, 20));
    // Checked first: a change that never came is not a wrong step.
    expect(core.state().schedule.day!.rev).toBe(before.rev + 2);
    const step = core.state().schedule.day!.previous!.restMin - before.plan.restMin;
    expect(step).toBeGreaterThan(0);
    expect(core.state().schedule.day!.plan.restMin).toBe(before.plan.restMin + 2 * step);
    expect(await page.run('document.body.innerText')).not.toContain('changed in another window');
    await until(button('Undo'));
  });

  it('sends a change of the day again when it went out on a dead connection', { timeout: 90_000 }, async () => {
    await open();
    await press('Day plan');
    await press('Questions');
    await press('More');
    const rest = 'document.querySelector(\'[aria-label="Rest between matches: more"]\')';
    await until(rest);
    const before = core.state().schedule.day!.rev;
    // Only this connection is dead: the page still reaches the core.
    relay.swallow = 'POST /api/day/save';
    await page.run(`${rest}.click()`);
    for (const from = performance.now(); core.state().schedule.day!.rev === before && performance.now() - from < 25_000; ) await new Promise((r) => setTimeout(r, 20));
    expect(relay.swallow).toBeNull();
    expect(core.state().schedule.day!.rev).toBe(before + 1);
    await until(button('Undo'));
    expect((await page.run<string>('document.body.innerText')).toUpperCase()).not.toContain('NOT SAVED YET');
  });

  it('says on the questions where a lunch and a block went when the days change', { timeout: 60_000 }, async () => {
    const { plan } = core.state().schedule.day!;
    const save = (next: object, change: string) => good(first, '/api/day/save', { plan: next, rev: core.state().schedule.day!.rev, change });
    const two = setDayCount(plan, 2);
    const photo = { id: 'photo1', kind: 'own', title: 'Photo', min: 10, place: { at: 'time', day: 1, time: '15:00' } };
    await save({ ...two, blocks: [...two.blocks.map((b) => (b.kind === 'lunch' && b.place.at === 'time' && b.place.day === 0 ? { ...b, place: { at: 'match', number: 200, day: 0 } } : b)), photo] }, 'By hand');
    await open();
    await press('Day plan');
    await press('Questions');
    await until("document.querySelector('.day-warnings')?.textContent.includes('Lunch on day 1 is at 12:00 now: match 200 is not on that day')");
    await shot('second-desk-lunch-moved');
    await page.run("[...document.querySelectorAll('[aria-label=\"Days\"] button')].find((b) => b.textContent.trim() === '1').click()");
    await until("document.body.innerText.toLowerCase().includes('photo is on day 1 now.')");
    await save(plan, 'As it was');
  });

  it('publishes a schedule in spite of its checks only while it is the one that was checked', { timeout: 60_000 }, async () => {
    await good(first, '/api/day/schedule');
    await open();
    await press('Day plan');
    await until(button('Publish the schedule'));
    // The event is today, so some of its matches may be planned for earlier than now.
    await page.run("document.querySelector('.day-go').disabled && [...document.querySelectorAll('label.checkbox')].find((l) => l.textContent.includes('have passed')).click()");
    await page.run(`(() => { const real = window.fetch; window.fetch = (u, o) => (String(u) === '/api/day/publish' ? Promise.resolve(new Response(JSON.stringify({ ok: false, says: 'Some checks did not pass.', problems: ['Team 25501 plays twice in a row.'] }), { status: 409 })) : real(u, o)); })()`);
    await press('Publish the schedule');
    await until(button('Publish it anyway'));
    const { draftId } = core.state().schedule.day!;
    await good(first, '/api/day/schedule');
    expect(core.state().schedule.day!.draftId).not.toBe(draftId);
    await until(`!${button('Publish it anyway')}`);
    expect(await page.run('document.body.innerText')).not.toContain('Team 25501 plays twice in a row.');
  });

  it('gives Start back when its connection is dead, says that nobody knows, and never sends it again', { timeout: 90_000 }, async () => {
    await good(first, '/api/practice/open', { sides: [{ id: 'red', teams: ['25501', '25502', '25503'] }, { id: 'blue', teams: ['25504', '25505', '25506'] }] });
    const matchKey = core.state().matches.onField['1']!;
    const match = () => core.state().matches.byKey[matchKey]!.state;
    await open();
    await press('Matches');
    await until(button('Start match'));
    // Only this connection is dead: the page still reaches the core.
    relay.swallow = 'POST /api/match/start';
    await press('Start match');
    await until(`${button('Start match')}.disabled`);
    expect(relay.swallow).toBeNull();
    await until("document.body.innerText.includes('It is not known whether this worked. Look at the match first')", 25_000);
    expect(await page.run(`${button('Start match')}.disabled`)).toBe(false);
    await shot('second-desk-no-answer');
    await new Promise((r) => setTimeout(r, 4000));
    expect(match()).toBe('loaded');
    await press('Start match');
    for (const from = performance.now(); match() === 'loaded' && performance.now() - from < 15_000; ) await new Promise((r) => setTimeout(r, 20));
    expect(match()).toBe('running');
    await good(first, '/api/match/abort', { matchKey });
    await good(first, '/api/practice/discard', { matchKey });
  });
  it('sends the pit areas just as the core has them', async () => {
    const labels = { style: 'letters', startRow: 'A', startNumber: 1, skipClosed: false };
    const cells = [{ row: 2, column: 3, use: 'blocked', label: '' }, { row: 1, column: 2, use: 'reserved', label: 'Machine shop' }];
    const { pits } = await good(first, '/api/pits/layout', { areas: [{ name: 'Pits', rows: 4, columns: 8, labels, cells }] });
    await good(second, '/api/pits/layout', { areas: areasOf(pits.areas.map(draftOf)), from: areasOf(pits.areas.map(draftOf)) });
  });

  it('first setup: a later step still tells of what another desk typed there', { timeout: 60_000 }, async () => {
    const other = await startCore({ dataDir: join(root, 'data-new'), settingsDir: join(root, 'machine-new'), lan: false, surfacesDir: null, uiDir: join(root, 'ui'), host: '127.0.0.1', port: 0, eventKey: 'two-new', program: 'frc', version: 'test' });
    try {
      const base = () => `http://127.0.0.1:${other.port}`;
      const [one, two] = [new Device(base), new Device(base)];
      await good(one, '/api/wizard/admin-code', { code: CODE, confirm: CODE });
      await good(one, '/api/event/settings', { settings: { hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', programId: 'frc', seasonPackId: 'frc-2026-rebuilt', fieldSystemMode: 'allInOne' } });
      await good(two, '/api/session/sign-in', { role: 'admin', code: CODE });
      await page.visit(`${base()}/app/`, SIZE, "document.querySelector('#host-name')", two.cookies);
      const day = new Date().toISOString().slice(0, 10);
      const typed = { name: 'First name', eventKey: 'first-key', startDate: day, endDate: day, timeZone: TZ };
      await good(one, '/api/event/settings', { settings: typed });
      await press('Save and continue');
      await until("document.querySelector('#program')");
      await press('Save and continue');
      await until("document.querySelector('#ev-name')");
      await page.run('new Promise((r) => setTimeout(r, 100))');
      await type('#ev-name', 'Second name');
      await type('#ev-short', 'Second');
      for (const id of ['#ev-start', '#ev-end']) await type(id, day);
      await type('#ev-tz', TZ);
      await press('Save and continue');
      await until(PROBLEM);
      expect(await page.run(`${PROBLEM}.textContent`)).toContain('event name, now "First name"');
      await shot('second-desk-setup');
      expect(JSON.parse(readFileSync(join(root, 'data-new', 'event.json'), 'utf8')).name).toBe('First name');
    } finally {
      await other.close();
    }
  });
});
