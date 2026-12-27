/**
 * The event's settings on this page. A press shows at once and is saved a
 * moment later, so ten presses of plus are one change. What was not saved
 * stays on the page until it is, or until the person puts it back.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RuleValue, SettingArea, SettingRow } from '@openarena/domain';
import { isChanged, settingWords } from '@openarena/domain';
import { linkDown } from '../../lib/link.js';
import { getOnce, post } from '../allinone/client.js';

export type Draft = Record<string, RuleValue | null>;
export interface UndoStep {
  words: string;
  values: Draft;
  /** What this page saved. Undo leaves a value alone that is no longer this one. */
  saved: Draft;
}

const WAIT_MS = 700;
const POLL_MS = 3000;

/** The rows with the values typed here laid over them, so every page shows one answer. */
export function withDraft(rows: readonly SettingRow[], draft: Draft): SettingRow[] {
  return rows.map((r) => {
    if (!(r.key in draft)) return r;
    const value = draft[r.key] ?? r.start;
    return { ...r, value, words: settingWords(r, value), changed: isChanged(r, value) };
  });
}

/** What UNDO says: the one setting, or how many. */
export const undoWords = (rows: readonly SettingRow[], draft: Draft): string => {
  const keys = Object.keys(draft);
  // An event level brings its bonus numbers with it, so it is the one change the person made.
  const key = 'event.tier' in draft ? 'event.tier' : keys.length === 1 ? keys[0] : undefined;
  const row = rows.find((r) => r.key === key);
  return row ? `${row.label}, ${row.words} to ${settingWords(row, draft[row.key] ?? row.start)}` : `${keys.length} CHANGES`;
};

/**
 * How to take back a save: only what this page sent, and the bonuses that a new event level moved. The answer to a
 * save also holds what another window changed, which stays. Null when nothing changed.
 */
export function undoStep(before: readonly SettingRow[], after: readonly SettingRow[], sent: Draft): UndoStep | null {
  const now = new Map(after.map((r) => [r.key, r.value]));
  const level = 'event.tier' in sent && before.find((b) => b.key === 'event.tier')?.value !== now.get('event.tier');
  // A bonus that only followed the level follows it back.
  const mine = before.filter((b) => now.get(b.key) !== b.value && (b.key in sent || (level && b.kind === 'goal')) && !(level && b.kind === 'goal' && b.value === b.start));
  if (mine.length === 0) return null;
  const values = Object.fromEntries(mine.map((b) => [b.key, b.value]));
  return { words: undoWords(after, values), values, saved: Object.fromEntries(mine.map((b) => [b.key, now.get(b.key) ?? null])) };
}

/** Undo works while every value is open and still what this page saved. */
export const canUndo = (rows: readonly SettingRow[] | null, step: UndoStep | undefined): step is UndoStep =>
  step !== undefined && Object.keys(step.values).every((k) => rows?.some((r) => r.key === k && r.value === step.saved[k] && r.lockState.open && !r.lockState.needsCode));

/** The changed settings that a reset puts back, and those it skips because they are locked. */
export function resetList(rows: readonly SettingRow[], areas?: readonly SettingArea[]): { back: SettingRow[]; locked: SettingRow[] } {
  const changed = rows.filter((r) => r.changed && (!areas || areas.includes(r.area)));
  const free = (r: SettingRow) => r.lockState.open && !r.lockState.needsCode;
  return { back: changed.filter(free), locked: changed.filter((r) => !free(r)) };
}

/** The values of these settings now. */
const valuesOf = (rows: readonly SettingRow[], keys: string[]): Draft => Object.fromEntries(rows.filter((r) => keys.includes(r.key)).map((r) => [r.key, r.value]));

export interface Rules {
  rows: SettingRow[] | null;
  /** Why the list cannot be read. */
  problem: string | null;
  /** Why the last change is not saved. It is still on the page. */
  notSaved: string | null;
  saving: boolean;
  undo: UndoStep | null;
  set: (key: string, value: RuleValue | null) => void;
  /** Saves a list at once, as one change. True when it was saved. */
  apply: (values: Draft, more?: { reason: string; adminCode: string }) => Promise<string | null>;
  fix: (key: string, value: RuleValue, more: { reason: string; adminCode: string; headRefereeAgreed: boolean }) => Promise<string | null>;
  undoLast: () => void;
  tryAgain: () => void;
  /** Saves it all the same, when OpenArena asked first. Null when it was refused. */
  anyway: (() => void) | null;
  putBack: () => void;
}

