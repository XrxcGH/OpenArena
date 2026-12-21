/**
 * End to end: demo mode on a fictional FTC scrimmage. The demo sets up the
 * event through the real API and plays the first matches; then one live
 * match runs the way a crew runs it: the desk loads and starts it, the match
 * timer ends it, the scorer tablets enter, the head referee adjusts and
 * commits, the desk posts, and the rankings and the screens follow.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SeasonPack } from '@openarena/schemas';
import { initialState } from '@openarena/domain';
import { canonicalize } from '@openarena/event-log';
import { startCore, type RunningCore } from '../src/core.js';
import { DEMO_EVENT_KEY, DEMO_PACK_ID, runDemo, type DemoCodes, type DemoSetup } from '../src/demo.js';
import { BUILTIN_PACKS, PackRegistry } from '../src/allinone/packs.js';
import { replay } from '../src/state/reduce.js';
import { Device } from './device.js';

const SURFACES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'surfaces');
const CODES: DemoCodes = { admin: 'demo-admin-k7q', desk: 'demo-desk-m4r', official: 'demo-ref-p2w', scorer: 'demo-scr-t9v' };

// The fictional demo game with short periods, so a live match runs on the timer in about a second.
const demoPack = BUILTIN_PACKS.find((p) => p.packId === DEMO_PACK_ID)!;
const quickPack: SeasonPack = {
  ...demoPack,
  periods: [
    { id: 'auto', label: 'AUTO', startSec: 0, endSec: 0.3, robotPhase: 'auto' },
    { id: 'transition', label: 'Transition', startSec: 0.3, endSec: 0.5, robotPhase: null, poweredMovement: false },
    { id: 'teleop', label: 'TELEOP', startSec: 0.5, endSec: 0.9, robotPhase: 'teleop' },
  ],
};

let dir: string;
let core: RunningCore;
let demo: DemoSetup;
const base = () => `http://127.0.0.1:${core.port}`;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-demo-e2e-'));
  core = await startCore(
    { dataDir: join(dir, 'event'), settingsDir: join(dir, 'machine'), lan: false, surfacesDir: SURFACES, uiDir: null, host: '127.0.0.1', port: 0, eventKey: DEMO_EVENT_KEY, program: 'ftc', version: 'test' },
    { packs: new PackRegistry([quickPack]), loopbackIsDesk: false },
  );
  demo = await runDemo(core, { codes: CODES, teamCount: 8, matchesPerTeam: 3, playMatches: 2, startAt: '2027-03-06T09:00:00.000-08:00', timeZone: 'America/Los_Angeles', seed: 'e2e' });
}, 60_000);

afterAll(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('demo mode: a fictional FTC scrimmage, end to end', () => {
  it('sets up the event, the fictional teams, and a published schedule', () => {
    const s = core.state();
    expect(s.event.settings?.eventKey).toBe(DEMO_EVENT_KEY);
    expect(s.event.settings?.seasonPackId).toBe(DEMO_PACK_ID);
    expect(s.mode.fieldMode).toBe('allInOne');
    expect(s.mode.official).toBe(false);
    expect(demo.teams).toHaveLength(8);
    for (const t of demo.teams) expect(Number(t)).toBeGreaterThanOrEqual(99900);
    expect(s.teams.order).toEqual(demo.teams);
    expect(demo.matchKeys.length).toBe(6);
    expect(s.matches.order).toEqual(demo.matchKeys);
    for (const key of demo.matchKeys) expect(s.matches.byKey[key]!.match.sides.map((x) => x.id)).toEqual(['red', 'blue']);
  });

  it('played and posted the first matches, with rankings after them', () => {
    const s = core.state();
    expect(demo.played).toEqual(demo.matchKeys.slice(0, 2));
    for (const key of demo.played) {
      expect(s.matches.byKey[key]!.state).toBe('posted');
      expect(s.scoring.results[key]!.official).toBe(true);
    }
    expect(s.rankings.standings?.asOfMatch).toBe(demo.played[1]);
    expect(s.rankings.standings?.rows).toHaveLength(8);
  });

  it('runs a live match: load, start, timer, scorer entry, referee commit, post, and rankings', async () => {
    const key = demo.matchKeys[2]!;
    const desk = new Device(base);
    expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODES.desk })).status).toBe(200);
    const ref = new Device(base);
    expect((await ref.post('/api/session/sign-in', { role: 'official', code: CODES.official })).status).toBe(200);
    const tablets = new Map<string, Device>();
    for (const st of core.engine.stations()) {
      const t = new Device(base);
      expect((await t.post('/api/session/sign-in', { role: 'scorer', code: CODES.scorer })).status).toBe(200);
      tablets.set(st.stationId, t);
    }
    expect([...tablets.keys()].sort()).toEqual(['blue', 'field', 'red']);

    // Desk: load and start. Scorer tablets say they are here first.
    expect((await desk.post('/api/match/load', { matchKey: key })).status).toBe(200);
    for (const [stationId, t] of tablets) expect((await t.post('/api/score/presence', { stationId })).status).toBe(200);
    const started = await desk.post('/api/match/start', { matchKey: key });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(core.state().matches.byKey[key]!.state).toBe('running');

    // Timer: every period boundary, then the end, on its own.
    await new Promise((r) => setTimeout(r, 1300));
    const periods = core.log.events.filter((e) => e.type === 'match.period' && (e.data as { matchKey: string }).matchKey === key);
    expect(periods.map((p) => (p.data as { period: string }).period)).toEqual(['auto', 'transition', 'teleop']);
    expect(core.log.events.some((e) => e.type === 'match.ended' && (e.data as { matchKey: string }).matchKey === key)).toBe(true);
    expect(core.state().matches.byKey[key]!.state).toBe('scoring');

    // Scorer tablets: each enters its own station's counts.
    const entries: Record<string, Record<string, unknown>> = { red: { 's.red.autoGears': 3, 's.red.teleopGears': 5 }, blue: { 's.blue.teleopGears': 4 }, field: { 'f.planterOwner.0': 'blue', 'f.planterGears.0': 2 } };
    for (const [stationId, values] of Object.entries(entries)) {
      const r = await tablets.get(stationId)!.post('/api/score/entry', { matchKey: key, stationId, device: `live-tablet-${stationId}`, seq: 1, values, final: true });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }

    // Head referee: review, a foul with a reason, then commit.
    expect((await ref.get(`/api/review?matchKey=${key}`)).status).toBe(200);
    const adjust = await ref.post('/api/review/adjust', { matchKey: key, values: { 's.red.minorFouls': 1 }, reason: 'Red crossed the midline in AUTO.' });
    expect(adjust.status, JSON.stringify(adjust.body)).toBe(200);
    const commit = await ref.post('/api/review/commit', { matchKey: key });
    expect(commit.status, JSON.stringify(commit.body)).toBe(200);
    expect(core.state().matches.byKey[key]!.state).toBe('committed');

    // Desk posts it to the screens; the rankings now count it.
    expect((await desk.post('/api/match/post', { matchKey: key })).status).toBe(200);
    expect(core.state().matches.byKey[key]!.state).toBe('posted');
    expect(core.state().rankings.standings?.asOfMatch).toBe(key);
    expect(core.log.events.filter((e) => e.type === 'rankings.updated').length).toBeGreaterThanOrEqual(3);
  }, 30_000);

  it('shows the scrimmage on the public screens: teams by number and name, results, rankings, and the season', async () => {
    const viewer = new Device(base);
    const pub = await viewer.get('/api/public-state');
    expect(pub.status).toBe(200);
    expect(pub.body.event.name).toBe('Demo scrimmage (fictional)');
    expect(pub.body.teams[demo.teams[0]!]).toBe('Demo Team 1');
    expect(Object.keys(pub.body.results)).toEqual(expect.arrayContaining(demo.matchKeys.slice(0, 3)));
    expect(pub.body.rankings.standings.rows).toHaveLength(8);
    // No scorer entries and no codes on a public screen.
    const text = JSON.stringify(pub.body);
    expect(text).not.toContain('live-tablet-');
    for (const code of Object.values(CODES)) expect(text).not.toContain(code);

    const season = await viewer.get('/api/public-season');
    expect(season.body.pack.packId).toBe(DEMO_PACK_ID);
    expect(season.body.pack.periods.map((p: { id: string }) => p.id)).toEqual(['auto', 'transition', 'teleop']);

    for (const page of ['display', 'timer', 'front', 'pit', 'score', 'ref']) {
      const r = await viewer.get(`/s/${page}/`);
      expect(r.status, page).toBe(200);
      expect(r.text, page).toContain('<html');
    }
  });

  it('keeps the codes out of the log, and the state replays from the log byte for byte', () => {
    const all = [...core.log.previous, ...core.log.events];
    const text = JSON.stringify(all);
    for (const code of Object.values(CODES)) expect(text).not.toContain(code);
    expect(canonicalize(replay(all, initialState()))).toBe(canonicalize(core.state()));
  });

  it('refuses to run the demo over an event that already exists', async () => {
    await expect(runDemo(core, { codes: CODES })).rejects.toThrow(/empty event folder/);
  });
});
