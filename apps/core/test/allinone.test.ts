import { mkdtempSync, rmSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SeasonPack } from '@openarena/schemas';
import { initialState } from '@openarena/domain';
import { canonicalize } from '@openarena/event-log';
import { startCore, type RunningCore } from '../src/core.js';
import { forViewers } from '../src/http.js';
import { replay } from '../src/state/reduce.js';
import { PackRegistry, BUILTIN_PACKS } from '../src/allinone/packs.js';
import { restoreFromBackup, backupFolderName } from '../src/allinone/backup.js';
import { Device } from './device.js';

/** The one admin code; every device signs in with it. */
const CODE = 'gw-admin-71x';
const TEAMS_CSV = ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n');

/** What the first-run wizard saves for a fictional shop scrimmage. */
const EVENT_SETTINGS = {
  eventKey: 'shop-scrimmage',
  name: 'Shop scrimmage',
  shortName: 'Shop scrim',
  startDate: '2027-02-06',
  endDate: '2027-02-06',
  timeZone: 'America/Los_Angeles',
  programId: 'ftc',
  seasonPackId: 'demo-fictional-ftc',
  eventTier: 'standard',
  fieldSystemMode: 'allInOne',
  official: false,
  hostKind: 'groundworkInHouse',
  hostName: 'Groundwork Robotics',
  fields: [{ fieldId: '1', label: 'Field 1' }],
};

/** The admin code, through the wizard. Every device signs in with it. */
async function setCodes(admin: Device): Promise<void> {
  const first = await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE });
  expect(first.status, JSON.stringify(first.body)).toBe(200);
}

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'openarena-aio-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

async function boot(name: string, extra: { packs?: PackRegistry; settingsDir?: string; dataDir?: string; eventKey?: string } = {}): Promise<RunningCore> {
  return startCore(
    {
      dataDir: extra.dataDir ?? join(root, name, 'data'),
      settingsDir: extra.settingsDir ?? join(root, name, 'machine'),
      lan: false,
      surfacesDir: null,
      uiDir: null,
      host: '127.0.0.1',
      port: 0,
      eventKey: extra.eventKey ?? 'shop-scrimmage',
      program: 'ftc',
      version: 'test',
    },
    // Every device here stands in for a tablet on loopback, so loopback is not the desk.
    { loopbackIsDesk: false, ...(extra.packs ? { packs: extra.packs } : {}) },
  );
}

/** Sets codes, the event, all-in-one mode, teams, and a published schedule. Returns signed-in devices. */
async function setUp(core: RunningCore, opts: { matchesPerTeam?: number; backupDir?: string } = {}) {
  const base = () => `http://127.0.0.1:${core.port}`;
  const admin = new Device(base);
  await setCodes(admin);
  const settings = await admin.post('/api/event/settings', { settings: EVENT_SETTINGS });
  expect(settings.status, JSON.stringify(settings.body)).toBe(200);
  const finish = await admin.post('/api/wizard/finish');
  expect(finish.status, JSON.stringify(finish.body)).toBe(200);
  expect(core.state().mode.fieldMode).toBe('allInOne');
  expect((await admin.post('/api/teams/import', { csv: TEAMS_CSV })).body.imported).toBe(8);
  if (opts.backupDir) expect((await admin.post('/api/backup/location', { path: opts.backupDir, label: 'USB drive' })).status).toBe(200);
  // A blank first match is refused, never read as now.
  for (const startAt of [undefined, '', '  ']) {
    const r = await admin.post('/api/schedule/generate', { startAt });
    expect([r.status, r.body.says]).toEqual([422, 'Set the date and time of the first match.']);
  }
  expect(core.state().schedule.latestDraftId).toBeNull();
  const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: opts.matchesPerTeam ?? 3, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 20000 });
  expect(gen.status).toBe(200);
  const pub = await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true });
  expect(pub.status).toBe(200);

  const desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
  const ref = new Device(base);
  expect((await ref.post('/api/session/sign-in', { role: 'official', code: CODE })).status).toBe(200);
  expect((await ref.post('/api/session/sign-in', { role: 'desk', code: CODE })).body.roles).toEqual(['official', 'desk']);
  const tablets = Object.fromEntries(
    await Promise.all(
      ['red', 'blue', 'field'].map(async (st) => {
        const t = new Device(base);
        expect((await t.post('/api/session/sign-in', { role: 'scorer', code: CODE })).status).toBe(200);
        return [st, t] as const;
      }),
    ),
  ) as Record<'red' | 'blue' | 'field', Device>;
  return { admin, desk, ref, tablets, base };
}

async function presence(tablets: Record<string, Device>) {
  for (const [st, t] of Object.entries(tablets)) expect((await t.post('/api/score/presence', { stationId: st })).status).toBe(200);
}

