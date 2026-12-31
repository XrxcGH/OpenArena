// One match, as the crew runs it: load, start, live scoring, fouls, review,
// thumbs, submit, post. It looks at the match before each action, so a STOP or an
// action by a person on a real screen is met as the crew would meet it. A step that
// is tried again finds its match in `sim.playing`, and goes on where it was.

import { matchName } from '@openarena/domain';
import { planMatch, stationValues } from './scores.mjs';
import { INCIDENTS } from './incidents.mjs';

const LOOK_MS = 500;
/** Real seconds a match takes with no waiting. On a jump it is shorter still. */
const SHORT_S = 5;
const JUMP_S = 1.2;
/** Least real ms between two sends of one tablet. */
const SEND_MS = 2500;
const SEND_FAST_MS = 900;
/** How long after its last second a match may still run. */
const OVER_MS = 15_000;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** What happens on purpose in this match, by moment. */
function incidentsOf(sim, nth, moment) {
  return INCIDENTS.filter((x) => x.nth === nth && x.moment === moment && sim.has(x.needs) && !sim.incidents.includes(x.id));
}
async function incident(sim, nth, moment, m) {
  for (const x of incidentsOf(sim, nth, moment)) {
    sim.say(x.who, x.title);
    if (x.once) sim.incidents.push(x.id);
    await x.run(sim, m);
    if (!x.once) sim.incidents.push(x.id);
  }
}

const stateOf = async (sim, matchKey) => (await sim.desk.get(`/api/match/console?match=${encodeURIComponent(matchKey)}`)).state;

/** Waits while an emergency is up: the core starts no match then. */
async function waitForEmergency(sim) {
  while ((await sim.state()).alerts.emergency) await sim.pace.wait({ seconds: 2, min: LOOK_MS, label: 'An emergency is up. The crew waits until the desk clears it' });
}

/** The running match: scorers count up, the referees call fouls. Answers with the state it ended in. */
async function run(sim, m) {
  const { pace, pack, stations } = sim;
  const { plan, matchKey, nth } = m;
  const sent = {};
  m.at ??= 0;
  m.last ??= Date.now();
  m.foul ??= 0;
  let over = 0;
  const send = async (st, final = false) => {
    const values = stationValues(pack, st, m.sides, plan, m.at);
    const text = JSON.stringify(values);
    if (!final && (sent[st.stationId]?.text === text || Date.now() - (sent[st.stationId]?.at ?? 0) < (pace.fast ? SEND_FAST_MS : SEND_MS))) return;
    sent[st.stationId] = { text, at: Date.now() };
    await sim.enter(st, matchKey, values, final, m.places);
  };
  pace.setMatch(true);
  try {
    for (;;) {
      await sleep(pace.fast ? 150 : LOOK_MS);
      const now = Date.now();
      const quick = pace.fast ? plan.length / (pace.jumpTo ? JUMP_S : SHORT_S) : 1;
      if (quick > 1) m.hurried = true;
      m.at += ((now - m.last) / 1000) * quick;
      m.last = now;
      if (pace.takeNext()) {
        m.hurried = true;
        m.at = plan.length;
      }
      sim.live = { title: m.name, second: Math.min(plan.length, Math.round(m.at)), length: plan.length, hurried: Boolean(m.hurried) };
      const state = await stateOf(sim, matchKey);
      if (state !== 'running') return state;
      for (; m.foul < plan.fouls.length && plan.fouls[m.foul].at <= m.at; m.foul += 1) {
        const r = await callFoul(sim, m, plan.fouls[m.foul], m.foul);
        if (!r.ok && (await stateOf(sim, matchKey)) === 'running') sim.fail(`A foul in ${m.name} was refused: ${r.says}`);
      }
      if (m.at > plan.length * 0.45) await incident(sim, nth, 'during', m);
      await Promise.all(stations.map((st) => send(st)));
      if (m.at < plan.length) continue;
      over ||= now;
      if (now - over > OVER_MS) throw new Error(`${m.name} should be over, and the core still runs it.`);
      // A match at its real length ends on the core's own clock. A shorter one is ended by the desk.
      if (m.hurried) await sim.desk.post('/api/match/end', { matchKey });
      else await sleep(LOOK_MS);
    }
  } finally {
    pace.setMatch(false);
    sim.live = null;
  }
}

