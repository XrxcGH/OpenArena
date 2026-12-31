/** The strip of the autopilot on a real core: what the desk presses, and what the audience display and a lobby screen do. Set LAYOUT_SHOTS to a folder to keep pictures. */
import { describe, expect, it } from 'vitest';
import { PROGRAMS, TV, browser, crowdStand, ok, wait } from './crowd-stand.js';

describe.skipIf(!browser)('the strip of the autopilot', () => {
  const stand = crowdStand();
  const { until, says, press, view, look, url, openDesk } = stand;
  const SIZES = [{ width: 1366, height: 768 }, { width: 1024, height: 768 }];

  for (const program of PROGRAMS)
    it(`works from every page, ${program[0]}`, { timeout: 180_000 }, async () => {
      await stand.open({ name: `auto-${program[0]}`, program, startsInMin: 5 });
      const { desk, tv, pit, admin, found } = stand;
      await tv.visit(url('/s/display/'), TV, 'document.body.innerText.length > 5', new Map());
      await pit.visit(url('/s/pit/'), TV, 'document.body.innerText.length > 5', new Map());
      await openDesk();
      /** The strip at each size: one line of buttons, nothing cut, all in view. */
      const strip = async (name: string) => {
        for (const size of SIZES) {
          await desk.resize(size);
          const bad = await desk.run<string[]>(`new Promise((done) => setTimeout(() => {
            const bar = document.querySelector('.autostrip');
            const r = bar.getBoundingClientRect();
            const out = [...bar.querySelectorAll('button, span, b')].flatMap((e) => { const b = e.getBoundingClientRect(); return e.scrollWidth > e.clientWidth + 1 && e.tagName !== 'B' ? [e.innerText + ' is cut'] : b.right > r.right + 1 || b.top < r.top || b.bottom > r.bottom ? [e.innerText + ' is out of the strip'] : []; });
            const last = [...bar.querySelectorAll('button')].at(-1);
            if (last.innerText !== 'BACK TO NORMAL' || r.right - last.getBoundingClientRect().right > 13) out.push('BACK TO NORMAL is not at the right edge');
            done(out);
          }, 300))`);
          found.push(...bad.map((b) => `${name}, ${size.width}: ${b}`));
          await stand.keep(desk, `desk-auto-${program[0]}-${name}-${size.width}`);
        }
        await desk.resize(SIZES[0]!);
        await wait(400);
      };

      // Off at a new event: the strip is only on this page, and says so.
      await says(desk, 'AUTOPILOT OFF');
      expect((await view()).strip.autopilot).toBe(false);
      await strip('off');
      await press('FEATURES');
      await press('AUTOPILOT');
      await says(desk, 'UNDO: AUTOPILOT ON');
      await until(desk, "document.querySelector('.autostrip').innerText.includes('PAUSE SCREENS')");
      await look('autopilot-row');
      await until(tv, "document.body.innerText.toUpperCase().includes('FIRST MATCH')");
      await stand.keep(tv, `auto-${program[0]}-tv-before`);

      // The same strip on another page.
      await desk.run(`[...document.querySelectorAll('.nav-item')].find((e) => e.textContent.trim() === 'Teams').click()`);
      await press('PAUSE SCREENS', '.autostrip');
      await until(desk, "document.querySelector('.autostrip').innerText.includes('PAUSED 0 MIN')");
      await strip('paused');
      stand.aheadMs = 11 * 60_000;
      await until(desk, "document.querySelector('.autostrip').innerText.includes('GO ON?')");
      await strip('asks');
      stand.aheadMs = 0;
      await until(desk, "!document.querySelector('.autostrip').innerText.includes('GO ON?')");
      await press('RESUME', '.autostrip');
      await until(desk, "document.querySelector('.autostrip').innerText.includes('PAUSE SCREENS')");
      await press('BACK TO NORMAL', '.autostrip');
      await until(desk, "document.querySelector('.autostrip').innerText.includes('AUTOPILOT RETURNS IN')");
      await strip('returns');
      // A look at the core that gets no answer does not take the strip away.
      const stays = `new Promise((done) => { const real = window.fetch; let failed = 0; let gone = false; const t = setInterval(() => { gone ||= !document.querySelector('.autostrip'); }, 10); window.fetch = (...a) => (String(a[0]).includes('/api/crowd/strip') && failed < 1 ? (failed += 1, Promise.reject(new TypeError('No answer'))) : real(...a)); setTimeout(() => { clearInterval(t); window.fetch = real; done([failed, gone]); }, 2500); })`;
      expect(await desk.run(stays)).toEqual([1, false]);

      // ON NOW opens SCREENS NOW. The first match is due soon, so a ceremony asks once.
      await press('ON NOW', '.autostrip');
      await says(desk, 'SHOW NOW');
      await press('HOLD SCREENS');
      await until(desk, "document.querySelector('.autostrip').innerText.includes('HELD 0 MIN')");
      await wait(700);
      await look('auto-held');
      await press('RELEASE', '.autostrip');
      const id = (await view()).seen.find((s) => s.kind === 'pit')!.id;
      await ok(admin.post('/api/event/crowd', { change: { screen: { id, name: 'Lobby TV', group: 'lobby' } } }));
      await press('START CEREMONY');
      await says(desk, 'WAITS UNTIL YOU END IT');
      await stand.keep(desk, `desk-auto-${program[0]}-ceremony-asks`);
      // A window that just came up drops a press.
      await wait(700);
      await press('START CEREMONY', '.modal');
      for (const screen of [tv, pit]) await until(screen, "document.querySelector('#first').checkVisibility() && document.querySelector('#first').innerText.includes('Fern Hollow Scrimmage')");
      await until(desk, "document.querySelector('.autostrip').innerText.includes('CEREMONY 0 MIN')");
      await stand.keep(tv, `auto-${program[0]}-tv-ceremony`);
      await stand.keep(pit, `auto-${program[0]}-lobby-ceremony`);
      await look('auto-ceremony');
      await press('END CEREMONY', '.autostrip');
      await until(tv, "!document.body.innerText.includes('CEREMONY') && document.body.innerText.toUpperCase().includes('FIRST MATCH')");
      expect(found).toEqual([]);
    });
});
