import { describe, expect, it } from 'vitest';
import { matchLengthSec, validatePack, type SeasonPack } from '@openarena/schemas';
import { datesSay, initialState, packWithRules, planChanges, settingDefs, settingRows, tightSays, type EventSettings, type OpenArenaState } from '../src/index.js';
import { loadPack } from './data.js';

const frc = loadPack('frc-2026-rebuilt');
const ftc = loadPack('ftc-2026-27-biobuzz');
const PACKS = [frc, ftc, loadPack('frc-2026-alliance-score'), loadPack('demo-fictional-ftc'), loadPack('fictional-demo')];
const event = (p: SeasonPack, more: Partial<EventSettings> = {}) => ({ programId: p.programId, seasonPackId: p.packId, eventTier: 'standard', allianceCount: null, ...more }) as EventSettings;
const stateWith = (matches: Array<[string, string, string]>, results: string[] = []): OpenArenaState => {
  const s = initialState();
  for (const [matchKey, level, state] of matches) {
    s.matches.order.push(matchKey);
    s.matches.byKey[matchKey] = { match: { matchKey, level, number: Number(matchKey.replace(/\D/g, '')), fieldId: '1', scheduledStart: '', sides: [] }, state } as never;
  }
  for (const k of results) s.scoring.results[k] = { matchKey: k } as never;
  return s;
};
const plan = (p: SeasonPack, s: OpenArenaState, key: string, value: unknown, fix = false) => planChanges(settingRows(p, event(p), undefined, s), undefined, [{ key, value }], fix);
const boundaries = (p: SeasonPack) => p.periods.map((x) => [x.id, x.startSec, x.endSec]);
const sounds = (p: SeasonPack) => Object.fromEntries(p.sounds.map((x) => [x.id, x.atSec]));

describe('the pack of an event', () => {
  it('is the very same pack while the event changed nothing', () => {
    for (const p of PACKS) {
      expect(packWithRules(p, undefined)).toBe(p);
      expect(packWithRules(p, {})).toBe(p);
    }
  });

  it('gives the same pack when every setting is saved at its start value, for every pack', () => {
    for (const p of PACKS) {
      const rules = Object.fromEntries(settingDefs(p, event(p)).filter((d) => d.home !== 'event' && d.start !== null).map((d) => [d.key, d.start!]));
      const { digest: _d, ...base } = p;
      const { digest: _e, ...made } = packWithRules(p, rules);
      // A season with one rest says it twice here; everything else is the same.
      expect({ ...made, schedule: { ...made.schedule, playoffMinTurnaroundMin: base.schedule.playoffMinTurnaroundMin } }, p.packId).toEqual({ ...base, schedule: { ...base.schedule, playoffMinTurnaroundMin: base.schedule.playoffMinTurnaroundMin } });
    }
  });

  it('moves every FRC part and sound with a longer AUTO and a shorter TELEOP', () => {
    const p = packWithRules(frc, { 'match.autoSec': 15, 'match.teleopSec': 120 });
    expect(validatePack({ ...p })).toEqual([]);
    expect(boundaries(p)).toEqual([['auto', 0, 15], ['pause', 15, 18], ['teleop', 18, 28], ['shift1', 28, 48], ['shift2', 48, 68], ['shift3', 68, 88], ['shift4', 88, 108], ['endGame', 108, 138]]);
    expect(sounds(p)).toMatchObject({ countdown: -3, autoEnd: 15, teleopStart: 18, shift3: 68, endGame: 108, end: 138, abort: null });
    expect(p.clockAxis.playSeconds).toBe(135);
  });

  it('keeps the last FTC minute and the 20 second sound where they are from the end, and drops a pause of 0', () => {
    const p = packWithRules(ftc, { 'match.pauseSec': 0, 'match.teleopSec': 90 });
    expect(validatePack({ ...p })).toEqual([]);
    expect(matchLengthSec(p)).toBe(120);
    expect(p.periods.some((x) => x.id === 'transition')).toBe(false);
    expect(sounds(p)).toMatchObject({ teleopStart: 30, flowersOpen: 60, final20: 100, end: 120 });
  });

  it('raises and removes a bonus at the level of the event', () => {
    const p = packWithRules(frc, { 'goal.energized': 60, 'goal.traversal': 'off' }, 'districtChampionship');
    const rules = p.ranking.rankingPointRules;
    expect(rules.map((r) => r.id)).toEqual(['win', 'tie', 'energized', 'supercharged']);
    expect(rules[2]).toMatchObject({ atLeast: { standard: 100, districtChampionship: 60 }, phrase: 'The alliance scores 60 or more FUEL in an active HUB.' });
  });

  it('starts each bracket where its bigger alliances can be filled', () => {
    const four = packWithRules(frc, { 'selection.teamsPerAlliance': 4 });
    expect(four.alliances).toMatchObject({ size: 4, picksPerAlliance: 3, backups: false, allianceCountByTeams: [[8, 15, 2], [16, 31, 4], [32, 99, 8]] });
    const three = packWithRules(ftc, { 'selection.teamsPerAlliance': 3 });
    expect(three.alliances).toMatchObject({ size: 3, picksPerAlliance: 2 });
    for (const p of [four, three]) expect(validatePack({ ...p })).toEqual([]);
  });

  it('takes the one rest of an FTC season apart when only the schedule rest changes', () => {
    const p = packWithRules(frc, { 'schedule.restMin': 9 });
    expect([p.schedule.minTurnaroundMin, p.schedule.playoffMinTurnaroundMin]).toEqual([9, 15]);
  });
});

