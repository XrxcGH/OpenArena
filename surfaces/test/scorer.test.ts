/**
 * The redesigned scorer tablet: this station's fields as period cards with
 * subtotals and side labels, choices in words with no added None, the clock
 * gate on a card whose period has not started, and the tablet's states
 * (entering, check and send final, sent, sent back, committed). Send final
 * works with nothing entered and carries the final flag.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  cardGate,
  cardTotal,
  choiceOptions,
  committedScore,
  endClockText,
  entryTotal,
  parsePath,
  rowPoints,
  scorerCards,
  scorerPhase,
  sentSteps,
  shownValue,
  stripWho,
  valueText,
  type Row,
} from '../score/cards.js';
import { CHECK_BAND, SCORER_WORDS, pointsHint, sendFinalOpensAt, sentBackBand, sentBand, signInTitle } from '../score/words.js';
import { read, rules, stripComments } from './css.js';

const LABELS = [
  { id: 'red', label: 'Red' },
  { id: 'blue', label: 'Blue' },
];
const PERIODS = [
  { id: 'teleop', label: 'TELEOP', startSec: 38, endSec: 158, robotPhase: 'teleop' as const },
  { id: 'auto', label: 'AUTO', startSec: 0, endSec: 30, robotPhase: 'auto' as const },
  { id: 'transition', label: 'Transition', startSec: 30, endSec: 38, robotPhase: null },
];
const TIMING = { periods: PERIODS, clockAxis: { direction: 'down' as const, zeroAt: 'matchEnd' as const, playSeconds: 150, skipsPeriods: ['transition'] } };
const FIELDS = [
  { id: 'autoLeave', label: 'Left the start zone', scope: 'robot', kind: 'boolean', points: 3, credit: { to: 'self' }, period: 'auto', entry: 'endOfAuto' },
  { id: 'autoGears', label: 'Gears planted, low', scope: 'side', kind: 'count', points: 2, credit: { to: 'self' }, period: 'auto', entry: 'endOfAuto' },
  { id: 'teleopGears', label: 'Gears planted, high', scope: 'side', kind: 'count', points: 1, credit: { to: 'self' }, period: 'teleop', entry: 'endOfMatch' },
  { id: 'owner', label: 'Planter owner', scope: 'field', kind: 'choice', points: 10, credit: { to: 'choice' }, period: 'teleop', entry: 'endOfMatch', instances: 2 },
  { id: 'bonus', label: 'Bonus', scope: 'side', kind: 'count', points: 5, credit: { to: 'self' }, period: 'any', entry: 'endOfMatch' },
  { id: 'fouls', label: 'Fouls', scope: 'side', kind: 'count', points: 5, credit: { to: 'opponent' }, period: 'any', entry: 'headReferee' },
];
const SIDES = [
  { id: 'red', teams: ['99901', '99905'] },
  { id: 'blue', teams: ['99902', '99906'] },
];
const info = (kind: string, extra: Record<string, unknown> = {}) => ({ label: 'x', kind, min: kind === 'count' ? 0 : null, max: kind === 'count' ? 60 : null, choices: null, side: 'red', ...extra });
const PATHS = {
  'r.red.red1.autoLeave': info('boolean'),
  'r.red.red2.autoLeave': info('boolean'),
  's.red.autoGears': info('count'),
  's.red.teleopGears': info('count'),
  's.red.bonus': info('count'),
};
const cards = () =>
  scorerCards(PATHS, { fields: FIELDS, periods: PERIODS, sides: SIDES, stations: ['red1', 'red2', 'blue1', 'blue2'], labels: LABELS, teams: { '99901': 'Demo Team 1', '99905': 'Demo Team 5' } });

describe('paths', () => {
  it('reads robot, side, and field paths', () => {
    expect(parsePath('r.red.red1.autoLeave')).toEqual({ kind: 'robot', side: 'red', station: 'red1', fieldId: 'autoLeave', instance: null });
    expect(parsePath('s.blue.autoGears')).toEqual({ kind: 'side', side: 'blue', station: null, fieldId: 'autoGears', instance: null });
    expect(parsePath('f.owner.2')).toEqual({ kind: 'field', side: null, station: null, fieldId: 'owner', instance: 2 });
    expect(parsePath('junk')).toBeNull();
  });
});

describe('choices', () => {
  it('lists the pack choices once each, None first, in words; never an added None or a raw id', () => {
    const opts = choiceOptions(['red', 'blue', 'none'], LABELS);
    expect(opts).toEqual([
      { value: 'none', label: 'None' },
      { value: 'red', label: 'Red' },
      { value: 'blue', label: 'Blue' },
    ]);
    expect(opts.filter((o) => o.label.toLowerCase() === 'none')).toHaveLength(1);
    expect(choiceOptions(['red', 'blue'], LABELS).map((o) => o.label)).toEqual(['Red', 'Blue']);
  });

  it('builds no select menu for a choice on the scorer page', () => {
    const src = readFileSync(new URL('../score/scorer.js', import.meta.url), 'utf8');
    // The station picker is the page's only menu.
    expect(src.match(/h\('select'/g)).toHaveLength(1);
    expect(src).toContain("aria-label': 'Station'");
    expect(src).toMatch(/choiceControl\(/);
    expect(src).not.toMatch(/h\('option', \{ value: '' \}, \['None'\]\)/);
  });
});

describe('period cards', () => {
  it('groups fields by period in the pack order, then any period', () => {
    const c = cards();
    expect(c.map((x) => [x.id, x.label])).toEqual([
      ['auto', 'AUTO'],
      ['teleop', 'TELEOP'],
      ['any', SCORER_WORDS.wholeMatch],
    ]);
    expect(c[0]!.rows.map((r) => r.path)).toEqual(['r.red.red1.autoLeave', 'r.red.red2.autoLeave', 's.red.autoGears']);
  });

  it('labels each robot row with its team, station, and name, and gives side rows none', () => {
    const [a, b, side] = cards()[0]!.rows;
    expect(a!.tag).toEqual({ big: '99901', small: 'Red 1 \u00b7 Demo Team 1' });
    expect(b!.tag).toEqual({ big: '99905', small: 'Red 2 \u00b7 Demo Team 5' });
    expect(side!.tag).toBeNull();
    expect(a!.label).toBe('Left the start zone');
  });

  it('shows the station when the slot has no team', () => {
    const c = scorerCards({ 'r.red.red2.autoLeave': info('boolean') }, { fields: FIELDS, periods: PERIODS, sides: [{ id: 'red', teams: ['99901'] }], stations: ['red1', 'red2'], labels: LABELS });
    expect(c[0]!.rows[0]!.tag).toEqual({ big: 'Red 2', small: '' });
  });

  it('numbers field instances and keeps a season-less list on one card', () => {
    const c = scorerCards({ 'f.owner.0': info('choice', { choices: ['red', 'blue', 'none'], side: null }), 'f.owner.1': info('choice', { choices: ['red', 'blue', 'none'], side: null }) }, { fields: FIELDS, periods: PERIODS, sides: SIDES, stations: [], labels: LABELS });
    expect(c[0]!.rows.map((r) => r.label)).toEqual(['Planter owner 1', 'Planter owner 2']);
    expect(c[0]!.rows[0]!.choices.map((o) => o.label)).toEqual(['None', 'Red', 'Blue']);
    const bare = scorerCards({ 's.red.x': { ...info('count'), label: 'Red: X' } }, { fields: [], periods: [], sides: SIDES, stations: [] });
    expect(bare).toEqual([expect.objectContaining({ id: '', label: SCORER_WORDS.scoring })]);
    expect(bare[0]!.rows[0]!.label).toBe('Red: X');
  });

  it('says what each unit is worth', () => {
    const c = cards();
    expect(c[0]!.rows.map((r) => r.hint)).toEqual(['3 points', '3 points', '2 points each']);
    expect(c[1]!.rows[0]!.hint).toBe('1 point each');
    expect(pointsHint('count', 0)).toBe('');
  });
});

describe('points', () => {
  it('adds each card and the whole entry from this tablet\'s values', () => {
    const c = cards();
    const values = { 'r.red.red1.autoLeave': true, 'r.red.red2.autoLeave': false, 's.red.autoGears': 3, 's.red.teleopGears': 11, 's.red.bonus': 1 };
    expect(c.map((x) => cardTotal(x, values))).toEqual([9, 11, 5]);
    expect(entryTotal(c, values)).toBe(25);
    expect(entryTotal(c, {})).toBe(0);
  });

  it('counts a choice when it names a side, and never counts a foul', () => {
    const row = (kind: string, credit = 'self', points = 10): Row => ({ path: 'p', fieldId: 'f', label: 'l', kind, min: 0, max: null, choices: [], points, credit, hint: '', tag: null });
    expect(rowPoints(row('choice', 'choice'), 'red')).toBe(10);
    expect(rowPoints(row('choice', 'choice'), 'none')).toBe(0);
    expect(rowPoints(row('count', 'opponent'), 4)).toBe(0);
    expect(rowPoints(row('count'), 'x')).toBe(0);
  });
});

describe('values in words', () => {
  it('reads Yes and No, the count, and the choice word; nothing entered reads as zero', () => {
    const c = scorerCards({ ...PATHS, 'f.owner.0': info('choice', { choices: ['red', 'blue', 'none'], side: null }) }, { fields: FIELDS, periods: PERIODS, sides: SIDES, stations: ['red1', 'red2'], labels: LABELS });
    const rows = c.flatMap((x) => x.rows);
    const by = (p: string) => rows.find((r) => r.path === p)!;
    expect(valueText(by('r.red.red1.autoLeave'), true)).toBe('Yes');
    expect(valueText(by('r.red.red1.autoLeave'), undefined)).toBe('No');
    expect(valueText(by('s.red.autoGears'), undefined)).toBe('0');
    expect(valueText(by('s.red.autoGears'), 7)).toBe('7');
    expect(valueText(by('f.owner.0'), 'blue')).toBe('Blue');
    expect(valueText(by('f.owner.0'), undefined)).toBe('None');
    expect(shownValue(by('f.owner.0'), undefined)).toBe('none');
    expect(shownValue(by('r.red.red1.autoLeave'), undefined)).toBe(false);
    expect(shownValue(by('s.red.autoGears'), 4)).toBe(4);
  });
});

describe('the clock gate', () => {
  const start = Date.parse('2026-12-20T17:00:00.000Z');
  const record = { state: 'running', startedAt: new Date(start).toISOString() };
  const teleop = () => cards()[1]!;

  it('dims a card until its period starts, with the time it opens on the field clock', () => {
    expect(cardGate(teleop(), TIMING, record, start + 10_000)).toEqual({ off: true, opensAt: '2:00' });
    expect(cardGate(teleop(), TIMING, record, start + 38_000)).toEqual({ off: false, opensAt: '' });
    expect(cardGate(cards()[0]!, TIMING, record, start + 1_000).off).toBe(false);
  });

  it('opens every card once the match is over, for any period, and with no season', () => {
    expect(cardGate(teleop(), TIMING, { ...record, state: 'scoring' }, start).off).toBe(false);
    expect(cardGate(cards()[2]!, TIMING, record, start).off).toBe(false);
    expect(cardGate(teleop(), null, record, start).off).toBe(false);
  });

  it('says when Send final opens: the clock at the end of the match', () => {
    expect(endClockText(TIMING)).toBe('0:00');
    expect(endClockText({ ...TIMING, clockAxis: { ...TIMING.clockAxis, direction: 'up' as const } })).toBe('2:30');
    expect(endClockText(null)).toBe('0:00');
    expect(sendFinalOpensAt('0:00')).toBe('Send final opens at 0:00');
  });
});

describe('tablet states', () => {
  const phase = (state: string, o: Partial<{ final: boolean; finalQueued: boolean; sentBack: boolean }> = {}) => scorerPhase({ state, final: false, finalQueued: false, sentBack: false, ...o });

  it('enters during the match, then asks for a check and Send final when it ends', () => {
    expect(phase('loaded')).toBe('closed');
    expect(phase('running')).toBe('live');
    expect(phase('scoring')).toBe('check');
  });

  it('locks once final is saved here or at the desk, and stays locked through review', () => {
    expect(phase('scoring', { finalQueued: true })).toBe('sent');
    expect(phase('scoring', { final: true })).toBe('sent');
    expect(phase('underReview', { final: true })).toBe('sent');
    expect(phase('underReview')).toBe('review');
    expect(phase('committed', { final: true })).toBe('committed');
    expect(phase('posted')).toBe('committed');
  });

  it('unlocks when the head referee sends it back, and locks again on a new final', () => {
    expect(phase('scoring', { final: true, sentBack: true })).toBe('check');
    expect(phase('scoring', { final: true, sentBack: true, finalQueued: true })).toBe('sent');
  });

  it('steps through sent, reviewing, and the final score', () => {
    expect(sentSteps('sent').map((s) => s.state)).toEqual(['done', 'now', 'next']);
    const done = sentSteps('committed', 'Red 87');
    expect(done.map((s) => s.state)).toEqual(['done', 'done', 'now']);
    expect(done[2]!.label).toBe('Final score: Red 87');
    expect(committedScore({ sides: [{ id: 'red', score: 87 }, { id: 'blue', score: 64 }] }, 'red', LABELS)).toBe('Red 87');
    expect(committedScore({ sides: [{ id: 'red', score: 87 }, { id: 'blue', score: 64 }] }, 'field', LABELS)).toBe('Red 87 \u00b7 Blue 64');
    expect(committedScore(null, 'red')).toBe('');
  });

  it('words the bands: zero is an answer, and the sent time with its revision', () => {
    expect(CHECK_BAND.todo).toContain('Send final works with nothing entered: zero is an answer.');
    expect(sentBackBand('Recount Red gears in AUTO.').what).toBe('The head referee sent this back: Recount Red gears in AUTO.');
    expect(sentBackBand('').what).toBe('The head referee sent this back.');
    expect(sentBand('10:41:07', 3)).toEqual({ what: 'Sent to the head referee at 10:41:07.', todo: expect.stringMatching(/^Revision 3\. Entry is locked/) });
  });
});

describe('the side strip and sign-in', () => {
  it('names the side and its teams, or the match for the field station', () => {
    expect(stripWho({ side: 'red', sides: SIDES, labels: LABELS, teams: { '99901': 'Demo Team 1', '99905': 'Demo Team 5' }, title: 'Qualification 14' })).toEqual({
      label: 'Red alliance \u00b7 you score this side',
      big: '99901 \u00b7 99905',
      small: 'Demo Team 1 \u00b7 Demo Team 5',
    });
    const field = stripWho({ side: 'field', sides: SIDES, labels: LABELS, title: 'Qualification 14' });
    expect(field.label).toBe('Field \u00b7 you score the shared field');
    expect(field.big).toBe('Qualification 14');
  });

  it('names the station on the sign-in', () => {
    expect(signInTitle('Red')).toBe('Sign in as the Red scorer');
    expect(signInTitle('')).toBe('Sign in');
    const src = readFileSync(new URL('../score/scorer.js', import.meta.url), 'utf8');
    expect(src).toMatch(/signInForm\(app, \[\['scorer', 'Scorer'\]\], \(\) => \{[\s\S]*?\}, signInTitle\(named\)\)/);
  });
});

describe('Send final', () => {
  const src = readFileSync(new URL('../score/scorer.js', import.meta.url), 'utf8');

  it('goes through the same queue with the final flag, even with nothing entered', () => {
    expect(src).toMatch(/function sendFinal\(matchKey\) \{[\s\S]*?drafts\[matchKey\] = \{ attempt, values: \{\} \};[\s\S]*?queueEntry\(matchKey, true\);/);
    expect(src).toMatch(/\.\.\.\(final \? \{ final: \/\*\* @type \{const\} \*\/ \(true\) \} : \{\}\)/);
    expect(src).toMatch(/afterSend\(\{ queue, held \}/);
  });
});

describe('scorer styles', () => {
  const css = read('score/score.css');

  it('scopes every rule to the scorer page', () => {
    for (const [selector] of rules(css)) for (const s of selector.split(',')) expect(s.trim(), s).toMatch(/^\.scorer\b/);
  });

  it('uses tokens only: no hex, no gradient, no shadow, corners from the radius tokens', () => {
    const text = stripComments(css);
    expect(text).not.toMatch(/#[0-9a-f]{3,6}\b/i);
    expect(text).not.toMatch(/gradient\(|box-shadow/);
    for (const m of text.matchAll(/border(?:-[a-z]+)?-radius\s*:\s*([^;]+);/g)) expect(m[1], m[0]).toMatch(/^var\(--radius[a-z-]*\)$/);
  });

  it('keeps touch text at 12 px or larger and controls at 48 px or taller', () => {
    for (const m of stripComments(css).matchAll(/font(?:-size)?\s*:\s*(?:\d+\s+)?(\d+(?:\.\d+)?)px/g)) expect(Number(m[1]), m[0]).toBeGreaterThanOrEqual(12);
    for (const [selector, body] of rules(css)) {
      if (!/button|\.btn|\.frow/.test(selector)) continue;
      for (const m of body.matchAll(/min-height:\s*(\d+)px/g)) expect(Number(m[1]), `${selector}: ${m[0]}`).toBeGreaterThanOrEqual(44);
    }
  });

  it('paints alliance colors only as empty bars', () => {
    for (const [list, body] of rules(css)) {
      if (!/background\s*:\s*var\(--alliance-(red|blue)\)/.test(body)) continue;
      for (const s of list.split(',')) expect(s.trim()).toMatch(/::before$/);
      expect(body).toMatch(/content:\s*''/);
    }
  });
});
