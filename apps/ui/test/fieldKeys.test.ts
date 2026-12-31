import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { initialState, type MatchRecord, type MatchState, type OpenArenaState } from '@openarena/domain';
import { KEY_ROWS, ROBOT_ON_ABORT, ROBOT_ON_START, actionForKey, blocked, isTypingTarget, keyField, parseKeySettings, planAction, type KeyLike } from '../src/lib/fieldKeys.js';

const key = (over: Partial<KeyLike>): KeyLike => ({ key: '', code: '', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: false, ...over });

describe('match keys', () => {
  it('map N, Ctrl+Enter, Shift+A, and ? and nothing else', () => {
    expect(actionForKey(key({ key: 'n', code: 'KeyN' }))).toBe('loadNext');
    expect(actionForKey(key({ key: 'N', code: 'KeyN', shiftKey: true }))).toBeNull();
    expect(actionForKey(key({ key: 'n', code: 'KeyN', ctrlKey: true }))).toBeNull();
    expect(actionForKey(key({ key: 'Enter', code: 'Enter' }))).toBeNull();
    expect(actionForKey(key({ key: 'Enter', code: 'Enter', ctrlKey: true }))).toBe('start');
    expect(actionForKey(key({ key: 'Enter', code: 'NumpadEnter', ctrlKey: true }))).toBe('start');
    expect(actionForKey(key({ key: 'Enter', code: 'Enter', ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(actionForKey(key({ key: 'A', code: 'KeyA', shiftKey: true }))).toBe('abort');
    expect(actionForKey(key({ key: 'a', code: 'KeyA' }))).toBeNull();
    expect(actionForKey(key({ key: '?', code: 'Slash', shiftKey: true }))).toBe('help');
    expect(actionForKey(key({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(actionForKey(key({ key: 'Enter', code: 'Enter', ctrlKey: true, repeat: true }))).toBeNull();
    expect(actionForKey(key({ key: 'n', code: 'KeyN', repeat: true }))).toBeNull();
    expect(actionForKey(key({ key: 'n', code: 'KeyN', altKey: true }))).toBeNull();
    expect(actionForKey(key({ key: 'A', code: 'KeyA', shiftKey: true, altKey: true }))).toBeNull();
    expect(actionForKey(key({ key: 'Enter', code: 'Enter', ctrlKey: true, metaKey: true }))).toBeNull();
  });

  it('never carry Stop All or any F key', () => {
    for (let n = 1; n <= 24; n++) expect(actionForKey(key({ key: `F${n}`, code: `F${n}` }))).toBeNull();
    expect(actionForKey(key({ key: ' ', code: 'Space' }))).toBeNull();
    expect(actionForKey(key({ key: 'Escape', code: 'Escape' }))).toBeNull();
  });

  it('skip typing targets, but not checkboxes or buttons', () => {
    expect(isTypingTarget({ tagName: 'INPUT', type: 'text' })).toBe(true);
    expect(isTypingTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isTypingTarget({ tagName: 'INPUT', type: 'number' })).toBe(true);
    expect(isTypingTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTypingTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTypingTarget({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isTypingTarget({ tagName: 'INPUT', type: 'radio' })).toBe(false);
    expect(isTypingTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });

  it('wait while a dialog or a menu is open', () => {
    expect(blocked({ querySelector: () => null })).toBe(false);
    expect(blocked({ querySelector: (s: string) => (s.includes('aria-modal') ? {} : null) })).toBe(true);
    expect(blocked(null)).toBe(true);
  });

  it('say in the help that a practice match needs no stations and Stop All is not a key', () => {
    expect(KEY_ROWS.map((r) => r.key)).toEqual(['N', 'Ctrl+Enter', 'Shift+A', '?']);
    expect(KEY_ROWS[1]!.when).toContain('A scheduled match needs every station; a practice match does not.');
    for (const r of KEY_ROWS) expect(`${r.does} ${r.when}`).not.toMatch(/\u2014|\u2013/);
  });
});

function rec(matchKey: string, number: number, state: MatchState, level: 'qualification' | 'practice' = 'qualification', fieldId = '1'): MatchRecord {
  return { match: { matchKey, level, number, fieldId, scheduledStart: '2026-12-21T10:00:00-05:00', sides: [] }, state } as unknown as MatchRecord;
}

function withMatches(records: MatchRecord[], onField: Record<string, string | null> = {}, robot: 'off' | 'test' | 'on' = 'off'): OpenArenaState {
  const s = initialState();
  s.event.settings = { fields: [{ fieldId: '1', label: 'Field 1' }] } as unknown as OpenArenaState['event']['settings'];
  for (const r of records) {
    s.matches.byKey[r.match.matchKey] = r;
    s.matches.order.push(r.match.matchKey);
  }
  s.matches.onField = onField;
  s.robot.setting = { ...s.robot.setting, value: robot };
  return s;
}

describe('planAction', () => {
  it('loads the next scheduled match on an empty field', () => {
    const s = withMatches([rec('qm1', 1, 'posted'), rec('qm2', 2, 'scheduled'), rec('qm3', 3, 'scheduled')], { '1': 'qm1' });
    expect(planAction('loadNext', s, null)).toEqual({ post: '/api/match/load', body: { matchKey: 'qm2', fieldId: '1' }, done: 'Qualification 2 is loaded on Field 1. Press Ctrl+Enter to start.' });
  });

  it('refuses to load while a match is still on the field, or when none waits', () => {
    expect(planAction('loadNext', withMatches([rec('qm2', 2, 'running'), rec('qm3', 3, 'scheduled')], { '1': 'qm2' }), null)).toEqual({ refuse: 'Q2 is still on Field 1 (running). Finish it first.' });
    expect(planAction('loadNext', withMatches([rec('qm1', 1, 'posted')], { '1': 'qm1' }), null)).toEqual({ refuse: 'No match is waiting for Field 1.' });
  });

  it('says to keep, discard, or run again a committed practice match', () => {
    const s = withMatches([rec('pm3', 3, 'committed', 'practice'), rec('qm1', 1, 'scheduled')], { '1': 'pm3' });
    expect(planAction('loadNext', s, null)).toEqual({ refuse: 'Practice 3 is still on Field 1. Keep it, discard it, or run it again first.' });
  });

  it('loads past a replay that waits and past a fun match that is done', () => {
    const replay = withMatches([rec('qm1', 1, 'replayPending'), rec('qm2', 2, 'scheduled')], { '1': 'qm1' });
    expect(planAction('loadNext', replay, null)).toMatchObject({ post: '/api/match/load' });
    const fun = rec('pm1', 1, 'aborted', 'practice');
    fun.match.fun = { format: 'mentor', title: 'Mentor match' } as never;
    expect(planAction('loadNext', withMatches([fun, rec('qm2', 2, 'scheduled')], { '1': 'pm1' }), null)).toMatchObject({ body: { matchKey: 'qm2' } });
  });

  it('sends back the stops the page showed with every start, so one from before a Stop All is refused', () => {
    const s = { ...withMatches([rec('qm3', 3, 'loaded')], { '1': 'qm3' }), stops: 'run.4' };
    expect(planAction('start', s, null)).toMatchObject({ body: { matchKey: 'qm3', stops: 'run.4' } });
    const src = fileURLToPath(new URL('../src/', import.meta.url));
    const starts = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).flatMap((f) => readFileSync(join(src, f), 'utf8').match(/'\/api\/match\/start', .*/g) ?? []).filter((line) => line.includes('matchKey'));
    expect(starts).toHaveLength(4);
    for (const line of starts) expect(line).toContain('stops: state.stops');
  });

  it('starts only a loaded match, and never with override', () => {
    const s = withMatches([rec('qm3', 3, 'loaded')], { '1': 'qm3' });
    const plan = planAction('start', s, null);
    expect(plan).toEqual({ post: '/api/match/start', body: { matchKey: 'qm3' }, done: 'Qualification 3 started on Field 1.' });
    expect(JSON.stringify(plan)).not.toContain('override');
    for (const state of ['scheduled', 'running', 'scoring', 'posted', 'aborted'] as const) {
      expect(planAction('start', withMatches([rec('qm3', 3, state)], { '1': 'qm3' }), null)).toEqual({ refuse: 'No match is loaded on Field 1. Press N to load the next match.' });
    }
  });

  it('refuses Start and Abort whenever robot control is not off', () => {
    for (const robot of ['test', 'on'] as const) {
      expect(planAction('start', withMatches([rec('qm3', 3, 'loaded')], { '1': 'qm3' }, robot), null)).toEqual({ refuse: ROBOT_ON_START });
      expect(planAction('abort', withMatches([rec('qm3', 3, 'running')], { '1': 'qm3' }, robot), null)).toEqual({ refuse: ROBOT_ON_ABORT });
    }
    expect(ROBOT_ON_START).toBe('Robot control is on, so start the match with the Start match button on the Matches page.');
    expect(ROBOT_ON_ABORT).toBe('Robot control is on. Press Stop All to stop the robot and the match.');
  });

  it('asks before aborting, and only while the match runs', () => {
    expect(planAction('abort', withMatches([rec('qm3', 3, 'running')], { '1': 'qm3' }), null)).toEqual({ confirmAbort: 'qm3', name: 'Q3', fieldLabel: 'Field 1' });
    expect(planAction('abort', withMatches([rec('qm3', 3, 'loaded')], { '1': 'qm3' }), null)).toEqual({ refuse: 'No match is running on Field 1.' });
  });

  it('acts on the saved field when it exists, else the first', () => {
    const s = withMatches([]);
    s.event.settings = { fields: [{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'Field 2' }] } as unknown as OpenArenaState['event']['settings'];
    expect(keyField(s, '2')?.label).toBe('Field 2');
    expect(keyField(s, '9')?.label).toBe('Field 1');
    expect(planAction('loadNext', initialState(), null)).toEqual({ refuse: 'No field is set up yet. Set up the event first.' });
  });

  it('reads saved settings defensively', () => {
    expect(parseKeySettings(null)).toEqual({ keysOn: true, fieldId: null, pad: null });
    expect(parseKeySettings('{"keysOn":false,"fieldId":"2","pad":{"padId":"Pad","start":9,"loadNext":"x"}}')).toEqual({ keysOn: false, fieldId: '2', pad: { padId: 'Pad', start: 9, loadNext: null } });
  });
});
