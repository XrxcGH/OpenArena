import { describe, expect, it } from 'vitest';
import {
  emptyTeam,
  initialState,
  looksLikeFieldNetwork,
  modeSwitchRefusal,
  modeBadge,
  networkProblems,
  parseTeamsCsv,
  suggestEventKey,
  teamsToCsv,
  toCsv,
  wizardMissing,
  blankEvent,
  type OpenArenaState,
} from '../src/index.js';

const FTC = { pattern: '[1-9][0-9]{0,4}', rule: 'An FTC team number is 1 to 5 digits with no leading zero.' };

describe('wizard', () => {
  it('cannot finish without a mode', () => {
    const e = { ...blankEvent(), name: 'A', eventKey: 'a1', shortName: 'A', startDate: '2027-01-16', endDate: '2027-01-16', timeZone: 'UTC', programId: 'ftc', seasonPackId: 'p' };
    expect(wizardMissing(e, true)).toContain('Choose the field system mode: linked or all-in-one.');
    expect(wizardMissing({ ...e, fieldSystemMode: 'allInOne' }, true)).toEqual([]);
    expect(wizardMissing({ ...e, fieldSystemMode: 'linked' }, true)).toContain('Choose which field system runs the matches.');
    expect(wizardMissing({ ...e, fieldSystemMode: 'allInOne' }, false)).toContain('Set the admin code.');
  });

  it('suggests event keys', () => {
    expect(suggestEventKey('Shop Scrimmage #1!')).toBe('shop-scrimmage-1');
  });
});

describe('mode switch', () => {
  const event = { official: false, fieldSystemMode: 'allInOne' as const };
  it('is refused for all-in-one at an official event', () => {
    expect(modeSwitchRefusal(initialState(), { official: true, fieldSystemMode: 'linked' }, 'allInOne', null, 'reason')).toMatch(/off at official events/);
  });
  it('is refused while a match is in progress, naming it', () => {
    const s: OpenArenaState = initialState();
    s.matches.order = ['Q3'];
    s.matches.byKey.Q3 = { match: { matchKey: 'Q3', level: 'qualification', number: 3, fieldId: 'f', scheduledStart: '', sides: [] }, state: 'underReview', isReplay: false, period: null, startedAt: null };
    expect(modeSwitchRefusal(s, event, 'linked', 'ftclive', 'A good reason')).toMatch(/match Q3/);
  });
  it('needs a reason and a field system for linked', () => {
    expect(modeSwitchRefusal(initialState(), event, 'linked', null, 'A good reason')).toMatch(/which field system/);
    expect(modeSwitchRefusal(initialState(), event, 'linked', 'ftclive', '')).toMatch(/reason/);
    expect(modeSwitchRefusal(initialState(), event, 'linked', 'ftclive', 'Field system arrived')).toBeNull();
  });
  it('has the exact badge words', () => {
    expect(modeBadge('allInOne')).toBe('All-in-one: OpenArena scores this event');
    expect(modeBadge('linked', 'FTC Live')).toBe('Linked: FTC Live runs the field');
  });
});

describe('network', () => {
  it('treats FRC and FTC robot ranges as field networks', () => {
    expect(looksLikeFieldNetwork('192.168.43.20')).toBe(true);
    expect(looksLikeFieldNetwork('10.0.100.5')).toBe(true);
    expect(looksLikeFieldNetwork('192.168.1.20')).toBe(false);
  });
  it('needs an acknowledgement for a field network and refuses team-facing for now', () => {
    const avail = ['192.168.43.20', '192.168.1.20'];
    expect(networkProblems([{ address: '192.168.43.20', category: 'production' }], avail, 8720, false).join(' ')).toMatch(/field or robot network/);
    expect(networkProblems([{ address: '192.168.43.20', category: 'field' }], avail, 8720, true)).toEqual([]);
    expect(networkProblems([{ address: '192.168.1.20', category: 'teamFacing' }], avail, 8720, true).join(' ')).toMatch(/later beta/);
    expect(networkProblems([], avail, 4455, false).join(' ')).toMatch(/belongs to a system/);
  });
});

describe('team CSV', () => {
  it('round-trips quoted fields', () => {
    const r = parseTeamsCsv('number,displayName\n99901,"Gears, ""Inc."""', 'ftc', FTC.pattern, FTC.rule);
    expect(r.problems).toEqual([]);
    expect(r.teams[0]!.displayName).toBe('Gears, "Inc."');
    const again = parseTeamsCsv(teamsToCsv(r.teams), 'ftc', FTC.pattern, FTC.rule);
    expect(again.teams[0]!.displayName).toBe('Gears, "Inc."');
  });
  it('guards names a spreadsheet would run, in both exports, and imports both back unchanged', () => {
    const names = ['+1 Robotics', '=Equal', '@Home', '-dash', "'Tis", '-5'];
    const teams = names.map((displayName, i) => ({ ...emptyTeam(String(99901 + i), 'ftc'), displayName }));
    const own = teamsToCsv(teams);
    expect(own).toContain("99901,'+1 Robotics");
    expect(own).toContain('99906,-5');
    const reports = toCsv([['number', 'displayName'], ...teams.map((t) => [t.number, t.displayName])]);
    for (const csv of [own, reports]) expect(parseTeamsCsv(csv, 'ftc', FTC.pattern, FTC.rule).teams.map((t) => t.displayName)).toEqual(names);
  });
  it('reads the names people see on the page as the columns', () => {
    const r = parseTeamsCsv('Number,Team name,Say it as,Pit\n99901,Gears,Geers,A1', 'ftc', FTC.pattern, FTC.rule);
    expect(r.problems).toEqual([]);
    expect(r.teams[0]).toMatchObject({ number: '99901', displayName: 'Gears', pronunciation: 'Geers', pitLocation: 'A1' });
    const twice = parseTeamsCsv('number,Team name,displayName\n99901,a,b', 'ftc', FTC.pattern, FTC.rule);
    expect(twice.teams).toEqual([]);
    expect(twice.problems[0]).toMatch(/same column twice/);
  });
  it('reads rows copied from a spreadsheet, and columns with nothing in their head', () => {
    const r = parseTeamsCsv('Number\tTeam name\n99901\tGears, Inc.', 'ftc', FTC.pattern, FTC.rule);
    expect(r.problems).toEqual([]);
    expect(r.teams[0]).toMatchObject({ number: '99901', displayName: 'Gears, Inc.' });
    const empty = parseTeamsCsv('Number,Team name,,\n99901,Gears,,', 'ftc', FTC.pattern, FTC.rule);
    expect(empty.problems).toEqual([]);
    expect(empty.teams[0]).toMatchObject({ number: '99901', displayName: 'Gears' });
    // A value under such a head would be lost without a word.
    expect(parseTeamsCsv('Number,Team name,\n99901,Gears,x', 'ftc', FTC.pattern, FTC.rule).problems[0]).toMatch(/more values than named columns/);
  });
  it('refuses unknown columns by name, before reading any row', () => {
    const r = parseTeamsCsv('number,studentName\n99901,x', 'ftc', FTC.pattern, FTC.rule);
    expect(r.teams).toEqual([]);
    expect(r.problems[0]).toMatch(/"studentName"/);
  });
});
