/**
 * The referee crew through the real API, one device for each tablet: an FRC
 * event with a head referee tablet, an FTC event with the head referee at the
 * desk, count only, and a playoff match with red cards. No page here, so every
 * rule that holds is one the core keeps.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { selectionView } from '@openarena/domain';
import { DEMO_EVENT_KEY, runDemo } from '../src/demo.js';
import { CODE, Event, NAME, PIN, id, no, ok, root, useRoot } from './crew-event.js';
import { everyoneHere } from './roll-call.js';

useRoot();

describe('an FRC event with a head referee tablet', () => {
  const e = new Event('frc');
  const REFS = ['ref1', 'ref2', 'ref3', 'ref4'];
  let first: string;
  let second: string;
  let third: string;
  /** Plays in both of the first two matches. */
  let team: string;
  let fingerprint: string;

  beforeAll(async () => {
    await e.setUp('frc', 'frc-2026-rebuilt', 8, 6);
    [first, second, third] = e.state.matches.order as [string, string, string];
    team = [...e.sides(first).red].find((t) => Object.values(e.sides(second)).flat().includes(t))!;
    expect(team).toBeDefined();
  }, 60_000);
  afterAll(() => e.core.close());

  it('has no crew until an admin saves one, and keeps names out of the log', async () => {
    const before = ok(await e.on('desk').get('/api/crew'));
    expect(before.setup).toBeNull();
    expect('crew' in e.state).toBe(false);
    no(await e.on('desk').post('/api/foul/add', { matchKey: first }), 'noCrew');
    expect((await e.public()).state.cards).toBeUndefined();

    expect((await e.on('desk').post('/api/crew/setup', { setup: before.starting })).status).toBe(403);
    const saved = await e.crew((s) => {
      s.fields[0].referees[0].name = NAME;
    }, { ref1: NAME });
    expect(saved.fields[0].now.map((p: any) => [p.label, p.refereeId, p.name])).toEqual([['BLUE NEAR', 'ref1', NAME], ['BLUE FAR', 'ref2', null], ['RED FAR', 'ref3', null], ['RED NEAR', 'ref4', null]]);
    expect(JSON.stringify(e.core.log.events)).not.toContain(NAME);
    expect((await e.public()).state.cards).toBeDefined();
  });

  it('lets a tablet in with its link once, and one device be the head referee with the PIN', async () => {
    for (const seat of [...REFS, 'redScorer', 'blueScorer']) await e.join(seat);
    const { path } = ok(await e.on('admin').post('/api/crew/link', { seatId: 'ref1' }));
    const token = path.split('#join=')[1];
    no(await e.on('stranger').post('/api/crew/join', { token }), 'seatTaken');
    no(await e.on('stranger').post('/api/crew/join', { token: 'x'.repeat(24) }), 'linkBad');
    ok(await e.on('ref1').post('/api/crew/join', { token }));
    no(await e.on('stranger').post('/api/crew/join', { token }), 'linkBad');
    // Signed out, the tablet's old link is done.
    ok(await e.on('ref1').post('/api/session/sign-out'));
    no(await e.on('ref1').post('/api/crew/join', { token }), 'linkBad');
    const again = ok(await e.on('admin').post('/api/crew/link', { seatId: 'ref1' })).path.split('#join=')[1];
    ok(await e.on('ref1').post('/api/crew/join', { token: again }));
    // A referee tablet is only that: it never becomes the desk, an Official, or a scorer.
    for (const [path2, body] of [['/api/match/start', {}], ['/api/head-referee/claim', { fieldId: '1', pin: PIN }], ['/api/match/abort', {}], ['/api/card/give', {}]] as const) expect((await e.on('ref1').post(path2, body)).status, path2).toBe(403);

    const head = await e.signIn('head', 'official');
    no(await head.post('/api/head-referee/claim', { fieldId: '1', pin: PIN }), 'pinNotSet');
    expect((await e.on('admin').post('/api/crew/pin', { pin: CODE, confirm: CODE, code: CODE })).status).toBe(400);
    ok(await e.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    no(await head.post('/api/head-referee/claim', { fieldId: '1', pin: '11111' }), 'pinWrong');
    ok(await head.post('/api/head-referee/claim', { fieldId: '1', pin: PIN }));
    // An Official without the job is not the head referee, also not with the PIN on another device until it takes over.
    const other = await e.signIn('other', 'official');
    no(await other.post('/api/crew/rotation', { fieldId: '1', qualification: 1, playoff: 1 }), 'headElsewhere');
    no(await other.post('/api/head-referee/claim', { fieldId: '1', pin: PIN }), 'takeOver');
    // Secrets are only hashes on disk, and nothing of a device is in the log.
    const dir = join(root, 'frc', 'machine');
    const disk = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(join(f.parentPath, f.name), 'utf8')).join('\n');
    // Not as a value of its own. Five digits in a row can turn up inside a hash.
    expect(disk).not.toMatch(new RegExp(`(?<![0-9a-zA-Z+/])${PIN}(?![0-9a-zA-Z+/])`));
    expect(disk).not.toContain(token);
    const log = JSON.stringify(e.core.log.events);
    for (const secret of [PIN, token, ...e.on('head').cookies.values(), ...e.on('ref1').cookies.values()]) expect(log).not.toContain(secret);
  });

  it('starts only with every tablet, and names the ones that are missing', async () => {
    ok(await e.on('desk').post('/api/match/load', { matchKey: first }));
    e.skew += 40_000;
    await e.here(['ref3', 'blueScorer']);
    expect(await e.noLink(first)).toEqual(['blueScorer']);
    const late = await e.on('desk').post('/api/match/start', { matchKey: first });
    expect(late.status).toBe(409);
    expect(late.body.says).toContain('RED FAR');
    expect(late.body.says).toContain('BLUE SCORER');
    expect(late.body.says).not.toContain('RED NEAR');
    await e.here();
    expect(await e.noLink(first)).toEqual([]);
    // The ready check knows a referee by the seat.
    const ready = ok(await e.on('desk').get('/api/readiness')).stations;
    expect(ready).toHaveLength(6);
    expect(ready.every((s: any) => s.here)).toBe(true);
    ok(await e.on('desk').post('/api/match/start', { matchKey: first }));
    no(await e.on('head').post('/api/crew/places', { fieldId: '1', places: { ...e.state.crew!.placed['1'], blueNear: 'ref2', blueFar: 'ref1' } }), 'matchOpen');
  });

  it('takes fouls one by one, each from its own place, and the head referee may change any', async () => {
    const foulId = id('f');
    ok(await e.foul('ref4', first, 'red', 'major', team, 'G417', foulId));
    const written = e.types().length;
    ok(await e.foul('ref4', first, 'red', 'major', team, 'G417', foulId));
    expect(e.types().length).toBe(written);
    no(await e.foul('ref4', first, 'red', 'minor', e.sides(first).blue[0]!), 'badInput');
    no(await e.foul('ref4', first, 'red', 'minor', null, null, id('f'), '2020-01-01T00:00:00.000Z'), 'earlierRun');
    expect((await e.foul('redScorer', first, 'red', 'minor')).status).toBe(403);
    no(await e.on('ref2').post('/api/foul/remove', { foulId, matchKey: first, version: 1, removed: true }), 'otherPlace');
    ok(await e.foul('ref2', first, 'blue', 'minor'));

    const [own] = ok(await e.on('ref4').get('/api/referee/context')).fouls;
    expect(own).toMatchObject({ place: 'RED NEAR', team, to: 'blue', points: 15, rule: { code: 'G417', label: 'Tip or tangle' } });
    expect(ok(await e.on('ref2').get('/api/referee/context')).fouls).toHaveLength(1);
    ok(await e.on('head').post('/api/foul/change', { foulId, matchKey: first, version: 1, side: 'red', kind: 'major', team, rule: null }));
    no(await e.on('ref4').post('/api/foul/change', { foulId, matchKey: first, version: 1, side: 'red', kind: 'minor', team, rule: null }), 'foulMoved');
    ok(await e.on('ref4').post('/api/foul/remove', { foulId, matchKey: first, version: 2, removed: true }));
    ok(await e.on('ref4').post('/api/foul/remove', { foulId, matchKey: first, version: 3, removed: false }));
    expect((await e.review()).fouls).toHaveLength(2);
    // The audience has the totals and nothing else.
    const shown = await e.public();
    expect(shown.text).not.toMatch(/foulId|f-fixture|refereeId|placeId/);
    const desk = (await e.on('desk').get('/api/state')).body;
    expect(JSON.stringify(desk)).not.toContain('f-fixture');
    // The desk reads that there is a crew, and nothing its referees entered (L12).
    expect(desk.crew.setup).toEqual(e.state.crew!.setup);
    expect([desk.crew.matches, desk.crew.cards]).toEqual([{}, {}]);
  });

  it('waits for every thumb, with the calls that go with it', async () => {
    no(await e.vote('ref2', first, 'ready', { calls: 1 }), 'matchRuns');
    await e.end(first);
    ok(await e.score('redScorer', first, 'redScorer', { 's.red.teleopFuel': 90 }));
    no(await e.vote('ref2', first, 'ready', { calls: 0 }), 'callsOnTheWay');
    ok(await e.vote('ref2', first, 'talk', { calls: 1 }));
    // The climb boxes come before the thumb, only from the referee who stands there, and at most two robots of a side climb in AUTO.
    no(await e.vote('ref4', first, 'ready', { calls: 1 }), 'callsOnTheWay');
    no(await e.score('ref4', first, 'blueNear'), 'noPlace');
    no(await e.score('redScorer', first, 'redNear'), 'noPlace');
    const climbs = Object.keys(ok(await e.on('ref4').get('/api/score/context?station=redNear')).matches[0].paths).filter((p) => p.endsWith('autoTower'));
    expect(climbs).toHaveLength(3);
    // One too many is saved with the rest, and the score waits for the head referee.
    ok(await e.score('ref4', first, 'redNear', Object.fromEntries(climbs.map((p) => [p, true]))));
    expect(ok(await e.on('head').get('/api/review')).view.blockers.join()).toContain('at most 2 can count');
    ok(await e.score('ref4', first, 'redNear', { [climbs[0]!]: true }));
    ok(await e.vote('ref4', first, 'ready', { calls: 1 }));
    ok(await e.score('ref1', first, 'blueNear'));
    ok(await e.vote('ref1', first, 'ready', { calls: 0 }));

    const v = await e.review();
    expect(v.people.map((p: any) => [p.label, p.vote])).toEqual([['BLUE FAR', 'talk'], ['RED FAR', 'waiting'], ['BLUE NEAR', 'ready'], ['RED NEAR', 'ready']]);
    expect(v.submit.blockers.map((b: any) => b.says)).toEqual(['1 TO TALK', '2 WAITING']);
    const early = no(await e.on('head').post('/api/review/submit', { matchKey: first, fingerprint: v.submit.fingerprint, allSeen: true }), 'notReady');
    expect(early.problems).toEqual(['1 TO TALK', '2 WAITING']);
    no(await e.vote('head', first, 'without', { placeId: 'redFar' }), 'tooSoonWithout');
    ok(await e.vote('ref3', first, 'ready', { calls: 0 }));
    ok(await e.vote('head', first, 'talked', { placeId: 'blueFar' }));
    ok(await e.score('blueScorer', first, 'blueScorer', { 's.blue.teleopFuel': 30 }));
    expect((await e.review()).submit.blockers).toEqual([]);
  });

  it('goes to the desk only through Submit, and comes back when something changes', async () => {
    for (const [path, body] of [['/api/review/commit', { dq: [], confirm: true }], ['/api/review/fouls-checked', { checked: true }]] as const) no(await e.on('desk').post(path, { matchKey: first, ...body }), 'oldWay');
    no(await e.on('head').post('/api/review/adjust', { matchKey: first, values: { 's.red.minorFouls': 3 }, reason: 'Fixture' }), 'oldWay');
    no(await e.on('desk').post('/api/review/adjust', { matchKey: first, values: { 's.red.teleopFuel': 3 }, reason: 'Fixture' }), 'headElsewhere');
    no(await e.on('desk').post('/api/review/disqualify', { matchKey: first, team, marked: true }), 'headElsewhere');
    no(await e.on('desk').post('/api/review/post', { matchKey: first, fingerprint: (await e.review()).submit.fingerprint }), 'notSubmitted');
    no(await e.on('head').post('/api/review/submit', { matchKey: first, fingerprint: (await e.review()).submit.fingerprint }), 'notReady');

    const early = await e.submit(first);
    no(await e.vote('ref3', first, 'waiting'), 'withTheDesk');
    // A foul that arrives late still counts: the score goes back to the head referee.
    expect(ok(await e.foul('ref3', first, 'red', 'minor')).late).toBe('afterSubmit');
    no(await e.on('desk').post('/api/review/post', { matchKey: first, fingerprint: early }), 'changed');
    expect((await e.review()).submit.state).toBe('changed');
    ok(await e.vote('ref3', first, 'ready', { calls: 1 }));
    await e.submit(first);
    ok(await e.on('desk').post('/api/review/send-back', { matchKey: first, fingerprint: (await e.console(first)).submit.fingerprint, reason: 'card' }));
    expect((await e.review()).submit).toMatchObject({ state: 'sentBack', sentBack: { reason: 'card' } });

    ok(await e.on('head').post('/api/card/give', { cardId: id('c'), version: 1, matchKey: first, side: 'red', team, card: 'yellow', rule: 'G417', matchClock: 36 }));
    no(await e.on('desk').post('/api/card/give', { cardId: id('c'), version: 1, matchKey: first, side: 'red', team, card: 'red', rule: 'G417', matchClock: 36 }), 'headElsewhere');
    expect((await e.public()).text).not.toMatch(/yellow/);
    fingerprint = await e.submit(first);
  });

  it('is posted once the card was read aloud, and the card shows with the result', async () => {
    no(await e.on('desk').post('/api/review/post', { matchKey: first, fingerprint }), 'announceFirst');
    const before = await e.console(first);
    expect(before.waitingFor).toBe('Read the card aloud first, then press CARD ANNOUNCED.');
    expect(before.announce.lines).toEqual([`Red alliance, team ${team}. Yellow card. G417 Tip or tangle.`]);
    ok(await e.on('desk').post('/api/review/announced', { matchKey: first, fingerprint }));
    expect((await e.console(first)).canPost).toBe(true);
    const mark = e.core.log.lastSeq;
    ok(await e.on('desk').post('/api/review/post', { matchKey: first, fingerprint }));
    expect(e.types(mark)).toEqual(['score.review.decided', 'score.final', 'match.committed', 'rankings.updated', 'match.posted', 'card.issued']);
    no(await e.on('desk').post('/api/review/post', { matchKey: first, fingerprint }), 'posted');
    // Red: 90 FUEL, one AUTO climb, and one minor foul of blue. Blue: 30 FUEL, one major and one minor foul of red.
    const result = e.state.scoring.results[first]!;
    expect(result.sides[1]!.score).toBe(30 + 15 + 5);
    expect(result.cards).toMatchObject([{ team, card: 'yellow', second: false }]);
    const shown = await e.public();
    expect(shown.state.cards).toEqual({ teams: { [team]: 'yellow' }, alliances: {} });
    expect(shown.text).not.toMatch(/f-fixture|refereeId|placeId/);
    for (const text of await e.openTexts()) expect(text).toContain('"rule":"G417"');
    // Known, but it no longer changes the score.
    expect(ok(await e.foul('ref3', first, 'red', 'major')).late).toBe('afterPost');
    expect(e.state.scoring.results[first]!.sides[1]!.score).toBe(50);
    expect(ok(await e.on('head').get(`/api/review?match=${first}`)).view.totals.blue).toBe(50);
    expect(e.at('blueNear')).toBe('ref1');
  });

  it('stops for the head referee at once, tells every screen who did, and is played again', async () => {
    await e.run(second);
    ok(await e.foul('ref1', second, 'blue', 'major'));
    const faulty = id('c');
    const side = e.sides(second).red.includes(team) ? 'red' : 'blue';
    ok(await e.on('head').post('/api/card/give', { cardId: faulty, version: 1, matchKey: second, side, team, card: 'yellow', rule: 'G201', matchClock: 5 }));
    // No match key, no reason, no PIN.
    ok(await e.on('head').post('/api/match/abort', {}));
    expect(e.state.matches.byKey[second]).toMatchObject({ state: 'aborted', stopped: { role: 'headReferee', device: 'HEAD REFEREE TABLET' } });
    expect(ok(await e.on('ref1').get('/api/referee/context')).match.stopped).toMatchObject({ by: 'HEAD REFEREE', device: 'HEAD REFEREE TABLET', driversTold: null, decided: null });
    expect((await e.public()).state.matches.byKey[second].stopped).toMatchObject({ device: 'HEAD REFEREE TABLET' });
    ok(await e.on('desk').post('/api/match/abort', { matchKey: second }));
    ok(await e.on('desk').post('/api/match/drivers-told', { matchKey: second }));
    expect((await e.review()).match.stopped.driversTold).not.toBeNull();

    no(await e.on('desk').post('/api/match/replay', { matchKey: second, cause: 'arenaFault' }), 'headElsewhere');
    no(await e.on('head').post('/api/match/replay', { matchKey: second }), 'replayCause');
    no(await e.on('head').post('/api/match/replay', { matchKey: second, cause: 'arenaFault' }), 'replayCards');
    ok(await e.on('head').post('/api/match/replay', { matchKey: second, cause: 'arenaFault', cards: { [faulty]: true } }));
    const earlier = e.startedAt(second);
    await e.run(second);
    expect((await e.review()).fouls).toEqual([]);
    expect((await e.review()).cards).toEqual([]);
    expect(e.state.matches.byKey[second]!.stopped).toBeUndefined();
    no(await e.foul('ref1', second, 'blue', 'major', null, null, id('f'), earlier), 'earlierRun');
  });

  it('goes on without a lost tablet, turns the second yellow red, and moves the referees after two matches', async () => {
    const side = e.sides(second).red.includes(team) ? 'red' : 'blue';
    ok(await e.on('head').post('/api/card/give', { cardId: id('c'), version: 1, matchKey: second, side, team, card: 'yellow', rule: 'G417', matchClock: 36 }));
    await e.end(second);
    await e.scorers(second, { 's.red.teleopFuel': 10 }, { 's.blue.teleopFuel': 20 });
    // BLUE NEAR, who also scores the climbs, is gone.
    await e.thumbs(second, ['ref1']);
    e.skew += 22_000;
    await e.here(['ref1']);
    const v = await e.review();
    expect(v.people[0]).toMatchObject({ label: 'BLUE NEAR', link: 'lost', canGoWithout: true });
    expect(v.submit.blockers.map((b: any) => b.says)).toEqual(['1 NO LINK']);
    expect(v.cards).toMatchObject([{ given: 'yellow', card: 'red', second: true, noMajorFoul: true }]);
    ok(await e.vote('head', second, 'without', { placeId: 'blueNear' }));
    expect(e.state.scoring.lost[second]?.blueNear).toBeDefined();
    // Its climbs were never sent, so the head referee sets them.
    const pick = ok(await e.on('head').get('/api/review')).view.lostUnset.flatMap((l: any) => l.paths);
    expect((await e.review()).submit.blockers).toMatchObject([{ code: 'toPick', count: pick.length }]);
    ok(await e.on('head').post('/api/review/adjust', { matchKey: second, values: Object.fromEntries(pick.map((p: any) => [p.path ?? p, String(p.path ?? p).endsWith('autoTower') ? false : 0])), reason: 'Tablet lost' }));

    // The head referee turns the direction around, and back. A page that sends only the numbers keeps it.
    const turn = async (more: object) => ok(await e.on('head').post('/api/crew/rotation', { fieldId: '1', qualification: 2, playoff: 3, ...more }));
    const goes = async () => (await e.review()).next.places.map((p: any) => p.refereeId);
    await turn({ direction: 'counterclockwise' });
    await turn({});
    expect(await goes()).toEqual(['ref2', 'ref3', 'ref4', 'ref1']);
    await turn({ direction: 'clockwise' });
    expect(await goes()).toEqual(['ref4', 'ref1', 'ref2', 'ref3']);
    expect((await e.review()).next).toMatchObject({ inMatches: 1 });
    const seen = await e.submit(second);
    // A no-show marked now was not on the page the head referee sent: it comes back, and with the mark taken out too.
    const absent = e.sides(second)[side === 'red' ? 'blue' : 'red'][0]!;
    const mark = async (kind: string) => ok(await e.on('admin').post('/api/schedule/edit', { kind, matchKey: second, team: absent, ...(kind === 'noShow' ? { counts: 'zero' } : {}), reason: 'Fixture' }));
    const since = e.core.log.lastSeq;
    await mark('noShow');
    expect(e.types(since)).toEqual(['match.scheduled', 'desk.schedule.edited', 'desk.review.takenBack']);
    no(await e.on('desk').post('/api/review/post', { matchKey: second, fingerprint: seen }), 'changed');
    expect((await e.review()).submit.state).toBe('changed');
    expect(ok(await e.on('head').get('/api/review')).view.noShows).toMatchObject([{ team: absent, counts: 'zero' }]);
    await mark('clearNoShow');
    expect(await e.submit(second)).toBe(seen);
    await e.post(second);
    const result = e.state.scoring.results[second]!;
    expect(result.sides.flatMap((s) => s.disqualified)).toEqual([team]);
    // The screens get the disqualified list too, and the team has 0 ranking points from this match.
    const shown = (await e.public()).state;
    expect(shown.results[second].sides.flatMap((s: any) => s.disqualified)).toEqual([team]);
    const row = shown.rankings.standings.rows.find((r: any) => r.team === team);
    const of = (key: string) => Object.values(e.state.scoring.results[key]!.sides.find((s) => s.teams.includes(team))!.rankingPoints).reduce((a, b) => a + b, 0);
    expect(of(second)).toBeGreaterThan(0);
    expect(row).toMatchObject({ matchesCounted: 2, rankingScore: of(first) / 2 });
    expect(result.playedScores).toBeUndefined();
    expect(e.core.log.events.filter((x) => x.type === 'card.issued').map((x) => (x.data as any).card)).toEqual(['yellow', 'red']);
    expect(e.state.crew!.placed['1']).toEqual({ blueNear: 'ref4', blueFar: 'ref1', redFar: 'ref2', redNear: 'ref3' });
    // The tablet changes with its referee.
    expect(ok(await e.on('ref4').get('/api/referee/context')).you).toMatchObject({ label: 'BLUE NEAR', stationId: 'blueNear' });
    no(await e.on('ref1').get('/api/score/context?station=blueNear'), 'noPlace');
    // A correction needs the head referee too.
    const fix = { matchKey: second, values: { 's.red.teleopFuel': 11 }, reason: 'Fixture', confirm: true };
    const before = e.core.log.events.length;
    no(await e.on('other').post('/api/correction', fix), 'pinNeeded');
    no(await e.on('other').post('/api/correction', { ...fix, pin: '11111' }), 'pinWrong');
    expect(e.core.log.events.length).toBe(before);
    // The PIN typed there is enough, and the head referee keeps the job.
    ok(await e.on('other').post('/api/correction', { ...fix, pin: PIN }));
    no(await e.on('other').post('/api/foul/add', { foulId: id('f'), matchKey: second }), 'headElsewhere');
    ok(await e.on('head').post('/api/correction', { matchKey: second, values: { 's.red.teleopFuel': 12 }, reason: 'Fixture', confirm: true }));
    expect(e.state.scoring.results[second]!.cards).toMatchObject([{ card: 'red', second: true }]);
    e.sound();
  });

  it('calls the desk from a tablet, stops nothing, and keeps the call until the desk answers', async () => {
    const before = await e.public();
    const states = () => Object.values(e.state.matches.byKey).map((r) => r.state);
    const was = states();
    const from = e.core.log.events.at(-1)!.seq;
    const callId = 'call-fixture-1';
    expect(ok(await e.on('ref1').post('/api/emergency/call', { callId, agoMs: 5000 }))).toMatchObject({ callId, answered: false });
    // Sent twice, and pressed twice: one call.
    ok(await e.on('ref1').post('/api/emergency/call', { callId }));
    expect(ok(await e.on('ref1').post('/api/emergency/call', { callId: 'call-fixture-2' })).callId).toBe(callId);
    ok(await e.on('redScorer').post('/api/emergency/call', { callId: 'call-fixture-3' }));
    const { calls } = ok(await e.on('desk').get('/api/emergency/calls'));
    const stands = ok(await e.on('ref1').get('/api/referee/context')).you.label;
    expect(calls.map((c: any) => [c.label, c.name, c.fieldId])).toEqual([[stands, NAME, '1'], ['RED SCORER', null, '1']]);
    expect(Date.parse(e.core.log.events.find((x) => x.type === 'desk.emergency.called')!.at) - Date.parse(calls[0].at)).toBeGreaterThanOrEqual(4900);
    expect(states()).toEqual(was);
    expect(e.types(from)).toEqual(['desk.emergency.called', 'desk.emergency.called']);
    expect(JSON.stringify(e.core.log.events)).not.toContain(NAME);
    expect((await e.public()).state.calls).toBeUndefined();
    expect(before.state.calls).toBeUndefined();
    // Only the desk answers, and nobody calls without a sign-in.
    expect((await e.on('ref1').post('/api/emergency/answer', { callId })).status).toBe(403);
    expect((await e.on('nobody').post('/api/emergency/call', { callId: 'call-fixture-4' })).status).toBe(401);
    expect((await e.on('ref1').post('/api/emergency/call', {})).status).toBe(400);
    ok(await e.on('desk').post('/api/emergency/answer', { callId }));
    ok(await e.on('desk').post('/api/emergency/answer', { callId }));
    expect(ok(await e.on('ref1').get(`/api/emergency/call?call=${callId}`)).answered).toBe(true);
    expect(e.types(from).filter((t) => t === 'desk.emergency.answered')).toHaveLength(1);
    e.sound();
  });

  it('keeps every seat, the job, the call, and the match over a restart', async () => {
    await e.run(third);
    ok(await e.foul('ref4', third, 'red', 'minor'));
    await e.core.close();
    await e.open('frc', 'crew-shop');
    expect(ok(await e.on('ref4').get('/api/referee/context'))).toMatchObject({ you: { placeId: 'blueNear' }, fouls: [{ kind: 'minor' }] });
    expect((await e.review()).head.holder).toBe('you');
    expect(ok(await e.on('desk').get('/api/emergency/calls')).calls.map((c: any) => c.label)).toEqual(['RED SCORER']);
    ok(await e.on('desk').post('/api/match/abort', {}));
    expect(e.state.matches.byKey[third]!.stopped).toMatchObject({ role: 'desk', device: 'THIS COMPUTER' });
    // Out of the log, a freed tablet has no place. It joined with a link, so it cannot pick one either (crew-faults.test.ts).
    ok(await e.on('desk').post('/api/crew/free', { seatId: 'ref2' }));
    expect(no(await e.on('ref2').get('/api/referee/context'), 'noPlace').seats).toEqual([]);
  });
});

