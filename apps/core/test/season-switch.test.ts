/**
 * An event that was set up for one season and changes to another, with a crew:
 * no value of the new season may be on no tablet. Then two scorers for each
 * alliance who do not agree, and one who marks too many robots.
 */
import { crewSetupProblems } from '@openarena/domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CODE, Event, PIN, no, ok, useRoot } from './crew-event.js';
import pack from './made-up-game.js';

vi.mock('@openarena/schemas/data/packs/frc-2026-alliance-score.json', async () => ({ default: (await import('./made-up-game.js')).default }));

useRoot();

describe('another season after the crew is set up', () => {
  const e = new Event('season');
  const season = (more: object = {}) => e.on('admin').post('/api/event/settings', { settings: { seasonPackId: 'frc-made-up' }, ...more });
  let practice: string;

  beforeAll(async () => {
    await e.open('frc', 'crew-shop');
    const admin = e.on('admin');
    ok(await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
    ok(await admin.post('/api/event/settings', {
      settings: {
        eventKey: 'crew-shop', name: 'Crew shop', shortName: 'Crew', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'frc', seasonPackId: 'frc-2026-rebuilt', eventTier: 'standard',
        fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }],
      },
    }));
    ok(await admin.post('/api/wizard/finish'));
    ok(await admin.post('/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: 6 }, (_, i) => `${25501 + i},Fixture Team ${i + 1}`)].join('\n') }));
    await e.signIn('desk', 'desk');
    await e.crew((s) => {
      s.fields[0].scorers.push({ ...s.fields[0].scorers[0], stationId: 'redScorer2', label: 'RED SCORER 2' });
    });
  }, 60_000);
  afterAll(() => e.core?.close());

  it('asks first when there are scores, and says what stays', async () => {
    ok(await e.on('desk').post('/api/practice/open', { fieldId: '1', sides: [{ id: 'red', teams: ['25501', '25502', '25503'] }, { id: 'blue', teams: ['25504', '25505', '25506'] }] }));
    practice = e.state.matches.onField['1']!;
    ok(await e.on('desk').post('/api/match/start', { matchKey: practice }));
    await e.end(practice);
    expect(await season()).toMatchObject({ status: 409, body: { says: expect.stringMatching(/^SEASON: finish or discard /) } });
    ok(await e.on('desk').post('/api/review/commit', { matchKey: practice, dq: [] }));
    const asked = await season();
    expect(asked).toMatchObject({ status: 409, body: { ask: 'newSeason', says: expect.stringContaining('The saved scores, the teams, and the names of the crew stay.') } });
    expect(e.state.event.settings!.seasonPackId).toBe('frc-2026-rebuilt');
  });

  it('gives every value of the new season a tablet, and keeps the crew and the scores', async () => {
    const before = e.state.crew!.setup!;
    const score = e.state.scoring.results[practice];
    const check = { programId: 'frc', pack, sideIds: ['red', 'blue'], fieldIds: ['1'] };
    expect(crewSetupProblems(before, check)).toContain('Nobody scores "Crates in AUTO" for red. Give it to a tablet.');
    ok(await season({ newSeason: true }));
    const now = e.state.crew!.setup!;
    expect(crewSetupProblems(now, check)).toEqual([]);
    const ids = (s: typeof now) => [s.fields[0]!.referees, s.fields[0]!.places.map((p) => p.placeId), s.fields[0]!.scorers.map((x) => x.stationId)];
    expect(ids(now)).toEqual(ids(before));
    // One of the two red scorers has what both alliances share.
    expect(now.fields[0]!.scorers.map((s) => [s.stationId, s.sides])).toEqual([['redScorer', ['red', 'field']], ['blueScorer', ['blue']], ['redScorer2', ['red']]]);
    expect(e.state.scoring.results[practice]).toEqual(score);
    // And back: the climb goes to the referees again.
    ok(await e.on('admin').post('/api/event/settings', { settings: { seasonPackId: 'frc-2026-rebuilt' }, newSeason: true }));
    expect(e.state.crew!.setup).toEqual(before);
    ok(await season({ newSeason: true }));
  });

  it('fills the places that a stop left as they were', async () => {
    const places = e.state.crew!.placed['1'];
    const { program, eventKey } = e.core.log.events.at(-1)!;
    e.core.append({ program, eventKey, source: 'openarena', confidence: 'authoritative', by: 'admin', visibility: 'private', type: 'desk.crew.placed', data: { fieldId: '1', places: {}, cause: 'start', byRole: 'admin' } } as never);
    expect(e.state.crew!.placed['1']).toEqual({});
    ok(await e.on('admin').post('/api/event/settings', { settings: { shortName: 'Crew' } }));
    expect(e.state.crew!.placed['1']).toEqual(places);
  });

  it('saves every count, and waits for the head referee when two scorers differ or one marks too many', async () => {
    const admin = e.on('admin');
    const gen = ok(await admin.post('/api/schedule/generate', { matchesPerTeam: 2, minGapMatches: 0, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 200 }));
    ok(await admin.post('/api/schedule/publish', { draftId: gen.result.draftId, acceptFailedChecks: true }));
    ok(await admin.post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    for (const seat of ['ref1', 'ref2', 'ref3', 'ref4', 'redScorer', 'redScorer2', 'blueScorer']) await e.join(seat);
    await e.signIn('head', 'official');
    ok(await e.on('head').post('/api/head-referee/claim', { fieldId: '1', pin: PIN }));
    ok(await e.on('desk').post('/api/practice/keep', { matchKey: practice }));
    const k = e.state.matches.order.find((x) => e.state.matches.byKey[x]!.match.level === 'qualification')!;
    await e.run(k);
    await e.end(k);
    const flag = (side: string, n: number) => `r.${side}.${side}${n}.flagUp`;
    ok(await e.score('redScorer', k, 'redScorer', { [flag('red', 1)]: true, [flag('red', 2)]: false, 's.red.crates': 5 }));
    ok(await e.score('redScorer2', k, 'redScorer2', { [flag('red', 1)]: false, [flag('red', 2)]: true, 's.red.crates': 5 }));
    ok(await e.score('blueScorer', k, 'blueScorer', { [flag('blue', 1)]: true, [flag('blue', 2)]: true, 's.blue.crates': 4 }));
    expect(e.state.scoring.entries[k]!.blueScorer!.flat!['s.blue.crates']).toBe(4);
    await e.thumbs(k);

    const head = e.on('head');
    const post = async () => e.on('desk').post('/api/review/post', { matchKey: k, fingerprint: (await e.review()).submit.fingerprint });
    const send = async () => head.post('/api/review/submit', { matchKey: k, fingerprint: (await e.review()).submit.fingerprint, allSeen: true });
    expect(no(await send(), 'notReady').problems).toEqual(['3 TO PICK']);
    no(await post(), 'notSubmitted');
    // The desk reads why it waits.
    const why = ok(await e.on('desk').get(`/api/review?match=${k}`)).view.blockers.join(' ');
    expect(why).toContain('Stations differ on');
    expect(why).toMatch(/blue has 2 robots with "Raised the flag in AUTO \(1 robot\)", and at most 1 can count\. The head referee decides which\./i);

    const pick = async (path: string, value: boolean) => ok(await head.post('/api/review/adjust', { matchKey: k, values: { [path]: value }, reason: 'Fixture' }));
    await pick(flag('red', 1), true);
    await pick(flag('red', 2), true);
    await pick(flag('blue', 2), false);
    // Both flags of red: settled, and still one too many.
    expect(no(await send(), 'notReady').problems).toEqual(['1 TO PICK']);
    await pick(flag('red', 2), false);
    ok(await send());
    ok(await post());
    expect(e.state.scoring.results[k]!.sides.map((s) => s.score)).toEqual([24, 21]);
  }, 60_000);
});
