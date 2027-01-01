// The match console's pure parts (start gate, review heading, tablet lines, values, mini rail, breakdown, screens)
// and the End early confirm. Fictional teams only.
import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { emptyBreakdown, initialState, type DeskInfo, type MatchRecord, type MatchResult, type ScreenSeen } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import {
  breakdownRows,
  commitWords,
  committedLine,
  foulsLine,
  idleWords,
  lostWords,
  openDialogs,
  refereeRows,
  consoleClock,
  endEarlyWords,
  miniRail,
  projectorThen,
  reviewHeading,
  screenRows,
  shownOn,
  sideTeams,
  startWhy,
  stationTeams,
  stationValues,
  tabletLine,
  upcomingStart,
  winnerLine,
  type FieldNow,
} from '../src/pages/allinone/console.js';
// @ts-expect-error The screens' model is plain JavaScript; the test holds the desk's Up next time equal to it.
import { upcomingWithTimes } from '../../../surfaces/shared/model.js';
// @ts-expect-error As above.
import { publicTimes } from '../../../surfaces/shared/next-rows.js';
import { CommitDialog, LostDialog } from '../src/pages/allinone/CommitSheet.js';
import { EndEarlyDialog } from '../src/pages/allinone/EndEarly.js';
import { OfficialSignIn } from '../src/pages/allinone/OfficialAccess.js';
import { sideLabel } from '../src/pages/allinone/parts.js';

const pack = JSON.parse(readFileSync(new URL('../../../packages/schemas/data/packs/demo-fictional-ftc.json', import.meta.url), 'utf8')) as SeasonPack;
const sides = [
  { id: 'red', teams: ['99901', '99902'] },
  { id: 'blue', teams: ['99903', '99904'] },
];
const match = { matchKey: 'qm14', level: 'qualification' as const, number: 14, fieldId: '1', scheduledStart: '2027-02-06T10:42:00.000-08:00', sides };
const START = Date.parse('2027-02-06T10:40:00.000-08:00');

describe('the start gate', () => {
  it('tells a tablet that never signed in to sign in, and a quiet one to wake up', () => {
    const start = { missing: [{ stationId: 'red', label: 'Red scorer' }, { stationId: 'blue', label: 'Blue scorer' }], blockers: [] };
    const tablets = [
      { stationId: 'red', label: 'Red scorer', lastSeenMsAgo: null },
      { stationId: 'blue', label: 'Blue scorer', lastSeenMsAgo: 14_200 },
    ];
    expect(startWhy(start, tablets)).toEqual(['Start waits for these tablets to sign in: Red scorer.', 'Start waits for these tablets to wake up: Blue scorer (last seen 14 s ago).']);
  });

  it('keeps other blockers first, and says sign in when presence is unknown', () => {
    expect(startWhy({ missing: [{ stationId: 'field', label: 'Field scorer' }], blockers: ['Confirm the next match first.'] })).toEqual([
      'Confirm the next match first.',
      'Start waits for these tablets to sign in: Field scorer.',
    ]);
    expect(startWhy({ missing: [], blockers: [] }, [])).toEqual([]);
    expect(startWhy(null)).toEqual([]);
  });
});

describe('each tablet in words', () => {
  it('says here, not signed in, or asleep with when it was last seen', () => {
    expect(tabletLine({ stationId: 'red', label: 'Red scorer', lastSeenMsAgo: 1000, here: true })).toEqual({ tone: 'ok', text: 'Here' });
    expect(tabletLine({ stationId: 'red', label: 'Red scorer', lastSeenMsAgo: null, here: false })).toEqual({ tone: 'off', text: 'Not signed in' });
    expect(tabletLine({ stationId: 'blue', label: 'Blue scorer', lastSeenMsAgo: 1_682_000, here: false }).text).toBe('Screen asleep? Last seen 28 min ago');
    expect(tabletLine({ stationId: 'blue', label: 'Blue scorer', lastSeenMsAgo: 14_000, here: false })).toEqual({ tone: 'warn', text: 'Screen asleep? Last seen 14 s ago' });
  });

  it('adds what the tablet holds and whether another tablet waits', () => {
    expect(tabletLine({ stationId: 'red', label: 'Red scorer', lastSeenMsAgo: 1000, here: true, held: 2, contested: true }).text).toBe('Here, 2 entries not sent, another tablet is waiting');
  });
});

