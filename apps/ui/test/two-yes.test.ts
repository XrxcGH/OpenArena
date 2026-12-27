/**
 * The two yeses at the desk, in a real browser on a real core: the recount on Results and rankings, and results that
 * are lost. Skipped only where no Chrome or Edge is installed.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../../core/src/core.js';
import { Device } from '../../core/test/device.js';
import { findBrowser, startDisplay, type Display } from '../../../surfaces/test/browser.js';

const ui = fileURLToPath(new URL('..', import.meta.url));
const browser = findBrowser();
const CODE = 'gw-admin-71x';
const PIN = '64813';
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe.skipIf(!browser)('two people say yes at the desk', () => {
  let root: string;
  let core: RunningCore;
  let b: Display;
  const desk = new Device(() => `http://127.0.0.1:${core.port}`);
  const ok = async (path: string, body: unknown = {}) => {
    const r = await desk.post(path, body);
    expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBe(200);
    return r.body;
  };
  const start = async () => {
    core = await startCore({ dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: join(root, 'ui'), host: '127.0.0.1', port: 0, eventKey: 'frc-again', program: 'frc', version: 'test' }, { loopbackIsDesk: false });
  };
  const text = () => b.run<string>("document.body.innerText.replace(/\\s+/g, ' ')");
  const says = async (words: string) => {
    for (let i = 0; i < 80; i += 1) {
      if ((await text()).toLowerCase().includes(words.toLowerCase())) return;
      await wait(100);
    }
    throw new Error(`"${words}" is not on the page: ${await text()}`);
  };
  /** Runs a step again until what it needs is on the page: every box waits for the core's next answer. */
  const soon = async (step: string) => {
    for (let left = 80; ; left -= 1) {
      const problem = await b.run(step).then(() => null, (e: Error) => e);
      if (!problem) return;
      if (left === 0) throw problem;
      await wait(100);
    }
  };
  /** Presses the button with these words, in `inside`. */
  const press = async (words: string, inside = 'body') => {
    await soon(pressing(words, inside, ''));
    // A question takes no press right after it comes up.
    await wait(650);
    await soon(pressing(words, inside, 'el.click();'));
  };
  const pressing = (words: string, inside: string, then: string) =>
    `(() => { const all = [...document.querySelectorAll(${JSON.stringify(`${inside} button, ${inside} summary, ${inside} label`)})].filter((x) => !x.disabled); const t = (x) => x.innerText.replace(/\\s+/g, ' ').trim(); const el = all.find((x) => t(x) === ${JSON.stringify(words)}) ?? all.find((x) => t(x).includes(${JSON.stringify(words)})); if (!el) throw new Error('No button in ' + all.map(t).join(' | ')); ${then} })()`;
  const type = (label: string, value: string) =>
    soon(`(() => { const el = [...document.querySelectorAll('.modal label')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}).querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const box = (who: string) => `.two-box[aria-label="${who}"]`;
  const shot = async (name: string) => {
    if (!process.env.LAYOUT_SHOTS) return;
    mkdirSync(process.env.LAYOUT_SHOTS, { recursive: true });
    writeFileSync(join(process.env.LAYOUT_SHOTS, `${name}.png`), await b.screenshot());
  };
  /** What the pointer meets in the middle of Stop All and Emergency, with the dialog open. */
  const stopFree = () => b.run<boolean[]>(`[...document.querySelectorAll('.connbar-stop-slot .btn')].map((x) => { const r = x.getBoundingClientRect(); return !x.disabled && x.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })`);
  const showSection = () => soon(`(() => { [...document.querySelectorAll('.card')].find((x) => x.innerText.toLowerCase().includes('count the ranking again')).scrollIntoView(); })()`);
  const openResults = async () => {
    await b.visit(`http://127.0.0.1:${core.port}/app/`, { width: 1366, height: 900 }, "document.querySelector('.nav button, .sidenav button, nav button')", desk.cookies);
    await press('Results and rankings');
    await says('Qualification results');
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-two-yes-ui-'));
    await build({ root: ui, configFile: join(ui, 'vite.config.ts'), logLevel: 'error', build: { outDir: join(root, 'ui'), emptyOutDir: true, sourcemap: false, minify: false } });
    b = await startDisplay(browser!);
    mkdirSync(join(root, 'machine'));
    writeFileSync(join(root, 'machine', 'backup.json'), JSON.stringify({ path: join(root, 'usb'), label: 'USB' }));
    mkdirSync(join(root, 'usb'));
    await start();
    await ok('/api/wizard/admin-code', { code: CODE, confirm: CODE });
    await ok('/api/event/settings', { settings: { eventKey: 'frc-again', name: 'Fixture Event', shortName: 'Fixture', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'frc', seasonPackId: 'frc-2026-rebuilt', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] } });
    await ok('/api/wizard/finish');
    await ok('/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: 12 }, (_, i) => `${25500 + i},Fixture Team ${i + 1}`)].join('\n') });
    await ok('/api/event/rules', { changes: [{ key: 'goal.energized', value: 60 }] });
    const gen = await ok('/api/schedule/generate', { matchesPerTeam: 2, minGapMatches: 0, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 500 });
    await ok('/api/schedule/publish', { draftId: gen.result.draftId, acceptFailedChecks: true });
    for (const role of ['desk', 'official', 'scorer']) await ok('/api/session/sign-in', { role, code: CODE });
    for (const [i, matchKey] of core.state().matches.order.slice(0, 3).entries()) {
      await ok('/api/match/load', { matchKey });
      for (const st of ['red', 'blue']) await ok('/api/score/presence', { stationId: st });
      await ok('/api/match/start', { matchKey });
      await ok('/api/match/end', { matchKey });
      await ok('/api/score/entry', { matchKey, stationId: 'red', device: 'tablet-red', seq: i + 1, values: { 's.red.teleopFuel': i === 0 ? 90 : 120 }, final: true });
      await ok('/api/score/entry', { matchKey, stationId: 'blue', device: 'tablet-blue', seq: i + 1, values: i === 0 ? { 's.blue.teleopFuel': 70 } : { 's.blue.teleopFuel': 55, 'r.blue.blue1.towerLevel': 3 }, final: true });
      await ok('/api/review/commit', { matchKey });
      await ok('/api/match/post', { matchKey });
    }
  }, 90_000);
  afterAll(async () => {
    await b?.close();
    await core?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 30_000);

  it('counts the ranking again only after both, and leaves Stop All free', { timeout: 60_000 }, async () => {
    await openResults();
    await showSection();
    await shot('recount-section');
    await press('Count again');
    await says('Choose what was wrong first.');
    await press('ENERGIZED: 60 to 100', '.modal');
    await type('Reason', 'The goal was typed as 60');
    await says('Both must say yes');
    // The losers of the first match had a bonus that the official number does not give.
    expect(await b.run("document.querySelectorAll('.rc-moves li').length")).toBeGreaterThan(0);
    await shot('recount-dialog');
    const free = await stopFree();
    expect(free.length).toBeGreaterThan(1);
    expect(free).not.toContain(false);
    await type('Admin code', CODE);
    // The second half of a double tap comes the moment the yes is on the page: it never takes the yes back.
    await wait(650);
    await b.run(`new Promise((done) => { const find = (x) => [...document.querySelectorAll('.modal button')].find((e) => e.innerText.trim() === x && !e.disabled); find('Yes').click(); const look = () => (find('Take the yes back') ? done(find('Take the yes back').click()) : setTimeout(look, 5)); look(); })`);
    // No PIN yet: it is set from here.
    await says('with the admin code');
    // The page asks once a second.
    await wait(1500);
    expect(await text()).not.toContain('The desk said no');
    await press('Set the PIN', '.modal');
    await type('New PIN', PIN);
    await type('New PIN again', PIN);
    await b.run(`(() => { const el = [...document.querySelectorAll('.crew-pins input')].at(-1); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(CODE)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await press('Save the PIN');
    // The page asks once a second who said yes, so a second is too short on a busy computer.
    await expect.poll(() => b.run(`Boolean(document.querySelector('${box('Head referee')} input') && !document.querySelector('.crew-pins'))`), { timeout: 8000 }).toBe(true);
    await type('Head referee PIN', '11111');
    await press('Yes', box('Head referee'));
    await says('That is not the head referee PIN');
    await shot('recount-one-yes');
    expect(core.state().scoring.recounts).toBeUndefined();
    await type('Head referee PIN', PIN);
    await press('Yes', box('Head referee'));
    await says('The ranking points are counted again.');
    await says('Tell the teams.');
    expect(core.state().scoring.recounts).toMatchObject([{ says: 'ENERGIZED from 60 to 100', reason: 'The goal was typed as 60' }]);
    await showSection();
    await shot('recount-done');
    await press('Show it on the screens');
    await expect.poll(() => core.state().scoring.recounts![0]!.told).toBe(true);
  });

  it('says so and closes when the other yes came from another device', { timeout: 60_000 }, async () => {
    await openResults();
    await showSection();
    await press('Count again');
    await press('EVENT LEVEL: REGIONAL OR DISTRICT to DISTRICT CHAMP', '.modal');
    await type('Reason', 'This is a district championship');
    await type('Admin code', CODE);
    await press('Yes', box('Event lead'));
    await says('with the admin code');
    const [q] = (await desk.get('/api/agree')).body.questions;
    await ok('/api/agree/yes', { kind: 'recount', id: q.id, who: 'headReferee', pin: PIN });
    await wait(1500);
    await shot('recount-other-device');
    await expect.poll(() => b.run("Boolean(document.querySelector('.modal'))")).toBe(false);
    await says('The ranking points are counted again.');
  });

  it('says that a match runs, and keeps the reason when one answer is missing', { timeout: 60_000 }, async () => {
    await openResults();
    await showSection();
    await press('Count again');
    await press('EVENT LEVEL: DISTRICT CHAMP to REGIONAL OR DISTRICT', '.modal');
    await type('Reason', 'It was no championship');
    const reason = () => b.run<string>("[...document.querySelectorAll('.modal label')].find((x) => x.textContent.trim() === 'Reason')?.querySelector('input').value ?? 'gone'");
    await b.run("window.realFetch = window.fetch; window.fetch = (url, o) => (String(url).includes('/api/recount') ? Promise.reject(new TypeError('no link')) : window.realFetch(url, o))");
    await wait(6000);
    expect(await reason()).toBe('It was no championship');
    await b.run('window.fetch = window.realFetch');
    const matchKey = core.state().matches.order[3]!;
    await ok('/api/match/load', { matchKey });
    for (const st of ['red', 'blue']) await ok('/api/score/presence', { stationId: st });
    await ok('/api/match/start', { matchKey });
    await expect.poll(() => b.run<string>("document.querySelector('.modal').innerText"), { timeout: 8000 }).toContain('is running. Count again when it is over.');
    await shot('recount-match-runs');
    expect(await reason()).toBe('It was no championship');
    await ok('/api/match/abort', { matchKey });
  });

  it('calls results lost only after both', { timeout: 60_000 }, async () => {
    await ok('/api/backup/now');
    await core.close();
    const logs = readdirSync(join(root, 'data'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ndjson') && /logs/.test(f) && f.includes('frc-again'));
    const file = join(root, 'data', logs[0]!);
    const lines = readFileSync(file, 'utf8').split('\n');
    const at = lines.findIndex((l) => l.includes('"type":"score.final"') && l.includes('"qm3"'));
    truncateSync(file, Buffer.byteLength(lines.slice(0, at).join('\n')) + 1);
    await start();
    await openResults();
    await press('They are lost');
    await says('Both must say yes');
    await shot('lost-dialog');
    await type('Head referee PIN', PIN);
    await press('Yes', box('Head referee'));
    await says('with the PIN');
    await press('Take the yes back', '.modal');
    await says('The desk said no');
    await type('Head referee PIN', PIN);
    await press('Yes', box('Head referee'));
    await says('with the PIN');
    await shot('lost-one-yes');
    expect(await b.run("Boolean(document.querySelector('.modal'))")).toBe(true);
    // The event lead answers at another desk.
    const [q] = (await desk.get('/api/agree')).body.questions;
    await ok('/api/agree/yes', { kind: 'lostResults', id: q.id, who: 'eventLead', adminCode: CODE });
    await says('on record');
    await expect.poll(async () => (await desk.get('/api/desk')).body.health.logDamage[0].confirmedLost).toBe(true);
    await expect.poll(() => b.run("Boolean(document.querySelector('.modal'))")).toBe(false);
  });
});
