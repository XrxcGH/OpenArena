/** What stops a schedule on its way out: a team that is not in it, settings it does not follow, a day plan that moved, and later other dates. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { firstDayPlan, followSettings, setDayCount, solveDay, type DayPlan } from '@openarena/domain';
import { canonicalize } from '@openarena/event-log';
import { seasonOf } from '../src/allinone/day.js';
import { startCore, type RunningCore } from '../src/core.js';
import { replay } from '../src/state/reduce.js';
import { Device } from './device.js';

const CODE = 'publish-admin-k7q';
const csv = (from: number, n: number) => ['number,displayName', ...Array.from({ length: n }, (_, i) => `${from + i},Fixture Team ${from + i}`)].join('\n');
let root: string;
let core: RunningCore;
let admin: Device;
const DAYS = [
  { firstMatchAt: '2027-03-13T09:00', endBy: '2027-03-13T17:00' },
  { firstMatchAt: '2027-03-14T09:00', endBy: '2027-03-14T12:00' },
];
const ok = async (path: string, body: unknown = {}) => {
  const r = await admin.post(path, body);
  expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBe(200);
  return r.body;
};
const rules = (changes: Record<string, unknown>) => ok('/api/event/rules', { changes: Object.entries(changes).map(([key, value]) => ({ key, value })) });
const day = () => core.state().schedule.day!;
const season = () => seasonOf(core.engine)!;
const publish = (draftId: string, acceptFailedChecks: boolean) => admin.post('/api/schedule/publish', { draftId, acceptFailedChecks });
const fit = async (more: object = {}) => {
  const { result } = await ok('/api/schedule/fit', { days: DAYS, maxMatchesPerTeam: 'season', iterations: 5000, ...more });
  return core.state().schedule.drafts[result.draftId]!;
};
const save = (plan: DayPlan) => ok('/api/day/save', { plan, rev: day()?.rev ?? 0, change: 'A change' });

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'openarena-publish-'));
  core = await startCore({ dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'publish-check', program: 'frc', version: 'test' }, { loopbackIsDesk: false });
  admin = new Device(() => `http://127.0.0.1:${core.port}`);
  await ok('/api/wizard/admin-code', { code: CODE, confirm: CODE });
  await ok('/api/event/settings', { settings: { eventKey: 'publish-check', name: 'Publish check', shortName: 'Publish', startDate: '2027-03-13', endDate: '2027-03-14', timeZone: 'America/Los_Angeles', programId: 'frc', seasonPackId: 'frc-2026-rebuilt', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] } });
  await ok('/api/wizard/finish');
  await ok('/api/teams/import', { csv: csv(25501, 24) });
  await ok('/api/session/sign-in', { role: 'desk', code: CODE });
  await ok('/api/session/sign-in', { role: 'admin', code: CODE });
}, 60_000);
afterAll(async () => {
  await core.close();
  rmSync(root, { recursive: true, force: true });
});

describe('what stops a schedule on its way out', () => {
  it('knows a value of the settings from a typed one, and says on the first press where a typed one differs', async () => {
    const own = await fit();
    expect(own.request.fit).toMatchObject({ limitOffered: true, turnaroundOffered: true });
    expect(own.differs).toBeUndefined();
    const typed = await fit({ maxMatchesPerTeam: 8, turnaroundMin: 12 });
    expect(typed.request.fit).not.toHaveProperty('limitOffered');
    const lines = ['This schedule has 8 matches for each team. The Event page says 6.', 'This schedule gives teams 12 minutes of rest. The Event page says 5.'];
    expect(typed.differs).toEqual(lines);
    const first = await publish(typed.draftId, false);
    expect([first.status, first.body.problems.slice(0, 2)]).toEqual([409, lines]);
    // A draft of an older version did not note either.
    delete typed.differs;
    delete typed.madeWith;
    expect((await publish(typed.draftId, false)).body.problems?.slice(0, 2)).toEqual(lines);
  }, 60_000);

  it('gives the day plan new matches for each team and rest from the Event page', async () => {
    await save(firstDayPlan(season(), { startDate: '2027-03-13', endDate: '2027-03-14', teams: 24 }));
    expect([day().plan.mostEach, day().plan.restMin]).toEqual([null, 10]);
    await ok('/api/day/schedule');
    await rules({ 'schedule.matchesPerTeam': 7, 'schedule.restMin': 15 });
    expect([day().plan.mostEach, day().plan.restMin, day().draftId]).toEqual([7, 15, undefined]);
    await ok('/api/day/schedule');
    expect(core.state().schedule.drafts[day().draftId!]).toMatchObject({ dayPlan: true, request: { matchesPerTeam: 7 } });
    expect(core.state().schedule.drafts[day().draftId!]!.differs).toBeUndefined();
    // Another answer in the plan is the host's choice, and is said before it is published.
    await save({ ...day().plan, mostEach: 9 });
    await ok('/api/day/schedule');
    const r = await admin.post('/api/day/publish', { rev: day().rev });
    expect(r.body.problems).toContain('This schedule has 9 matches for each team. The Event page says 7.');
  }, 60_000);

  it('asks before a schedule is published that leaves a day empty, also for a draft of an older version', async () => {
    const draft = await fit({ days: [DAYS[0], { firstMatchAt: '2027-03-14T09:00', endBy: '2027-03-14T09:03' }] });
    expect(draft.fit!.days[1]!.matches).toBe(0);
    const line = 'This schedule has no qualification match on 2027-03-14.';
    expect(draft.differs).toEqual([line]);
    delete draft.differs;
    draft.quality = draft.quality.map((q) => ({ ...q, passed: true }));
    const r = await publish(draft.draftId, false);
    expect([r.status, r.body.problems]).toEqual([409, expect.arrayContaining([line])]);
    delete draft.madeWith;
    expect((await publish(draft.draftId, false)).body.problems).toContain(line);
    expect(core.state().schedule.publishedLevels).toEqual([]);
  }, 60_000);

  it('asks too when the day plan has no room for a match on a day', async () => {
    const { plan } = day();
    await save({ ...plan, days: plan.days.map((d, i) => (i === 0 ? { ...d, first: '16:58', stop: '17:00' } : d)) });
    await ok('/api/day/schedule');
    const line = 'This schedule has no qualification match on 2027-03-13.';
    const { drafts } = core.state().schedule;
    expect(drafts[day().draftId!]!.fit!.days).toHaveLength(1);
    expect(drafts[day().draftId!]!.differs).toContain(line);
    const r = await admin.post('/api/day/publish', { rev: day().rev });
    expect([r.status, r.body.problems]).toEqual([409, expect.arrayContaining([line])]);
    expect(core.state().schedule.publishedLevels).toEqual([]);
    await save(plan);
  }, 60_000);

  it('refuses a draft whose times the settings have moved since, on both pages', async () => {
    await save({ ...day().plan, mostEach: null });
    await ok('/api/day/schedule');
    const { draftId, plan } = day();
    const before = solveDay(plan, season()).starts;
    // A break as long as this leaves less of the last day.
    await rules(Object.fromEntries((await admin.get('/api/event/rules')).body.settings.filter((s: { key: string }) => s.key.startsWith('playoffs.break.')).slice(-2).map((s: { key: string }) => [s.key, 60])));
    await rules({ 'selection.pickSec1': 180, 'selection.pickSec2': 180 });
    expect(day().draftId).toBe(draftId);
    expect(solveDay(followSettings(day().plan, season()), season()).starts).not.toEqual(before);
    const draft = core.state().schedule.drafts[draftId!]!;
    for (const from of ['this version', 'an older one, which did not note where a draft came from']) {
      if (from !== 'this version') delete draft.dayPlan;
      for (const r of [await admin.post('/api/day/publish', { rev: day().rev, acceptFailedChecks: true }), await publish(draftId!, true)]) {
        expect([r.status, r.body.says], from).toEqual([409, 'The day plan gives other match times now than when this schedule was made. Look at Day plan, then press "Make the schedule" again.']);
      }
    }
  });

  it('refuses while a team of the list is not in it, on both pages, whatever was accepted', async () => {
    const draft = await fit();
    await ok('/api/day/schedule');
    const ofDay = day().draftId!;
    await ok('/api/teams/import', { csv: csv(25525, 1) });
    const onDay = await admin.post('/api/day/publish', { rev: day().rev, acceptFailedChecks: true });
    expect([onDay.status, onDay.body.says]).toEqual([409, 'Team 25525 is on the team list but not in this schedule. Go to Questions on Day plan, press "Use the 25 in the team list", then press "Make the schedule".']);
    expect((await publish(ofDay, true)).body.says).toBe(onDay.body.says);
    const again = await fit();
    expect(again.request.teams).toContain('25525');
    await ok('/api/teams/import', { csv: csv(25526, 2) });
    const r = await publish(again.draftId, true);
    expect([r.status, r.body.says]).toEqual([409, 'Teams 25526, 25527 are on the team list but not in this schedule. Press "Make the schedule" again, then publish the new one.']);
    expect(core.state().schedule.publishedLevels).toEqual([]);
    expect(draft.request.teams).not.toContain('25525');
  }, 60_000);

  it('refuses a draft that was made for other dates or another time zone, on both pages', async () => {
    const set = (settings: object) => ok('/api/event/settings', { settings });
    const teams = core.state().teams.order.length;
    await save({ ...day().plan, teams });
    await ok('/api/day/schedule');
    const ofDay = day().draftId!;
    await set({ startDate: '2027-03-20', endDate: '2027-03-21' });
    // The plan goes along with the event, and its draft is old.
    expect([day().plan.days.map((d) => d.date), day().draftId]).toEqual([['2027-03-20', '2027-03-21'], undefined]);
    expect((await admin.post('/api/day/publish', { rev: day().rev, acceptFailedChecks: true })).body.says).toBe('The schedule is old. Make it again.');
    expect((await publish(ofDay, true)).body.says).toBe('The day plan gives other match times now than when this schedule was made. Look at Day plan, then press "Make the schedule" again.');
    await ok('/api/day/schedule');
    expect(core.state().schedule.drafts[day().draftId!]!.matches[0]!.scheduledStart).toContain('2027-03-20T09:00');
    // The same for a draft of the Schedule page.
    const old = await fit();
    const r = await publish(old.draftId, true);
    expect([r.status, r.body.says]).toEqual([409, 'This schedule has matches on 2027-03-13, 2027-03-14, and the event is from 2027-03-20 to 2027-03-21. Check the dates on the Event page, then make the schedule again.']);
    await set({ startDate: '2027-03-13', endDate: '2027-03-14' });
    // More days in the plan than the event has: fewer of them is a way out too.
    const { plan } = day();
    await save(setDayCount(plan, 3));
    await ok('/api/day/schedule');
    expect((await admin.post('/api/day/publish', { rev: day().rev, acceptFailedChecks: true })).body.says).toBe('This schedule has matches on 2027-03-15, and the event is from 2027-03-13 to 2027-03-14. Check the dates on the Event page, or the number of days in Questions on Day plan, which has 3, then make the schedule again.');
    await save(plan);
    await ok('/api/day/schedule');
    await set({ timeZone: 'America/New_York' });
    expect(day().draftId).toBeUndefined();
    const { draftId } = await fit();
    await set({ timeZone: 'America/Los_Angeles' });
    expect((await publish(draftId, true)).body.says).toBe('The settings changed after this schedule was made: the time zone from America/New_York to America/Los_Angeles. Make the schedule again.');
    expect(core.state().schedule.publishedLevels).toEqual([]);
  }, 120_000);

  it('lets a schedule of the last evening run on past midnight', async () => {
    const make = async (startAt: string) => {
      const { result } = await ok('/api/schedule/generate', { matchesPerTeam: 3, minGapMatches: 0, startAt, iterations: 200 });
      const { matches } = core.state().schedule.drafts[result.draftId]!;
      return [matches[matches.length - 1]!.scheduledStart.slice(0, 11), (await publish(result.draftId, false)).body.says];
    };
    // Only the other checks stop it, which somebody may accept.
    expect(await make('2027-03-14T23:00:00.000-07:00')).toEqual(['2027-03-15T', expect.stringContaining('then publish anyway')]);
    expect(await make('2027-03-15T00:30:00.000-07:00')).toEqual(['2027-03-15T', expect.stringContaining('This schedule has matches on 2027-03-15')]);
    expect(core.state().schedule.publishedLevels).toEqual([]);
  }, 60_000);

  it('asks before the event dates leave published matches behind', async () => {
    const draft = await fit({ days: [DAYS[0]] });
    expect((await publish(draft.draftId, true)).status).toBe(200);
    const move = (more: object = {}) => admin.post('/api/event/settings', { settings: { startDate: '2028-03-13', endDate: '2028-03-14' }, ...more });
    const asked = await move();
    expect([asked.status, asked.body.ask]).toEqual([409, 'keepTimes']);
    expect(asked.body.says).toBe(`${draft.matches.length} published matches are on 2027-03-13, outside the new dates. They keep their times.`);
    // Dates that still hold every match are asked about too. Other settings go through.
    const longer = await admin.post('/api/event/settings', { settings: { endDate: '2027-03-15' } });
    expect([longer.status, longer.body.ask, longer.body.says]).toEqual([409, 'keepTimes', `All ${draft.matches.length} published matches keep their dates and times.`]);
    expect((await admin.post('/api/event/settings', { settings: { hostName: 'Fixture host' } })).status).toBe(200);
    expect((await move({ keepTimes: true })).status).toBe(200);
    expect((await move({ startDate: '2027-03-13', endDate: '2027-03-14', keepTimes: true })).status).toBe(200);
  }, 60_000);

  it('keeps a lunch on its own day once the matches stay', async () => {
    const { plan } = day();
    const after = (id: string, number: number, more: object = {}) =>
      admin.post('/api/day/save', { plan: { ...plan, blocks: plan.blocks.map((b) => (b.id === id ? { ...b, place: { at: 'match', number, ...more } } : b)) }, rev: day().rev, change: 'Lunch' });
    const [one, two] = [0, 1].map((d) => plan.blocks.find((b) => b.kind === 'lunch' && (b.place.at === 'time' ? b.place.day === d : d === 1))!.id);
    // Every match is on day 1.
    for (const r of [await after(two!, 3), await after(two!, 3, { day: 1 })]) {
      expect([r.status, r.body.says]).toEqual([409, 'Lunch stays on day 2, and match 3 is not on that day. Choose another match or a time.']);
    }
    expect((await after(one!, 999)).body.says).toBe('Lunch stays on day 1, and match 999 is not on that day. Choose another match or a time.');
    expect((await after(one!, 3)).status).toBe(200);
    await save(plan);
  }, 60_000);

  it('asks before another time zone, and then every match keeps its time on the clock', async () => {
    const { order } = core.state().matches;
    const starts = () => order.map((k) => core.state().matches.byKey[k]!.match.scheduledStart);
    const before = starts();
    const { rev } = day();
    await ok('/api/match/load', { matchKey: order[0] });
    const zone = (timeZone: string, more: object = {}) => admin.post('/api/event/settings', { settings: { timeZone }, ...more });
    const asked = await zone('America/New_York');
    expect([asked.status, asked.body.ask]).toEqual([409, 'keepTimes']);
    expect(asked.body.says).toContain(`All ${order.length} published matches keep their time on the clock, as printed: Q1 stays 9:00 AM, now by the clock of America/New_York.`);
    expect([starts(), core.state().event.settings!.timeZone]).toEqual([before, 'America/Los_Angeles']);
    const { lastSeq } = core.log;
    expect((await zone('America/New_York', { keepTimes: true })).status).toBe(200);
    // By the same clock, also the match on the field, and the sheets keep their number.
    expect(before[0]).toContain('T09:00:00.000-08:00');
    expect(starts()).toEqual(before.map((t) => t.replace('-08:00', '-05:00')));
    expect(day().rev).toBe(rev);
    expect(canonicalize(replay(core.log.events).matches)).toBe(canonicalize(core.state().matches));
    // The zone and the times are one line, so a stop in between leaves neither without the other.
    const added = core.log.events.filter((e) => e.seq > lastSeq && ['desk.event.set', 'desk.day.times'].includes(e.type));
    expect(added.map((e) => e.type)).toEqual(['desk.event.set']);
    // An older log has them as two lines, and reads the same.
    const [line] = added as [(typeof added)[number]];
    const { starts: changes, ...settings } = line.data as { starts: object[] };
    const older = core.log.events.flatMap((e) => (e === line ? [{ ...line, data: settings }, { ...line, type: 'desk.day.times', data: { rev, changes } }] : [e])) as typeof core.log.events;
    for (const key of ['matches', 'schedule', 'event'] as const) expect(canonicalize(replay(older)[key])).toBe(canonicalize(core.state()[key]));
    expect((await zone('America/Los_Angeles', { keepTimes: true })).status).toBe(200);
    expect(starts()).toEqual(before);
  }, 60_000);

  it('goes to another time zone while a match clock runs, and the match goes on', async () => {
    const matchKey = core.state().matches.order[0]!;
    const match = () => core.state().matches.byKey[matchKey]!;
    await ok('/api/session/sign-in', { role: 'official', code: CODE });
    await ok('/api/match/start', { matchKey, override: true });
    const { startedAt } = match();
    const zone = await admin.post('/api/event/settings', { settings: { timeZone: 'America/New_York' }, keepTimes: true });
    expect(zone.status, JSON.stringify(zone.body)).toBe(200);
    expect(match()).toMatchObject({ state: 'running', startedAt, match: { scheduledStart: expect.stringContaining('T09:00:00.000-05:00') } });
    // The clock still changes the period, and the stop still ends the match.
    const { period } = match();
    await expect.poll(() => match().period, { timeout: 30_000 }).not.toBe(period);
    expect(match().state).toBe('running');
    await ok('/api/robot/stop-all');
    expect(match().state).not.toBe('running');
    expect(canonicalize(replay(core.log.events).matches)).toBe(canonicalize(core.state().matches));
  }, 60_000);
});
