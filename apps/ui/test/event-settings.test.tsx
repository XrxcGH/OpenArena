import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { blankEvent, initialState, settingRows, type EventRules, type SettingRow } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { Hub, breakRows } from '../src/pages/event/EventSettingsPages.js';
import { typedValue } from '../src/pages/event/NumberPad.js';
import { resetList, undoWords, withDraft } from '../src/pages/event/rules.js';
import { GoalLine } from '../src/pages/event/SettingLine.js';

const pack = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'packages', 'schemas', 'data', 'packs', 'frc-2026-rebuilt.json'), 'utf8')) as SeasonPack;
const event = { ...blankEvent(), eventKey: 'fixture', name: 'Fixture scrimmage', programId: 'frc', seasonPackId: pack.packId, startDate: '2027-02-06', endDate: '2027-02-06' };
const rowsOf = (rules?: EventRules): SettingRow[] => settingRows(pack, event, rules, initialState());
const nothing = () => undefined;

describe('the Event page', () => {
  it('names each part with what was changed in it', () => {
    const html = renderToStaticMarkup(<Hub rows={rowsOf({ 'points.teleopFuel': 2, 'goal.energized': 60 })} event={event} system="All-in-one" open={nothing} unsaved={false} footer={null} />);
    for (const t of ['EVENT DETAILS', 'MATCH TIMES', 'SCORING', 'ALLIANCES', 'SCHEDULE', 'PLAYOFFS', 'SCREENS', 'FIELD SYSTEM', '2 CHANGED', '3 of 3 ranking bonuses']) expect(html).toContain(t);
    expect(html).not.toContain('NOT SAVED');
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
