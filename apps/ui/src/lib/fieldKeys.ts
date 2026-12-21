/**
 * Match keys on the operator desk: N loads the next match, Ctrl+Enter starts
 * the loaded one, Shift+A asks to abort the running one, and ? shows the keys.
 * Pure logic only, so it is tested in Node; shell/FieldKeys.tsx listens.
 *
 * None of these keys is a robot path. Stop All has no in-window key (EQ14):
 * the on-screen Stop All button is the main path, and the desktop app's
 * Stop All key (F13 to F24) is an extra. Start is a chord, never one key,
 * and it is refused whenever robot control is not off, so a key press can
 * never become robot enable.
 */

import { STATE_WORDS, matchName as longName, type MatchRecord, type OpenArenaState } from '@openarena/domain';
import { createStore, readLS, writeLS } from './store.js';

export type KeyAction = 'loadNext' | 'start' | 'abort' | 'help';

export interface KeyLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  repeat: boolean;
}

/** The match key a press means, or null. A held key (repeat) never acts, and no Alt or Windows key combo does. */
export function actionForKey(e: KeyLike): KeyAction | null {
  if (e.repeat || e.altKey || e.metaKey) return null;
  if (e.code === 'KeyN' && !e.ctrlKey && !e.shiftKey) return 'loadNext';
  if ((e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter') && e.ctrlKey && !e.shiftKey) return 'start';
  if (e.code === 'KeyA' && e.shiftKey && !e.ctrlKey) return 'abort';
  if (e.key === '?' && !e.ctrlKey) return 'help';
  return null;
}

/** Input types that take no typing: a key press there may still be a match key. */
const NOT_TYPING = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);

export interface ElementLike {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
}

/** True where a key press is typing: text inputs, text areas, selects, and editable text. Match keys never fire there. */
export function isTypingTarget(el: ElementLike | null | undefined): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !NOT_TYPING.has((el.type ?? 'text').toLowerCase());
  return false;
}

/** True while a dialog or a menu is open: match keys wait until it closes. */
export function blocked(doc: { querySelector(selector: string): unknown } | null | undefined): boolean {
  if (!doc) return true;
  return doc.querySelector('[aria-modal="true"], [role="menu"], .wizard') != null;
}

const LEVEL_SHORT: Record<string, string> = { practice: 'P', qualification: 'Q', playoff: 'M', final: 'F', test: 'T', scrimmage: 'S' };

/** "Q3", "M2-1", or "Practice 3" for a practice match. */
export function matchName(record: Pick<MatchRecord, 'match'>): string {
  const m = record.match;
  if (m.level === 'practice') return `Practice ${m.number}`;
  const letter = LEVEL_SHORT[m.level] ?? '';
  return m.set !== undefined ? `${letter}${m.set}-${m.number}` : `${letter}${m.number}`;
}

export interface KeyField {
  fieldId: string;
  label: string;
}

/** Every field the keys can act on, from the event's settings, else from the matches on a field. */
export function keyFields(state: OpenArenaState): KeyField[] {
  const fields = state.event.settings?.fields ?? [];
  if (fields.length > 0) return fields.map((f) => ({ fieldId: f.fieldId, label: f.label || `Field ${f.fieldId}` }));
  return Object.keys(state.matches.onField).map((fieldId) => ({ fieldId, label: `Field ${fieldId}` }));
}

/** The field the keys act on: the saved one when it still exists, else the first. */
export function keyField(state: OpenArenaState, preferred: string | null): KeyField | null {
  const all = keyFields(state);
  return all.find((f) => f.fieldId === preferred) ?? all[0] ?? null;
}

export type Plan =
  | { post: string; body: Record<string, unknown>; done: string }
  | { refuse: string }
  | { confirmAbort: string; name: string; fieldLabel: string }
  | { help: true };

export const ROBOT_ON_START = 'Robot control is on, so start the match with the Start match button on the Matches page.';
export const ROBOT_ON_ABORT = 'Robot control is on. Press Stop All to stop the robot and the match.';

/** The next match waiting for a field, by the same rule as the Matches page: the first scheduled or replay-pending one. */
export function nextLoadable(state: OpenArenaState, fieldId: string): MatchRecord | null {
  for (const k of state.matches.order) {
    const m = state.matches.byKey[k];
    if (m && m.match.fieldId === fieldId && (m.state === 'scheduled' || m.state === 'replayPending')) return m;
  }
  return null;
}

