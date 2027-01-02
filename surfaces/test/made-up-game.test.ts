/**
 * A game nothing in the code knows, on every page of a real core in a real
 * browser: the scorer's list, a referee, the audience display, the pit, and
 * the field timer. A new season must work there before anybody draws a page for it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startCore, type RunningCore } from '../../apps/core/src/core.js';
import { Device } from '../../apps/core/test/device.js';
import { findBrowser, startDisplay, type Display } from './browser.js';
import { textProblems } from './text-fit.js';

vi.mock('@openarena/schemas/data/packs/frc-2026-alliance-score.json', async () => ({ default: (await import('../../apps/core/test/made-up-game.js')).default }));

const browser = findBrowser();
const shots = process.env.OPENARENA_SHOTS;
const CODE = 'gw-admin-71x';
const PIN = '64813';
const HD = { width: 1920, height: 1080 };
const TABLET = { width: 1180, height: 820 };
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe.skipIf(!browser)('a made-up game on every page', () => {
  let root: string;
  let core: RunningCore;
  let b: Display;
  let skew = 0;
  const devices = new Map<string, Device>();
  const on = (name: string) => devices.get(name) ?? devices.set(name, new Device(() => `http://127.0.0.1:${core.port}`)).get(name)!;
  const ok = async (name: string, path: string, body: unknown = {}) => {
    const r = await on(name).post(path, body);
    expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(200);
    return r.body;
  };
  const text = () => b.run<string>("document.body.innerText.replace(/\\s+/g, ' ')");
  const see = async (name: string, path: string, size: { width: number; height: number }, words: string[], picture: string) => {
    await b.visit(`http://127.0.0.1:${core.port}${path}`, size, "document.readyState === 'complete'", on(name).cookies);
    for (let i = 0; i < 80 && !(await Promise.all(words.map(async (w) => (await text()).includes(w)))).every(Boolean); i += 1) await wait(100);
    if (shots) writeFileSync(join(shots, `game-${picture}.png`), await b.screenshot());
    const all = await text();
    for (const w of words) expect(all, picture).toContain(w);
  };
  const audience = async (words: string[], picture: string) => {
    for (const [page, path] of [['display', '/s/display/'], ['pit', '/s/pit/'], ['timer', '/s/timer/']] as const) {
      await see('screen', path, HD, page === 'display' ? words : [], `${picture}-${page}`);
      await wait(600);
      expect(await textProblems(b), `${picture} ${page}`).toEqual([]);
    }
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-made-up-'));
    if (shots) mkdirSync(shots, { recursive: true });
    core = await startCore(
      { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: fileURLToPath(new URL('..', import.meta.url)), uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'harbor', program: 'frc', version: 'test' },
      { loopbackIsDesk: false, now: () => new Date(Date.now() + skew) },
    );
    await ok('admin', '/api/wizard/admin-code', { code: CODE, confirm: CODE });
    await ok('admin', '/api/event/settings', {
      settings: {
        eventKey: 'harbor', name: 'Harbor test', shortName: 'Harbor', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'frc', seasonPackId: 'frc-made-up', eventTier: 'standard',
        fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }],
      },
    });
    await ok('admin', '/api/wizard/finish');
    await ok('admin', '/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: 12 }, (_, i) => `${25501 + i},Fixture Team ${i + 1}`)].join('\n') });
    const draft = await ok('admin', '/api/schedule/generate', { matchesPerTeam: 2, minGapMatches: 0, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 200 });
    await ok('admin', '/api/schedule/publish', { draftId: draft.result.draftId, acceptFailedChecks: true });
    await ok('desk', '/api/session/sign-in', { role: 'desk', code: CODE });
    const { starting } = (await on('admin').get('/api/crew')).body;
    await ok('admin', '/api/crew/setup', { setup: starting });
    await ok('admin', '/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE });
    b = await startDisplay(browser!);
  }, 60_000);
  afterAll(async () => {
    await b?.close();
    await core?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('is played from the crew tablets to the posted score', async () => {
    const [k] = core.state().matches.order as [string];
    const seats = ((await on('admin').get('/api/crew')).body.fields[0].seats as any[]).filter((s) => ['referee', 'scorer'].includes(s.role)).map((s) => s.seatId as string);
    for (const s of seats) await ok(s, '/api/crew/join', { token: ((await ok('admin', '/api/crew/link', { seatId: s })).path as string).split('#join=')[1] });
    await ok('desk', '/api/match/load', { matchKey: k });
    await ok('head', '/api/session/sign-in', { role: 'official', code: CODE });
    await ok('head', '/api/head-referee/claim', { fieldId: '1', pin: PIN });
    for (const s of seats) if (s.startsWith('ref')) await on(s).get('/api/referee/context'); else await ok(s, '/api/score/presence', { stationId: s });
    await ok('desk', '/api/match/start', { matchKey: k });

    await audience(['AUTO'], 'auto');
    // Every value of this game is on the scorer's list, each robot's too.
    await see('redScorer', '/s/score/?station=redScorer', TABLET, ['RED SCORER', 'Crates in AUTO', 'Left the dock in AUTO', 'Robots on PIER LEVEL 3', 'Buoy'], 'scorer');
    await b.run("document.querySelector('button[aria-label=\"One more: Crates in AUTO\"]').click()");
    for (let i = 0; i < 50 && core.state().scoring.entries[k]?.redScorer?.flat?.['s.red.earlyCrates'] !== 1; i += 1) await wait(100);
    expect(core.state().scoring.entries[k]!.redScorer!.flat!['s.red.earlyCrates']).toBe(1);

    // One flag for each alliance: the second robot's Yes is off, and the count above went out all the same.
    const flags = "[...document.querySelectorAll('[role=\"group\"][aria-label*=\"Raised the flag\"]')].map((g) => g.lastElementChild)";
    await b.run(`${flags}[0].click()`);
    for (let i = 0; i < 50 && core.state().scoring.entries[k]?.redScorer?.flat?.['r.red.red1.flagUp'] !== true; i += 1) await wait(100);
    expect(core.state().scoring.entries[k]!.redScorer!.flat).toMatchObject({ 's.red.earlyCrates': 1, 'r.red.red1.flagUp': true });
    expect(await b.run(`${flags}.map((x) => x.disabled)`)).toEqual([false, true, true]);
    expect(await text()).toContain('At most 1 robot');

    skew += 30_000;
    await audience(['LOADING', 'CRATE'], 'loading');
    await see('ref4', '/s/ref/', TABLET, ['MINOR', 'MAJOR'], 'referee');
    expect(await text()).not.toContain('CLIMB');
    skew += 60_000;
    await audience(['HIGH TIDE'], 'high-tide');
    skew += 25_000;
    await audience(['LAST BOAT'], 'last-boat');
    await ok('desk', '/api/match/end', { matchKey: k });
    skew += 5000;

    const more = { 's.red.earlyCrates': 1, 's.red.crates': 24, 's.red.pier3': 2, 'f.buoy.0': 'red' };
    await ok('redScorer', '/api/score/entry', { matchKey: k, stationId: 'redScorer', device: 'late', seq: 1, values: more, final: true });
    await ok('blueScorer', '/api/score/entry', { matchKey: k, stationId: 'blueScorer', device: 'late', seq: 1, values: { 's.blue.crates': 9 }, final: true });
    for (const s of seats.filter((x) => x.startsWith('ref'))) await ok(s, '/api/referee/vote', { matchKey: k, startedAt: core.state().matches.byKey[k]!.startedAt, vote: 'ready', calls: 0 });
    const { fingerprint } = (await on('head').get('/api/review')).body.crew.submit;
    await ok('head', '/api/review/submit', { matchKey: k, fingerprint, allSeen: true });
    await ok('desk', '/api/review/post', { matchKey: k, fingerprint });
    // 6 and 72 for crates, 26 on the pier, and a buoy.
    await audience(['115', '27', 'CRATES', 'PIER', 'BUOYS', 'PIER PTS'], 'posted');
  }, 180_000);
});
