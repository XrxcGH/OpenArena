import { describe, expect, it } from 'vitest';
import {
  initialState,
  nextMatch,
  matchPace,
  paceWords,
  readinessHeadline,
  readinessItems,
  type MatchRecord,
  type MatchState,
  type OpenArenaState,
  type ReadinessInput,
  type ReadyItem,
} from '../src/index.js';

const happy = (over: Partial<ReadinessInput> = {}): ReadinessInput => ({
  teams: 12,
  qualMatches: 24,
  published: true,
  lan: { listening: ['192.168.1.20'], pending: [], problem: null },
  defaultCode: false,
  scorers: [
    { label: 'Red', here: true },
    { label: 'Blue', here: true },
  ],
  screens: [{ kind: 'display', station: null }],
  backup: { label: 'USB drive', sameDrive: false, lastOk: true },
  robot: { offered: true, setting: 'off' },
  ...over,
});

const item = (items: ReadyItem[], id: string) => items.find((x) => x.id === id)!;
const noDashes = (items: ReadyItem[]) => {
  for (const x of items) expect(`${x.label} ${x.says} ${readinessHeadline(items)}`).not.toMatch(/[\u2014\u2013]/);
};

describe('readinessItems', () => {
  it('a happy input is all ok and ready', () => {
    const items = readinessItems(happy());
    expect(items.map((x) => x.tone)).toEqual(items.map(() => 'ok'));
    expect(readinessHeadline(items)).toBe('Ready for the first match.');
    expect(item(items, 'teams').says).toBe('12 teams.');
    expect(item(items, 'schedule').says).toBe('Published: 24 qualification matches.');
    expect(item(items, 'network').says).toBe('Serving 192.168.1.20.');
    noDashes(items);
  });

  it('warns about wrong codes from 30 on, and not at 29', () => {
    expect(readinessItems(happy({ wrongCodes: { count: 29, addresses: 3 } })).map((x) => x.id)).not.toContain('wrongCodes');
    const items = readinessItems(happy({ wrongCodes: { count: 30, addresses: 1 } }));
    expect(item(items, 'wrongCodes')).toMatchObject({ tone: 'warn', page: 'roles', says: '30 wrong codes in the last 10 minutes, from 1 address. Someone may be guessing. Use a longer code.' });
    const strong = item(readinessItems(happy({ wrongCodes: { count: 30, addresses: 1, strong: true } })), 'wrongCodes');
    expect(strong.says).toMatch(/Someone may be guessing\. Check who is on this network\.$/);
    noDashes(items);
  });

  it('counts warnings in the headline', () => {
    const items = readinessItems(happy({ teams: 0, qualMatches: 0, published: false, lan: { listening: [], pending: [], problem: null } }));
    expect(items.filter((x) => x.tone === 'warn').map((x) => x.id)).toEqual(['teams', 'schedule', 'network']);
    expect(readinessHeadline(items)).toBe('3 things to check before the first match.');
    expect(readinessHeadline(items, true)).toBe('3 things to check.');
    expect(readinessHeadline([], true)).toBe('Nothing to check.');
    expect(readinessHeadline(readinessItems(happy({ teams: 0 })))).toBe('1 thing to check before the first match.');
    expect(item(readinessItems(happy({ teams: 1 })), 'teams').says).toBe('1 team.');
    noDashes(items);
  });

  it('asks for no network and no backup in a simulation, which can have neither', () => {
    const items = readinessItems(happy({ simulation: true, lan: { listening: [], pending: [], problem: null }, backup: null }));
    expect(item(items, 'network')).toMatchObject({ tone: 'ok', says: 'This computer only. A simulation never opens a network.' });
    expect(item(items, 'backup')).toMatchObject({ tone: 'note', says: 'None. A simulation is deleted when it ends.' });
    expect(readinessHeadline(items)).toBe('Ready for the first match.');
    noDashes(items);
  });

  it('warns about the default admin code while a network is served, and only notes it on this computer alone', () => {
    expect(item(readinessItems(happy()), 'adminCode')).toBeUndefined();
    const items = readinessItems(happy({ defaultCode: true }));
    expect(item(items, 'adminCode')).toEqual({
      id: 'adminCode',
      label: 'Admin code',
      page: 'roles',
      tone: 'warn',
      says: 'The admin code is still 2027, which is public, so anyone on this network can sign in and change scores. To change it, press Change code on the Roles and access page.',
    });
    expect(readinessHeadline(items)).toBe('1 thing to check before the first match.');
    // In setup, before the saved network is served.
    expect(item(readinessItems(happy({ defaultCode: true, lan: { listening: [], pending: ['192.168.1.20'], problem: null } })), 'adminCode').tone).toBe('warn');
    const alone = item(readinessItems(happy({ defaultCode: true, lan: { listening: [], pending: [], problem: null } })), 'adminCode');
    expect(alone.tone).toBe('note');
    expect(alone.says).toMatch(/Still the default, 2027/);
  });

  it('sends a crew to the Crew page for its tablets', () => {
    expect(item(readinessItems(happy({ crew: true })), 'scorers').page).toBe('crew');
    expect(item(readinessItems(happy()), 'scorers').page).toBe('join');
  });

  it('names scorer stations here and missing', () => {
    const some = item(readinessItems(happy({ scorers: [{ label: 'Red', here: true }, { label: 'Blue', here: false }, { label: 'Field', here: false }] })), 'scorers');
    expect(some).toMatchObject({ tone: 'warn', says: 'Red here. Waiting for Blue and Field.' });
    const all = item(readinessItems(happy({ scorers: [{ label: 'Red', here: true }, { label: 'Blue', here: true }, { label: 'Field', here: true }] })), 'scorers');
    expect(all).toMatchObject({ tone: 'ok', says: 'Red, Blue, and Field here.' });
    const none = item(readinessItems(happy({ scorers: [{ label: 'Red', here: false }, { label: 'Blue', here: false }] })), 'scorers');
    expect(none).toMatchObject({ tone: 'warn', says: 'None here yet. Waiting for Red and Blue.' });
    expect(item(readinessItems(happy({ scorers: [] })), 'scorers')).toMatchObject({ tone: 'wait', says: 'This event has no season, so there are no scorer stations. Make a new event, and choose the season in its setup.' });
  });

  it('null live parts wait and do not count', () => {
    const items = readinessItems(happy({ scorers: null, screens: null, backup: null }));
    expect(item(items, 'scorers')).toMatchObject({ tone: 'wait', says: 'Checked once OpenArena serves the network.' });
    expect(item(items, 'screens')).toMatchObject({ tone: 'wait', says: 'Checked once OpenArena serves the network.' });
    expect(item(items, 'backup').tone).toBe('wait');
    expect(readinessHeadline(items)).toBe('Ready for the first match.');
  });

  it('counts screens in words', () => {
    const s = item(
      readinessItems(
        happy({
          screens: [
            { kind: 'display', station: null },
            { kind: 'timer', station: 'red1' },
            { kind: 'timer', station: 'blue1' },
            { kind: 'ref', station: null },
          ],
        }),
      ),
      'screens',
    );
    expect(s).toMatchObject({ tone: 'ok', says: 'Audience display and 2 field timers. Head referee panel open.' });
    expect(item(readinessItems(happy({ screens: [{ kind: 'front', station: null }] })), 'screens')).toMatchObject({ tone: 'warn', says: 'No screen is open yet. Open the audience display from Join codes.' });
  });

  it("says whether a timer's sound is on, and never counts it as something to check", () => {
    const s = (...sound: Array<boolean | undefined>) => {
      const items = readinessItems(happy({ screens: sound.map((x) => ({ kind: 'timer' as const, station: null, ...(x === undefined ? {} : { sound: x }) })) }));
      expect(readinessHeadline(items)).toBe('Ready for the first match.');
      noDashes(items);
      return item(items, 'screens');
    };
    expect(s(true)).toMatchObject({ tone: 'ok', says: 'Field timer. Timer sound is on.' });
    expect(s(false)).toMatchObject({ tone: 'ok', says: 'Field timer. Timer sound is off. Tap the sound button on the timer.' });
    expect(s(true, false)).toMatchObject({ tone: 'ok', says: '2 field timers. Sound is on at 1 of 2 timers.' });
    // An older page says nothing about sound, so neither does the list.
    expect(s(undefined)).toMatchObject({ tone: 'ok', says: 'Field timer.' });
  });

  it('backup failures and the same drive', () => {
    expect(item(readinessItems(happy({ backup: { label: 'USB drive', sameDrive: false, lastOk: false } })), 'backup').tone).toBe('err');
    const same = item(readinessItems(happy({ backup: { label: 'This computer', sameDrive: true, lastOk: null } })), 'backup');
    expect(same.tone).toBe('warn');
    expect(same.says).toMatch(/^On, but only on this computer\. Choose a USB drive/);
    // The default folder says so on its own, whichever drive the events are on.
    expect(item(readinessItems(happy({ backup: { label: 'This computer', isDefault: true, sameDrive: false, lastOk: true } })), 'backup').says).toBe(same.says);
    expect(item(readinessItems(happy()), 'backup')).toMatchObject({ tone: 'ok', says: 'On, to USB drive.' });
  });

  it('FRC never gets a robot row', () => {
    const items = readinessItems(happy({ robot: { offered: false, setting: 'off' } }));
    expect(items.some((x) => x.id === 'robot')).toBe(false);
    for (const x of items) expect(`${x.label} ${x.says}`.toLowerCase()).not.toContain('robot');
    expect(item(readinessItems(happy({ robot: { offered: true, setting: 'test' } })), 'robot').tone).toBe('warn');
    expect(item(readinessItems(happy({ robot: { offered: true, setting: 'on' } })), 'robot').tone).toBe('warn');
  });

  it('network problem and pending', () => {
    expect(item(readinessItems(happy({ lan: { listening: [], pending: [], problem: 'Port 8720 is in use.' } })), 'network')).toMatchObject({ tone: 'err', says: 'Port 8720 is in use.' });
    expect(item(readinessItems(happy({ lan: { listening: [], pending: ['10.0.0.2'], problem: null } })), 'network')).toMatchObject({ tone: 'wait', says: 'Serves 10.0.0.2 after Finish.' });
    expect(item(readinessItems(happy({ lan: { listening: [], pending: [], problem: null } })), 'network').tone).toBe('warn');
  });
});

