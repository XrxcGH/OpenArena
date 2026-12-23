import { describe, expect, it } from 'vitest';
import { allianceRows, bracketColumns, championLine, lastAnswerLine, playoffPanels, selectionHead } from '../shared/playoffs.js';
import { matchName, matchShort } from '@openarena/domain';
import { matchShort as shortOnSurface, matchTitle, type PublicState } from '../shared/model.js';
import { idlePlan } from '../shared/model.js';
import { SAYS } from '../shared/says.js';
import { matchFrame } from '../display/frame.js';
import { scheduleView } from '../pit/pit-view.js';
import { timerView } from '../timer/timer-view.js';
import { T0, record, stateWith } from './fixtures.js';

const ftcAlliances = [
  { alliance: 1, captain: '99901', picks: ['99912'], backup: null, lineup: ['99901', '99912'] },
  { alliance: 2, captain: '99902', picks: [], backup: null, lineup: ['99902'] },
  { alliance: 3, captain: '99903', picks: [], backup: null, lineup: ['99903'] },
  { alliance: 4, captain: '99904', picks: [], backup: null, lineup: ['99904'] },
];

const withPlayoffs = (playoffs: unknown): PublicState => stateWith([], { playoffs, teams: { '99901': 'Fixture Team 1' } });

const open = (last: unknown = null) =>
  withPlayoffs({ selection: { status: 'open', picksPerAlliance: 1, alliances: ftcAlliances, onClock: { alliance: 2, round: 1, pick: 2, of: 4 }, last }, bracket: null, byMatch: {} });

const series = (over: Record<string, unknown>) => ({ seriesId: 'M1', title: 'Playoff match 1', column: 'upper', red: 1, blue: 4, redFrom: 'Alliance 1', blueFrom: 'Alliance 4', status: 'scheduled', scores: null, winner: null, ...over });

