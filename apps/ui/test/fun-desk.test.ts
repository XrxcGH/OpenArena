/** A fun match at the desk on a real core: switched on, loaded, the drivers ticked, run, ended, and taken off for the next match. Set LAYOUT_SHOTS to a folder to keep pictures. */
import { describe, expect, it } from 'vitest';
import { textProblems } from '../../../surfaces/test/text-fit.js';
import { PROGRAMS, TV, browser, crowdStand, wait } from './crowd-stand.js';

describe.skipIf(!browser)('a fun match at the desk', () => {
  const stand = crowdStand();
  const { until, says, press, look, view, url, openDesk } = stand;

  for (const program of PROGRAMS)
    it(`goes from the switch to the field and off again, ${program[0]}`, { timeout: 180_000 }, async () => {
      await stand.open({ name: `fun-${program[0]}`, program, startsInMin: 120 });
      const { core, desk, tv, found } = stand;
      const each = program[2];
      const onField = () => {
        const { matches } = core.state();
        return matches.byKey[matches.onField['1'] ?? ''];
      };
      const see = async (name: string) => {
        for (const size of [{ width: 1366, height: 768 }, { width: 1024, height: 768 }]) {
          await desk.resize(size);
          await wait(400);
          found.push(...(await textProblems(desk)).filter((p) => (name === 'load' || name === 'lend' ? /^(#fun-form|#root \.fun-lend)/.test(p) && !p.endsWith('is cut by #root .card') : /fun-|aio-|mc-/.test(p) && !/cut by #root \.page/.test(p))).map((p) => `${name}, ${size.width}: ${p}`));
          await stand.keep(desk, `desk-fun-${program[0]}-${name}-${size.width}`);
        }
        await desk.resize({ width: 1366, height: 768 });
        await wait(400);
      };
      const go = (page: string) => desk.run(`[...document.querySelectorAll('.nav-item')].find((e) => e.textContent.trim() === '${page}').click()`);
      const load = async () => {
        await press('LOAD A FUN MATCH');
        await until(desk, `document.querySelectorAll('#fun-form input.mono').length === ${each * 2}`);
        await desk.run(`document.querySelectorAll('#fun-form input.mono').forEach((el, i) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(25501 + i)); el.dispatchEvent(new Event('input', { bubbles: true })); })`);
        await says(desk, 'LOAD BY');
        // A question that just came up drops a press.
        await wait(700);
      };
      await tv.visit(url('/s/display/'), TV, 'document.body.innerText.length > 5', new Map());

      // Off at a new event: Matches says nothing about it.
      await openDesk();
      await go('Matches');
      await says(desk, 'START A PRACTICE MATCH');
      expect(await desk.run('document.body.innerText')).not.toMatch(/fun match/i);

      await go('Crowd');
      await press('FEATURES');
      // The page draws itself again each second. The buttons stay the same ones, or a press during that is lost.
      await until(desk, `document.querySelector('.cr-list nav button')`);
      await desk.run(`void (window.kept = [...document.querySelectorAll('.cr-list nav button')])`);
      await wait(2500);
      expect(await desk.run('window.kept.length > 5 && window.kept.every((b) => b.isConnected)')).toBe(true);
      await press('FUN MATCHES');
      await press('MENTOR MATCH');
      await says(desk, 'UNDO: MENTOR MATCH ON');
      expect((await view()).settings.fun).toEqual(['mentor']);
      await look('fun');
      // The list is longer than the page: a row may stand under the foot, where UNDO is.
      found.splice(0, found.length, ...found.filter((f) => !/\.cr-label "ROBOTS"/.test(f)));

      // No sheet is a no: the teams that lend are ticked first.
      await go('Matches');
      await press('TEAMS THAT LEND');
      await until(desk, `document.querySelectorAll('.fun-lend input').length === ${each * 8}`);
      await wait(700);
      for (let i = 0; i < each * 2; i += 1) {
        await until(desk, `!document.querySelectorAll('.fun-lend input')[${i}].disabled`);
        await desk.run(`document.querySelectorAll('.fun-lend input')[${i}].click()`);
        await until(desk, `document.querySelectorAll('.fun-lend input')[${i}].checked`);
      }
      await see('lend');
      await press('DONE', 'body');
      await says(desk, `${each * 2} OF ${each * 8} TEAMS LEND`);
      await load();
      await see('load');
      await press('LOAD ON THE FIELD', 'body');
      await until(desk, "document.querySelectorAll('.fun-drivers input').length");
      expect(onField()).toMatchObject({ state: 'loaded', match: { fun: { format: 'mentor' } } });
      await says(tv, 'MENTORS');
      const start = "[...document.querySelectorAll('main button')].find((e) => e.innerText.trim().toLowerCase() === 'start match')";
      expect(await desk.run(`${start}.disabled`)).toBe(true);
      await see('drivers');
      for (let i = 0; i < each * 2; i += 1) {
        await until(desk, `!document.querySelectorAll('.fun-drivers input')[${i}].disabled`);
        await desk.run(`document.querySelectorAll('.fun-drivers input')[${i}].click()`);
        await until(desk, `document.querySelectorAll('.fun-drivers input')[${i}].checked`);
      }
      await press('START MATCH');
      await until(desk, "document.querySelector('main .btn.stop')");
      expect(onField()!.state).toBe('running');
      await see('running');
      core.engine.endMatch({ roles: ['desk'] } as never, { matchKey: onField()!.match.matchKey });
      await says(desk, 'END WITHOUT A SCORE');
      await see('over');
      await press('END WITHOUT A SCORE');
      await says(tv, 'THANK YOU');
      await says(desk, 'CLEAR THE FIELD');
      await see('ended');
      await press('CLEAR THE FIELD');
      await until(desk, "!document.body.innerText.toLowerCase().includes('clear the field')");
      expect(onField()).toBeUndefined();

      // The next match has the field with one press, also when a fun match was forgotten there.
      await load();
      await press('LOAD ON THE FIELD', 'body');
      await until(desk, "document.querySelectorAll('.fun-drivers input').length");
      await press('CANCEL THE FUN MATCH AND LOAD');
      await until(desk, "!document.querySelector('.fun-drivers')");
      expect(onField()).toMatchObject({ state: 'loaded', match: { level: 'qualification', number: 1 } });
      expect(Object.values(core.state().matches.byKey).filter((r) => r.match.fun)).toEqual([]);
      expect(found.join('\n')).toBe('');
    });
});