describe('paceWords', () => {
  const at = '2027-02-06T09:00:00.000-08:00';
  const t = Date.parse(at);
  it('reads on time or behind', () => {
    expect(paceWords(at, t + 60_000)).toBe('On time');
    expect(paceWords(at, t + 6 * 60_000)).toBe('6 min behind');
    expect(paceWords(at, t + 65 * 60_000)).toBe('1 h 5 min behind');
    expect(paceWords(at, t - 10 * 60_000)).toBe('On time');
  });

  it('says nothing about a playoff match OpenArena timed itself', () => {
    const match = (level: string) => ({ level, scheduledStart: at }) as MatchRecord['match'];
    expect(['playoff', 'final'].map((l) => matchPace(match(l), 'allInOne', t + 6 * 60_000))).toEqual([null, null]);
    expect(matchPace(match('qualification'), 'allInOne', t + 6 * 60_000)).toBe('6 min behind');
    // A linked field system's playoff times were set by someone.
    expect(matchPace(match('playoff'), 'linked', t + 6 * 60_000)).toBe('6 min behind');
  });
});

describe('nextMatch', () => {
  const rec = (key: string, level: string, number: number, state: MatchState): MatchRecord => ({
    match: { matchKey: key, level: level as 'qualification', number, fieldId: 'field1', scheduledStart: '2027-02-06T09:00:00.000-08:00', sides: [] },
    state,
    isReplay: false,
    period: null,
    startedAt: null,
  });
  it('skips practice, played, and on-field matches', () => {
    const s: OpenArenaState = initialState();
    const recs = [rec('pr1', 'practice', 1, 'scheduled'), rec('qm1', 'qualification', 1, 'posted'), rec('qm2', 'qualification', 2, 'loaded'), rec('qm3', 'qualification', 3, 'replayPending'), rec('qm4', 'qualification', 4, 'scheduled')];
    for (const r of recs) s.matches.byKey[r.match.matchKey] = r;
    s.matches.order = recs.map((r) => r.match.matchKey);
    s.matches.onField = { field1: 'qm2' };
    expect(nextMatch(s)?.match.matchKey).toBe('qm3');
    // Set for a replay, it is still on the field.
    s.matches.onField = { field1: 'qm3' };
    expect(nextMatch(s)?.match.matchKey).toBe('qm3');
    s.matches.byKey.qm3!.state = 'posted';
    expect(nextMatch(s)?.match.matchKey).toBe('qm4');
    s.matches.byKey.qm4!.state = 'loaded';
    s.matches.onField = { field1: 'qm4' };
    expect(nextMatch(s)).toBeNull();
  });
});
