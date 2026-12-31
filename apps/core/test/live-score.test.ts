import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initialState } from '@openarena/domain';
import { canonicalize, type AnyEnvelope } from '@openarena/event-log';
import { startCore, type RunningCore } from '../src/core.js';
import { publicState } from '../src/http.js';
import { replay } from '../src/state/reduce.js';
import { LIVE_SCORE_GAP_MS, LiveScoreFeed, type LiveSides } from '../src/allinone/live-score.js';
import { MatchTimer } from '../src/allinone/match-timer.js';
import type { Engine } from '../src/allinone/engine.js';
import { Device } from './device.js';

const ev = (type: string, data: Record<string, unknown>) => ({ type, data }) as unknown as AnyEnvelope;

/** A feed with a fake clock, totals, and write. The write goes back through track(), as the bus does. */
function rig(startTotals: LiveSides | null = [{ id: 'red', score: 4, pieces: 1 }, { id: 'blue', score: 0, pieces: 0 }]) {
  let totals: LiveSides | null | (() => LiveSides | null) = startTotals;
  const reads: string[] = [];
  const writes: Array<{ k: string; sides: LiveSides }> = [];
  const feed: LiveScoreFeed = new LiveScoreFeed({
    totals: (k) => {
      reads.push(k);
      return typeof totals === 'function' ? totals() : totals;
    },
    write: (k, sides) => {
      writes.push({ k, sides });
      feed.track(ev('score.realtime', { matchKey: k, sides }));
    },
    now: () => Date.now(),
  });
  return { feed, reads, writes, set: (t: typeof totals) => (totals = t) };
}

const entry = (k = 'pm1') => ev('score.scorer.committed', { matchKey: k, side: 'red', rev: 1 });

