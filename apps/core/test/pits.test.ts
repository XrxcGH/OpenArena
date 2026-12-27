import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { canonicalize } from '@openarena/event-log';
import { addPitLabels, initialState } from '@openarena/domain';
import { backupFolderName, restoreFromBackup } from '../src/allinone/backup.js';
import { startCore, type RunningCore } from '../src/core.js';
import { matchRoute } from '../src/routes.js';
import { replay } from '../src/state/reduce.js';
import { Device } from './device.js';

const CODE = 'gw-admin-71x';
const TEAMS = Array.from({ length: 8 }, (_, i) => String(99901 + i));
const csvOf = (teams: string[]) => ['number,displayName', ...teams.map((t) => `${t},Fixture Team ${t.slice(-1)}`)].join('\n');
const SETTINGS = {
  eventKey: 'shop-scrimmage', name: 'Shop scrimmage', shortName: 'Shop scrim', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles',
  programId: 'ftc', seasonPackId: 'demo-fictional-ftc', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false,
  hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }],
};
/** 9 team pits: D3 is kept for the pit desk. */
const AREAS = [{ areaId: 'gym', name: 'East Gym', rows: 2, columns: 5, labels: { style: 'letters', startRow: 'D', startNumber: 1 }, cells: [{ row: 1, column: 3, use: 'reserved', label: 'Pit desk' }] }];
/** Any trace of the layout, a lock, a reason, or the seed. */
const PIT_DATA = /East Gym|Pit desk|pit-seed|powerOrAccess|desk\.pits|"pits"|"pit"|"locked"/;

