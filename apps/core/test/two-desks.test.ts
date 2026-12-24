/** Two desks that change the same thing at once: the second hears of it and nothing is lost, and an undo takes back only what its own desk did. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { firstDayPlan, selectionChanges, selectionChangesFrom, selectionSettings, type DayPlan } from '@openarena/domain';
import { seasonOf } from '../src/allinone/day.js';
import { CODE, Event, ok, useRoot } from './crew-event.js';
import type { Device } from './device.js';

useRoot();
const e = new Event('two-desks');
let a: Device;
let b: Device;
beforeAll(async () => {
  await e.setUp('frc', 'frc-2026-rebuilt', 24, 4);
  await e.crew();
  [a, b] = [e.on('admin'), e.on('second')];
  ok(await b.post('/api/session/sign-in', { role: 'admin', code: CODE }));
}, 60_000);
afterAll(() => e.core.close());

const written = () => e.core.log.events.length;
/** Refused, with nothing written. */
const refused = async (d: Device, path: string, body: object) => {
  const before = written();
  const r = await d.post(path, body);
  expect(r.status, JSON.stringify(r.body)).toBe(409);
  expect(written()).toBe(before);
  return r.body;
};

describe('two desks at once', () => {
  it('event details: the second save names what changed, and other fields still go through', async () => {
    const save = (d: Device, settings: object, from: object) => d.post('/api/event/settings', { settings, from });
    ok(await save(a, { name: 'Shop open' }, { name: 'Crew shop' }));
    ok(await save(b, { hostName: 'Fixture host' }, { hostName: 'Groundwork Robotics' }));
    const r = await refused(b, '/api/event/settings', { settings: { name: 'Shop closed' }, from: { name: 'Crew shop' } });
    expect(r).toMatchObject({ code: 'settingsChanged', event: { name: 'Shop open' } });
    expect(r.says).toBe('Another desk changed this meanwhile: event name, now "Shop open". Yours is not saved. Look at it, then save again to use yours.');
    // The same value from both is no clash, and neither is a save that knows of the change.
    ok(await save(b, { name: 'Shop open' }, { name: 'Crew shop' }));
    ok(await save(b, { name: 'Crew shop' }, { name: 'Shop open' }));
  });

  it('event settings: the refusal says the value now', async () => {
    const set = (value: number, from: number) => ({ changes: [{ key: 'match.autoSec', value, from }] });
    ok(await a.post('/api/event/rules', { ...set(22, 20), keepTimes: true }));
    expect(await refused(b, '/api/event/rules', { ...set(25, 20), keepTimes: true })).toMatchObject({ code: 'settingsChanged', says: 'AUTO WAS CHANGED IN ANOTHER WINDOW. IT IS 0:22 NOW' });
    ok(await b.post('/api/event/rules', { ...set(20, 22), keepTimes: true }));
  });

  it('event settings: names every one that changed, so saving again never covers one unseen', async () => {
    const value = (key: string) => e.state.event.rules?.[key];
    const both = (autoSec: number, teleopSec: number) => [{ key: 'match.autoSec', value: autoSec }, { key: 'match.teleopSec', value: teleopSec }];
    const rows = ok(await e.on('desk').get('/api/event/rules')).settings as Array<{ key: string; value: number }>;
    const was = (key: string) => rows.find((r) => r.key === key)!.value;
    const [auto, teleop] = [was('match.autoSec'), was('match.teleopSec')];
    ok(await a.post('/api/event/rules', { changes: both(auto + 1, teleop + 4), keepTimes: true }));
    const r = await refused(b, '/api/event/rules', { changes: both(auto + 2, teleop + 8).map((c) => ({ ...c, from: was(c.key) })), keepTimes: true });
    expect(r.says).toContain('AUTO WAS CHANGED IN ANOTHER WINDOW');
    expect(r.says).toContain('TELEOP WAS CHANGED IN ANOTHER WINDOW');
    // The same change from both desks is one change, of the first desk. The second one hears that it changed nothing.
    const same = ok(await b.post('/api/event/rules', { changes: both(auto + 1, teleop + 4).map((c) => ({ ...c, from: was(c.key) })), keepTimes: true }));
    expect(same.changed).toEqual([]);
    const back = ok(await a.post('/api/event/rules', { changes: both(auto, teleop + 4), keepTimes: true }));
    expect(back.changed).toEqual(['match.autoSec']);
    ok(await a.post('/api/event/rules', { changes: both(auto, teleop), keepTimes: true }));
    expect([value('match.autoSec') ?? auto, value('match.teleopSec') ?? teleop]).toEqual([auto, teleop]);
  });

  it('crew: the same setup from both desks is the change of the first one', async () => {
    const { setup } = ok(await b.get('/api/crew'));
    const next = { ...setup, headReferee: setup.headReferee === 'desk' ? 'tablet' : 'desk' };
    expect(ok(await a.post('/api/crew/setup', { setup: next, from: setup })).changed).toBe(true);
    expect(ok(await b.post('/api/crew/setup', { setup: next, from: setup })).changed).toBe(false);
    ok(await a.post('/api/crew/setup', { setup, from: next }));
  });

  it('crew: a setup made from an older one is refused, and so is its undo', async () => {
    const { setup } = ok(await b.get('/api/crew'));
    const mine = { ...setup, missingTablet: setup.missingTablet === 'askDesk' ? 'doNotStart' : 'askDesk' };
    const theirs = { ...mine, headReferee: 'desk' };
    ok(await a.post('/api/crew/setup', { setup: mine, from: setup }));
    expect(await refused(b, '/api/crew/setup', { setup: { ...setup, headReferee: 'desk' }, from: setup })).toMatchObject({ code: 'crewChanged' });
    ok(await b.post('/api/crew/setup', { setup: theirs, from: mine }));
    // The first desk takes its own change back, not the second one's with it.
    expect(await refused(a, '/api/crew/setup', { setup, from: mine })).toMatchObject({ code: 'crewChanged' });
    expect(e.state.crew!.setup).toMatchObject({ headReferee: 'desk' });
    ok(await b.post('/api/crew/setup', { setup, from: theirs }));
  });

  it('names and turns of the referees', async () => {
    const { setup } = ok(await a.get('/api/crew'));
    const [one, two] = setup.fields[0].referees.map((r: { refereeId: string }) => r.refereeId);
    const names = (d: Device, given: object, namesFrom: object) => d.post('/api/crew/setup', { setup, from: setup, names: given, namesFrom });
    ok(await names(a, { [one]: 'Fixture One' }, { [one]: '' }));
    const r = await refused(b, '/api/crew/setup', { setup, from: setup, names: { [one]: 'Fixture Two', [two]: 'Fixture Three' }, namesFrom: { [one]: '', [two]: '' } });
    expect(r).toMatchObject({ code: 'crewChanged', names: { [one]: 'Fixture One' } });
    ok(await names(b, { [one]: 'Fixture Two' }, r.names));
    ok(await a.post('/api/crew/setup', { setup: { ...setup, headReferee: 'desk' }, from: setup }));
    const desk = e.on('desk');
    const from = ok(await a.get('/api/crew')).fields[0].rotation;
    const turn = (qualification: number) => ({ fieldId: '1', ...from, qualification, from });
    ok(await desk.post('/api/crew/rotation', turn(from.qualification + 1)));
    expect(await refused(desk, '/api/crew/rotation', turn(from.qualification + 2))).toMatchObject({ code: 'crewChanged' });
  });

  it('teams: a whole new list never replaces one that changed', async () => {
    const { teamsVersion: version } = (await b.get('/api/desk')).body;
    ok(await a.post('/api/teams/import', { csv: 'number,displayName\n25590,Fixture late team' }));
    const list = e.state.teams.order.filter((t) => t !== '25590');
    const csv = ['number', ...list].join('\n');
    expect(await refused(b, '/api/teams/import', { csv, replace: true, version })).toMatchObject({ code: 'teamsChanged' });
    expect(e.state.teams.order).toContain('25590');
    ok(await b.post('/api/teams/import', { csv, replace: true, version: (await b.get('/api/desk')).body.teamsVersion }));
  });

  it('schedule: a change goes on the schedule its preview showed', async () => {
    const [one, two] = e.state.teams.order.slice(0, 2);
    const withdraw = (team: string | undefined) => ({ kind: 'withdraw', team, replacement: null, reason: 'Fixture' });
    const seen = ok(await b.post('/api/schedule/edit', { ...withdraw(two), dryRun: true })).result.seen;
    ok(await a.post('/api/schedule/edit', { ...withdraw(one) }));
    expect((await refused(b, '/api/schedule/edit', { ...withdraw(two), seen })).says).toBe('Another desk changed the schedule after this preview. Preview it again.');
    ok(await b.post('/api/schedule/edit', { ...withdraw(two), seen: ok(await b.post('/api/schedule/edit', { ...withdraw(two), dryRun: true })).result.seen }));
  });

  it('pits: a typed layout never replaces one saved meanwhile', async () => {
    const area = (rows: number) => [{ name: 'Pits', rows, columns: 8, labels: { style: 'letters', startRow: 'A', startNumber: 1, skipClosed: false }, cells: [] }];
    ok(await a.post('/api/pits/layout', { areas: area(4), from: [] }));
    const first = e.state.pits!.areas;
    expect(await refused(b, '/api/pits/layout', { areas: area(6), from: [] })).toMatchObject({ code: 'pitsChanged' });
    const wider = [{ ...area(5)[0], areaId: first[0]!.areaId }];
    ok(await b.post('/api/pits/layout', { areas: wider, from: first }));
  });
});

