/**
 * Head referee words and the commit sheet (audit medium 21 and 29): the
 * first tap on Commit opens a sheet; only the sheet commits. Also the match
 * picker, the band over the review, the differences, the fouls grid, the
 * stations table, and the breakdown.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DQ_WORDS,
  SCORES_CHANGED,
  andList,
  choiceOptions,
  commitAction,
  commitSummary,
  dqLabel,
  foulReason,
  leadWords,
  parsePath,
  pathWords,
  pickerLabel,
  refBreakdown,
  refCells,
  returnWords,
  reviewBand,
  settleReason,
  settledLine,
  stateWord,
  stationRow,
  valueWord,
  whatLine,
} from '../ref/review-words.js';

const side = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);
const LABELS = [
  { id: 'red', label: 'Red' },
  { id: 'blue', label: 'Blue' },
];
const FIELDS = [
  { id: 'teleopGears', label: 'Gears scored in TELEOP', scope: 'side', kind: 'count', period: 'teleop', entry: 'endOfMatch', points: 2, credit: { to: 'self' } },
  { id: 'park', label: 'Parked at the end', scope: 'robot', kind: 'boolean', period: 'teleop', entry: 'endOfMatch', points: 5, credit: { to: 'self' } },
  { id: 'planterOwner', label: 'Planter owner', scope: 'field', kind: 'choice', period: 'teleop', entry: 'endOfMatch', points: 0, credit: { to: 'choice' }, choices: ['red', 'blue', 'none'] },
  { id: 'minorFouls', label: 'Minor fouls committed', scope: 'side', kind: 'count', period: 'any', entry: 'headReferee', points: 5, credit: { to: 'opponent' } },
  { id: 'majorFouls', label: 'Major fouls committed', scope: 'side', kind: 'count', period: 'any', entry: 'headReferee', points: 15, credit: { to: 'opponent' } },
];
const PERIODS = [
  { id: 'auto', label: 'AUTO' },
  { id: 'teleop', label: 'TELEOP' },
];

describe('review words', () => {
  it('names states in words', () => {
    expect(stateWord('underReview')).toBe('Under review');
    expect(stateWord('aborted')).toBe('Stopped');
    expect(stateWord('somethingNew')).toBe('somethingNew');
  });

  it('labels the disqualify buttons both ways, and asks twice', () => {
    expect(dqLabel('99907', false)).toBe('Disqualify 99907');
    expect(dqLabel('99907', true)).toBe('\u2715 99907 disqualified');
    expect(DQ_WORDS.ask('99907')).toBe('Disqualify 99907?');
    expect(DQ_WORDS.sure).toContain('0 points and 0 ranking points');
  });

  it('names a match in the picker by its title and state, never by its key', () => {
    expect(pickerLabel({ matchKey: 'q-14', state: 'underReview', title: 'Qualification 14' })).toBe('Qualification 14, under review');
    expect(pickerLabel({ matchKey: 'q-14', state: 'committed' }, 'Qualification 14')).toBe('Qualification 14, committed');
    const bare = pickerLabel({ matchKey: 'q-14', state: 'running' });
    expect(bare).toBe('Match, running');
    expect(bare).not.toContain('q-14');
  });

  it('lists the scores, who wins, and any disqualified team on the commit sheet', () => {
    const one = commitSummary('Qualification 14', { red: 87, blue: 64 }, side, []);
    expect(one.title).toBe('Commit Qualification 14?');
    expect(one.scores).toBe('Red 87 \u00b7 Blue 64. Red wins by 23.');
    expect(one.dq).toBe('No team disqualified.');
    expect(one.note).toBe("Commit makes this the event's record. A change after this is a correction with a written reason.");
    expect([one.back, one.yes]).toEqual(['Go back', 'Yes, commit it']);
    expect(commitSummary('Qualification 2', { red: 40, blue: 40 }, side, []).scores).toBe('Red 40 \u00b7 Blue 40. Tied.');
    expect(commitSummary('Qualification 2', { red: 40, blue: 39 }, side, ['99907']).dq).toBe('Disqualified: 99907. That team gets 0 points and 0 ranking points for this match.');
  });

  it('says on the commit sheet that a disqualified alliance loses a playoff match', () => {
    expect(commitSummary('Final 1', { red: 12, blue: 4 }, side, ['99907'], ['red']).scores).toBe('Red 12 \u00b7 Blue 4. Blue wins by disqualification.');
    expect(commitSummary('Final 1', { red: 12, blue: 4 }, side, ['99907', '99908'], ['red', 'blue']).scores).toBe('Red 12 \u00b7 Blue 4. Tied, both sides disqualified.');
    // The disqualified side had lost on points already.
    expect(commitSummary('Final 1', { red: 12, blue: 4 }, side, ['99908'], ['blue']).scores).toBe('Red 12 \u00b7 Blue 4. Red wins by 8.');
  });

  it('says who leads over the score tiles, and wins once committed', () => {
    expect(leadWords({ red: 87, blue: 64 }, side)).toEqual({ red: 'Red \u00b7 leads by 23', blue: 'Blue' });
    expect(leadWords({ red: 10, blue: 30 }, side, true)).toEqual({ red: 'Red', blue: 'Blue \u00b7 wins by 20' });
    expect(leadWords({ red: 30, blue: 10 }, side, true, { winner: 'blue', tie: false })).toEqual({ red: 'Red', blue: 'Blue \u00b7 wins by disqualification' });
    expect(leadWords({ red: 30, blue: 10 }, side, true, { winner: null, tie: true })).toEqual({ red: 'Red \u00b7 tied', blue: 'Blue \u00b7 tied' });
    expect(leadWords({ red: 30, blue: 30 }, side, true, { winner: 'blue', tie: false, reason: 'tiebreak', criterion: 'tower points' })).toEqual({ red: 'Red', blue: 'Blue \u00b7 wins on tower points' });
    expect(commitSummary('Playoff match 1', { red: 30, blue: 30 }, side, [], [], [], { winner: 'blue', criterion: 'tower points' }).scores).toBe('Red 30 \u00b7 Blue 30. Tied. Blue wins on tower points.');
    expect(leadWords({ red: 5, blue: 5 }, side)).toEqual({ red: 'Red \u00b7 tied', blue: 'Blue \u00b7 tied' });
  });

  it('writes no Winner and no dashes', () => {
    const all = JSON.stringify([
      commitSummary('Qualification 1', { red: 1, blue: 2 }, side, ['99901']),
      SCORES_CHANGED,
      dqLabel('1', true),
      dqLabel('1', false),
      DQ_WORDS,
      leadWords({ red: 1, blue: 2 }, side, true),
    ]);
    expect(all).not.toMatch(/Winner|[\u2013\u2014]/);
  });
});

describe('the review band', () => {
  const base = { committed: false, missing: [], unsettled: [], settled: 0, lostUnset: [], blockers: [], counts: { sentFinal: 4, stations: 4 }, notFinal: [] };

  it('names the two stations that differ on one value', () => {
    const b = reviewBand({ ...base, unsettled: [{ stations: ['Red 1', 'Red 2'] }], blockers: ['x'] });
    expect(b).toEqual({ tone: 'warn', icon: 'bang', what: 'One value differs between Red 1 and Red 2.', todo: 'Settle it, then commit. Everything else agrees.' });
    expect(reviewBand({ ...base, unsettled: [{ stations: ['A'] }, { stations: ['B'] }], blockers: ['x', 'y'] }).what).toBe('Two values differ between stations.');
  });

  it('waits for a station first, then a lost station, and says go when nothing blocks', () => {
    expect(reviewBand({ ...base, missing: ['Blue 2'], unsettled: [{ stations: ['Red 1', 'Red 2'] }] }).what).toBe('Waiting for Blue 2 to send final.');
    expect(reviewBand({ ...base, lostUnset: [{ station: 'Field scorer', count: 3 }], blockers: ['x'] }).what).toBe('Field scorer was marked lost: 3 of its values are not set.');
    expect(reviewBand({ ...base, settled: 1 })).toEqual({ tone: 'go', icon: 'check', what: 'All four stations sent final. Ready to commit.', todo: 'The one difference is settled.' });
  });

  it('counts only finals that were sent, names the lost stations, and says when part of a count will stand', () => {
    const lost = [{ station: 'Red scorer', part: true }, { station: 'Blue scorer', part: true }, { station: 'Field scorer', part: false }];
    expect(reviewBand({ ...base, counts: { sentFinal: 0, stations: 3 }, lost })).toEqual({
      tone: 'warn',
      icon: 'bang',
      what: '0 of 3 stations sent final. Ready to commit.',
      todo: 'Red scorer, Blue scorer, and Field scorer were marked lost. The part Red scorer and Blue scorer sent will stand.',
    });
    expect(reviewBand({ ...base, counts: { sentFinal: 2, stations: 3 }, lost: [lost[2]!] }).todo).toBe('Field scorer was marked lost.');
  });

  it('never says ready beside a fouls check or values that are still open', () => {
    expect(reviewBand({ ...base, foulsOpen: true, notEntered: 24 })).toEqual({ tone: 'warn', icon: 'bang', what: 'All four stations sent final. Fouls are not checked. 24 values were not entered.', todo: '' });
    expect(reviewBand({ ...base, notEntered: 1 }).what).toBe('All four stations sent final. 1 value was not entered.');
    expect(reviewBand({ ...base, foulsOpen: false, notEntered: 0 }).what).toBe('All four stations sent final. Ready to commit.');
    // Also when a station was marked lost.
    expect(reviewBand({ ...base, counts: { sentFinal: 2, stations: 3 }, lost: [{ station: 'Field scorer', part: false }], foulsOpen: true })).toEqual({ tone: 'warn', icon: 'bang', what: '2 of 3 stations sent final. Fouls are not checked.', todo: 'Field scorer was marked lost.' });
    // Practice is no record, so nobody checks its fouls.
    expect(reviewBand({ ...base, foulsOpen: true, practice: true }).tone).toBe('go');
  });

  it('does not say that no values differed', () => {
    expect(reviewBand(base)).toEqual({ tone: 'go', icon: 'check', what: 'All four stations sent final. Ready to commit.', todo: '' });
    expect(reviewBand({ ...base, counts: { sentFinal: 2, stations: 2 }, settled: 2 })).toMatchObject({ what: 'Both stations sent final. Ready to commit.', todo: 'Both differences are settled.' });
  });

  it('waits for a station that has an entry but has not sent final', () => {
    const b = reviewBand({ ...base, counts: { sentFinal: 3, stations: 4 }, notFinal: ['Blue 2'], blockers: ['x'] });
    expect(b).toEqual({ tone: 'warn', icon: 'bang', what: 'Waiting for Blue 2 to send final.', todo: 'Ask the scorer to send final, or mark the station lost with a reason.' });
  });

  it('names a station with nothing sent and one with no final together', () => {
    const b = reviewBand({ ...base, counts: { sentFinal: 0, stations: 3 }, missing: ['Blue scorer', 'Field scorer'], notFinal: ['Red scorer'], blockers: ['x'] });
    expect(b.what).toBe('Waiting for Blue scorer, Field scorer, and Red scorer to send final.');
    expect(commitAction({ unsettled: 0, missing: ['Blue scorer', 'Field scorer'], notFinal: ['Red scorer'], lostUnset: 0, blockers: 1, pending: 0 }).label).toBe('Waiting for 3 stations to send final');
  });

  it('in practice, notes the stations that have not sent final, without blocking', () => {
    const b = reviewBand({ ...base, counts: { sentFinal: 3, stations: 4 }, notFinal: ['Blue 2'], practice: true });
    expect(b.tone).toBe('info');
    expect(b.what).toBe('3 of 4 stations sent final.');
    expect(b.todo).toContain('Blue 2 has not sent final.');
  });

  it('says committed once the result is the record', () => {
    expect(reviewBand({ ...base, committed: true }).what).toBe('Committed. This result is now the event record.');
    expect(reviewBand({ ...base, committed: true, practice: true })).toEqual({ tone: 'go', icon: 'check', what: 'Committed. Practice only, it does not count.', todo: '' });
  });

  it('says a commit did not finish, and whether the score is saved', () => {
    expect(reviewBand({ ...base, unfinished: true })).toEqual({ tone: 'warn', icon: 'bang', what: 'The commit did not finish, so no score is saved.', todo: 'Check any disqualified team below, then commit it again.' });
    expect(reviewBand({ ...base, committed: true, unfinished: true })).toEqual({ tone: 'warn', icon: 'bang', what: 'The score is saved, but the commit did not finish.', todo: 'Commit it again to bring the rankings or the bracket up to date.' });
  });

  it('puts what blocks the commit on the commit button', () => {
    const none = { unsettled: 0, missing: [], lostUnset: 0, blockers: 0, pending: 0 };
    expect(commitAction({ ...none, unsettled: 1, blockers: 1 })).toEqual({ label: 'Settle 1 difference to commit', ready: false });
    expect(commitAction({ ...none, unsettled: 2, blockers: 2 }).label).toBe('Settle 2 differences to commit');
    expect(commitAction({ ...none, missing: ['Blue 2'], blockers: 1 })).toEqual({ label: 'Waiting for Blue 2 to send final', ready: false });
    // The same order as the band: a missing station before a difference.
    expect(commitAction({ ...none, missing: ['Blue 2'], unsettled: 1, blockers: 2 }).label).toBe('Waiting for Blue 2 to send final');
    expect(commitAction({ ...none, notFinal: ['Red scorer'], blockers: 1 })).toEqual({ label: 'Waiting for Red scorer to send final', ready: false });
    expect(commitAction({ ...none, notFinal: ['Red scorer', 'Blue scorer'], blockers: 1 })).toEqual({ label: 'Waiting for 2 stations to send final', ready: false });
    expect(commitAction({ ...none, pending: 1 }).ready).toBe(false);
    expect(commitAction(none)).toEqual({ label: 'Commit score', ready: true });
    expect(commitAction({ ...none, blockers: 1 })).toEqual({ label: 'Commit score', ready: false });
  });

  it('joins names in plain English', () => {
    expect(andList(['A'])).toBe('A');
    expect(andList(['A', 'B'])).toBe('A and B');
    expect(andList(['A', 'B', 'C'])).toBe('A, B, and C');
  });
});

describe('values in words', () => {
  const ctx = { fields: FIELDS, periods: PERIODS, labels: LABELS };

  it('reads a path as the field, its period, and whose it is', () => {
    expect(parsePath('r.red.red1.park')).toEqual({ kind: 'robot', side: 'red', station: 'red1', field: 'park', instance: null });
    expect(whatLine(pathWords('s.red.teleopGears', ctx))).toBe('Gears scored in TELEOP \u00b7 Red');
    expect(whatLine(pathWords('r.blue.blue2.park', ctx))).toBe('Parked at the end \u00b7 TELEOP \u00b7 Blue 2');
    expect(whatLine(pathWords('r.blue.blue2.park', { ...ctx, team: '99904' }))).toBe('99904 \u00b7 Parked at the end \u00b7 TELEOP \u00b7 Blue 2');
    expect(whatLine(pathWords('f.planterOwner.0', ctx))).toBe('Planter owner \u00b7 TELEOP');
    expect(pathWords('x.unknown', { ...ctx, fallback: 'Red: something' }).label).toBe('Red: something');
  });

  it('builds a choice from the pack choices with None once, never an added option', () => {
    const options = choiceOptions(['red', 'blue', 'none'], LABELS);
    expect(options).toEqual([
      { value: 'red', label: 'Red' },
      { value: 'blue', label: 'Blue' },
      { value: 'none', label: 'None' },
    ]);
    expect(options.filter((o) => o.label === 'None')).toHaveLength(1);
  });

  it('says a value as Yes, No, a side, or a number', () => {
    expect(valueWord(true, 'boolean', LABELS)).toBe('Yes');
    expect(valueWord(false, 'boolean', LABELS)).toBe('No');
    expect(valueWord('blue', 'choice', LABELS)).toBe('Blue');
    expect(valueWord('none', 'choice', LABELS)).toBe('None');
    expect(valueWord(8, 'count', LABELS)).toBe('8');
    expect(valueWord(null, 'count', LABELS)).toBe('Not set');
  });

  it('writes the settled receipt and the logged reasons, inside the core limit', () => {
    expect(settledLine({ label: 'Gears planted, high', owner: 'Red' }, '8', '10:41:52')).toBe('Gears planted, high, Red: settled at 8 by the head referee at 10:41:52.');
    const why = settleReason('Gears scored in TELEOP \u00b7 TELEOP \u00b7 Red', [{ who: 'Red 1', value: '8' }, { who: 'Red 2', value: '7' }], '8');
    expect(why).toBe('Settled a difference on Gears scored in TELEOP \u00b7 TELEOP \u00b7 Red: Red 1 said 8, Red 2 said 7. Set to 8.');
    expect(settleReason('x'.repeat(300), [], '1').length).toBeLessThanOrEqual(200);
    expect(foulReason('Minor fouls committed by Blue', 1)).toBe('Minor fouls committed by Blue: 1 added on the head referee panel.');
    expect(foulReason('Minor fouls committed by Blue', -2)).toBe('Minor fouls committed by Blue: 2 taken off on the head referee panel.');
  });
});

describe('the fouls grid', () => {
  const paths = {
    's.red.teleopGears': { label: 'Red: Gears', kind: 'count', side: 'red', entry: 'endOfMatch' },
    's.red.minorFouls': { label: 'Red: Minor fouls committed', kind: 'count', side: 'red', entry: 'headReferee', min: 0, max: null },
    's.red.majorFouls': { label: 'Red: Major fouls committed', kind: 'count', side: 'red', entry: 'headReferee', min: 0, max: null },
    's.blue.minorFouls': { label: 'Blue: Minor fouls committed', kind: 'count', side: 'blue', entry: 'headReferee', min: 0, max: null },
    's.blue.majorFouls': { label: 'Blue: Major fouls committed', kind: 'count', side: 'blue', entry: 'headReferee', min: 0, max: null },
  };

  it('lays the head referee values out two by two, each count under the side that broke the rule', () => {
    const cells = refCells(paths, FIELDS, ['red', 'blue'], LABELS);
    expect(cells.map((c) => [c.path, c.side, c.label, c.hint])).toEqual([
      ['s.red.minorFouls', 'red', 'Minor fouls committed by Red', 'Blue gets 5 points each'],
      ['s.blue.minorFouls', 'blue', 'Minor fouls committed by Blue', 'Red gets 5 points each'],
      ['s.red.majorFouls', 'red', 'Major fouls committed by Red', 'Blue gets 15 points each'],
      ['s.blue.majorFouls', 'blue', 'Major fouls committed by Blue', 'Red gets 15 points each'],
    ]);
  });
});

describe('the stations table and the breakdown', () => {
  const at = () => '10:41:07';

  it('says where each tablet is and when it sent final', () => {
    expect(stationRow({ lastSeenMsAgo: 900 }, { rev: 3, final: true, enteredAt: '2027-02-06T18:41:07Z' }, undefined, at)).toEqual({ tablet: { ok: true, text: 'Here' }, entry: 'Sent', sent: '10:41:07' });
    expect(stationRow({ lastSeenMsAgo: 14_000 }, { rev: 2 }, undefined, at).sent).toBe('Not sent');
    expect(stationRow({ lastSeenMsAgo: 34_000 }, undefined, undefined, at).tablet).toEqual({ ok: false, text: 'Asleep, last seen 34 s ago' });
    expect(stationRow({ lastSeenMsAgo: 1_682_000 }, undefined, undefined, at).tablet.text).toBe('Asleep, last seen 28 min ago');
    expect(stationRow({ lastSeenMsAgo: null }, undefined, 'Battery died.', at)).toEqual({ tablet: { ok: false, text: 'Not signed in' }, entry: 'Marked lost', sent: 'Not sent' });
    // A lost station that sent part of its count is never shown as only a revision.
    expect(stationRow({ lastSeenMsAgo: 900 }, { rev: 1 }, 'Battery died.', at, { entered: 2, total: 6 }).entry).toBe('Marked lost. What it sent stands, 2 of 6 entered');
  });

  it('lists points by period, the penalty points earned, then the total', () => {
    const parts = {
      red: [
        { period: 'auto', points: 22 },
        { period: 'teleop', points: 41 },
        { period: 'penalty', points: 10 },
      ],
      blue: [
        { period: 'auto', points: 18 },
        { period: 'teleop', points: 32 },
        { period: 'penalty', points: 0 },
      ],
    };
    const view = refBreakdown(parts, { red: 73, blue: 50 }, { periods: PERIODS });
    expect(view?.sides).toEqual(['red', 'blue']);
    expect(view?.rows.map((r) => [r.label, r.values.red, r.values.blue, r.total])).toEqual([
      ['AUTO', '22', '18', false],
      ['TELEOP', '41', '32', false],
      ['Penalty points earned', '+10', '+0', false],
      ['Total', '73', '50', true],
    ]);
    expect(refBreakdown({}, { red: 0, blue: 0 }, null)).toBeNull();
  });
});

describe('referee.js', () => {
  const src = readFileSync(new URL('../ref/referee.js', import.meta.url), 'utf8');
  it('posts a commit only from the sheet', () => {
    const posts = [...src.matchAll(/\/api\/review\/commit/g)];
    expect(posts).toHaveLength(1);
    const sheet = src.slice(src.indexOf('function commitSheet'));
    expect(sheet).toContain('/api/review/commit');
  });
  it('asks what the scorers should check before it sends a match back, and posts the reason', () => {
    const posts = [...src.matchAll(/\/api\/review\/return/g)];
    expect(posts).toHaveLength(1);
    const sheet = src.slice(src.indexOf('function returnSheet'));
    expect(sheet).toContain("post('/api/review/return', { matchKey, reason })");
    expect(returnWords('Qualification 14')).toMatchObject({ title: 'Send Qualification 14 back to the scorers?', label: 'What should the scorers check?' });
  });
  it('keeps the sheet a group under the emergency band, never a modal dialog', () => {
    expect(src).toContain("class: 'fs-confirm', role: 'group'");
    expect(src).not.toContain("role: 'alertdialog'");
    expect(src).toContain("document.getElementById('commit-title')?.focus()");
    expect(src).not.toMatch(/showModal|<dialog/);
    // The sheet and its scrim sit under the bar (20) and the emergency band (19).
    const css = readFileSync(new URL('../ref/ref.css', import.meta.url), 'utf8');
    for (const sel of ['.scrim', '.fs-work .fs-confirm']) {
      const rule = new RegExp(`${sel.replace(/\./g, '\\.')} \\{[^}]*z-index:\\s*(\\d+)`).exec(css);
      expect(Number(rule?.[1]), sel).toBeLessThan(19);
    }
  });
  it('builds choices as a segmented control, never a select with an added None', () => {
    const control = src.slice(src.indexOf('function control('), src.indexOf('function render('));
    expect(control).toContain('segmented(choiceOptions(');
    expect(control).not.toContain("h('select'");
    expect(src).not.toMatch(/'None'\]/);
  });
  it('never puts a raw match key in the picker', () => {
    const picker = src.slice(src.indexOf("h('select', { 'aria-label': 'Match' }"), src.indexOf('pick.value = chosen'));
    expect(picker).toContain('pickerLabel(c,');
    expect(picker).not.toMatch(/: c\.matchKey\}/);
  });
});
