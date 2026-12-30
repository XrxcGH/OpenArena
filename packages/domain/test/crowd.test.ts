/** The crowd feature list, its switches, and what an event without any saved shows. */
import { describe, expect, it } from 'vitest';
import { CROWD_FEATURES, CROWD_GROUPS, READY_THANKS, THANKS_MOST, changeCrowd, crowdOn, crowdView, eventPatch, eventValue, rankPassSec, readCrowd, startingCrowd, type CrowdPreset, type CrowdSettings } from '../src/index.js';

const after = (saved: unknown, change: unknown): CrowdSettings => {
  const r = changeCrowd(saved, change);
  if (!r.ok) throw new Error(r.says);
  return r.next;
};
const refused = (saved: unknown, change: unknown) => {
  const r = changeCrowd(saved, change);
  return r.ok ? null : r.says;
};
const onAt = (s: CrowdSettings | undefined) => CROWD_FEATURES.filter((f) => crowdOn(s, f.id)).map((f) => f.id);

describe('the feature list', () => {
  it('gives every feature a group, a label, a value for each preset, and somewhere to show', () => {
    for (const f of CROWD_FEATURES) {
      expect(CROWD_GROUPS.some((g) => g.id === f.group), f.id).toBe(true);
      expect(f.label, f.id).toBeTruthy();
      expect(Object.values(f.preset), f.id).toHaveLength(3);
      expect(f.screens.length, f.id).toBeGreaterThan(0);
    }
    expect(new Set(CROWD_FEATURES.map((f) => f.id)).size).toBe(CROWD_FEATURES.length);
  });

  it('has at most 7 features in a group, the rows of one page', () => {
    for (const g of CROWD_GROUPS) expect(CROWD_FEATURES.filter((f) => f.group === g.id).length, g.name).toBeLessThanOrEqual(7);
  });

  it('starts a new event with the values of its preset', () => {
    const of = (p: CrowdPreset) => onAt(startingCrowd(p));
    expect(of('offSeason')).toEqual(['upNext', 'rankings', 'teamsNext', 'breakClock', 'thanks', 'bestOfDay']);
    expect(of('scrimmage')).toEqual(['upNext', 'rankings', 'teamsNext', 'breakClock', 'bestOfDay']);
    expect(of('practice')).toEqual(['upNext', 'breakClock']);
  });
});

describe('an event that saved nothing', () => {
  it('has what the screens showed before, and everything new off', () => {
    expect(onAt(undefined)).toEqual(['upNext', 'rankings', 'breakClock']);
    expect(crowdView(undefined, { teams: 40, ranked: 40 }).set).toEqual([]);
  });

  it('keeps the rest as it was when one switch is saved', () => {
    const s = after(undefined, { on: { thanks: true } });
    expect(s).toEqual({ on: { thanks: true } });
    expect(onAt(s)).toEqual(['upNext', 'rankings', 'breakClock', 'thanks']);
    expect(after(s, { on: { thanks: null } }).on).toBeUndefined();
  });
});

describe('the switches', () => {
  it('turns all off but Up next, and the same ones on again', () => {
    const start = startingCrowd('scrimmage');
    const off = after(start, { allOff: true });
    expect(onAt(off)).toEqual(['upNext']);
    expect(off.wasOn).toEqual(['rankings', 'teamsNext', 'breakClock', 'bestOfDay']);
    const back = after(off, { backOn: true });
    expect(onAt(back)).toEqual(onAt(start));
    expect(back.wasOn).toBeUndefined();
    expect(refused(back, { backOn: true })).toBe('NOTHING TO TURN BACK ON');
    // One that somebody set since is no longer in the count.
    expect(after(off, { on: { rankings: true } }).wasOn).toEqual(['teamsNext', 'breakClock', 'bestOfDay']);
  });

  it('names what goes off, so the screens hear of it first', () => {
    expect(changeCrowd(undefined, { on: { rankings: false } })).toMatchObject({ off: ['rankings'] });
    expect(changeCrowd(undefined, { on: { thanks: true } })).toMatchObject({ off: [] });
  });

  it('refuses what is no feature', () => {
    for (const bad of [{ on: { music: true } }, { on: { thanks: 'yes' } }, { on: {} }, {}, null, 'x']) expect(refused(undefined, bad)).not.toBeNull();
  });
});

