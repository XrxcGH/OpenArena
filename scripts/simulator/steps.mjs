// The whole day, in order. This is the one table to add to.
//
// part:  which part of the day (PARTS), so the control page can jump there.
// title: what the control page shows.
// needs: a route the core must have, as text or as a pattern. A step whose
//        route is not in this core is shown as NOT BUILT YET and skipped.
//        It may run again after any press whose answer was lost, so it looks at
//        the state of the event first and goes on from there.
// run:   async (sim) => {}. Use only the crew's devices (sim.desk, sim.ref,
//        sim.admin, sim.tablets) and sim.pace.wait. A row with a route but no
//        run is shown as TO DO once a core has the route.

import { bracketView, matchName, rollCallView, selectionSettings, selectionView } from '@openarena/domain';
import { playMatch } from './match.mjs';

export const PARTS = [
  { id: 'setup', title: 'Set up' },
  { id: 'checkin', title: 'Check-in and practice' },
  { id: 'morning', title: 'Qualification, first half' },
  { id: 'lunch', title: 'Lunch' },
  { id: 'afternoon', title: 'Qualification, second half' },
  { id: 'selection', title: 'Alliance selection' },
  { id: 'playoffs', title: 'Playoffs' },
  { id: 'awards', title: 'Awards and champion' },
];

const qualKeys = (state) => state.matches.order.filter((k) => state.matches.byKey[k].match.level === 'qualification');

async function qualification(sim, from, to) {
  const keys = qualKeys(await sim.state());
  for (let i = from; i < Math.min(to, keys.length); i += 1) {
    const { match } = (await sim.state()).matches.byKey[keys[i]];
    await playMatch(sim, keys[i], { nth: i + 1, startAt: Date.parse(match.scheduledStart) });
  }
}

async function openSelection(sim) {
  // Tried again, or a person on the wall was first: it is open already.
  if (selectionView((await sim.state()).playoffs)) return;
  sim.say('Desk', (await sim.desk.must('/api/playoffs/selection/start')).says);
}

/** A person of every team says HERE. The ones that are slow are paged on the screens. The last ranked team has left, when the alliances are full without it. */
async function rollCall(sim) {
  const missing = async () => rollCallView(await sim.state()).missing;
  if (!sim.kept.rollCall) {
    const teams = await missing();
    const { count, size } = selectionSettings(await sim.state(), sim.pack);
    const alliances = count ?? sim.pack.alliances.allianceCountByTeams.find(([min, max]) => teams.length >= min && teams.length <= max)?.[2] ?? 0;
    sim.kept.rollCall = { slow: teams.slice(-3), gone: teams.length > alliances * size ? teams.at(-1) : null };
  }
  const { slow, gone } = sim.kept.rollCall;
  const here = (team) => sim.desk.must('/api/playoffs/roll-call', { team, state: 'here' });
  for (const team of (await missing()).filter((t) => !slow.includes(t))) {
    await sim.pace.wait({ seconds: 3, min: 40, label: `Roll call: ${team}` });
    await here(team);
  }
  if ((await missing()).length > 0) sim.say('Desk', (await sim.desk.must('/api/playoffs/roll-call/page')).says);
  await sim.pace.wait({ seconds: 60, min: 1200, label: 'The screens call the teams that have not answered' });
  for (const team of await missing()) {
    if (team !== gone) await here(team);
    else sim.say('Desk', (await sim.desk.must('/api/playoffs/roll-call', { team, state: 'left', confirm: true })).says);
  }
}

