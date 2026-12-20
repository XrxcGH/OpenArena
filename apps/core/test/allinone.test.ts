import { mkdtempSync, rmSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SeasonPack } from '@fieldside/schemas';
import { initialState } from '@fieldside/domain';
import { canonicalize } from '@fieldside/event-log';
import { startCore, type RunningCore } from '../src/core.js';
import { replay } from '../src/state/reduce.js';
import { PackRegistry, BUILTIN_PACKS } from '../src/allinone/packs.js';
import { restoreFromBackup, backupFolderName } from '../src/allinone/backup.js';

/** A tiny HTTP client with its own cookie jar: one per device. */
export class Device {
  cookies = new Map<string, string>();
  constructor(readonly base: () => string) {}
  #store(res: Response) {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair!.indexOf('=');
      const name = pair!.slice(0, i);
      const value = pair!.slice(i + 1);
      if (value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  #cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async get(path: string): Promise<{ status: number; body: any; text: string }> {
    const res = await fetch(`${this.base()}${path}`, { headers: { cookie: this.#cookieHeader() } });
    this.#store(res);
    const text = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: res.status, body, text };
  }
  async post(path: string, data: unknown = {}, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
    const res = await fetch(`${this.base()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: this.#cookieHeader(), ...headers },
      body: JSON.stringify(data),
    });
    this.#store(res);
    return { status: res.status, body: await res.json() };
  }
}

const CODES = { admin: 'gw-admin-71x', desk: 'desk-k3y9', official: 'ref-q8w2', scorer: 'scr-5t7u' };
const TEAMS_CSV = ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n');

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'fieldside-aio-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

async function boot(name: string, extra: { packs?: PackRegistry; machineDir?: string; dataDir?: string } = {}): Promise<RunningCore> {
  return startCore(
    {
      dataDir: extra.dataDir ?? join(root, name, 'data'),
      machineDir: extra.machineDir ?? join(root, name, 'machine'),
      surfacesDir: null,
      uiDir: null,
      host: '127.0.0.1',
      port: 0,
      eventKey: 'shop-scrimmage',
      program: 'ftc',
      version: 'test',
    },
    { scryptN: 1024, ...(extra.packs ? { packs: extra.packs } : {}) },
  );
}

/** Sets codes, the event, all-in-one mode, teams, and a published schedule. Returns signed-in devices. */
async function setUp(core: RunningCore, opts: { matchesPerTeam?: number; backupDir?: string } = {}) {
  const base = () => `http://127.0.0.1:${core.port}`;
  const admin = new Device(base);
  expect((await admin.post('/api/codes/set', { role: 'admin', code: CODES.admin })).status).toBe(200);
  for (const role of ['desk', 'official', 'scorer'] as const) expect((await admin.post('/api/codes/set', { role, code: CODES[role] })).status).toBe(200);
  const settings = await admin.post('/api/event/settings', {
    eventKey: 'shop-scrimmage',
    name: 'Shop scrimmage',
    programId: 'ftc',
    seasonPackId: 'demo-fictional-ftc',
    hostKind: 'groundworkInHouse',
    fields: [{ fieldId: '1', label: 'Field 1' }],
  });
  expect(settings.status).toBe(200);
  expect((await admin.post('/api/event/mode', { fieldMode: 'allInOne', reason: 'No field system at this scrimmage.' })).status).toBe(200);
  expect((await admin.post('/api/teams/import', { csv: TEAMS_CSV })).body.result.count).toBe(8);
  if (opts.backupDir) expect((await admin.post('/api/backup/location', { path: opts.backupDir, label: 'USB drive' })).status).toBe(200);
  const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: opts.matchesPerTeam ?? 3, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 20000 });
  expect(gen.status).toBe(200);
  const pub = await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true });
  expect(pub.status).toBe(200);

