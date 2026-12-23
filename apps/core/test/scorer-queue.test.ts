/**
 * Scorer stations bound to one tablet, and refusals a tablet can act on.
 * A station belongs to the device that last sent for it; another device is
 * refused with 'stationTaken' until the first goes quiet for 30 s and the other
 * sends an entry, or the desk frees it. Presence alone never moves a station, so
 * a tablet back from a Wi-Fi gap keeps its own. A duplicate always answers 200,
 * and Stop All never waits on any of this. Every refusal a scorer tablet sees
 * carries a code.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../src/core.js';
import { CLAIM_LIVE_MS } from '../src/allinone/engine.js';
import { Device } from './device.js';

const CODES = { admin: 'gw-admin-71x', desk: 'desk-k3y9', official: 'ref-q8w2', scorer: 'scr-5t7u' };
const TEAMS_CSV = ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n');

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

/** Moves the core's clock forward, so a claim can lapse without a real wait. */
let skew = 0;
let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'openarena-scorer-queue-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

async function boot(name: string): Promise<RunningCore> {
  return startCore(
    {
      dataDir: join(root, name, 'data'),
      settingsDir: join(root, name, 'machine'),
      lan: false,
      surfacesDir: null,
      uiDir: null,
      host: '127.0.0.1',
      port: 0,
      eventKey: 'shop-scrimmage',
      program: 'ftc',
      version: 'test',
    },
    { loopbackIsDesk: false, now: () => new Date(Date.now() + skew) },
  );
}

/** Codes, the event, teams, a published schedule, a desk device, and one scorer device per station. */
async function setUp(core: RunningCore, now = () => core) {
  const base = () => `http://127.0.0.1:${now().port}`;
  const admin = new Device(base);
  expect((await admin.post('/api/wizard/admin-code', { code: CODES.admin, confirm: CODES.admin })).status).toBe(200);
  for (const role of ['desk', 'official', 'scorer'] as const) {
    expect((await admin.post('/api/codes/set', { role, code: CODES[role], confirm: CODES[role], adminCode: CODES.admin })).status).toBe(200);
  }
  expect((await admin.post('/api/event/settings', { settings: EVENT_SETTINGS })).status).toBe(200);
  expect((await admin.post('/api/wizard/finish')).status).toBe(200);
  expect((await admin.post('/api/teams/import', { csv: TEAMS_CSV })).body.imported).toBe(8);
  const gen = await admin.post('/api/schedule/generate', { matchesPerTeam: 3, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
  expect(gen.status).toBe(200);
  expect((await admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);
  const desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODES.desk })).status).toBe(200);
  const scorer = async () => {
    const t = new Device(base);
    expect((await t.post('/api/session/sign-in', { role: 'scorer', code: CODES.scorer })).status).toBe(200);
    return t;
  };
  const tablets = { red: await scorer(), blue: await scorer(), field: await scorer() };
  return { base, admin, desk, tablets, scorer };
}

async function presence(tablets: Record<string, Device>) {
  for (const [st, t] of Object.entries(tablets)) expect((await t.post('/api/score/presence', { stationId: st })).status).toBe(200);
}