describe('the heading while a match waits for its result', () => {
  it('counts the stations that sent final', () => {
    expect(reviewHeading({ sentFinal: ['red', 'blue'], stations: 4 })).toBe('2 of 4 stations sent final');
    expect(reviewHeading({ sentFinal: [], stations: 3 })).toBe('0 of 3 stations sent final');
  });

  it('says the head referee may commit once every station is in, a lost one included', () => {
    expect(reviewHeading({ sentFinal: ['red', 'blue', 'field'], stations: 3 })).toBe('Ready for the head referee to commit');
    expect(reviewHeading({ sentFinal: ['red', 'blue'], stations: 3, lost: ['field'] })).toBe('Ready for the head referee to commit');
    expect(reviewHeading({ sentFinal: ['red', 'blue', 'field'], stations: 3, blockers: ['Settle 1 difference.'] })).toBe('Ready for the head referee');
    expect(reviewHeading({ sentFinal: [], stations: 0 })).toBe('Ready for the head referee to commit');
  });

  it('says who is next at an event with a crew: the head referee sends, the desk posts', () => {
    expect(reviewHeading({ sentFinal: ['red'], stations: 2, crew: 'open' })).toBe('1 of 2 stations sent final');
    expect(reviewHeading({ sentFinal: ['red', 'blue'], stations: 2, crew: 'open' })).toBe('Ready for the head referee to send');
    expect(reviewHeading({ sentFinal: ['red', 'blue'], stations: 2, crew: 'submitted' })).toBe('Ready for the desk to post');
  });

  it('never says waiting for scorers', () => {
    for (const h of [reviewHeading({ sentFinal: [], stations: 2 }), reviewHeading({ sentFinal: ['a', 'b'], stations: 2 })]) expect(h).not.toMatch(/waiting for scorers/i);
  });
});