  const desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODES.desk })).status).toBe(200);
  const ref = new Device(base);
  expect((await ref.post('/api/session/sign-in', { role: 'official', code: CODES.official })).status).toBe(200);
  expect((await ref.post('/api/session/sign-in', { role: 'desk', code: CODES.desk })).body.roles).toEqual(['official', 'desk']);
  const tablets = Object.fromEntries(
    await Promise.all(
      ['red', 'blue', 'field'].map(async (st) => {
        const t = new Device(base);
        expect((await t.post('/api/session/sign-in', { role: 'scorer', code: CODES.scorer })).status).toBe(200);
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
    const r = await d.tablets[st].post('/api/score/entry', { matchKey, stationId: st, device: `tablet-${st}`, seq: next(st), values });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const c = await d.ref.post('/api/review/commit', { matchKey });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  if (post) expect((await d.desk.post('/api/match/post', { matchKey })).status).toBe(200);
}

describe('roles and codes', () => {
  let core: RunningCore;
  beforeAll(async () => {
    core = await boot('codes');
  });
  afterAll(async () => {
    await core.close();
  });

  it('ships with no codes: only the admin code can be set first, only on this computer', async () => {
    const d = new Device(() => `http://127.0.0.1:${core.port}`);
    const s = await d.get('/api/session');
    expect(s.body.firstRun).toBe(true);
    expect(s.body.roles).toEqual([]);
    expect((await d.post('/api/codes/set', { role: 'desk', code: 'desk-k3y9' })).body.says).toMatch(/no codes yet/);
    expect((await d.post('/api/event/settings', { name: 'x' })).status).toBe(401);
    const weak = await d.post('/api/codes/set', { role: 'admin', code: '12345678' });
    expect(weak.status).toBe(422);
    expect(weak.body.problems.join(' ')).toMatch(/straight run/);
    expect((await d.post('/api/codes/set', { role: 'admin', code: 'short' })).body.problems.join(' ')).toMatch(/at least 8/);
    expect((await d.post('/api/codes/set', { role: 'admin', code: CODES.admin })).status).toBe(200);
    expect((await d.get('/api/session')).body.roles).toEqual(['admin']);
    expect((await d.post('/api/codes/set', { role: 'desk', code: CODES.admin })).body.problems.join(' ')).toMatch(/already the Admin code/);
    expect((await d.post('/api/codes/set', { role: 'scorer', code: CODES.scorer })).status).toBe(200);
    // No code value ever reaches the log or the event folder.
    const log = readFileSync(core.log.file, 'utf8');
    expect(log).not.toContain(CODES.admin);
    expect(log).not.toContain(CODES.scorer);
    expect(log).toContain('"section":"codes"');
  });

  it('refuses codes from another site, and in anything but a JSON POST', async () => {
    const d = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await d.post('/api/session/sign-in', { role: 'scorer', code: CODES.scorer }, { origin: 'http://evil.example' })).status).toBe(403);
    const form = await fetch(`http://127.0.0.1:${core.port}/api/session/sign-in`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'role=scorer&code=x' });
    expect(form.status).toBe(415);
    const query = await fetch(`http://127.0.0.1:${core.port}/api/session/sign-in?role=scorer&code=${CODES.scorer}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(query.status).toBe(422);
  });

  it('locks one device at one door after five wrong codes, and only that device', async () => {
    const base = () => `http://127.0.0.1:${core.port}`;
    const a = new Device(base);
    for (let i = 0; i < 4; i += 1) expect((await a.post('/api/session/sign-in', { role: 'scorer', code: 'wrong-code' })).status).toBe(401);
    const fifth = await a.post('/api/session/sign-in', { role: 'scorer', code: 'wrong-code' });
    expect(fifth.body.says).toMatch(/locked at this door for 60 seconds/);
    expect((await a.post('/api/session/sign-in', { role: 'scorer', code: CODES.scorer })).status).toBe(423);
    const b = new Device(base);
    expect((await b.post('/api/session/sign-in', { role: 'scorer', code: CODES.scorer })).status).toBe(200);
    const admin = new Device(base);
    expect((await admin.post('/api/session/sign-in', { role: 'admin', code: CODES.admin })).status).toBe(200);
    const list = await admin.get('/api/codes/lockouts');
    expect(list.body.lockouts).toHaveLength(1);
    const { device, door } = list.body.lockouts[0];
    expect((await admin.post('/api/codes/lockouts/clear', { device, door })).status).toBe(200);
    expect((await a.post('/api/session/sign-in', { role: 'scorer', code: CODES.scorer })).status).toBe(200);
  }, 20_000);

  it('signs out every session that used a code when the code changes', async () => {
    const base = () => `http://127.0.0.1:${core.port}`;
    const tablet = new Device(base);
    await tablet.post('/api/session/sign-in', { role: 'scorer', code: CODES.scorer });
    expect((await tablet.get('/api/session')).body.roles).toEqual(['scorer']);
    const admin = new Device(base);
    await admin.post('/api/session/sign-in', { role: 'admin', code: CODES.admin });
    expect((await admin.post('/api/codes/set', { role: 'scorer', code: 'new-scr-8k' })).status).toBe(200);
    expect((await tablet.get('/api/session')).body.roles).toEqual([]);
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
    expect(r.body.says).toMatch(/Not signed in: red, blue, field/);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1', override: true })).status).toBe(403);
    expect((await d.desk.post('/api/match/unload', { matchKey: 'qm1' })).status).toBe(200);
  });

  it('keeps every scorer entry through a dropped connection, with none counted twice', async () => {
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
    expect(core.state().matches.byKey.qm1!.state).toBe('running');
    expect(core.state().matches.byKey.qm1!.period).toBe('auto');
    expect((await d.desk.post('/api/match/end', { matchKey: 'qm1' })).status).toBe(200);

    const send = (st: 'red' | 'blue' | 'field', seq: number, values: Record<string, unknown>) =>
      d.tablets[st].post('/api/score/entry', { matchKey: 'qm1', stationId: st, device: `tablet-${st}`, seq, values });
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
    expect(blocked.body.problems[0]).toMatch(/Waiting for field/);
    expect((await d.ref.post('/api/review/lost', { matchKey: 'qm1', stationId: 'field', reason: 'Tablet battery died; no field elements scored.' })).status).toBe(200);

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
    expect(final).toMatchObject({ source: 'fieldside', confidence: 'authoritative', visibility: 'public', data: { official: true } });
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
    const r = await d.admin.post('/api/event/mode', { fieldMode: 'linked', reason: 'Testing the refusal.' });
    expect(r.status).toBe(409);
    expect(r.body.says).toMatch(/match qm2 is loaded on the field/);
  });

  it('asks for a second confirmation for a correction after the next match started, naming what it changes', async () => {
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm2' })).status).toBe(200);
    const first = await d.ref.post('/api/correction', { matchKey: 'qm1', values: { 's.blue.minorFouls': 0, 's.blue.teleopGears': 9 }, reason: 'Video showed no pin and 4 more blue gears.' });
    expect(first.status).toBe(409);
    expect(first.body.says).toMatch(/qm2 has already started/);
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
    // Rankings re-derive: blue's teams now lead.
    const blueTeams = s.scoring.results.qm1!.sides.find((x) => x.id === 'blue')!.teams;
    expect(blueTeams).toContain(s.rankings.standings!.rows[0]!.team);
    expect((await d.ref.post('/api/dispute', { matchKey: 'qm1', team: blueTeams[0], state: 'corrected' })).status).toBe(200);
    expect((await d.desk.post('/api/match/end', { matchKey: 'qm2' })).status).toBe(200);
  });

  it('exports results, rankings, the corrections report, and a JSON bundle with the log', async () => {
    const results = await d.desk.get('/api/export/results.csv');
    expect(results.status).toBe(200);
    expect(results.text).toContain('Results recorded by Fieldside for this event');
    expect(results.text).toContain('s.red.autoGears');
    const corrections = await d.desk.get('/api/export/corrections.csv');
    expect(corrections.text).toContain('Video showed no pin');
    expect(corrections.text).toContain('dispute');
    const bundle = await d.desk.get('/api/export/bundle.json');
    expect(bundle.body.recordLine).toBe('Results recorded by Fieldside for this event');
    expect(bundle.body.log.some((e: { type: string }) => e.type === 'score.corrected')).toBe(true);
    expect(JSON.stringify(bundle.body)).not.toContain(CODES.admin);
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
    expect(pub.body.teams['99901'].displayName).toBe('Fixture Team 1');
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
    const second = await boot('drill2', { dataDir: restoredDir });
    expect(Date.now() - t0).toBeLessThan(5 * 60_000);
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
    await admin.post('/api/codes/set', { role: 'admin', code: CODES.admin });
    await admin.post('/api/codes/set', { role: 'desk', code: CODES.desk });
    const desk = new Device(base);
    await desk.post('/api/session/sign-in', { role: 'desk', code: CODES.desk });
    expect((await desk.post('/api/match/post', { matchKey: 'qm2' })).status).toBe(200);
    const refused = await desk.post('/api/match/load', { matchKey: 'qm3' });
    expect(refused.body.says).toMatch(/rebuilt from a backup/);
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
