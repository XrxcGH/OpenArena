/**
 * The score cards under a posted result: a side's points in the groups a
 * viewer knows (AUTO FUEL, CLIMB, HIVE), and what each ranking point needs.
 * Groups come from the pack's `screenWords`, by field tag; a field with no
 * known tag counts under its period. Totals only, never a station, a tablet, or a team.
 */

import type { Contribution, MatchBreakdown } from '@openarena/domain';
import type { ScoringField, SeasonPack } from '@openarena/schemas';

export interface ScoreCard {
  id: string;
  label: string;
  icon: string;
}

/** What the live score counts beside the points: "58 FUEL", "1 TIP". */
export interface PieceCounter {
  label: string;
  one: string;
  icon: string;
  /** The side counts that add up to it. */
  fields: string[];
}

export interface RpGoal {
  id: string;
  label: string;
  aggregate: string;
  need: number;
}

/** The words of the seasons before packs had `screenWords`. */
const BY_TAG: Record<string, ScoreCard> = {
  tower: { id: 'climb', label: 'CLIMB', icon: 'climb' },
  tips: { id: 'hive', label: 'HIVE', icon: 'hive' },
  hive: { id: 'hive', label: 'HIVE', icon: 'hive' },
  flower: { id: 'flowers', label: 'FLOWERS', icon: 'flower' },
  garden: { id: 'garden', label: 'GARDEN', icon: 'garden' },
  swarm: { id: 'park', label: 'LEAVE + PARK', icon: 'park' },
  mobility: { id: 'park', label: 'LEAVE + PARK', icon: 'park' },
};
/** Game pieces scored in both periods get a card for each. */
const PIECES: Record<string, string> = { fuel: 'FUEL', gears: 'GEARS' };
/** The game piece a viewer follows during a match, by the tag its counts have. */
const COUNTERS: Record<string, Omit<PieceCounter, 'fields'>> = {
  fuel: { label: 'FUEL', one: 'FUEL', icon: 'goal' },
  tips: { label: 'TIPS', one: 'TIP', icon: 'hive' },
  gears: { label: 'GEARS', one: 'GEAR', icon: 'goal' },
};
/** The order the cards stand in after the game pieces, where the fields have another one. */
const LATER = ['park'];
const FOULS: ScoreCard = { id: 'foul', label: 'FOUL PTS', icon: 'flag' };

function cardOf(pack: SeasonPack, field: ScoringField): ScoreCard {
  if (field.credit.to === 'opponent') return FOULS;
  for (const tag of field.tags ?? []) {
    const own = pack.screenWords?.cards?.[tag];
    if (own) return { id: `tag-${tag}`, ...own };
    if (BY_TAG[tag]) return BY_TAG[tag];
    if (PIECES[tag]) return field.period === 'auto' ? { id: `auto-${tag}`, label: `AUTO ${PIECES[tag]}`, icon: 'auto' } : { id: `teleop-${tag}`, label: `TELEOP ${PIECES[tag]}`, icon: 'tele' };
  }
  const period = pack.periods.find((p) => p.id === field.period);
  return { id: `period-${field.period}`, label: (period?.scoreLabel ?? period?.label ?? 'SCORE').split(',')[0]!.toUpperCase(), icon: field.period === 'auto' ? 'auto' : 'goal' };
}

/** The pack's score cards in the order its fields score, game pieces first and fouls last. */
export function scoreCards(pack: SeasonPack): ScoreCard[] {
  const out = new Map<string, ScoreCard>();
  for (const f of pack.scoringSchema.fields) {
    if (f.points === 0) continue;
    const card = cardOf(pack, f);
    if (card !== FOULS && !out.has(card.id)) out.set(card.id, card);
  }
  if (pack.scoringSchema.fields.some((f) => f.credit.to === 'opponent' && f.points !== 0)) out.set(FOULS.id, FOULS);
  // The game pieces of both periods stand side by side.
  const piece = (c: ScoreCard) => (/^(auto|teleop)-/.test(c.id) ? 0 : c === FOULS ? 3 : LATER.includes(c.id) ? 2 : 1);
  return [...out.values()].sort((a, b) => piece(a) - piece(b));
}

/** The game piece of the pack, or null when it counts none. */
export function pieceCounter(pack: SeasonPack): PieceCounter | null {
  const own = pack.screenWords?.pieces;
  for (const [tag, words] of own ? [[own.tag, { label: own.label, one: own.one, icon: own.icon }] as const] : Object.entries(COUNTERS)) {
    const fields = pack.scoringSchema.fields.filter((f) => f.scope === 'side' && f.kind === 'count' && f.tags?.includes(tag)).map((f) => f.id);
    if (fields.length > 0) return { ...words, fields };
  }
  return null;
}

/** How many game pieces a side has in a breakdown. */
export function piecesOf(counter: PieceCounter, breakdown: MatchBreakdown, side: string): number {
  return counter.fields.reduce((n, id) => n + (Number(breakdown.sides[side]?.values[id]) || 0), 0);
}

/** A side's points for each of `scoreCards(pack)`, in the same order. */
export function cardPoints(pack: SeasonPack, contributions: Contribution[]): number[] {
  const fields = new Map(pack.scoringSchema.fields.map((f) => [f.id, f]));
  const sum: Record<string, number> = {};
  for (const c of contributions) {
    const f = fields.get(c.field);
    if (f) sum[cardOf(pack, f).id] = (sum[cardOf(pack, f).id] ?? 0) + c.points;
  }
  return scoreCards(pack).map((c) => sum[c.id] ?? 0);
}

/** What a viewer calls the number a ranking point counts. */
const GOAL_WORDS: Record<string, string> = { towerPoints: 'CLIMB', swarm: 'LEAVE + PARK', mobility: 'LEAVE + PARK' };

/** The ranking points that need a number, with that number at the event's tier. One not published yet is left out. */
export function rpGoals(pack: SeasonPack, tier = 'standard'): RpGoal[] {
  return pack.ranking.rankingPointRules.flatMap((r) => {
    if (r.when !== 'threshold') return [];
    const need = r.atLeast[tier] === undefined ? r.atLeast.standard : r.atLeast[tier];
    return need === null || need === undefined ? [] : [{ id: r.id, label: pack.screenWords?.goals?.[r.aggregate] ?? GOAL_WORDS[r.aggregate] ?? r.aggregate.toUpperCase(), aggregate: r.aggregate, need }];
  });
}
