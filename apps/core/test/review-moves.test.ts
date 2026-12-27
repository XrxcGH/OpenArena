/**
 * The head referee's tablet is gone after a match, and the desk takes the review: on a real core, one device for each
 * tablet. Only the review moves, only after the match, and nothing that was called is lost.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CODE, Event, PIN, id, no, ok, useRoot } from './crew-event.js';

useRoot();
let n = 0;
let e: Event;
let q1: string;
let setup: any;
const atDesk = () => ({ ...setup, headReferee: 'desk' });
const move = (who = 'admin', to: object = atDesk()) => e.on(who).post('/api/crew/setup', { setup: to, from: setup });
const crewSets = () => e.core.log.events.filter((x) => x.type === 'desk.crew.set');
const restart = async () => {
  await e.core.close();
  await e.open('frc', 'crew-shop');
};

async function open(fields = 1): Promise<void> {
  e = new Event(`moves-${(n += 1)}`);
  await e.setUp('frc', 'frc-2026-rebuilt', fields === 1 ? 8 : 12, 2, fields);
  await e.crew();
  setup = e.state.crew!.setup;
  ok(await e.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
  for (const f of setup.fields) for (const s of [...f.referees.map((r: any) => r.refereeId), ...f.scorers.map((t: any) => t.stationId)]) await e.join(s);
  await e.signIn('head', 'official');
  ok(await e.on('head').post('/api/head-referee/claim', { fieldId: '1', pin: PIN }));
  q1 = e.state.matches.order.find((k) => e.state.matches.byKey[k]!.match.fieldId === '1')!;
}

/** A match with a foul, a red card and every thumb, that waits for its review. Then the head referee's tablet is silent. */
async function lostAfterMatch(): Promise<void> {
  await e.run(q1);
  ok(await e.foul('ref4', q1, 'red', 'major', e.sides(q1).red[0], 'G417'));
  await e.end(q1);
  await e.scorers(q1);
  await e.thumbs(q1);
  ok(await e.on('head').post('/api/card/give', { cardId: id('c'), version: 1, matchKey: q1, side: 'red', team: e.sides(q1).red[0], card: 'red', rule: 'G417', matchClock: 36 }));
  e.skew += 40_000;
}

