// Things that go wrong, or not as planned, in the qualification matches. Add a
// row to add one. `nth`: the match, counted from 1. `moment`: before, during,
// review, desk (the score is at the desk), or after. `needs`: a route the core must have. Each happens once. One that fails
// runs again when its step is tried again, but not with `once`: a second press of that would do it twice.

const giveCard = async (sim, m, card) => {
  const [side] = m.sides;
  await sim.ref.must('/api/card/give', { cardId: `c-${card}-${m.nth}-${m.attempt}`, version: 1, matchKey: m.matchKey, side: side.id, team: side.teams[0], card, rule: 'Simulated card', matchClock: 30 });
};

export const INCIDENTS = [
  {
    id: 'emergency-call',
    nth: 1,
    moment: 'during',
    who: 'Referee',
    title: 'A referee presses EMERGENCY. It calls the desk, and the match goes on.',
    needs: '/api/emergency/call',
    run: async (sim, m) => {
      const [tablet] = Object.values(m.places);
      await tablet.must('/api/emergency/call', { callId: `sim-call-${m.nth}-${m.attempt}` });
      const { calls } = await sim.desk.get('/api/emergency/calls');
      if (calls.length === 0 && !(await sim.state()).calls.some((c) => c.answeredAt)) throw new Error('The desk did not get the emergency call.');
      for (const c of calls) {
        sim.say('Desk', `The desk answers ${c.label}.`);
        await sim.desk.must('/api/emergency/answer', { callId: c.callId });
      }
    },
  },
  {
    id: 'yellow-card',
    nth: 1,
    moment: 'review',
    who: 'Head referee',
    title: 'One team gets a yellow card.',
    needs: '/api/card/give',
    run: (sim, m) => giveCard(sim, m, 'yellow'),
  },
  {
    id: 'no-show',
    nth: 2,
    moment: 'before',
    who: 'Admin',
    title: 'One team does not come to the field.',
    needs: '/api/schedule/edit',
    run: async (sim, m) => {
      const [side] = (await sim.state()).matches.byKey[m.matchKey].match.sides;
      if (side.noShows?.length) return;
      const team = side.teams.at(-1);
      await sim.admin.must('/api/schedule/edit', { kind: 'noShow', matchKey: m.matchKey, team, counts: 'zero', reason: 'Simulated no-show' });
    },
  },
  {
    id: 'stop',
    nth: 3,
    moment: 'during',
    once: true,
    who: 'Desk',
    title: 'STOP is pressed in the middle of the match.',
    needs: '/api/robot/stop-all',
    run: async (sim) => void (await sim.desk.must('/api/robot/stop-all')),
  },
  {
    id: 'send-back',
    nth: 4,
    moment: 'desk',
    once: true,
    who: 'Desk',
    title: 'The desk sends the score back to the head referee.',
    needs: '/api/review/send-back',
    run: async (sim, m) => void (await sim.desk.must('/api/review/send-back', { matchKey: m.matchKey, fingerprint: (await sim.ref.get(`/api/review?match=${encodeURIComponent(m.matchKey)}`)).crew.submit.fingerprint, reason: 'card' })),
  },
  {
    id: 'talk-first',
    nth: 5,
    moment: 'review',
    who: 'Referee',
    title: 'One referee wants to talk first.',
    needs: '/api/referee/vote',
    run: async (_sim, m) => void (m.talk = true),
  },
  {
    id: 'red-card',
    nth: 6,
    moment: 'review',
    who: 'Head referee',
    title: 'One team gets a red card.',
    needs: '/api/card/give',
    run: (sim, m) => giveCard(sim, m, 'red'),
  },
  {
    id: 'delay',
    nth: 5,
    moment: 'before',
    who: 'Desk',
    title: 'A short technical delay.',
    needs: '/api/status-card',
    run: (sim) => sim.card('technicalDelay', '', { seconds: 180, min: 1500, label: 'Technical delay' }),
  },
  {
    id: 'emergency',
    nth: 6,
    moment: 'before',
    who: 'Desk',
    title: 'The emergency banner is tested.',
    needs: '/api/emergency/raise',
    run: async (sim) => {
      if (!(await sim.state()).alerts.emergency) await sim.desk.must('/api/emergency/raise', { kind: 'custom', message: 'SIMULATION: this is only a test', confirm: true });
      try {
        await sim.pace.wait({ seconds: 30, min: 2000, label: 'Emergency test: every screen shows the banner' });
      } finally {
        // A person on the wall may have cleared it.
        const { emergency } = (await sim.state()).alerts;
        if (emergency) await sim.desk.must('/api/emergency/clear', { confirm: true, id: emergency.eventId });
      }
    },
  },
  {
    id: 'disqualified',
    nth: 7,
    moment: 'review',
    who: 'Head referee',
    title: 'One team is disqualified.',
    needs: '/api/review/disqualify',
    run: async (sim, m) => void (await sim.ref.must('/api/review/disqualify', { matchKey: m.matchKey, team: m.sides.at(-1).teams[0], marked: true })),
  },
  {
    id: 'correction',
    nth: 8,
    moment: 'after',
    once: true,
    who: 'Head referee',
    title: 'A posted score is corrected.',
    needs: '/api/correction',
    run: async (sim, m) => {
      const count = m.plan.changes.filter((c) => typeof c.value === 'number').at(-1);
      await sim.ref.must('/api/correction', { matchKey: m.matchKey, values: { [count.path]: count.value - 1 }, reason: 'One was counted twice', confirm: true });
    },
  },
];
