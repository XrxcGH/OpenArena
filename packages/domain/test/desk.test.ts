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
    const robotOn = initialState();
    robotOn.robot.setting = { ...robotOn.robot.setting, value: 'test' };
    expect(modeSwitchRefusal(robotOn, event, 'linked', 'ftclive', 'A good reason')).toMatch(/Turn it off on the Robot page first/);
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
  const read = (csv: string, max?: number) => parseTeamsCsv(csv, 'ftc', FTC.pattern, FTC.rule, max);
  it('reads a quoted name with a comma, a line break, or a space before the quote', () => {
    expect(read('number,displayName\r\n99901, "Smith, Jones and Co"\r\n99902,"Two\nlines"\r\n99903,5" Wheels').teams.map((t) => t.displayName)).toEqual(['Smith, Jones and Co', 'Two lines', '5" Wheels']);
  });
  it('refuses a comma in a name without quotes, and a quote that never closes, by line', () => {
    const r = read('number,displayName\n"99901","A\nB"\n99902,Smith, Jones and Co');
    expect(r.problems).toEqual(['Line 4 has more values than columns: "99902", "Smith", "Jones and Co". Put a name with a comma in quotes, such as "Smith, Jones and Co".']);
    expect(read('number,displayName\n99901,"Smith\n99902,B').problems).toEqual(['Line 2 opens a quote (") that never closes. Close it, then import again.']);
  });
  it('says it when a comma in a name may have moved into a spare column, and never cuts the name', () => {
    const head = 'number,displayName,shortName,city,notes';
    for (const line of ['99901,Smith, Jones and Co', '99901,Smith,Jones and Co', '99901,Smith, Jones and Co,,', '99901,Smith,Jones and Co,,,,']) {
      const r = read(`${head}\n${line}\n99902,Gears,Gears,Denver,`);
      expect(r.problems, line).toHaveLength(1);
      expect(r.problems[0], line).toMatch(/^Line 2 may have a comma inside a name: "99901", "Smith", "Jones and Co"/);
      expect(r.teams.map((t) => t.number), line).toEqual(['99902']);
    }
    // Nothing behind the name, all the commas, one space after each of them, or quotes: these are sure.
    for (const line of ['99901,Gears', '99901,Gears,,,', '99901,Gears,,Denver,', '99901, Gears, G, Denver,', '99901, "Smith, Jones and Co", Smith, Denver,']) expect(read(`${head}\n${line}`).problems, line).toEqual([]);
    expect(read('number;displayName;city\n99901;Smith; Jones').problems).toEqual([]);
    // A program that leaves the last empty columns out does so in most lines. One value more is a cut name again.
    const short = `${head}\n99902,Gears,G,Denver\n99903,Bolts,B,Austin\n99904,Cogs,C,Salem`;
    expect(read(short)).toMatchObject({ problems: [], teams: [{ city: 'Denver' }, { city: 'Austin' }, { city: 'Salem' }] });
    expect(read(`${short}\n99901,Smith,Jones and Co`).problems).toHaveLength(1);
  });
  it('reads semicolons, tabs, and column names in any letters', () => {
    for (const csv of ['number;displayName\n99901;A, B', 'Number\tDisplay Name\n99901\tA, B', 'sep=;\nNUMBER;displayname\n99901;"A, B"']) expect(read(csv)).toMatchObject({ problems: [], teams: [{ number: '99901', displayName: 'A, B' }], columns: ['number', 'displayName'] });
  });
  it('skips the empty rows and columns a spreadsheet leaves', () => {
    const r = read('number,displayName,\n99901,A,\n,,\n , ,\n99902,B,,,\n,,\n');
    expect(r.problems).toEqual([]);
    expect(r.teams.map((t) => t.number)).toEqual(['99901', '99902']);
    expect(read('number,\n99901,A').problems[0]).toBe('Column 2 has values and no name. Name it, or leave it out.');
  });
  it('refuses a column named twice, a file with no teams, and one that does not name its columns', () => {
    expect(read('number,displayName,Displayname\n99901,A,B').problems).toEqual(['The first line names the same column twice: "displayName", "Displayname". Leave one out.']);
    expect(read('number,displayName\n,\n').problems).toEqual(['The file names the columns and has no teams, so nothing was imported.']);
    expect(read('99901,Alpha').problems[0]).toMatch(/^The first line must name the columns, for example/);
  });
  it('holds a team number to the highest one of the program, except for teams that are on the list already', () => {
    expect(read('number\n99901', 25599).problems[0]).toContain('above the highest number this program allows (25599)');
    expect(parseTeamsCsv('number\n99901', 'frc', FTC.pattern, FTC.rule, 25599, ['99901']).problems).toEqual([]);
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
    expect(parseTeamsCsv('Number,Team name,\n99901,Gears,x', 'ftc', FTC.pattern, FTC.rule).problems[0]).toBe('Column 3 has values and no name. Name it, or leave it out.');
  });
  it('refuses unknown columns by name, before reading any row', () => {
    const r = parseTeamsCsv('number,studentName\n99901,x', 'ftc', FTC.pattern, FTC.rule);
    expect(r.teams).toEqual([]);
    expect(r.problems[0]).toMatch(/"studentName"/);
  });
});