describe('a scorer station bound to one tablet', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  let b: Device;
  beforeAll(async () => {
    skew = 0;
    core = await boot('binding');
    d = await setUp(core);
    b = await d.scorer();
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
  });
  afterAll(async () => {
    skew = 0;
    await core.close();
  });

  it('refuses a second tablet with stationTaken, and keeps only the first tablet\'s entry', async () => {
    const a = d.tablets.red;
    const logged = await a.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-a', seq: 5, values: {} });
    expect(logged.status, JSON.stringify(logged.body)).toBe(200);
    expect(logged.body.result.duplicate).toBe(false);
    const hb = await b.post('/api/score/presence', { stationId: 'red' });
    expect(hb.status).toBe(409);
    expect(hb.body.code).toBe('stationTaken');
    expect(hb.body.says).toMatch(/Another tablet is already the Red scorer/);
    const entry = await b.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-b', seq: 1, values: {} });
    expect(entry.status).toBe(409);
    expect(entry.body.code).toBe('stationTaken');
    expect(core.state().scoring.entries.qm1?.red?.rev).toBe(1);
    expect(core.state().scoring.entries.qm1?.red?.seq).toBe(5);
    const theirs = await b.get('/api/score/context?station=red');
    expect(theirs.body.stationClaim).toBe('other');
    expect(theirs.body.stationSays).toMatch(/Another tablet is already the Red scorer/);
    const mine = await a.get('/api/score/context?station=red');
    expect(mine.body.stationClaim).toBe('mine');
    expect(mine.body.stationSays).toBeNull();
  });

  it('shows the console the claim, and Stop All answers as it always does', async () => {
    const view = await d.desk.get('/api/match/console?match=qm1');
    const red = view.body.stations.find((s: { stationId: string }) => s.stationId === 'red');
    expect(red).toMatchObject({ claimed: true, contested: true });
    const res = await fetch(`${d.base()}/api/robot/stop-all`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect([401, 403, 409]).not.toContain(res.status);
    expect(res.status).toBe(200);
  });

  it('never gives the station for an entry it refuses, and still answers a duplicate', async () => {
    skew += CLAIM_LIVE_MS + 1_000;
    expect((await b.post('/api/score/presence', { stationId: 'red' })).status).toBe(200);
    expect((await b.get('/api/score/context?station=red')).body.stationClaim).toBe('free');
    // Stop All above closed entries, so a new entry is refused too, and a refused entry never takes the station.
    const resent = await b.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-b', seq: 1, values: {} });
    expect(resent.body.code).toBe('staleEntry');
    const closed = await b.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-b', seq: 2, values: {} });
    expect(closed.status).toBe(409);
    expect(closed.body.code).toBe('entriesClosed');
    expect((await b.get('/api/score/context?station=red')).body.stationClaim).toBe('free');
    // The holder is still here, whatever its entry gets, so the station stays with it.
    const a = d.tablets.red;
    const late = await a.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-a', seq: 6, values: {} });
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('entriesClosed');
    expect((await a.get('/api/score/context?station=red')).body.stationClaim).toBe('mine');
    expect((await b.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-b', seq: 3, values: {} })).body.code).toBe('stationTaken');
    const dup = await a.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-a', seq: 5, values: {} });
    expect(dup.status, JSON.stringify(dup.body)).toBe(200);
    expect(dup.body.result.duplicate).toBe(true);
  });

  it('lets the desk free a station, and logs it', async () => {
    const view = await d.desk.get('/api/match/console?match=qm1');
    expect(view.body.stations.find((s: { stationId: string }) => s.stationId === 'red')).toMatchObject({ claimed: true, contested: true });
    const freed = await d.desk.post('/api/score/release', { stationId: 'red' });
    expect(freed.status, JSON.stringify(freed.body)).toBe(200);
    expect(freed.body.says).toMatch(/The Red scorer station is free\./);
    const logged = [...core.log.events].reverse().find((e) => e.type === 'desk.config.changed' && (e.data as { section?: string }).section === 'scorerStation');
    expect(logged?.data).toMatchObject({ section: 'scorerStation', byRole: 'desk', stationId: 'red', action: 'released' });
    const again = await d.desk.post('/api/score/release', { stationId: 'red' });
    expect(again.status).toBe(200);
    expect(again.body.says).toMatch(/No tablet holds the Red scorer station\./);
    expect((await d.tablets.red.post('/api/score/presence', { stationId: 'red' })).status).toBe(200);
    expect((await b.post('/api/score/release', { stationId: 'red' })).status).toBe(403);
    expect((await d.desk.post('/api/score/release', { stationId: 'nowhere' })).status).toBe(404);
    expect((await d.desk.post('/api/score/release', {})).status).toBe(422);
  });

  it('lets one tablet hold several stations', async () => {
    skew += CLAIM_LIVE_MS + 1_000;
    const c = await d.scorer();
    for (const st of ['red', 'blue', 'red']) expect((await c.post('/api/score/presence', { stationId: st })).status).toBe(200);
  });

  it('shows what each tablet holds on the console, as whole numbers', async () => {
    skew += CLAIM_LIVE_MS + 1_000;
    const t = d.tablets.blue;
    expect((await t.post('/api/score/presence', { stationId: 'blue', queued: 2, held: 1 })).status).toBe(200);
    let view = await d.desk.get('/api/match/console?match=qm1');
    expect(view.body.stations.find((s: { stationId: string }) => s.stationId === 'blue')).toMatchObject({ queued: 2, held: 1 });
    expect((await t.post('/api/score/presence', { stationId: 'blue', queued: 'x', held: -5 })).status).toBe(200);
    view = await d.desk.get('/api/match/console?match=qm1');
    expect(view.body.stations.find((s: { stationId: string }) => s.stationId === 'blue')).toMatchObject({ queued: 0, held: 0 });
  });
});

describe('a tablet back from a Wi-Fi gap', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  let b: Device;
  const red = async () => (await d.desk.get('/api/match/console?match=qm1')).body.stations.find((s: { stationId: string }) => s.stationId === 'red');
  beforeAll(async () => {
    skew = 0;
    core = await boot('gap');
    d = await setUp(core);
    b = await d.scorer();
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
  });
  afterAll(async () => {
    skew = 0;
    await core.close();
  });

  it('keeps the station for its own tablet across a Wi-Fi gap while another only heartbeats', async () => {
    const a = d.tablets.red;
    expect((await b.post('/api/score/presence', { stationId: 'red' })).status).toBe(409);
    // The red tablet is off Wi-Fi for 45 s; the spare keeps sending presence every 5 s.
    skew += CLAIM_LIVE_MS + 1_000;
    for (let i = 0; i < 3; i++) {
      const hb = await b.post('/api/score/presence', { stationId: 'red' });
      expect(hb.status, JSON.stringify(hb.body)).toBe(200);
      expect(hb.body.result.known).toBe(true);
      expect(await red()).toMatchObject({ claimed: false, contested: false });
      skew += 5_000;
    }
    const back = await a.post('/api/score/presence', { stationId: 'red' });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect((await a.get('/api/score/context?station=red')).body.stationClaim).toBe('mine');
    const spare = await b.post('/api/score/presence', { stationId: 'red' });
    expect(spare.status).toBe(409);
    expect(spare.body.code).toBe('stationTaken');
    expect(spare.body.says).toBe('Another tablet is already the Red scorer. If that tablet is off, this one takes over once it sends an entry after 30 s of quiet, or the desk can free the station on Matches.');
    const entry = await a.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-a', seq: 1, values: {} });
    expect(entry.status, JSON.stringify(entry.body)).toBe(200);
  });

  it('another tablet takes over only by sending an entry after 30 s', async () => {
    const a = d.tablets.red;
    skew += CLAIM_LIVE_MS + 1_000;
    expect((await b.post('/api/score/presence', { stationId: 'red' })).status).toBe(200);
    const took = await b.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-b', seq: 1, values: {} });
    expect(took.status, JSON.stringify(took.body)).toBe(200);
    expect(core.state().scoring.entries.qm1?.red?.rev).toBe(2);
    expect(await red()).toMatchObject({ claimed: true, contested: false });
    const hb = await a.post('/api/score/presence', { stationId: 'red' });
    expect(hb.status).toBe(409);
    expect(hb.body.code).toBe('stationTaken');
    const refused = await a.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-a', seq: 2, values: {} });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('stationTaken');
    expect(core.state().scoring.entries.qm1?.red?.rev).toBe(2);
    expect(await red()).toMatchObject({ claimed: true, contested: true });
    expect((await a.get('/api/score/context?station=red')).body.stationClaim).toBe('other');
    expect((await b.get('/api/score/context?station=red')).body.stationClaim).toBe('mine');
  });

  it('a freed station goes to the next presence', async () => {
    const a = d.tablets.red;
    const freed = await d.desk.post('/api/score/release', { stationId: 'red' });
    expect(freed.status, JSON.stringify(freed.body)).toBe(200);
    expect(freed.body.result.released).toBe(true);
    expect(await red()).toMatchObject({ claimed: false, contested: false });
    expect((await a.post('/api/score/presence', { stationId: 'red' })).status).toBe(200);
    expect((await a.get('/api/score/context?station=red')).body.stationClaim).toBe('mine');
    const late = await b.post('/api/score/presence', { stationId: 'red' });
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('stationTaken');
  });
});

describe('an old entry never takes a station or replaces a newer one', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  let b: Device;
  const send = (t: Device, device: string, seq: number, gears: number, extra: Record<string, unknown> = {}) =>
    t.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device, seq, values: { 's.red.autoGears': gears }, ...extra });
  const gears = () => core.state().scoring.entries.qm1?.red?.flat?.['s.red.autoGears'];
  beforeAll(async () => {
    skew = 0;
    core = await boot('stale');
    d = await setUp(core);
    b = await d.scorer();
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
  });
  afterAll(async () => {
    skew = 0;
    await core.close();
  });

  it('refuses the same entry again after 30 s of quiet, whatever the tablet clock says', async () => {
    const a = d.tablets.red;
    const old = { enteredAt: '2030-01-01T00:00:00.000Z' };
    expect((await send(b, 'tablet-b', 1, 1, old)).body.code).toBe('stationTaken');
    expect((await send(a, 'tablet-a', 1, 5)).status).toBe(200);
    skew += CLAIM_LIVE_MS + 1_000;
    const again = await send(b, 'tablet-b', 1, 1, old);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('staleEntry');
    expect(again.body.says).toBe('Another tablet has been the Red scorer since this entry was made. Check the values, then tap Send again, or discard the entry.');
    expect(gears()).toBe(5);
    // The station stays with its own tablet.
    expect((await send(a, 'tablet-a', 2, 6)).status).toBe(200);
    expect((await a.get('/api/score/context?station=red')).body.stationClaim).toBe('mine');
  });

  it('refuses an entry made before the other tablet sent, even on its first try, and takes it once a person sends it again', async () => {
    const a = d.tablets.red;
    // The spare was off Wi-Fi: it last saw revision 1, and the desk now has 2.
    skew += CLAIM_LIVE_MS + 1_000;
    const late = await send(b, 'tablet-b', 2, 1, { seenRev: 1 });
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('staleEntry');
    expect(gears()).toBe(6);
    expect((await a.post('/api/score/presence', { stationId: 'red' })).status).toBe(200);
    // Send again carries a new number and the revision the tablet sees now.
    const ctx = (await b.get('/api/score/context?station=blue')).body.matches.find((m: { matchKey: string }) => m.matchKey === 'qm1');
    expect(ctx.revs).toEqual({ red: 2 });
    // What a spare needs to follow the other tablet: its values, their revision, and whose they are.
    const mine = (await b.get('/api/score/context?station=red')).body.matches.find((m: { matchKey: string }) => m.matchKey === 'qm1').myEntry;
    expect(mine).toMatchObject({ rev: 2, device: 'tablet-a', flat: { 's.red.autoGears': 6 } });
    skew += CLAIM_LIVE_MS + 1_000;
    expect((await send(b, 'tablet-b', 3, 7, { seenRev: ctx.revs.red })).status).toBe(200);
    expect(gears()).toBe(7);
  });

  it('refuses an old entry on a station the desk freed, and never holds up a tablet behind its own entries', async () => {
    const a = d.tablets.red;
    expect((await d.desk.post('/api/score/release', { stationId: 'red' })).status).toBe(200);
    const old = await send(a, 'tablet-a', 3, 1, { seenRev: 2 });
    expect(old.body.code).toBe('staleEntry');
    expect(gears()).toBe(7);
    // Two quick taps: the second was made before the tablet saw the first one's revision.
    expect((await send(b, 'tablet-b', 4, 8, { seenRev: 3 })).status).toBe(200);
    expect((await send(b, 'tablet-b', 5, 9, { seenRev: 3 })).status).toBe(200);
    expect(gears()).toBe(9);
  });
});

