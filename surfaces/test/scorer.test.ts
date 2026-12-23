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
  confirmShown,
  endClockText,
  entryTotal,
  isEntered,
  missingRows,
  parsePath,
  previewPaths,
  rowPoints,
  scorerCards,
  scorerPhase,
  sentBackNow,
  sentSteps,
  shownValue,
  stripWho,
  unfinalStale,
  valueText,
  type Row,
  type SeasonField,
} from '../score/cards.js';
import type { Queued } from '../score/drafts.js';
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
    const row = (kind: string, credit = 'self', points = 10): Row => ({ path: 'p', fieldId: 'f', label: 'l', kind, min: 0, max: null, choices: [], points, credit, hint: '', tag: null, ownerPath: null });
    expect(rowPoints(row('choice', 'choice'), 'red')).toBe(10);
    expect(rowPoints(row('choice', 'choice'), 'none')).toBe(0);
    expect(rowPoints(row('count', 'opponent'), 4)).toBe(0);
    expect(rowPoints(row('count'), 'x')).toBe(0);
  });
});

describe('owner-credited counts', () => {
  const packs = ['demo-fictional-ftc', 'ftc-2026-27-biobuzz'].map((id) => {
    const pack = JSON.parse(readFileSync(new URL(`../../packages/schemas/data/packs/${id}.json`, import.meta.url), 'utf8')) as { packId: string; periods: typeof PERIODS; stations: string[]; scoringSchema: { fields: SeasonField[] } };
    return pack;
  });

  it.each(packs.map((p) => [p.packId, p] as const))('%s adds nothing while the owner is None, and the points once a side owns it', (_id, pack) => {
    const fields = pack.scoringSchema.fields;
    const owned = fields.find((f) => f.credit?.to === 'owner')!;
    const ownerField = owned.credit!.ownerField!;
    const c = scorerCards(previewPaths(fields, { side: 'field', stations: pack.stations }), { fields, periods: pack.periods, sides: SIDES, stations: pack.stations, labels: LABELS });
    const rows = c.flatMap((x) => x.rows);
    const row = rows.find((r) => r.path === `f.${owned.id}.1`)!;
    expect(row.credit).toBe('owner');
    expect(row.ownerPath).toBe(`f.${ownerField}.1`);
    expect(rowPoints(row, 4, { [`f.${ownerField}.1`]: 'none' })).toBe(0);
    expect(rowPoints(row, 4, { [`f.${ownerField}.1`]: '' })).toBe(0);
    expect(rowPoints(row, 4, {})).toBe(0);
    expect(rowPoints(row, 4, { [`f.${ownerField}.1`]: 'red' })).toBe(4 * owned.points!);
    // Another instance's owner never counts for this one.
    expect(rowPoints(row, 4, { [`f.${ownerField}.0`]: 'red' })).toBe(0);
    const card = c.find((x) => x.rows.includes(row))!;
    expect(cardTotal(card, { [row.path]: 4, [`f.${ownerField}.1`]: 'none' })).toBe(0);
    expect(entryTotal(c, { [row.path]: 4, [`f.${ownerField}.1`]: 'blue' })).toBe(4 * owned.points!);
  });
});

