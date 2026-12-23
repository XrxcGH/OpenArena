/**
 * Alliance selection. The top seeds are captains; alliances pick in serpentine
 * order. An accepted invitation to a lower captain moves the alliances below
 * it up one and seats the highest seed left as the last captain.
 */

import type { AllianceRules, SeasonPack } from '@openarena/schemas';
import type { EventSettings } from '../event.js';
import { emptyPlayoffs, type OpenArenaState, type PlayoffAnswer, type PlayoffsSlice } from '../state.js';
import { PLAYOFF_SAYS } from './playoff-says.js';

export interface SelectionRules {
  allianceCount: number;
  picksPerAlliance: number;
  captainPromotion: boolean;
  declinedCannotBePicked: boolean;
}

export interface AllianceView {
  alliance: number;
  captain: string;
  picks: string[];
  backup: string | null;
  replaced: string | null;
  /** The teams that play: captain and picks, with a backup in the replaced team's place. */
  lineup: string[];
}

export interface SelectionClock {
  alliance: number;
  round: number;
  pick: number;
  of: number;
}

export interface SelectionView {
  alliances: AllianceView[];
  /** Ranked teams on no alliance, in seed order (declined teams included). */
  available: string[];
  declined: string[];
  onClock: SelectionClock | null;
  complete: boolean;
  /** The alliance on the clock has no team it may pick. */
  stuck: boolean;
  last: PlayoffAnswer | null;
}

/** Serpentine pick order: (4, 2) gives 1, 2, 3, 4, 4, 3, 2, 1. */
export function selectionOrder(count: number, picks: number): number[] {
  const out: number[] = [];
  for (let round = 0; round < picks; round += 1) {
    const ids = Array.from({ length: count }, (_, i) => i + 1);
    out.push(...(round % 2 === 0 ? ids : ids.reverse()));
  }
  return out;
}

/**
 * The teams alliance selection seeds from, in rank order: ranked with at
 * least one counted match, and not withdrawn on Schedule (a later late-team
 * change brings a withdrawn team back).
 */
export function selectionSeeds(state: Pick<OpenArenaState, 'rankings' | 'schedule'>): string[] {
  const withdrawn = new Set<string>();
  for (const e of state.schedule.edits ?? []) {
    if (e.kind === 'withdraw') withdrawn.add(e.team);
    else if (e.kind === 'lateTeam') withdrawn.delete(e.team);
  }
  const rows = state.rankings.standings?.rows ?? [];
  return rows
    .filter((r) => r.matchesCounted > 0 && !withdrawn.has(r.team))
    .sort((a, b) => a.rank - b.rank)
    .map((r) => r.team);
}

/** The fewest ranked teams any of the pack's playoff formats needs, or null without alliances or formats. */
export function fewestPlayoffTeams(pack: Pick<SeasonPack, 'alliances' | 'playoffFormats'>): number | null {
  const size = pack.alliances?.size ?? 0;
  const counts = pack.playoffFormats.map((f) => f.alliances).filter((c) => c >= 2);
  return size >= 1 && counts.length > 0 ? Math.min(...counts) * size : null;
}

/** The pack's alliance count for this many teams, or null when no row covers it. */
export function defaultAllianceCount(rules: AllianceRules, teamCount: number): number | null {
  const row = rules.allianceCountByTeams.find(([min, max]) => teamCount >= min && teamCount <= max);
  return row ? row[2] : null;
}

export interface AllianceCountChoice {
  count: number;
  formats: Array<{ id: string; label: string }>;
}

/** Every alliance count with a playoff format and enough teams for full alliances, ascending. */
export function allianceCountChoices(pack: Pick<SeasonPack, 'alliances' | 'playoffFormats'>, teamCount: number): AllianceCountChoice[] {
  const size = pack.alliances?.size ?? 0;
  if (!pack.alliances || size < 1) return [];
  const counts = [...new Set(pack.playoffFormats.map((f) => f.alliances))].filter((c) => c >= 2 && c * size <= teamCount).sort((a, b) => a - b);
  return counts.map((count) => ({ count, formats: pack.playoffFormats.filter((f) => f.alliances === count).map((f) => ({ id: f.id, label: f.label })) }));
}

/** The count and format the desk starts with: the event settings when they fit, else the pack's row, else the largest allowed. */
export function defaultChoice(
  pack: Pick<SeasonPack, 'alliances' | 'playoffFormats'>,
  teamCount: number,
  settings?: Pick<EventSettings, 'allianceCount' | 'playoffFormat'> | null,
): { count: number; formatId: string } | null {
  const choices = allianceCountChoices(pack, teamCount);
  if (choices.length === 0) return null;
  const has = (n: number | null | undefined) => (typeof n === 'number' ? choices.find((c) => c.count === n) : undefined);
  const row = pack.alliances ? defaultAllianceCount(pack.alliances, teamCount) : null;
  const choice = has(settings?.allianceCount) ?? has(row) ?? choices[choices.length - 1]!;
  const fmt = choice.formats.find((f) => f.id === settings?.playoffFormat) ?? choice.formats[0]!;
  return { count: choice.count, formatId: fmt.id };
}