describe('an FTC event with the head referee at the desk', () => {
  const e = new Event('ftc');
  beforeAll(async () => {
    await e.setUp('ftc', 'ftc-2026-27-biobuzz', 8, 2);
    await e.crew((s) => {
      s.headReferee = 'desk';
    });
    ok(await e.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    for (const seat of ['ref1', 'ref2', 'redScorer', 'blueScorer']) await e.join(seat);
  }, 60_000);
  afterAll(() => e.core.close());

  it('plays a match to its post: the desk settles a dispute, answers for a referee, and types the PIN for a card', async () => {
    const matchKey = e.state.matches.order[0]!;
    const desk = e.on('desk');
    await e.run(matchKey);
    const foulId = id('f');
    ok(await e.foul('ref1', matchKey, 'red', 'major', e.sides(matchKey).red[0]!, null, foulId));
    ok(await e.foul('ref2', matchKey, 'red', 'minor'));
    await e.end(matchKey);
    await e.scorers(matchKey);
    ok(await e.vote('ref1', matchKey, 'talk', { calls: 1 }));
    // They talked, and it was no foul.
    ok(await desk.post('/api/foul/remove', { foulId, matchKey, version: 1, removed: true }));
    ok(await e.vote('desk', matchKey, 'talked', { placeId: 'redRef' }));
    ok(await e.vote('desk', matchKey, 'ready', { placeId: 'blueRef' }));

    const card = { cardId: id('c'), version: 1, matchKey, side: 'blue', team: e.sides(matchKey).blue[0]!, card: 'red', rule: 'Fixture words', matchClock: 20 };
    // A page that did not ask for the PIN yet is no wrong try, so it never locks the desk out.
    for (let i = 0; i < 12; i += 1) no(await desk.post('/api/card/give', card), 'pinNeeded');
    no(await desk.post('/api/card/give', { ...card, pin: '11111' }), 'pinWrong');
    ok(await desk.post('/api/card/give', { ...card, pin: PIN }));
    no(await desk.post('/api/review/disqualify', { matchKey, team: e.sides(matchKey).red[1], marked: true }), 'pinNeeded');
    const { fingerprint } = (await e.review('desk', matchKey)).submit;
    no(await desk.post('/api/review/post', { matchKey, fingerprint, allSeen: true }), 'announceFirst');
    await e.post(matchKey, { allSeen: true });
    const result = e.state.scoring.results[matchKey]!;
    expect(result.sides.map((s) => [s.score, s.disqualified])).toEqual([[0, []], [5, [card.team]]]);
    // The typed rule may name a person: the crew reads it, and nothing that needs no sign-in has it.
    expect(result.cards![0]!.rule).toBe('Fixture words');
    for (const text of await e.openTexts()) {
      expect(text).toContain(card.cardId);
      expect(text).not.toContain('Fixture words');
    }
    // In FTC the referees stay.
    expect(e.state.crew!.placed['1']).toEqual({ redRef: 'ref1', blueRef: 'ref2' });
    e.sound();
  });

  it('keeps the old way for a practice match, with fouls', async () => {
    const teams = Object.values(e.sides(e.state.matches.order[0]!));
    const opened = ok(await e.on('desk').post('/api/practice/open', { fieldId: '1', sides: [{ id: 'red', teams: teams[0] }, { id: 'blue', teams: teams[1] }] }));
    const matchKey = e.state.matches.onField['1']!;
    expect(opened.ok).toBe(true);
    ok(await e.on('desk').post('/api/match/start', { matchKey }));
    ok(await e.foul('ref1', matchKey, 'red', 'major'));
    await e.end(matchKey);
    ok(await e.on('desk').post('/api/review/commit', { matchKey, dq: [] }));
    expect(e.state.scoring.results[matchKey]!.sides.map((s) => s.score)).toEqual([0, 20]);
  });
});

describe('an FRC event that only counts fouls', () => {
  const e = new Event('count');
  beforeAll(async () => {
    await e.setUp('frc', 'frc-2026-rebuilt', 6, 2);
    await e.crew((s) => {
      s.missingTablet = 'askDesk';
      // Two people score blue.
      s.fields[0].scorers.push({ ...s.fields[0].scorers[1], stationId: 'blueScorer2', label: 'BLUE SCORER 2' });
    });
    expect(ok(await e.on('admin').get('/api/crew'))).toMatchObject({ foulRecord: 'full', countOnlyAllowed: true, foulRecordLocked: false });
    ok(await e.on('admin').post('/api/event/rules', { changes: [{ key: 'crew.foulRecord', value: 'countOnly' }] }));
    expect(ok(await e.on('admin').get('/api/crew'))).toMatchObject({ foulRecord: 'countOnly' });
    ok(await e.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    for (const seat of ['ref1', 'ref2', 'ref3', 'ref4', 'redScorer', 'blueScorer', 'blueScorer2']) await e.join(seat);
    await e.signIn('head', 'official');
    ok(await e.on('head').post('/api/head-referee/claim', { fieldId: '1', pin: PIN }));
  }, 60_000);
  afterAll(() => e.core.close());

  const tap = (who: string, matchKey: string, kind: string, by = 1, tapId = id('t')) => e.on(who).post('/api/foul/count', { tap: tapId, matchKey, startedAt: e.startedAt(matchKey), side: 'red', kind, by });

  it('adds up the tablets, survives a restart, and logs only four numbers at Submit', async () => {
    const matchKey = e.state.matches.order[0]!;
    await e.run(matchKey);
    no(await e.foul('ref1', matchKey, 'red', 'minor'), 'countOnly');
    const back = await e.on('admin').post('/api/event/rules', { changes: [{ key: 'crew.foulRecord', value: 'full' }] });
    expect(back.status, JSON.stringify(back.body)).toBe(409);
    expect(ok(await e.on('admin').get('/api/crew'))).toMatchObject({ foulRecord: 'countOnly', foulRecordLocked: true });
    const same = id('t');
    ok(await tap('ref1', matchKey, 'minor', 1, same));
    ok(await tap('ref1', matchKey, 'minor', 1, same));
    ok(await tap('ref2', matchKey, 'minor'));
    ok(await tap('head', matchKey, 'major'));
    ok(await tap('ref3', matchKey, 'major', -1));
    expect(e.types()).not.toContain('desk.foul.counted');
    await e.core.close();
    await e.open('frc', 'crew-shop');
    // A tablet cannot take back what another one counted.
    expect((await e.review()).count).toMatchObject({ total: { red: { minor: 2, major: 1 } }, agrees: true });
    await e.end(matchKey);
    await e.scorers(matchKey, {}, { 's.blue.teleopFuel': 5 });
    ok(await e.score('blueScorer2', matchKey, 'blueScorer2', { 's.blue.teleopFuel': 4 }));
    for (const [placeId, who] of Object.entries(e.state.crew!.matches[matchKey]!.places)) {
      if (placeId.endsWith('Near')) ok(await e.score(who!, matchKey, placeId));
      const count = ok(await e.on(who!).get('/api/referee/context')).count;
      ok(await e.vote(who!, matchKey, 'ready', { calls: count.red.minor + count.red.major + count.blue.minor + count.blue.major }));
    }
    const total = (value: number, saw: number) => e.on('head').post('/api/foul/total', { matchKey, startedAt: e.startedAt(matchKey), side: 'red', kind: 'minor', value, saw });
    no(await total(3, 1), 'changed');
    ok(await total(3, 2));
    expect((await e.review()).count).toMatchObject({ total: { red: { minor: 3, major: 1 } }, agrees: false });
    // The two scorers do not agree, so the head referee picks.
    expect((await e.review()).submit.blockers.map((b: any) => b.says)).toEqual(['1 TO PICK']);
    ok(await e.on('head').post('/api/review/adjust', { matchKey, values: { 's.blue.teleopFuel': 5 }, reason: 'Counted again' }));
    await e.submit(matchKey);
    const logged = e.core.log.events.filter((x) => x.type === 'desk.foul.counted');
    expect(logged.map((x) => (x.data as any).counts)).toEqual([{ red: { minor: 3, major: 1 }, blue: { minor: 0, major: 0 } }]);
    await e.post(matchKey);
    expect(e.state.scoring.results[matchKey]!.sides[1]!.score).toBe(3 * 5 + 15 + 5);
    e.sound();
  });
});

describe('red cards in playoffs', () => {
  const e = new Event('playoffs');
  beforeAll(async () => {
    await e.open('ftc', DEMO_EVENT_KEY);
    await runDemo(e.core, { adminCode: CODE, playMatches: Number.MAX_SAFE_INTEGER, startAt: '2027-03-06T09:00:00.000-08:00', timeZone: 'America/Los_Angeles', seed: 'playoffs' });
    const desk = await e.signIn('desk', 'desk');
    await e.signIn('admin', 'admin');
    await everyoneHere(desk, () => e.state);
    ok(await desk.post('/api/playoffs/selection/start', { allianceCount: 4 }));
    for (let i = 0; i < 4; i += 1) {
      const view = selectionView(e.state.playoffs)!;
      ok(await desk.post('/api/playoffs/selection/answer', { alliance: view.onClock!.alliance, team: view.available[0], response: 'accepted' }));
    }
    ok(await desk.post('/api/playoffs/selection/finish'));
    ok(await desk.post('/api/playoffs/bracket/publish'));
    await e.crew((s) => {
      s.headReferee = 'desk';
    });
    ok(await e.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    for (const seat of ['ref1', 'ref2', 'redScorer', 'blueScorer']) await e.join(seat);
  }, 120_000);
  afterAll(() => e.core.close());

  const play = async (matchKey: string, cards: Array<{ side: string; card: string; clock: number }>) => {
    await e.run(matchKey);
    for (const { side, card, clock } of cards) ok(await e.on('desk').post('/api/card/give', { cardId: id('c'), version: 1, matchKey, side, team: null, card, rule: 'Fixture words', matchClock: clock, pin: PIN }));
    await e.end(matchKey);
    await e.scorers(matchKey, { 's.red.teleopGears': 6 }, { 's.blue.teleopGears': 2 });
    await e.thumbs(matchKey);
    // The desk and the head referee see the 0 before the post, with what was played beside it.
    const { match, announce } = await e.console(matchKey);
    for (const s of match.sides) {
      const red = cards.some((c) => c.side === s.id);
      expect([s.score === 0, s.played > 0]).toEqual([red, red]);
      if (red) expect(announce.lines).toContain(`Alliance ${s.alliance}, red card. Fixture words.`);
    }
    await e.post(matchKey, { allSeen: true });
    return e.state.scoring.results[matchKey]!;
  };
  const seriesOf = (matchKey: string) => e.state.playoffs.bracket.matchSeries[matchKey]!;

  it('gives a red alliance 0, keeps the score as played, and the bracket follows', async () => {
    const matchKey = 'sf1m1';
    const { red, blue } = seriesOf(matchKey);
    const result = await play(matchKey, [{ side: 'red', card: 'red', clock: 30 }]);
    expect(result.sides[0]!.score).toBe(0);
    expect(result.playedScores!.red).toBeGreaterThan(result.playedScores!.blue!);
    expect(result.sides[0]!.disqualified).toEqual(e.sides(matchKey).red);
    expect(result.result).toEqual({ winner: 'blue', tie: false });
    expect(e.state.playoffs.bracket.advanced).toMatchObject([{ winner: blue, loser: red }]);
    const { state, text } = await e.public();
    expect(state.cards.alliances).toEqual({ [red!]: 'yellow' });
    // Everyone else sees 0 for it, in every number, and nothing that says what it had.
    const played = result.playedScores!.red!;
    const [mine, other] = state.results[matchKey].sides;
    expect(mine.parts.length).toBeGreaterThan(0);
    expect([mine.score, mine.rankingPoints, ...mine.parts.map((p: any) => p.points), ...mine.cardPoints].filter((n) => n !== 0)).toEqual([{}]);
    expect(Object.values(mine.aggregates).filter((n) => n !== 0)).toEqual([]);
    expect(other.score).toBe(result.sides[1]!.score);
    expect(state.playoffs.bracket.series.find((s: any) => s.matchKey === matchKey || s.seriesId === 'M1').scores).toMatchObject({ red: 0 });
    expect(text).not.toContain('playedScores');
    expect(text).not.toContain(`"score":${played}`);
    const final = (await e.feed()).filter((x) => x.type === 'score.final' && x.matchKey === matchKey);
    expect(final).toHaveLength(1);
    expect(final[0].data.sides[0].score).toBe(0);
    expect(JSON.stringify(final[0].data)).not.toMatch(new RegExp(`playedScores|breakdown|\\b${played}\\b`));
    e.sound();
  });

  it('lets the alliance with the later red card win when both have one', async () => {
    const matchKey = 'sf2m1';
    const result = await play(matchKey, [{ side: 'red', card: 'red', clock: 50 }, { side: 'blue', card: 'red', clock: 40 }]);
    expect(result.sides.map((s) => s.score)).toEqual([0, 0]);
    expect(result.outcome).toMatchObject({ winner: 'red', tie: false });
    e.sound();
  });

  it('counts a card only for the alliance that got it, when a correction brings another one to the match, and when it comes back', async () => {
    const desk = e.on('desk');
    const matchKey = e.state.matches.order.find((k) => e.state.playoffs.bracket.matchSeries[k] && e.state.matches.byKey[k]!.state === 'scheduled')!;
    const first = seriesOf('sf1m1');
    const side = seriesOf(matchKey).red === first.red ? 'red' : 'blue';
    expect(seriesOf(matchKey)[side]).toBe(first.red);
    const cardId = id('c');
    const card = { cardId, matchKey, side, team: null, card: 'red', rule: 'Fixture words', matchClock: null, pin: PIN };
    const official = await e.signIn('official', 'official');
    const correct = async (dq: string[]) => ok(await official.post('/api/correction', { matchKey: 'sf1m1', values: {}, dq, reason: 'Fixture reason', confirm: true, pin: PIN }));
    const shown = async () => {
      const { cards, match } = await e.console(matchKey);
      return [cards.map((c: any) => [c.cardId, c.side, c.alliance]), match.cardsAway, e.core.engine.crew!.redTeams(e.state.matches.byKey[matchKey]!)];
    };
    const dq = e.sides('sf1m1').red;
    const lost = e.sides(matchKey)[side];
    ok(await desk.post('/api/match/load', { matchKey }));
    ok(await desk.post('/api/card/give', { ...card, version: 1 }));
    expect(await shown()).toEqual([[[cardId, side, first.red]], undefined, lost]);

    ok(await desk.post('/api/match/unload', { matchKey }));
    await correct([]);
    expect(seriesOf(matchKey)[side]).toBe(first.blue);
    ok(await desk.post('/api/match/load', { matchKey }));
    expect(await shown()).toEqual([[], [`Alliance ${first.red} does not play this match now. Its red card here does not count. It still counts for its later matches.`], []]);
    // A tablet that is behind changes the card: it does not move to the other alliance.
    no(await desk.post('/api/card/give', { ...card, version: 2 }), 'cardMoved');

    ok(await desk.post('/api/match/unload', { matchKey }));
    await correct(dq);
    expect(seriesOf(matchKey)[side]).toBe(first.red);
    ok(await desk.post('/api/match/load', { matchKey }));
    expect(await shown()).toEqual([[[cardId, side, first.red]], undefined, lost]);
    ok(await desk.post('/api/card/take-back', { cardId, version: 1, reason: 'Fixture reason', pin: PIN }));
    ok(await desk.post('/api/match/unload', { matchKey }));
    e.sound();
  });

  it('keeps the order of the cards across a replay and a changed rule', async () => {
    const matchKey = e.state.matches.order.find((k) => e.state.playoffs.bracket.matchSeries[k] && e.state.matches.byKey[k]!.state === 'scheduled')!;
    const card = { version: 1, matchKey, team: null, card: 'red', rule: 'Fixture words', pin: PIN };
    const early = id('c');
    await e.run(matchKey);
    ok(await e.on('desk').post('/api/card/give', { ...card, cardId: early, side: 'red', matchClock: 120 }));
    ok(await e.on('desk').post('/api/match/abort', { matchKey }));
    ok(await e.on('desk').post('/api/match/replay', { matchKey, cause: 'notSafe', cards: { [early]: false } }));
    await e.run(matchKey);
    ok(await e.on('desk').post('/api/card/give', { ...card, cardId: id('c'), side: 'blue', matchClock: 40 }));
    ok(await e.on('desk').post('/api/card/give', { ...card, cardId: early, version: 2, side: 'red', rule: 'Other words', matchClock: 90 }));
    expect(e.state.crew!.cards[early]).toMatchObject({ rule: 'Other words', matchClock: 120 });
    await e.end(matchKey);
    await e.scorers(matchKey, { 's.red.teleopGears': 6 }, { 's.blue.teleopGears': 2 });
    await e.thumbs(matchKey);
    await e.post(matchKey, { allSeen: true });
    expect(e.state.scoring.results[matchKey]!.outcome).toMatchObject({ winner: 'blue', tie: false });
    e.sound();
  });
});

describe('goals that take turns, in the season that has them', () => {
  const e = new Event('goals');
  let key: string;
  /** Seconds into the match, on the clock of the core. */
  const at = (sec: number) => {
    e.skew += Date.parse(e.startedAt(key)!) + sec * 1000 - (Date.now() + e.skew);
  };
  const count = async (red: number | null, blue: number | null) => {
    if (red !== null) ok(await e.score('redScorer', key, 'redScorer', { 's.red.autoFuel': red }, false));
    if (blue !== null) ok(await e.score('blueScorer', key, 'blueScorer', { 's.blue.autoFuel': blue }, false));
  };
  const say = (who: string, first: unknown, startedAt = e.startedAt(key)) => e.on(who).post('/api/match/goal-first', { matchKey: key, startedAt, first });
  const now = () => e.state.matches.byKey[key]!.goalFirst;
  const load = async (n: number) => {
    key = e.state.matches.order[n]!;
    await e.run(key);
  };
  const finish = async () => {
    at(170);
    await e.end(key);
  };

  beforeAll(async () => {
    await e.setUp('frc', 'frc-2026-rebuilt', 8, 3);
    await e.crew();
    for (const seat of ['ref1', 'ref2', 'ref3', 'ref4', 'redScorer', 'blueScorer']) await e.join(seat);
    ok(await e.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    const head = await e.signIn('head', 'official');
    ok(await head.post('/api/head-referee/claim', { fieldId: '1', pin: PIN }));
  }, 60_000);
  afterAll(() => e.core.close());

  it('says nothing until AUTO is over and both sides sent a count, then the side with less FUEL is first', async () => {
    await load(0);
    at(12);
    await count(5, 3);
    expect(now()).toBeUndefined();
    at(21);
    await count(6, null);
    expect(now()).toEqual({ side: 'blue', by: 'count' });
    expect((await e.public()).state.matches.byKey[key].goalFirst).toEqual({ side: 'blue', by: 'count' });
    // Level: the field picks, so nobody knows until a person says it.
    await count(null, 6);
    expect(now() ?? null).toBeNull();
    await count(null, 8);
    expect(now()).toEqual({ side: 'red', by: 'count' });
    // The rule is in the pack, and the screens get it with the season.
    expect(e.core.engine.pack()!.goalShifts).toMatchObject({ goal: 'HUB', inactiveFirst: 'most', periods: ['shift1', 'shift2', 'shift3', 'shift4'] });
  });

  it('stays as it is once the first shift runs, whatever the counts say, and a person can still change it', async () => {
    at(40);
    await count(20, null);
    expect(now()).toEqual({ side: 'red', by: 'count' });
    ok(await say('redScorer', 'blue'));
    expect(now()).toEqual({ side: 'blue', by: 'scorer' });
  });

  it('is the word of the head referee from the first tap on, and never changes a score', async () => {
    const before = e.core.log.lastSeq;
    const totals = JSON.stringify(e.core.engine.liveTotals(key));
    ok(await say('head', 'red'));
    ok(await say('head', 'red'));
    expect(e.types(before)).toEqual(['desk.match.goalFirst']);
    expect(now()).toEqual({ side: 'red', by: 'referee' });
    no(await say('blueScorer', 'blue'), 'headSetIt');
    ok(await say('blueScorer', 'red'));
    await count(1, null);
    expect(now()).toEqual({ side: 'red', by: 'referee' });
    await count(20, null);
    expect(JSON.stringify(e.core.engine.liveTotals(key))).toBe(totals);
    ok(await say('head', 'blue'));
    expect(now()).toEqual({ side: 'blue', by: 'referee' });
    e.sound();
  });

  it('refuses a referee tablet, a stranger, a wrong side, an earlier run, and a match that is over', async () => {
    expect((await say('ref1', 'red')).status).toBe(403);
    expect((await say('stranger', 'red')).status).toBeGreaterThanOrEqual(401);
    expect((await say('head', 'green')).status).toBe(422);
    no(await say('head', 'red', '2020-01-01T00:00:00.000Z'), 'earlierRun');
    await finish();
    expect((await say('head', 'red')).status).toBe(409);
    expect(now()).toEqual({ side: 'blue', by: 'referee' });
  });

  it('puts the game pieces of both sides with the live score, and nothing more', async () => {
    expect(e.core.engine.liveTotals(key)).toEqual([expect.objectContaining({ id: 'red', pieces: 20 }), expect.objectContaining({ id: 'blue', pieces: 8 })]);
    let live: any;
    for (let i = 0; i < 40 && !live?.some((s: any) => s.pieces === 20); i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      live = (await e.public()).state.live[key];
    }
    expect(live).toEqual([{ id: 'red', score: expect.any(Number), pieces: 20 }, { id: 'blue', score: expect.any(Number), pieces: 8 }]);
  });
});