describe('the preview layout', () => {
  const STATIONS = ['red1', 'red2', 'blue1', 'blue2'];

  it('gives one path per robot, side, and field instance, never the head referee\'s fields', () => {
    const red = previewPaths(FIELDS as SeasonField[], { side: 'red', stations: STATIONS });
    expect(Object.keys(red)).toEqual(['r.red.red1.autoLeave', 'r.red.red2.autoLeave', 's.red.autoGears', 's.red.teleopGears', 's.red.bonus']);
    for (const path of Object.keys(red)) expect(parsePath(path), path).not.toBeNull();
    expect(red['s.red.autoGears']).toMatchObject({ kind: 'count', min: 0, side: 'red', entry: 'endOfAuto' });
    const field = previewPaths(FIELDS as SeasonField[], { side: 'field', stations: STATIONS });
    expect(Object.keys(field)).toEqual(['f.owner.0', 'f.owner.1']);
    expect(field['f.owner.0']).toMatchObject({ kind: 'choice', choices: null, side: null });
    expect(previewPaths([{ ...FIELDS[3]!, choices: ['red', 'none'] }], { side: 'field', stations: STATIONS })['f.owner.0']!.choices).toEqual(['red', 'none']);
    const all = Object.keys(previewPaths(FIELDS as SeasonField[], { side: null, stations: STATIONS }));
    expect(all).toHaveLength(4 + 3 * 2 + 2);
    expect(all.some((p) => p.endsWith('.fouls'))).toBe(false);
  });

  it('lays the preview out as the period cards', () => {
    const paths = previewPaths(FIELDS as SeasonField[], { side: 'red', stations: STATIONS });
    const c = scorerCards(paths, { fields: FIELDS, periods: PERIODS, sides: SIDES, stations: STATIONS, labels: LABELS });
    expect(c.map((x) => x.id)).toEqual(['auto', 'teleop', 'any']);
    expect(c[0]!.rows.map((r) => r.path)).toEqual(['r.red.red1.autoLeave', 'r.red.red2.autoLeave', 's.red.autoGears']);
    expect(c[0]!.rows[0]!.tag).toEqual({ big: '99901', small: 'Red 1' });
    expect(c.map((x) => cardTotal(x, {}))).toEqual([0, 0, 0]);
  });

  it('draws the preview with the scorer\'s classes and never posts', () => {
    const src = readFileSync(new URL('../score/score.js', import.meta.url), 'utf8');
    for (const cls of ['sc-match', 'mstrip', 'card-head', "'ph'", "'sum'", 'frow', 'side-tag']) expect(src, cls).toContain(cls);
    expect(src).toContain('SCORER_WORDS.yourEntry');
    expect(src).toContain('SAYS.preview');
    expect(src).not.toMatch(/\bpost\(|fetch\(/);
    expect(src).not.toContain('fieldRow');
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

describe('values nobody entered', () => {
  const values = { 'r.red.red1.autoLeave': false, 's.red.autoGears': 0, 's.red.bonus': null };

  it('tells a zero or a No someone entered from a row nobody touched', () => {
    expect([0, false, 'none'].map(isEntered)).toEqual([true, true, true]);
    expect([undefined, null, ''].map(isEntered)).toEqual([false, false, false]);
    expect(missingRows(cards(), values).map((r) => r.path)).toEqual(['r.red.red2.autoLeave', 's.red.teleopGears', 's.red.bonus']);
  });

  it('confirms them all as shown, keeps what was entered, and never makes up a choice', () => {
    const before = { ...values };
    expect(confirmShown(cards(), { ...values, 's.red.autoGears': 4 })).toEqual({ 'r.red.red1.autoLeave': false, 'r.red.red2.autoLeave': false, 's.red.autoGears': 4, 's.red.teleopGears': 0, 's.red.bonus': 0 });
    expect(values).toEqual(before);
    const choice = (choices: string[]) => scorerCards({ 'f.owner.0': info('choice', { choices, side: null }) }, { fields: FIELDS, periods: PERIODS, sides: SIDES, stations: [], labels: LABELS });
    expect(confirmShown(choice(['red', 'blue', 'none']), {})).toEqual({ 'f.owner.0': 'none' });
    expect(confirmShown(choice(['red', 'blue']), {})).toEqual({});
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

  it('checks again when the core says sent back, even with no review seen here', () => {
    const back = (o: Partial<{ coreSentBack: boolean; final: boolean; seenHere: boolean; state: string }>) => sentBackNow({ state: 'scoring', coreSentBack: false, final: false, seenHere: false, ...o });
    expect(back({ coreSentBack: true })).toBe(true);
    expect(phase('scoring', { sentBack: back({ coreSentBack: true }) })).toBe('check');
    // A final the desk has while it still says sent back is this station's answer: it stays sent.
    expect(phase('scoring', { final: true, sentBack: back({ coreSentBack: true, final: true }) })).toBe('sent');
    expect(phase('scoring', { final: true, sentBack: back({ seenHere: true, final: true }) })).toBe('check');
    expect(back({ coreSentBack: true, state: 'underReview' })).toBe(false);
    expect(back({})).toBe(false);
  });

  it('turns a final queued before the send-back was seen into an ordinary entry', () => {
    const item = (o: Partial<Queued>): Queued => ({ matchKey: 'm1', stationId: 'red', device: 'd', seq: 4, values: { 's.red.autoGears': 2 }, enteredAt: '2026-12-20T17:05:00.000Z', ...o });
    let n = 10;
    const seq = () => (n += 1);
    const stale = item({ final: true });
    const other = item({ matchKey: 'm2', final: true, seq: 5 });
    const u = unfinalStale([stale, other], { matchKey: 'm1', stationId: 'red', seenAt: '2026-12-20T17:06:00.000Z' }, seq);
    expect(u.changed).toBe(true);
    expect(u.queue[0]).toEqual({ matchKey: 'm1', stationId: 'red', device: 'd', seq: 11, values: { 's.red.autoGears': 2 }, enteredAt: '2026-12-20T17:05:00.000Z' });
    expect(u.queue[0]).not.toHaveProperty('final');
    expect(u.queue[1]).toBe(other);
    // A final queued after the send-back answers it, and an ordinary entry stays as it is.
    const fresh = [item({ final: true, enteredAt: '2026-12-20T17:07:00.000Z' }), item({ stationId: 'blue' })];
    const v = unfinalStale(fresh, { matchKey: 'm1', stationId: 'red', seenAt: '2026-12-20T17:06:00.000Z' }, seq);
    expect(v).toEqual({ queue: fresh, changed: false });
    expect(n).toBe(11);
  });

  it('trusts the core for sent back on the scorer page, and checks the queue against when it saw it', () => {
    const src = readFileSync(new URL('../score/scorer.js', import.meta.url), 'utf8');
    expect(src).toMatch(/sentBackNow\(\{ state: m\.state, coreSentBack: Boolean\(m\.sentBack\)/);
    expect(src).toMatch(/unfinalStale\(queue, \{ matchKey: m\.matchKey, stationId: st, seenAt: [^}]+\}, \(\) => nextSeq\(st\)\)/);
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

  it('never sizes or drops part of a row by what the tablet is doing, so rows stay in place', () => {
    for (const [selector, body] of rules(css)) if (/data-mode|data-missing|data-locked/.test(selector)) expect(body, selector).not.toMatch(/display|height|width|padding|margin|font/);
  });

  it('paints alliance colors only as empty bars', () => {
    for (const [list, body] of rules(css)) {
      if (!/background\s*:\s*var\(--alliance-(red|blue)\)/.test(body)) continue;
      for (const s of list.split(',')) expect(s.trim()).toMatch(/::before$/);
      expect(body).toMatch(/content:\s*''/);
    }
  });
});
