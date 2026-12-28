/** What the CROWD page says and counts. */
import { describe, expect, it } from 'vitest';
import { changeCrowd, startingCrowd, type CrowdChange, type CrowdNow, type CrowdScreenNow, type CrowdSettings, type ScreenSeen } from '@openarena/domain';
import { asksToKeep, featureList, itemOn, onNow, screensWith, showTiles, undoOf } from '../src/pages/crowd/words.js';
import { freeName } from '../src/pages/crowd/FeatureSettings.js';
import { PAGES } from '../src/pages/index.js';
import { screenRows, type FieldNow } from '../src/pages/allinone/console.js';

const screen: CrowdScreenNow = { fieldId: null, kind: 'turns', base: false, match: null, locked: null, anyway: false, takes: null, freeSec: null };
const seen = (kind: 'display' | 'pit', more: Partial<ScreenSeen> = {}): ScreenSeen => ({ kind, station: null, field: null, address: '', since: '', ...more });
const now = (more: Partial<CrowdNow> = {}): CrowdNow => ({
  now: 0, seq: 1, emergency: false, linked: false, hold: false, live: { item: null, match: null, running: null, off: [] }, settings: startingCrowd('offSeason'), fields: [{ fieldId: '1', label: 'Field 1' }], break: null,
  ready: { upNext: { sec: 14, why: null }, rankings: { sec: 45, why: null }, breakClock: { sec: null, why: 'NO BREAK IS ON' }, thanks: { sec: 12, why: null } }, running: [], loaded: [], screens: [screen], seen: [], ...more,
});
const ids = (list: Array<{ id: string }>) => list.map((f) => f.id);

describe('the list', () => {
  it('counts by group, by what is on, and by what is not as before', () => {
    expect(ids(featureList(now(), 'messages'))).toEqual(['thanks']);
    expect(ids(featureList(now({ settings: {} }), 'on'))).toEqual(['upNext', 'rankings', 'breakClock']);
    expect(ids(featureList(now(), 'changed'))).toEqual(['teamsNext', 'thanks']);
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

describe('SHOW NOW', () => {
  const says = (n: CrowdNow, s = screen, anyway = false) => Object.fromEntries(showTiles(n, s, anyway).map((t) => [t.id, `${t.says}${t.open ? '' : ' (shut)'}`]));
  it('says how long each takes, and why not', () => {
    expect(says(now())).toEqual({ upNext: '0:14, FITS', rankings: '0:45, FITS', breakClock: 'NO BREAK IS ON (shut)', thanks: '0:12, FITS' });
  });
  it('shuts what is not over before the match takes the screen', () => {
    expect(says(now(), { ...screen, takes: { name: 'Q14', sec: 20 } }).rankings).toBe('0:45, TOO LONG (shut)');
  });
  it('shuts all under a loaded match, and SHOW ANYWAY opens them; a running match stays shut', () => {
    const loaded = { ...screen, kind: 'loaded', locked: 'LOCKED: Q14 IS LOADED', anyway: true };
    expect([says(now(), loaded).upNext, says(now(), loaded, true).upNext]).toEqual(['0:14, FITS (shut)', '0:14, FITS']);
    expect(says(now(), { ...loaded, kind: 'match', anyway: false }, true).upNext).toBe('0:14, FITS (shut)');
  });
  it('counts the screens that draw the item, and asks to keep one with no length', () => {
    const item = { id: 'breakClock' as const, n: 5, from: 0, until: 200_000 };
    const n = now({ live: { item, match: null, running: null, off: [] }, seen: [seen('display', { item: 5 }), seen('display', { item: 4 }), seen('display', { field: '1', item: 5 })] });
    expect(itemOn(n, { ...screen, kind: 'item' })).toEqual({ on: 1, of: 2 });
    expect([179_000, 181_000, 200_000].map((t) => asksToKeep(n, t))).toEqual([null, 19, null]);
    expect(onNow(n, { ...screen, kind: 'item' })).toBe('BREAK COUNTDOWN');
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