/** One referee calls a foul from the own tablet: the one who stands at that side. */
async function callFoul(sim, m, foul, n) {
  const side = foul.path.split('.')[1];
  const place = sim.crew.places.find((p) => p.sides.includes(side) && m.places[p.placeId]) ?? sim.crew.places[0];
  return m.places[place.placeId].post('/api/foul/add', {
    foulId: `f-${m.matchKey}-${m.attempt}-${n}`.replace(/[^A-Za-z0-9-]/g, '-').slice(-40),
    matchKey: m.matchKey,
    startedAt: m.startedAt,
    side,
    kind: /major/i.test(foul.path) ? 'major' : 'minor',
    team: null,
    rule: null,
    matchClock: Math.round(foul.at),
  });
}

/** The scorers and the referees with boxes send their last count. */
async function finals(sim, m) {
  for (const st of sim.stations) await sim.enter(st, m.matchKey, stationValues(sim.pack, st, m.sides, m.plan, m.plan.length), true, m.places);
}

/** A practice match has no thumbs: the head referee looks at it and commits. */
async function practiceReview(sim, m) {
  await sim.pace.wait({ seconds: 12, min: 300, label: `${m.name}: the scorers finish` });
  await finals(sim, m);
  await sim.ref.must('/api/review/commit', { matchKey: m.matchKey, screen: 'headReferee', dq: [] });
}

/** A fun match has no review: the desk shows its score (`score`), or ends it without one (`end`). */
async function funOver(sim, m, how) {
  await sim.pace.wait({ seconds: 12, min: 300, label: `${m.name}: the scorers finish` });
  // A try whose answer was lost ended it already.
  if ((await sim.state()).matches.byKey[m.matchKey].endedAt) return;
  if (how === 'score') await finals(sim, m);
  await sim.desk.must(`/api/fun/${how}`, { matchKey: m.matchKey });
}

const LONGEST_REVIEW_MS = 20_000;

/** The crew's review: last counts, a thumb from every referee, SUBMIT by the head referee, a card read aloud, POST at the desk. */
async function review(sim, m) {
  const { pace } = sim;
  const { matchKey, nth, startedAt } = m;
  const head = async () => (await sim.ref.get(`/api/review?match=${encodeURIComponent(matchKey)}`)).crew;
  if ((await head()).submit.state !== 'submitted') {
    await pace.wait({ seconds: 12, min: 300, label: `${m.name}: the scorers finish` });
    await finals(sim, m);
    await incident(sim, nth, 'review', m);
    await pace.wait({ seconds: 10, min: 200, label: `${m.name}: every referee gives a thumb` });
    const votes = Object.entries(m.places);
    for (const [i, [placeId, tablet]] of votes.entries()) {
      const { fouls } = await tablet.get('/api/referee/context');
      const vote = m.talk && i === 0 ? 'talk' : 'ready';
      await tablet.must('/api/referee/vote', { matchKey, startedAt, vote, calls: fouls.filter((f) => !f.removed).length });
      if (vote !== 'talk') continue;
      await pace.wait({ seconds: 30, min: 500, label: `${m.name}: the head referee talks with a referee` });
      await sim.ref.must('/api/referee/vote', { matchKey, startedAt, vote: 'talked', placeId });
    }
  }
  /** Sends the score to the desk, once nothing is open. The core takes none in the first seconds after a match. */
  const submit = async () => {
    for (const from = Date.now(); ; ) {
      const { submit: s } = await head();
      if (s.state === 'submitted') return;
      if (s.blockers.length === 0) return void (await sim.ref.must('/api/review/submit', { matchKey, fingerprint: s.fingerprint, allSeen: true }));
      if (Date.now() - from > LONGEST_REVIEW_MS) throw new Error(`${m.name} cannot go to the desk: ${s.blockers.map((b) => b.says).join(', ')}`);
      await sleep(250);
    }
  };
  await pace.wait({ seconds: 10, min: 200, label: `${m.name}: the head referee reviews` });
  await submit();
  await incident(sim, nth, 'desk', m);
  // Sent back by the desk: the head referee looks again.
  await submit();
  const { submit: sent, announce } = (await sim.desk.get(`/api/match/console?match=${encodeURIComponent(matchKey)}`)).crew;
  if (announce.needed) {
    for (const line of announce.lines) sim.say('Desk', line);
    await pace.wait({ seconds: 10, min: 300, label: `${m.name}: the card is read aloud` });
    await sim.desk.must('/api/review/announced', { matchKey, fingerprint: sent.fingerprint });
  }
  await pace.wait({ seconds: 8, min: 300, label: `${m.name}: the desk posts the result` });
  // A person on the wall may have posted it.
  if ((await stateOf(sim, matchKey)) !== 'posted') await sim.desk.must('/api/review/post', { matchKey, fingerprint: sent.fingerprint });
}

