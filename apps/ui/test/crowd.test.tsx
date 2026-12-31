/** What the CROWD page says and counts. */
import { describe, expect, it } from 'vitest';
import { changeCrowd, startingCrowd, type CrowdChange, type CrowdNow, type CrowdScreenNow, type CrowdSettings, type CrowdStrip, type ScreenSeen } from '@openarena/domain';
import { asksToKeep, featureList, followOf, itemOn, onNow, screensWith, showTiles, undoOf } from '../src/pages/crowd/words.js';
import { stripOn, stripView } from '../src/pages/crowd/strip.js';
import { freeName } from '../src/pages/crowd/FeatureSettings.js';
import { PAGES } from '../src/pages/index.js';
import { screenRows, type FieldNow } from '../src/pages/allinone/console.js';

const screen: CrowdScreenNow = { fieldId: null, kind: 'turns', base: false, match: null, locked: null, anyway: false, takes: null, long: [], freeSec: null, auto: null, item: null };
const strip: CrowdStrip = { now: 0, autopilot: true, failed: false, clock: false, busy: false, on: { kind: 'turns', id: null, base: 'upNext', match: null, until: null }, then: { id: 'bestOfDay', at: 9000 }, paused: null, held: null, hold: false, ceremony: null, normalUntil: null, waits: null, next: null, late: null };
const seen = (kind: 'display' | 'pit', more: Partial<ScreenSeen> = {}): ScreenSeen => ({ kind, station: null, field: null, address: '', since: '', showsAt: 0, ...more });
const now = (more: Partial<CrowdNow> = {}): CrowdNow => ({
  now: 0, strip, seq: 1, emergency: false, linked: false, hold: false, live: { item: null, match: null, running: null, off: [] }, settings: startingCrowd('offSeason'), fields: [{ fieldId: '1', label: 'Field 1' }], break: null,
  ready: { upNext: { sec: 14, why: null }, rankings: { sec: 45, why: null }, breakClock: { sec: null, why: 'NO BREAK IS ON' }, thanks: { sec: 12, why: null }, bestOfDay: { sec: 15, why: 'AFTER 6 MATCHES' } }, running: [], loaded: [], screens: [screen], seen: [], ...more,
});
const ids = (list: Array<{ id: string }>) => list.map((f) => f.id);

describe('the strip', () => {
  const MIN = 60_000;
  const view = (more: Partial<CrowdStrip> = {}, at = 0, kept: number[] = []) => {
    const v = stripView({ ...strip, ...more }, at, new Set(kept));
    return [v.on, v.says, v.buttons.map((b) => b.name).join(', ')];
  };
  it('says what is on and what comes, and counts', () => {
    expect(view()).toEqual(['UP NEXT', 'THEN: BEST OF THE DAY IN 0:09', 'SKIP, PAUSE SCREENS']);
    expect(view({ on: { ...strip.on, kind: 'item', id: 'thanks', until: 12_000 }, then: null }, 3000)).toEqual(['THANK-YOU SLIDES 0:09', '', 'SKIP, PAUSE SCREENS']);
    expect(view({ waits: { matchKey: 'q14', name: 'Q14', sec: 50 } })).toEqual(['UP NEXT', 'Q14 ON SCREEN IN 0:50', 'SHOW Q14, PAUSE SCREENS']);
    expect(view({ normalUntil: 250_000 })[1]).toBe('AUTOPILOT RETURNS IN 4:10');
    expect(view({ late: { name: 'Q14', min: 12 } })).toEqual(['UP NEXT', 'Q14 IS 12 MIN LATE', 'RAISE DELAY CARD, PAUSE SCREENS']);
  });
  it('only has what is on while a match needs the desk, whatever else is due', () => {
    expect(view({ busy: true, on: { ...strip.on, kind: 'match', match: 'Q14' }, paused: 0, late: { name: 'Q15', min: 9 } }, 30 * MIN)).toEqual(['Q14', '', '']);
  });
  it('shows a mark with its minutes, and asks once when it stands long', () => {
    expect(view({ paused: 0 }, 9 * MIN)).toEqual(['UP NEXT', 'PAUSED 9 MIN', 'RESUME']);
    expect(view({ paused: 1 }, 12 * MIN + 1)).toEqual(['UP NEXT', 'PAUSED 12 MIN. GO ON?', 'KEEP, RESUME']);
    expect(view({ paused: 1 }, 12 * MIN + 1, [1])).toEqual(['UP NEXT', 'PAUSED 12 MIN', 'RESUME']);
    expect(view({ held: 1, paused: 1 }, 12 * MIN + 1)).toEqual(['UP NEXT', 'HELD 12 MIN. RELEASE?', 'KEEP, RELEASE']);
    expect(view({ clock: true, paused: 0 })[1]).toBe('CHECK THE CLOCK');
    expect(view({ ceremony: 0 }, 21 * MIN)).toEqual(['UP NEXT', 'CEREMONY OVER?', 'END CEREMONY']);
    expect(view({ autopilot: false, then: null })).toEqual(['UP NEXT', 'AUTOPILOT OFF', 'TURN ON']);
    expect(view({ failed: true })).toEqual(['UP NEXT', 'AUTOPILOT STOPPED', 'TURN ON AGAIN']);
  });
  it('is on the pages of an event that uses it, and always on the CROWD page', () => {
    expect([stripOn(strip, 'teams'), stripOn({ ...strip, autopilot: false }, 'teams'), stripOn({ ...strip, autopilot: false }, 'crowd'), stripOn({ ...strip, autopilot: false, ceremony: 5 }, 'teams')]).toEqual([true, false, true, true]);
  });
});