describe('the review moves to the desk', () => {
  beforeEach(() => open(), 60_000);
  afterEach(() => e.core.close());

  it('takes the review when the tablet has no link, and keeps every foul, thumb and card', async () => {
    await lostAfterMatch();
    expect(await e.console(q1)).toMatchObject({ head: { mode: 'tablet', link: 'lost' }, submit: { state: 'open' }, match: { state: 'underReview' } });
    const before = structuredClone(e.state.crew!);
    ok(await move());
    expect(e.state.crew!).toMatchObject({ matches: before.matches, cards: before.cards, placed: before.placed, rotation: before.rotation });
    expect((await e.console(q1)).head.mode).toBe('desk');
    await e.post(q1, { allSeen: true });
    expect(e.state.matches.byKey[q1]!.state).toBe('posted');
    // The log says that the review moved, and that the desk decided. The card is still the head referee's.
    const log = e.core.log.events;
    expect(crewSets().at(-1)!.data).toMatchObject({ moved: [q1], byRole: 'admin' });
    expect(log.filter((x) => x.type === 'desk.review.submitted')).toEqual([]);
    expect(log.filter((x) => x.type === 'score.review.decided').at(-1)!.data).toMatchObject({ matchKey: q1, decision: 'approved', reviewerRole: 'desk' });
    expect(log.filter((x) => x.type === 'card.issued').map((x) => x.data)).toMatchObject([{ team: e.sides(q1).red[0], card: 'red', refereeRole: 'headReferee' }]);
    expect(e.state.scoring.results[q1]!.sides.find((s) => s.id === 'blue')!.score).toBe(15);
    e.sound();
  });

  it('refuses it before the match, while it runs, and while it is stopped, and every other change at any time', async () => {
    ok(await e.on('desk').post('/api/match/load', { matchKey: q1 }));
    no(await move(), 'matchOpen');
    await e.here();
    ok(await e.on('desk').post('/api/match/start', { matchKey: q1 }));
    no(await move(), 'matchOpen');
    ok(await e.on('head').post('/api/match/abort', { matchKey: q1 }));
    no(await move(), 'matchOpen');
    ok(await e.on('head').post('/api/match/resume', { matchKey: q1 }));
    expect((await move('desk')).status).toBe(403);
    expect((await move('head')).status).toBe(403);
    no(await move('admin', { ...atDesk(), missingTablet: 'askDesk' }), 'matchOpen');
    no(await move('admin', { ...setup, missingTablet: 'askDesk' }), 'matchOpen');
    expect(crewSets()).toHaveLength(1);
    ok(await move());
    // And not back to a tablet before the post.
    no(await e.on('admin').post('/api/crew/setup', { setup, from: atDesk() }), 'matchOpen');
    expect(crewSets()).toHaveLength(2);
  });

  it('tells a tablet that comes back, and takes nothing from it', async () => {
    await lostAfterMatch();
    const { fingerprint } = (await e.review('head', q1)).submit;
    const cards = structuredClone(e.state.crew!.cards);
    ok(await move());
    const written = e.core.log.events.length;
    expect((await e.review('head', q1)).head).toMatchObject({ mode: 'desk', holder: 'other' });
    expect(ok(await e.on('head').get('/api/crew')).fields[0].head.holder).toBe('other');
    const head = e.on('head');
    const startedAt = e.startedAt(q1);
    no(await head.post('/api/review/submit', { matchKey: q1, fingerprint, allSeen: true }), 'headAtDesk');
    no(await head.post('/api/review/take-back', { matchKey: q1, fingerprint }), 'headAtDesk');
    no(await e.foul('head', q1, 'blue', 'minor'), 'headAtDesk');
    no(await e.vote('head', q1, 'without', { placeId: 'redNear' }), 'headAtDesk');
    no(await head.post('/api/review/adjust', { matchKey: q1, values: {}, reason: 'Fixture reason' }), 'headAtDesk');
    no(await head.post('/api/match/replay', { matchKey: q1, cause: 'notSafe' }), 'headAtDesk');
    no(await head.post('/api/crew/rotation', { fieldId: '1', qualification: 1, playoff: 1 }), 'headAtDesk');
    // More cards than wrong PINs are allowed: none of them counts as one.
    for (let i = 0; i < 12; i += 1) no(await head.post('/api/card/give', { cardId: id('c'), version: 1, matchKey: q1, side: 'blue', team: e.sides(q1).blue[0], card: 'red', rule: 'G417', matchClock: 36 }), 'headAtDesk');
    no(await head.post('/api/card/take-back', { cardId: Object.keys(cards)[0], version: 1, reason: 'Fixture reason' }), 'headAtDesk');
    expect((await head.post('/api/head-referee/claim', { fieldId: '1', pin: PIN, takeOver: true })).status).toBe(422);
    expect((await head.post('/api/review/post', { matchKey: q1, fingerprint, allSeen: true })).status).toBe(403);
    expect(e.core.log.events).toHaveLength(written);
    expect(e.state.crew!.cards).toEqual(cards);
    expect(startedAt).toBe(e.startedAt(q1));

    // Cards stay the head referee's: at the desk each one needs the PIN.
    const card = { cardId: id('c'), version: 1, matchKey: q1, side: 'blue', team: e.sides(q1).blue[0], card: 'yellow', rule: 'G417', matchClock: 36 };
    no(await e.on('desk').post('/api/card/give', card), 'pinNeeded');
    ok(await e.on('desk').post('/api/card/give', { ...card, pin: PIN }));
    await e.post(q1, { allSeen: true });
    no(await e.foul('head', q1, 'blue', 'minor'), 'headAtDesk');

    // The next match is the desk's too. Then the job goes back to a tablet between matches.
    ok(await e.on('admin').post('/api/crew/setup', { setup, from: atDesk() }));
    expect('movedFrom' in e.state.crew!).toBe(false);
    ok(await head.post('/api/head-referee/claim', { fieldId: '1', pin: PIN }));
    expect((await e.review('head')).head.holder).toBe('you');
    e.sound();
  });

  it('lets one of the two through when the tablet sends the score as the desk takes the review', async () => {
    await lostAfterMatch();
    const { fingerprint } = (await e.review('head', q1)).submit;
    const submit = () => e.on('head').post('/api/review/submit', { matchKey: q1, fingerprint, allSeen: true });
    const [sent, moved] = await Promise.all([submit(), move()]);
    expect([sent.status, moved.status].filter((s) => s === 200)).toHaveLength(1);
    // Whoever was first, the desk can post, and it is there once.
    if (sent.status === 200) no(moved, 'matchOpen');
    else no(sent, 'headAtDesk');
    await e.post(q1, { allSeen: true });
    expect(e.core.log.events.filter((x) => x.type === 'score.final')).toHaveLength(1);
    e.sound();
  });

  it('refuses it once the score is with the desk, and allows it after a send back', async () => {
    await lostAfterMatch();
    const fingerprint = await e.submit(q1);
    no(await move(), 'matchOpen');
    ok(await e.on('desk').post('/api/review/send-back', { matchKey: q1, fingerprint, reason: 'score' }));
    ok(await move());
    await e.post(q1, { allSeen: true });
    e.sound();
  });

  it('moves it once for two desks, and posts it once', async () => {
    await lostAfterMatch();
    await e.signIn('admin2', 'admin');
    await e.signIn('desk2', 'desk');
    const both = await Promise.all([move(), move('admin2')]);
    for (const r of both) ok(r);
    expect(both.map((r) => r.body.changed).sort()).toEqual([false, true]);
    expect(crewSets()).toHaveLength(2);
    const { fingerprint } = (await e.review('desk', q1)).submit;
    ok(await e.on('desk').post('/api/review/announced', { matchKey: q1, fingerprint }));
    const posts = await Promise.all(['desk', 'desk2'].map((d) => e.on(d).post('/api/review/post', { matchKey: q1, fingerprint, allSeen: true })));
    expect(posts.filter((r) => r.status === 200)).toHaveLength(1);
    expect(e.core.log.events.filter((x) => x.type === 'score.final' || x.type === 'card.issued')).toHaveLength(2);
    e.sound();
  });

  it('is the same after a restart before the move, and after one between the move and the post', async () => {
    await lostAfterMatch();
    const calls = structuredClone({ matches: e.state.crew!.matches, cards: e.state.crew!.cards });
    await restart();
    ok(await move());
    const moved = structuredClone(e.state.crew!);
    await restart();
    expect(e.state.crew!).toEqual(moved);
    expect(e.state.crew!).toMatchObject(calls);
    no(await e.on('head').post('/api/review/submit', { matchKey: q1, fingerprint: 'x', allSeen: true }), 'headAtDesk');
    await e.post(q1, { allSeen: true });
    e.sound();
  }, 60_000);
});

describe('two fields', () => {
  beforeEach(() => open(2), 60_000);
  afterEach(() => e.core.close());

  it('waits until no field has a match that is loaded or runs', async () => {
    await e.run(q1);
    await e.end(q1);
    const other = e.state.matches.order.find((k) => e.state.matches.byKey[k]!.match.fieldId === '2')!;
    ok(await e.on('desk').post('/api/match/load', { matchKey: other }));
    no(await move(), 'matchOpen');
    ok(await e.on('desk').post('/api/match/unload', { matchKey: other }));
    ok(await move());
    expect(crewSets().at(-1)!.data).toMatchObject({ moved: [q1] });
    e.sound();
  });
});