async function playAndScore(core: RunningCore, d: Awaited<ReturnType<typeof setUp>>, matchKey: string, red: Record<string, unknown>, blue: Record<string, unknown>, field: Record<string, unknown> = {}, post = true) {
  const loaded = await d.desk.post('/api/match/load', { matchKey });
  expect(loaded.status, JSON.stringify(loaded.body)).toBe(200);
  await presence(d.tablets);
  expect((await d.desk.post('/api/match/start', { matchKey })).status).toBe(200);
  expect((await d.desk.post('/api/match/end', { matchKey })).status).toBe(200);
  const seq = (core.state().scoring.stationSeq ?? {}) as Record<string, number>;
  const next = (st: string) => (Object.entries(seq).filter(([k]) => k.startsWith(`${st}|`)).reduce((m, [, v]) => Math.max(m, v), 0) || 0) + 1;
  for (const [st, values] of [['red', red], ['blue', blue], ['field', field]] as const) {
    const r = await d.tablets[st].post('/api/score/entry', { matchKey, stationId: st, device: `tablet-${st}`, seq: next(st), values, final: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const c = await d.ref.post('/api/review/commit', { matchKey });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  if (post) expect((await d.desk.post('/api/match/post', { matchKey })).status).toBe(200);
}

describe('roles and the admin code on the scoring routes', () => {
  let core: RunningCore;
  beforeAll(async () => {
    core = await boot('codes');
  });
  afterAll(async () => {
    await core.close();
  });

  it('ships with no code set (not even 2027), so no scoring route answers until it is, and the code never reaches the log', async () => {
    const d = new Device(() => `http://127.0.0.1:${core.port}`);
    const s = await d.get('/api/session');
    expect(s.body.firstRun).toBe(true);
    expect(s.body.roles).toEqual([]);
    expect((await d.post('/api/session/sign-in', { role: 'desk', code: '2027' })).body.says).toMatch(/No admin code is set yet/);
    expect((await d.post('/api/schedule/generate', {})).status).toBe(401);
    await setCodes(d);
    expect((await d.get('/api/session')).body.roles).toEqual(['admin']);
    const log = readFileSync(core.log.file, 'utf8');
    expect(log).not.toContain(CODE);
    expect(log).toContain('"section":"codes"');
  });

  it('adds a second role to a signed-in device, and the scoring routes see both', async () => {
    const d = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await d.post('/api/session/sign-in', { role: 'official', code: CODE })).body.roles).toEqual(['official']);
    expect((await d.post('/api/session/sign-in', { role: 'desk', code: CODE })).body.roles).toEqual(['official', 'desk']);
    expect((await d.get('/api/session')).body.roles).toEqual(['official', 'desk']);
    expect((await d.get('/api/review')).status).toBe(200);
    expect((await d.post('/api/session/sign-out')).status).toBe(200);
    expect((await d.get('/api/review')).status).toBe(401);
  });

  it('never locks a device out for wrong codes, at any door', async () => {
    const d = new Device(() => `http://127.0.0.1:${core.port}`);
    await d.get('/api/session');
    const tries = ['desk', 'scorer', 'official', 'fieldLead', 'admin'];
    for (const role of tries) expect((await d.post('/api/session/sign-in', { role, code: 'wrong' })).status).toBe(403);
    expect((await d.post('/api/session/sign-in', { role: 'talent', code: CODE })).status).toBe(200);
  });

  it('refuses a scoring action from another site', async () => {
    const d = new Device(() => `http://127.0.0.1:${core.port}`);
    await d.post('/api/session/sign-in', { role: 'desk', code: CODE });
    expect((await d.post('/api/match/load', { matchKey: 'qm1' }, { origin: 'http://evil.example' })).status).toBe(403);
  });

  it('opens every door with the one code, and each session holds only the role it asked for', async () => {
    for (const role of ['desk', 'scorer', 'official', 'talent', 'fieldLead', 'judgeAdvisor', 'admin']) {
      const d = new Device(() => `http://127.0.0.1:${core.port}`);
      expect((await d.post('/api/session/sign-in', { role, code: CODE })).body.roles).toEqual([role]);
      expect((await d.get('/api/session')).body.roles).toEqual([role]);
      if (role === 'scorer') expect((await d.post('/api/event/settings', { settings: { name: 'x' } })).status).toBe(401);
    }
  });

  it('signs out every other device when the code changes', async () => {
    const base = () => `http://127.0.0.1:${core.port}`;
    const tablet = new Device(base);
    await tablet.post('/api/session/sign-in', { role: 'scorer', code: CODE });
    expect((await tablet.get('/api/session')).body.roles).toEqual(['scorer']);
    const admin = new Device(base);
    await admin.post('/api/session/sign-in', { role: 'admin', code: CODE });
    expect((await admin.post('/api/codes/change', { code: 'new-adm-8k', confirm: 'new-adm-8k', adminCode: CODE })).status).toBe(200);
    expect((await tablet.get('/api/session')).body.roles).toEqual([]);
    expect((await admin.get('/api/session')).body.roles).toEqual(['admin']);
    expect((await tablet.post('/api/session/sign-in', { role: 'scorer', code: CODE })).status).toBe(403);
    expect((await tablet.post('/api/session/sign-in', { role: 'scorer', code: 'new-adm-8k' })).status).toBe(200);
  });
});

describe('all-in-one event: schedule, timer, scoring, review, rankings, corrections, exports', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  beforeAll(async () => {
    core = await boot('event');
    d = await setUp(core, { backupDir: join(root, 'event', 'usb') });
  }, 30_000);
  afterAll(async () => {
    await core.close();
  });

  it('publishes a schedule that covers every team evenly', () => {
    const s = core.state();
    expect(s.matches.order).toHaveLength(6);
    expect(s.mode.fieldMode).toBe('allInOne');
    const counts = new Map<string, number>();
    for (const k of s.matches.order) for (const side of s.matches.byKey[k]!.match.sides) for (const t of side.teams) counts.set(t, (counts.get(t) ?? 0) + 1);
    expect([...counts.values()].every((c) => c === 3)).toBe(true);
    expect(s.schedule.publishedLevels).toEqual(['qualification']);
    expect(core.log.events.find((e) => e.type === 'schedule.generated')!.visibility).toBe('private');
  });

  it('refuses a start until every scorer station is signed in, unless an Official overrides it', async () => {
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    const r = await d.desk.post('/api/match/start', { matchKey: 'qm1' });
    expect(r.status).toBe(409);
    expect(r.body.says).toMatch(/Not signed in: Red scorer, Blue scorer, Field scorer/);
    const override = await d.desk.post('/api/match/start', { matchKey: 'qm1', override: true });
    expect(override.status).toBe(403);
    expect(override.body.signIn).toBe('official');
    expect((await d.desk.post('/api/match/unload', { matchKey: 'qm1' })).status).toBe(200);
  });

  it('starts no match while the emergency banner is up, not even with an override', async () => {
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    expect((await d.desk.post('/api/emergency/raise', { kind: 'hold', confirm: true })).status).toBe(200);
    for (const [who, body] of [[d.desk, {}], [d.ref, { override: true }]] as const) {
      const r = await who.post('/api/match/start', { matchKey: 'qm1', ...body });
      expect(r.status).toBe(409);
      expect(r.body.says).toMatch(/emergency banner is up/);
    }
    expect((await d.desk.post('/api/match/unload', { matchKey: 'qm1' })).status).toBe(200);
    // Loading stays open, for a practice match too; its start does not.
    const practice = await d.desk.post('/api/practice/open', { sides: [] });
    expect(practice.status, JSON.stringify(practice.body)).toBe(200);
    const matchKey = practice.body.result.matchKey as string;
    expect((await d.desk.post('/api/match/start', { matchKey })).body.says).toMatch(/emergency banner is up/);
    // A replay of the log, as after a restart, still has the banner.
    expect(replay(core.log.events, initialState()).alerts.emergency).toMatchObject({ kind: 'hold' });
    expect((await d.desk.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId })).status).toBe(200);
    // Raised in a running match: the clock goes on, and the desk is told what still runs.
    expect((await d.desk.post('/api/match/start', { matchKey })).status).toBe(200);
    const up = await d.desk.post('/api/emergency/raise', { kind: 'medical', confirm: true });
    expect(up.body.stillRunning).toBe('Still running: Practice 1 on Field 1. Press Stop All to stop, and tell every drive team.');
    expect(core.state().matches.byKey[matchKey]!.state).toBe('running');
    expect((await d.desk.post('/api/robot/stop-all', {})).status).toBe(200);
    expect(core.state().matches.byKey[matchKey]!.state).not.toBe('running');
    expect((await d.desk.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId })).status).toBe(200);
    expect((await d.desk.post('/api/practice/discard', { matchKey })).status).toBe(200);
  });

  it('keeps every scorer entry through a dropped connection, with none counted twice', async () => {
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
    expect(core.state().matches.byKey.qm1!.state).toBe('running');
    expect(core.state().matches.byKey.qm1!.period).toBe('auto');
    expect((await d.desk.post('/api/match/end', { matchKey: 'qm1' })).status).toBe(200);

    const send = (st: 'red' | 'blue' | 'field', seq: number, values: Record<string, unknown>) =>
      d.tablets[st].post('/api/score/entry', { matchKey: 'qm1', stationId: st, device: `tablet-${st}`, seq, values, final: true });
    // Red's tablet sends a first entry, drops, keeps scoring offline (seq 2, 3), then resends everything on rejoin.
    expect((await send('red', 1, { 's.red.autoGears': 1 })).body.result).toEqual({ duplicate: false, rev: 1 });
    expect((await send('blue', 1, { 's.blue.teleopGears': 5, 'r.blue.blue1.park': true })).status).toBe(200);
    const before = core.log.lastSeq;
    for (const seq of [1, 2, 3, 2, 3]) {
      const values = seq === 1 ? { 's.red.autoGears': 1 } : seq === 2 ? { 's.red.autoGears': 2 } : { 's.red.autoGears': 3, 'r.red.red1.autoLeave': true };
      expect((await send('red', seq, values)).status).toBe(200);
    }
    expect(core.log.lastSeq - before).toBe(2);
    expect(core.state().scoring.entries.qm1!.red!.rev).toBe(3);

    // A station may not enter another side's values or fouls.
    expect((await send('blue', 2, { 's.red.autoGears': 9 })).body.problems[0]).toMatch(/does not score/);

    // The field station has not synced: commit is refused until it does or is marked lost.
    const blocked = await d.ref.post('/api/review/commit', { matchKey: 'qm1' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.problems[0]).toMatch(/^Waiting for Field scorer\./);
    expect((await d.ref.post('/api/review/lost', { matchKey: 'qm1', stationId: 'field', reason: 'Tablet battery died; no field elements scored.' })).status).toBe(200);

    // The lost station's values are not committed as zero until the head referee says so, with a reason.
    const lostView = await d.ref.get('/api/review?match=qm1');
    expect(lostView.body.view.blockers).toEqual([expect.stringMatching(/^Field scorer was marked lost, so 6 values it scores are not set/)]);
    expect((await d.ref.post('/api/review/commit', { matchKey: 'qm1' })).status).toBe(409);
    const zeros = lostView.body.view.lostUnset[0].zeros;
    expect((await d.ref.post('/api/review/adjust', { matchKey: 'qm1', values: zeros, reason: 'Field tablet lost; the head referee saw no planter scoring.' })).status).toBe(200);
    const view = await d.ref.get('/api/review?match=qm1');
    expect(view.body.view.blockers).toEqual([]);
    // Red 3 gears x 4 + leave 3 = 15; blue 5 x 2 + park 5 = 15.
    expect(view.body.view.totals).toEqual({ red: 15, blue: 15 });

    // A foul from the head referee, with a reason, then commit.
    expect((await d.ref.post('/api/review/adjust', { matchKey: 'qm1', values: { 's.blue.minorFouls': 1 }, reason: 'Blue pinned a red robot.' })).status).toBe(200);
    const c = await d.ref.post('/api/review/commit', { matchKey: 'qm1' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const result = core.state().scoring.results.qm1!;
    expect(result.sides.map((s) => s.score)).toEqual([20, 15]);
    expect(result.result).toEqual({ winner: 'red', tie: false });
    const final = core.log.events.find((e) => e.type === 'score.final')!;
    expect(final).toMatchObject({ source: 'openarena', confidence: 'authoritative', visibility: 'public', data: { official: true } });
    expect(core.state().matches.byKey.qm1!.state).toBe('committed');
    expect(core.state().rankings.standings!.official).toBe(true);
    expect(core.state().rankings.standings!.rows[0]!.rankingScore).toBe(3);
  });

  it('refuses every route but a correction that could change a committed score', async () => {
    const entry = await d.tablets.red.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-red', seq: 9, values: { 's.red.autoGears': 0 } });
    expect(entry.status).toBe(409);
    expect((await d.ref.post('/api/review/adjust', { matchKey: 'qm1', values: { 's.red.autoGears': 0 }, reason: 'try again' })).body.says).toMatch(/only through a correction/);
    expect((await d.ref.post('/api/review/commit', { matchKey: 'qm1' })).body.says).toMatch(/only through a correction/);
    expect((await d.ref.post('/api/review/return', { matchKey: 'qm1' })).status).toBe(409);
    expect((await d.desk.post('/api/correction', { matchKey: 'qm1', values: { 's.red.autoGears': 0 }, reason: 'desk try' })).status).toBe(403);
    expect((await d.desk.post('/api/match/post', { matchKey: 'qm1' })).status).toBe(200);
  });

  it('refuses a mode change while a match is in progress, naming the match', async () => {
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm2' })).status).toBe(200);
    const r = await d.admin.post('/api/event/mode', { mode: 'linked', fieldSystem: 'ftclive', reason: 'Testing the refusal.', adminCode: CODE });
    expect(r.status).toBe(409);
    expect(r.body.says).toMatch(/match qm2 is loaded/);
  });

  it('asks for a second confirmation for a correction after the next match started, naming what it changes', async () => {
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm2' })).status).toBe(200);
    for (const empty of ['', ' ', null, '4'] as unknown[]) {
      const r = await d.ref.post('/api/correction', { matchKey: 'qm1', values: { 's.blue.teleopGears': empty }, reason: 'An emptied box.' });
      expect([r.status, r.body.problems?.[0]], JSON.stringify(empty)).toEqual([422, expect.stringMatching(/is a whole number\.$/)]);
    }
    const first = await d.ref.post('/api/correction', { matchKey: 'qm1', values: { 's.blue.minorFouls': 0, 's.blue.teleopGears': 9 }, reason: 'Video showed no pin and 4 more blue gears.' });
    expect(first.status).toBe(409);
    expect(first.body.says).toMatch(/^Qualification 2 has already started/);
    expect(first.body.says).toMatch(/ranking order/);
    const ok = await d.ref.post('/api/correction', { matchKey: 'qm1', values: { 's.blue.minorFouls': 0, 's.blue.teleopGears': 9 }, reason: 'Video showed no pin and 4 more blue gears.', confirm: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const s = core.state();
    expect(s.scoring.results.qm1!.sides.map((x) => x.score)).toEqual([15, 23]);
    expect(s.scoring.results.qm1!.result!.winner).toBe('blue');
    expect(s.scoring.corrections).toHaveLength(1);
    expect(s.scoring.corrections[0]).toMatchObject({ beforeScores: { red: 20, blue: 15 }, afterScores: { red: 15, blue: 23 }, secondConfirmation: true, byRole: 'official' });
    const corrected = core.log.events.find((e) => e.type === 'score.corrected')!;
    expect((corrected.data as { supersedes: string }).supersedes).toBe(core.log.events.find((e) => e.type === 'score.final')!.id);
    // Viewers get the corrected score but never the Official's reason, which stays in the log.
    expect((corrected.data as { reason: string }).reason).toMatch(/Video showed no pin/);
    const feed = (await (await fetch(`http://127.0.0.1:${core.port}/api/feed?afterSeq=0`)).json()) as { events: Array<{ type: string; data: Record<string, unknown> }> };
    const shown = feed.events.find((e) => e.type === 'score.corrected')!;
    expect(shown.data).toMatchObject({ matchKey: 'qm1', supersedes: (corrected.data as { supersedes: string }).supersedes });
    expect(shown.data).not.toHaveProperty('reason');
    expect(JSON.stringify(feed.events)).not.toContain('Video showed no pin');
    // Rankings re-derive: blue's teams now lead.
    const blueTeams = s.scoring.results.qm1!.sides.find((x) => x.id === 'blue')!.teams;
    expect(blueTeams).toContain(s.rankings.standings!.rows[0]!.team);
    expect((await d.ref.post('/api/dispute', { matchKey: 'qm1', team: blueTeams[0], state: 'corrected' })).status).toBe(200);
    expect((await d.desk.post('/api/match/end', { matchKey: 'qm2' })).status).toBe(200);
  });

  it('exports results, rankings, the corrections report, and a JSON bundle with the log', async () => {
    const results = await d.desk.get('/api/export/results.csv');
    expect(results.status).toBe(200);
    expect(results.text).toContain('Results recorded by OpenArena for this event');
    expect(results.text).toContain('s.red.autoGears');
    const corrections = await d.desk.get('/api/export/corrections.csv');
    expect(corrections.text).toContain('Video showed no pin');
    // The report names each value the correction changed, not only the totals.
    expect(corrections.text).toMatch(/s\.blue\.teleopGears: \d+ to 9/);
    expect(corrections.text).toMatch(/s\.blue\.minorFouls: \d+ to 0/);
    expect(corrections.text).toContain('dispute');
    const bundle = await d.desk.get('/api/export/bundle.json');
    expect(bundle.body.recordLine).toBe('Results recorded by OpenArena for this event');
    expect(bundle.body.log.some((e: { type: string }) => e.type === 'score.corrected')).toBe(true);
    expect(JSON.stringify(bundle.body)).not.toContain(CODE);
    expect((await d.tablets.red.get('/api/export/results.csv')).status).toBe(403);
    expect((await d.desk.get('/api/export/nothing.csv')).status).toBe(404);
    expect((await d.desk.post('/api/export/write')).body.written).toContain('rankings.csv');
  });

  it('wrote a backup after each commit, and the state replays byte for byte from the log', async () => {
    const b = await d.desk.get('/api/backup');
    expect(b.body.target.label).toBe('USB drive');
    expect(b.body.lastGoodBackup.ok).toBe(true);
    expect(b.body.amber).toBe(false);
    const rebuilt = replay([...core.log.previous, ...core.log.events], initialState());
    expect(canonicalize(rebuilt)).toBe(canonicalize(core.state()));
  });

  it('never serves private events or scorer entries to the public', async () => {
    const pub = await new Device(d.base).get('/api/public-state');
    expect(pub.body.results.qm1.sides[0].score).toBe(15);
    expect(JSON.stringify(pub.body)).not.toContain('tablet-red');
    expect(pub.body.teams['99901']).toBe('Fixture Team 1');
    // Every screen shows its times by the event's clock.
    expect(pub.body.event.timeZone).toBe('America/Los_Angeles');
    const feed = await new Device(d.base).get('/api/feed?afterSeq=0');
    const types = new Set((feed.body.events as Array<{ type: string }>).map((e) => e.type));
    expect(types.has('score.final')).toBe(true);
    expect(types.has('score.scorer.committed')).toBe(false);
    expect(types.has('desk.teams.set')).toBe(false);
  });
});

describe('backup and restore drill', () => {
  it('restores on a second machine to the same record as the last commit, and waits for the next match to be confirmed', async () => {
    const usb = join(root, 'drill', 'usb');
    const first = await boot('drill');
    const d = await setUp(first, { matchesPerTeam: 2, backupDir: usb });
    await playAndScore(first, d, 'qm1', { 's.red.autoGears': 2 }, { 's.blue.teleopGears': 3 }, { 'f.planterOwner.0': 'red', 'f.planterGears.0': 4 });
    // The last match is committed (which writes a backup) and the desk dies before posting it.
    await playAndScore(first, d, 'qm2', { 's.red.teleopGears': 6 }, { 's.blue.autoGears': 1 }, {}, false);
    const atCommit = first.state();
    // The desk machine dies with its disk: nothing of it is used again.
    await first.close('Power lost.');

    const t0 = Date.now();
    const restoredDir = join(root, 'drill2', 'data');
    const r = restoreFromBackup(join(usb, backupFolderName('shop-scrimmage')), restoredDir);
    expect(r.ok).toBe(true);
    // Booted as the desktop app boots: no event key in its config, so the restored event.json names the stream.
    const second = await boot('drill2', { dataDir: restoredDir, eventKey: 'unconfigured' });
    expect(Date.now() - t0).toBeLessThan(5 * 60_000);
    expect(second.log.stream).toBe('openarena:shop-scrimmage');
    expect(second.events.setupComplete).toBe(true);
    expect(second.events.event?.eventKey).toBe('shop-scrimmage');
    expect(second.events.teams).toHaveLength(8);
    const s = second.state();
    for (const key of ['matches', 'scoring', 'rankings', 'teams', 'event', 'mode', 'schedule'] as const) {
      expect(canonicalize(s[key]), key).toBe(canonicalize(atCommit[key]));
    }
    expect(s.ops.restoredAwaitingConfirm).toBe(true);
    expect(second.log.events.some((e) => e.type === 'desk.backup.restored')).toBe(true);
    // The restored log continues the same stream with no gap.
    expect(second.log.events.every((e, i) => e.seq === i + 1)).toBe(true);

    // Nothing starts until the head referee confirms the next match. Codes stayed on the old machine.
    const base = () => `http://127.0.0.1:${second.port}`;
    const admin = new Device(base);
    await setCodes(admin);
    const desk = new Device(base);
    await desk.post('/api/session/sign-in', { role: 'desk', code: CODE });
    expect((await desk.post('/api/match/post', { matchKey: 'qm2' })).status).toBe(200);
    const refused = await desk.post('/api/match/load', { matchKey: 'qm3' });
    expect(refused.body.says).toMatch(/rebuilt from a backup/);
    expect((await desk.get('/api/review')).body).toMatchObject({ nextUnplayed: 'qm3', nextUnplayedTitle: 'Qualification 3' });
    expect((await desk.post('/api/review/confirm-restore', { nextMatch: 'qm3' })).status).toBe(200);
    expect((await desk.post('/api/match/load', { matchKey: 'qm3' })).status).toBe(200);
    await second.close();
  }, 60_000);
});

describe('match timer', () => {
  it('writes each period boundary within 100 ms of the pack time, then ends the match', async () => {
    const demo = BUILTIN_PACKS.find((p) => p.packId === 'demo-fictional-ftc')!;
    const quick: SeasonPack = {
      ...demo,
      periods: [
        { id: 'auto', label: 'AUTO', startSec: 0, endSec: 0.3, robotPhase: 'auto' },
        { id: 'transition', label: 'Transition', startSec: 0.3, endSec: 0.5, robotPhase: null, poweredMovement: false },
        { id: 'teleop', label: 'TELEOP', startSec: 0.5, endSec: 0.9, robotPhase: 'teleop' },
      ],
    };
    const core = await boot('timer', { packs: new PackRegistry([quick]) });
    const d = await setUp(core);
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    expect((await d.ref.post('/api/match/start', { matchKey: 'qm1', override: true })).status).toBe(200);
    expect(core.log.events.some((e) => e.type === 'desk.match.startOverride')).toBe(true);
    await new Promise((r) => setTimeout(r, 1300));
    const started = Date.parse(core.log.events.find((e) => e.type === 'match.started')!.at);
    const periods = core.log.events.filter((e) => e.type === 'match.period');
    expect(periods.map((p) => (p.data as { period: string }).period)).toEqual(['auto', 'transition', 'teleop']);
    for (const [p, sec] of [[periods[1]!, 0.3], [periods[2]!, 0.5]] as const) {
      expect(Math.abs(Date.parse(p.at) - (started + sec * 1000))).toBeLessThan(100);
      expect(p.confidence).toBe('authoritative');
    }
    const ended = core.log.events.find((e) => e.type === 'match.ended')!;
    expect(Math.abs(Date.parse(ended.at) - (started + 900))).toBeLessThan(100);
    expect(core.state().matches.byKey.qm1!.state).toBe('scoring');
    await core.close();
  }, 30_000);
});

describe('send final, review counts, and points by part', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  beforeAll(async () => {
    core = await boot('final');
    d = await setUp(core);
  }, 30_000);
  afterAll(async () => {
    await core.close();
  });

  it('counts the stations that sent final for the desk, including a final with nothing entered', async () => {
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
    expect((await d.desk.post('/api/match/end', { matchKey: 'qm1' })).status).toBe(200);
    const send = (st: 'red' | 'blue' | 'field', seq: number, values: Record<string, unknown>, final?: boolean) =>
      d.tablets[st].post('/api/score/entry', { matchKey: 'qm1', stationId: st, device: `tablet-${st}`, seq, values, ...(final === undefined ? {} : { final }) });
    expect((await send('red', 1, { 's.red.autoGears': 2, 's.red.teleopGears': 3 })).status).toBe(200);
    expect((await d.ref.get('/api/review?match=qm1')).body.view.counts).toEqual({ sentFinal: 0, stations: 3 });
    expect((await send('red', 2, { 's.red.autoGears': 2, 's.red.teleopGears': 3 }, true)).status).toBe(200);
    // Zero is an answer: a final with no values counts.
    expect((await send('blue', 1, {}, true)).status).toBe(200);
    expect((await send('field', 1, {})).status).toBe(200);
    const view = (await d.ref.get('/api/review?match=qm1')).body.view;
    expect(view.counts).toEqual({ sentFinal: 2, stations: 3 });
    expect(view.sentFinal).toEqual(['red', 'blue']);
    expect(core.state().scoring.entries.qm1!.red!.final).toBe(true);
    expect(core.state().scoring.entries.qm1!.field!.final).toBeUndefined();
    // A later working entry is the newest, so that station is no longer final.
    expect((await send('red', 3, { 's.red.autoGears': 2, 's.red.teleopGears': 3 })).status).toBe(200);
    expect((await d.ref.get('/api/review?match=qm1')).body.view.counts.sentFinal).toBe(1);
    // A station still working holds the commit until it sends final.
    const held = await d.ref.post('/api/review/commit', { matchKey: 'qm1' });
    expect(held.status).toBe(409);
    expect(held.body.problems).toEqual(['Waiting for Red scorer, Field scorer to send final. Ask the scorer to send final, or mark the station lost with a reason.']);
    expect((await send('red', 4, { 's.red.autoGears': 2, 's.red.teleopGears': 3 }, true)).status).toBe(200);
    expect((await send('field', 2, {}, true)).status).toBe(200);
    expect((await d.ref.get('/api/review?match=qm1')).body.view.blockers).toEqual([]);
  });

  it('clears every final when the head referee sends a match back, so each tablet reopens', async () => {
    const send = (st: 'red' | 'blue' | 'field', seq: number, values: Record<string, unknown>) =>
      d.tablets[st].post('/api/score/entry', { matchKey: 'qm1', stationId: st, device: `tablet-${st}`, seq, values, final: true });
    expect((await d.ref.get('/api/review?match=qm1')).body.view.counts).toEqual({ sentFinal: 3, stations: 3 });
    expect((await d.ref.post('/api/review/start', { matchKey: 'qm1' })).status).toBe(200);
    expect((await d.ref.post('/api/review/return', { matchKey: 'qm1', reason: 'x'.repeat(201) })).status).toBe(422);
    expect((await d.ref.post('/api/review/return', { matchKey: 'qm1', reason: '  Recount Red gears in AUTO.  ' })).status).toBe(200);
    expect(core.state().matches.byKey.qm1!.state).toBe('scoring');
    // Each scorer tablet gets the reason from its own route; the public feed never carries it.
    const ctx = (await d.tablets.red.get('/api/score/context?station=red')).body;
    expect(ctx.matches.find((m: { matchKey: string }) => m.matchKey === 'qm1').sentBack).toEqual({ reason: 'Recount Red gears in AUTO.' });
    // Each match says which run it is, as the public state does: a tablet tells a newer answer from an older one by it.
    const { startedAt, startedSeq } = core.state().matches.byKey.qm1!;
    expect(startedSeq).toBeGreaterThan(0);
    expect(ctx.matches.find((m: { matchKey: string }) => m.matchKey === 'qm1')).toMatchObject({ eventKey: core.state().meta.eventKey, startedAt, startedSeq, goalFirst: null });
    const decided = core.log.events.filter((e) => e.type === 'score.review.decided').at(-1)!;
    expect(decided.data).toMatchObject({ decision: 'returned', reason: 'Recount Red gears in AUTO.' });
    expect(forViewers(decided).data).not.toHaveProperty('reason');
    const entries = core.state().scoring.entries.qm1!;
    // Values, revisions, and sequences stay; only the final mark goes.
    expect(Object.values(entries).map((e) => e.final)).toEqual([undefined, undefined, undefined]);
    expect(entries.red!.flat).toEqual({ 's.red.autoGears': 2, 's.red.teleopGears': 3 });
    expect(entries.red!.rev).toBe(4);
    const view = (await d.ref.get('/api/review?match=qm1')).body.view;
    expect(view.counts).toEqual({ sentFinal: 0, stations: 3 });
    expect(view.notFinal).toEqual(['red', 'blue', 'field']);
    // A final queued before the send back lands as a working entry, so the tablet asks for the check.
    const qm1 = (m: { matchKey: string }) => m.matchKey === 'qm1';
    expect(ctx.matches.find(qm1).returns).toBe(1);
    const old = await d.tablets.red.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-old', seq: 1, values: { 's.red.autoGears': 1 }, final: true, returns: 0, enteredAt: '2030-01-01T00:00:00.000Z' });
    expect(old.status, JSON.stringify(old.body)).toBe(200);
    const after = (await d.tablets.red.get('/api/score/context?station=red')).body.matches.find(qm1);
    expect(after.sentBack).toEqual({ reason: 'Recount Red gears in AUTO.' });
    expect(after.myEntry.flat).toEqual({ 's.red.autoGears': 1 });
    expect(after.myEntry.final).toBeUndefined();
    // One that answers the send back stays final, whatever the tablet's clock says.
    expect((await d.tablets.red.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-old', seq: 2, values: {}, final: true, returns: 1, enteredAt: '2020-01-01T00:00:00.000Z' })).status).toBe(200);
    expect(core.state().scoring.entries.qm1!.red!.final).toBe(true);
    // Each station sends final again, and the match can be committed.
    expect((await send('red', 5, { 's.red.autoGears': 2, 's.red.teleopGears': 3 })).status).toBe(200);
    expect((await send('blue', 2, {})).status).toBe(200);
    expect((await send('field', 3, {})).status).toBe(200);
    expect((await d.ref.get('/api/review?match=qm1')).body.view.blockers).toEqual([]);
    // Review again clears the send back.
    expect((await d.ref.post('/api/review/start', { matchKey: 'qm1' })).status).toBe(200);
    expect(core.state().scoring.returned.qm1).toBeUndefined();
  });

  it('sends back a match that waits for its scorers in one step, as the head referee panel and Matches do', async () => {
    // Out of review again, as a match waits while a station still has to send final.
    expect((await d.ref.post('/api/review/return', { matchKey: 'qm1' })).status).toBe(200);
    expect(core.state().matches.byKey.qm1!.state).toBe('scoring');
    const before = core.log.events.length;
    expect((await d.ref.post('/api/review/return', { matchKey: 'qm1', reason: 'x'.repeat(201) })).status).toBe(422);
    expect((await d.tablets.red.post('/api/review/return', { matchKey: 'qm1' })).status).toBe(403);
    expect(core.log.events.length).toBe(before);
    const back = await d.ref.post('/api/review/return', { matchKey: 'qm1', reason: 'Recount Blue gears.' });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.says).toBe('Qualification 1 went back to the scorers.');
    expect(core.log.events.slice(before).map((e) => e.type)).toEqual(['score.review.started', 'score.review.decided']);
    expect(core.state().matches.byKey.qm1!.state).toBe('scoring');
    const ctx = (await d.tablets.red.get('/api/score/context?station=red')).body.matches.find((m: { matchKey: string }) => m.matchKey === 'qm1');
    expect(ctx.sentBack).toEqual({ reason: 'Recount Blue gears.' });
    expect(ctx.returns).toBe(3);
    for (const [st, seq, values] of [['red', 6, { 's.red.autoGears': 2, 's.red.teleopGears': 3 }], ['blue', 3, {}], ['field', 4, {}]] as const) {
      expect((await d.tablets[st].post('/api/score/entry', { matchKey: 'qm1', stationId: st, device: `tablet-${st}`, seq, values, final: true, returns: 3 })).status).toBe(200);
    }
    expect((await d.ref.get('/api/review?match=qm1')).body.view.blockers).toEqual([]);
  });

  it('names each match the head referee can pick, and gives each side its points by part before commit', async () => {
    const r = (await d.ref.get('/api/review?match=qm1')).body;
    expect(r.candidates.find((c: { matchKey: string }) => c.matchKey === 'qm1')).toEqual({ matchKey: 'qm1', state: expect.any(String), title: 'Qualification 1' });
    // Red: 2 AUTO gears at 4 and 3 TELEOP gears at 2; blue sent nothing. Fouls are the penalty part.
    expect(r.view.parts).toEqual({
      red: [{ period: 'auto', points: 8 }, { period: 'teleop', points: 6 }, { period: 'penalty', points: 0 }],
      blue: [{ period: 'auto', points: 0 }, { period: 'teleop', points: 0 }, { period: 'penalty', points: 0 }],
    });
  });

  it('serves each committed side its points by part, and nothing about a station', async () => {
    const c = await d.ref.post('/api/review/commit', { matchKey: 'qm1' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect((await new Device(d.base).get('/api/public-state')).body.results.qm1).toBeUndefined();
    const pub = await new Device(d.base).get('/api/public-state?unposted=1');
    const red = pub.body.results.qm1.sides.find((s: { id: string }) => s.id === 'red');
    expect(red.score).toBe(14);
    expect(red.parts).toEqual([
      { period: 'auto', points: 8 },
      { period: 'teleop', points: 6 },
      { period: 'penalty', points: 0 },
    ]);
    // The log keeps no parts: they are worked out for the public view.
    expect(core.state().scoring.results.qm1!.sides[0]!.parts).toBeUndefined();
    expect(JSON.stringify(pub.body)).not.toContain('tablet-red');
  });

  it('brings the rankings up to date when a commit stopped after the score was saved', async () => {
    expect((await d.desk.post('/api/match/post', { matchKey: 'qm1' })).status).toBe(200);
    await presence(d.tablets);
    for (const step of ['load', 'start', 'end']) expect((await d.desk.post(`/api/match/${step}`, { matchKey: 'qm2' })).status).toBe(200);
    for (const st of ['red', 'blue', 'field'] as const) {
      const r = await d.tablets[st].post('/api/score/entry', { matchKey: 'qm2', stationId: st, device: `tablet-${st}`, seq: 20, values: st === 'blue' ? { 's.blue.autoGears': 1 } : {}, final: true });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    // The core stops right after the score, as an earlier version did on a full disk. Now a commit is one save (background-saves.test.ts).
    const real = core.log.queue.bind(core.log);
    core.log.queue = ((input: Parameters<typeof real>[0]) => {
      if (input.type === 'rankings.updated') throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      return real(input);
    }) as typeof core.log.queue;
    const cut = await d.ref.post('/api/review/commit', { matchKey: 'qm2' });
    core.log.queue = real;
    expect(cut.status).toBe(500);
    expect(core.state().scoring.results.qm2).toBeDefined();
    expect(core.state().rankings.standings!.asOfMatch).toBe('qm1');
    // The head referee panel offers the match again, and committing it writes the rankings only.
    const review = (await d.ref.get('/api/review')).body;
    expect(review).toMatchObject({ matchKey: 'qm2', view: { unfinished: true } });
    const again = await d.ref.post('/api/review/commit', { matchKey: 'qm2' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.says).toBe('Qualification 2 was already committed. Its score is unchanged, and what depends on it is up to date.');
    expect(core.log.events.filter((e) => e.type === 'score.final' && e.matchKey === 'qm2')).toHaveLength(1);
    expect(core.state().rankings.standings!.asOfMatch).toBe('qm2');
    expect((await d.ref.post('/api/review/commit', { matchKey: 'qm2' })).status).toBe(409);
    expect((await d.ref.get('/api/review')).body.matchKey).toBeNull();
  });

  it('brings the rankings up to date before it posts a match whose commit stopped there', async () => {
    expect((await d.desk.post('/api/match/post', { matchKey: 'qm2' })).status).toBe(200);
    const real = core.log.queue.bind(core.log);
    await presence(d.tablets);
    for (const step of ['load', 'start', 'end']) expect((await d.desk.post(`/api/match/${step}`, { matchKey: 'qm3' })).status).toBe(200);
    for (const st of ['red', 'blue', 'field'] as const) {
      expect((await d.tablets[st].post('/api/score/entry', { matchKey: 'qm3', stationId: st, device: `tablet-${st}`, seq: 30, values: st === 'red' ? { 's.red.autoGears': 2 } : {}, final: true })).status).toBe(200);
    }
    core.log.queue = ((input: Parameters<typeof real>[0]) => {
      if (input.type === 'rankings.updated') throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      return real(input);
    }) as typeof core.log.queue;
    expect((await d.ref.post('/api/review/commit', { matchKey: 'qm3' })).status).toBe(500);
    core.log.queue = real;
    expect((await d.desk.post('/api/match/post', { matchKey: 'qm3' })).status).toBe(200);
    expect(core.state().rankings.standings!.asOfMatch).toBe('qm3');
    expect((await d.ref.get('/api/review')).body.matchKey).toBeNull();
  });

  it('never says nothing changed once part of an action is saved, and a start stands without its period line', async () => {
    const real = core.log.queue.bind(core.log);
    const failOn = (type: string) => {
      core.log.queue = ((input: Parameters<typeof real>[0]) => {
        if (input.type === type) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
        return real(input);
      }) as typeof core.log.queue;
    };
    failOn('match.loaded');
    const half = await d.desk.post('/api/practice/open', {});
    expect(half.status).toBe(500);
    expect(half.body.says).toBe('OpenArena saved only part of this. Check that the disk is not full, then check the match before you try again.');
    failOn('match.scheduled');
    expect((await d.desk.post('/api/practice/open', {})).body.says).toBe('OpenArena could not do that. Nothing was changed. Try again.');
    core.log.queue = real;
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm4' })).status).toBe(200);
    failOn('match.period');
    const start = await d.desk.post('/api/match/start', { matchKey: 'qm4' });
    core.log.queue = real;
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    expect(core.state().matches.byKey.qm4!.state).toBe('running');
    expect((await d.desk.post('/api/match/end', { matchKey: 'qm4' })).status).toBe(200);
  });

  it('does not call a match corrected when a correction that changes nothing only catches up the rankings', async () => {
    for (const st of ['red', 'blue', 'field'] as const) {
      expect((await d.tablets[st].post('/api/score/entry', { matchKey: 'qm4', stationId: st, device: `tablet-${st}`, seq: 40, values: {}, final: true })).status).toBe(200);
    }
    const real = core.log.queue.bind(core.log);
    core.log.queue = ((input: Parameters<typeof real>[0]) => {
      if (input.type === 'rankings.updated') throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      return real(input);
    }) as typeof core.log.queue;
    expect((await d.ref.post('/api/review/commit', { matchKey: 'qm4' })).status).toBe(500);
    core.log.queue = real;
    const r = await d.ref.post('/api/correction', { matchKey: 'qm4', values: {}, reason: 'Checked the sheet.' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.says).toBe('The score already has these values. The rankings are up to date now.');
    expect(core.state().rankings.standings!.asOfMatch).toBe('qm4');
  });

  it("gives screens each field's points and who they go to", async () => {
    const season = (await new Device(d.base).get('/api/public-season')).body;
    const fouls = season.pack.scoringFields.find((f: { id: string }) => f.id === 'minorFouls');
    expect(fouls).toMatchObject({ points: 5, credit: { to: 'opponent' } });
    const gears = season.pack.scoringFields.find((f: { id: string }) => f.id === 'autoGears');
    expect(gears).toMatchObject({ points: 4, credit: { to: 'self' }, period: 'auto' });
  });
});

it('keeps the typed reason of a mode switch off the feed (L20)', () => {
  const switched = { type: 'event.mode.set', data: { fieldMode: 'linked', previous: 'allInOne', official: false, reason: 'Pat broke the field' } } as unknown as Parameters<typeof forViewers>[0];
  expect(forViewers(switched).data).toEqual({ fieldMode: 'linked', previous: 'allInOne', official: false });
});
