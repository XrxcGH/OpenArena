/** Alliance selection on the real audience page: its own page while it runs, and what still comes before it. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser, startDisplay, type Display } from './browser.js';
import { record, stateWith } from './fixtures.js';

const HD = { width: 1920, height: 1080 };
const browser = findBrowser();

describe.skipIf(!browser)('what the audience sees during alliance selection', { timeout: 60_000 }, () => {
  let page: Display;
  beforeAll(async () => {
    page = await startDisplay(browser!);
  }, 60_000);
  afterAll(() => page?.close());

  const screen = {
    phase: 'pick', size: 3, count: 2, down: [true, false], round: 1, now: 1, none: false, left: 2,
    alliances: [['99901'], ['99902']], wait: [], moved: {}, heirs: [], caps: [{ team: '99902', rank: 2, st: '' }],
    list: [{ team: '99903', rank: 3, st: '' }, { team: '99904', rank: 4, st: '' }],
    clock: { mode: 'off', leftMs: 0, ofMs: 0, at: new Date().toISOString() }, invited: null, pickSec: null, warnSec: 10, sound: false, backups: true, rollCall: null,
  };
  /** The same moment as the core sends it for both pages: the new one has `screen`. */
  const playoffs = { selection: { status: 'open', picksPerAlliance: 2, alliances: [{ alliance: 1, captain: '99901', picks: [], backup: null, lineup: ['99901'] }, { alliance: 2, captain: '99902', picks: [], backup: null, lineup: ['99902'] }], onClock: { alliance: 1 }, last: null }, bracket: null, byMatch: {}, screen };
  const posted = () => {
    const at = new Date().toISOString();
    const side = (id: string, team: string, score: number) => ({ id, teams: [team], score });
    const r = record(4, 'posted', ['99901'], ['99903'], { startedAt: at, postedAt: at } as object);
    return { r, results: { [r.match.matchKey]: { matchKey: r.match.matchKey, official: true, source: 'openarena', sides: [side('red', '99901', 31), side('blue', '99903', 12)], result: { winner: 'red', tie: false } } } };
  };
  const open = (patch: object, records: any[] = [], query = '') => page.open({ state: stateWith(records, { playoffs, event: { name: 'Fixture event', fields: [] }, ...patch } as never), season: { pack: null, profile: null } }, HD, query);
  /** What is on top in the middle of the screen: a page over the board, or the board's own panel. */
  const top = () => page.run<string>(`(document.elementFromPoint(960, 500).closest('#selection, #emergency') ?? document.querySelector('.panel[data-active]')).id`);

  it('shows its own page, not the older list, and the software credit only while the host has it on', async () => {
    await open({});
    expect(await top()).toBe('selection');
    expect(await page.run('document.getElementById("alliance-view").checkVisibility()')).toBe(false);
    expect(await page.run('document.querySelector("#selection .as-head").innerText')).toContain('OpenArena');
    await open({ display: { credit: false } });
    expect(await page.run('document.querySelector("#selection .as-head").innerText')).not.toContain('OpenArena');
  });

  it('keeps the screen under a delay card, which is a line at its foot, and gives way to a posted result, a match, an emergency, and a camera picture', async () => {
    await open({ alerts: { emergency: null, statusCard: { kind: 'technicalDelay', message: '', returnAt: null } } });
    expect(await top()).toBe('selection');
    expect(await page.run('document.body.innerText')).toContain('TECHNICAL DELAY');
    const { r, results } = posted();
    await open({ results }, [r]);
    expect(await top()).toBe('result-view');
    await open({ results }, [r], '&hold=0');
    expect(await top()).toBe('selection');
    await open({}, [record(5, 'running', ['99901'], ['99903'], { startedAt: new Date().toISOString() } as object)]);
    expect(await top()).toBe('match-view');
    await open({ alerts: { emergency: { kind: 'medical', message: 'Please stay seated.' }, statusCard: null } });
    expect(await top()).toBe('emergency');
    await open({}, [], '&over=video');
    expect(await page.run('document.body.innerText.trim()')).toBe('');
  });
});