describe('an entry the desk can never save', () => {
  it('leaves the station with the tablet that is scoring, for a closed match, an earlier run, a wrong match, or bad values', async () => {
    skew = 0;
    const core = await boot('never-saved');
    try {
      const d = await setUp(core);
      const a = d.tablets.red;
      const b = await d.scorer();
      const send = (t: Device, device: string, matchKey: string, seq: number, extra: Record<string, unknown> = {}) =>
        t.post('/api/score/entry', { matchKey, stationId: 'red', device, seq, values: { 's.red.autoGears': seq }, ...extra });
      const play = async (matchKey: string) => {
        expect((await d.desk.post('/api/match/load', { matchKey })).status).toBe(200);
        await presence(d.tablets);
        expect((await d.desk.post('/api/match/start', { matchKey })).status).toBe(200);
      };
      expect((await d.desk.post('/api/session/sign-in', { role: 'official', code: CODES.official })).status).toBe(200);
      await play('qm1');
      const firstRun = core.state().matches.byKey.qm1!.startedAt!;
      expect((await send(a, 'tablet-a', 'qm1', 1)).status).toBe(200);
      expect((await d.desk.post('/api/match/abort', { matchKey: 'qm1' })).status).toBe(200);
      expect((await d.desk.post('/api/match/unload', { matchKey: 'qm1' })).status).toBe(200);
      await play('qm2');
      expect((await send(a, 'tablet-a', 'qm2', 2)).status).toBe(200);

      // Each time the scoring tablet is off Wi-Fi for 31 s, the spare's old entry arrives, and the spare keeps checking in.
      const refusedAndHarmless = async (code: string, sendOld: () => Promise<{ status: number; body: { code?: string } }>, live: string, seq: number) => {
        skew += CLAIM_LIVE_MS + 1_000;
        expect((await sendOld()).body.code).toBe(code);
        expect((await b.post('/api/score/presence', { stationId: 'red' })).status).toBe(200);
        expect((await b.get('/api/score/context?station=red')).body.stationClaim).toBe('free');
        const next = await send(a, 'tablet-a', live, seq);
        expect(next.status, `${code}: ${JSON.stringify(next.body)}`).toBe(200);
        expect(core.state().scoring.entries[live]?.red?.flat?.['s.red.autoGears']).toBe(seq);
      };
      await refusedAndHarmless('entriesClosed', () => send(b, 'tablet-b', 'qm1', 1, { seenRev: 1 }), 'qm2', 3);
      await refusedAndHarmless('unknownMatch', () => send(b, 'tablet-b', 'qm999', 2), 'qm2', 4);
      await refusedAndHarmless('badEntry', () => send(b, 'tablet-b', 'qm2', 3, { values: { 's.red.autoGears': 'lots' } }), 'qm2', 5);

      expect((await d.desk.post('/api/match/abort', { matchKey: 'qm2' })).status).toBe(200);
      expect((await d.desk.post('/api/match/unload', { matchKey: 'qm2' })).status).toBe(200);
      await play('qm1');
      expect(core.state().matches.byKey.qm1!.startedAt).not.toBe(firstRun);
      expect((await send(a, 'tablet-a', 'qm1', 6)).status).toBe(200);
      await refusedAndHarmless('earlierRun', () => send(b, 'tablet-b', 'qm1', 4, { startedAt: firstRun, seenRev: 1 }), 'qm1', 7);
    } finally {
      skew = 0;
      await core.close();
    }
  }, 30_000);
});