describe('the list', () => {
  it('counts by group, by what is on, and by what is not as before', () => {
    expect(ids(featureList(now(), 'messages'))).toEqual(['thanks']);
    expect(ids(featureList(now({ settings: {} }), 'on'))).toEqual(['upNext', 'rankings', 'breakClock']);
    expect(ids(featureList(now(), 'changed'))).toEqual(['teamsNext', 'thanks', 'bestOfDay']);
    const off = startingCrowd('offSeason');
    expect(ids(featureList(now({ settings: { ...off, thanks: [{ id: 'a', title: 'A', line: '', off: true }] } }), 'needs'))).toEqual(['thanks']);
  });

  it('finds a feature by other words', () => {
    expect(ids(featureList(now(), 'on', 'lunch'))).toEqual(['breakClock']);
    expect(ids(featureList(now(), 'on', 'volunteers'))).toEqual(['thanks']);
  });

  it('names the screens that show it, each device once', () => {
    const n = now({ seen: [seen('pit', { id: 'pit-aaaaaaaa', name: 'Lobby TV', shows: 'pit' }), seen('pit', { id: 'pit-aaaaaaaa', name: 'Lobby TV', shows: 'pit' }), seen('display', { shows: 'thanks' })] });
    expect([screensWith(n, 'upNext'), screensWith(n, 'thanks'), screensWith(n, 'teamsNext')]).toEqual([['LOBBY TV'], ['MAIN SCREEN'], []]);
  });
});

describe('ON NOW', () => {
  const main = (more: Partial<ScreenSeen> = {}) => seen('display', { shows: 'thanks', turn: 'thanks', turnFrom: 400, ...more });
  it('is what the main screen says it draws, and the picture follows the same report', () => {
    const n = now({ seen: [main()] });
    expect([onNow(n, screen), followOf(n, null)]).toEqual(['THANK-YOU SLIDES', { turn: 'thanks', from: 400 }]);
    // The order knows of an item, and the screen does not draw it yet.
    expect(onNow({ ...n, live: { ...n.live, item: { id: 'upNext', n: 1, starts: 0, from: 0, until: 9 } } }, { ...screen, kind: 'item' })).toBe('THANK-YOU SLIDES');
    const q = { ...screen, kind: 'loaded', match: { matchKey: 'q1', name: 'Q1', fieldId: '1' } };
    expect([onNow(now({ seen: [main({ shows: 'loaded' })] }), q), onNow(now({ seen: [main({ shows: 'idle' })] }), q)]).toEqual(['Q1', 'EVENT NAME']);
  });
  it('names no page when no screen answers', () => {
    for (const [list, words] of [[[], 'NO SCREEN IS CONNECTED'], [[main({ shows: undefined })], 'THE SCREEN DOES NOT ANSWER'], [[main({ showsAt: -20_000 })], 'THE SCREEN DOES NOT ANSWER']] as const) {
      const n = now({ seen: [...list] });
      expect([onNow(n, screen), followOf(n, null)]).toEqual([words, null]);
      expect(screensWith(n, 'thanks')).toEqual([]);
    }
  });
  it('names each page when the main screens differ', () => {
    expect(onNow(now({ seen: [main(), main({ shows: 'upNext' }), main()] }), screen)).toBe('THANK-YOU SLIDES AND UP NEXT');
  });
});