/** What a match key does now. The core still decides; its refusal shows as its own sentence. */
export function planAction(action: KeyAction, state: OpenArenaState, preferredField: string | null): Plan {
  if (action === 'help') return { help: true };
  const robotOn = state.robot.setting.value !== 'off';
  // Robot control on: a key never starts a match (it could become robot enable) and never stands in for Stop All.
  if (action === 'start' && robotOn) return { refuse: ROBOT_ON_START };
  if (action === 'abort' && robotOn) return { refuse: ROBOT_ON_ABORT };
  const field = keyField(state, preferredField);
  if (!field) return { refuse: 'No field is set up yet. Set up the event first.' };
  const key = state.matches.onField[field.fieldId] ?? null;
  const record = key ? state.matches.byKey[key] : undefined;
  if (action === 'loadNext') {
    if (record && record.state !== 'posted' && record.state !== 'scheduled') {
      const name = matchName(record);
      if (record.match.level === 'practice' && record.state === 'committed') return { refuse: `${name} is still on ${field.label}. Keep it, discard it, or run it again first.` };
      return { refuse: `${name} is still on ${field.label} (${STATE_WORDS[record.state]}). Finish it first.` };
    }
    const next = nextLoadable(state, field.fieldId);
    if (!next) return { refuse: `No match is waiting for ${field.label}.` };
    return { post: '/api/match/load', body: { matchKey: next.match.matchKey, fieldId: field.fieldId }, done: `${longName(next.match)} is loaded on ${field.label}. Press Ctrl+Enter to start.` };
  }
  if (action === 'start') {
    if (!record || record.state !== 'loaded') return { refuse: `No match is loaded on ${field.label}. Press N to load the next match.` };
    // Never with override: a scheduled match still needs every station.
    return { post: '/api/match/start', body: { matchKey: record.match.matchKey }, done: `${longName(record.match)} started on ${field.label}.` };
  }
  if (!record || record.state !== 'running') return { refuse: `No match is running on ${field.label}.` };
  return { confirmAbort: record.match.matchKey, name: matchName(record), fieldLabel: field.label };
}

/** The keys, for the help dialog and the Field tools page. */
export const KEY_ROWS: ReadonlyArray<{ key: string; does: string; when: string }> = [
  { key: 'N', does: 'Load the next match', when: 'No match on the field, or the last one is posted' },
  { key: 'Ctrl+Enter', does: 'Start the loaded match', when: 'A match is loaded. A scheduled match needs every station; a practice match does not. Robot control must be off.' },
  { key: 'Shift+A', does: 'Abort the running match', when: 'Asks first. Robot control must be off; with it on, press Stop All.' },
  { key: '?', does: 'Show these keys', when: 'Any time' },
];

/** Per-computer settings, kept in this browser's storage. */
export interface PadMapping {
  padId: string;
  start: number | null;
  loadNext: number | null;
}

export interface KeySettings {
  keysOn: boolean;
  fieldId: string | null;
  pad: PadMapping | null;
}

const KEY = 'openarena.fieldKeys';
export const DEFAULT_KEY_SETTINGS: KeySettings = { keysOn: true, fieldId: null, pad: null };

/** Reads saved settings, keeping only well-formed values. */
export function parseKeySettings(raw: string | null): KeySettings {
  try {
    const v = JSON.parse(raw ?? '') as Partial<Record<keyof KeySettings, unknown>>;
    const pad = v.pad as Partial<Record<keyof PadMapping, unknown>> | null | undefined;
    const idx = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 64 ? n : null);
    return {
      keysOn: v.keysOn !== false,
      fieldId: typeof v.fieldId === 'string' ? v.fieldId : null,
      pad: pad && typeof pad.padId === 'string' ? { padId: pad.padId, start: idx(pad.start), loadNext: idx(pad.loadNext) } : null,
    };
  } catch {
    return { ...DEFAULT_KEY_SETTINGS };
  }
}

export const keySettingsStore = createStore<KeySettings>(parseKeySettings(readLS(KEY)));

export function setKeySettings(patch: Partial<KeySettings>): void {
  const next = { ...keySettingsStore.get(), ...patch };
  writeLS(KEY, JSON.stringify(next));
  keySettingsStore.set(next);
}

/** True while the Field tools page is learning a Stop All key: match keys wait, so the learned press does nothing else. */
export const keysPausedStore = createStore<boolean>(false);