describe('LiveScoreFeed', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes the first entry after 0 ms, and reads no totals inside the bus listener', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.feed.onEvent(entry());
    expect(r.reads).toEqual([]);
    expect(r.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.writes).toEqual([{ k: 'pm1', sides: [{ id: 'red', score: 4, pieces: 1 }, { id: 'blue', score: 0, pieces: 0 }] }]);
  });

  it('writes the score again when a stopped match is scored from what was played', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.feed.onEvent(ev('desk.match.resumed', { matchKey: 'pm1' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(r.writes).toHaveLength(1);
  });

  it('writes five entries inside a second once more, at the gap, with the latest totals', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.feed.onEvent(entry());
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 1; i <= 5; i += 1) {
      r.set([{ id: 'red', score: 4 + i }, { id: 'blue', score: i }]);
      r.feed.onEvent(entry());
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(r.writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(LIVE_SCORE_GAP_MS);
    expect(r.writes).toHaveLength(2);
    expect(r.writes[1]!.sides).toEqual([{ id: 'red', score: 9 }, { id: 'blue', score: 5 }]);
  });

  it('goes on after the gap when the clock of the computer is set back', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.feed.onEvent(entry());
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(Date.now() - 3_600_000);
    r.set([{ id: 'red', score: 60 }, { id: 'blue', score: 60 }]);
    r.feed.onEvent(entry());
    await vi.advanceTimersByTimeAsync(LIVE_SCORE_GAP_MS);
    expect(r.writes.at(-1)!.sides[0]!.score).toBe(60);
  });

  it('writes nothing when the totals did not change', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.feed.onEvent(entry());
    await vi.advanceTimersByTimeAsync(0);
    r.feed.onEvent(entry());
    await vi.advanceTimersByTimeAsync(LIVE_SCORE_GAP_MS * 2);
    expect(r.writes).toHaveLength(1);
  });

  it('match.committed cancels a pending update and keeps the last live score for the post', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.feed.onEvent(entry());
    await vi.advanceTimersByTimeAsync(0);
    const shown = r.feed.snapshot();
    r.set([{ id: 'red', score: 20 }, { id: 'blue', score: 0 }]);
    r.feed.onEvent(entry());
    r.feed.onEvent(ev('match.committed', { matchKey: 'pm1' }));
    await vi.advanceTimersByTimeAsync(LIVE_SCORE_GAP_MS * 2);
    expect(r.writes).toHaveLength(1);
    expect(r.feed.snapshot()).toEqual(shown);
  });

  it.each(['match.posted', 'match.aborted', 'match.loaded', 'match.unloaded', 'desk.practice.closed'])('%s cancels a pending update and drops the live score', async (type) => {
    vi.useFakeTimers();
    const r = rig();
    r.feed.onEvent(entry());
    await vi.advanceTimersByTimeAsync(0);
    expect(r.feed.snapshot()).toHaveProperty('pm1');
    r.set([{ id: 'red', score: 20 }, { id: 'blue', score: 0 }]);
    r.feed.onEvent(entry());
    r.feed.onEvent(ev(type, { matchKey: 'pm1' }));
    await vi.advanceTimersByTimeAsync(LIVE_SCORE_GAP_MS * 2);
    expect(r.writes).toHaveLength(1);
    expect(r.feed.snapshot()).toEqual({});
  });

  it('a totals read that throws never leaves the timer and writes nothing', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.set(() => {
      throw new Error('read failed');
    });
    r.feed.onEvent(entry());
    await expect(vi.advanceTimersByTimeAsync(0)).resolves.not.toThrow();
    expect(r.writes).toEqual([]);
  });

  it('stop() clears pending updates', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.feed.onEvent(entry());
    r.feed.stop();
    await vi.advanceTimersByTimeAsync(LIVE_SCORE_GAP_MS);
    expect(r.reads).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('track(score.realtime) seeds the snapshot', () => {
    const r = rig();
    r.feed.track(ev('score.realtime', { matchKey: 'qm3', sides: [{ id: 'red', score: 7 }, { id: 'blue', score: 2 }] }));
    expect(r.feed.snapshot()).toEqual({ qm3: [{ id: 'red', score: 7 }, { id: 'blue', score: 2 }] });
  });

  it('the match timer ignores a live score', () => {
    const timer = new MatchTimer({} as Engine, () => null);
    timer.onEvent(ev('score.realtime', { matchKey: 'pm1', sides: [] }));
    expect(timer.active).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The live score through a running core
// ---------------------------------------------------------------------------

/** The one admin code; every device signs in with it. */
const CODE = 'gw-admin-71x';
const TEAMS_CSV = ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n');

const settingsFor = (hostKind: string) => ({
  eventKey: 'shop-live',
  name: 'Shop live',
  shortName: 'Shop live',
  startDate: '2027-02-06',
  endDate: '2027-02-06',
  timeZone: 'America/Los_Angeles',
  programId: 'ftc',
  seasonPackId: 'demo-fictional-ftc',
  eventTier: 'standard',
  fieldSystemMode: 'allInOne',
  official: false,
  hostKind,
  hostName: 'Groundwork Robotics',
  fields: [{ fieldId: '1', label: 'Field 1' }],
});

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'openarena-live-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function boot(name: string, liveScoreGapMs = 50): Promise<RunningCore> {
  return startCore(
    { dataDir: join(root, name, 'data'), settingsDir: join(root, name, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'shop-live', program: 'ftc', version: 'test' },
    { loopbackIsDesk: false, liveScoreGapMs },
  );
}

async function setUp(core: RunningCore, hostKind = 'groundworkInHouse') {
  const base = () => `http://127.0.0.1:${core.port}`;
  const admin = new Device(base);
  expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
  expect((await admin.post('/api/event/settings', { settings: settingsFor(hostKind) })).status).toBe(200);
  expect((await admin.post('/api/wizard/finish')).status).toBe(200);
  expect((await admin.post('/api/teams/import', { csv: TEAMS_CSV })).body.imported).toBe(8);
  const desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
  const red = new Device(base);
  expect((await red.post('/api/session/sign-in', { role: 'scorer', code: CODE })).status).toBe(200);
  const viewer = new Device(base);
  return { admin, desk, red, viewer, base };
}

const realtime = (core: RunningCore, k: string) => core.log.events.filter((e) => e.type === 'score.realtime' && (e.data as { matchKey: string }).matchKey === k);

describe('the live score in a practice match', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;
  let seq = 0;

  beforeAll(async () => {
    core = await boot('practice');
    d = await setUp(core);
  });
  afterAll(async () => {
    await core.close();
  }, 60_000);

  it('writes side totals only, as public, and serves them in public state', async () => {
    const open = await d.desk.post('/api/practice/open', { sides: [{ id: 'red', teams: ['99901', '99902'] }, { id: 'blue', teams: ['99903', '99904'] }] });
    expect(open.status, JSON.stringify(open.body)).toBe(200);
    expect(open.body.result.matchKey).toBe('pm1');
    expect((await d.desk.post('/api/match/start', { matchKey: 'pm1' })).status).toBe(200);
    const r = await d.red.post('/api/score/entry', { matchKey: 'pm1', stationId: 'red', device: 'tablet-red', seq: ++seq, values: { 's.red.autoGears': 3 } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await vi.waitFor(() => expect(realtime(core, 'pm1')).toHaveLength(1));
    const live = realtime(core, 'pm1')[0]!;
    expect(live.data).toEqual({ matchKey: 'pm1', sides: [{ id: 'red', score: 12, pieces: 3 }, { id: 'blue', score: 0, pieces: 0 }] });
    expect(live.visibility).toBe('public');
    expect(live.confidence).toBe('derived');
    expect(JSON.stringify(live.data)).not.toMatch(/device|stationId|flat|pack/);
    const pub = await d.viewer.get('/api/public-state');
    expect(pub.body.live.pm1).toEqual([{ id: 'red', score: 12, pieces: 3 }, { id: 'blue', score: 0, pieces: 0 }]);
    const feed = (await d.viewer.get('/api/feed?afterSeq=0')).body as { events: Array<{ type: string }> };
    const types = feed.events.map((e) => e.type);
    expect(types).toContain('score.realtime');
    expect(types).not.toContain('score.scorer.committed');
  });

  it('drops the live score on commit, and a later entry writes none', async () => {
    expect((await d.desk.post('/api/match/end', { matchKey: 'pm1' })).status).toBe(200);
    const c = await d.desk.post('/api/review/commit', { matchKey: 'pm1' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect((await d.viewer.get('/api/public-state')).body.live).toEqual({});
    const before = realtime(core, 'pm1').length;
    const late = await d.red.post('/api/score/entry', { matchKey: 'pm1', stationId: 'red', device: 'tablet-red', seq: ++seq, values: { 's.red.autoGears': 5 } });
    expect(late.status).toBe(409);
    await new Promise((res) => setTimeout(res, 120));
    expect(realtime(core, 'pm1')).toHaveLength(before);
  });

  it('keeps the live score out of the state: a replay matches, and public state agrees', () => {
    const events = [...core.log.previous, ...core.log.events];
    const replayed = replay(events, initialState());
    expect(canonicalize(replayed)).toBe(canonicalize(core.state()));
    expect(core.state()).not.toHaveProperty('live');
    const live = { pm1: [{ id: 'red', score: 1 }] };
    expect(publicState(replayed, live)).toEqual(publicState(core.state(), live));
  });
});

describe('an entry the live score still waits with', () => {
  /** A practice match with one entry shown, and a second that waits for the next live score. */
  const waiting = async (name: string) => {
    const core = await boot(name, 60_000);
    const d = await setUp(core);
    expect((await d.desk.post('/api/practice/open', { sides: [{ id: 'red', teams: ['99901', '99902'] }, { id: 'blue', teams: ['99903', '99904'] }] })).status).toBe(200);
    expect((await d.desk.post('/api/match/start', { matchKey: 'pm1' })).status).toBe(200);
    const enter = async (seq: number, gears: number) => expect((await d.red.post('/api/score/entry', { matchKey: 'pm1', stationId: 'red', device: 'tablet-red', seq, values: { 's.red.autoGears': gears } })).status).toBe(200);
    await enter(1, 1);
    await vi.waitFor(() => expect(realtime(core, 'pm1')).toHaveLength(1));
    await enter(2, 3);
    expect(realtime(core, 'pm1')).toHaveLength(1);
    return { core, d };
  };
  const newest = (core: RunningCore) => (realtime(core, 'pm1').at(-1)!.data as { sides: LiveSides }).sides;

  it('is shown after a restart', async () => {
    await (await waiting('restarted')).core.close();
    const core = await boot('restarted');
    await vi.waitFor(() => expect(newest(core)).toEqual([{ id: 'red', score: 12, pieces: 3 }, { id: 'blue', score: 0, pieces: 0 }]));
    const count = realtime(core, 'pm1').length;
    await core.close();
    // Shown already, it is not written again.
    const again = await boot('restarted');
    await new Promise((res) => setTimeout(res, 150));
    expect(realtime(again, 'pm1')).toHaveLength(count);
    await again.close();
  }, 60_000);

  it('is shown before the commit', async () => {
    const { core, d } = await waiting('committed');
    expect((await d.desk.post('/api/match/end', { matchKey: 'pm1' })).status).toBe(200);
    const c = await d.desk.post('/api/review/commit', { matchKey: 'pm1' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(newest(core)).toEqual([{ id: 'red', score: 12, pieces: 3 }, { id: 'blue', score: 0, pieces: 0 }]);
    const types = core.log.events.map((e) => e.type);
    expect(types.lastIndexOf('score.realtime')).toBeLessThan(types.indexOf('score.final'));
    await core.close();
  }, 60_000);
});

describe('the live score in a qualification match at a team-hosted practice', () => {
  let core: RunningCore;
  let d: Awaited<ReturnType<typeof setUp>>;

  beforeAll(async () => {
    core = await boot('team-hosted');
    d = await setUp(core, 'teamHostedPractice');
  });
  afterAll(async () => {
    await core.close();
  }, 60_000);

  it('writes a live score from one entry, and public state shows only open matches', async () => {
    const gen = await d.admin.post('/api/schedule/generate', { matchesPerTeam: 1, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
    expect(gen.status, JSON.stringify(gen.body)).toBe(200);
    expect((await d.admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);
    expect((await d.desk.post('/api/match/load', { matchKey: 'qm1' })).status).toBe(200);
    const start = await d.desk.post('/api/match/start', { matchKey: 'qm1', override: true });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const r = await d.red.post('/api/score/entry', { matchKey: 'qm1', stationId: 'red', device: 'tablet-red', seq: 1, values: { 's.red.autoGears': 2 } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await vi.waitFor(() => expect(realtime(core, 'qm1')).toHaveLength(1));
    const live = realtime(core, 'qm1')[0]!;
    expect((live.data as { sides: LiveSides }).sides).toEqual([{ id: 'red', score: 8, pieces: 2 }, { id: 'blue', score: 0, pieces: 0 }]);
    expect(typeof live.matchClock).toBe('number');
    expect((await d.viewer.get('/api/public-state')).body.live).toEqual({ qm1: [{ id: 'red', score: 8, pieces: 2 }, { id: 'blue', score: 0, pieces: 0 }] });
    // Stop All: no live score is written after the stop, and public state drops it.
    core.engine.stopAllAborts('desk');
    expect(core.engine.liveTotals('qm1')).toBeNull();
    expect((await d.viewer.get('/api/public-state')).body.live).toEqual({});
  });
});

it('a correction before the post shows in the live score, and the post ends it', async () => {
  const core = await boot('corrected');
  const d = await setUp(core, 'teamHostedPractice');
  const official = new Device(d.base);
  expect((await official.post('/api/session/sign-in', { role: 'official', code: CODE })).status).toBe(200);
  const gen = await d.admin.post('/api/schedule/generate', { matchesPerTeam: 1, minGapMatches: 1, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
  expect((await d.admin.post('/api/schedule/publish', { draftId: gen.body.result.draftId, acceptFailedChecks: true })).status).toBe(200);
  const post = async (path: string, body: object, by = d.desk) => {
    const r = await by.post(path, { matchKey: 'qm1', ...body });
    expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(200);
  };
  const live = async () => (await d.viewer.get('/api/public-state')).body.live;
  await post('/api/match/load', {});
  await post('/api/match/start', { override: true });
  await post('/api/score/entry', { stationId: 'red', device: 'tablet-red', seq: 1, values: { 's.red.autoGears': 6 }, final: true }, d.red);
  await post('/api/match/end', {});
  for (const { stationId } of core.engine.stations().filter((x) => x.stationId !== 'red')) {
    const other = new Device(d.base);
    await other.post('/api/session/sign-in', { role: 'scorer', code: CODE });
    await post('/api/score/entry', { stationId, device: `tablet-${stationId}`, seq: 1, values: {}, final: true }, other);
  }
  await post('/api/review/commit', { confirm: true }, official);
  expect(await live()).toEqual({ qm1: [{ id: 'red', score: 24, pieces: 6 }, { id: 'blue', score: 0, pieces: 0 }] });
  await post('/api/correction', { values: { 's.red.autoGears': 1 }, reason: 'Counted again' }, official);
  await vi.waitFor(async () => expect(await live()).toEqual({ qm1: [{ id: 'red', score: 4, pieces: 1 }, { id: 'blue', score: 0, pieces: 0 }] }));
  await post('/api/match/post', {});
  expect(await live()).toEqual({});
  await core.close();
}, 60_000);