describe('what may be saved', () => {
  it('offers only a TELEOP the FRC shifts can share', () => {
    expect(plan(frc, stateWith([]), 'match.teleopSec', 130)).toEqual({ ok: false, says: 'TELEOP: USE 2:08 OR 2:12' });
    expect(plan(frc, stateWith([]), 'match.teleopSec', 132)).toMatchObject({ ok: true });
  });

  it('refuses numbers out of range, a bonus of 0, unknown keys, and text', () => {
    for (const [key, value] of [['points.teleopFuel', 101], ['points.teleopFuel', 1.5], ['goal.energized', 0], ['points.teleopFuel', 'off'], ['points.teleopFuel', '3'], ['points.nothing', 3], ['selection.teamsPerAlliance', 5], ['playoffs.break.double-8.M1', 3]] as const) {
      expect(plan(frc, stateWith([]), key, value).ok, `${key} ${value}`).toBe(false);
    }
  });

  it('drops the changed bonuses when the event level changes', () => {
    const rules = { 'goal.energized': 60, 'points.teleopFuel': 2 };
    const p = planChanges(settingRows(frc, event(frc), rules, stateWith([])), rules, [{ key: 'event.tier', value: 'districtChampionship' }]);
    expect(p).toMatchObject({ ok: true, event: { eventTier: 'districtChampionship' }, rules: [{ key: 'goal.energized', from: 60, to: null }] });
    // Undo sends the level and the bonus together, even when its number is the official one of the level it leaves.
    const at = settingRows(frc, event(frc, { eventTier: 'districtChampionship' }), undefined, stateWith([]));
    expect(planChanges(at, undefined, [{ key: 'event.tier', value: 'standard' }, { key: 'goal.energized', value: 240 }])).toMatchObject({ ok: true, rules: [{ key: 'goal.energized', from: null, to: 240 }] });
  });
});

describe('locks', () => {
  const open = (s: OpenArenaState, key: string) => settingRows(frc, event(frc), undefined, s).find((r) => r.key === key)!.lockState;
  it('locks the game when the first match that counts is loaded, not by practice', () => {
    expect(open(stateWith([['p1', 'practice', 'posted'], ['q1', 'qualification', 'scheduled']]), 'points.teleopFuel').open).toBe(true);
    expect(open(stateWith([['p1', 'practice', 'running']]), 'match.autoSec')).toMatchObject({ open: false });
    const loaded = stateWith([['q1', 'qualification', 'loaded']]);
    expect(open(loaded, 'points.teleopFuel')).toEqual({ open: false, fix: true, says: 'UNLOAD Q1, OR FIX A MISTAKE' });
    expect(open(loaded, 'match.autoSec')).toEqual({ open: false, says: 'UNLOAD Q1 TO CHANGE THIS' });
  });

  it('keeps the fix until the first result, and not while a match runs', () => {
    expect(plan(frc, stateWith([['q1', 'qualification', 'scoring']]), 'points.teleopFuel', 2)).toMatchObject({ ok: false });
    expect(plan(frc, stateWith([['q1', 'qualification', 'scoring']]), 'points.teleopFuel', 2, true)).toMatchObject({ ok: true });
    expect(plan(frc, stateWith([['q1', 'qualification', 'running']]), 'points.teleopFuel', 2, true)).toMatchObject({ ok: false });
    expect(plan(frc, stateWith([['q1', 'qualification', 'committed']], ['q1']), 'points.teleopFuel', 2, true)).toMatchObject({ ok: false });
    expect(plan(frc, stateWith([['q1', 'qualification', 'scoring']]), 'match.autoSec', 15, true)).toMatchObject({ ok: false });
  });
});

