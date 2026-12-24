// One match, as the crew runs it: load, start, live scoring, fouls, review,
// commit, post. It looks at the match before each action, so a STOP or an
// action by a person on a real screen is met as the crew would meet it.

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
    sim.incidents.push(x.id);
    sim.say(x.who, x.title);
    await x.run(sim, m);
  }
}

const stateOf = async (sim, matchKey) => (await sim.desk.get(`/api/match/console?match=${encodeURIComponent(matchKey)}`)).state;

/** Waits while an emergency is up: the core starts no match then. */
async function waitForEmergency(sim) {
  while ((await sim.state()).alerts.emergency) await sim.pace.wait({ seconds: 2, min: LOOK_MS, label: 'An emergency is up. The crew waits until the desk clears it' });
}

/** The running match: scorers count up, the head referee adds fouls. Answers with the state it ended in. */
async function run(sim, m) {
  const { pace, pack, stations } = sim;
  const { plan, matchKey, nth } = m;
  const sent = {};
  let at = 0;
  let last = Date.now();
  let hurried = false;
  let foul = 0;
  let over = 0;
  const send = async (st, final = false) => {
    const values = stationValues(pack, st, m.sides, plan, at);
    const text = JSON.stringify(values);
    if (!final && (sent[st.stationId]?.text === text || Date.now() - (sent[st.stationId]?.at ?? 0) < (pace.fast ? SEND_FAST_MS : SEND_MS))) return;
    sent[st.stationId] = { text, at: Date.now() };
    await sim.enter(st, matchKey, values, final);
  };
  pace.setMatch(true);
  try {
    for (;;) {
      await sleep(pace.fast ? 150 : LOOK_MS);
      const now = Date.now();
      const quick = pace.fast ? plan.length / (pace.jumpTo ? JUMP_S : SHORT_S) : 1;
      if (quick > 1) hurried = true;
      at += ((now - last) / 1000) * quick;
      last = now;
      if (pace.takeNext()) {
        hurried = true;
        at = plan.length;
      }
      sim.live = { title: m.name, second: Math.min(plan.length, Math.round(at)), length: plan.length, hurried };
      const state = await stateOf(sim, matchKey);
      if (state !== 'running') return state;
      for (; foul < plan.fouls.length && plan.fouls[foul].at <= at; foul += 1) {
        const r = await sim.ref.post('/api/review/adjust', { matchKey, add: { [plan.fouls[foul].path]: 1 }, tap: `sim-${matchKey}-${m.attempt}-${foul}`.replace(/[^A-Za-z0-9_-]/g, '-'), reason: 'Foul called on the field' });
        if (!r.ok && (await stateOf(sim, matchKey)) === 'running') sim.fail(`A foul in ${m.name} was refused: ${r.says}`);
      }
      if (at > plan.length * 0.45) await incident(sim, nth, 'during', m);
      await Promise.all(stations.map((st) => send(st)));
      if (at < plan.length) continue;
      over ||= now;
      if (now - over > OVER_MS) throw new Error(`${m.name} should be over, and the core still runs it.`);
      // A match at its real length ends on the core's own clock. A shorter one is ended by the desk.
      if (hurried) await sim.desk.post('/api/match/end', { matchKey });
      else await sleep(LOOK_MS);
    }
  } finally {
    pace.setMatch(false);
    sim.live = null;
  }
}

