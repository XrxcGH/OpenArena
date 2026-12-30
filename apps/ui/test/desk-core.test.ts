/**
 * The desk in a real browser on a real core: what the page says while the core or its disk hangs at a stop, and what a
 * double tap on the big button does to the match.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../../core/src/core.js';
import { Device } from '../../core/test/device.js';
import { disk, useHeldDisk } from '../../core/test/held-disk.js';
import { findBrowser, startDisplay, type Display } from '../../../surfaces/test/browser.js';
import { logged } from '../../core/test/logged.js';

const browser = findBrowser();
const CODE = 'gw-admin-71x';
const SIZE = { width: 1366, height: 768 };
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe.skipIf(!browser)('the desk on a real core', () => {
  let root: string;
  let core: RunningCore;
  let page: Display;
  let admin: Device;
  let putDiskBack: (() => void) | undefined;
  const ok = async (r: Promise<{ status: number; body: any }>) => {
    const { status, body } = await r;
    expect(status, JSON.stringify(body)).toBe(200);
    return body;
  };
  const stateOf = (key: string) => core.state().matches.byKey[key]!.state;
  const open = async (on: string) => {
    await page.visit(`http://127.0.0.1:${core.port}/app/`, SIZE, "document.querySelector('.nav-item')", admin.cookies);
    await page.run(`[...document.querySelectorAll('.nav-item')].find((e) => e.textContent.trim().startsWith(${JSON.stringify(on)})).click()`);
    await wait(1500);
  };
  const spot = (label: string) =>
    page.run<{ x: number; y: number }>(`(() => { const all = [...document.querySelectorAll('button')].filter((e) => e.checkVisibility() && !e.disabled); const el = all.find((e) => e.textContent.trim().toUpperCase() === ${JSON.stringify(label.toUpperCase())}); if (!el) throw new Error('No ' + ${JSON.stringify(label)} + ' in ' + all.map((e) => e.innerText).join(' | ')); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const press = async (label: string, gap?: number) => {
    const p = await spot(label);
    await page.mouse(p.x, p.y, 1);
    if (gap === undefined) return;
    await wait(gap);
    await page.mouse(p.x, p.y, 1);
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-desk-core-'));
    const ui = fileURLToPath(new URL('..', import.meta.url));
    await build({ root: ui, configFile: join(ui, 'vite.config.ts'), logLevel: 'error', build: { outDir: join(root, 'ui'), emptyOutDir: true, sourcemap: false, minify: false } });
    putDiskBack = useHeldDisk();
    core = await startCore(
      { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: fileURLToPath(new URL('../../../surfaces', import.meta.url)), uiDir: join(root, 'ui'), host: '127.0.0.1', port: 0, eventKey: 'desk-core', program: 'ftc', version: 'test' },
      { loopbackIsDesk: false },
    );
    admin = new Device(() => `http://127.0.0.1:${core.port}`);
    await ok(admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
    await ok(admin.post('/api/event/settings', { settings: { eventKey: 'desk-core', name: 'Desk core', shortName: 'Desk', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'ftc', seasonPackId: 'ftc-2026-27-biobuzz', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] } }));
    await ok(admin.post('/api/wizard/finish'));
    await ok(admin.post('/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n') }));
    const gen = await ok(admin.post('/api/schedule/generate', { matchesPerTeam: 3, minGapMatches: 0, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 300 }));
    await ok(admin.post('/api/schedule/publish', { draftId: gen.result.draftId, acceptFailedChecks: true }));
    for (const role of ['desk', 'official', 'scorer']) await ok(admin.post('/api/session/sign-in', { role, code: CODE }));
    page = await startDisplay(browser!);
  }, 120_000);
  afterAll(async () => {
    await page?.close();
    disk.release();
    await core?.close();
    putDiskBack?.();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 60_000);

  it('leaves room for a stop on the pages that ask most, while the core is silent', { timeout: 90_000 }, async () => {
    const most: Record<string, number> = {};
    for (const on of ['Robot control', 'Pits', 'Event', 'Matches']) {
      await open(on);
      // From here the core takes every question and answers none.
      await page.run(`(() => { window.asked = 0; window.fetch = (_to, init) => { window.asked += 1; return new Promise((_, fail) => init?.signal?.addEventListener('abort', () => ((window.asked -= 1), fail(new Error('aborted'))))); }; })()`);
      await wait(7000);
      most[on] = await page.run<number>('window.asked');
      expect(await page.run<string>('document.body.innerText')).not.toContain('This page stopped working');
    }
    // A browser keeps six open.
    expect(Object.entries(most).filter(([, n]) => n > 5)).toEqual([]);
  });

  it('shows the banner that the core raised together with the message about it, with the shelter place typed and removed', { timeout: 60_000 }, async () => {
    const place = (shelterPlace: string) => admin.post('/api/event/settings', { settings: { shelterPlace } }).then(({ status, body }) => expect(status, JSON.stringify(body)).toBe(200));
    await place('East hallway');
    await open('Matches');
    const until = async (ready: string) => {
      for (const end = performance.now() + 8000; !(await page.run<boolean>(`Boolean(${ready})`)); await wait(50)) if (performance.now() > end) throw new Error(`Never: ${ready} in ${await page.run<string>('document.body.innerText')}`);
    };
    const strip = (words: string) => `document.querySelector('.desk-emergency')?.innerText.replace(/\\s+/g, ' ').toUpperCase().startsWith(${JSON.stringify(words)})`;
    const kind = async (label: string) => {
      await press('Emergency');
      await wait(700);
      await page.run(`[...document.querySelectorAll('[role=dialog] .choice')].find((c) => c.innerText.startsWith('Shelter')).click()`);
      await wait(700);
      // From here the page asks for the state only when something tells it to, not at its next turn.
      await page.run(`(() => { if (window.held) return; window.held = true; const { setTimeout: later } = window; window.setTimeout = (f, ms, ...a) => later(f, ms > 300 && ms <= 1000 ? 60000 : ms, ...a); })()`);
      await wait(1500);
      await press(label);
    };
    await kind('Raise: Storm');
    await until(strip('GO TO SHELTER EAST HALLWAY'));
    expect(core.state().alerts.emergency).toMatchObject({ message: 'East hallway', place: 'East hallway' });
    // The place goes away on another desk: this page may still know it.
    await place('');
    await kind('Change: Storm');
    await until("document.body.innerText.includes('No shelter place is typed.')");
    await until(strip('SHELTER IN PLACE STAY INSIDE.'));
    expect(core.state().alerts.emergency).toMatchObject({ message: 'Stay inside. Follow staff directions.' });
    expect(core.state().alerts.emergency).not.toHaveProperty('place');
    const up = core.state().alerts.emergency!;
    await ok(admin.post('/api/emergency/clear', { confirm: true, id: up.eventId }));
  });

  it('a double tap on Load never starts the match, and one on Start never ends it', { timeout: 60_000 }, async () => {
    const [first] = core.state().matches.order as [string];
    // A core that asks for no tablets, so Start is lit at once.
    for (const s of core.engine.stations()) await ok(admin.post('/api/score/presence', { stationId: s.stationId }));
    await open('Matches');
    for (const gap of [90, 250, 450]) {
      for (const s of core.engine.stations()) await ok(admin.post('/api/score/presence', { stationId: s.stationId }));
      await press('Load Q1', gap);
      await wait(1600);
      expect(stateOf(first), `after ${gap} ms`).toBe('loaded');
      if (gap !== 450) await ok(admin.post('/api/match/unload', { matchKey: first }));
      await wait(1600);
    }
    for (const s of core.engine.stations()) await ok(admin.post('/api/score/presence', { stationId: s.stationId }));
    await wait(1200);
    await press('Start Q1', 300);
    await wait(1200);
    expect(stateOf(first)).toBe('running');
  });

  it('says that nothing is confirmed while the core hangs at a stop, keeps the stop, and says so after', { timeout: 60_000 }, async () => {
    const [first] = core.state().matches.order as [string];
    if (stateOf(first) === 'scheduled') await ok(admin.post('/api/match/load', { matchKey: first }));
    if (stateOf(first) !== 'running') await ok(admin.post('/api/match/start', { matchKey: first, override: true }));
    expect(stateOf(first)).toBe('running');
    await open('Matches');
    // The page notes what it said and when, because this test waits with the core.
    await page.run(`(() => { window.said = []; const t0 = performance.now(); setInterval(() => { const text = document.body.innerText; window.said.push([Math.round(performance.now() - t0), text.includes('is not answering'), text.includes('Saving works'), text.includes('Saving is not confirmed'), Boolean(document.querySelector('.connbar-stop-all'))]); }, 100); })()`);
    // The core has taken the stop, and then its whole thread stands still.
    const hold = core.log.hold.bind(core.log);
    let hung = 0;
    core.log.hold = (input) => {
      const event = hold(input);
      if (hung++ === 0) for (const until = Date.now() + 8000; Date.now() < until; );
      return event;
    };
    await press('Stop All');
    await wait(9500);
    // The desk asks every 3 seconds whether saving works.
    for (const end = performance.now() + 4000; performance.now() < end && !(await page.run<string>('document.body.innerText')).includes('Saving works'); ) await wait(100);
    await wait(200);
    core.log.hold = hold;
    expect(hung).toBeGreaterThan(0);
    const said = await page.run<Array<[number, boolean, boolean, boolean, boolean]>>('window.said');
    const from = said.find((s) => s[1])?.[0];
    expect(from, 'when the page said that the core is silent').toBeLessThan(5000);
    // While it says so, it never says that saving works, and Stop All stays.
    expect(said.filter((s) => s[1] && (s[2] || !s[3] || !s[4]))).toEqual([]);
    expect(said.at(-1)!.slice(1, 3)).toEqual([false, true]);
    expect(stateOf(first)).toBe('aborted');
    expect(logged(core).filter((e) => e.type === 'match.aborted')).toHaveLength(1);
  });

  it('stops at once while the disk hangs, says that the stop is not saved, and says when it is', { timeout: 60_000 }, async () => {
    const [first] = core.state().matches.order as [string];
    if (stateOf(first) === 'aborted') await ok(admin.post('/api/match/unload', { matchKey: first }));
    const { result } = await ok(admin.post('/api/practice/open', {}));
    const { matchKey } = result as { matchKey: string };
    await ok(admin.post('/api/match/start', { matchKey, override: true }));
    await open('Matches');
    disk.hold = true;
    try {
      await press('Stop All');
      for (const end = performance.now() + 1000; stateOf(matchKey) === 'running' && performance.now() < end; ) await wait(10);
      expect(stateOf(matchKey)).toBe('aborted');
      // The desk asks every 3 seconds.
      await wait(4000);
      const during = await page.run<string>('document.body.innerText');
      expect(during).not.toContain('Saving works');
      expect(during).toMatch(/Saving is not confirmed|Log not writing/);
      expect(core.log.events.some((e) => e.type === 'match.aborted' && e.matchKey === matchKey)).toBe(false);
    } finally {
      disk.release();
    }
    await wait(4000);
    expect(await page.run<string>('document.body.innerText')).toContain('Saving works');
    expect(logged(core).filter((e) => e.type === 'match.aborted' && e.matchKey === matchKey)).toHaveLength(1);
    await ok(admin.post('/api/practice/discard', { matchKey }));
  });
});
