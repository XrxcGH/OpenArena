/** Words for results, shared by the operator UI and the CSV exports so both read the same. */

import type { RankingRules, Tiebreaker } from '@openarena/schemas';
import { capital } from './capital.js';
import type { Dispute, DisputeState, MatchResult, RankingRow } from './results.js';

/** A team's name for a table: the short name first, or the full name first. Empty when neither is set. */
export function teamLabel(t: { displayName?: string; shortName?: string } | null | undefined, form: 'short' | 'full' = 'short'): string {
  const short = t?.shortName?.trim() ?? '';
  const full = t?.displayName?.trim() ?? '';
  return form === 'short' ? short || full : full || short;
}

/** The winning side id, or null on a tie or when it cannot tell. A disqualification or a tiebreaker that decided a playoff match comes before the score. */
export function winningSide(r: Pick<MatchResult, 'result' | 'outcome' | 'sides'>): string | null {
  const flag = r.outcome ?? r.result;
  if (flag) return flag.tie ? null : flag.winner;
  if (r.sides.length !== 2) return null;
  const [a, b] = r.sides as [MatchResult['sides'][number], MatchResult['sides'][number]];
  if (a.score === b.score) return null;
  return a.score > b.score ? a.id : b.id;
}

/** "Blue wins by disqualification", "Blue wins on major foul points", or "Tie, both sides disqualified" when that decided a playoff match; empty when the score did. */
export function outcomeWords(r: Pick<MatchResult, 'outcome'>, label: (id: string) => string = capital): string {
  if (!r.outcome) return '';
  if (r.outcome.tie || r.outcome.winner === null) return 'Tie, both sides disqualified';
  return `${label(r.outcome.winner)} wins ${r.outcome.reason === 'tiebreak' ? `on ${r.outcome.criterion ?? 'a tiebreaker'}` : 'by disqualification'}`;
}

/** "Red wins", "Tie", or "Red wins (unofficial)", and how when a disqualification or a tiebreaker decided it. Never "Leading". Empty when there is no winner to name. */
export function resultWords(r: Pick<MatchResult, 'official' | 'result' | 'outcome' | 'sides'>, label: (id: string) => string = capital): string {
  const tie = r.result ? r.result.tie : r.sides.length === 2 && r.sides[0]!.score === r.sides[1]!.score;
  const w = tie ? null : winningSide(r);
  const words = r.outcome ? outcomeWords(r, label) : tie ? 'Tie' : w ? `${label(w)} wins` : '';
  return words && !r.official ? `${words} (unofficial)` : words;
}

export const DISPUTE_WORDS: Record<DisputeState, string> = {
  disputed: 'Requested',
  upheld: 'Score stands',
  corrected: 'Score corrected',
};

export interface DisputeRow extends Dispute {
  open: boolean;
  /** When the team first asked. */
  firstAt: string;
}

/** One row per match and team: the latest state wins. Open requests first, then newest first. */
export function disputeRows(disputes: Dispute[]): DisputeRow[] {
  const byPair = new Map<string, DisputeRow>();
  for (const d of disputes) {
    const key = `${d.matchKey}\u0000${d.team}`;
    const prev = byPair.get(key);
    byPair.set(key, { ...d, open: d.state === 'disputed', firstAt: prev?.firstAt ?? d.at });
  }
  return [...byPair.values()].sort((a, b) => (a.open !== b.open ? (a.open ? -1 : 1) : b.at.localeCompare(a.at)));
}

export interface RankingColumn {
  id: string;
  label: string;
  decimals: number;
}

export interface RankingLayout {
  score: RankingColumn;
  tiebreakers: RankingColumn[];
  /** True when the pack ends with a seeded random draw. */
  draw: boolean;
}

export const DRAW_NOTE = 'Teams that are still tied after every column are put in order by a random draw.';

const col = (t: Tiebreaker): RankingColumn => ({ id: t.id, label: t.label, decimals: t.key.kind === 'average' ? 2 : 0 });

/** The ranking columns a person reads: one score column, then the named tiebreakers. No duplicate score column and no random column. */
export function rankingColumns(rules: Pick<RankingRules, 'method' | 'rankingPointRules' | 'tiebreakers'> | null | undefined): RankingLayout {
  if (!rules) return { score: { id: 'rankingScore', label: 'Ranking score', decimals: 2 }, tiebreakers: [], draw: false };
  const keyed = rules.tiebreakers.filter((t) => t.key.kind !== 'random' && t.key.kind !== 'rankingScore');
  const draw = rules.tiebreakers.some((t) => t.key.kind === 'random');
  if (rules.rankingPointRules.length === 0 && keyed.length > 0) {
    return { score: col(keyed[0]!), tiebreakers: keyed.slice(1).map(col), draw };
  }
  const scoreLabel = rules.tiebreakers.find((t) => t.key.kind === 'rankingScore')?.label ?? 'Ranking score';
  return {
    score: { id: 'rankingScore', label: scoreLabel, decimals: rules.method === 'averageRp' ? 2 : 0 },
    tiebreakers: keyed.map(col),
    draw,
  };
}

/** The score column for the venue screens, with a heading that fits them. */
export function screenRanking(rules: Parameters<typeof rankingColumns>[0]): { id: string; word: string; decimals: number } {
  const { id, label, decimals } = rankingColumns(rules).score;
  const key = rules?.tiebreakers.find((t) => t.id === id)?.key;
  const word = id === 'rankingScore' ? 'RP' : key?.kind === 'average' && key.aggregate === 'total' ? 'AVG SCORE' : label.toUpperCase();
  return { id, word, decimals };
}

export function rankingValue(row: RankingRow, c: RankingColumn): string {
  const v = c.id === 'rankingScore' ? row.rankingScore : (row.tiebreakers[c.id] ?? 0);
  return v.toFixed(c.decimals);
}
