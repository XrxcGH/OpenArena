/** Whole made-up events, second by second, with the real order of the screens: what the autopilot shows and what it never does. */

import { describe, expect, it, vi } from 'vitest';
import { MIN, autoWorld } from './auto-world.js';

// The guard against a look that never ends takes a thread each time, which is most of the time of a day. autopilot.test.ts has it.
vi.mock('node:vm', () => ({ runInThisContext: () => (globalThis as any)[Symbol.for('openarena.autopilot')]() }));

const DAY = 24 * 60 * MIN;
const at = (day: number, h: number, m = 0) => Date.parse('2027-03-13T00:00:00-08:00') + (day - 1) * DAY + (h * 60 + m) * MIN;
const ABOVE = new Set(['match', 'result', 'selection']);
const PLAYING = new Set(['running', 'aborted', 'scoring', 'underReview', 'committed']);

interface Kind {
  teams: number;
  fields: number;
  lateMin: number;
  selectionDay: 1 | 2;
  leadSec: number | null;
}

/** Two days with a lunch on the first, a stop, a match that is played again, and an emergency. Selection and four playoff matches come after the last qualification match. */
async function run(k: Kind) {
  const x = autoWorld(at(1, 9), { fields: k.fields, teams: k.teams, leadSec: k.leadSec });
  const { w } = x;
  // Lunch after match 6. The clock goes forward for the evening in Los Angeles on this second day, so the day has 23 hours.
  const first = [at(1, 9, 20), at(1, 9, 27), at(1, 9, 34), at(1, 9, 41), at(1, 9, 48), at(1, 9, 55), at(1, 10, 35), at(1, 10, 42)];
  const second = k.selectionDay === 2 ? [at(2, 9, 20), at(2, 9, 27)] : [];
  const starts = [...first, ...second];
  const keys = starts.map((t, i) => x.add(i + 1, t, String((i % k.fields) + 1)));
  const lunch = { kind: 'lunch' as const, title: 'Lunch', from: at(1, 10, 2) + k.lateMin * MIN, to: at(1, 10, 35) + k.lateMin * MIN };
  const selectionAt = k.selectionDay === 1 ? at(1, 11) : at(2, 9, 45);
  w.plan = { matches: true, breaks: [lunch], selectionAt, fun: [] };
  const real = (i: number) => starts[i]! + (i >= 2 && i < first.length ? k.lateMin * MIN : 0);
  const todo: Array<{ at: number; do: () => void }> = [];
  const later = (t: number, act: () => void) => todo.push({ at: t, do: act });
  const play = (key: string, start: number, stopped = false) => {
    later(start - 3 * MIN, () => x.load(key));
    later(start, () => x.start(key));
    later(start + (stopped ? 40_000 : 150_000), () => x.set(key, stopped ? 'aborted' : 'scoring', stopped ? { stopped: { at: new Date(w.now).toISOString() } } : {}));
    later(start + 180_000, () => x.set(key, 'committed'));
    later(start + 195_000, () => x.post(key));
  };
  keys.forEach((key, i) => play(key, real(i), i === 3));
  later(real(4) + 20_000, () => x.raise());
  later(real(4) + 60_000, () => x.clear());
  later(real(5) - 5 * MIN, () => x.mark({ pause: false }));
  const pick = Math.max(selectionAt, real(starts.length - 1) + 5 * MIN);
  later(pick, () => (x.state.playoffs = { selection: { status: 'open' } }));
  later(pick + 6 * MIN, () => {
    x.state.playoffs = { selection: { status: 'final' }, bracket: { champion: null } };
    for (let n = 1; n <= 3; n += 1) play(x.add(n, pick + (6 + n * 8) * MIN, String((n % k.fields) + 1), 'playoff'), pick + (6 + n * 8) * MIN);
  });
  later(pick + 36 * MIN, () => (x.state.playoffs = { ...x.state.playoffs, bracket: { champion: 1 } }));
  todo.sort((a, b) => a.at - b.at);

  const seen = new Set<string>();
  const bases = new Map<string, number>();
  const problems: string[] = [];
  const bad = (what: string) => problems.length < 5 && problems.push(`${new Date(w.now).toISOString()} ${what}`);
  const targets = [null, ...(k.fields > 1 ? x.state.event.settings.fields.map((f: any) => f.fieldId) : [])] as Array<string | null>;
  const before = new Map<string | null, any>();
  const end = pick + 45 * MIN;
  let looks = 0;
  while (w.now < end) {
    // Long before the next thing happens the screens say the same all the time: there a look every minute is enough.
    const ms = (todo[0]?.at ?? end) - w.now > 20 * MIN ? 60_000 : 1000;
    w.now += ms;
    w.steady += ms;
    // The test runner wants to hear from a long test.
    if ((looks += 1) % 1000 === 0) await new Promise((done) => setImmediate(done));
    while (todo[0] && todo[0].at <= w.now) todo.shift()!.do();
    w.pause = w.now >= lunch.from && w.now < lunch.to ? { ...lunch } : null;
    x.crowd.tick();
    const { auto } = x.crowd.live();
    if (!auto) {
      bad('no autopilot');
      continue;
    }
    for (const f of targets) {
      const o = x.order(f);
      const here = Object.values<any>(x.state.matches.byKey).filter((r) => !f || r.match.fieldId === f);
      const needs = here.some((r) => PLAYING.has(r.state) && x.state.matches.onField[r.match.fieldId] === r.match.matchKey);
      if (needs && o.kind !== 'match') bad(`${o.kind} over a match on ${f}`);
      if (here.some((r) => r.state === 'posted' && w.now - Date.parse(r.postedAt) < 30_000) && !needs && o.kind !== 'result') bad(`${o.kind} over a result on ${f}`);
      if (x.state.playoffs?.selection.status === 'open' && !ABOVE.has(o.kind)) bad(`${o.kind} over selection`);
      const own = auto.main[f ?? '']!.item;
      if (own && (own.until <= w.now - 1000 || own.until - own.from > 45_000)) bad(`${own.id} has no good end`);
      if (x.state.alerts.emergency && own) bad(`${own.id} in an emergency`);
      const was = before.get(f);
      if (was?.kind === 'item' && o.kind === 'loaded' && Date.parse(o.record.since) < was.item.from && was.item.until > w.now) bad(`${was.item.id} was cut short`);
      if (o.kind === 'item') seen.add(o.item.id);
      if (o.kind === 'turns' || o.kind === 'break') {
        const s = o.kind === 'break' ? 'breakClock' : auto.main[f ?? '']!.base;
        bases.set(s, (bases.get(s) ?? 0) + 1);
      }
      before.set(f, o);
    }
    if (auto.time?.at != null && auto.time.at < w.now - 1000) bad('a time in the past');
    if (w.pause && w.now > lunch.from + MIN && auto.main['']!.part !== 'break') bad(`lunch is ${auto.main['']!.part}`);
    const night = w.now > at(1, 14) && w.now < at(1, 23, 59);
    if (k.selectionDay === 2 && night && (auto.main['']!.part !== 'dayEnd' || auto.first.day !== 'tomorrow')) bad(`the evening is ${auto.main['']!.part} ${auto.first.day}`);
    if (k.selectionDay === 2 && w.now > at(2, 8) && w.now < at(2, 9, 19) && auto.main['']!.part !== 'morning') bad(`the morning is ${auto.main['']!.part}`);
    if (auto.side.item?.id === 'bestOfDay' && Object.values<any>(x.state.matches.byKey).some((r) => r.state === 'running')) bad('the best of the day beside a match');
  }
  return { problems, seen: [...seen].sort(), bases: Object.fromEntries(bases), part: x.crowd.live().auto!.main['']!.part, failed: x.crowd.auto.failed };
}

