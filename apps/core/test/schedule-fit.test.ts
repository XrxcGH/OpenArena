import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initialState } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { replay } from '../src/state/reduce.js';
import { Device } from './device.js';

const CODE = 'gw-admin-71x';
const csv = (n: number) => ['number,displayName', ...Array.from({ length: n }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n');
const SETTINGS = {
  eventKey: 'shop-scrimmage',
  name: 'Shop scrimmage',
  shortName: 'Shop scrim',
  startDate: '2027-03-13',
  endDate: '2027-03-14',
  timeZone: 'America/Los_Angeles',
  programId: 'ftc',
  seasonPackId: 'demo-fictional-ftc',
  eventTier: 'standard',
  fieldSystemMode: 'allInOne',
  official: false,
  hostKind: 'groundworkInHouse',
  hostName: 'Groundwork Robotics',
  fields: [{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'Field 2' }],
};
/** Local times: the clocks change on the night between these days. */
const DAYS = [
  { firstMatchAt: '2027-03-13T10:00', endBy: '2027-03-13T15:00', breaks: [{ kind: 'lunch', label: 'Lunch', startsAt: '2027-03-13T12:00', endsAt: '2027-03-13T13:00' }] },
  { firstMatchAt: '2027-03-14T09:00', lastStartBy: '2027-03-14T10:00' },
];

describe('fitting a schedule to the event days', () => {
  let root: string;
  let core: RunningCore;
  let admin: Device;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-fit-'));
    core = await startCore(
      { dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'shop-scrimmage', program: 'ftc', version: 'test' },
      { loopbackIsDesk: false },
    );
    admin = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
    expect((await admin.post('/api/event/settings', { settings: SETTINGS })).status).toBe(200);
    expect((await admin.post('/api/wizard/finish')).status).toBe(200);
  }, 60_000);
  afterAll(async () => {
    await core.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('needs the admin and a team list', async () => {
    const desk = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
    expect((await desk.post('/api/schedule/fit', { days: DAYS })).status).toBe(403);
    expect((await admin.post('/api/schedule/fit', { days: DAYS })).status).toBe(409);
    expect((await admin.post('/api/teams/import', { csv: csv(24) })).body.imported).toBe(24);
  });

  it('answers a dry run with the facts and writes nothing', async () => {
    const before = core.state().meta.lastSeq;
    const r = await admin.post('/api/schedule/fit', { days: DAYS, dryRun: true, minGapMatches: '', turnaroundMin: null });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.result).toMatchObject({ dryRun: true, draftId: null, quality: [], fit: { teams: 24, matchesPerTeam: 20, fieldsTogether: true, stoppedBy: 'most' } });
    const turns = await admin.post('/api/schedule/fit', { days: DAYS, dryRun: true, takeTurns: true });
    expect(turns.body.result.fit).toMatchObject({ matchesPerTeam: 19, fieldsTogether: false, stoppedBy: 'time', oneMore: { fieldsTogether: true } });
    // The season pack's 5 minutes from the end of a match, over a 158-second match.
    expect(r.body.result.fit.restSec).toBe(458);
    expect(r.body.result.used).toEqual({ cycleTimeSec: 300, matchSec: 158, turnaroundMin: 5, matchesPerTeam: 5 });
    expect(r.body.says).toContain(`${r.body.result.fit.matchesPerTeam} matches per team`);
    expect(core.state().meta.lastSeq).toBe(before);
    expect(core.state().schedule.latestDraftId).toBeNull();
  });

  it('starts from the matches per team of the season, on every day of the event, and keeps what was typed', async () => {
    const days = [
      { firstMatchAt: '2027-03-13T09:00', endBy: '2027-03-13T17:00', breaks: [{ kind: 'lunch', label: 'Lunch', startsAt: '2027-03-13T12:00', endsAt: '2027-03-13T13:00' }] },
      { firstMatchAt: '2027-03-14T09:00', endBy: '2027-03-14T15:00' },
    ];
    const ask = async (extra: object) => (await admin.post('/api/schedule/fit', { days, dryRun: true, ...extra })).body.result as { fit: { matchesPerTeam: number; matches: number; days: Array<{ matches: number }> }; used: { cycleTimeSec: number } };
    const first = await ask({ maxMatchesPerTeam: 'season' });
    expect(first.fit).toMatchObject({ matchesPerTeam: 5, matches: 30 });
    expect(first.fit.days.every((d) => d.matches > 0), JSON.stringify(first.fit.days)).toBe(true);
    expect((await ask({ maxMatchesPerTeam: 6 })).fit.days.every((d) => d.matches > 0)).toBe(true);
    // What a person types stays, and each day still gets its share.
    const typed = await ask({ maxMatchesPerTeam: 6, cycleTimeSec: 300 });
    expect(typed.used.cycleTimeSec).toBe(300);
    expect(typed.fit.days.every((d) => d.matches > 0)).toBe(true);
    // One day keeps the season's pace.
    expect((await ask({ maxMatchesPerTeam: 'season', days: [days[0]] })).used.cycleTimeSec).toBe(300);
  });

  it('refuses nonsense with sentences and never fills in a default for it', async () => {
    const r = await admin.post('/api/schedule/fit', { days: [{ firstMatchAt: 'soon' }], cycleTimeSec: '7', turnaroundMin: 'long' });
    expect(r.status).toBe(422);
    expect(r.body.problems).toEqual([
      'Minutes between starts on one field must be a number more than 0.',
      'Shortest team rest in minutes must be a number from 0 to 600.',
      'Day 1: the first match time is not a date and time.',
      'Day 1 needs a stop time: when the last match must start, or when it must end.',
    ]);
    expect((await admin.post('/api/schedule/fit', { days: DAYS, takeTurns: 'yes' })).body.problems).toEqual(['Taking turns must be true or false.']);
    expect((await admin.post('/api/schedule/fit', {})).body.problems).toEqual(['Add at least one day with a first match time and a stop time.']);
    expect((await admin.post('/api/schedule/fit', { days: DAYS, fieldIds: ['9'] })).body.says).toBe('Field "9" is not in the event settings.');
  });

  it('refuses a time between starts that is not a number or is shorter than a match', async () => {
    const say = async (cycleTimeSec: unknown) => (await admin.post('/api/schedule/generate', { startAt: '2027-03-13T10:00:00.000-08:00', cycleTimeSec })).body.problems;
    // A page sends null for a box it could not read, such as "6,5".
    expect(await say(null)).toEqual(['Minutes between starts on one field must be a number more than 0.']);
    expect(await say(120)).toEqual(['Minutes between starts on one field must be at least 2.64, as long as a match runs.']);
  });

  it('names the season values it worked with also when nothing fits, so the boxes are never empty', async () => {
    const short = { firstMatchAt: '2027-03-13T10:00', endBy: '2027-03-13T10:05' };
    const r = await admin.post('/api/schedule/fit', { days: [short], dryRun: true });
    expect(r.status).toBe(422);
    expect(r.body.problems.length).toBeGreaterThan(0);
    expect(r.body.result).toEqual({ used: { cycleTimeSec: 300, matchSec: 158, turnaroundMin: 5, matchesPerTeam: 5 } });
  });

  it('keeps answering while it works, takes one request at a time, and drops a draft whose teams changed', async () => {
    const work = admin.post('/api/schedule/fit', { days: DAYS, seed: 'busy' });
    await new Promise((r) => setTimeout(r, 100));
    let slowest = 0;
    let asked = 0;
    let done = false;
    void work.then(() => (done = true));
    expect((await admin.post('/api/schedule/fit', { days: DAYS })).body.says).toBe('A schedule is already being generated. Wait for it to finish.');
    expect((await admin.post('/api/teams/import', { csv: 'number,displayName\n99990,Late Team' })).body.imported).toBe(1);
    while (!done && asked < 20) {
      const t = performance.now();
      await admin.get('/api/session');
      slowest = Math.max(slowest, performance.now() - t);
      asked += 1;
    }
    expect(asked).toBeGreaterThan(5);
    // Generous for a busy test machine; the whole search takes seconds.
    expect(slowest).toBeLessThan(500);
    expect((await work).body.says).toBe('The team list changed while the schedule was being generated. Generate it again.');
    expect(core.state().schedule.latestDraftId).toBeNull();
  }, 60_000);

  it('drafts, publishes, exports, and reads the same from the log', async () => {
    const r = await admin.post('/api/schedule/fit', { days: DAYS, seed: 'fixture', maxMatchesPerTeam: 18, takeTurns: true, iterations: 20_000 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const draft = core.state().schedule.drafts[r.body.result.draftId]!;
    expect(draft.fit).toEqual(r.body.result.fit);
    expect(draft.quality).toEqual(r.body.result.quality);
    expect(draft.request).toMatchObject({ seed: 'fixture', matchesPerTeam: draft.fit!.matchesPerTeam, fit: { maxMatchesPerTeam: 18, turnaroundMin: 5, takeTurns: true } });
    const starts = draft.matches.map((m) => m.scheduledStart);
    expect(starts[0]).toBe('2027-03-13T10:00:00.000-08:00');
    expect(starts.find((s) => s.startsWith('2027-03-14'))).toBe('2027-03-14T09:00:00.000-07:00');
    expect((await admin.post('/api/schedule/publish', { draftId: draft.draftId, acceptFailedChecks: true })).status).toBe(200);
    const file = (await admin.get('/api/export/schedule.csv')).text;
    for (const m of draft.matches) expect(file).toContain(`${m.matchKey},`);
    expect(replay(core.log.events, initialState()).schedule).toEqual(core.state().schedule);
    expect((await admin.post('/api/schedule/fit', { days: DAYS, dryRun: true })).body.says).toBe('A qualification schedule is already published.');
  }, 60_000);
});