/** Each alliance invites a team and it answers, with the pick clock and the breaks of the event settings. */
async function pickAlliances(sim) {
  let sorry = [];
  for (;;) {
    const { playoffs: slice } = await sim.state();
    const view = selectionView(slice);
    if (!view.onClock) return;
    const { run } = slice.selection;
    const press = (path, body) => sim.desk.post(`/api/playoffs/selection/${path}`, { rev: run.rev, ...body });
    const must = (path, body) => sim.desk.must(`/api/playoffs/selection/${path}`, { rev: run.rev, ...body });
    const { mode } = run.clock;
    if (run.invite) {
      // One team says no, once.
      const no = !sim.kept.declined && run.invite.alliance === 2;
      await sim.pace.wait({ seconds: 8, min: 250, label: `Team ${run.invite.team} answers alliance ${run.invite.alliance}` });
      sim.kept.declined ||= no;
      sim.say('Desk', (await must('step', { action: no ? 'saysNo' : 'joins' })).says);
      sorry = [];
      continue;
    }
    if (mode === 'break' || mode === 'hold') {
      await sim.pace.wait({ seconds: 120, min: 900, label: 'Break between the rounds' });
      await press('clock', { action: 'endBreak' });
      continue;
    }
    if (mode === 'next' || mode === 'ask') {
      // The clock may start by itself in the same moment.
      await press('clock', { action: 'start' });
      continue;
    }
    const { alliance } = view.onClock;
    await sim.pace.wait({ seconds: 17, min: 300, label: `Alliance ${alliance} chooses a team` });
    const team = view.available.find((t) => !view.declined.includes(t) && !sorry.includes(t));
    if (!team) {
      if (view.stuck) return;
      throw new Error(`Alliance ${alliance} has no team to choose.`);
    }
    const r = await press('invite', { team });
    if (r.ok) continue;
    // The core says when a team may not be asked, and then the next one is.
    sim.say('Desk', r.says);
    sorry.push(team);
  }
}

async function playoffs(sim) {
  for (;;) {
    // One that was not finished when this step failed.
    if (sim.playing) {
      const { matchKey } = sim.playing;
      await playMatch(sim, matchKey);
      sim.kept.last = matchKey;
    }
    const { last } = sim.kept;
    if (last && !sim.kept.backupTried && sim.pack.alliances.backups) {
      sim.kept.backupTried = true;
      await callBackup(sim, last);
    }
    const state = await sim.state();
    const view = bracketView(state);
    if (view.done) return;
    const next = state.matches.order
      .map((k) => state.matches.byKey[k])
      .filter((r) => state.playoffs.bracket.matchSeries[r.match.matchKey] && r.state !== 'posted' && r.state !== 'committed')
      .sort((a, b) => Date.parse(a.match.scheduledStart) - Date.parse(b.match.scheduledStart))[0];
    if (!next) throw new Error('The bracket is not done, and no playoff match is planned.');
    // The season's own break before this match. The core plans it from the real time, and the event's clock may be ahead of that.
    const entry = state.playoffs.bracket.format.matches.find((m) => m.id === state.playoffs.bracket.matchSeries[next.match.matchKey].seriesId);
    const breakMin = last && next.match.number === 1 ? (entry?.breakBeforeMin ?? 0) : 0;
    const startAt = Math.max(Date.parse(next.match.scheduledStart), sim.pace.now() + (breakMin - 1) * 60_000);
    // The card goes off a little before the match, so the teams come to the field.
    if (breakMin > 5) await sim.card('break', '', { until: startAt - 3 * 60_000, min: 1200, label: `Break before ${matchName(next.match)}` });
    await playMatch(sim, next.match.matchKey, { startAt });
    sim.kept.last = next.match.matchKey;
  }
}

/** The alliance that lost the first playoff match has a broken robot and calls a backup team. */
async function callBackup(sim, matchKey) {
  const state = await sim.state();
  const series = state.playoffs.bracket.matchSeries[matchKey];
  const winner = state.scoring.results[matchKey]?.result?.winner;
  const alliance = winner === 'red' ? series.blue : series.red;
  const view = selectionView(state.playoffs);
  const backup = view.available.find((t) => !view.declined.includes(t));
  if (!backup) return sim.say('Desk', 'No team is left to be a backup.');
  const replaced = view.alliances.find((a) => a.alliance === alliance).lineup.at(-1);
  const r = await sim.desk.must('/api/playoffs/backup', { alliance, replaced, backup });
  sim.say('Desk', r.says);
}

/** What no fun match may change. */
async function countedScores(sim) {
  const { matches, scoring, rankings } = await sim.state();
  return JSON.stringify([rankings.standings, Object.entries(scoring.results).filter(([k]) => matches.byKey[k]?.match.level === 'qualification')]);
}