const KINDS: Array<[string, Kind]> = [
  ['FRC, one field, on time, selection on day 1', { teams: 36, fields: 1, lateMin: 0, selectionDay: 1, leadSec: 60 }],
  ['FRC, one field, 25 minutes late, selection on day 2', { teams: 36, fields: 1, lateMin: 25, selectionDay: 2, leadSec: null }],
  ['FRC, two fields, on time, selection on day 2', { teams: 36, fields: 2, lateMin: 0, selectionDay: 2, leadSec: 60 }],
  ['FRC, two fields, 25 minutes late, selection on day 1', { teams: 36, fields: 2, lateMin: 25, selectionDay: 1, leadSec: null }],
  ['FTC, one field, 25 minutes late, selection on day 1', { teams: 20, fields: 1, lateMin: 25, selectionDay: 1, leadSec: 90 }],
  ['FTC, one field, on time, selection on day 2', { teams: 20, fields: 1, lateMin: 0, selectionDay: 2, leadSec: null }],
  ['FTC, two fields, on time, selection on day 1', { teams: 20, fields: 2, lateMin: 0, selectionDay: 1, leadSec: null }],
  ['FTC, two fields, 25 minutes late, selection on day 2', { teams: 20, fields: 2, lateMin: 25, selectionDay: 2, leadSec: 90 }],
];

describe('an event with the autopilot, every second', () => {
  it.each(KINDS)('%s', async (_name, kind) => {
    const r = await run(kind);
    expect(r.problems).toEqual([]);
    expect(r.failed).toBe(false);
    expect(r.seen).toEqual(expect.arrayContaining(['bestOfDay', 'rankings', 'thanks', 'upNext']));
    expect(r.bases).toMatchObject({ breakClock: expect.any(Number), upNext: expect.any(Number), bracket: expect.any(Number), champion: expect.any(Number), first: expect.any(Number) });
    expect(r.part).toBe('over');
  }, 120_000);
});