describe('scorer stations across a core restart', () => {
  it('keeps the station for the tablet that was scoring, until it is freed', async () => {
    skew = 0;
    let core = await boot('restart');
    try {
      const d = await setUp(core, () => core);
      const a = d.tablets.red;
      const b = await d.scorer();
      expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
      await presence(d.tablets);
      expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
      expect((await a.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-a', seq: 1, values: {} })).status).toBe(200);
      await core.close();
      core = await boot('restart');
      expect(core.state().matches.byKey.qm1?.state).toBe('running');
      // The spare is back first. The holder has the usual 30 s to come back, so neither a check in nor an entry takes its station.
      expect((await b.post('/api/score/presence', { stationId: 'red' })).body.code).toBe('stationTaken');
      expect((await b.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-b', seq: 1, values: {}, seenRev: 1 })).body.code).toBe('stationTaken');
      const final = await a.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-a', seq: 2, values: {}, final: true });
      expect(final.status, JSON.stringify(final.body)).toBe(200);
      // A holder that stays quiet for 30 s after a restart loses the station to a new entry, as always.
      await core.close();
      core = await boot('restart');
      skew += CLAIM_LIVE_MS + 1_000;
      expect((await b.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-b', seq: 2, values: {}, seenRev: 2 })).status).toBe(200);
      expect((await a.post('/api/score/presence', { stationId: 'red' })).body.code).toBe('stationTaken');
      // A station the desk freed stays free across a restart.
      const desk = d.desk;
      expect((await desk.post('/api/score/release', { stationId: 'red' })).status).toBe(200);
      await core.close();
      core = await boot('restart');
      expect((await b.post('/api/score/presence', { stationId: 'red' })).status).toBe(200);
      expect((await b.get('/api/score/context?station=red')).body.stationClaim).toBe('mine');
    } finally {
      skew = 0;
      await core.close();
    }
    // Four core starts.
  }, 30_000);
});

describe('refusal codes on scorer replies', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  beforeAll(async () => {
    skew = 0;
    core = await boot('codes');
    d = await setUp(core);
  });
  afterAll(async () => {
    await core.close();
  });

  it('tags each refusal with a code', async () => {
    const red = d.tablets.red;
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    const closed = await red.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-red', seq: 1, values: {} });
    expect(closed.status).toBe(409);
    expect(closed.body.code).toBe('entriesClosed');
    const unknownMatch = await red.post('/api/score/entry', { matchKey: 'qm999', stationId: 'red', device: 'tablet-red', seq: 2, values: {} });
    expect(unknownMatch.status).toBe(404);
    expect(unknownMatch.body.code).toBe('unknownMatch');
    const unknownStation = await red.post('/api/score/entry', { matchKey: 'qm1', stationId: 'nowhere', device: 'tablet-red', seq: 3, values: {} });
    expect(unknownStation.status).toBe(404);
    expect(unknownStation.body.code).toBe('unknownStation');
    const hb = await red.post('/api/score/presence', { stationId: 'nowhere' });
    expect(hb.status).toBe(404);
    expect(hb.body.code).toBe('unknownStation');

    await presence(d.tablets);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
    const bad = await red.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-red', seq: 4, values: { 's.red.autoGears': 'lots' } });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('badEntry');
    expect(bad.body.problems.length).toBeGreaterThan(0);
    const noSeq = await red.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-red', values: {} });
    expect(noSeq.status).toBe(422);
    expect(noSeq.body.code).toBe('badEntry');
  });

  it('tags an entry from an earlier run of a replayed match', async () => {
    const red = d.tablets.red;
    const first = core.state().matches.byKey.qm1!.startedAt!;
    expect(core.engine.stopAllAborts('desk').aborted).toEqual(['qm1']);
    expect((await d.desk.post('/api/session/sign-in', { role: 'official', code: CODES.official })).status).toBe(200);
    expect((await d.desk.post('/api/match/unload', { matchKey: 'qm1' })).status).toBe(200);
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 5));
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/start', { matchKey: 'qm1' })).status).toBe(200);
    const stale = await red.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-red', seq: 10, values: {}, startedAt: first });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('earlierRun');
    expect(stale.body.says).toBe('This entry is from an earlier run of Qualification 1. Enter it again for this run.');
  });

  it('never tags a sign-in refusal, so the tablet asks for the code again', async () => {
    const stranger = new Device(d.base);
    const r = await stranger.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-x', seq: 1, values: {} });
    expect(r.status).toBe(401);
    expect(r.body.code).toBeUndefined();
  });
});

describe('the review starts on its own', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  beforeAll(async () => {
    skew = 0;
    core = await boot('auto-review');
    d = await setUp(core);
  });
  afterAll(async () => {
    await core.close();
  });

  let seq = 0;
  const send = (st: 'red' | 'blue' | 'field', matchKey: string, extra: Record<string, unknown> = {}) =>
    d.tablets[st].post('/api/score/entry', { matchKey, stationId: st, device: `tablet-${st}`, seq: (seq += 1), values: {}, final: true, ...extra });
  const stateOf = (matchKey: string) => core.state().matches.byKey[matchKey]!.state;
  const begun = (matchKey: string) => core.log.events.filter((e) => e.type === 'score.review.started' && e.matchKey === matchKey);
  const play = async (matchKey: string) => {
    expect((await d.desk.post('/api/match/load', { matchKey })).status).toBe(200);
    await presence(d.tablets);
    expect((await d.desk.post('/api/match/start', { matchKey })).status).toBe(200);
  };

  it('when the last station sends final, on the public feed, and again after a send back', async () => {
    await play('qm1');
    expect((await d.desk.post('/api/match/end', { matchKey: 'qm1' })).status).toBe(200);
    for (const st of ['red', 'blue'] as const) expect((await send(st, 'qm1')).status).toBe(200);
    expect((await send('field', 'qm1', { final: false })).status).toBe(200);
    expect(stateOf('qm1')).toBe('scoring');
    expect((await send('field', 'qm1')).status).toBe(200);
    expect(stateOf('qm1')).toBe('underReview');
    expect(begun('qm1')).toMatchObject([{ visibility: 'public', by: 'core' }]);
    // Asking for a review that is already on changes nothing.
    expect((await d.desk.post('/api/review/start', { matchKey: 'qm1' })).status).toBe(200);
    expect(begun('qm1')).toHaveLength(1);
    expect((await d.desk.post('/api/review/return', { matchKey: 'qm1', reason: 'Recount Red.' })).status).toBe(200);
    expect(stateOf('qm1')).toBe('scoring');
    for (const st of ['red', 'blue'] as const) expect((await send(st, 'qm1', { returns: 1 })).status).toBe(200);
    expect(stateOf('qm1')).toBe('scoring');
    expect((await send('field', 'qm1', { returns: 1 })).status).toBe(200);
    expect(stateOf('qm1')).toBe('underReview');
  });

  it('and still takes a corrected entry until the commit, which waits for its final', async () => {
    expect((await send('red', 'qm1', { values: { 's.red.autoGears': 1 }, final: false, returns: 1 })).status).toBe(200);
    expect((await d.desk.post('/api/review/commit', { matchKey: 'qm1' })).body.problems).toEqual([expect.stringContaining('Waiting for Red scorer to send final.')]);
    expect((await send('red', 'qm1', { values: { 's.red.autoGears': 2 }, returns: 1 })).status).toBe(200);
    expect((await d.desk.post('/api/review/commit', { matchKey: 'qm1' })).status).toBe(200);
    expect(core.state().scoring.results.qm1!.sides[0]!.score).toBeGreaterThan(0);
    expect((await send('red', 'qm1', { returns: 1 })).body.code).toBe('entriesClosed');
    expect((await d.desk.post('/api/match/post', { matchKey: 'qm1' })).status).toBe(200);
  });

  it('when the last station is marked lost, and that station can still send its values', async () => {
    await play('qm2');
    // Finals that arrive just before the clock ends count once it has.
    for (const st of ['red', 'blue'] as const) expect((await send(st, 'qm2')).status).toBe(200);
    expect((await d.desk.post('/api/match/end', { matchKey: 'qm2' })).status).toBe(200);
    expect(stateOf('qm2')).toBe('scoring');
    expect((await d.desk.post('/api/review/lost', { matchKey: 'qm2', stationId: 'field', reason: 'Tablet broke' })).status).toBe(200);
    expect(stateOf('qm2')).toBe('underReview');
    expect((await send('field', 'qm2')).status).toBe(200);
    expect((await d.desk.post('/api/review/commit', { matchKey: 'qm2' })).status).toBe(200);
    expect((await d.desk.post('/api/match/post', { matchKey: 'qm2' })).status).toBe(200);
  });

  it('when a match ends with every final already in, and a failed write leaves the entry saved', async () => {
    await play('qm3');
    for (const st of ['red', 'blue', 'field'] as const) expect((await send(st, 'qm3')).status).toBe(200);
    expect(stateOf('qm3')).toBe('running');
    const real = core.log.append.bind(core.log);
    core.log.append = ((input: Parameters<typeof real>[0]) => {
      if (input.type === 'score.review.started') throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      return real(input);
    }) as typeof core.log.append;
    expect((await d.desk.post('/api/match/end', { matchKey: 'qm3' })).status).toBe(200);
    expect(stateOf('qm3')).toBe('scoring');
    core.log.append = real;
    expect((await send('red', 'qm3')).status).toBe(200);
    expect(stateOf('qm3')).toBe('underReview');
  });
});
