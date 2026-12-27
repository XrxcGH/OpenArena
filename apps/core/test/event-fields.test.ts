import { expect, it } from 'vitest';
import { CODE, Event, ok, useRoot } from './crew-event.js';

useRoot();

it('adds, renames and removes a field until the schedule is published, and its crew follows (12-12, 12-24)', async () => {
  const e = new Event('fields');
  await e.open('frc', 'shop-fields');
  const admin = e.on('admin');
  const field = (fieldId: string, label = `Field ${fieldId}`) => ({ fieldId, label });
  const save = (settings: Record<string, unknown>) => admin.post('/api/event/settings', { settings });
  const crew = () => e.state.crew!.setup!.fields.map((f) => [f.fieldId, f.places[0]!.placeId]);
  ok(await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
  ok(await save({ eventKey: 'shop-fields', name: 'Shop', shortName: 'Shop', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'frc', seasonPackId: 'frc-2026-rebuilt', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [field('1')] }));
  ok(await admin.post('/api/wizard/finish'));
  ok(await admin.post('/api/teams/import', { csv: ['number', ...Array.from({ length: 12 }, (_, i) => 25501 + i)].join('\n') }));
  const start = (await admin.get('/api/crew')).body.starting;
  ok(await admin.post('/api/crew/setup', { setup: start }));
  ok(await admin.post('/api/event/settings', { settings: { fields: [field('1'), field('2', 'Side gym')] } }));
  expect(crew()).toEqual([['1', 'blueNear'], ['2', 'blueNear-2']]);
  ok(await admin.post('/api/crew/setup', { setup: { ...e.state.crew!.setup!, headReferee: 'desk' } }));
  ok(await admin.post('/api/event/settings', { settings: { fields: [field('2', 'Side gym')] } }));
  ok(await admin.post('/api/event/settings', { settings: { fields: [field('1'), field('2', 'Side gym')] } }));
  expect(crew()).toEqual([['1', 'blueNear'], ['2', 'blueNear-2']]);
  // A schedule made for a field that is gone is not published.
  const make = async () => ok(await admin.post('/api/schedule/generate', { minGapMatches: 0, seed: 'two', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 200 }));
  const two = (await make()).result.draftId;
  ok(await admin.post('/api/event/settings', { settings: { fields: [field('1')] } }));
  const gone = await admin.post('/api/schedule/publish', { draftId: two, acceptFailedChecks: true });
  expect([gone.status, gone.body.says]).toEqual([409, 'The settings changed after this schedule was made: the fields of the event. Make the schedule again.']);
  // Nor one that leaves out a field that came later: nobody could take that field away again.
  const one = (await make()).result.draftId;
  ok(await admin.post('/api/event/settings', { settings: { fields: [field('1'), field('2')] } }));
  expect((await admin.post('/api/schedule/publish', { draftId: one, acceptFailedChecks: true })).body.says).toMatch(/the fields of the event/);
  // A stopped practice match is still on its field.
  ok(await admin.post('/api/session/sign-in', { role: 'desk', code: CODE }));
  const { matchKey } = ok(await admin.post('/api/practice/open', { fieldId: '2' })).result;
  ok(await admin.post('/api/match/start', { matchKey }));
  ok(await admin.post('/api/match/abort', { matchKey }));
  expect((await admin.post('/api/event/settings', { settings: { fields: [field('1')] } })).body.says).toBe('PRACTICE 1 is on this field, so the field stays.');
  ok(await admin.post('/api/practice/discard', { matchKey }));
  ok(await admin.post('/api/event/settings', { settings: { fields: [field('1')] } }));
  expect((await admin.post('/api/event/settings', { settings: { fields: [field('1'), field('2', ' field 1')] } })).body.says).toBe('Two fields are called "Field 1". Give each its own name.');
  expect((await save({ fields: [] })).body.says).toBe('An event needs at least one field.');
  await e.core.close();
});

it('takes the program of the event for a team that was imported before the program changed', async () => {
  const e = new Event('program');
  await e.open('ftc', 'shop-program');
  const admin = e.on('admin');
  const program = (programId: string, seasonPackId: string) => admin.post('/api/event/settings', { settings: { programId, seasonPackId } });
  ok(await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
  ok(await program('ftc', 'demo-fictional-ftc'));
  ok(await admin.post('/api/teams/import', { csv: 'number,city\n25501,Riverton' }));
  ok(await program('frc', 'frc-2026-rebuilt'));
  expect(ok(await admin.post('/api/teams/import', { csv: 'number,displayName\n25501,Cogs' })).teams).toMatchObject([{ programId: 'frc', city: 'Riverton', displayName: 'Cogs' }]);
  await e.core.close();
});
