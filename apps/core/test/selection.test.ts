/** Alliance selection through the API: roll call first, one press at a time, alliances of 4, and who sits out. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bracketView, clockNow, initialState, publicPlayoffs, rollCallView, runView, selectionSettings, selectionView } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { replay, stateDigestInput } from '../src/state/reduce.js';
// @ts-expect-error The screens' model is plain JavaScript; the test reads a real answer of the core with it.
import { boardSides } from '../../../surfaces/shared/board-view.js';
import { findBrowser, startDisplay } from '../../../surfaces/test/browser.js';
import { textProblems } from '../../../surfaces/test/text-fit.js';
import { Device } from './device.js';
import { disk, until, useHeldDisk, within } from './held-disk.js';
import { everyoneHere } from './roll-call.js';

const CODE = 'sel-admin-k7q';
let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'openarena-selection-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

interface Desk {
  core: RunningCore;
  admin: Device;
  desk: Device;
  ref: Device;
  tablets: Map<string, Device>;
  clock: { ms: number };
  seq: number;
}

/** A practice event with every qualification played, so the ranks are there. */
async function open(name: string, program: 'frc' | 'ftc', pack: string, teams: number): Promise<Desk> {
  const clock = { ms: Date.parse('2027-02-06T17:00:00.000Z') };
  const core = await startCore(
    { dataDir: join(root, name, 'data'), settingsDir: join(root, name, 'machine'), lan: false, surfacesDir: fileURLToPath(new URL('../../../surfaces', import.meta.url)), uiDir: null, host: '127.0.0.1', port: 0, eventKey: `sel-${name}`, program: 'ftc', version: 'test' },
    { loopbackIsDesk: false, now: () => new Date(clock.ms) },
  );
  const device = () => new Device(() => `http://127.0.0.1:${core.port}`);
  const admin = device();
  await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE });
  const settings = { eventKey: `sel-${name}`, name: 'Shop scrimmage', shortName: 'Shop scrim', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: program, seasonPackId: pack, eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] };
  await ok(admin, '/api/event/settings', { settings });
  await ok(admin, '/api/wizard/finish');
  await ok(admin, '/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: teams }, (_, i) => `${(program === 'frc' ? 25501 : 99901) + i},Fixture Team ${i + 1}`)].join('\n') });
  const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: 1, minGapMatches: 0, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 200 });
  await ok(admin, '/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true });
  const signIn = async (role: string) => {
    const d = device();
    await ok(d, '/api/session/sign-in', { role, code: CODE });
    return d;
  };
  const tablets = new Map<string, Device>();
  for (const st of core.engine.stations()) tablets.set(st.stationId, await signIn('scorer'));
  const d: Desk = { core, admin, desk: await signIn('desk'), ref: await signIn('official'), tablets, clock, seq: 0 };
  for (const k of core.state().matches.order.slice()) await play(d, k);
  return d;
}

async function ok(d: Device, path: string, body: Record<string, unknown> = {}): Promise<any> {
  const r = await d.post(path, body);
  expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(200);
  return r.body;
}
const no = async (d: Device, path: string, body: Record<string, unknown> = {}): Promise<string> => {
  const r = await d.post(path, body);
  expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBeGreaterThanOrEqual(400);
  return r.body.says as string;
};

async function play(d: Desk, matchKey: string, winner: 'red' | 'blue' = 'red'): Promise<void> {
  await ok(d.desk, '/api/match/load', { matchKey });
  for (const [stationId, t] of d.tablets) await ok(t, '/api/score/presence', { stationId });
  await ok(d.desk, '/api/match/start', { matchKey });
  await ok(d.desk, '/api/match/end', { matchKey });
  d.seq += 1;
  const frc = d.core.engine.pack()!.programId === 'frc';
  const n = (side: string) => (winner === side ? 9 : 2);
  const values: Record<string, Record<string, unknown>> = frc
    ? { red: { 's.red.allianceScore': n('red') }, blue: { 's.blue.allianceScore': n('blue') } }
    : { red: { 's.red.teleopGears': n('red') }, blue: { 's.blue.teleopGears': n('blue') }, field: { 'f.planterOwner.0': 'none', 'f.planterGears.0': 0 } };
  for (const st of d.core.engine.stations()) await ok(d.tablets.get(st.stationId)!, '/api/score/entry', { matchKey, stationId: st.stationId, device: `sel-${st.stationId}`, seq: d.seq, values: values[st.stationId] ?? {}, final: true });
  await ok(d.ref, '/api/review/commit', { matchKey });
  await ok(d.desk, '/api/match/post', { matchKey });
}

const S = '/api/playoffs/selection/';
const count = (s: Parameters<typeof rollCallView>[0], st: string) => rollCallView(s).teams.filter((t) => t.st === st).length;
const rebuilt = (core: RunningCore) => stateDigestInput(replay([...core.log.previous, ...core.log.events, ...core.log.waiting], initialState()));

