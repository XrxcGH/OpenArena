/** The robot page and the restore on a real core with the simulator's robot: every state can be read in full at both widths. Set LAYOUT_SHOTS to a folder to keep pictures. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { textProblems } from '../../../surfaces/test/text-fit.js';
import { CODE, PROGRAMS, browser, crowdStand, ok, wait } from './crowd-stand.js';

const SIZE = { width: 1366, height: 768 };
/** Words for a screen reader, and the titles of the small menu: never drawn. */
const SPOKEN = /^#connbar-emergency-says |\.nav-section-title /;
const LEAD = { roles: ['fieldLead' as const, 'admin' as const], label: 'fieldLead' };

describe.skipIf(!browser)('the robot page and the restore', () => {
  const stand = crowdStand();
  const { until, says, press } = stand;
  const drive = mkdtempSync(join(tmpdir(), 'openarena-restore-desk-'));
  afterAll(() => rmSync(drive, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

  const go = async (page: string) => {
    const item = `[...document.querySelectorAll('.nav-item')].find((e) => e.textContent.trim() === '${page}')`;
    await until(stand.desk, item);
    await stand.desk.run(`void ${item}.click()`);
  };
  /** The whole page in a tall window: every word can be read, and nothing is wider than its place. */
  const see = async (name: string, dialog = false) => {
    const { desk, found } = stand;
    for (const width of [1366, 1024]) {
      await desk.resize({ width, height: 3600 });
      await wait(500);
      found.push(...(await textProblems(desk)).filter((p) => !SPOKEN.test(p) && (!dialog || !/ is under .*modal| overlap$| is cut by #root \.card$/.test(p))).map((p) => `${name}, ${width}: ${p}`));
      if (await desk.run<boolean>(`(() => { const m = document.querySelector('main'); return m.scrollWidth > m.clientWidth + 1; })()`)) found.push(`${name}, ${width}: the page is wider than its place`);
      await stand.keep(desk, `${name}-${width}`);
    }
    await desk.resize(SIZE);
    await wait(400);
  };
  const open = async (name: string, settings = {}) => {
    await stand.open({ name, program: PROGRAMS[1], startsInMin: 120, settings });
    await stand.desk.visit(stand.url('/app/'), SIZE, "document.querySelector('.nav-item')", stand.admin.cookies);
  };

  it('shows the robot page off, ready, in AUTO, stopped by an emergency, and on the bench', { timeout: 180_000 }, async () => {
    await open('robot-page', { hostKind: 'groundworkInHouse' });
    const { core, desk, admin } = stand;
    const act = async (action: string, body: object = {}) => {
      const r = await core.robot.act(action, body as Record<string, unknown>, LEAD);
      expect(r.ok, `${action}: ${JSON.stringify(r)}`).toBe(true);
    };
    const robotIs = (words: string) => until(desk, `document.querySelector('.tile')?.innerText.replace(/\\s+/g, ' ').includes(${JSON.stringify(words)})`);
    await go('Robot control');
    await says(desk, 'ROBOT CONTROL IS OFF');
    await see('robot-1-off');
    await core.machine.update({ experimental: { ...core.machine.settings.experimental, ftcRobotControlUnverified: true } });
    await act('setting', { value: 'test', transport: 'sim', reason: 'Bench run', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true });
    await robotIs('Paired');
    await see('robot-2-on');
    await act('new-match', { matchKey: 'P1' });
    await act('on-field');
    await act('init-auto', { name: 'Auto Near' });
    await robotIs('Auto Near (INIT)');
    await see('robot-3-init');
    await press('GO', 'main', true);
    await robotIs('Auto Near (running)');
    await ok(admin.post('/api/emergency/raise', { kind: 'evacuate', confirm: true }));
    await robotIs('Latched');
    await robotIs('The emergency banner went up');
    await see('robot-4-emergency');
    await ok(admin.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId }));
    await wait(1500);
    // A cleared banner starts nothing.
    await robotIs('Latched');
    await see('robot-5-cleared');
    await press('BENCH TESTS');
    await until(desk, "document.querySelector('.bench table')");
    await see('robot-6-bench');
    await press('OPEN B');
    await see('robot-7-bench-test');
    expect(stand.found).toEqual([]);
  });

  it('shows the backup, the question before a restore, and the restore that waits', { timeout: 180_000 }, async () => {
    await open('restore-page');
    const { core, desk, admin } = stand;
    await go('Reports and backup');
    await says(desk, 'RESTORE FROM A BACKUP');
    await see('restore-1-no-folder');
    const path = join(drive, 'backups');
    mkdirSync(path);
    await ok(admin.post('/api/backup/location', { path, label: 'Blue USB drive' }));
    await says(desk, 'LAST GOOD BACKUP');
    await see('restore-2-backup');
    const from = join(path, 'openarena-backup-crowd-desk');
    const type = (label: string, text: string) =>
      desk.run(`(() => { const el = [...document.querySelectorAll('input')].find((e) => (e.getAttribute('aria-label') ?? e.closest('label')?.innerText ?? '').includes(${JSON.stringify(label)})); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await type('Backup folder to restore', join(drive, 'nothing-here'));
    await press('CHECK THIS BACKUP');
    await wait(1500);
    await see('restore-3-wrong-folder');
    await type('Backup folder to restore', from);
    await press('CHECK THIS BACKUP');
    await says(desk, 'RESTORE FROM THIS BACKUP?');
    await see('restore-4-question', true);
    await type('Admin code', CODE);
    await press('PREPARE THE RESTORE', 'body');
    await says(desk, 'IS READY');
    // The page asks for the restore that waits every 5 s.
    await until(desk, "[...document.querySelectorAll('main button')].some((b) => b.textContent.trim() === 'Restart now and restore')");
    await see('restore-5-waits');
    await ok(admin.post('/api/emergency/raise', { kind: 'evacuate', confirm: true }));
    await until(desk, "document.querySelector('main').innerText.includes('is waiting. The emergency banner is up.')");
    expect(await desk.run<boolean>("/restore[^.]* is ready/i.test(document.querySelector('main').innerText)")).toBe(false);
    await see('restore-6-banner');
    await ok(admin.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId }));
    await press('CANCEL THE RESTORE');
    await until(desk, "!document.querySelector('main').innerText.includes('Restart now and restore\\n')");
    await see('restore-7-canceled');
    expect(stand.found).toEqual([]);
  });
});