/** Lunch starts with fun matches on lent robots: one is canceled, one shows its score, and one ends without a score. */
async function funMatches(sim) {
  sim.kept.lunchFrom ??= sim.pace.now();
  const kept = (sim.kept.fun ??= { keys: {}, done: [], before: await countedScores(sim) });
  const { sides, teamsPerSide } = sim.shape;
  const { fieldId } = sim.crew;
  // Any team will do: while the field still has time for a fun match, no robot plays soon enough to be refused.
  const lineup = sides.map((s, i) => ({ id: s.id, teams: sim.teams.slice(i * teamsPerSide, (i + 1) * teamsPerSide) }));
  const teams = lineup.flatMap((s) => s.teams);
  await sim.desk.must('/api/event/crowd', { change: { fun: { mentor: true } } });
  for (const team of teams) await sim.desk.must('/api/fun/lends', { team, lends: true });
  for (const how of ['cancel', 'score', 'end']) {
    if (kept.done.includes(how)) continue;
    let matchKey = kept.keys[how];
    if (!matchKey) {
      const { matches } = await sim.state();
      const on = matches.byKey[matches.onField[fieldId]];
      // One whose answer was lost is on the field already.
      if (on?.match.fun && !Object.values(kept.keys).includes(on.match.matchKey)) matchKey = on.match.matchKey;
      else {
        // The core's own time, not the event's: the core refuses by it.
        const { latest } = (await sim.desk.get('/api/fun')).fields[fieldId];
        if (latest && Date.now() > latest.load - 60_000) {
          sim.say('Desk', `No room for a fun match: ${latest.name} is next.`);
          break;
        }
        matchKey = (await sim.desk.must('/api/fun/open', { format: 'mentor', fieldId, sides: lineup })).result.matchKey;
      }
      kept.keys[how] = matchKey;
    }
    const record = (await sim.state()).matches.byKey[matchKey];
    if (record?.state === 'loaded') for (const team of teams) await sim.desk.must('/api/fun/drivers', { matchKey, team, there: true });
    if (how === 'cancel') {
      if (record) {
        await sim.pace.wait({ seconds: 30, min: 900, label: 'A fun match is loaded' });
        await sim.desk.must('/api/practice/discard', { matchKey });
      }
      if ((await sim.viewer.get('/api/public-state')).screens.fun?.notNow !== true) throw new Error('The screens do not say NOT NOW after the fun match was canceled.');
      await sim.pace.wait({ seconds: 30, min: 1400, label: 'The pit screen says that the fun match is not now' });
    } else await playMatch(sim, matchKey, { practice: true, fun: how });
    kept.done.push(how);
  }
  // Robot control stays off until somebody says that the robots are gone.
  if ((await sim.state()).robot.left?.[fieldId] !== undefined) await sim.desk.must('/api/fun/cleared', { fieldId });
  if ((await countedScores(sim)) !== kept.before) throw new Error('A fun match changed the rankings or a counted result.');
  if (JSON.stringify((await sim.viewer.get('/api/public-state')).teams).includes('"lends"')) throw new Error('The public state names which teams lend their robots.');
}

/** The lunch card stays to the end of lunch, which the fun matches are a part of. */
function lunch(sim) {
  const from = (sim.kept.lunchFrom ??= sim.pace.now());
  return sim.card('lunch', '', { until: Math.max(sim.pace.now() + 60_000, from + (sim.lunchMin * 60 - 180) * 1000), min: 2500, label: 'Lunch' });
}