describe('playoffs on the audience display', () => {
  it('shows alliance selection, then the bracket', () => {
    expect(playoffPanels(stateWith([]))).toEqual([]);
    expect(playoffPanels(open())).toEqual(['alliances']);
    expect(playoffPanels(withPlayoffs({ selection: { status: 'final', alliances: ftcAlliances }, bracket: null, byMatch: {} }))).toEqual(['alliances']);
    expect(playoffPanels(withPlayoffs({ selection: { status: 'final', alliances: ftcAlliances }, bracket: { columns: [], series: [] }, byMatch: {} }))).toEqual(['bracket']);
  });

  it('says who is choosing and what the last team answered', () => {
    expect(selectionHead(open())).toBe('Alliance 2 is choosing');
    expect(selectionHead(withPlayoffs({ selection: { status: 'final', alliances: ftcAlliances, onClock: null }, bracket: null }))).toBe('Alliances are set');
    expect(lastAnswerLine(open({ team: '99912', alliance: 3, response: 'accepted' }))).toBe('Team 99912 accepted alliance 3.');
    expect(lastAnswerLine(open({ team: '99907', alliance: 2, response: 'declined' }))).toBe('Team 99907 declined alliance 2.');
    expect(lastAnswerLine(open())).toBe('');
  });

  it('lays out alliances of two, and of three with a backup', () => {
    const ftc = allianceRows(open());
    expect(ftc.columns).toEqual(['Captain', 'Pick 1']);
    expect(ftc.rows[0]!.cells).toEqual([
      { number: '99901', name: 'Fixture Team 1' },
      { number: '99912', name: '' },
    ]);
    const frc = allianceRows(
      withPlayoffs({
        selection: { status: 'final', picksPerAlliance: 2, alliances: [{ alliance: 2, captain: '25502', picks: ['25507', '25511'], backup: '25513', lineup: ['25502', '25513', '25511'] }] },
        bracket: { columns: [], series: [] },
      }),
    );
    expect(frc.columns).toEqual(['Captain', 'Pick 1', 'Pick 2', 'Backup']);
    expect(frc.rows[0]!.cells.map((c) => c.number)).toEqual(['25502', '25507', '25511', '25513']);
  });

  it('says on the card that a disqualification decided a match', () => {
    const state = withPlayoffs({ selection: { status: 'final', alliances: ftcAlliances }, bracket: { columns: ['upper'], series: [series({ status: 'decided', scores: { red: 50, blue: 40 }, winner: 4, decidedBy: 'disqualification' })] }, byMatch: {} });
    const card = bracketColumns(state)[0]!.cards[0]!;
    expect(card.word).toBe('By disqualification');
    expect(card.rows.map((r) => r.won)).toEqual([false, true]);
  });

  it('says on the card which tiebreaker decided a match, and that a final stayed tied', () => {
    const cards = [series({ status: 'decided', scores: { red: 50, blue: 50 }, winner: 4, decidedBy: 'tiebreak', criterion: 'major foul points' }), series({ seriesId: 'F1', status: 'tied', scores: { red: 50, blue: 50 } })];
    const state = withPlayoffs({ selection: { status: 'final', alliances: ftcAlliances }, bracket: { columns: ['upper'], series: cards }, byMatch: {} });
    expect(bracketColumns(state)[0]!.cards.map((c) => c.word)).toEqual(['On major foul points', 'Tied']);
  });

  it('names overtime matches as the desk does', () => {
    const m = (set: number, number: number) => ({ matchKey: `f${set}m${number}`, level: 'final', set, number, fieldId: '1', scheduledStart: '', sides: [] }) as never;
    for (const [set, number] of [[3, 1], [4, 1], [6, 2]] as const) {
      expect(matchTitle(m(set, number))).toBe(matchName(m(set, number)));
      expect(shortOnSurface(m(set, number))).toBe(matchShort(m(set, number)));
    }
    expect(matchTitle(m(4, 1))).toBe('Overtime 1');
  });

  it('marks the winner row Won in words, and names the champion', () => {
    const state = withPlayoffs({
      selection: { status: 'final', alliances: ftcAlliances },
      bracket: {
        label: 'Four alliances, double elimination',
        columns: ['upper', 'finals'],
        series: [
          series({ status: 'decided', scores: { red: 50, blue: 40 }, winner: 1 }),
          series({ seriesId: 'M4', title: 'Playoff match 4', red: null, blue: null, redFrom: 'Winner of playoff match 1', blueFrom: 'Winner of playoff match 2', status: 'waiting' }),
          series({ seriesId: 'F1', title: 'Final 1', column: 'finals', status: 'notNeeded' }),
        ],
        champion: 1,
      },
      byMatch: {},
    });
    const cols = bracketColumns(state);
    expect(cols.map((c) => c.title)).toEqual(['Upper bracket', 'Finals']);
    const [m1, m4] = cols[0]!.cards;
    expect(m1!.rows[0]).toEqual({ label: 'Alliance 1', teams: ['99901', '99912'], score: 50, won: true });
    expect(m1!.rows[1]!.won).toBe(false);
    expect(m4!.word).toBe('Waiting');
    expect(m4!.rows[0]!.label).toBe('Winner of playoff match 1');
    expect(cols[1]!.cards[0]!.word).toBe('Not needed');
    expect(championLine(state)).toBe('Alliance 1 wins the playoffs.');
    expect(championLine(open())).toBe('');
  });

  it('says who won on the deciding final, and that all matches are played on the pit and the timer', () => {
    const final = record(2, 'posted', ['99901', '99912'], ['99904']);
    Object.assign(final.match, { level: 'final', set: 2, number: 1 });
    const key = final.match.matchKey;
    const results = { [key]: { matchKey: key, official: true, source: 'openarena', sides: [{ id: 'red', teams: [], score: 50 }, { id: 'blue', teams: [], score: 40 }], result: { winner: 'red', tie: false } } } as never;
    const at = (champion: number | null, more: ReturnType<typeof record>[] = []) =>
      stateWith([final, ...more], { results, matches: { byKey: Object.fromEntries([final, ...more].map((r) => [r.match.matchKey, r])), order: [key, ...more.map((r) => r.match.matchKey)], onField: {} }, playoffs: { selection: null, bracket: { columns: [], series: [], champion }, byMatch: {} } as never });
    const season = { pack: null, profile: null };
    const clockText = String;
    const over = at(1);
    expect(matchFrame(over, final, { nowMs: T0 }).says).toEqual({ what: 'Alliance 1 wins the playoffs.', todo: '', icon: 'check' });
    expect(timerView(over, season, T0)).toMatchObject({ what: SAYS.allPlayed.what, todo: '' });
    expect(scheduleView(over, T0, { clockText }).note).toBe(SAYS.allPlayed.what);
    expect(idlePlan(over).standby).toBe(SAYS.allPlayed);
    // Before the bracket is decided nothing changes.
    const going = at(null);
    expect(matchFrame(going, final, { nowMs: T0 }).says.what).toBe(SAYS.committed.what);
    expect(timerView(going, season, T0).what).toBe(SAYS.noMatch.what);
    expect(scheduleView(going, T0, { clockText }).note).toBe('');
  });
});