/**
 * Plays one match to its post. `nth`: its place among the qualification
 * matches, for what happens on purpose; null for others. `fun`: a fun match, a
 * practice match that ends as funOver says.
 */
export async function playMatch(sim, matchKey, { nth = null, startAt = null, practice = false, fun = null } = {}) {
  const { pace } = sim;
  let before = sim.playing?.matchKey === matchKey ? sim.playing : null;
  for (let attempt = before?.attempt ?? 1; ; attempt += 1) {
    let record = (await sim.state()).matches.byKey[matchKey];
    if (record?.state === 'posted' && !before) return;
    // A discarded practice match.
    if (!record) return void (sim.playing = null);
    // The replay was decided, and only the answer was lost.
    if (before?.startedAt && record.state === 'replayPending') {
      before = null;
      sim.counts.replays += 1;
      continue;
    }
    const m = before ?? { matchKey, nth, attempt, name: matchName(record.match), sides: record.match.sides };
    before = null;
    sim.playing = m;
    if (['scheduled', 'replayPending', 'loaded'].includes(record.state)) {
      if (attempt === 1) await incident(sim, nth, 'before', m);
      if (!practice && record.state !== 'loaded') {
        await sim.desk.must('/api/match/load', { matchKey });
        sim.say('Desk', `${m.name} is loaded${record.state === 'replayPending' ? ' for its replay' : ''}.`);
      }
      await pace.wait({ ...(startAt !== null && attempt === 1 ? { until: Math.max(startAt, pace.now() + 30_000) } : { seconds: 60 }), min: 900, label: `${m.name}: teams set up on the field` });
      await waitForEmergency(sim);
    }
    // The sides again: a no-show or a swap may have changed them.
    record = (await sim.state()).matches.byKey[matchKey];
    m.sides = record.match.sides;
    m.plan = planMatch(sim.pack, m.sides, sim.strength, `${sim.seed}:${matchKey}:${attempt}`);
    if (record.state === 'loaded') {
      await sim.checkIn();
      m.places = await sim.places();
      await sim.desk.must('/api/match/start', { matchKey, stops: (await sim.state()).stops });
      sim.say('Desk', `${m.name} started.`);
    }
    // Started by a person: the places are read here.
    m.places ??= await sim.places();
    m.startedAt = (await sim.state()).matches.byKey[matchKey].startedAt;
    let state = await stateOf(sim, matchKey);
    if (state === 'running') state = await run(sim, m);
    if (state === 'aborted') {
      if (!m.stopped) {
        m.stopped = true;
        sim.say('Desk', `${m.name} was stopped.`);
        sim.counts.stops += 1;
      }
      await pace.wait({ seconds: 45, min: 1500, label: `${m.name} is stopped. The head referee decides` });
      if (practice) {
        await sim.desk.must('/api/practice/discard', { matchKey });
        return void (sim.playing = null);
      }
      // A person may have decided on a screen already.
      if ((await stateOf(sim, matchKey)) === 'aborted') {
        await sim.desk.must('/api/match/drivers-told', { matchKey });
        const { crew } = await sim.ref.get(`/api/review?match=${encodeURIComponent(matchKey)}`);
        await sim.ref.must('/api/match/replay', { matchKey, cause: 'arenaFault', cards: Object.fromEntries((crew.cards ?? []).map((c) => [c.cardId, true])) });
      }
      sim.say('Head referee', `${m.name} will be played again.`);
      sim.counts.replays += 1;
      continue;
    }
    if (state === 'scoring' || state === 'underReview') await (fun ? funOver(sim, m, fun) : (practice ? practiceReview : review)(sim, m));
    if (practice && !fun && (await stateOf(sim, matchKey)) !== 'posted') {
      await pace.wait({ seconds: 15, min: 600, label: `${m.name}: the score is on the screens` });
      await sim.desk.must('/api/practice/keep', { matchKey });
    }
    if (!m.counted) {
      const result = (await sim.state()).scoring.results[matchKey];
      if (fun === 'score' && result?.official !== false) throw new Error(`${m.name} shows no score of a match that does not count.`);
      if (fun === 'end' && result) throw new Error(`${m.name} ended without a score, and the core has one.`);
      m.counted = true;
      sim.counts[fun ? 'fun' : 'matches'] += 1;
      sim.say('Desk', `${m.name}: ${(result?.sides ?? []).map((s) => `${sim.sideLabel(s.id)} ${s.score}`).join(', ') || 'no score'}.`);
    }
    await incident(sim, nth, 'after', m);
    await pace.wait({ seconds: 40, min: 1400, label: `${m.name}: the result is on the screens` });
    sim.playing = null;
    return;
  }
}