/** The scorers finish, the head referee checks and commits. */
async function review(sim, m) {
  const { pace, stations, pack } = sim;
  const { matchKey, plan, nth } = m;
  await pace.wait({ seconds: 12, min: 300, label: `${m.name}: the scorers finish` });
  const finals = async () => {
    for (const st of stations) await sim.enter(st, matchKey, stationValues(pack, st, m.sides, plan, plan.length), true);
  };
  await finals();
  await incident(sim, nth, 'review', m);
  // Sent back: the scorers look again and send once more.
  if ((await stateOf(sim, matchKey)) === 'scoring') {
    await pace.wait({ seconds: 20, min: 500, label: `${m.name}: the scorers check again` });
    await finals();
  }
  await sim.ref.must('/api/review/fouls-checked', { matchKey, checked: true });
  await pace.wait({ seconds: 20, min: 500, label: `${m.name}: the head referee reviews` });
  // Between the check and the commit a person may have changed a mark, so it is read again.
  const { view } = await sim.ref.get(`/api/review?match=${encodeURIComponent(matchKey)}`);
  await sim.ref.must('/api/review/commit', { matchKey, screen: 'headReferee', dq: view.dqMarks });
}

/**
 * Plays one match to its post. `nth`: its place among the qualification
 * matches, for what happens on purpose; null for others.
 */
export async function playMatch(sim, matchKey, { nth = null, startAt = null, practice = false } = {}) {
  const { pace } = sim;
  for (let attempt = 1; ; attempt += 1) {
    let record = (await sim.state()).matches.byKey[matchKey];
    if (!record || record.state === 'posted') return;
    const m = { matchKey, nth, attempt, name: matchName(record.match), sides: record.match.sides };
    if (attempt === 1) await incident(sim, nth, 'before', m);
    if (!practice && (record.state === 'scheduled' || record.state === 'replayPending')) {
      await sim.desk.must('/api/match/load', { matchKey });
      sim.say('Desk', `${m.name} is loaded${record.state === 'replayPending' ? ' for its replay' : ''}.`);
    }
    await pace.wait({ ...(startAt !== null && attempt === 1 ? { until: Math.max(startAt, pace.now() + 30_000) } : { seconds: 60 }), min: 900, label: `${m.name}: teams set up on the field` });
    await waitForEmergency(sim);
    // The sides again: a no-show or a swap may have changed them.
    record = (await sim.state()).matches.byKey[matchKey];
    m.sides = record.match.sides;
    m.plan = planMatch(sim.pack, m.sides, sim.strength, `${sim.seed}:${matchKey}:${attempt}`);
    if (record.state === 'loaded') {
      await sim.checkIn();
      await sim.desk.must('/api/match/start', { matchKey });
      sim.say('Desk', `${m.name} started.`);
    }
    let state = await stateOf(sim, matchKey);
    if (state === 'running') state = await run(sim, m);
    if (state === 'aborted') {
      sim.say('Desk', `${m.name} was stopped.`);
      sim.counts.stops += 1;
      await pace.wait({ seconds: 45, min: 1500, label: `${m.name} is stopped. The head referee decides` });
      if (practice) return void (await sim.desk.must('/api/practice/discard', { matchKey }));
      // A person may have decided on a screen already.
      if ((await stateOf(sim, matchKey)) === 'aborted') await sim.ref.must('/api/match/replay', { matchKey });
      sim.say('Head referee', `${m.name} will be played again.`);
      sim.counts.replays += 1;
      continue;
    }
    if (state === 'scoring' || state === 'underReview') await review(sim, m);
    if (practice) {
      await pace.wait({ seconds: 15, min: 600, label: `${m.name}: the score is on the screens` });
      await sim.desk.must('/api/practice/keep', { matchKey });
    } else {
      await pace.wait({ seconds: 8, min: 300, label: `${m.name}: the desk posts the result` });
      if ((await stateOf(sim, matchKey)) === 'committed') await sim.desk.must('/api/match/post', { matchKey });
    }
    sim.counts.matches += 1;
    const result = (await sim.state()).scoring.results[matchKey];
    sim.say('Desk', `${m.name}: ${(result?.sides ?? []).map((s) => `${sim.sideLabel(s.id)} ${s.score}`).join(', ')}.`);
    await incident(sim, nth, 'after', m);
    await pace.wait({ seconds: 40, min: 1400, label: `${m.name}: the result is on the screens` });
    return;
  }
}