/** Selection from the seeds and the answers so far. */
export function foldSelection(seedOrder: readonly string[], rules: SelectionRules, answers: readonly PlayoffAnswer[]): SelectionView {
  const count = rules.allianceCount;
  const alliances: AllianceView[] = Array.from({ length: count }, (_, i) => ({ alliance: i + 1, captain: seedOrder[i] ?? '', picks: [], backup: null, replaced: null, lineup: [] }));
  const order = selectionOrder(count, rules.picksPerAlliance);
  const declined: string[] = [];
  const onAny = (t: string) => alliances.some((a) => a.captain === t || a.picks.includes(t));
  let turn = 0;
  for (const a of answers) {
    if (turn >= order.length) break;
    const clock = order[turn]!;
    if (a.response === 'declined') {
      if (!declined.includes(a.team)) declined.push(a.team);
      continue;
    }
    const captainOf = alliances.find((x) => x.captain === a.team && x.alliance > clock);
    alliances[clock - 1]!.picks.push(a.team);
    if (captainOf) {
      // The alliances below move up one; the highest seed left becomes the last captain.
      for (let k = captainOf.alliance; k < count; k += 1) alliances[k - 1]!.captain = alliances[k]!.captain;
      alliances[count - 1]!.captain = '';
      alliances[count - 1]!.captain = seedOrder.find((t) => !onAny(t)) ?? '';
    }
    turn += 1;
  }
  for (const a of alliances) a.lineup = [a.captain, ...a.picks].filter((t) => t !== '');
  const available = seedOrder.filter((t) => !onAny(t));
  const complete = turn >= order.length;
  let onClock: SelectionClock | null = null;
  let stuck = false;
  if (!complete) {
    const alliance = order[turn]!;
    onClock = { alliance, round: Math.floor(turn / count) + 1, pick: (turn % count) + 1, of: count };
    const free = available.some((t) => !(rules.declinedCannotBePicked && declined.includes(t)));
    // Inviting a lower captain needs a team left to take that captain's place.
    const captain = onClock.round === 1 && rules.captainPromotion && available.length > 0 && alliances.some((x) => x.alliance > alliance && x.captain !== '');
    stuck = !free && !captain;
  }
  return { alliances, available, declined, onClock, complete, stuck, last: answers[answers.length - 1] ?? null };
}

/** The first reason an answer is refused, or null. */
export function answerProblem(view: SelectionView, rules: SelectionRules, a: { alliance: number; team: string; response: 'accepted' | 'declined' }): string | null {
  if (view.complete || !view.onClock) return PLAYOFF_SAYS.complete;
  const clock = view.onClock;
  if (a.alliance !== clock.alliance) return PLAYOFF_SAYS.notChoosing(a.alliance, clock.alliance);
  const on = view.alliances.find((x) => x.captain === a.team || x.picks.includes(a.team));
  if (!on && !view.available.includes(a.team)) return PLAYOFF_SAYS.notInRankings(a.team);
  if (on && on.captain === a.team && on.alliance !== clock.alliance) {
    if (clock.round > 1) return PLAYOFF_SAYS.captainRound;
    if (!rules.captainPromotion) return PLAYOFF_SAYS.noPromotion;
    if (on.alliance < clock.alliance) return PLAYOFF_SAYS.higherCaptain(a.team, on.alliance, clock.alliance);
    return rules.declinedCannotBePicked && view.declined.includes(a.team) ? PLAYOFF_SAYS.declinedBefore(a.team) : null;
  }
  if (on) return PLAYOFF_SAYS.onAlliance(a.team, on.alliance);
  if (rules.declinedCannotBePicked && view.declined.includes(a.team)) return PLAYOFF_SAYS.declinedBefore(a.team);
  return null;
}

/** What an accepted invitation to a lower captain does, in one sentence, or null. */
export function promotionPreview(view: SelectionView, seedOrder: readonly string[], team: string): string | null {
  const clock = view.onClock;
  if (!clock || clock.round !== 1) return null;
  const captainOf = view.alliances.find((x) => x.captain === team && x.alliance > clock.alliance);
  if (!captainOf) return null;
  const next = seedOrder.find((t) => view.available.includes(t));
  if (!next) return null;
  return PLAYOFF_SAYS.promotion(team, captainOf.alliance, next, view.alliances.length);
}

export function selectionRules(slice: PlayoffsSlice): SelectionRules {
  const s = slice.selection;
  return { allianceCount: s.allianceCount, picksPerAlliance: s.picksPerAlliance, captainPromotion: s.captainPromotion, declinedCannotBePicked: s.declinedCannotBePicked };
}

/** Selection as it stands, with any backup in its replaced team's place; null before it starts. */
export function selectionView(slice: PlayoffsSlice | undefined): SelectionView | null {
  const p = slice ?? emptyPlayoffs();
  if (p.selection.status === 'none') return null;
  const view = foldSelection(p.selection.seedOrder, selectionRules(p), p.selection.answers);
  for (const b of p.backups) {
    const a = view.alliances.find((x) => x.alliance === b.alliance);
    if (!a || a.backup) continue;
    a.backup = b.backup;
    a.replaced = b.replaced;
    a.lineup = a.lineup.map((t) => (t === b.replaced ? b.backup : t));
  }
  const used = new Set(p.backups.map((b) => b.backup));
  view.available = view.available.filter((t) => !used.has(t));
  return view;
}