describe('what the desk is told', () => {
  it('counts each number that the rules allow as official', () => {
    const row = (n: number) => settingRows(ftc, event(ftc), { 'schedule.matchesPerTeam': n }, initialState()).find((r) => r.key === 'schedule.matchesPerTeam')!;
    expect(row(6)).toMatchObject({ official: '5 OR 6', value: 6, changed: false });
    expect(row(5).changed).toBe(false);
    expect(row(7).changed).toBe(true);
  });

  it('leaves a value alone that another window changed since', () => {
    const rows = settingRows(frc, event(frc), { 'match.autoSec': 25 }, initialState());
    const undo = (from: number) => planChanges(rows, { 'match.autoSec': 25 }, [{ key: 'match.autoSec', value: 20, from }]);
    expect(undo(22)).toEqual({ ok: false, says: 'AUTO WAS CHANGED IN ANOTHER WINDOW. IT IS 0:25 NOW', moved: true });
    expect(undo(25)).toMatchObject({ ok: true, rules: [{ key: 'match.autoSec', from: 25, to: null }] });
  });

  it('asks before matches get longer than the time between two published starts on a field', () => {
    const s = stateWith([['qm1', 'qualification', 'scheduled'], ['qm2', 'qualification', 'scheduled'], ['qm3', 'qualification', 'scheduled']]);
    const at = (sec: number) => new Date(Date.parse('2027-02-06T17:00:00.000Z') + sec * 1000).toISOString();
    [0, 343, 686].forEach((sec, i) => (s.matches.byKey[`qm${i + 1}`]!.match.scheduledStart = at(sec)));
    const longer = packWithRules(frc, { 'match.autoSec': 40 });
    expect(tightSays(s, frc, longer)).toBe('A MATCH AND ITS FIELD RESET WOULD TAKE 6:03. THE PUBLISHED MATCHES START 5:43 APART, SO EACH ONE WOULD RUN LATER');
    expect(tightSays(s, longer, frc)).toBeNull();
    expect(tightSays(initialState(), frc, longer)).toBeNull();
    // On two fields each has twice the time.
    s.matches.byKey.qm2!.match.fieldId = '2';
    expect(tightSays(s, frc, longer)).toBeNull();
  });
});

describe('another time zone after publishing', () => {
  it('keeps the clock times of OpenArena\'s own matches, and says how those of a field system read then', () => {
    const s = stateWith([['qm1', 'qualification', 'scheduled'], ['qm2', 'qualification', 'scheduled']]);
    s.matches.byKey.qm1!.match.scheduledStart = '2027-03-13T09:00:00.000-08:00';
    s.matches.byKey.qm2!.match.scheduledStart = '2027-03-13T09:07:00.000-08:00';
    const was = { startDate: '2027-03-13', endDate: '2027-03-13', timeZone: 'America/Los_Angeles' };
    const next = { ...was, timeZone: 'America/New_York' };
    expect(datesSay(s, was, was)).toBeNull();
    expect(datesSay(initialState(), was, next)).toBeNull();
    expect(datesSay(s, was, next)).toBe('All 2 published matches keep their time on the clock, as printed: Q1 stays 9:00 AM, now by the clock of America/New_York.');
    // A match after midnight belongs to the evening before, so it is not outside the dates.
    s.matches.byKey.qm1!.match.scheduledStart = '2027-03-13T23:55:00.000-08:00';
    s.matches.byKey.qm2!.match.scheduledStart = '2027-03-14T00:02:00.000-08:00';
    expect(datesSay(s, was, next)).not.toContain('outside');
    expect(datesSay(s, was, { ...was, startDate: '2027-03-14', endDate: '2027-03-14' })).toBe('2 published matches are on 2027-03-13, outside the new dates. They keep their times.');
    s.matches.byKey.qm1!.match.scheduledStart = '2027-03-13T09:00:00.000-08:00';
    s.matches.byKey.qm2!.match.scheduledStart = '2027-03-13T09:07:00.000-08:00';
    s.mode.fieldMode = 'linked';
    expect(datesSay(s, was, next)).toBe('All 2 published matches will read another time: Q1 is 12:00 PM instead of 9:00 AM. The field system sets when they start.');
  });
});
