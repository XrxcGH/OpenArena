/**
 * Counting the ranking points of every qualification match again, after a ranking number was wrong when they were
 * played. Only back to the official number. Scores, winners and the points for them stay as they were decided.
 */

import type { SeasonPack } from '@openarena/schemas';
import type { EventSettings } from './event.js';
import type { MatchResult } from './results.js';
import { goalReached } from './scoring.js';
import type { OpenArenaState } from './state.js';
import type { RankMove, RecountChange } from './two-yes.js';
import { packWithRules, settingDefs, settingWords, type EventRules, type RuleValue } from './settings/rules.js';
import { planChanges, settingRows, type RuleChange } from './settings/view.js';

/** The section of `desk.config.changed` that says the teams know of a recount. */
export const RECOUNT_TOLD = 'recountTold';

/** The ranking points of one match, by side and rule. */
export type MatchRp = Record<string, Record<string, number>>;

export interface RecountRecord {
  at: string;
  eventId: string;
  says: string;
  reason: string;
  /** The event level from this recount on. Absent when it did not change. */
  level?: string;
  moves: RankMove[];
  /** The desk said that the teams know. */
  told?: true;
}

export interface RecountChoice extends RecountChange {
  label: string;
  from: string;
  to: string;
  /** Every number that changes, in words. */
  says: string;
  /** With another event level: the official numbers of its bonuses. */
  numbers?: string;
}

/** What may be counted again: a ranking bonus that is not the official one, or an event level whose bonuses all have an official number. */
export function recountChoices(pack: SeasonPack, settings: EventSettings, rules: EventRules | undefined, state: OpenArenaState): RecountChoice[] {
  return settingRows(pack, settings, rules, state).flatMap((row): RecountChoice[] => {
    if (row.kind === 'goal') {
      if (row.officialValue === null || row.value === row.officialValue) return [];
      const to = settingWords(row, row.officialValue);
      return [{ key: row.key, value: row.officialValue, label: row.label, from: row.words, to, says: `${row.label} from ${row.words} to ${to}` }];
    }
    if (row.key !== 'event.tier') return [];
    return row.choices!.flatMap(({ value, label }) => {
      const goals = settingDefs(pack, { eventTier: String(value) }).filter((d) => d.kind === 'goal');
      if (value === row.value || goals.some((d) => d.officialValue === null)) return [];
      const numbers = goals.map((d) => `${d.label} ${d.official}`).join(', ');
      return [{ key: row.key, value, label: row.label, from: row.words, to: label, says: `${row.label} from ${row.words} to ${label}, with its official numbers: ${numbers}`, numbers }];
    });
  });
}

export interface RecountPlan {
  changes: RuleChange[];
  /** The new event level, when that is what was wrong. */
  level?: { from: RuleValue; to: string };
  rules: EventRules;
  tier: string;
  /** The points by match, for every match whose points change. */
  matches: Record<string, MatchRp>;
  /** The state's results with those points in them. */
  results: Record<string, MatchResult>;
  counted: number;
}

const isQualification = (state: Pick<OpenArenaState, 'matches'>, k: string): boolean => state.matches.byKey[k]?.match.level === 'qualification';

/** One side's points with the new bonuses. The win, tie and loss points stay, and so does a bonus of a result that has no numbers to count. */
function pointsAgain(season: SeasonPack, now: SeasonPack, side: MatchResult['sides'][number], tier: string): Record<string, number> {
  const bonuses = new Map(season.ranking.rankingPointRules.flatMap((r) => (r.when === 'threshold' ? [[r.id, r.aggregate] as const] : [])));
  const kept = Object.entries(side.rankingPoints).filter(([id]) => !bonuses.has(id) || side.aggregates[bonuses.get(id)!] === undefined);
  const won = now.ranking.rankingPointRules.flatMap((r) => (r.when === 'threshold' && goalReached(r, side.aggregates, tier) ? [[r.id, r.rp] as const] : []));
  return Object.fromEntries([...kept, ...won]);
}

/** Works the recount out, or null when this change is not one of recountChoices(). `season`: the pack as it was published. */
export function planRecount(season: SeasonPack, settings: EventSettings, state: OpenArenaState, change: RecountChange): RecountPlan | null {
  const { rules } = state.event;
  if (!recountChoices(season, settings, rules, state).some((c) => c.key === change.key && c.value === change.value)) return null;
  // The lock is what this step lifts; every other check of a change stays.
  const rows = settingRows(season, settings, rules, state).map((r) => ({ ...r, lockState: { open: true, says: '' } }));
  const p = planChanges(rows, rules, [{ key: change.key, value: change.value }]);
  if (!p.ok) return null;
  const next: Record<string, RuleValue> = { ...rules };
  for (const { key, to } of p.rules) {
    if (to === null) delete next[key];
    else next[key] = to;
  }
  const tier = p.event.eventTier ?? (settings.eventTier || 'standard');
  const now = packWithRules(season, next, tier);
  const matches: RecountPlan['matches'] = {};
  const keys = Object.keys(state.scoring.results).filter((k) => isQualification(state, k));
  for (const k of keys) {
    const r = state.scoring.results[k]!;
    const rp = Object.fromEntries(r.sides.map((s) => [s.id, pointsAgain(season, now, s, tier)]));
    if (r.sides.some((s) => !samePoints(s.rankingPoints, rp[s.id]!))) matches[k] = rp;
  }
  return { changes: p.rules, ...(p.event.eventTier === undefined ? {} : { level: { from: settings.eventTier || 'standard', to: tier } }), rules: next, tier, matches, results: withRecount(state.scoring.results, matches), counted: keys.length };
}

function samePoints(a: Record<string, number>, b: Record<string, number>): boolean {
  return Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);
}

/** The results with the points of a recount in them. */
export function withRecount(results: Record<string, MatchResult>, matches: Record<string, MatchRp>): Record<string, MatchResult> {
  const out = { ...results };
  for (const [k, rp] of Object.entries(matches)) {
    const r = out[k];
    if (r) out[k] = { ...r, sides: r.sides.map((s) => ({ ...s, rankingPoints: { ...(rp[s.id] ?? s.rankingPoints) } })) };
  }
  return out;
}