export function useRules(): Rules {
  const [rows, setRows] = useState<SettingRow[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [notSaved, setNotSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [steps, setSteps] = useState<UndoStep[]>([]);
  /** The save that OpenArena asked about. */
  const [asked, setAsked] = useState<{ path: string; values: Draft; body: object; isUndo: boolean } | null>(null);
  const now = useRef({ rows, draft, busy: false });
  now.current.rows = rows;
  now.current.draft = draft;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** What each value was when it was changed here. The core refuses a change of a value that another desk changed since. */
  const from = useRef<Draft>({});

  const asking = useRef(false);
  const read = useCallback(async () => {
    // One question at a time, like usePoll.
    if (asking.current || linkDown.get()) return;
    asking.current = true;
    const r = await getOnce('/api/event/rules');
    asking.current = false;
    // An answer from before a save would put the old values back for a moment.
    if (now.current.busy || linkDown.get()) return;
    if (r.ok) {
      setRows(r.settings as SettingRow[]);
      setProblem(null);
    } else setProblem(r.says ?? 'OpenArena could not read the settings.');
  }, []);
  useEffect(() => {
    void read();
    const t = setInterval(() => void read(), POLL_MS);
    return () => clearInterval(t);
  }, [read]);

  /** Sends one list. The reason it was refused, or null. */
  const send = useCallback(async (path: string, values: Draft, body: object, isUndo = false): Promise<string | null> => {
    const before = now.current.rows ?? [];
    now.current.busy = true;
    setSaving(true);
    setAsked(null);
    const r = await post(path, body);
    now.current.busy = false;
    setSaving(false);
    if (!r.ok && r.ask === 'keepTimes') setAsked({ path, values, body, isUndo });
    if (r.code === 'settingsChanged') {
      // The refusal says what it is now, so trying again is a choice.
      const fresh = await getOnce('/api/event/rules');
      if (fresh.ok) {
        setRows(fresh.settings as SettingRow[]);
        from.current = valuesOf(fresh.settings as SettingRow[], Object.keys(from.current));
      }
    }
    if (!r.ok) return r.status === 0 ? 'NO ANSWER FROM OPENARENA' : (r.says ?? 'NOT SAVED');
    const after = r.settings as SettingRow[];
    setRows(after);
    // A new event level moves its bonuses too.
    from.current = { ...from.current, ...valuesOf(after, Object.keys(from.current).filter((k) => k in values || (k.startsWith('goal.') && 'event.tier' in values))) };
    // Only what is still as it was sent: a press made while it was on its way stays.
    setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k, v]) => !(k in values) || values[k] !== v)));
    // A value that another desk had set to the same already is not this page's to take back.
    const changed = r.changed as string[] | undefined;
    const step = undoStep(before, after, changed ? Object.fromEntries(Object.entries(values).filter(([k]) => changed.includes(k))) : values);
    if (isUndo) setSteps((s) => s.slice(0, -1));
    else if (step) setSteps((s) => [...s.slice(-19), step]);
    return null;
  }, []);

  const shownNow = (key: string) => now.current.rows?.find((r) => r.key === key)?.value;
  const listOf = (values: Draft, was: Draft = {}) => ({ changes: Object.entries(values).map(([key, value]) => ({ key, value, from: key in was ? was[key] : shownNow(key) })) });

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (now.current.busy || Object.keys(now.current.draft).length === 0) return;
    setNotSaved(await send('/api/event/rules', now.current.draft, listOf(now.current.draft, from.current)));
  }, [send]);
  // Leaving the page saves what is still waiting.
  useEffect(() => () => {
    if (timer.current) void flush();
  }, [flush]);
  // A press made while a save was on its way is sent after it.
  useEffect(() => {
    if (!saving && !notSaved && !timer.current && Object.keys(draft).length > 0) void flush();
  }, [saving, notSaved, draft, flush]);

  return {
    rows: rows && withDraft(rows, draft),
    problem,
    notSaved,
    saving: saving || (Object.keys(draft).length > 0 && !notSaved),
    // A step whose setting locked since can only be fixed, not undone.
    undo: canUndo(rows, steps.at(-1)) ? steps.at(-1)! : null,
    set: (key, value) => {
      setNotSaved(null);
      const saved = rows?.find((r) => r.key === key)?.value;
      if (!(key in now.current.draft) && saved !== undefined) from.current[key] = saved;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        void flush();
      }, WAIT_MS);
      setDraft((d) => {
        const { [key]: _old, ...rest } = d;
        return value === saved && !now.current.busy ? rest : { ...rest, [key]: value };
      });
    },
    apply: async (values, more) => send('/api/event/rules', values, { ...listOf(values), ...more }),
    fix: async (key, value, more) => send('/api/event/rules/fix', { [key]: value }, { change: { key, value, from: shownNow(key) }, ...more }),
    undoLast: () => {
      const last = steps.at(-1);
      if (!last) return;
      const changes = Object.entries(last.values).map(([key, value]) => ({ key, value, from: last.saved[key] }));
      void send('/api/event/rules', last.values, { changes }, true).then(setNotSaved);
    },
    anyway: asked && notSaved ? () => void send(asked.path, asked.values, { ...asked.body, keepTimes: true }, asked.isUndo).then(setNotSaved) : null,
    tryAgain: () => void flush(),
    putBack: () => {
      setDraft({});
      setNotSaved(null);
    },
  };
}
