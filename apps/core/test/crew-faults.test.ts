/**
 * The referee crew when something goes wrong: a tablet that sends twice, a disk that is full in the middle of a press,
 * a tablet that a new person picks up, and a tablet that says it is another one. Through the real API.
 */

import { WebSocket } from 'ws';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CODE, Event, PIN, id, no, ok, useRoot } from './crew-event.js';
import { disk, useHeldDisk } from './held-disk.js';

useRoot();
let undo: () => void;
beforeAll(() => {
  undo = useHeldDisk();
});
afterEach(() => disk.reset());
afterAll(() => undo());

/** The disk refuses the save that has this kind of line, once. Every line of one press is in one save. */
function fullDisk(type: string): void {
  disk.refuse = (text) => {
    if (!text.includes(`"type":"${type}"`)) return false;
    disk.refuse = null;
    return true;
  };
}

const REFS = ['ref1', 'ref2', 'ref3', 'ref4'];
const claim = (e: Event, who: string, more: object = {}) => e.on(who).post('/api/head-referee/claim', { fieldId: '1', pin: PIN, ...more });

describe('a crew with a head referee tablet', () => {
  const e = new Event('faults');
  let order: string[];
  const links = new Map<string, string>();

  beforeAll(async () => {
    await e.setUp('frc', 'frc-2026-rebuilt', 8, 6);
    await e.crew();
    order = [...e.state.matches.order];
    ok(await e.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    for (const seat of [...REFS, 'redScorer', 'blueScorer']) links.set(seat, await e.join(seat));
    await e.signIn('head', 'official');
    ok(await claim(e, 'head'));
  }, 60_000);
  afterAll(() => e.core.close());

  /** Plays a match until the score is with the desk, with nothing to read aloud. */
  const played = async (matchKey: string) => {
    await e.run(matchKey);
    await e.end(matchKey);
    await e.scorers(matchKey);
    await e.thumbs(matchKey);
  };

  it('keeps the score with the desk when a full disk refuses the post', async () => {
    const matchKey = order[0]!;
    await played(matchKey);
    const fingerprint = await e.submit(matchKey);
    fullDisk('score.final');
    expect((await e.on('desk').post('/api/review/post', { matchKey, fingerprint })).status).toBe(500);
    expect(e.state.scoring.results[matchKey]).toBeUndefined();
    expect(await e.console(matchKey)).toMatchObject({ submit: { state: 'submitted' }, canPost: true });
    ok(await e.on('desk').post('/api/review/post', { matchKey, fingerprint }));
    expect(e.state.scoring.results[matchKey]!.sides.map((s) => [s.score, s.disqualified])).toEqual([[0, []], [0, []]]);
    expect(e.state.crew!.matches[matchKey]!.postedFouls).toBeUndefined();
    e.sound();
  });

  it('posts nothing when the disk refuses the line of the card, and all of it with the next press', async () => {
    const matchKey = order[1]!;
    await played(matchKey);
    ok(await e.on('head').post('/api/card/give', { cardId: id('c'), version: 1, matchKey, side: 'red', team: e.sides(matchKey).red[0], card: 'yellow', rule: 'G417', matchClock: 36 }));
    const fingerprint = await e.submit(matchKey);
    ok(await e.on('desk').post('/api/review/announced', { matchKey, fingerprint }));
    fullDisk('card.issued');
    expect((await e.on('desk').post('/api/review/post', { matchKey, fingerprint })).status).toBe(500);
    expect(await e.console(matchKey)).toMatchObject({ submit: { state: 'submitted' }, canPost: true });
    ok(await e.on('desk').post('/api/review/post', { matchKey, fingerprint }));
    expect(e.core.log.events.filter((x) => x.type === 'card.issued')).toHaveLength(1);
    expect((await e.console(matchKey)).canPost).toBe(false);
    no(await e.on('desk').post('/api/review/post', { matchKey, fingerprint }), 'posted');
  });

  it.each(['desk.score.stationLost', 'desk.referee.vote'])('goes on without a tablet with a second press when the first one lost %s', async (type) => {
    const matchKey = order[type === 'desk.referee.vote' ? 2 : 3]!;
    await e.run(matchKey);
    await e.end(matchKey);
    await e.scorers(matchKey);
    const gone = e.state.crew!.matches[matchKey]!.places.redNear!;
    await e.thumbs(matchKey, [gone]);
    e.skew += 22_000;
    await e.here([gone]);
    fullDisk(type);
    const without = () => e.vote('head', matchKey, 'without', { placeId: 'redNear' });
    expect((await without()).status).toBe(500);
    expect((await e.review()).submit.blockers).not.toEqual([]);
    expect((await e.review()).people.find((p: any) => p.placeId === 'redNear').canGoWithout).toBe(true);
    ok(await without());
    expect(e.state.scoring.lost[matchKey]?.redNear).toBeDefined();
    expect(e.state.crew!.matches[matchKey]!.votes.redNear?.vote).toBe('without');
    const pick = ok(await e.on('head').get('/api/review')).view.lostUnset.flatMap((l: any) => l.paths) as string[];
    ok(await e.on('head').post('/api/review/adjust', { matchKey, values: Object.fromEntries(pick.map((p) => [p, p.endsWith('autoTower') ? false : 0])), reason: 'Tablet lost' }));
    await e.submit(matchKey);
    await e.post(matchKey);
  });

  it('tells every screen to load again when a stopped match is scored as played', async () => {
    const matchKey = order[4]!;
    await e.run(matchKey);
    ok(await e.on('head').post('/api/match/abort', {}));
    const ws = new WebSocket(`ws://127.0.0.1:${e.core.port}/ws?surface=score`);
    const heard: string[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject);
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        heard.push(msg.t);
        if (msg.t === 'hello') ws.send(JSON.stringify({ t: 'resume', stream: msg.stream, afterSeq: msg.lastSeq }));
        if (msg.t === 'events') resolve();
      });
    });
    ok(await e.on('head').post('/api/match/resume', { matchKey }));
    await vi.waitFor(() => expect(heard).toContain('reload'));
    ws.close();
    e.skew += 4000;
    await e.scorers(matchKey);
    await e.thumbs(matchKey);
    await e.submit(matchKey);
    await e.post(matchKey);
  });

  it('keeps a scorer tablet that joined with a link at its own station', async () => {
    const matchKey = order[5]!;
    await e.run(matchKey);
    // The other scorer is quiet for longer than a station is held.
    e.skew += 40_000;
    no(await e.on('redScorer').post('/api/crew/seat', { seatId: 'blueScorer' }), 'noPlace');
    no(await e.on('redScorer').post('/api/score/presence', { stationId: 'blueScorer' }), 'noPlace');
    no(await e.on('redScorer').get('/api/score/context?station=blueScorer'), 'noPlace');
    no(await e.score('redScorer', matchKey, 'blueScorer', { 's.blue.teleopFuel': 50 }, false), 'noPlace');
    ok(await e.score('redScorer', matchKey, 'redScorer', { 's.red.teleopFuel': 5 }, false));
    ok(await e.on('desk').post('/api/match/abort', { matchKey }));
    ok(await e.on('head').post('/api/match/replay', { matchKey, cause: 'notSafe' }));
  });

  it('gives a freed tablet no place until it has a new link or the admin code', async () => {
    ok(await e.on('desk').post('/api/crew/free', { seatId: 'ref2' }));
    ok(await e.on('desk').post('/api/crew/free', { seatId: 'redScorer' }));
    expect(no(await e.on('ref2').get('/api/referee/context'), 'noPlace').seats).toEqual([]);
    no(await e.on('ref2').post('/api/crew/seat', { seatId: 'ref1' }), 'noPlace');
    no(await e.on('ref2').post('/api/crew/seat', { seatId: 'ref2' }), 'noPlace');
    no(await e.on('ref2').post('/api/crew/join', { token: links.get('ref2') }), 'linkBad');
    no(await e.on('redScorer').post('/api/score/presence', { stationId: 'redScorer' }), 'noPlace');
    await e.join('redScorer');
    ok(await e.on('redScorer').post('/api/score/presence', { stationId: 'redScorer' }));
    // Whoever types the admin code picks a place.
    await e.signIn('ref2', 'referee');
    expect(no(await e.on('ref2').get('/api/referee/context'), 'noPlace').seats).toHaveLength(4);
    ok(await e.on('ref2').post('/api/crew/seat', { seatId: 'ref2' }));
    // A link that waits for its tablet still works after the seat is free.
    const { path } = ok(await e.on('admin').post('/api/crew/link', { seatId: 'ref3' }));
    ok(await e.on('desk').post('/api/crew/free', { seatId: 'ref3' }));
    ok(await e.on('ref3').post('/api/crew/join', { token: path.split('#join=')[1] }));
  });

  it('asks the next person on the head referee tablet for the PIN', async () => {
    const holder = async (who = 'head') => ok(await e.on(who).get('/api/crew')).fields[0].head.holder;
    const turn = () => e.on('head').post('/api/crew/rotation', { fieldId: '1', qualification: 2, playoff: 2 });
    expect(await holder()).toBe('you');
    ok(await e.on('head').post('/api/session/sign-out'));
    await e.signIn('head', 'official');
    expect(await holder()).toBe('nobody');
    no(await turn(), 'notHead');
    // The same device takes it again with the PIN alone.
    ok(await claim(e, 'head'));
    expect(await holder()).toBe('you');
    expect(await holder('desk')).toBe('other');
    // Signed out as Official only, with the desk still on it.
    await e.signIn('head', 'desk');
    ok(await e.on('head').post('/api/session/sign-out', { role: 'official' }));
    no(await turn(), 'notHead');
    ok(await claim(e, 'head'));
    ok(await turn());
    ok(await e.on('head').post('/api/head-referee/release', { fieldId: '1' }));
    no(await turn(), 'notHead');
    ok(await claim(e, 'head'));
  });

  it('makes a referee tablet the head referee tablet, and frees its place', async () => {
    await e.join('ref4');
    await e.signIn('ref4', 'official');
    expect(ok(await e.on('ref4').get('/api/referee/context')).you).not.toBeNull();
    ok(await claim(e, 'ref4', { takeOver: true }));
    expect((await e.on('ref4').get('/api/referee/context')).status).toBe(403);
    expect(ok(await e.on('ref4').get('/api/crew')).fields[0].head.holder).toBe('you');
    ok(await e.on('ref4').post('/api/session/sign-out'));
    ok(await claim(e, 'head', { takeOver: true }));
    await e.join('ref4');
  });

  it('never locks the head referee PIN after wrong tries', async () => {
    const late = await e.signIn('late', 'official');
    for (let i = 0; i < 8; i += 1) no(await claim(e, 'late', { pin: '11111', takeOver: true }), 'pinWrong');
    ok(await claim(e, 'late', { takeOver: true }));
    no(await e.on('head').post('/api/crew/rotation', { fieldId: '1', qualification: 2, playoff: 2 }), 'headElsewhere');
    ok(await late.post('/api/head-referee/release', { fieldId: '1' }));
  });

  it('counts wrong PINs and admin codes together for the desk, and nowhere public', async () => {
    const admin = e.on('admin');
    const count = async () => (ok(await admin.get('/api/desk')).wrongCodes as { count: number } | null)?.count ?? 0;
    const lines = () => e.core.log.events.filter((x) => x.type === 'desk.config.changed' && (x.data as { section?: string }).section === 'wrongCodes');
    const before = await count();
    no(await claim(e, 'late', { pin: '11111', takeOver: true }), 'pinWrong');
    expect((await e.on('late').post('/api/session/sign-in', { role: 'scorer', code: 'wrong-code' })).status).toBe(403);
    expect(await count()).toBe(before + 2);
    for (let n = before + 2; n < 31; n += 1) await e.on('late').post('/api/session/sign-in', { role: 'scorer', code: 'wrong-code' });
    expect(lines().map((x) => [x.visibility, (x.data as { count: number }).count])).toEqual([['private', 30]]);
    expect(JSON.stringify(ok(await admin.get('/api/public-state')))).not.toMatch(/wrongCodes|wrong-code|11111/);
    expect(JSON.stringify(e.state)).not.toContain('wrongCodes');
  }, 120_000);
});