describe('UNDO', () => {
  const start: CrowdSettings = { ...startingCrowd('offSeason'), screens: [{ id: 'pit-aaaaaaaa', name: 'Lobby TV', group: 'lobby' }] };
  const all: Array<[string, CrowdChange, CrowdSettings?]> = [
    ['SCROLLING RANKINGS OFF', { on: { rankings: false } }],
    ['UP NEXT OFF', { on: { upNext: false } }, {}],
    ['ALL OFF', { allOff: true }],
    ['MINUTES HIDDEN', { minutesLate: false }],
    ['TIMES HIDDEN', { teamTimes: false }],
    ['FAMILIES HIDDEN', { card: { id: 'families', off: true } }],
    ['REFEREES CHANGED', { card: { id: 'referees', title: 'JUDGES' } }],
    ['NEW CARD', { card: { title: 'KITCHEN', line: 'Lunch' } }],
    ['LOBBY TV PIT', { screen: { id: 'pit-aaaaaaaa', name: 'Lobby TV', group: 'pit' } }],
    ['HALL NAMED', { screen: { id: 'pit-bbbbbbbb', name: 'Hall' } }],
  ];
  const plain = (s: CrowdSettings) => ({ on: s.on ?? {}, minutesLate: s.minutesLate !== false, teamTimes: s.teamTimes !== false, screens: s.screens ?? [], cards: s.thanks?.map((c) => `${c.id} ${c.title} ${c.off === true}`) ?? null });
  for (const [words, change, from = start] of all)
    it(`takes back ${words}`, () => {
      const undo = undoOf(from, change)!;
      expect(undo.words).toBe(words);
      const did = changeCrowd(from, change);
      const back = did.ok ? changeCrowd(did.next, undo.change) : did;
      if (!back.ok) throw new Error(back.says);
      const [a, b] = [plain(from), plain(back.next)];
      if (a.cards === null && b.cards) a.cards = ['crew FIELD CREW false', 'referees REFEREES false', 'scorekeepers SCOREKEEPERS false', 'teams ALL TEAMS false', 'families FAMILIES false', 'host OUR HOST false'];
      expect(b).toEqual(a);
    });
});

describe('UNDO of ALL OFF', () => {
  it('brings back only what this press turned off', () => {
    const earlier = changeCrowd({ on: { thanks: true } }, { allOff: true });
    const one = earlier.ok ? changeCrowd(earlier.next, { on: { rankings: true } }) : earlier;
    if (!one.ok) throw new Error(one.says);
    const did = changeCrowd(one.next, { allOff: true });
    const back = did.ok ? changeCrowd(did.next, undoOf(one.next, { allOff: true })!.change) : did;
    if (!back.ok) throw new Error(back.says);
    expect([back.next.on!.rankings, back.next.on!.thanks]).toEqual([true, false]);
  });
});

describe('SHOW NOW', () => {
  const says = (n: CrowdNow, s = screen, anyway = false) => Object.fromEntries(showTiles(n, s, anyway).map((t) => [t.id, `${t.says}${t.open ? '' : ' (shut)'}`]));
  it('says how long each takes, and why not', () => {
    expect(says(now())).toEqual({ upNext: '0:14, FITS', rankings: '0:45, FITS', breakClock: 'NO BREAK IS ON (shut)', thanks: '0:12, FITS', bestOfDay: 'AFTER 6 MATCHES (shut)' });
  });
  it('shuts what is not over before the match takes the screen', () => {
    expect(says(now(), { ...screen, takes: { name: 'Q14', sec: 20 }, long: ['rankings'] }).rankings).toBe('0:45, TOO LONG (shut)');
  });
  it('shuts all under a loaded match, and SHOW ANYWAY opens them; a running match stays shut', () => {
    const loaded = { ...screen, kind: 'loaded', locked: 'LOCKED: Q14 IS LOADED', anyway: true };
    expect([says(now(), loaded).upNext, says(now(), loaded, true).upNext]).toEqual(['0:14, FITS (shut)', '0:14, FITS']);
    expect(says(now(), { ...loaded, kind: 'match', anyway: false }, true).upNext).toBe('0:14, FITS (shut)');
  });
  it('counts the screens that draw the item, and asks to keep one with no length', () => {
    const item = { id: 'breakClock' as const, n: 5, starts: 0, from: 0, until: 200_000 };
    const n = now({ live: { item, match: null, running: null, off: [] }, seen: [seen('display', { shows: 'breakClock', item: 5 }), seen('display', { shows: 'breakClock', item: 4 }), seen('display', { field: '1', item: 5 })] });
    expect(itemOn(n, { ...screen, kind: 'item', item })).toEqual({ on: 1, of: 2 });
    expect([179_000, 181_000, 200_000].map((t) => asksToKeep(n, t))).toEqual([null, 19, null]);
  });
});

it('gives a screen a free name', () => {
  expect([freeName('lobby', []), freeName('lobby', ['lobby screen'])]).toEqual(['Lobby screen', 'Lobby screen 2']);
});

it('is in the menu under Run', () => {
  expect(PAGES.find((p) => p.id === 'crowd')).toMatchObject({ label: 'Crowd', section: 'Run' });
});

it('names on the Matches page what a display says it draws', () => {
  const f = { fieldId: '1', fieldLabel: 'Field 1', record: null, clock: '', next: null, shown: { kind: 'turns', record: null } } as FieldNow;
  const row = (more: Partial<ScreenSeen>, at = f) => screenRows([seen('display', { field: '1', ...more })], [at])[0]!.shows;
  expect(row({})).toBe('Standby');
  expect(row({ shows: 'thanks' })).toBe('Thank-you slides');
  const live = { ...f, shown: { kind: 'match', record: { state: 'running', match: { matchKey: 'q1', level: 'qualification', number: 1, fieldId: '1', scheduledStart: '', sides: [] } } } } as unknown as FieldNow;
  expect(row({ shows: 'thanks' }, live)).toBe('Q1, live score');
});
