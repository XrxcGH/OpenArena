/**
 * The CROWD page beside a real event: two fields, breaks, an emergency, a start that crosses a SHOW, the light mode, and
 * linked mode. Set LAYOUT_SHOTS to a folder to keep pictures. Skipped only where no Chrome or Edge is installed.
 */
import { describe, expect, it } from 'vitest';
import { firstDayPlan } from '@openarena/domain';
import { seasonOf } from '../../core/src/allinone/day.js';
import { CODE, PROGRAMS, TV, browser, crowdStand, ok, wait } from './crowd-stand.js';

// The words before the first state are not the page yet.
const DRAWN = "document.body.innerText.length > 5 && !/connecting to openarena/i.test(document.body.innerText)";
const NO_FETCH = '(() => { window.fetch = () => new Promise(() => {}); })()';

describe.skipIf(!browser)('the crowd features beside an event', () => {
  const stand = crowdStand();
  const { until, says, press, view, look, url, openDesk } = stand;
  const load = async (key: string) => ok(stand.admin.post('/api/match/load', { matchKey: key }));
  const start = async (key: string) => ok(stand.admin.post('/api/match/start', { matchKey: key, anyway: true, override: true }));

  it('has a small picture that turns with the real screen', { timeout: 180_000 }, async () => {
    await stand.open({ name: 'turns', program: PROGRAMS[0] });
    const { desk, tv } = stand;
    // The display starts long before the picture, so by itself the picture would be on another turn.
    await tv.visit(url('/s/display/'), TV, DRAWN, new Map());
    await wait(5000);
    await openDesk();
    await until(desk, "document.querySelector('.cr-tv iframe')?.contentDocument?.body?.innerText.length > 5");
    await wait(3000);
    const words = (root: string) => `${root}.body.innerText.replace(/[\\d:]+/g, '').replace(/\\s+/g, ' ').trim()`;
    const pages = new Set<string>();
    let apart = 0;
    let longest = 0;
    for (let i = 0; i < 100; i += 1) {
      const [real, small] = await Promise.all([tv.run<string>(words('document')), desk.run<string>(words("document.querySelector('.cr-tv iframe').contentDocument"))]);
      pages.add(real);
      apart = real === small ? 0 : apart + 1;
      longest = Math.max(longest, apart);
      await wait(400);
    }
    expect(pages.size).toBeGreaterThan(1);
    // The word goes to the core and is asked for each second.
    expect(longest).toBeLessThan(8);
    await tv.visit('about:blank', TV, 'true', new Map());
    // The link of a page that went can stay open for a while: then its last word is old.
    await until(desk, "/^(NO SCREEN IS CONNECTED|THE SCREEN DOES NOT ANSWER)$/.test(document.querySelector('.cr-now dd').innerText)", 20_000);
    await look('no-screen');
    expect(stand.found).toEqual([]);
  });

  for (const program of PROGRAMS)
    it(`works on two fields, ${program[0]}`, { timeout: 180_000 }, async () => {
      await stand.open({ name: `${program[0]}-two`, program, fields: 2 });
      const { desk, tv, core } = stand;
      await tv.visit(url('/s/display/'), TV, DRAWN, new Map());
      const byField = (f: string) => core.state().matches.order.find((k) => core.state().matches.byKey[k]!.match.fieldId === f)!;
      const [a, b] = [byField('1'), byField('2')];
      await load(a);
      await load(b);
      await openDesk();
      const acts = "[...document.querySelectorAll('.cr-acts button')].map((x) => x.innerText.toUpperCase())";
      await until(desk, `${acts}.filter((w) => /^SHOW Q\\d+, FIELD [12]$/.test(w)).length === 2`);
      // Filled means that it is on the screen: only one of the two is.
      const filled = "(() => { const b = [...document.querySelectorAll('.cr-acts button')].filter((x) => /^SHOW Q/i.test(x.innerText)); const [p, q] = b.map((x) => getComputedStyle(x).backgroundColor); return p === q ? 'NOT ONE' : b.filter((x) => x.ariaPressed === 'true').map((x) => x.innerText.toUpperCase().slice(0, 7)).join(); })()";
      await until(desk, `${filled} === 'SHOW Q1'`);
      await look('loaded');
      await press('SHOW Q2, FIELD');
      await until(desk, `${filled} === 'SHOW Q2'`);
      await until(tv, "document.body.innerText.toUpperCase().includes('2')");
      expect((await view()).live.match).toBe(core.state().matches.order[1]);
      await start(a);
      await start(b);
      await until(desk, `${acts}.filter((w) => w.startsWith('FOLLOW Q')).length === 2`);
      await says(desk, '2 MATCHES RUNNING');
      await look('running');
      const before = (await view()).screens[0]!.match!.name;
      const other = before === 'Q1' ? 'Q2' : 'Q1';
      await press(`FOLLOW ${other}`);
      await until(desk, `[...document.querySelectorAll('.cr-acts button[aria-pressed=true]')].some((x) => x.innerText.toUpperCase().startsWith('FOLLOW ${other}'))`);
      await until(desk, `document.querySelector('.cr-now dd').innerText === '${other}'`);
      // One screen for each field: the picker shows that field.
      await tv.visit(url('/s/display/?field=2'), TV, DRAWN, new Map());
      await stand.pit.visit(url('/s/display/?field=1'), TV, DRAWN, new Map());
      await until(desk, "/FIELD 1,FIELD 2$/.test([...document.querySelectorAll('.cr-picks button')].map((x) => x.innerText).join())");
      await press('FIELD 2', '.cr-picks');
      await until(desk, "document.querySelector('.cr-tv iframe').src.includes('field=2') && document.querySelector('.cr-now dd').innerText === 'Q2'");
      await look('picker');
      expect(stand.found).toEqual([]);
    });

  it('starts, extends, and ends a break, and a break never holds back a match', { timeout: 240_000 }, async () => {
    await stand.open({ name: 'break', program: PROGRAMS[0], startsInMin: 60 });
    const { desk, tv, core, admin } = stand;
    const s = seasonOf(core.engine)!;
    const day = core.state().event.settings!;
    await ok(admin.post('/api/day/save', { plan: firstDayPlan(s, { startDate: day.startDate, endDate: day.endDate, teams: 24 }), rev: 0, change: 'A plan' }));
    await tv.visit(url('/s/display/'), TV, DRAWN, new Map());
    await openDesk();
    await press('FEATURES');
    await press('SETTINGS OF BREAK COUNTDOWN');
    await press('10');
    await says(desk, 'BREAK 9:');
    await look('break-on');
    const to = async () => (await view()).break?.to ?? 0;
    const first = await to();
    for (const [label, min] of [['+2', 2], ['+5', 7]] as const) {
      await press(label);
      await expect.poll(to).toBe(first + min * 60_000);
    }
    // The countdown asks after 3 minutes, and goes when nobody answers.
    await press('BACK TO THE FEATURES');
    await press('SCREENS NOW');
    await press('BREAK COUNTDOWN');
    await until(desk, "document.querySelector('.cr-tile[aria-pressed=true]')");
    stand.aheadMs += 182_000;
    await says(desk, 'KEEP BREAK COUNTDOWN? 0:');
    await says(desk, 'ON 1 OF 1');
    await look('keep');
    // The same with no screen that answers: the words on the small picture are whole.
    await desk.run(`void (document.querySelector('.cr-tv span') ?? document.querySelector('.cr-tv').insertAdjacentHTML('beforeend', '<span data-probe>WHAT A SCREEN WOULD SHOW</span>'))`);
    await look('keep, no screen');
    await desk.run(`void document.querySelector('[data-probe]')?.remove()`);
    const old = (await view()).live.item!.until;
    await press('YES, KEEP IT');
    await expect.poll(async () => (await view()).live.item?.until ?? 0).toBeGreaterThan(old + 60_000);
    await until(desk, "!document.querySelector('.cr-ask')");
    await press('END BREAK');
    await expect.poll(async () => (await view()).break).toBeNull();
    // Ended in its first minute it is over at once too.
    await ok(admin.post('/api/day/break', { action: 'start', min: 10 }));
    await says(tv, 'BREAK');
    await press('END BREAK');
    await expect.poll(async () => (await view()).break).toBeNull();
    // A match during a break: START works, and the match has the screen.
    await ok(admin.post('/api/day/break', { action: 'start', min: 10 }));
    await expect.poll(async () => (await view()).break).not.toBeNull();
    const key = core.state().matches.order[0]!;
    await load(key);
    await press('SHOW Q1');
    await until(desk, "document.querySelector('.cr-now dd').innerText === 'Q1'");
    await start(key);
    expect((await view()).screens[0]).toMatchObject({ kind: 'match', locked: 'LOCKED: Q1 HAS THE SCREEN' });
    await until(tv, "!document.body.innerText.includes('BREAK')");
    expect(stand.found).toEqual([]);
  });

  it('puts the emergency plate over an item while nothing can be fetched', { timeout: 120_000 }, async () => {
    await stand.open({ name: 'emergency', program: PROGRAMS[0] });
    const { tv, pit, admin } = stand;
    const pages = [[tv, 'display'], [pit, 'pit']] as const;
    const linked = async (kind: string) => ((await admin.get('/api/desk')).body.screens as Array<{ kind: string }>).some((s) => s.kind === kind);
    for (const [page, kind] of pages) {
      // With no request answered, only the live link is left to bring the emergency. A browser can fail to open one, so the page is opened again then.
      for (let tries = 0; tries < 3 && !(await linked(kind)); tries += 1) {
        await page.visit(url(`/s/${kind}/`), TV, DRAWN, new Map());
        for (const end = performance.now() + 5000; performance.now() < end && !(await linked(kind)); ) await wait(100);
      }
      expect(await linked(kind), `${kind} has a live link`).toBe(true);
    }
    await ok(admin.post('/api/crowd/show', { id: 'thanks', seq: (await view()).seq }));
    await says(tv, 'THANK YOU');
    for (const page of [tv, pit]) await page.run(NO_FETCH);
    const from = performance.now();
    const up = await ok(admin.post('/api/emergency/raise', { kind: 'medical', confirm: true }));
    for (const [page, kind] of pages) {
      await until(page, `(() => { const e = document.getElementById('emergency'); return e.checkVisibility() && e.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2)); })()`).catch(async (err: Error) => {
        throw new Error(`${kind}, ${(await linked(kind)) ? 'with' : 'without'} a live link. ${err.message}`);
      });
    }
    expect(performance.now() - from).toBeLessThan(2000);
    // FIND A SCREEN never lies on the plate.
    await ok(admin.post('/api/crowd/find'));
    await wait(1500);
    expect(await tv.run("document.querySelector('.fs-name').checkVisibility()")).toBe(false);
    await stand.keep(tv, 'emergency-over-item');
    await ok(admin.post('/api/emergency/clear', { confirm: true, id: up.id }));
    await until(tv, "!document.getElementById('emergency').checkVisibility()");
    expect(await tv.run("document.body.innerText.includes('THANK YOU')")).toBe(false);
  });

  it('gives the match the screen however close a SHOW comes to START', { timeout: 300_000 }, async () => {
    await stand.open({ name: 'race', program: PROGRAMS[0] });
    const { tv, core, admin } = stand;
    const lost: string[] = [];
    const gaps = [-500, -300, -150, -50, 0, 50, 150, 300, 500];
    for (const [i, gap] of gaps.entries()) {
      const key = core.state().matches.order[i]!;
      await tv.visit(url('/s/display/'), TV, DRAWN, new Map());
      await load(key);
      await ok(admin.post('/api/crowd/match', { matchKey: key }));
      const { seq } = await view();
      // The state answers 10 s late, so only the link tells the display.
      await tv.run('(() => { const real = window.fetch; window.fetch = (u, o) => (String(u).includes("public-state") ? new Promise((r) => setTimeout(r, 10000)).then(() => real(u, o)) : real(u, o)); })()');
      const show = () => admin.post('/api/crowd/show', { id: 'thanks', seq, anyway: true });
      const go = () => admin.post('/api/match/start', { matchKey: key, anyway: true, override: true });
      const [showed, went] = await Promise.all([wait(Math.max(0, gap)).then(show), wait(Math.max(0, -gap)).then(go)]);
      expect(went.status, JSON.stringify(went.body)).toBe(200);
      await wait(700);
      const end = performance.now() + 10_500;
      // Through the whole time the fetch is held, and after its late answer.
      while (performance.now() < end) {
        if (await tv.run('document.body.innerText.includes("THANK YOU")')) {
          lost.push(`${gap} ms, SHOW said ${JSON.stringify(showed.body.says ?? 'yes')}`);
          break;
        }
        await wait(150);
      }
      if ((await view()).screens[0]!.kind !== 'match') lost.push(`${gap} ms: the core does not have the match up`);
      await ok(admin.post('/api/match/abort', { matchKey: key, reason: 'Test', confirm: true }));
      await ok(admin.post('/api/match/replay', { matchKey: key, reason: 'Test', confirm: true }));
    }
    expect(lost).toEqual([]);
  });

  it('takes a double tap for one press where another button comes under the finger', { timeout: 120_000 }, async () => {
    await stand.open({ name: 'double', program: PROGRAMS[0], startsInMin: 60 });
    const { desk, core, admin } = stand;
    const twice = (label: string) => press(label, 'main', false, 2);
    const day = core.state().event.settings!;
    await ok(admin.post('/api/day/save', { plan: firstDayPlan(seasonOf(core.engine)!, { startDate: day.startDate, endDate: day.endDate, teams: 24 }), rev: 0, change: 'A plan' }));
    await openDesk();
    // UNDO goes, and TURN OFF ALL FEATURES moves to its place.
    await press('FEATURES');
    await press('SCROLLING RANKINGS');
    await says(desk, 'UNDO: SCROLLING RANKINGS OFF');
    await wait(700);
    await twice('UNDO');
    await wait(1500);
    expect((await view()).settings.on).toMatchObject({ rankings: true, thanks: true });
    // END BREAK comes where the last length was.
    await press('SETTINGS OF BREAK COUNTDOWN');
    await wait(700);
    await twice('30');
    await wait(1500);
    expect((await view()).break).not.toBeNull();
    // Without SHOW ANYWAY the picks move up, under the finger.
    await load(core.state().matches.order[0]!);
    await press('BACK TO THE FEATURES');
    await press('SCREENS NOW');
    await press('SHOW Q1');
    await until(desk, "document.querySelector('.cr-any')");
    await wait(700);
    await twice('SHOW ANYWAY');
    await until(desk, "!document.querySelector('.cr-any')");
    await wait(1500);
    expect((await view()).live.item).toBeNull();
    await press('UP NEXT');
    await expect.poll(async () => (await view()).live.item?.id).toBe('upNext');
  });

  it('is whole in the light mode', { timeout: 120_000 }, async () => {
    await stand.open({ name: 'light', program: PROGRAMS[0] });
    const { desk, tv } = stand;
    await tv.visit(url('/s/display/'), TV, DRAWN, new Map());
    await openDesk("localStorage.setItem('openarena.theme', 'light')");
    expect(await desk.run('document.documentElement.dataset.theme')).toBe('light');
    await press('THANK-YOU SLIDES');
    await says(desk, 'ON 1 OF 1');
    await look('now');
    await press('FEATURES');
    await look('features');
    await press('SCREENS');
    await look('screens');
    await desk.run("localStorage.removeItem('openarena.theme')");
    expect(stand.found).toEqual([]);
  });

  it('leaves the main screen to the official system in linked mode', { timeout: 120_000 }, async () => {
    await stand.open({ name: 'linked', program: PROGRAMS[1] });
    const { desk, tv, admin } = stand;
    await tv.visit(url('/s/display/'), TV, DRAWN, new Map());
    await ok(admin.post('/api/event/mode', { mode: 'linked', fieldSystem: 'ftclive', reason: 'Test', adminCode: CODE }));
    await openDesk();
    await says(desk, 'THE OFFICIAL SYSTEM HAS THE SCREEN');
    expect(await desk.run("[...document.querySelectorAll('.cr-tile')].every((b) => b.disabled) && !document.querySelector('.cr-any')")).toBe(true);
    expect((await admin.post('/api/crowd/show', { id: 'thanks', seq: (await view()).seq, anyway: true })).status).not.toBe(200);
    await look('now');
    await press('FEATURES');
    await look('features');
    expect(stand.found).toEqual([]);
  });
});
