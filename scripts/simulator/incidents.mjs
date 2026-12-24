// Things that go wrong, or not as planned, in the qualification matches. Add a
// row to add one. `nth`: the match, counted from 1. `moment`: before, during,
// review, or after. `needs`: a route the core must have. Each happens once.

export const INCIDENTS = [
  {
    id: 'no-show',
    nth: 2,
    moment: 'before',
    who: 'Admin',
    title: 'One team does not come to the field.',
    needs: '/api/schedule/edit',
    run: async (sim, m) => {
      const team = m.sides[0].teams.at(-1);
      await sim.admin.must('/api/schedule/edit', { kind: 'noShow', matchKey: m.matchKey, team, counts: 'zero', reason: 'Simulated no-show' });
    },
  },
  {
    id: 'stop',
    nth: 3,
    moment: 'during',
    who: 'Desk',
    title: 'STOP is pressed in the middle of the match.',
    needs: '/api/robot/stop-all',
    run: async (sim) => void (await sim.desk.must('/api/robot/stop-all')),
  },
  {
    id: 'send-back',
    nth: 4,
    moment: 'review',
    who: 'Head referee',
    title: 'The score goes back to the scorers.',
    needs: '/api/review/return',
    run: async (sim, m) => void (await sim.ref.must('/api/review/return', { matchKey: m.matchKey, reason: 'Count the last ten seconds again' })),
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
      await sim.desk.must('/api/emergency/raise', { kind: 'custom', message: 'SIMULATION: this is only a test', confirm: true });
      try {
        await sim.pace.wait({ seconds: 30, min: 2000, label: 'Emergency test: every screen shows the banner' });
      } finally {
        // A person on the wall may have cleared it.
        if ((await sim.state()).alerts.emergency) await sim.desk.must('/api/emergency/clear', { confirm: true });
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
    who: 'Head referee',
    title: 'A posted score is corrected.',
    needs: '/api/correction',
    run: async (sim, m) => {
      const count = m.plan.changes.filter((c) => typeof c.value === 'number').at(-1);
      await sim.ref.must('/api/correction', { matchKey: m.matchKey, values: { [count.path]: count.value - 1 }, reason: 'One was counted twice', confirm: true });
    },
  },
];