describe('the thank-you cards', () => {
  it('ships ready ones, with the number of teams of the event', () => {
    expect(crowdView(undefined, { teams: 48, ranked: 0 }).thanks.find((c) => c.id === 'teams')!.line).toBe('48 teams are here today');
    expect(crowdView(undefined, { teams: 0, ranked: 0 }).thanks.find((c) => c.id === 'teams')!.line).toBe('Thank you for being here');
  });

  it('changes, hides, adds and takes out one', () => {
    const hidden = after(undefined, { card: { id: 'families', off: true } });
    expect(crowdView(hidden, { teams: 1, ranked: 0 }).thanks.map((c) => c.id)).not.toContain('families');
    const added = after(hidden, { card: { title: ' our  mentors ', line: 'Thank you for the evenings' } });
    expect(added.thanks!.at(-1)).toEqual({ id: 'own1', title: 'OUR MENTORS', line: 'Thank you for the evenings' });
    expect(after(added, { card: { id: 'own1', remove: true } }).thanks).toHaveLength(READY_THANKS.length);
    expect(refused(undefined, { card: { title: '' } })).toBe('TYPE WHO YOU THANK');
    expect(refused(undefined, { card: { title: 'X'.repeat(21) } })).toMatch(/20 LETTERS/);
    let full: CrowdSettings = {};
    while ((full.thanks?.length ?? 6) < THANKS_MOST) full = after(full, { card: { title: 'More' } });
    expect(refused(full, { card: { title: 'More' } })).toMatch(/TAKE ONE OUT/);
  });
});

describe('the screens with a name', () => {
  it('keeps a name and a group by the page of the device', () => {
    const s = after(undefined, { screen: { id: 'pit-abcd1234', name: 'Lobby TV', group: 'lobby' } });
    expect(s.screens).toEqual([{ id: 'pit-abcd1234', name: 'Lobby TV', group: 'lobby' }]);
    expect(after(s, { screen: { id: 'pit-abcd1234', name: 'Hall' } }).screens![0]).toMatchObject({ name: 'Hall', group: 'lobby' });
    expect(refused(s, { screen: { id: 'pit-zzzz1234', name: 'lobby tv' } })).toBe('ANOTHER SCREEN IS CALLED LOBBY TV');
    expect(after(s, { screen: { id: 'pit-abcd1234', name: null } }).screens).toBeUndefined();
    expect(refused(s, { screen: { id: 'display-abcd1234', name: 'Main', group: 'lobby' } })).toMatch(/MAIN SCREEN/);
    expect(refused(s, { screen: { id: '<b>', name: 'Main' } })).not.toBeNull();
    expect(refused(s, { screen: { id: 'pit-zzzz1234', name: '<b>' } })).not.toBeNull();
  });
});

it('leaves out what a file changed by hand got wrong', () => {
  expect(readCrowd({ on: { thanks: 'on', rankings: false }, wasOn: ['x'], thanks: [{ id: 'a' }, 5, { id: 'b', title: 'B' }], screens: 'no', other: 1 })).toEqual({ on: { rankings: false }, thanks: [{ id: 'b', title: 'B', line: '' }] });
  for (const bad of [null, 5, [], 'x']) expect(readCrowd(bad)).toEqual({});
});

it('gives the rankings one pass of 45 seconds at most', () => {
  expect([0, 9, 24, 48, 100].map(rankPassSec)).toEqual([14, 14, 26, 45, 45]);
});

it('keeps UNTIL THE NEXT MATCH beside a time that an older version reads', () => {
  const patch = eventPatch('screens.result', 'untilNext');
  expect(patch).toEqual({ resultSec: 30, resultUntilNext: true });
  expect(eventValue('screens.result', patch)).toBe('untilNext');
  expect(eventValue('screens.result', { ...patch, ...eventPatch('screens.result', 45) })).toBe(45);
});

describe('the marks of the autopilot', () => {
  it('are off at every event, and each has its own end', () => {
    for (const p of ['offSeason', 'scrimmage', 'practice'] as const) expect(startingCrowd(p).autopilot).toBeUndefined();
    const at = (s: unknown, c: unknown, now: number) => {
      const r = changeCrowd(s, c, now);
      return r.ok ? r.next : null;
    };
    const on = at({ on: { thanks: true } }, { autopilot: true }, 1)!;
    expect(on).toEqual({ on: { thanks: true }, autopilot: true });
    const all = at(at(at(on, { pause: true }, 2), { hold: true }, 3), { ceremony: true }, 4)!;
    expect(all).toMatchObject({ autopilot: true, pausedAt: 2, heldAt: 3, ceremonyAt: 4 });
    expect(at(all, { pause: false }, 5)).toEqual({ ...all, resumedAt: 5 });
    expect(at(at(all, { hold: false }, 5), { ceremony: false }, 5)).toEqual({ ...on, pausedAt: 2 });
    expect(at(all, { autopilot: false }, 5)!.autopilot).toBeUndefined();
    expect(readCrowd({ autopilot: 'yes', pausedAt: 'x', heldAt: NaN })).toEqual({});
  });
});