export const STEPS = [
  // Set up
  { id: 'event', part: 'setup', title: 'Make the test event and its teams', run: (sim) => sim.setUpEvent() },
  { id: 'pits', part: 'setup', title: 'Give every team a pit', needs: '/api/pits/layout', run: (sim) => sim.placePits() },
  { id: 'crew', part: 'setup', title: 'The crew signs in', run: (sim) => sim.signInCrew() },
  { id: 'schedule', part: 'setup', title: 'Plan the day, make and publish the schedule', needs: '/api/schedule/generate', run: (sim) => sim.makeSchedule() },
  { id: 'crew-places', part: 'setup', title: 'Give the referees their places', needs: '/api/crew/rotation', run: (sim) => sim.placeReferees() },

  // Check-in and practice
  { id: 'doors', part: 'checkin', title: 'Doors open, teams check in', needs: '/api/status-card', run: (sim) => sim.card('custom', 'Welcome. Team check-in is open', { seconds: 300, min: 1500, label: 'Teams come in' }) },
  { id: 'check-in', part: 'checkin', title: 'Mark each team as here', needs: /check-?in|arriv/ },
  { id: 'inspection', part: 'checkin', title: 'Inspect the robots', needs: /inspect/ },
  {
    id: 'practice',
    part: 'checkin',
    title: 'One practice match',
    needs: '/api/practice/open',
    run: async (sim) => {
      const { sides, teamsPerSide } = sim.shape;
      const { onField } = (await sim.state()).matches;
      let matchKey = sim.playing?.matchKey ?? Object.values(onField).find(Boolean);
      if (!matchKey) {
        const r = await sim.desk.must('/api/practice/open', { sides: sides.map((s, i) => ({ id: s.id, teams: sim.teams.slice(i * teamsPerSide, (i + 1) * teamsPerSide) })) });
        matchKey = r.result?.matchKey ?? r.matchKey;
      }
      await playMatch(sim, matchKey, { practice: true });
    },
  },

  // Qualification and lunch
  { id: 'quals-1', part: 'morning', title: 'Qualification matches before lunch', run: (sim) => qualification(sim, 0, sim.lunchAfter) },
  // Before the lunch card: the screens show the fun matches, and the card asks for the drivers again.
  { id: 'fun', part: 'lunch', title: 'Fun match', needs: '/api/fun/open', run: funMatches },
  { id: 'lunch', part: 'lunch', title: 'Lunch', needs: '/api/status-card', run: lunch },
  { id: 'crowd', part: 'lunch', title: 'Crowd features', needs: /\/api\/(crowd|trivia|cheer|vote|poll)/ },
  { id: 'people', part: 'lunch', title: 'People match, with the field locked for robots', needs: /\/api\/people/ },
  { id: 'quals-2', part: 'afternoon', title: 'Qualification matches after lunch', run: (sim) => qualification(sim, sim.lunchAfter, Infinity) },

  // Alliance selection
  { id: 'rankings', part: 'selection', title: 'The final rankings are on the screens', run: (sim) => sim.pace.wait({ seconds: 300, min: 1500, label: 'Teams read the final rankings' }) },
  { id: 'roll-call', part: 'selection', title: 'Roll call: a person of every team is at the field', needs: '/api/playoffs/roll-call', run: rollCall },
  { id: 'selection-start', part: 'selection', title: 'Alliance selection opens', needs: '/api/playoffs/selection/start', run: openSelection },
  { id: 'picks', part: 'selection', title: 'The alliances choose', needs: '/api/playoffs/selection/invite', run: pickAlliances },
  {
    id: 'selection-done',
    part: 'selection',
    title: 'The alliances are set, the bracket is out',
    needs: '/api/playoffs/bracket/publish',
    run: async (sim) => {
      await sim.pace.wait({ seconds: 20, min: 1000, label: 'The desk checks the alliances' });
      const { selection, bracket } = (await sim.state()).playoffs;
      if (selection.status !== 'final') await sim.desk.must('/api/playoffs/selection/finish');
      // The core plans the playoffs from the real time, so the event's clock goes back to it.
      sim.pace.setClock(Date.now());
      if (!bracket.published) sim.say('Desk', (await sim.desk.must('/api/playoffs/bracket/publish')).says);
    },
  },

  // Playoffs and the end
  { id: 'playoffs', part: 'playoffs', title: 'Playoff matches', needs: '/api/playoffs/bracket/publish', run: playoffs },
  {
    id: 'champion',
    part: 'awards',
    title: 'The champion',
    run: async (sim) => {
      const state = await sim.state();
      const { champion } = bracketView(state);
      const teams = selectionView(state.playoffs).alliances.find((a) => a.alliance === champion).lineup;
      sim.champion = { alliance: champion, teams };
      sim.say('Desk', `Alliance ${champion} is the champion: ${teams.join(', ')}.`);
      await sim.pace.wait({ seconds: 120, min: 4500, label: 'The champion is on the screens' });
    },
  },
  { id: 'award-screens', part: 'awards', title: 'Award screens', needs: /\/api\/awards?\b/ },
  { id: 'awards', part: 'awards', title: 'Awards are given', needs: '/api/status-card', run: (sim) => sim.card('custom', 'Awards. Thank you, teams and volunteers', { seconds: 900, min: 2000, label: 'Awards' }) },
  { id: 'files', part: 'awards', title: 'The results are saved as files', needs: '/api/export/write', run: async (sim) => void (await sim.desk.must('/api/export/write')) },
];
