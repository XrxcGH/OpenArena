/** What the Event page draws: every setting with its value, the official one, and whether it may change now. */

import type { SeasonPack } from '@openarena/schemas';
import type { EventSettings } from '../event.js';
import type { OpenArenaState } from '../state.js';
import { settingLock, type LockState } from './locks.js';
import { eventPatch, eventValue, isChanged, settingDefs, settingProblem, settingWords, type EventRules, type RuleValue, type SettingDef } from './rules.js';

export interface SettingRow extends SettingDef {
  value: RuleValue | null;
  /** The value in words: 0:20, 15 MIN, NOT USED. */
  words: string;
  /** Differs from the official value. */
  changed: boolean;
  lockState: LockState;
}

export function settingRows(pack: SeasonPack, settings: EventSettings, rules: EventRules | undefined, state: OpenArenaState): SettingRow[] {
  return settingDefs(pack, settings).map((def) => {
    const value = def.home === 'event' ? eventValue(def.key, settings) : (rules?.[def.key] ?? def.start);
    return { ...def, value, words: settingWords(def, value), changed: isChanged(def, value), lockState: settingLock(def, state) };
  });
}

export interface RuleChange {
  key: string;
  from: RuleValue | null;
  /** Null: back to the season's own value. */
  to: RuleValue | null;
}

export type ChangePlan = { ok: true; rules: RuleChange[]; event: Partial<EventSettings>; needsCode: boolean } | { ok: false; says: string; moved?: true };

/**
 * Checks a list of changes as one: all of them, or none. `fix`: FIX A MISTAKE,
 * for one value whose lock still allows it. Changing the event level puts every
 * ranking bonus back to the number of that level. `from`: the value it must
 * still have, so neither a change nor an undo covers what another window changed.
 */
export function planChanges(rows: readonly SettingRow[], rules: EventRules | undefined, wanted: ReadonlyArray<{ key: string; value: unknown; from?: unknown }>, fix = false): ChangePlan {
  const out: RuleChange[] = [];
  let event: Partial<EventSettings> = {};
  let needsCode = false;
  const newLevel = wanted.some((w) => w.key === 'event.tier');
  const seen = new Set<string>();
  const moved: string[] = [];
  for (const w of wanted) {
    const row = rows.find((r) => r.key === w.key);
    if (!row) return { ok: false, says: `THIS EVENT HAS NO SETTING "${String(w.key).slice(0, 60)}"` };
    if (seen.has(row.key)) return { ok: false, says: `${row.label} IS IN THE LIST TWICE` };
    seen.add(row.key);
    const problem = w.value === null ? null : settingProblem(row, w.value);
    if (problem) return { ok: false, says: problem };
    if (fix ? !row.lockState.fix : !row.lockState.open) return { ok: false, says: `${row.label}: ${fix && row.lockState.open ? 'THIS IS NOT LOCKED. CHANGE IT ON ITS PAGE' : row.lockState.says}` };
    // Every one of them is named, so saving again never covers one unseen.
    if (w.from !== undefined && w.from !== row.value && (w.value ?? row.start) !== row.value) moved.push(`${row.label} WAS CHANGED IN ANOTHER WINDOW. IT IS ${row.words} NOW`);
    needsCode ||= row.lockState.needsCode === true;
    const value = (w.value ?? row.start) as RuleValue | null;
    // The start value here is the old level's, so a bonus sent with a new level is kept as it was sent.
    if (newLevel && row.kind === 'goal' && w.value !== null) {
      out.push({ key: row.key, from: rules?.[row.key] ?? null, to: value });
      continue;
    }
    if (value === row.value) continue;
    if (row.home === 'event') {
      event = { ...event, ...eventPatch(row.key, value!) };
      if (row.key === 'event.tier') for (const [key, from] of Object.entries(rules ?? {})) if (key.startsWith('goal.') && !wanted.some((x) => x.key === key)) out.push({ key, from, to: null });
    } else out.push({ key: row.key, from: rules?.[row.key] ?? null, to: value === row.start ? null : value });
  }
  if (moved.length > 0) return { ok: false, says: moved.join('. '), moved: true };
  return { ok: true, rules: out, event, needsCode };
}
