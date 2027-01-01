import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { blankEvent, initialState, settingRows, type EventRules, type SettingRow } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { newField, typedFields } from '../src/pages/Event.js';
import { AreaPage, Footer, Hub, breakRows, publishedEach } from '../src/pages/event/EventSettingsPages.js';
import { typedValue } from '../src/pages/event/NumberPad.js';
import { canUndo, resetList, undoStep, undoWords, withDraft, type Rules } from '../src/pages/event/rules.js';
import { GoalLine } from '../src/pages/event/SettingLine.js';

const pack = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'packages', 'schemas', 'data', 'packs', 'frc-2026-rebuilt.json'), 'utf8')) as SeasonPack;
const event = { ...blankEvent(), eventKey: 'fixture', name: 'Fixture scrimmage', programId: 'frc', seasonPackId: pack.packId, startDate: '2027-02-06', endDate: '2027-02-06' };
const rowsOf = (rules?: EventRules): SettingRow[] => settingRows(pack, event, rules, initialState());
const nothing = () => undefined;

describe('the Event page', () => {
  it('gives a new field a number and a name that no field has', () => {
    const fields = blankEvent().fields;
    expect(newField(fields)).toEqual({ fieldId: '2', label: 'Field 2' });
    expect(newField([{ fieldId: '2', label: 'field 1' }])).toEqual({ fieldId: '3', label: 'Field 3' });
  });

  it('keeps only the typed names of the fields once the schedule is published', () => {
    const [now, typed] = [[{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'Field 2' }], [{ fieldId: '1', label: 'Gym' }, { fieldId: '3', label: 'Field 3' }]];
    expect(typedFields(now, typed, true)).toBe(typed);
    expect(typedFields(now, typed, false)).toEqual([{ fieldId: '1', label: 'Gym' }, { fieldId: '2', label: 'Field 2' }]);
  });

  it('names each part with what was changed in it', () => {
    const html = renderToStaticMarkup(<Hub rows={rowsOf({ 'points.teleopFuel': 2, 'goal.energized': 60 })} event={event} system="All-in-one" open={nothing} unsaved={false} footer={null} />);
    for (const t of ['EVENT DETAILS', 'MATCH TIMES', 'SCORING', 'ALLIANCES', 'SCHEDULE', 'PLAYOFFS', 'SCREENS', 'FIELD SYSTEM', '2 CHANGED', '3 of 3 ranking bonuses']) expect(html).toContain(t);
    expect(html).not.toContain('NOT SAVED');
  });

  it('counts the published matches of each team, not the setting', () => {
    const match = (n: number, more = {}) => ({ match: { matchKey: `qm${n}`, level: 'qualification', sides: [{ id: 'red', teams: ['1', '2'] }, { id: 'blue', teams: ['3', '4'], surrogates: n === 3 ? ['4'] : [] }], ...more } });
    const s = initialState();
    s.matches.byKey = { qm1: match(1), qm2: match(2), qm3: match(3), f: match(4, { fun: { title: 'x' } }) } as never;
    expect(publishedEach(s)).toBeNull();
    s.schedule.publishedLevels = ['qualification'];
    expect(publishedEach(s)).toBe(3);
    expect(renderToStaticMarkup(<Hub rows={rowsOf()} event={event} system="All-in-one" each={3} open={nothing} unsaved={false} footer={null} />)).toContain('3 matches for each team');
    expect(renderToStaticMarkup(<Hub rows={rowsOf()} event={event} system="All-in-one" each={1} open={nothing} unsaved={false} footer={null} />)).toContain('1 match for each team');
  });

  it('shows a value before it is saved, and says what undo does', () => {
    const rows = rowsOf({ 'match.autoSec': 22 });
    expect(withDraft(rows, { 'match.autoSec': 25 }).find((r) => r.key === 'match.autoSec')).toMatchObject({ words: '0:25', changed: true });
    expect(undoWords(rows, { 'match.autoSec': 20 })).toBe('AUTO, 0:22 to 0:20');
    expect(undoWords(rows, { 'event.tier': 'firstChampionship', 'goal.energized': 60 })).toBe('EVENT LEVEL, REGIONAL OR DISTRICT to FIRST CHAMP');
  });

  it('has the alliances, the pick clock and the foul record, each once', () => {
    const rows = rowsOf();
    const labels = (area: string, tab: string) => rows.filter((r) => r.area === area && r.tab === tab).map((r) => r.key);
    expect(labels('alliances', 'ALLIANCES')).toEqual(expect.arrayContaining(['selection.teamsPerAlliance', 'selection.allianceCount', 'selection.order1', 'selection.order2', 'selection.skippedCaptains']));
    expect(labels('alliances', 'PICK CLOCK')).toEqual(expect.arrayContaining(['selection.clock', 'selection.pickSec1', 'selection.pickSec2', 'selection.breakSec']));
    expect(rows.filter((r) => r.key === 'crew.foulRecord')).toMatchObject([{ area: 'scoring', tab: 'FOULS', changed: false, lockState: { open: true } }]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });

  it('resets only what is changed and open', () => {
    const rows = rowsOf({ 'points.teleopFuel': 2, 'match.autoSec': 22 }).map((r) => (r.key === 'match.autoSec' ? { ...r, lockState: { open: false, says: 'LOCKED' } } : r));
    const { back, locked } = resetList(rows);
    expect([back.map((r) => r.key), locked.map((r) => r.key)]).toEqual([['points.teleopFuel'], ['match.autoSec']]);
  });

  it('reads 130 as 1:30 on a clock and as 130 anywhere else', () => {
    expect([typedValue({ unit: 'clock' }, '130'), typedValue({ unit: 'clock' }, '45'), typedValue({ unit: 'points' }, '130'), typedValue({ unit: 'clock' }, '')]).toEqual([90, 45, 130, null]);
  });

  it('offers to put a removed bonus back, with its official number still there', () => {
    const row = rowsOf({ 'goal.energized': 'off' }).find((r) => r.key === 'goal.energized')!;
    const html = renderToStaticMarkup(<GoalLine row={row} on={{ set: nothing, type: nothing }} />);
    expect(html).toContain('NOT USED');
    expect(html).toContain('PUT BACK');
    expect(html).toContain('100');
  });

  it('shows the breaks of the bracket this event plays', () => {
    expect(breakRows(rowsOf(), { allianceCount: 4 }).every((r) => r.break!.alliances === 4)).toBe(true);
    expect(breakRows(rowsOf(), { allianceCount: null }).every((r) => r.break!.alliances === 8)).toBe(true);
  });
});

describe('undo', () => {
  it('takes back only what this page sent, not what another window changed', () => {
    const step = undoStep(rowsOf({ 'match.autoSec': 22 }), rowsOf({ 'match.autoSec': 23, 'match.teleopSec': 144 }), { 'match.autoSec': 23 })!;
    expect(step).toEqual({ words: 'AUTO, 0:23 to 0:22', values: { 'match.autoSec': 22 }, saved: { 'match.autoSec': 23 } });
    expect(canUndo(rowsOf({ 'match.autoSec': 23, 'match.teleopSec': 144 }), step)).toBe(true);
    // Somebody else set AUTO since.
    expect(canUndo(rowsOf({ 'match.autoSec': 30 }), step)).toBe(false);
    expect(undoStep(rowsOf(), rowsOf({ 'match.teleopSec': 144 }), { 'match.autoSec': 20 })).toBeNull();
  });

  it('brings the changed bonuses back with the event level', () => {
    const at = (eventTier: string, rules?: EventRules) => settingRows(pack, { ...event, eventTier }, rules, initialState());
    const step = undoStep(at('standard', { 'goal.energized': 60 }), at('districtChampionship'), { 'event.tier': 'districtChampionship' })!;
    expect(step.values).toEqual({ 'event.tier': 'standard', 'goal.energized': 60 });
    expect(canUndo(at('districtChampionship'), step)).toBe(true);
  });
});

describe('a locked page', () => {
  const rules = { rows: null, problem: null, notSaved: null, saving: false, undo: null, anyway: null, set: nothing, apply: async () => null, fix: async () => null, undoLast: nothing, tryAgain: nothing, putBack: nothing } as Rules;

  it('has FIX for the event level too, once Q1 is loaded', () => {
    const page = (lock: SettingRow['lockState']) => {
      const rows = rowsOf().filter((r) => r.tab === 'RANKING BONUS').map((r) => ({ ...r, lockState: lock }));
      return renderToStaticMarkup(<AreaPage area="scoring" rules={rules} rows={rows} event={event} />);
    };
    const goals = rowsOf().filter((r) => r.kind === 'goal').length;
    expect(page({ open: false, fix: true, says: 'UNLOAD Q1, OR FIX A MISTAKE' }).match(/class="evs-fix"/g)).toHaveLength(goals + 1);
    expect(page({ open: false, says: 'LOCKED' })).not.toContain('evs-fix');
    expect(page({ open: true, says: '' })).not.toContain('evs-fix');
  });

  it('offers SAVE ANYWAY only when OpenArena asked first', () => {
    const foot = (anyway: Rules['anyway']) => renderToStaticMarkup(<Footer rules={{ ...rules, notSaved: 'EACH ONE WOULD RUN LATER', anyway }} shown={rowsOf()} onReset={nothing} resetWords="" />);
    expect(foot(nothing)).toContain('SAVE ANYWAY');
    expect(foot(null)).toContain('TRY AGAIN');
  });
});