describe('End early asks first', () => {
  it('names the match and says what happens', () => {
    expect(endEarlyWords('Qualification 14')).toEqual({ title: 'End Qualification 14 now?', body: 'The clock stops and scorers score what was played. Tell the drive teams to stop their robots.' });
  });

  it('offers Go back and End match, and Go back comes first', () => {
    const html = renderToString(<EndEarlyDialog name="Qualification 14" busy={false} onClose={() => {}} onEnd={() => {}} />);
    expect(html).toContain('End Qualification 14 now?');
    expect(html.indexOf('Go back')).toBeGreaterThan(-1);
    expect(html.indexOf('Go back')).toBeLessThan(html.indexOf('End match'));
    expect(html).toContain('role="dialog"');
  });

  it('is on both the scheduled and the practice console, and Stop the match still never asks', () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
    for (const f of ['../src/pages/Matches.tsx', '../src/pages/allinone/Practice.tsx']) {
      const src = read(f);
      expect(src, f).toContain('<EndEarlyButton');
      expect(src, f).not.toMatch(/onClick=\{\(\) => void (act\.run|run)\('\/api\/match\/end'/);
    }
    expect(read('../src/pages/allinone/Practice.tsx')).toMatch(/className="btn stop" onClick=\{stop\}/);
  });
});

describe('the Official sign-in box', () => {
  it('says what the code is for, as its label and its accessible name', () => {
    const value: DeskContextValue = { desk: { roles: [{ role: 'official', label: 'Official', sessions: 0 }] } as unknown as DeskInfo, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
    const html = renderToString(
      <DeskContext.Provider value={value}>
        <OfficialSignIn verb="abort" onSignedIn={() => {}} />
      </DeskContext.Provider>,
    );
    expect(html).toContain('<span>Admin code (needed to decide a stopped match or correct a score)</span>');
    expect(html).toContain('aria-label="Admin code (needed to decide a stopped match or correct a score)"');
  });
});

describe('a station row', () => {
  it('counts the values a station sent, a zero included, of the values it scores', () => {
    const red = { stationId: 'red', side: 'red', fields: [] };
    const none = stationValues(pack, red, sides, null);
    expect(none.entered).toBe(0);
    expect(none.total).toBeGreaterThan(0);
    const flat = { 's.red.autoGears': 3, 's.red.teleopGears': 0 };
    expect(stationValues(pack, red, sides, { flat }).entered).toBe(2);
  });

  it('names the teams a station scores, or Field', () => {
    expect(stationTeams({ side: 'red' }, sides)).toBe('99901 99902');
    expect(stationTeams({ side: 'field' }, sides)).toBe('Field');
  });

  it('says No-show beside a team that did not come', () => {
    const red = { id: 'red', teams: ['99901', '99902'], noShows: [{ team: '99902', counts: 'zero' as const }] };
    expect(sideTeams(red)).toEqual(['99901', '99902 (no-show)']);
    expect(stationTeams({ side: 'red' }, [red])).toBe('99901 99902 (no-show)');
  });
});

describe('marking a station lost at the desk', () => {
  it('names the station, and warns when it is connected or has values', () => {
    expect(lostWords('Red scorer', { here: true, sent: { entered: 1, total: 6, untouched: ['a', 'b', 'c', 'd', 'e'], refereeSet: 0, refereeChanged: 0 } })).toEqual({
      title: 'Mark Red scorer lost?',
      warn: ['Red scorer is connected now. Ask the scorer to send final first.', 'What it sent, 1 of 6 values, stays in the score. The rest count as zero.'],
      yes: 'Mark Red scorer lost',
    });
    expect(lostWords('Field scorer', { here: false, sent: null }).warn).toEqual(['It sent nothing. The head referee then sets its values, or scores them as zero.']);
  });

  it('never marks more than one station with one press', () => {
    const src = readFileSync(new URL('../src/pages/Matches.tsx', import.meta.url), 'utf8');
    expect(src.match(/\/api\/review\/lost/g)).toHaveLength(1);
    expect(src).not.toMatch(/for \(const stationId of/);
    const html = renderToString(<LostDialog words={lostWords('Red scorer', { here: true, sent: null })} busy={false} reply={null} onClose={() => {}} onLost={() => {}} />);
    expect(html).toContain('Red scorer is connected now.');
  });
});

describe('a desk dialog that closes by itself', () => {
  it('stays closed when the station is waited for again after a send back', () => {
    const open = openDialogs({ losing: 'red', committing: false }, { inReview: true, missing: ['red'] });
    expect(open).toEqual({ losing: 'red', committing: false });
    const sentFinal = openDialogs(open, { inReview: true, missing: [] });
    expect(sentFinal).toEqual({ losing: null, committing: false });
    expect(openDialogs(sentFinal, { inReview: true, missing: ['red'] })).toEqual({ losing: null, committing: false });
  });

  it('closes both when the match leaves the review', () => {
    expect(openDialogs({ losing: 'red', committing: true }, { inReview: false, missing: ['red'] })).toEqual({ losing: null, committing: false });
    expect(openDialogs({ losing: null, committing: true }, { inReview: true, missing: [] })).toEqual({ losing: null, committing: true });
  });
});

describe('the desk commit sheet', () => {
  const name = (id: string) => ({ red: 'Red scorer', field: 'Field scorer' })[id] ?? id;
  const view = { totals: { red: 24, blue: 8 }, dqMarks: [] as string[], noShows: [] as Array<{ team: string; counts: string }>, foulsChecked: { byRole: 'official', at: '2027-02-06T18:41:07Z' } as { byRole: string; at: string } | null, dqLoses: null as { sides: string[] } | null, lost: {} as Record<string, string>, sentFinal: ['red'], entered: [{ stationId: 'red', entered: 1, total: 6, untouched: ['a', 'b', 'c', 'd', 'e'], refereeSet: 0, refereeChanged: 0 }] };

  it('shows the score, the marks, the no-shows, and the lost stations', () => {
    const w = commitWords('Qualification 14', view, sides, name, sideLabel);
    expect(w).toEqual({ title: 'Commit Qualification 14?', scores: 'Red 24, Blue 8. Red leads by 16.', lines: ['No team disqualified.'], ask: null, yes: 'Yes, commit it' });
    const more = commitWords('Qualification 14', { ...view, dqMarks: ['99901'], noShows: [{ team: '99903', counts: 'zero' }, { team: '99904', counts: 'notCounted' }], lost: { red: 'x', field: 'y' }, sentFinal: [] }, sides, name, sideLabel);
    expect(more.lines).toEqual([
      'Disqualified: 99901. That team gets 0 points and 0 ranking points for this match.',
      'No-show: 99903. Saved as disqualified: 0 points and 0 ranking points for this match.',
      'No-show: 99904. This match does not count for that team.',
      'Red scorer was marked lost. What it sent, 1 of 6 values, stays in the score. The rest count as zero.',
      'Field scorer was marked lost.',
    ]);
    expect(commitWords('Q', { ...view, noShows: [{ team: '99903', counts: 'zero' }] }, sides, name, sideLabel).lines[0]).toBe('No other team disqualified.');
  });

  it('says nothing about zeros once the head referee set what a lost station did not send', () => {
    const w = commitWords('Qualification 14', { ...view, lost: { red: 'x' }, sentFinal: [], entered: [{ stationId: 'red', entered: 1, total: 6, untouched: [], refereeSet: 5, refereeChanged: 1 }] }, sides, name, sideLabel);
    expect(w.lines).toContain('Red scorer was marked lost. It sent 1 of 6 values, and the head referee changed 1 of them. The head referee set the rest.');
    expect(w.lines.join(' ')).not.toContain('zero');
  });

  it('asks when the fouls are not checked, and still offers the commit', () => {
    const w = commitWords('Qualification 14', { ...view, foulsChecked: null }, sides, name, sideLabel);
    expect(w.ask).toBe('The fouls for this match are not marked as checked. Ask the head referee to mark them, or commit anyway.');
    expect(w.yes).toBe('Commit anyway');
    const html = renderToString(<CommitDialog words={w} busy={false} blockers={[]} set={[]} onDrop={() => {}} reply={null} onClose={() => {}} onCommit={() => {}} />);
    expect(html).toContain('Commit anyway');
    expect(html).not.toContain('disabled=""');
    expect(foulsLine(null)).toBe('The head referee has not checked the fouls yet.');
    expect(foulsLine({ at: '2027-02-06T17:01:00.000Z' }, 'America/New_York')).toMatch(/at 12:01\sPM\./);
    expect(foulsLine({ at: '2027-02-06T17:01:00.000Z' }, 'Asia/Tokyo')).toMatch(/at 2:01\sAM\./);
    expect(foulsLine(view.foulsChecked)).toMatch(/^Fouls checked at .+\.$/);
  });

  it('lists what the head referee set, with Drop, and says what still blocks the commit', () => {
    const set = refereeRows([{ path: 's.red.gears', label: 'Red: Gears', value: 4, said: [{ stationId: 'red', value: 6 }] }, { path: 'f.owner.0', label: 'Planter owner 1', value: 'blue', said: [] }, { path: 'r.red.red1.park', label: 'Red team 99901: Parked', value: true, said: [{ stationId: 'red', value: false }] }], name, sideLabel);
    expect(set.map((x) => x.who)).toEqual(['Head referee 4, Red scorer 6', 'Head referee Blue, no scorer sent one', 'Head referee Yes, Red scorer No']);
    expect(set[0]!.reason).toBe("Dropped the head referee's value on Red: Gears, which was 4.");
    // What the row shows goes with Drop, so the core refuses it when a value changed since.
    expect(set.map((x) => x.saw)).toEqual([{ 's.red.gears': { headReferee: 4, red: 6 } }, { 'f.owner.0': { headReferee: 'blue' } }, { 'r.red.red1.park': { headReferee: true, red: false } }]);
    const words = commitWords('Qualification 14', view, sides, name, sideLabel);
    const html = renderToString(<CommitDialog words={words} busy={false} blockers={['Stations differ.']} set={set} reply={null} onClose={() => {}} onDrop={() => {}} onCommit={() => {}} />);
    expect(html).toContain('Head referee 4, Red scorer 6');
    expect(html.match(/>Drop</g)).toHaveLength(3);
    expect(html).toContain('The head referee set 3 values. Where a scorer sent another value, the score does not use it.');
    expect(html).toContain('Stations differ.');
    expect(html).toContain('disabled=""');
  });

  it('shows a lost station scored as zero as one row', () => {
    const zeros = { 'f.owner.0': 'none', 'f.gears.0': 0 };
    const set = refereeRows(Object.entries(zeros).map(([path, value]) => ({ path, label: path, value, said: [] })), name, sideLabel, [{ stationId: 'field', values: zeros }]);
    expect(set).toHaveLength(1);
    expect(set[0]).toMatchObject({ label: 'Field scorer: 2 values scored as zero', saw: { 'f.owner.0': { headReferee: 'none' }, 'f.gears.0': { headReferee: 0 } }, reason: 'Dropped the zeros for Field scorer, which was marked lost.' });
    const html = renderToString(<CommitDialog words={commitWords('Qualification 14', view, sides, name, sideLabel)} busy={false} blockers={[]} set={set} reply={null} onClose={() => {}} onDrop={() => {}} onCommit={() => {}} />);
    expect(html).toContain('The head referee set 2 values. Press Drop');
    expect(html.match(/>Drop</g)).toHaveLength(1);
  });

  it('says which side a disqualification costs a playoff match', () => {
    expect(commitWords('Final 1', { ...view, dqMarks: ['99901'], dqLoses: { sides: [] } }, sides, name, sideLabel).lines).toContain('Red has a disqualified team, so it loses this playoff match.');
    expect(commitWords('Final 1', { ...view, dqLoses: { sides: ['red', 'blue'] } }, sides, name, sideLabel).lines).toContain('Both sides have a disqualified team, so this playoff match is a tie.');
  });

  it('says what decides a tied playoff match before the commit', () => {
    const tied = { ...view, tiebreak: { winner: 'blue', criterion: 'major foul points' } };
    expect(commitWords('Playoff match 1', tied, sides, name, sideLabel).lines).toContain('Blue wins on major foul points.');
    expect(commitWords('Playoff match 1', { ...tied, dqLoses: { sides: ['red'] } }, sides, name, sideLabel).lines).not.toContain('Blue wins on major foul points.');
  });
});

describe('who committed the score', () => {
  it('names the desk or the head referee, and nobody when the log does not say', () => {
    expect(committedLine('desk', false, '10:41')).toBe('Committed by the desk at 10:41');
    expect(committedLine('official', false, '10:41')).toBe('Committed by the head referee at 10:41');
    expect(committedLine('headReferee', false, '10:41')).toBe('Committed by the head referee at 10:41');
    expect(committedLine(undefined, false, '10:41')).toBe('Committed at 10:41');
    expect(committedLine('desk', true, '10:50')).toBe('Corrected by an Official at 10:50');
  });
});

describe('the mini rail and clock', () => {
  it('fills the periods that are done, marks the one now, and draws the transition as a gap', () => {
    const rail = miniRail(pack, { state: 'running', startedAt: new Date(START).toISOString() }, START + 60_000);
    expect(rail.segments.map((s) => [s.id, s.state, s.gap])).toEqual([
      ['auto', 'done', false],
      ['transition', 'done', true],
      ['teleop', 'now', false],
    ]);
    expect(rail.segments[1]!.label).toBe('');
    expect(rail.current).toBe(2);
    expect(rail.segments[2]!.fill).toBeCloseTo(22 / 120);
  });

  it('is empty before the start, all done after the clock, and shows no position for a stop', () => {
    expect(miniRail(pack, { state: 'loaded', startedAt: null }, START).segments.every((s) => s.state === 'next')).toBe(true);
    const over = miniRail(pack, { state: 'scoring', startedAt: new Date(START).toISOString() }, START);
    expect(over.done).toBe(true);
    expect(over.current).toBe(-1);
    expect(miniRail(pack, { state: 'aborted', startedAt: new Date(START).toISOString() }, START + 60_000).segments.every((s) => s.fill === 0)).toBe(true);
  });

  it('reads the ready clock and the running clock with its period word', () => {
    expect(consoleClock(pack, { state: 'loaded', startedAt: null }, START)).toEqual({ word: 'Ready', time: '2:30' });
    expect(consoleClock(pack, { state: 'running', startedAt: new Date(START).toISOString() }, START + 60_000)).toEqual({ word: 'TELEOP', time: '1:38' });
    expect(consoleClock(pack, { state: 'committed', startedAt: new Date(START).toISOString() }, START)).toBeNull();
  });
});

describe('the committed result', () => {
  const result = (red: number, blue: number, extra: Partial<MatchResult> = {}): MatchResult => ({
    matchKey: 'qm14',
    eventId: 'e1',
    official: true,
    source: 'openarena',
    sides: [
      { id: 'red', teams: sides[0]!.teams, score: red, disqualified: [], surrogates: [], rankingPoints: { win: 2 }, aggregates: {}, parts: [{ period: 'auto', points: 22 }, { period: 'teleop', points: red - 32 }, { period: 'any', points: 0 }, { period: 'penalty', points: 10 }] },
      { id: 'blue', teams: sides[1]!.teams, score: blue, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {}, parts: [{ period: 'auto', points: 18 }, { period: 'teleop', points: blue - 18 }, { period: 'any', points: 0 }, { period: 'penalty', points: 0 }] },
    ],
    result: red === blue ? { winner: null, tie: true } : { winner: red > blue ? 'red' : 'blue', tie: false },
    breakdown: emptyBreakdown(pack, sides),
    committedAt: '2027-02-06T10:42:30.000-08:00',
    ...extra,
  }) as MatchResult;

  it('lists each period, penalty points as +N, ranking points, then the total', () => {
    const rows = breakdownRows(pack, result(87, 64))!;
    expect(rows.map((r) => [r.label, ...r.values])).toEqual([
      ['AUTO', '22', '18'],
      ['TELEOP', '55', '46'],
      ['Penalty points earned', '+10', '+0'],
      ['Ranking points', '2', '0'],
      ['Total', '87', '64'],
    ]);
    expect(rows.at(-1)!.total).toBe(true);
  });

  it('works the parts out from the breakdown when the result has none, and has no rows without a breakdown', () => {
    const plain = result(0, 0);
    plain.sides = plain.sides.map(({ parts: _p, ...s }) => ({ ...s, score: 0 }));
    expect(breakdownRows(pack, plain)!.map((r) => r.label)).toEqual(['AUTO', 'TELEOP', 'Penalty points earned', 'Ranking points', 'Total']);
    expect(breakdownRows(pack, { ...plain, breakdown: { sides: {}, field: {} } })).toBeNull();
  });

  it('leaves ranking points out for a playoff match, which earns none', () => {
    for (const level of ['playoff', 'final']) expect(breakdownRows(pack, result(87, 64), level)!.map((r) => r.label)).toEqual(['AUTO', 'TELEOP', 'Penalty points earned', 'Total']);
  });

  it('says who won and by how much, or the tie', () => {
    expect(winnerLine(result(87, 64), sideLabel)).toBe('Red wins by 23');
    expect(winnerLine(result(40, 52), sideLabel)).toBe('Blue wins by 12');
    expect(winnerLine(result(64, 64), sideLabel)).toBe('Tie at 64');
    expect(winnerLine(result(87, 64, { outcome: { winner: 'blue', tie: false, reason: 'disqualification' } }), sideLabel)).toBe('Blue wins by disqualification');
    expect(winnerLine(result(87, 64, { outcome: { winner: null, tie: true, reason: 'disqualification' } }), sideLabel)).toBe('Tie, both sides disqualified');
  });
});

describe('the screens card', () => {
  const screen = (kind: ScreenSeen['kind'], extra: Partial<ScreenSeen> = {}): ScreenSeen => ({ kind, station: null, field: null, address: '127.0.0.1', since: '', ...extra });
  const field = (state: FieldNow['record'] extends infer R ? (R extends { state: infer S } ? S : never) : never, clock = ''): FieldNow => ({
    fieldId: '1',
    fieldLabel: 'Field 1',
    record: { state, match },
    shown: { kind: state === 'loaded' ? 'loaded' : 'match', record: { state, match } },
    clock,
    next: { match: { ...match, matchKey: 'qm15', number: 15 } },
  });

  it('says what each screen shows, once per kind and place, and leaves tablets out', () => {
    const screens = [screen('display', { field: '1' }), screen('display', { field: '1' }), screen('pit'), screen('timer', { field: '1' }), screen('timer', { station: 'red2' }), screen('score', { station: 'red' }), screen('ref')];
    expect(screenRows(screens, [field('running', 'TELEOP 1:12')])).toEqual([
      { key: 'display|1|', label: 'Audience display, Field 1 (2)', shows: 'Q14, live score' },
      { key: 'pit||', label: 'Pit display', shows: 'Now Q14, on deck Q15' },
      { key: 'timer|1|', label: 'Timer, Field 1', shows: 'TELEOP 1:12' },
      { key: 'timer||red2', label: 'Timer, Red 2', shows: 'TELEOP 1:12' },
    ]);
  });

  it('lists a screen under the name the host gave it', () => {
    const rows = screenRows([screen('display', { name: 'Gym left' }), screen('display', { name: 'Gym right' }), screen('display')], [field('running', 'TELEOP 1:12')]);
    expect(rows.map((r) => r.label)).toEqual(['Gym left: Audience display', 'Gym right: Audience display', 'Audience display']);
  });

  it("says whether a timer's sound is on, once the timer has said so", () => {
    const shows = (...s: Array<Partial<ScreenSeen>>) => screenRows(s.map((x) => screen('timer', x)), [field('running', 'TELEOP 1:12')]).map((r) => r.shows);
    expect(shows({ sound: true })).toEqual(['TELEOP 1:12, sound on']);
    expect(shows({ sound: false })).toEqual(['TELEOP 1:12, sound off']);
    expect(shows({ sound: true }, { sound: false })).toEqual(['TELEOP 1:12, sound on at 1 of 2']);
    expect(shows({})).toEqual(['TELEOP 1:12']);
  });

  it('follows the match: setting up, under review, then the timer says Match over', () => {
    const screens = [screen('display', { field: '1' }), screen('timer', { field: '1' })];
    expect(screenRows(screens, [field('loaded')]).map((r) => r.shows)).toEqual(['Q14, setting up', 'Q14, ready']);
    // The same words as the display's own tag.
    expect(screenRows(screens, [field('scoring')]).map((r) => r.shows)).toEqual(['Q14, scorers entering', 'Match over']);
    expect(screenRows(screens, [field('underReview')]).map((r) => r.shows)).toEqual(['Q14, under review', 'Match over']);
    expect(screenRows(screens, [field('committed')]).map((r) => r.shows)).toEqual(['Q14, committed', 'Match over']);
    expect(screenRows([], [field('running')])).toEqual([]);
  });

  it('says a status card is up: on the audience display between matches, and on the pit always', () => {
    const screens = [screen('display', { field: '1' }), screen('pit'), screen('timer', { field: '1' })];
    const idle = { ...field('loaded'), record: null, shown: { kind: 'card' as const, record: null } };
    expect(screenRows(screens, [idle], 'lunch').map((r) => r.shows)).toEqual(['Lunch card', 'Lunch card, on deck Q15', 'Waiting for the next match']);
    expect(screenRows(screens, [field('running', 'TELEOP 1:12')], 'lunch').map((r) => r.shows)).toEqual(['Q14, live score', 'Lunch card, on deck Q15', 'TELEOP 1:12']);
  });

  it('with no match left, names what the audience display shows', () => {
    const over = { ...field('loaded'), record: null, next: null };
    const shows = (idle: string, card: 'lunch' | null = null) => screenRows([screen('display', { field: '1' })], [{ ...over, idle, shown: { kind: card ? 'card' : 'turns', record: null } }], card)[0]!.shows;
    const playoffs = (champion: number | null, bracket = true) => ({ selection: { status: 'final' }, bracket: bracket ? { champion } : null }) as unknown as Parameters<typeof idleWords>[0];
    expect(shows(idleWords(playoffs(1), true))).toBe('Playoff bracket, Alliance 1 wins the playoffs');
    expect(shows(idleWords(playoffs(null), true))).toBe('Playoff bracket');
    expect(shows(idleWords(playoffs(null, false), true))).toBe('Alliance selection');
    expect(shows(idleWords(null, true))).toBe('Rankings');
    expect(shows(idleWords(null, false))).toBe('Standby');
    expect(shows(idleWords(playoffs(1), true), 'lunch')).toBe('Lunch card');
  });

  it('says all matches are played on the timer row once the bracket is over, as the timer does', () => {
    const timer = (over: object) => screenRows([screen('timer', { field: '1' })], [{ ...field('loaded'), record: null, next: null, ...over }])[0]!.shows;
    expect(timer({ allPlayed: true })).toBe('All matches are played');
    expect(timer({})).toBe('Waiting for the next match');
    expect(timer({ allPlayed: true, next: field('loaded').next })).toBe('Waiting for the next match');
  });

  it('names the emergency message, which covers every screen', () => {
    const screens = [screen('display', { field: '1' }), screen('pit'), screen('timer', { field: '1', sound: true }), screen('testcard')];
    expect(screenRows(screens, [field('loaded')], 'lunch', undefined, 'medical').map((r) => r.shows)).toEqual(['Emergency message: Medical', 'Emergency message: Medical', 'Emergency message: Medical, sound on', 'Emergency message: Medical']);
  });

  it('names what the display puts first, by its own order', () => {
    const at = Date.parse('2027-02-06T18:00:00.000Z');
    const state = initialState();
    const put = (number: number, s: MatchRecord['state'], more: Partial<MatchRecord> = {}) => {
      const matchKey = `qm${number}`;
      state.matches.byKey[matchKey] = { match: { ...match, matchKey, number }, state: s, isReplay: false, period: null, startedAt: null, ...more };
      state.matches.onField['1'] = s === 'posted' ? null : matchKey;
    };
    const shows = (now: number, card: 'lunch' | null = null) => {
      state.alerts.statusCard = card && { kind: card, message: '', returnAt: null, raisedAt: '' };
      return screenRows([screen('display', { field: '1' })], [{ ...field('loaded'), shown: shownOn(state, '1', now) }], card)[0]!.shows;
    };
    put(13, 'posted', { postedAt: new Date(at).toISOString(), postedSeq: 1 });
    state.scoring.results['qm13'] = { matchKey: 'qm13' } as MatchResult;
    expect(shows(at + 1000)).toBe('Q13, final score');
    expect(shows(at + 1000, 'lunch')).toBe('Q13, final score');
    put(14, 'loaded');
    expect(shows(at + 29_000)).toBe('Q13, final score');
    expect(shows(at + 30_000)).toBe('Q14, setting up');
    expect(shows(at + 30_000, 'lunch')).toBe('Lunch card');
    put(14, 'running', { startedAt: new Date(at + 5000).toISOString() });
    expect(shows(at + 6000)).toBe('Q14, live score');
    put(14, 'replayPending', { since: new Date(at + 60_000).toISOString() });
    expect(shows(at + 61_000)).toBe('Q14, played again');
  });

  it('says what the projector shows next', () => {
    expect(projectorThen('running')).toBe('Under review, then the final after you post');
    expect(projectorThen('committed')).toMatch(/final score for 30 s, then Up next/);
    expect(projectorThen(null)).toBe('');
    expect(projectorThen('committed', false, 30, false, true)).toBe('After you post: the final score until the next match');
    // A practice match has no post: its final is on the screen from the commit.
    expect(projectorThen('committed', true)).toBe('The final score for 30 s, then Up next');
    expect(projectorThen('committed', false, 60)).toBe('After you post: the final score for 60 s, then Up next');
    for (const s of ['running', 'scoring', 'underReview'] as const) expect(projectorThen(s, true)).not.toMatch(/post/);
  });
});

describe('the Up next start time', () => {
  const T0 = Date.parse('2026-12-20T09:00:00.000-08:00');
  const iso = (ms: number) => new Date(ms).toISOString();
  const rec = (n: number, state: string, startedAt: string | null = null) => ({
    match: { matchKey: `qm${n}`, level: 'qualification', number: n, fieldId: '1', scheduledStart: iso(T0 + (n - 1) * 7 * 60_000), sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] },
    state,
    isReplay: false,
    period: null,
    startedAt,
  });
  const startOf = (matches: unknown, now: number, fieldId: string | null, key: string, statusCard: object | null = null, breaks?: object[]) => upcomingStart({ matches, mode: { fieldMode: 'allInOne' }, alerts: { emergency: null, statusCard }, breaks } as never, now, fieldId, key);
  const matchesOf = (records: ReturnType<typeof rec>[]) => ({ order: records.map((r) => r.match.matchKey), byKey: Object.fromEntries(records.map((r) => [r.match.matchKey, r])), onField: {} });

  it('reads the published time before there is a pace of play', () => {
    const matches = matchesOf([rec(1, 'scheduled'), rec(2, 'scheduled')]);
    expect(startOf(matches, T0, '1', 'qm2')).toEqual({ atMs: T0 + 7 * 60_000, kind: 'scheduled' });
  });

  it('estimates a playoff match past its time for now, as the screens do', () => {
    const first = rec(1, 'scheduled');
    const matches = matchesOf([{ ...first, match: { ...first.match, level: 'playoff' } }]);
    const now = T0 + 10 * 60_000;
    expect(startOf(matches, now, '1', 'qm1')).toEqual({ atMs: now, kind: 'estimate' });
    expect(upcomingWithTimes({ matches, mode: { fieldMode: 'allInOne' } } as never, now, '1')[0]).toMatchObject({ atMs: now, label: 'Estimate' });
  });

  it('spaces late playoff matches and reads long planned gaps as the screens do', () => {
    const MIN = 60_000;
    const planned = (n: number, min: number, state: string, set?: number) => {
      const r = rec(n, state, state === 'posted' ? iso(T0 + min * MIN) : null);
      return { ...r, match: { ...r.match, matchKey: set ? `sf${set}m1` : `qm${n}`, scheduledStart: iso(T0 + min * MIN), ...(set ? { level: 'playoff', set, number: 1 } : {}) } };
    };
    const quals = [planned(1, 0, 'posted'), planned(2, 26, 'posted'), planned(3, 52, 'posted')];
    const lists = [[...quals, planned(4, 78, 'scheduled'), planned(5, 104, 'scheduled')], [...quals, planned(1, 90, 'scheduled', 1), planned(1, 99, 'scheduled', 2)], [planned(1, 90, 'scheduled', 1), planned(1, 99, 'scheduled', 2)], [planned(1, 0, 'posted', 1), planned(1, 9, 'posted', 2), planned(1, 32, 'posted', 3), planned(1, 80, 'scheduled', 4), planned(1, 98, 'scheduled', 5)]];
    for (const records of lists) {
      const matches = matchesOf(records);
      for (const min of [60, 77, 127]) {
        const now = T0 + min * MIN;
        for (const t of upcomingWithTimes({ matches, mode: { fieldMode: 'allInOne' } } as never, now, '1')) {
          expect(startOf(matches, now, '1', t.record.match.matchKey), `${t.record.match.matchKey} at ${min}`).toEqual({ atMs: t.atMs, kind: t.label.toLowerCase() });
        }
      }
    }
    expect(startOf(matchesOf(lists[1]!), T0 + 127 * MIN, '1', 'sf2m1')).toEqual({ atMs: T0 + 136 * MIN, kind: 'estimate' });
  });

  it('starts nothing before the return time of a delay card, as the screens do', () => {
    const MIN = 60_000;
    const played = [rec(1, 'posted', iso(T0)), rec(2, 'posted', iso(T0 + 9 * MIN)), rec(3, 'posted', iso(T0 + 18 * MIN))];
    const next = [rec(4, 'scheduled'), rec(5, 'scheduled'), rec(6, 'scheduled')];
    const playoff = [1, 2, 3].map((set) => ({ ...rec(set, 'scheduled'), match: { ...rec(set, 'scheduled').match, matchKey: `sf${set}m1`, level: 'playoff', set, number: 1 } }));
    const now = T0 + 20 * MIN;
    for (const records of [next, [...played, ...next], playoff]) {
      const matches = matchesOf(records);
      for (const back of [-5, 3, 12, 45]) {
        const card = { kind: 'technicalDelay', message: '', returnAt: iso(now + back * MIN) };
        const screens = upcomingWithTimes({ matches, mode: { fieldMode: 'allInOne' }, alerts: { emergency: null, statusCard: card } } as never, now, '1') as Array<{ record: { match: { matchKey: string } }; atMs: number }>;
        expect(screens).toHaveLength(3);
        for (const t of screens) {
          const desk = startOf(matches, now, '1', t.record.match.matchKey, card)!;
          expect(desk.atMs, `${t.record.match.matchKey}, back in ${back}`).toBe(t.atMs);
          if (back > 0) expect(desk.atMs).toBeGreaterThanOrEqual(now + back * MIN);
        }
      }
    }
  });

  it('moves only the matches of the field a delay is on, as the screens do', () => {
    const MIN = 60_000;
    const there = (n: number, fieldId: string) => ({ ...rec(n, 'scheduled'), match: { ...rec(n, 'scheduled').match, fieldId } });
    const matches = matchesOf([there(4, '1'), there(5, '2'), there(6, '1'), there(7, '2')] as never);
    const now = T0 + 20 * MIN;
    const card = { kind: 'technicalDelay', message: '', returnAt: iso(now + 90 * MIN), fieldId: '1' };
    const list = (statusCard: object | null) => upcomingWithTimes({ matches, mode: { fieldMode: 'allInOne' }, alerts: { emergency: null, statusCard } } as never, now, null) as Array<{ record: { match: { matchKey: string; fieldId: string } }; atMs: number }>;
    const free = new Map(list(null).map((u) => [u.record.match.matchKey, u.atMs]));
    for (const u of list(card)) {
      const { matchKey, fieldId } = u.record.match;
      if (fieldId === '1') expect(u.atMs).toBeGreaterThanOrEqual(now + 90 * MIN);
      else expect(u.atMs).toBe(free.get(matchKey));
      expect(startOf(matches, now, null, matchKey, card)?.atMs, matchKey).toBe(u.atMs);
    }
  });

  it('gives the same estimate the projector, pit, and timer show once the event runs late', () => {
    // Three matches started 9 minutes apart, 20 minutes late: the next ones are estimates.
    const late = T0 + 20 * 60_000;
    const records = [rec(1, 'posted', iso(late)), rec(2, 'posted', iso(late + 9 * 60_000)), rec(3, 'posted', iso(late + 18 * 60_000)), rec(4, 'scheduled'), rec(5, 'scheduled')];
    const matches = matchesOf(records);
    const now = late + 20 * 60_000;
    const screens = upcomingWithTimes({ matches } as never, now, '1') as Array<{ record: { match: { matchKey: string } }; atMs: number | null; label: string }>;
    for (const key of ['qm4', 'qm5']) {
      const desk = startOf(matches, now, '1', key)!;
      const screen = screens.find((s) => s.record.match.matchKey === key)!;
      expect(desk.kind).toBe('estimate');
      expect(screen.label.toLowerCase()).toBe(desk.kind);
      expect(desk.atMs).toBe(screen.atMs);
    }
    expect(startOf(matches, now, '1', 'qm4')!.atMs).toBe(late + 27 * 60_000);
  });

  it('names no time in a planned break, and keeps the matches after it apart, as the screens do', () => {
    const MIN = 60_000;
    const lunch = { from: T0 + 45 * MIN, to: T0 + 105 * MIN };
    const given = [36, 105, 115];
    for (const level of ['qualification', 'playoff'])
      for (const now of [41, 60, 90]) {
        const matches = matchesOf(given.map((min, i) => ({ ...rec(i + 1, 'scheduled'), match: { ...rec(i + 1, 'scheduled').match, level, scheduledStart: iso(T0 + min * MIN) } })));
        const screens = publicTimes({ matches, mode: { fieldMode: 'allInOne' }, alerts: { emergency: null, statusCard: null }, screens: { crowd: { breaks: [lunch] } } } as never, T0 + now * MIN, '1') as Array<{ shown: number }>;
        const desk = [1, 2, 3].map((n) => startOf(matches, T0 + now * MIN, '1', `qm${n}`, null, [lunch])!.atMs!);
        expect(screens.map((u) => (u.shown - T0) / MIN), `${level} at ${now}`).toEqual([105, 115, 125]);
        // The desk says the minute, and the screens round up to five.
        expect(desk.map((at) => Math.ceil((at - T0) / MIN / 5) * 5), `${level} at ${now}`).toEqual([105, 115, 125]);
      }
  });
});