describe('a crew with two fields', () => {
  const e = new Event('fields');
  beforeAll(async () => {
    await e.setUp('frc', 'frc-2026-rebuilt', 12, 2, 2);
    await e.crew((s) => {
      s.missingTablet = 'askDesk';
    });
    ok(await e.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    await e.signIn('head', 'official');
    ok(await claim(e, 'head'));
  }, 60_000);
  afterAll(() => e.core.close());

  it('names the head referee of field 1 when that tablet stops field 2', async () => {
    const matchKey = e.state.matches.order.find((k) => e.state.matches.byKey[k]!.match.fieldId === '2')!;
    ok(await e.on('desk').post('/api/match/load', { matchKey }));
    ok(await e.on('desk').post('/api/match/start', { matchKey, override: true }));
    ok(await e.on('head').post('/api/match/abort', { matchKey }));
    expect(e.state.matches.byKey[matchKey]!.stopped).toMatchObject({ role: 'headReferee', device: 'HEAD REFEREE TABLET' });
    const next = e.state.matches.order.find((k) => k !== matchKey && e.state.matches.byKey[k]!.match.fieldId === '2')!;
    expect((await e.on('desk').post('/api/match/load', { matchKey: next })).body.says).toContain('The head referee decides:');
  });

  it('names the field of each place a tablet can pick', async () => {
    const tablet = await e.signIn('spare', 'referee');
    const { seats } = no(await tablet.get('/api/referee/context'), 'noPlace');
    expect([...new Set(seats.map((s: any) => s.field))]).toEqual(['Field 1', 'Field 2']);
    const scoring = ok(await tablet.get('/api/score/context'));
    expect([...new Set(scoring.stations.map((s: any) => s.field))]).toEqual(['Field 1', 'Field 2']);
  });
});

describe('a crew that only counts fouls', () => {
  const e = new Event('taps');
  let matchKey: string;
  beforeAll(async () => {
    await e.setUp('frc', 'frc-2026-rebuilt', 6, 2);
    await e.crew();
    ok(await e.on('admin').post('/api/event/rules', { changes: [{ key: 'crew.foulRecord', value: 'countOnly' }] }));
    ok(await e.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    for (const seat of [...REFS, 'redScorer', 'blueScorer']) await e.join(seat);
    await e.signIn('head', 'official');
    ok(await claim(e, 'head'));
    matchKey = e.state.matches.order[0]!;
  }, 60_000);
  afterAll(() => e.core.close());

  const tap = (who: string, tapId = id('t')) => e.on(who).post('/api/foul/count', { tap: tapId, matchKey, startedAt: e.startedAt(matchKey), side: 'red', kind: 'minor', by: 1 });
  const total = async () => (await e.review()).count.total.red.minor;

  it('counts a tap that comes again after Submit once, also after a restart', async () => {
    const last = id('t');
    await e.run(matchKey);
    ok(await tap('ref1'));
    ok(await tap('ref1', last));
    await e.end(matchKey);
    await e.scorers(matchKey);
    for (const p of ['blueNear', 'redNear']) ok(await e.score(e.state.crew!.matches[matchKey]!.places[p]!, matchKey, p));
    for (const who of REFS) ok(await e.vote(who, matchKey, 'ready', { calls: who === 'ref1' ? 2 : 0 }));
    await e.submit(matchKey);
    expect((await e.review()).count).toMatchObject({ tablets: [], agrees: true });
    // The answer to the last tap got lost, so the tablet sends it again.
    ok(await tap('ref1', last));
    expect(await total()).toBe(2);
    expect((await e.review()).submit.state).toBe('submitted');
    await e.core.close();
    await e.open('frc', 'crew-shop');
    ok(await tap('ref1', last));
    expect(await total()).toBe(2);
    expect((await e.review()).submit.state).toBe('submitted');
  });

  it('takes a thumb back when that tablet counts one more', async () => {
    ok(await e.on('head').post('/api/review/take-back', { matchKey }));
    ok(await tap('ref1'));
    expect(await total()).toBe(3);
    expect((await e.review()).people.find((p: any) => p.refereeId === 'ref1').vote).toBe('waiting');
    expect((await e.review()).submit.blockers.map((b: any) => b.says)).toEqual(['1 WAITING']);
    // Calls count from the last Submit on.
    ok(await e.vote('ref1', matchKey, 'ready', { calls: 1 }));
    await e.submit(matchKey);
    await e.post(matchKey);
    expect(e.state.scoring.results[matchKey]!.sides[1]!.score).toBe(3 * 5);
    e.sound();
  });
});