let root: string;
let core: RunningCore;
let admin: Device;
const base = () => `http://127.0.0.1:${core.port}`;
const boot = (name: string, eventKey = 'shop-scrimmage') =>
  startCore({ dataDir: join(root, name, 'data'), settingsDir: join(root, name, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey, program: 'ftc', version: 'test' }, { loopbackIsDesk: false });

/** Everything someone who is not signed in can read. */
async function publicTexts(): Promise<string> {
  const viewer = new Device(base);
  return (await Promise.all(['/api/public-state', '/api/feed?afterSeq=0', '/api/public-season', '/api/health'].map(async (p) => (await viewer.get(p)).text))).join('\n');
}
/** A live link that resumes from `afterSeq`, and what it was sent. */
async function link(afterSeq: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${core.port}/ws?surface=pit`);
  const got: string[] = [];
  ws.on('message', (m) => got.push(String(m)));
  await new Promise((r) => ws.once('open', r));
  ws.send(JSON.stringify({ t: 'resume', stream: core.log.stream, afterSeq }));
  await vi.waitFor(() => expect(got.some((m) => m.startsWith('{"t":"events"'))).toBe(true));
  return { ws, got, reloads: () => got.filter((m) => m.includes('"t":"reload"')).length };
}
const post = (action: string, body: object = {}) => admin.post(`/api/pits/${action}`, body);
const pitOf = (team: string) => core.state().pits.placements.find((p) => p.team === team);
const setPitList = async (pitList: boolean) => expect((await admin.post('/api/event/settings', { settings: { pitList } })).status).toBe(200);

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'openarena-pits-'));
  core = await boot('one');
  admin = new Device(base);
  expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
  expect((await admin.post('/api/event/settings', { settings: SETTINGS })).status).toBe(200);
  expect((await admin.post('/api/wizard/finish')).status).toBe(200);
  expect((await admin.post('/api/teams/import', { csv: csvOf(TEAMS) })).body.imported).toBe(8);
}, 60_000);
afterAll(async () => {
  await core.close();
  rmSync(root, { recursive: true, force: true });
});

describe('pit routes', () => {
  it('take the same rights as the team list: the admin, on this computer', async () => {
    const desk = new Device(base);
    expect((await desk.post('/api/pits/layout', { areas: AREAS })).status).toBe(401);
    expect((await desk.get('/api/pits')).status).toBe(401);
    await desk.post('/api/session/sign-in', { role: 'desk', code: CODE });
    const r = await desk.post('/api/pits/layout', { areas: AREAS });
    expect(r).toMatchObject({ status: 403, body: { signIn: 'admin' } });
    expect((await desk.get('/api/pits')).status).toBe(200);
    for (const a of ['layout', 'shuffle', 'place', 'swap', 'remove', 'lock']) expect(matchRoute('POST', `/api/pits/${a}`)).toMatchObject({ role: 'admin', loopbackOnly: true });
    expect(matchRoute('GET', '/api/pits')).toMatchObject({ loopbackOnly: true });
  });

  it('make a layout, lock teams by hand, and place the rest at random', async () => {
    expect((await post('shuffle')).body.says).toBe('Make a pit layout first.');
    const made = await post('layout', { areas: AREAS });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body.pits.counts).toEqual({ teams: 8, pits: 9, taken: 0, free: 9, missing: 0 });
    expect((await post('place', { team: '99901', pit: 'D1', reason: 'powerOrAccess' })).status).toBe(200);
    const r = await post('shuffle', { seed: 'pit-seed-1' });
    expect(r.body.pits.counts).toMatchObject({ taken: 8, free: 1 });
    expect(r.body.pits.unplaced).toEqual([]);
    const first = canonicalize(core.state().pits);
    expect((await post('shuffle', {})).status).toBe(200);
    expect(core.state().pits.seed).not.toBe('pit-seed-1');
    expect(pitOf('99901')).toMatchObject({ row: 1, column: 1, locked: true, reason: 'powerOrAccess' });
    await post('shuffle', { seed: 'pit-seed-1' });
    expect(canonicalize(core.state().pits)).toBe(first);
  });

  it('log every change as private, with who made it', async () => {
    const ev = core.log.events.filter((e) => e.type === 'desk.pits.set');
    expect(ev.map((e) => e.data.action)).toEqual(['layout', 'place', 'shuffle', 'shuffle', 'shuffle']);
    for (const e of ev) expect(e).toMatchObject({ visibility: 'private', by: 'admin', data: { byRole: 'admin' } });
    const refused = await post('place', { team: '99902', pit: 'D1' });
    expect(refused).toMatchObject({ status: 409, body: { ok: false } });
    expect(core.log.events.filter((e) => e.type === 'desk.pits.set')).toHaveLength(5);
  });

  it('ask before a change takes a pit from a team', async () => {
    const small = [{ ...AREAS[0], rows: 1, cells: [] }];
    const r = await post('layout', { areas: small });
    expect(r).toMatchObject({ status: 409, body: { code: 'confirm' } });
    expect(r.body.problems.length).toBeGreaterThan(0);
    expect(core.state().pits.areas[0]!.rows).toBe(2);
    // One go: the new layout and the draw. Too few pits, so nothing changes.
    const short = await post('layout', { areas: small, randomize: true });
    expect(short.body.says).toContain('3 pits are missing');
    expect(core.state().pits.areas[0]!.rows).toBe(2);
    expect((await post('layout', { areas: AREAS, randomize: true, seed: 'pit-seed-2' })).status).toBe(200);
    expect(core.state().pits).toMatchObject({ seed: 'pit-seed-2' });
  });
});

describe('pits that came with the team list', () => {
  it('stay when the first layout is saved, and each one that does not fit is named before', async () => {
    const one = core;
    const was = admin;
    core = await boot('typed');
    admin = new Device(base);
    try {
      expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
      expect((await admin.post('/api/event/settings', { settings: SETTINGS })).status).toBe(200);
      expect((await admin.post('/api/wizard/finish')).status).toBe(200);
      const rows = (list: string[][]) => ['number,displayName,pitLocation', ...list.map(([t, pit]) => `${t},Fixture Team ${t!.slice(-1)},${pit}`)].join('\n');
      expect((await admin.post('/api/teams/import', { csv: rows([['99901', 'd1'], ['99902', 'E 5'], ['99903', 'D3'], ['99904', 'Row 1 spot 1'], ['99905', 'D1'], ['99906', '']]) })).body.imported).toBe(6);

      const asked = await post('layout', { areas: AREAS });
      expect(asked).toMatchObject({ status: 409, body: { code: 'confirm' } });
      expect(asked.body.problems).toEqual([
        'Team 99903 would not get pit D3, because it is not a team pit in the layout.',
        'Team 99904 would not get pit Row 1 spot 1, because the layout has no such pit.',
        'Team 99905 would not get pit D1, because team 99901 has it.',
      ]);
      expect(core.state().pits.areas).toEqual([]);
      const made = await post('layout', { areas: AREAS, allowLosing: true });
      expect(made.body.says).toContain('2 teams have the pit from the team list. These teams did not get the pit from the team list: 99903, 99904, 99905.');
      expect(pitOf('99901')).toMatchObject({ row: 1, column: 1, locked: true });
      expect(pitOf('99902')).toMatchObject({ row: 2, column: 5, locked: true });
      expect((await admin.get('/api/export/teams.csv')).text).toMatch(/99901,.*,D1\r?\n/);

      // A team taken out of its pit stays out when the layout changes later.
      await post('remove', { team: '99902' });
      expect((await post('layout', { areas: [{ ...AREAS[0], rows: 3 }] })).status).toBe(200);
      expect(pitOf('99902')).toBeUndefined();

      // An import into a layout places its teams too, and moves no one.
      const more = await admin.post('/api/teams/import', { csv: rows([['99901', 'E1'], ['99906', 'E2'], ['99907', 'Z9']]) });
      expect(more.body.says).toBe('1 team has the pit from the team list. These teams did not get the pit from the team list: 99901, 99907. Place them on Pits.');
      expect(pitOf('99906')).toMatchObject({ row: 2, column: 2 });
      expect(pitOf('99901')).toMatchObject({ row: 1, column: 1 });
      expect(canonicalize(replay(core.log.events, initialState()).pits)).toBe(canonicalize(core.state().pits));
    } finally {
      await core.close();
      core = one;
      admin = was;
    }
  });
});

describe('changes the host did not mean', () => {
  it('refuses an empty or malformed pit, and never draws one for it', async () => {
    const before = canonicalize(core.state().pits);
    for (const pit of ['', ' ', null, { a: 1 }, false]) {
      const r = await post('place', { team: '99901', pit, move: true });
      expect(r, JSON.stringify(pit)).toMatchObject({ status: 422, body: { says: 'Choose a pit, or leave the pit out to get a random free one.' } });
    }
    expect(canonicalize(core.state().pits)).toBe(before);
  });

  it('asks before a team list change frees a locked pit, and says which pits it freed', async () => {
    const before = core.state().pits.placements;
    const locked = pitOf('99901')!;
    const short = { csv: csvOf(TEAMS.slice(1, 7)), replace: true };
    const teams = TEAMS.slice(1, 7).map((number) => ({ number, displayName: 'Fixture Team', shortName: 'Fixture' }));
    for (const [path, body] of [['/api/teams/import', short], ['/api/teams/save', { teams }]] as const) {
      const r = await admin.post(path, body);
      expect(r, path).toMatchObject({ status: 409, body: { code: 'confirm', problems: ['Team 99901 would lose pit D1.'] } });
    }
    // The Teams page asks about every pit, for an import too, and hears first about a list the core cannot take.
    const all = await admin.post('/api/teams/save', { teams, askPits: true });
    expect(all).toMatchObject({ status: 409, body: { code: 'confirm', says: expect.stringContaining('the pit of 2 teams') } });
    expect(all.body.problems).toHaveLength(2);
    expect((await admin.post('/api/teams/import', { ...short, askPits: true })).body.problems).toEqual(all.body.problems);
    const bad = await admin.post('/api/teams/save', { teams: [...teams, { number: 'x', displayName: 'Typo' }], askPits: true });
    expect(bad.status).toBe(400);
    expect(bad.body).not.toHaveProperty('code');
    expect(core.state().pits.placements).toEqual(before);
    expect(core.state().teams.order).toEqual(TEAMS);
    const r = await admin.post('/api/teams/import', { ...short, allowLosing: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.says).toMatch(/^These teams lost their pits: 99901 \(D1\), 99908 \([DE]\d\)\.$/);
    expect(r.body.pitsFreed[0]).toEqual({ team: '99901', area: 'East Gym', pit: 'D1', locked: true, reason: locked.reason });
    expect(core.state().pits.placements).toHaveLength(6);
    const rows = (await admin.get('/api/export/teams.csv')).text.trim().split(/\r?\n/).slice(1).map((l) => l.split(','));
    const placed = new Map(addPitLabels(core.state().pits).map((p) => [p.team, p.pit]));
    expect(rows).toHaveLength(6);
    for (const row of rows) expect(row.at(-1), row[0]).toBe(placed.get(row[0]!));
    // A list that frees no pit says nothing about pits.
    const back = await admin.post('/api/teams/import', { csv: csvOf(TEAMS) });
    expect(back.body).not.toHaveProperty('pitsFreed');
    expect((await post('place', { team: '99901', pit: 'D1', reason: 'powerOrAccess' })).status).toBe(200);
    expect((await post('shuffle', { unplacedOnly: true })).body.pits.counts.taken).toBe(8);
  });

  it('keeps locks, reasons, and the seed out of the full state, which needs no sign-in on this computer', async () => {
    const r = await new Device(base).get('/api/state');
    expect(r.status).toBe(200);
    expect(r.body).not.toHaveProperty('pits');
    expect(r.text).not.toMatch(/East Gym|pit-seed|powerOrAccess/);
  });
});

describe('who can see pits', () => {
  it('shows the public nothing while the pit list is off, in state, feed, live link, and replay', async () => {
    const seq = core.state().meta.lastSeq;
    const l = await link(0);
    expect((await post('swap', { teams: ['99902', '99903'] })).status).toBe(200);
    // A public event after it shows that the link passed the pit change by.
    await admin.post('/api/session/sign-in', { role: 'desk', code: CODE });
    expect((await admin.post('/api/status-card', { kind: 'custom', message: 'After the swap' })).status).toBe(200);
    await vi.waitFor(() => expect(l.got.join()).toContain('After the swap'));
    const again = await link(seq);
    expect(await publicTexts()).not.toMatch(PIT_DATA);
    expect([...l.got, ...again.got].join('\n')).not.toMatch(PIT_DATA);
    // Once, for the setup that the link from 0 was sent past. The swap asks nobody to look again.
    expect(l.reloads()).toBe(1);
    expect(again.reloads()).toBe(0);
    l.ws.close();
    again.ws.close();
    expect((await new Device(base).get('/api/export/pits.csv')).status).toBe(401);
  });

  it('tells screens to look again when a team name changes, also while the pit list is off', async () => {
    const l = await link(core.state().meta.lastSeq);
    const name = async (nameShort: string) => expect((await admin.post('/api/teams/import', { csv: csvOf(TEAMS).replace(/^(99901,)[^,\n]*/m, `$1${nameShort}`) })).status).toBe(200);
    await name('Fixed name');
    await vi.waitFor(() => expect(l.reloads()).toBe(1));
    expect((await new Device(base).get('/api/public-state')).text).toContain('Fixed name');
    await name('Fixture Team 1');
    await vi.waitFor(() => expect(l.reloads()).toBe(2));
    l.ws.close();
  });

  it('shows area and pit only while it is on, tells screens to look again, and hides them at once when it goes off', async () => {
    const l = await link(core.state().meta.lastSeq);
    await setPitList(true);
    await vi.waitFor(() => expect(l.reloads()).toBe(1));
    const pub = await new Device(base).get('/api/public-state');
    expect(Object.keys(pub.body.pits)).toEqual(['byTeam']);
    expect(Object.keys(pub.body.pits.byTeam)).toEqual(TEAMS);
    expect(pub.body.pits.byTeam['99901']).toEqual({ area: 'East Gym', pit: 'D1' });
    expect(pub.text).not.toMatch(/pit-seed|powerOrAccess|locked|reason|seed/);
    expect((await post('swap', { teams: ['99902', '99903'] })).status).toBe(200);
    await vi.waitFor(() => expect(l.reloads()).toBe(2));
    // The events themselves stay private.
    expect((await new Device(base).get('/api/feed?afterSeq=0')).text).not.toMatch(PIT_DATA);
    expect(l.got.join('\n')).not.toMatch(PIT_DATA);
    await setPitList(false);
    await vi.waitFor(() => expect(l.reloads()).toBe(3));
    l.ws.close();
    expect(await publicTexts()).not.toMatch(PIT_DATA);
    expect((await admin.post('/api/event/settings', { settings: { pitList: 'yes' } })).status).toBe(400);
  });
});

describe('through the day', () => {
  it('gives a late team a free pit and moves nobody', async () => {
    const before = core.state().pits.placements;
    await admin.post('/api/teams/import', { csv: csvOf(['99909']) });
    expect((await admin.get('/api/pits')).body.pits.unplaced).toEqual(['99909']);
    const r = await post('place', { team: '99909' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.says).toMatch(/^Team 99909 has pit [DE]\d\.$/);
    expect(core.state().pits.placements.slice(0, 8)).toEqual(before);
    await admin.post('/api/teams/import', { csv: csvOf(['99910']) });
    expect((await post('place', { team: '99910' })).body.says).toBe('Every pit is taken. Add a pit, or free one first.');
    expect((await post('shuffle')).body.says).toContain('There are 10 teams and 9 pits, so 1 pit is missing.');
  });

  it('frees the pit of a team that withdraws or leaves the team list, and draws no pit for it again', async () => {
    const teams = (await admin.get('/api/state')).body.teams.order.filter((t: string) => t !== '99910').map((number: string) => ({ number, displayName: 'Fixture Team', shortName: 'Fixture' }));
    const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: 2, minGapMatches: 0, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
    expect(gen.status, JSON.stringify(gen.body)).toBe(200);
    expect((await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);
    expect(pitOf('99908')).toBeDefined();
    expect((await admin.post('/api/schedule/edit', { kind: 'withdraw', team: '99908', reason: 'Left early' })).status).toBe(200);
    expect(pitOf('99908')).toBeUndefined();
    const view = (await post('shuffle')).body.pits;
    expect(view).toMatchObject({ unplaced: [], withdrawn: ['99908'], counts: { teams: 9, taken: 9 } });
    // By hand it can still have one: 99910 gives up its pit.
    expect((await post('remove', { team: '99910' })).status).toBe(200);
    expect((await post('place', { team: '99908' })).status).toBe(200);
    expect(teams).toHaveLength(9);
  });

  it('gives a team put back the pit its withdrawal freed, with its lock, while no one else has it', async () => {
    const edit = async (body: object) => {
      const r = await admin.post('/api/schedule/edit', { reason: 'Shop test', ...body });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.says as string;
    };
    expect(await edit({ kind: 'putBack', team: '99908' })).not.toContain('pit');
    expect((await post('lock', { team: '99908', reason: 'powerOrAccess' })).status).toBe(200);
    const was = pitOf('99908')!;
    const pit = addPitLabels(core.state().pits).find((p) => p.team === '99908')!.pit;
    expect(await edit({ kind: 'withdraw', team: '99908', dryRun: true })).toContain(`This frees its pit ${pit}.`);
    expect(await edit({ kind: 'withdraw', team: '99908' })).toContain(`This frees its pit ${pit}.`);
    expect(pitOf('99908')).toBeUndefined();
    // Another change to the layout keeps the freed pit in mind.
    expect((await post('lock', { team: '99901' })).status).toBe(200);
    expect(await edit({ kind: 'putBack', team: '99908', dryRun: true })).toContain(`It has pit ${pit} again, locked as before.`);
    expect(pitOf('99908')).toBeUndefined();
    expect(await edit({ kind: 'putBack', team: '99908' })).toContain(`It has pit ${pit} again, locked as before.`);
    expect(pitOf('99908')).toEqual(was);
    expect(core.state().pits.freed).toBeUndefined();

    await edit({ kind: 'withdraw', team: '99908' });
    expect((await post('place', { team: '99910', pit })).status).toBe(200);
    const taken = `Pit ${pit}, which it had, has team 99910 now. Give it another pit on Pits.`;
    expect(await edit({ kind: 'putBack', team: '99908', dryRun: true })).toContain(taken);
    expect(await edit({ kind: 'putBack', team: '99908' })).toContain(taken);
    expect(pitOf('99908')).toBeUndefined();
    expect((await admin.get('/api/pits')).body.pits.unplaced).toContain('99908');
    expect(canonicalize(replay([...core.log.previous, ...core.log.events, ...core.log.waiting], initialState()).pits)).toBe(canonicalize(core.state().pits));
  });

  it('writes pits.csv, for people signed in', async () => {
    const csv = await admin.get('/api/export/pits.csv');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('East Gym,D1,99901,Fixture Team 1,');
    expect(csv.text).not.toMatch(/powerOrAccess|locked|seed/);
    expect((await admin.post('/api/export/write')).body.written).toContain('pits.csv');
    expect(existsSync(join(root, 'one', 'data', 'exports', 'pits.csv'))).toBe(true);
  });

  it('keeps locks and their reasons out of bundle.json', async () => {
    expect(JSON.stringify(core.log.events)).toContain('powerOrAccess');
    const bundle = await admin.get('/api/export/bundle.json');
    const pits = bundle.body.log.filter((e: { type: string }) => e.type === 'desk.pits.set');
    expect(pits.at(-1).data.placements[0]).toEqual({ team: '99901', areaId: expect.any(String), row: expect.any(Number), column: expect.any(Number) });
    // Two layouts around a draw, or its seed, would show who stayed: the locked teams.
    expect(core.log.events.filter((e) => e.type === 'desk.pits.set').length).toBeGreaterThan(1);
    expect(pits.filter((e: { data: object }) => 'placements' in e.data)).toHaveLength(1);
    expect(pits.some((e: { data: object }) => 'seed' in e.data)).toBe(false);
    expect(bundle.text).not.toMatch(/powerOrAccess|"locked"|"reason": "(host|pick|other)"|"action": "(un)?lock"/);
  });

  it('replays to the same pits, and comes back from a backup with the switch as it was', async () => {
    await setPitList(true);
    const pits = canonicalize(core.state().pits);
    expect(canonicalize(replay([...core.log.previous, ...core.log.events, ...core.log.waiting], initialState()).pits)).toBe(pits);
    const usb = join(root, 'usb');
    expect((await admin.post('/api/backup/location', { path: usb, label: 'USB' })).status).toBe(200);
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    expect(restoreFromBackup(join(usb, backupFolderName('shop-scrimmage')), join(root, 'two', 'data')).ok).toBe(true);
    const second = await boot('two', 'unconfigured');
    try {
      expect(canonicalize(second.state().pits)).toBe(pits);
      const pub = await new Device(() => `http://127.0.0.1:${second.port}`).get('/api/public-state');
      expect(pub.body.pits.byTeam['99901']).toEqual({ area: 'East Gym', pit: 'D1' });
    } finally {
      await second.close();
    }
  });

  it('opens an older log with no pits', () => {
    const { pits: _none, ...old } = initialState();
    const events = [...core.log.previous, ...core.log.events].filter((e) => e.type !== 'desk.pits.set');
    expect(replay(events, old as ReturnType<typeof initialState>).pits).toEqual({ areas: [], placements: [], seed: null });
    expect(readFileSync(join(root, 'one', 'data', 'event.json'), 'utf8')).toContain('"pitList"');
  });
});