describe('the day plan', () => {
  it('a save sent twice after a lost answer changes nothing, an older plan is refused, and so is an older draft', async () => {
    const f = new Event('two-desks-day');
    await f.open('frc', 'crew-shop');
    const admin = f.on('admin');
    ok(await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
    ok(await admin.post('/api/event/settings', { settings: { eventKey: 'crew-shop', name: 'Crew shop', shortName: 'Crew', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'frc', seasonPackId: 'frc-2026-rebuilt', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] } }));
    ok(await admin.post('/api/wizard/finish'));
    const plan: DayPlan = firstDayPlan(seasonOf(f.core.engine)!, { startDate: '2027-02-06', endDate: '2027-02-06', teams: 24 });
    const save = (p: DayPlan, rev: number) => admin.post('/api/day/save', { plan: p, rev, change: 'Teams' });
    ok(await save(plan, 0));
    const events = f.core.log.events.length;
    expect(ok(await save(plan, 0)).day.rev).toBe(1);
    expect(f.core.log.events.length).toBe(events);
    expect((await save({ ...plan, teams: 30 }, 0)).status).toBe(409);
    // Two desks each make a schedule: only the newest one, which both see, can be published.
    ok(await admin.post('/api/teams/import', { csv: ['number', ...Array.from({ length: 24 }, (_, i) => 25501 + i)].join('\n') }));
    const draft = async (seed: string) => ok(await admin.post('/api/schedule/generate', { matchesPerTeam: 2, minGapMatches: 0, seed, startAt: '2027-02-06T09:00:00.000-08:00', iterations: 200 })).result.draftId;
    const [older, newer] = [await draft('one'), await draft('two')];
    const publish = (draftId: string) => admin.post('/api/schedule/publish', { draftId, acceptFailedChecks: true });
    expect((await publish(older)).body.says).toBe('Another desk made a newer draft. Look at it before you publish.');
    ok(await publish(newer));
    await f.core.close();
  }, 30_000);

});

describe('the settings of alliance selection', () => {
  it('a page compares with the very values the core has, and one round never puts back another', async () => {
    const pack = e.core.engine.pack()!;
    const shown = selectionSettings(e.state, pack);
    const rows = new Map((ok(await e.on('desk').get('/api/event/rules')).settings as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value]));
    for (const c of selectionChanges(shown)) if (rows.has(c.key)) expect([c.key, c.value]).toEqual([c.key, rows.get(c.key)]);
    // The first desk changes round 1, and the second one, which has not read that yet, round 2.
    const [one, two] = shown.pickSec as [number, number];
    ok(await a.post('/api/event/rules', { changes: selectionChangesFrom(shown, { pickSec: [one + 5, two] }) }));
    ok(await b.post('/api/event/rules', { changes: selectionChangesFrom(shown, { pickSec: [one, two + 5] }) }));
    expect(selectionSettings(e.state, pack).pickSec.slice(0, 2)).toEqual([one + 5, two + 5]);
    expect(await refused(b, '/api/event/rules', { changes: selectionChangesFrom(shown, { pickSec: [one + 10] }) })).toMatchObject({ code: 'settingsChanged' });
  });
});
