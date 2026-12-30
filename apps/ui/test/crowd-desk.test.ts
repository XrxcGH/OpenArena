/**
 * The CROWD page on a real core, with a real audience display and pit page beside it: what the desk presses is what the
 * screens show. Set LAYOUT_SHOTS to a folder to keep pictures. Skipped only where no Chrome or Edge is installed.
 */
import { describe, expect, it } from 'vitest';
import { PROGRAMS, TV, browser, crowdStand, ok, wait } from './crowd-stand.js';

describe.skipIf(!browser)('the CROWD page on a real core', () => {
  const stand = crowdStand();
  const { until, says, press, view, look, url, openDesk } = stand;

  for (const program of PROGRAMS)
    it(`puts on the screens what the desk chooses, ${program[0]}`, { timeout: 240_000 }, async () => {
      await stand.open({ name: program[0], program });
      const { core, desk, tv, pit, admin, found } = stand;
      await tv.visit(url('/s/display/'), TV, 'document.body.innerText.length > 5', new Map());
      await pit.visit(url('/s/pit/'), TV, 'document.body.innerText.length > 5', new Map());
      await openDesk();

      // Nothing was pressed yet, so the foot has no result.
      await says(desk, 'SHOW NOW');
      expect(await desk.run("document.querySelector('.evs-foot b').innerText + document.querySelectorAll('.evs-foot b svg').length")).toBe('0');

      // SHOW NOW: on the audience display at once, and the desk counts the screens that really draw it.
      await says(desk, 'SHOW NOW');
      await press('THANK-YOU SLIDES');
      await says(tv, 'THANK YOU');
      await says(desk, 'ON 1 OF 1');
      // The result of a press goes with the page it was made on.
      await says(desk, 'DONE');
      await look('now-item');
      await press('BACK TO NORMAL', '.autostrip');
      await until(tv, "!document.body.innerText.includes('THANK YOU')");
      await press('SCREENS');
      await until(desk, "document.querySelector('.evs-foot b').innerText === ''");
      await press('FIND A SCREEN');
      await until(tv, "document.querySelector('.fs-name').checkVisibility() && document.querySelector('.fs-name').textContent === 'MAIN SCREEN'");
      await until(pit, "document.querySelector('.fs-name').checkVisibility() && document.querySelector('.fs-name').textContent === 'PIT SCREEN'");
      await stand.keep(tv, `find-${program[0]}-display`);
      await stand.keep(pit, `find-${program[0]}-pit`);
      await press('SCREENS NOW');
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
      await says(desk, 'TURN 5 BACK ON');
      await look('all-off');
      await press('TURN 5 BACK ON');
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
    });
});
