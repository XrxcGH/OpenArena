/** The alliance selection screen: what it says at each moment, and when it sounds. */
import { describe, expect, it } from 'vitest';
import { clockSound, selectionOf, selectionPage } from '../display/selection-view.js';
import { stateWith } from './fixtures.js';

const T0 = Date.parse('2026-01-10T18:00:00.000Z');
const at = new Date(T0).toISOString();
type Screen = NonNullable<ReturnType<typeof selectionOf>>;

const screen = (over: Partial<Screen> = {}): Screen => ({
  phase: 'pick', size: 3, count: 2, down: [true, false], round: 1, now: 1, none: false, left: 3,
  alliances: [['99901'], ['99902']], wait: [], moved: {}, heirs: ['99903', '99904'],
  caps: [{ team: '99902', rank: 2, st: '' }],
  list: [{ team: '99903', rank: 3, st: '' }, { team: '99904', rank: 4, st: '' }, { team: '99905', rank: 5, st: 'gone' }],
  clock: { mode: 'run', leftMs: 45_000, ofMs: 45_000, at }, invited: null, pickSec: 45, warnSec: 10, sound: true, backups: true, rollCall: null,
  ...over,
});
const clock = (mode: NonNullable<Screen['clock']>['mode'], leftMs = 45_000) => ({ mode, leftMs, ofMs: 45_000, at });

describe('the alliance selection screen', () => {
  it('counts the pick clock down, and says when the time is up', () => {
    expect(selectionPage(screen(), T0 + 13_000).plate).toMatchObject({ look: '', top: 'ALLIANCE 1', clock: '0:32' });
    expect(selectionPage(screen(), T0 + 44_500).plate.clock).toBe('0:01');
    expect(selectionPage(screen(), T0 + 46_000).plate).toMatchObject({ look: 'gold', clock: '0:00', word: 'TIME IS UP' });
    expect(selectionPage(screen({ clock: clock('pause') }), T0 + 13_000).plate).toMatchObject({ clock: '0:45', word: 'PAUSED' });
    expect(selectionPage(screen({ clock: clock('off') }), T0).plate).toMatchObject({ look: 'nock', word: 'PICKING' });
    // The break is over: the next alliance stands there with its full time.
    expect(selectionPage(screen({ clock: clock('break', 5000) }), T0 + 6000).plate).toMatchObject({ top: 'ALLIANCE 1', clock: '0:45', word: 'NEXT' });
  });

  it('marks the invited team, and the next captain is somebody else then', () => {
    const p = selectionPage(screen({ invited: '99903', clock: clock('stop', 21_000) }), T0);
    expect(p.rows[0]!.cells[1]).toEqual({ kind: 'invited', team: '99903' });
    expect(p.plate).toMatchObject({ clock: '0:21', word: 'CLOCK STOPPED' });
    expect(p.teams.map((t) => [t.team, t.look, t.next])).toEqual([['99902', 'cap', false], ['99903', 'iv', false], ['99904', '', true]]);
  });

  it('says which alliance picks later', () => {
    const p = selectionPage(screen({ now: 2, wait: [1] }), T0);
    expect(p.rows.map((r) => r.cells[1]!.kind)).toEqual(['wait', 'picking']);
  });

  it('explains SAID NO only while a row in the list looks that way', () => {
    // A captain's place is still open: a team that said no can take it, so its row is plain and needs no key.
    const s = screen({ list: [{ team: '99904', rank: 4, st: 'no' }, { team: '99905', rank: 5, st: '' }] });
    const open = selectionPage(s, T0);
    const taken = selectionPage({ ...s, caps: s.caps.map((c) => ({ ...c, st: 'captain' as const })) }, T0);
    expect(open.teams.some((t) => t.look === 'no')).toBe(open.keys.includes('no'));
    expect(open.teams.map((t) => t.look)).toContain('may');
    expect(taken.keys).toContain('no');
  });

  it('calls the missing teams by number during roll call', () => {
    const teams = [{ team: '99901', rank: 1, st: 'here' }, { team: '99904', rank: 4, st: 'notAsked' }];
    const roll = screen({ phase: 'rollCall', clock: null, rollCall: { teams, missing: ['99904'], paged: ['99904'] } });
    expect(selectionPage(roll, T0)).toMatchObject({ kind: 'page', head: 'COME TO THE FIELD', teams: [{ team: '99904' }], plate: { top: 'ROLL CALL' } });
    expect(selectionPage({ ...roll, rollCall: { teams, missing: ['99904'], paged: [] } }, T0)).toMatchObject({ kind: 'list', head: '2 OTHER TEAMS' });
  });

  it('ends with the alliances, and the backup teams where the season has them', () => {
    const done = screen({ phase: 'final', now: 0, alliances: [['99901', '99903'], ['99902']] });
    expect(selectionPage(done, T0)).toMatchObject({ title: 'THE ALLIANCES', kind: 'backups', plate: { top: 'ALL PICKED' } });
    expect(selectionPage(done, T0).rows[1]!.cells[2]).toEqual({ kind: 'none' });
    expect(selectionPage({ ...done, backups: false }, T0).kind).toBe('picked');
    // A team that said no, or has left, cannot come in as a backup.
    const no = { ...done, list: [{ team: '99903', rank: 3, st: 'no' as const }, ...done.list.filter((t) => t.team !== '99903')] };
    expect(selectionPage(no, T0).teams.map((t) => t.team)).toEqual(selectionPage(done, T0).teams.map((t) => t.team).filter((t) => t !== '99903'));
    expect(selectionPage({ ...done, list: [{ team: '99903', rank: 3, st: 'no' }] }, T0).kind).toBe('picked');
  });

  it('sounds once at the warning and once at the end, never after a jump', () => {
    expect(clockSound(10_100, 9_900, 10)).toBe('cue');
    expect(clockSound(9_900, 9_700, 10)).toBeNull();
    expect(clockSound(200, 0, 10)).toBe('end');
    expect(clockSound(40_000, 9_000, 10)).toBeNull();
    expect(clockSound(null, 9_900, 10)).toBeNull();
  });

  it('does not sound under an emergency banner (G-26)', () => {
    expect([clockSound(10_100, 9_900, 10, true), clockSound(200, 0, 10, true)]).toEqual([null, null]);
  });

  it('is off for an event without it', () => {
    expect(selectionOf(stateWith([]))).toBeNull();
  });
});
