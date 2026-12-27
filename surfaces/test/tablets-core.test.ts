/**
 * The crew tablets in a real browser on a real core: a match from the QR code
 * to SUBMIT TO DESK, pressed on the pages. One browser plays each tablet in
 * turn, with that tablet's own cookies.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../../apps/core/src/core.js';
import { Device } from '../../apps/core/test/device.js';
import { findBrowser, startDisplay, type Display } from './browser.js';

const browser = findBrowser();
const shots = process.env.OPENARENA_SHOTS;
const SIZE = { width: 1180, height: 820 };
const CODE = 'gw-admin-71x';
const PIN = '64813';
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe.skipIf(!browser)('crew tablets on a real core', () => {
  let root: string;
  let core: RunningCore;
  let b: Display;
  let skew = 0;
  const devices = new Map<string, Device>();
  const on = (name: string) => devices.get(name) ?? devices.set(name, new Device(() => `http://127.0.0.1:${core.port}`)).get(name)!;
  const ok = async (r: Promise<{ status: number; body: any }>) => {
    const { status, body } = await r;
    expect(status, JSON.stringify(body)).toBe(200);
    return body;
  };
  let who = '';
  const text = () => b.run<string>("document.body.innerText.replace(/\\s+/g, ' ')");
  /** Waits until the page says something. */
  const says = async (words: string) => {
    for (let i = 0; i < 60; i += 1) {
      if ((await text()).includes(words)) return;
      await wait(100);
    }
    throw new Error(`"${words}" is not on the page of ${who}: ${await text()}`);
  };
  const press = async (words: string) => {
    // A new page takes no taps for a second.
    await wait(1050);
    await b.run(`(() => { const w = ${JSON.stringify(words)}; const all = [...(document.querySelector('.dlg') ?? document.querySelector('.stage')).querySelectorAll('button')].filter((x) => !x.disabled); const t = (x) => x.innerText.replace(/\\s+/g, ' ').trim(); const el = all.find((x) => t(x) === w) ?? all.find((x) => t(x).includes(w)); if (!el) throw new Error('No button ' + w + ' in ' + all.map(t).join(' | ')); el.click(); })()`);
    await wait(150);
  };
  /** Turns the browser into one of the tablets. */
  const be = async (name: string, path: string, ready = "document.querySelector('.stage .tb')") => {
    if (who) on(who).cookies = await b.cookies();
    who = name;
    await b.visit(`http://127.0.0.1:${core.port}${path}`, SIZE, `(${ready})`, on(name).cookies);
  };
  const shot = async (name: string) => {
    if (shots) writeFileSync(join(shots, `core-${name}.png`), await b.screenshot());
  };
  const link = async (seatId: string) => (await ok(on('admin').post('/api/crew/link', { seatId }))).path as string;
  const joinByApi = async (seatId: string) => ok(on(seatId).post('/api/crew/join', { token: (await link(seatId)).split('#join=')[1] }));

  const setUp = async (program: 'frc' | 'ftc', pack: string, teams: number, folder: string = program) => {
    core = await startCore(
      { dataDir: join(root, folder, 'data'), settingsDir: join(root, folder, 'machine'), lan: false, surfacesDir: fileURLToPath(new URL('..', import.meta.url)), uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'crew-shop', program, version: 'test' },
      { loopbackIsDesk: false, now: () => new Date(Date.now() + skew) },
    );
    const admin = on('admin');
    await ok(admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
    await ok(admin.post('/api/event/settings', { settings: { eventKey: 'crew-shop', name: 'Crew shop', shortName: 'Crew', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: program, seasonPackId: pack, eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] } }));
    await ok(admin.post('/api/wizard/finish'));
    await ok(admin.post('/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: teams }, (_, i) => `${(program === 'frc' ? 25501 : 99901) + i},Fixture Team ${i + 1}`)].join('\n') }));
    const gen = await ok(admin.post('/api/schedule/generate', { matchesPerTeam: 6, minGapMatches: 0, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 500 }));
    await ok(admin.post('/api/schedule/publish', { draftId: gen.result.draftId, acceptFailedChecks: true }));
    await ok(on('desk').post('/api/session/sign-in', { role: 'desk', code: CODE }));
    const { starting } = await ok(admin.get('/api/crew'));
    await ok(admin.post('/api/crew/setup', { setup: starting }));
    await ok(admin.post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
  };
  const restart = async () => {
    await core?.close();
    devices.clear();
    who = '';
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-tablets-'));
    if (shots) mkdirSync(shots, { recursive: true });
    b = await startDisplay(browser!);
  }, 60_000);
  afterAll(async () => {
    await b?.close();
    await core?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('plays an FRC match from the QR codes to the desk', async () => {
    await setUp('frc', 'frc-2026-rebuilt', 8);
    const [first] = core.state().matches.order as [string];
    for (const s of ['ref1', 'ref2', 'ref3', 'blueScorer']) await joinByApi(s);

    // A referee opens the link of the desk, and the code leaves the address.
    await be('ref4', await link('ref4'));
    await says('RED NEAR');
    expect(await b.run('location.href')).not.toContain('join');
    // A scorer who opens the wrong page is taken to the right one.
    await be('redScorer', (await link('redScorer')).replace('/s/score/', '/s/ref/'), "location.pathname === '/s/score/' && document.querySelector('.stage .tb')");
    await says('RED SCORER');

    // The head referee signs in and types the PIN.
    await be('head', '/s/ref/', "document.querySelector('form')");
    await shot('sign-in');
    await b.run(`(() => { const f = document.querySelector('form'); const s = f.querySelector('select'); if (s) s.value = 'official'; const r = f.querySelector('[value=official]'); if (r && r.tagName === 'INPUT') r.click(); const o = [...f.querySelectorAll('button')].find((x) => x.textContent === 'Head referee'); if (o) o.click(); const i = f.querySelector('input[type=password], input:not([type=radio])'); i.value = ${JSON.stringify(CODE)}; i.dispatchEvent(new Event('input', { bubbles: true })); f.requestSubmit(); })()`);
    await says('Type the head referee PIN');
    await b.run(`document.querySelector('.pinb input').value = '11111'`);
    await press('START');
    await says('That is not the head referee PIN');
    await b.run(`document.querySelector('.pinb input').value = '${PIN}'`);
    await shot('pin');
    await press('START');
    await says('MOVE IN QUALIFICATION');
    await b.run(`document.querySelector('.stp button[aria-label=More]').click()`);
    await says('EVERY 3');
    expect(core.state().crew!.rotation['1']).toMatchObject({ qualification: 3 });
    // The owner's order at the start: RED NEAR goes to RED FAR. The head referee turns it around, and back.
    await says('RED NEAR Referee 4 then RED FAR');
    await press('CLOCKWISE');
    await says('RED NEAR Referee 4 then BLUE NEAR');
    expect(core.state().crew!.rotation['1']).toEqual({ qualification: 3, playoff: 2, direction: 'clockwise' });
    await press('COUNTERCLOCKWISE');
    await says('RED NEAR Referee 4 then RED FAR');
    expect(core.state().crew!.rotation['1']).toEqual({ qualification: 3, playoff: 2, direction: 'counterclockwise' });
    await shot('places');

    await ok(on('desk').post('/api/match/load', { matchKey: first }));
    for (const s of ['ref1', 'ref2', 'ref3', 'ref4']) await ok(on(s).get('/api/referee/context'));
    for (const s of ['redScorer', 'blueScorer']) await ok(on(s).post('/api/score/presence', { stationId: s }));
    await ok(on('desk').post('/api/match/start', { matchKey: first }));
    await says('STOP MATCH');
    await press('MINOR');
    await shot('head-match');

    await be('redScorer', '/s/score/');
    await says('AUTO FUEL');
    await press('+10');
    await press('+5');
    await says('15');
    skew += 30_000;
    await be('redScorer', '/s/score/');
    await says('TELEOP FUEL');
    await press('+10');
    await shot('scorer');

    await be('ref4', '/s/ref/');
    await says('TELEOP CLIMB');
    // EMERGENCY calls the desk, and the match goes on.
    await b.run(`document.querySelector('.cs-call').click()`);
    for (let i = 0; i < 30 && !(await b.run<string>(`document.querySelector('.cs-says').textContent`)).startsWith('THE DESK IS CALLED'); i += 1) await wait(100);
    expect(core.state().calls).toMatchObject([{ from: 'ref4', label: 'RED NEAR', matchKey: first, answeredAt: null }]);
    expect(core.state().matches.byKey[first]!.state).toBe('running');
    await press('L3');
    await press('MAJOR');
    await says('Major');
    await shot('referee');
    await wait(1000);
    await ok(on('desk').post('/api/match/end', { matchKey: first }));
    skew += 4000;
    await says('TALK FIRST');
    await press('READY');
    await says('Sent to the head referee');
    const fouls = Object.values(core.state().crew!.matches[first]!.fouls);
    expect(fouls).toHaveLength(2);
    expect(core.state().scoring.entries[first]!.redNear).toMatchObject({ final: true });

    await be('redScorer', '/s/score/');
    await says('15');
    await press('DONE');
    await says('Your count is with the head referee');
    expect(core.state().scoring.entries[first]!.redScorer).toMatchObject({ final: true, flat: { 's.red.autoFuel': 15, 's.red.teleopFuel': 10 } });

    await be('head', '/s/ref/');
    for (const s of ['ref1', 'ref2', 'ref3']) await ok(on(s).get('/api/referee/context'));
    await says('3 WAITING');
    await shot('head-review');
    await ok(on('blueScorer').post('/api/score/entry', { matchKey: first, stationId: 'blueScorer', device: 'tablet-blue', seq: 1, values: {}, final: true }));
    await ok(on('ref1').post('/api/score/entry', { matchKey: first, stationId: 'blueNear', device: 'tablet-ref1', seq: 1, values: {}, final: true }));
    const { startedAt } = core.state().matches.byKey[first]!;
    for (const [s, vote] of [['ref1', 'ready'], ['ref2', 'talk'], ['ref3', 'ready']]) await ok(on(s!).post('/api/referee/vote', { matchKey: first, startedAt, vote, calls: 0 }));
    await says('WE TALKED');
    await press('WE TALKED');
    await press('CARD');
    const team = core.state().matches.byKey[first]!.match.sides[0]!.teams[1]!;
    await press(team);
    await press('YELLOW');
    await press('G417');
    await press(`GIVE ${team} A YELLOW CARD`);
    await says('YELLOW CARD');
    await press('ADD FOUL');
    await press('BLUE');
    await press('MAJOR');
    await press('SAVE');
    await says('3 FOULS');
    await shot('head-ready');
    await press('SUBMIT TO DESK');
    await says('SENT TO THE DESK');
    const crew = (await ok(on('desk').get(`/api/match/console?match=${first}`))).crew;
    expect(crew.submit.state).toBe('submitted');
    expect(crew.cards).toMatchObject([{ team, card: 'yellow' }]);
    await ok(on('desk').post('/api/review/announced', { matchKey: first, fingerprint: crew.submit.fingerprint }));
    await ok(on('desk').post('/api/review/post', { matchKey: first, fingerprint: crew.submit.fingerprint }));
    await says('OFFICIAL');
    // Blue has what the fouls of red are worth. Red has 25 FUEL, a climb at level 3, and the major foul of blue.
    const [red, blue] = core.state().scoring.results[first]!.sides;
    expect(blue!.score).toBe(5 + 15);
    expect(red!.score).toBe(25 + 30 + 15);

    // The event level was wrong. The event lead says yes at the desk, and this tablet asks the head referee.
    const level = { kind: 'recount', change: { key: 'event.tier', value: 'districtChampionship' }, reason: 'The level was wrong' };
    await ok(on('desk').post('/api/agree/yes', { ...level, who: 'eventLead', adminCode: CODE }));
    await says('Count the ranking again?');
    await shot('head-agree');
    await press('NO');
    for (let i = 0; i < 50 && (await text()).includes('Count the ranking again?'); i += 1) await wait(100);
    expect(core.state().scoring.recounts).toBeUndefined();
    await ok(on('desk').post('/api/agree/yes', { ...level, who: 'eventLead', adminCode: CODE }));
    await says('Count the ranking again?');
    await press('YES, COUNT AGAIN');
    for (let i = 0; i < 50 && !core.state().scoring.recounts; i += 1) await wait(100);
    expect(core.state().scoring.recounts).toMatchObject([{ level: 'districtChampionship' }]);
    // A question that is open when the next match loads goes off the page.
    await ok(on('desk').post('/api/agree/yes', { ...level, change: { key: 'event.tier', value: 'standard' }, who: 'eventLead', adminCode: CODE }));
    await says('Count the ranking again?');

    // The next match: STOP answers at once, also in the first second of the page.
    const second = core.state().matches.order[1]!;
    await ok(on('desk').post('/api/match/load', { matchKey: second }));
    for (const s of ['ref1', 'ref2', 'ref3', 'ref4']) await ok(on(s).get('/api/referee/context'));
    for (const s of ['redScorer', 'blueScorer']) await ok(on(s).post('/api/score/presence', { stationId: s }));
    await ok(on('desk').post('/api/match/start', { matchKey: second }));
    await says('STOP MATCH');
    expect(await text()).not.toContain('Count the ranking again?');
    await b.run(`new Promise((done) => { const look = () => { const el = document.querySelector('.stm'); if (el) { el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); done(); } else setTimeout(look, 5); }; look(); })`);
    for (let i = 0; i < 20 && core.state().matches.byKey[second]!.state !== 'aborted'; i += 1) await wait(50);
    expect(core.state().matches.byKey[second]!.state).toBe('aborted');
    await says('MATCH STOPPED');
    await press('REPLAY...');
    await press('NOT SAFE');
    await press('REPLAY Q2');
    await says('starts again from zero');
    expect(core.state().matches.byKey[second]!.state).toBe('replayPending');
  }, 120_000);

  it('changes who a tablet is, and never leaves one on an old page', async () => {
    await restart();
    await setUp('frc', 'frc-2026-rebuilt', 8, 'frc-2');
    const [first] = core.state().matches.order as [string];
    const free = (seatId: string) => ok(on('admin').post('/api/crew/free', { seatId }));
    const signIn = async (role: string) => {
      await b.run(`(() => { const f = document.querySelector('form'); ${role ? `[...f.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(role)}).click();` : ''} f.querySelector('input[type=password]').value = ${JSON.stringify(CODE)}; f.requestSubmit(); })()`);
    };
    for (const s of ['ref1', 'ref2', 'ref3', 'blueScorer']) await joinByApi(s);

    // Nobody is picked before the person says so. Then a tablet that is a referee's becomes the head referee's.
    await be('ref4', '/s/ref/', "document.querySelector('form')");
    await signIn('');
    await says('Say who you are first');
    await signIn('Referee');
    await says('Which referee are you?');
    await press('RED NEAR');
    await says('YOU STAND AT');
    await press('SIGN IN AGAIN');
    await signIn('Head referee');
    await says('Type the head referee PIN');
    await b.run(`document.querySelector('.pinb input').value = '${PIN}'`);
    await press('START');
    await says('MOVE IN QUALIFICATION');
    await be('ref4', '/s/ref/');
    await says('MOVE IN QUALIFICATION');
    const crew = await ok(on('admin').get('/api/crew'));
    expect(crew.fields[0].seats.find((s: any) => s.seatId === 'ref4').state).not.toBe('here');
    who = '';
    devices.set('head', devices.get('ref4')!);
    devices.delete('ref4');
    await joinByApi('ref4');

    // A scorer whose seat was freed says so, and does not ask for a code by itself.
    await be('redScorer', await link('redScorer'));
    await says('RED SCORER');
    await free('redScorer');
    await says('This tablet has no place');
    await b.visit(`http://127.0.0.1:${core.port}/`, SIZE, 'true', await b.cookies());
    await be('redScorer', await link('redScorer'));
    await says('RED SCORER');

    await ok(on('desk').post('/api/match/load', { matchKey: first }));
    for (const s of ['ref1', 'ref2', 'ref3', 'ref4']) await ok(on(s).get('/api/referee/context'));
    for (const s of ['redScorer', 'blueScorer']) await ok(on(s).post('/api/score/presence', { stationId: s }));
    await ok(on('desk').post('/api/match/start', { matchKey: first }));
    await says('AUTO FUEL');
    skew += 30_000;
    // Stopped, and then scored as it was played: the scorer goes on by itself.
    await ok(on('head').post('/api/match/abort', { matchKey: first }));
    await says('MATCH STOPPED');
    await ok(on('head').post('/api/match/resume', { matchKey: first }));
    const done = `[...document.querySelectorAll('.stage button')].some((x) => !x.disabled && x.innerText.trim() === 'DONE')`;
    for (let i = 0; i < 60 && !(await b.run(done)); i += 1) await wait(100);
    expect(await text()).not.toContain('MATCH STOPPED');
    await press('DONE');
    await says('Your count is with the head referee');

    // A referee finds a mistake after SUBMIT.
    skew += 4000;
    const { startedAt } = core.state().matches.byKey[first]!;
    for (const [s, station] of [['ref1', 'blueNear'], ['ref4', 'redNear'], ['blueScorer', 'blueScorer']]) await ok(on(s!).post('/api/score/entry', { matchKey: first, stationId: station, device: `tablet-${s}`, seq: 1, values: {}, final: true }));
    for (const s of ['ref1', 'ref2', 'ref3', 'ref4']) await ok(on(s).post('/api/referee/vote', { matchKey: first, startedAt, vote: 'ready', calls: 0 }));
    const view = await ok(on('head').get(`/api/review?match=${encodeURIComponent(first)}`));
    await ok(on('head').post('/api/review/submit', { matchKey: first, fingerprint: view.crew.submit.fingerprint, allSeen: true }));
    await be('ref4', '/s/ref/');
    await says('WITH THE DESK');
    await press('CHANGE MY CALLS');
    await press('ADD FOUL');
    await press('BLUE');
    await press('MINOR');
    await press('SAVE');
    await says('READY');
    expect((await ok(on('desk').get(`/api/match/console?match=${first}`))).crew.submit.state).toBe('changed');
    await press('READY');
    await says('Sent to the head referee');

    // The head referee's tablet loses its link with a foul on it, and the review moves to the desk. Back again, it says so.
    await be('head', '/s/ref/');
    await says('ADD FOUL');
    await b.run("window.realFetch = window.fetch; window.fetch = () => Promise.reject(new TypeError('no link'))");
    await press('ADD FOUL');
    await press('BLUE');
    await press('MAJOR');
    await press('SAVE');
    const { setup } = await ok(on('admin').get('/api/crew'));
    await ok(on('admin').post('/api/crew/setup', { setup: { ...setup, headReferee: 'desk' }, from: setup }));
    await b.run('window.fetch = window.realFetch');
    await says('The head referee works at the desk');
    await says('Not saved, tell the desk: Q1 BLUE');
    await shot('head-moved');
    expect(core.state().crew!.matches[first]!.fouls).toHaveLength(1);
    expect(await b.run("document.querySelector('.cs-call') !== null")).toBe(true);

    // At the desk the head referee types the PIN for a card. A wrong one asks again, and none stays in the browser.
    await be('desk', '/s/ref/');
    await press('CARD');
    await press(core.state().matches.byKey[first]!.match.sides[0]!.teams[0]!);
    await press('YELLOW');
    await b.run("document.querySelector('.dlg .ru button').click()");
    await press('GIVE');
    await says('Type the head referee PIN');
    await b.run("document.querySelector('.pinb input').value = '11111'");
    await press('GIVE THE CARD');
    await says('That is not the head referee PIN');
    await shot('desk-pin');
    const given = () => Object.values(core.state().crew!.cards).filter((c) => c.matchKey === first && !c.withdrawn);
    expect(given()).toEqual([]);
    await b.run(`document.querySelector('.pinb input').value = '${PIN}'`);
    await press('GIVE THE CARD');
    for (const from = Date.now(); given().length === 0; ) if (Date.now() - from > 5000) throw new Error('No card'); else await wait(50);
    expect(await b.run(`JSON.stringify({ ...localStorage }).includes('${PIN}')`)).toBe(false);
  }, 120_000);

  it('plays an FTC match with the shared FLOWERS on the red scorer', async () => {
    await restart();
    await setUp('ftc', 'ftc-2026-27-biobuzz', 8);
    const [first] = core.state().matches.order as [string];
    const seats = (await ok(on('admin').get('/api/crew'))).fields[0].seats.filter((s: any) => ['referee', 'scorer'].includes(s.role)).map((s: any) => s.seatId) as string[];
    for (const s of seats) await joinByApi(s);
    await ok(on('desk').post('/api/match/load', { matchKey: first }));
    for (const s of seats) await ok(s.startsWith('ref') ? on(s).get('/api/referee/context') : on(s).post('/api/score/presence', { stationId: s }));
    await ok(on('desk').post('/api/session/sign-in', { role: 'official', code: CODE }));
    await ok(on('desk').post('/api/head-referee/claim', { fieldId: '1', pin: PIN })).catch(() => undefined);
    const start = await on('desk').post('/api/match/start', { matchKey: first });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    skew += 45_000;
    await be('redScorer', '/s/score/?station=redScorer');
    await says('TELEOP TIPS');
    await b.run(`document.querySelector('.trio .act').click()`);
    await press('FLOWERS');
    await says('TOP NECTAR');
    await b.run(`document.querySelector('.fws .dk').click()`);
    await wait(1200);
    await shot('ftc-flowers');
    await ok(on('desk').post('/api/match/end', { matchKey: first }));
    await press('TELEOP');
    await says('TO CHECK');
    await press('DONE');
    await says('not checked');
    await press('COUNT IS RIGHT');
    await says('Your count is with the head referee');
    expect(core.state().scoring.entries[first]!.redScorer).toMatchObject({ final: true, flat: { 's.red.teleopTips': 1, 'f.flowerElements.0': 1 } });
    await be('ref1', '/s/ref/');
    await says('READY');
    await shot('ftc-referee');
    await press('READY');
    await says('Sent to the head referee');
  }, 90_000);
});