describe('FRC alliances of 4', () => {
  let d: Desk;
  beforeAll(async () => {
    d = await open('four', 'frc', 'frc-2026-alliance-score', 18);
  }, 120_000);
  afterAll(async () => {
    await d.core.close();
  });
  const slice = () => d.core.state().playoffs;
  const run = () => slice().selection.run!;
  const view = () => runView(slice().selection.seedOrder, run());
  const now = () => clockNow(run().clock, d.clock.ms);
  const seed = (rank: number) => slice().selection.seedOrder[rank - 1]!;
  const invite = async (team: string, action = 'joins') => {
    await ok(d.desk, `${S}invite`, { team, rev: run().rev });
    return ok(d.desk, `${S}step`, { action, rev: run().rev });
  };

  const set = (who: Device, changes: Record<string, unknown>) => who.post('/api/event/rules', { changes: Object.entries(changes).map(([key, value]) => ({ key: `selection.${key}`, value })) });

  it('goes by the event settings: the admin sets the alliances, the desk the pick clock too', async () => {
    expect((await set(d.tablets.get('red')!, { teamsPerAlliance: 4 })).status).toBe(401);
    expect((await set(d.tablets.get('red')!, { pickSec1: 60 })).status).toBe(401);
    expect((await set(d.desk, { teamsPerAlliance: 4 })).status).toBe(401);
    expect((await set(d.desk, { pickSec1: 60, teamsPerAlliance: 4 })).status).toBe(401);
    expect((await set(d.admin, { teamsPerAlliance: 9 })).status).toBe(409);
    expect((await set(d.desk, { pickSec1: 60 })).status).toBe(200);
    expect(selectionSettings(d.core.state(), d.core.engine.pack()!).pickSec[0]).toBe(60);
    expect((await set(d.desk, { pickSec1: 45 })).status).toBe(200);
    expect((await set(d.admin, { teamsPerAlliance: 4, allianceCount: 4 })).status).toBe(200);
    expect(d.core.engine.pack()!.alliances).toMatchObject({ size: 4, playing: 3 });
  });

  it('starts with nobody here, pages who is missing, and takes LEFT only at the second press', async () => {
    const teams = rollCallView(d.core.state()).missing;
    expect(teams).toHaveLength(18);
    expect(await no(d.desk, `${S}start`)).toContain('18 teams have not answered the roll call');
    await ok(d.desk, '/api/playoffs/roll-call', { team: teams[0], state: 'here' });
    await ok(d.desk, '/api/playoffs/roll-call/page');
    expect(publicPlayoffs(d.core.state(), d.core.engine.pack())!.screen!.phase).toBe('rollCall');
    expect(rollCallView(d.core.state()).paged).toHaveLength(17);
    expect(await no(d.desk, '/api/playoffs/roll-call', { team: teams[17], state: 'left' })).toBeTruthy();
    expect(count(d.core.state(), 'left')).toBe(0);
    await ok(d.desk, '/api/playoffs/roll-call', { team: teams[17], state: 'left', confirm: true });
    await everyoneHere(d.desk, () => d.core.state());
    expect([count(d.core.state(), 'here'), count(d.core.state(), 'left'), rollCallView(d.core.state()).missing.length]).toEqual([17, 1, 0]);
    await ok(d.desk, `${S}start`);
    expect(run()).toMatchObject({ size: 4, playing: 3, count: 4, absent: [teams[17]] });
    // While it runs, no way in changes what it started with.
    expect((await set(d.admin, { teamsPerAlliance: 3 })).body.says).toContain('LOCKED SINCE ALLIANCE SELECTION STARTED');
    expect((await d.admin.post('/api/event/settings', { settings: { allianceCount: 2 } })).body.says).toContain('LOCKED SINCE ALLIANCE SELECTION STARTED');
  });

  it('runs the pick clock: start, pause, more time, and a skip only at 0:00', async () => {
    expect(now()).toMatchObject({ mode: 'next', leftMs: 45_000 });
    expect(await no(d.desk, `${S}invite`, { team: seed(5) })).toBeTruthy();
    await ok(d.desk, `${S}clock`, { action: 'start' });
    d.clock.ms += 20_000;
    await ok(d.desk, `${S}clock`, { action: 'pause' });
    d.clock.ms += 60_000;
    expect(now()).toMatchObject({ mode: 'pause', leftMs: 25_000 });
    await ok(d.desk, `${S}clock`, { action: 'more15' });
    await ok(d.desk, `${S}clock`, { action: 'go' });
    d.clock.ms += 10_000;
    expect(now()).toMatchObject({ mode: 'run', leftMs: 30_000 });
    expect(await no(d.desk, `${S}step`, { action: 'skip' })).toBeTruthy();
    d.clock.ms += 31_000;
    expect(now().leftMs).toBe(0);
    await ok(d.desk, `${S}step`, { action: 'skip' });
    expect(view()).toMatchObject({ now: 2, wait: [1] });
  });

  it('is drawn whole on the audience page, with the key of the next captain in its line', { timeout: 60_000 }, async () => {
    const browser = findBrowser();
    if (!browser) return;
    const page = await startDisplay(browser);
    try {
      await page.visit(`http://127.0.0.1:${d.core.port}/s/display/`, { width: 1920, height: 1080 }, "document.querySelector('#selection .key-next')", new Map());
      expect(await page.run("[...document.querySelectorAll('#selection .key')].map((e) => getComputedStyle(e).position)")).not.toContain('absolute');
      expect(await page.run<number>("document.querySelector('#selection .key-next').offsetHeight")).toBeLessThan(60);
      expect(await textProblems(page)).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('undoes a press, and the clock stands where it stood', async () => {
    // A late press for the step before it takes nothing back.
    expect(await no(d.desk, `${S}undo`, { supersedes: 'an-older-step' })).toBe('The other desk was faster. Look at the screen again, then press.');
    await ok(d.desk, `${S}undo`, { rev: run().rev, supersedes: run().steps.at(-1)!.eventId });
    expect(view()).toMatchObject({ now: 1, wait: [] });
    expect(now()).toMatchObject({ mode: 'run', leftMs: 0 });
    await ok(d.desk, `${S}step`, { action: 'skip' });
  });

  it('refuses a second desk that pressed on an older screen', async () => {
    const rev = run().rev;
    await ok(d.desk, `${S}clock`, { action: 'start', rev });
    expect(await no(d.desk, `${S}clock`, { action: 'pause', rev })).toBeTruthy();
    expect(now().mode).toBe('run');
  });

  it('never invites a team again after its no, and the alliance gets its full time back', async () => {
    d.clock.ms += 12_000;
    const team = seed(9);
    await invite(team, 'saysNo');
    expect(now()).toMatchObject({ mode: 'run', leftMs: 45_000 });
    expect(await no(d.desk, `${S}invite`, { team })).toContain('declined');
    d.clock.ms += 5_000;
    await ok(d.desk, `${S}invite`, { team: seed(10) });
    d.clock.ms += 5_000;
    await ok(d.desk, `${S}step`, { action: 'wrongTap' });
    expect(now()).toMatchObject({ mode: 'run', leftMs: 40_000 });
    await invite(seed(10));
  });

  it('asks the skipped alliance again, with no clock, before the next one', async () => {
    expect(view()).toMatchObject({ now: 1, asked: true });
    await ok(d.desk, `${S}clock`, { action: 'start' });
    expect(now().mode).toBe('off');
    expect(await no(d.desk, `${S}invite`, { team: seed(2) })).toContain('already has a partner');
    await invite(seed(11));
    expect(view()).toMatchObject({ now: 3, asked: false });
  });

  it('goes on to four alliances of four, and saves all four of each', async () => {
    for (let i = 0; i < 60 && !view().done; i += 1) {
      const c = now();
      if (c.mode === 'break') await ok(d.desk, `${S}clock`, { action: 'endBreak' });
      else if (c.mode === 'next' || c.mode === 'ask') await ok(d.desk, `${S}clock`, { action: 'start' });
      else await invite(view().best!.team);
    }
    expect(view().done).toBe(true);
    await ok(d.desk, `${S}finish`);
    // REOPEN pressed on two desks: the second press never takes back the last pick too.
    const set = { supersedes: slice().selection.finalEventId };
    await ok(d.desk, `${S}undo`, set);
    expect(await no(d.desk, `${S}undo`, set)).toBe('The other desk was faster. Look at the screen again, then press.');
    expect(view().done).toBe(true);
    await ok(d.desk, `${S}finish`);
    // Selection can still be opened again, so a lineup now could name a team that ends up on another alliance.
    expect(await no(d.desk, '/api/playoffs/lineup', { alliance: 1, teams: selectionView(slice())!.alliances[0]!.members!.slice(0, 3) })).toBe('Publish the bracket first. Then set who plays.');
    expect(slice().lineups).toBeUndefined();
    const alliances = selectionView(slice())!.alliances;
    expect(alliances.map((a) => a.members!.length)).toEqual([4, 4, 4, 4]);
    expect(new Set(alliances.flatMap((a) => a.members)).size).toBe(16);
    await ok(d.desk, '/api/playoffs/bracket/publish');
  });

  it('plays three of the four, as the desk sets, and carries the setting to the next match', async () => {
    const a = selectionView(slice())!.alliances[0]!;
    const [cap, one, two, three] = a.members!;
    const sideOf1 = (k: string) => d.core.state().matches.byKey[k]!.match.sides.find((s) => s.teams.includes(cap!))!.teams;
    expect(sideOf1('sf1m1')).toEqual([one, cap, two]);
    expect(await no(d.desk, '/api/playoffs/lineup', { alliance: 1, teams: [cap, one] })).toBeTruthy();
    expect((await d.tablets.get('red')!.post('/api/playoffs/lineup', { alliance: 1, teams: [cap, one, three] })).status).toBe(403);
    await ok(d.desk, '/api/playoffs/lineup', { alliance: 1, teams: [three, cap, one] });
    expect(sideOf1('sf1m1')).toEqual([three, cap, one]);
    const pub = publicPlayoffs(d.core.state(), d.core.engine.pack())!;
    expect(pub.byMatch.sf1m1!.sitsOut!.red).toEqual([two]);
    expect(pub.selection.alliances[0]!.members).toHaveLength(4);
    await ok(d.desk, '/api/match/load', { matchKey: 'sf1m1' });
    expect(await no(d.desk, '/api/playoffs/lineup', { alliance: 1, teams: [cap, one, two] })).toBeTruthy();
    await ok(d.desk, '/api/match/unload', { matchKey: 'sf1m1', code: CODE });
    await play(d, 'sf1m1');
    await play(d, 'sf2m1');
    const next = Object.entries(slice().bracket.matchSeries).find(([k, s]) => k !== 'sf1m1' && (s.red === 1 || s.blue === 1))![0];
    expect(sideOf1(next)).toEqual([three, cap, one]);
    expect(rebuilt(d.core)).toBe(stateDigestInput(d.core.state()));
  });

  it('gives the card of an alliance to all four of its teams, also to the one that sits out', async () => {
    const PIN = '64813';
    const { starting } = (await d.admin.get('/api/crew')).body;
    await ok(d.admin, '/api/crew/setup', { setup: { ...starting, headReferee: 'desk', fields: starting.fields.map((f: { fieldId: string }) => ({ fieldId: f.fieldId, referees: [], places: [], scorers: [] })) } });
    await ok(d.admin, '/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE });
    const [matchKey, s] = Object.entries(slice().bracket.matchSeries).find(([k, x]) => (x.red === 1 || x.blue === 1) && d.core.state().matches.byKey[k]!.state === 'scheduled')!;
    const side = s.red === 1 ? 'red' : 'blue';
    const { members } = selectionView(slice())!.alliances[0]!;
    await ok(d.desk, '/api/match/load', { matchKey });
    const crew = async () => (await d.desk.get(`/api/match/console?match=${matchKey}`)).body.crew;
    const print = async () => (await d.desk.get(`/api/review?match=${matchKey}`)).body.crew.submit.fingerprint;
    const mine = (await crew()).match.sides.find((x: { id: string }) => x.id === side);
    expect([mine.teams.length, mine.sitsOut]).toEqual([3, members!.filter((t) => !mine.teams.includes(t))]);
    await ok(d.desk, '/api/match/start', { matchKey });
    await ok(d.desk, '/api/card/give', { cardId: 'c-fixture01', version: 1, matchKey, side, team: null, card: 'yellow', rule: 'Fixture words', matchClock: 20, pin: PIN });
    await ok(d.desk, '/api/match/end', { matchKey });
    d.clock.ms += 4_000;
    await ok(d.desk, '/api/review/adjust', { matchKey, values: { 's.red.allianceScore': 7, 's.blue.allianceScore': 5 }, reason: 'Paper', pin: PIN });
    await ok(d.desk, '/api/review/announced', { matchKey, fingerprint: await print() });
    await ok(d.desk, '/api/review/post', { matchKey, fingerprint: await print(), allSeen: true });
    const issued = d.core.log.events.filter((x) => x.type === 'card.issued').map((x) => x.data as { team: string; card: string; alliance: number });
    expect(issued.map((x) => x.team).sort()).toEqual([...members!].sort());
    expect(new Set(issued.map((x) => `${x.card} ${x.alliance}`))).toEqual(new Set(['yellow 1']));
    expect(rebuilt(d.core)).toBe(stateDigestInput(d.core.state()));
  });

  it('sends the screens a yellow and a red card, the card points, and who sits out, and the audience page shows them', { timeout: 60_000 }, async () => {
    const PIN = '64813';
    const [matchKey, s] = Object.entries(slice().bracket.matchSeries).find(([k, x]) => x.red !== null && x.blue !== null && d.core.state().matches.byKey[k]!.state === 'scheduled')!;
    const pub = async () => (await new Device(() => `http://127.0.0.1:${d.core.port}`).get('/api/public-state')).body;
    const labels = [{ id: 'red', label: 'Red Alliance' }, { id: 'blue', label: 'Blue Alliance' }];
    const board = (state: any, given: any = null): any[] => boardSides(state, state.matches.byKey[matchKey], labels, null, given);
    const members = (n: number) => selectionView(slice())!.alliances.find((a) => a.alliance === n)!.members!;
    const teamsOf = (state: any, i: number): string[] => state.matches.byKey[matchKey].match.sides[i].teams;
    /** The team of each alliance that is not in the match. */
    const out = (state: any) => [s.red!, s.blue!].map((n, i) => members(n).filter((t) => !teamsOf(state, i).includes(t)));

    await ok(d.desk, '/api/match/load', { matchKey });
    let state = await pub();
    expect([teamsOf(state, 0).length, teamsOf(state, 1).length]).toEqual([3, 3]);
    expect(out(state).map((o) => o.length)).toEqual([1, 1]);
    expect(state.playoffs.byMatch[matchKey]).toMatchObject({ red: s.red, blue: s.blue, sitsOut: { red: out(state)[0], blue: out(state)[1] } });
    // The yellow of alliance 1 from its last match is on the board before this one starts.
    expect(state.cards.alliances).toEqual({ 1: 'yellow' });
    // Who sits out is not on it: the lineup is secret until the match starts. All four stand there, captain first.
    expect(board(state).map((x) => [x.alliance, x.card, x.out, x.teams.map((t: any) => t.number)])).toEqual([s.red!, s.blue!].map((n) => [n, n === 1 ? 'yellow' : null, '', members(n)]));

    await ok(d.desk, '/api/match/start', { matchKey });
    state = await pub();
    expect(board(state).map((x) => x.out)).toEqual(out(state).map((o) => o[0]));
    const clean = s.red === 1 ? 'blue' : 'red';
    const other = clean === 'red' ? 'blue' : 'red';
    const give = (n: number, side: string, card: string) => ok(d.desk, '/api/card/give', { cardId: `c-fixture1${n}`, version: 1, matchKey, side, team: null, card, rule: 'Fixture words', matchClock: 20, pin: PIN });
    await give(1, clean, 'yellow');
    await give(2, other, 'red');
    await ok(d.desk, '/api/match/end', { matchKey });
    d.clock.ms += 4_000;
    await ok(d.desk, '/api/review/adjust', { matchKey, values: { 's.red.allianceScore': 7, 's.blue.allianceScore': 5 }, reason: 'Paper', pin: PIN });
    const print = async () => (await d.desk.get(`/api/review?match=${matchKey}`)).body.crew.submit.fingerprint;
    await ok(d.desk, '/api/review/announced', { matchKey, fingerprint: await print() });
    // Nothing of an open review is public.
    expect((await pub()).results[matchKey]).toBeUndefined();
    await ok(d.desk, '/api/review/post', { matchKey, fingerprint: await print(), allSeen: true });

    state = await pub();
    const result = state.results[matchKey];
    expect(result.cards).toHaveLength(2);
    expect(result.cards).toEqual(expect.arrayContaining([expect.objectContaining({ side: clean, team: null, card: 'yellow' }), expect.objectContaining({ side: other, team: null, card: 'red' })]));
    expect(result.sides.find((x: any) => x.id === other).score).toBe(0);
    // The alliance with the red card has 0 in every part too; the other one keeps its points.
    for (const side of result.sides) expect(side.cardPoints, side.id).toEqual(side.id === other ? side.cardPoints.map(() => 0) : expect.arrayContaining([side.id === 'red' ? 7 : 5]));
    expect(board(state, result.cards).map((x) => [x.id, x.card, x.out])).toEqual(['red', 'blue'].map((id, i) => [id, id === clean ? 'yellow' : 'red', out(state)[i]![0]]));
    // Both carry a yellow now.
    expect(state.cards.alliances).toMatchObject({ [s.red!]: 'yellow', [s.blue!]: 'yellow' });

    const browser = findBrowser();
    if (!browser) return;
    const page = await startDisplay(browser);
    try {
      await page.visit(`http://127.0.0.1:${d.core.port}/s/display/`, { width: 1920, height: 1080 }, "document.querySelector('#result-view[data-active]')", new Map());
      if (process.env.OPENARENA_SHOTS) writeFileSync(join(process.env.OPENARENA_SHOTS, 'core-cards.png'), await page.screenshot());
      const words = await page.run<string>("document.querySelector('#result-view').innerText.replace(/\\s+/g, ' ')");
      for (const team of out(state).flat()) expect(words).toContain(team);
      expect(words).toContain(`ALLIANCE ${s.red}`);
      // The cards of the match in words, and nowhere the score the alliance with the red card had.
      expect(words).toContain('RED CARD');
      expect(words).toContain('YELLOW CARD');
      const shown = await page.run<{ score: string; parts: string[] }>(`(() => { const q = (s) => [...document.querySelectorAll(s)].filter((e) => e.checkVisibility()); return { score: q('#result-view .rb[data-side="${other}"] .pts')[0].textContent, parts: q('#result-view .why [data-side="${other}"]').map((e) => e.textContent.trim()) }; })()`);
      expect(shown.score).toBe('0');
      // This season has one part, the whole score, so no card says it again.
      expect(shown.parts).toEqual([]);
    } finally {
      await page.close();
    }
  });
});

describe('a pick on a disk that refuses, hangs, or loses its power', () => {
  let d: Desk;
  let undo: () => void;
  beforeAll(async () => {
    undo = useHeldDisk();
    d = await open('saves', 'ftc', 'demo-fictional-ftc', 8);
    await ok(d.admin, '/api/event/rules', { changes: [{ key: 'selection.allianceCount', value: 3 }] });
    await everyoneHere(d.desk, () => d.core.state());
    await ok(d.desk, `${S}start`);
  }, 120_000);
  afterAll(async () => {
    disk.reset();
    await d.core.close();
    undo();
  });
  const run = () => d.core.state().playoffs.selection.run!;
  const seed = (rank: number) => d.core.state().playoffs.selection.seedOrder[rank - 1]!;
  /** What a page that opens now shows of the first alliance. */
  const shown = async () => JSON.stringify((await d.desk.get('/api/public-state')).body.playoffs);

  it('is not there after a refusal, and takes the same press again', async () => {
    await ok(d.desk, `${S}invite`, { team: seed(5), rev: run().rev });
    const was = [run().rev, await shown()];
    const joins = { action: 'joins', rev: run().rev };
    disk.refuse = () => true;
    expect((await d.desk.post(`${S}step`, joins)).status).toBe(500);
    disk.reset();
    expect([run().rev, await shown()]).toEqual(was);
    await ok(d.desk, `${S}step`, joins);
    expect(run().steps).toHaveLength(1);
  });

  it('shows on the screens once it is saved, and counts once when it is pressed twice', async () => {
    await ok(d.desk, `${S}invite`, { team: seed(6), rev: run().rev });
    const was = await shown();
    const joins = { action: 'joins', rev: run().rev };
    disk.hold = true;
    const first = d.desk.post(`${S}step`, joins);
    await until(() => run().steps.length === 2);
    const second = d.desk.post(`${S}step`, joins);
    expect(await within(Promise.race([first, second]), 1000)).toBe('pending');
    expect(await shown()).toBe(was);
    disk.release();
    expect([(await first).status, (await second).status]).toEqual([200, 409]);
    expect(run().steps).toHaveLength(2);
    expect(await shown()).not.toBe(was);
  });

  it('goes on after a power cut between the pick and the list of the alliances', async () => {
    await ok(d.desk, `${S}invite`, { team: seed(7), rev: run().rev });
    await ok(d.desk, `${S}step`, { action: 'joins', rev: run().rev });
    const { port } = d.core;
    const log = join(root, 'saves', 'data', 'logs', `${encodeURIComponent('openarena:sel-saves')}.ndjson`);
    const lines = readFileSync(log, 'utf8').split('\n');
    const pick = lines.map((l) => l.includes('"type":"alliances.selection.step"')).lastIndexOf(true);
    await d.core.close();
    writeFileSync(log, `${lines.slice(0, pick + 1).join('\n')}\n`);
    rmSync(join(root, 'saves', 'data', 'snapshots'), { recursive: true, force: true });
    d.core = await startCore({ dataDir: join(root, 'saves', 'data'), settingsDir: join(root, 'saves', 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port, eventKey: 'sel-saves', program: 'ftc', version: 'test' }, { loopbackIsDesk: false, now: () => new Date(d.clock.ms) });
    expect(run().steps).toHaveLength(3);
    await ok(d.desk, `${S}finish`);
    expect(selectionView(d.core.state().playoffs)!.alliances.map((a) => a.members)).toEqual([[seed(1), seed(5)], [seed(2), seed(6)], [seed(3), seed(7)]]);
    expect(rebuilt(d.core)).toBe(stateDigestInput(d.core.state()));
  });
});

describe('an emergency and the selection clock (G-26)', () => {
  let d: Desk;
  beforeAll(async () => {
    d = await open('siren', 'frc', 'frc-2026-alliance-score', 18);
    await everyoneHere(d.desk, () => d.core.state());
  }, 120_000);
  afterAll(async () => {
    await d.core.close();
  });
  const run = () => d.core.state().playoffs.selection.run!;
  const now = () => clockNow(run().clock, d.clock.ms);
  const emergency = async () => {
    await ok(d.desk, '/api/emergency/raise', { kind: 'hold', confirm: true });
    d.clock.ms += 10 * 60_000;
  };
  const clear = () => ok(d.desk, '/api/emergency/clear', { confirm: true, id: d.core.state().alerts.emergency?.eventId });

  it('stops the break before selection', async () => {
    await ok(d.desk, '/api/playoffs/roll-call/clock', { action: 'start' });
    d.clock.ms += 60_000;
    await emergency();
    const clock = d.core.state().playoffs.rollCall!.clock!;
    expect(clock).toMatchObject({ mode: 'hold', leftMs: clock.ofMs - 60_000 });
    await clear();
  });

  it('stops a NEXT that starts by itself, and a running pick, also through a restart', async () => {
    await ok(d.desk, '/api/event/rules', { changes: [{ key: 'selection.autoSec', value: 10 }] });
    // Started under the banner, it waits for a person.
    await emergency();
    await ok(d.desk, `${S}start`);
    expect(now()).toMatchObject({ mode: 'next', leftMs: 45_000, startsInMs: null });
    await clear();
    await ok(d.desk, `${S}restart`);
    await ok(d.desk, `${S}start`);
    expect(now()).toMatchObject({ mode: 'next', startsInMs: 10_000 });
    await emergency();
    expect(now()).toMatchObject({ mode: 'next', leftMs: 45_000, startsInMs: null });
    await clear();

    await ok(d.desk, `${S}clock`, { action: 'start', rev: run().rev });
    d.clock.ms += 15_000;
    await emergency();
    expect(now()).toMatchObject({ mode: 'pause', leftMs: 30_000 });
    const { port } = d.core;
    await d.core.close();
    d.core = await startCore({ dataDir: join(root, 'siren', 'data'), settingsDir: join(root, 'siren', 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port, eventKey: 'sel-siren', program: 'ftc', version: 'test' }, { loopbackIsDesk: false, now: () => new Date(d.clock.ms) });
    expect(d.core.state().alerts.emergency).not.toBeNull();
    expect(now()).toMatchObject({ mode: 'pause', leftMs: 30_000 });
    expect(rebuilt(d.core)).toBe(stateDigestInput(d.core.state()));
    await clear();
  });

  // The alliance has 30 s left, asks a team, and the banner goes up 5 s later for 10 minutes.
  const press = (action: string) => ok(d.desk, `${S}step`, { action, rev: run().rev });
  const undo = async () => {
    await ok(d.desk, `${S}undo`, { rev: run().rev });
    expect(now()).toMatchObject({ mode: 'pause', leftMs: 30_000 });
  };
  const ask = async () => {
    await ok(d.desk, `${S}clock`, { action: 'go', rev: run().rev });
    const { seedOrder } = d.core.state().playoffs.selection;
    await ok(d.desk, `${S}invite`, { team: seedOrder.at(-1), rev: run().rev });
    d.clock.ms += 5000;
    await emergency();
  };
  const aMinuteLater = () => {
    d.clock.ms += 60_000;
    return now();
  };

  it.each([true, false])('stands still while an invited team has not answered (answered under the banner: %s)', async (under) => {
    const raised = async () => {
      await ask();
      if (!under) await clear();
    };
    await raised();
    await press('wrongTap');
    expect(aMinuteLater()).toMatchObject({ mode: 'pause', leftMs: 30_000 });
    if (under) await clear();

    await raised();
    await press('joins');
    if (under) expect(aMinuteLater()).toMatchObject({ mode: 'next', leftMs: 45_000, startsInMs: null });
    else expect(now()).toMatchObject({ mode: 'next', startsInMs: 10_000 });
    await undo();
    if (under) await clear();

    await raised();
    await press('saysNo');
    // A no gives a full clock. Without a banner it runs at once.
    expect(under ? aMinuteLater() : now()).toMatchObject({ mode: under ? 'pause' : 'run', leftMs: 45_000 });
    await undo();
    if (under) await clear();

    await raised();
    await press('doesNotCount');
    expect(aMinuteLater()).toMatchObject({ mode: 'pause', leftMs: 25_000 });
    if (under) await clear();
    // Back to 30 s for the second round.
    await ok(d.desk, `${S}clock`, { action: 'more15', rev: run().rev });
    await ok(d.desk, `${S}clock`, { action: 'go', rev: run().rev });
    d.clock.ms += 10_000;
    await ok(d.desk, `${S}clock`, { action: 'pause', rev: run().rev });
    expect(rebuilt(d.core)).toBe(stateDigestInput(d.core.state()));
  });

  it('keeps the break on hold after UNDO, and the next alliance waiting after END BREAK', async () => {
    await ok(d.desk, '/api/event/rules', { changes: [{ key: 'selection.breakSec', value: 120 }] });
    const teams = [...d.core.state().playoffs.selection.seedOrder].reverse();
    for (let i = 0; now().mode !== 'break'; i += 1) {
      await ok(d.desk, `${S}clock`, { action: now().mode === 'next' ? 'start' : 'go', rev: run().rev });
      await ok(d.desk, `${S}invite`, { team: teams[i], rev: run().rev });
      await press('joins');
    }
    const left = teams.find((t) => !selectionView(d.core.state().playoffs)!.alliances.some((a) => a.members!.includes(t)))!;
    await ok(d.desk, `${S}taking-part`, { team: left, takingPart: false, confirm: true });
    await emergency();
    await ok(d.desk, `${S}undo`, { rev: run().rev });
    expect(aMinuteLater()).toMatchObject({ mode: 'hold', leftMs: 120_000 });
    await ok(d.desk, `${S}clock`, { action: 'endBreak', rev: run().rev });
    // The second round gives 90 s.
    expect(aMinuteLater()).toMatchObject({ mode: 'next', leftMs: 90_000, startsInMs: null });
    await clear();
  });
});

describe('FTC with three alliances', () => {
  it('has no clock, takes every pick back in one press, and plays a bracket with a bye', async () => {
    const d = await open('three', 'ftc', 'demo-fictional-ftc', 8);
    try {
      const slice = () => d.core.state().playoffs;
      await ok(d.admin, '/api/event/rules', { changes: [{ key: 'selection.allianceCount', value: 3 }] });
      await everyoneHere(d.desk, () => d.core.state());
      expect(await no(d.desk, `${S}start`, { allianceCount: 2 })).toBe('This event is set to 3 alliances. Change it on the Event page.');
      await everyoneHere(d.desk, () => d.core.state());
      await ok(d.desk, `${S}start`);
      const seeds = slice().selection.seedOrder;
      expect(slice().selection.run).toMatchObject({ size: 2, count: 3, clock: { mode: 'off' } });
      await ok(d.desk, `${S}invite`, { team: seeds[7] });
      await ok(d.desk, `${S}step`, { action: 'notHere' });
      await ok(d.desk, `${S}restart`);
      expect(slice().selection.status).toBe('none');
      // The team that was not here is asked again; the others keep their answer.
      expect(rollCallView(d.core.state()).missing).toEqual([seeds[7]]);
      await ok(d.desk, '/api/playoffs/roll-call', { team: seeds[7], state: 'here' });
      await ok(d.desk, `${S}start`);
      for (let i = 0; i < 3; i += 1) {
        await ok(d.desk, `${S}invite`, { team: seeds[5 + i] });
        await ok(d.desk, `${S}step`, { action: 'joins' });
      }
      await ok(d.desk, `${S}finish`);
      await ok(d.desk, '/api/playoffs/bracket/publish');
      for (let i = 0; i < 12 && bracketView(d.core.state())!.champion === null; i += 1) {
        const key = d.core.state().matches.order.find((k) => k in slice().bracket.matchSeries && d.core.state().matches.byKey[k]!.state === 'scheduled')!;
        const s = slice().bracket.matchSeries[key]!;
        d.clock.ms += 20 * 60_000;
        await play(d, key, s.red < s.blue ? 'red' : 'blue');
      }
      expect(bracketView(d.core.state())).toMatchObject({ champion: 1, finalist: 2 });
      // The awards come after the final, so an update waits until the day is over.
      expect(d.core.updateHold().event).toBe('inProgress');
      d.clock.ms = Date.parse('2027-02-07T09:00:00.000Z');
      expect(d.core.updateHold()).toMatchObject({ event: 'finished', waits: null });
      expect(rebuilt(d.core)).toBe(stateDigestInput(d.core.state()));
    } finally {
      await d.core.close();
    }
  }, 120_000);
});

describe('FRC with more alliances than full ones', () => {
  let d: Desk;
  const slice = () => d.core.state().playoffs;
  const screen = () => publicPlayoffs(d.core.state(), d.core.engine.pack())!.screen!;
  const rules = (changes: Record<string, unknown>, more = {}) => ok(d.admin, '/api/event/rules', { changes: Object.entries(changes).map(([key, value]) => ({ key, value })), ...more });
  const startOf = (k: string) => Date.parse(d.core.state().matches.byKey[k]!.match.scheduledStart);
  beforeAll(async () => {
    d = await open('short', 'frc', 'frc-2026-alliance-score', 12);
  }, 120_000);
  afterAll(async () => {
    await d.core.close();
  });

  it('marks a team as LEFT only at the second press, on the older route too', async () => {
    const team = rollCallView(d.core.state()).missing[11]!;
    expect(await no(d.desk, `${S}taking-part`, { team, takingPart: false })).toBeTruthy();
    expect(count(d.core.state(), 'left')).toBe(0);
    await ok(d.desk, `${S}taking-part`, { team, takingPart: false, confirm: true });
    expect(count(d.core.state(), 'left')).toBe(1);
    await ok(d.desk, `${S}taking-part`, { team, takingPart: true });
  });

  it('starts with the number that the settings and the audience screen show, or says why not', async () => {
    await rules({ 'selection.teamsPerAlliance': 4, 'selection.allianceCount': 4, 'selection.clock': 'off', 'selection.breakSec': 0 });
    await ok(d.desk, '/api/playoffs/roll-call/clock', { action: 'start' });
    const all = rollCallView(d.core.state()).missing;
    for (const team of all.slice(3)) await ok(d.desk, '/api/playoffs/roll-call', { team, state: 'left', confirm: true });
    await everyoneHere(d.desk, () => d.core.state());
    // Three teams are not enough for four captains, and another number never starts instead.
    expect(await no(d.desk, `${S}start`)).toBe('3 teams is too few for 4 alliances. Choose another number of alliances on the Event page.');
    for (const team of all.slice(3)) await ok(d.desk, '/api/playoffs/roll-call', { team, state: 'here' });
    expect(screen().alliances).toHaveLength(4);
    expect((await ok(d.desk, `${S}start`)).says).toBe('Alliance selection started with 4 alliances.');
    expect(screen().alliances).toHaveLength(4);
  });

  it('plays with short alliances', async () => {
    const view = () => runView(slice().selection.seedOrder, slice().selection.run!);
    for (let i = 0; i < 30 && !view().done; i += 1) {
      const v = view();
      if (v.none) await ok(d.desk, `${S}step`, { action: 'noTeam' });
      else {
        await ok(d.desk, `${S}invite`, { team: v.best!.team });
        await ok(d.desk, `${S}step`, { action: 'joins' });
      }
    }
    expect(view().alliances.map((a) => a.length)).toEqual([3, 3, 3, 3]);
    await ok(d.desk, `${S}finish`);
    await ok(d.desk, '/api/playoffs/bracket/publish');
    await play(d, 'sf1m1');
    d.clock.ms += 5 * 60_000;
    await play(d, 'sf2m1');
  });

  it('moves the next match with its break and the rest, later and earlier, and the log gives the same times', async () => {
    const official = startOf('sf3m1');
    await rules({ 'playoffs.break.double-4.M3': 40 });
    expect(startOf('sf3m1') - official).toBe(25 * 60_000);
    await rules({ 'playoffs.break.double-4.M3': 15 });
    expect(startOf('sf3m1')).toBe(official);
    await rules({ 'playoffs.break.double-4.M3': 0, 'playoffs.restMin': 0 }, { reason: 'Running late', adminCode: CODE });
    expect(startOf('sf3m1')).toBeLessThan(official);
    expect(startOf('sf3m1')).toBeGreaterThanOrEqual(d.clock.ms + d.core.engine.pack()!.fieldResetSec * 1000);
    expect(rebuilt(d.core)).toBe(stateDigestInput(d.core.state()));
  });
});
