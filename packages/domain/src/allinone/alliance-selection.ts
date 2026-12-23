/**
 * Alliance selection. The top seeds are captains; alliances pick in serpentine
 * order. An accepted invitation to a lower captain moves the alliances below
 * it up one and seats the highest seed left as the last captain.
 */

import type { AllianceRules, SeasonPack } from '@openarena/schemas';
import type { EventSettings } from '../event.js';
import type { MatchState } from '../match.js';
import { emptyPlayoffs, type OpenArenaState, type PlayoffAnswer, type PlayoffsSlice } from '../state.js';
import { PLAYOFF_SAYS } from './playoff-says.js';
import { sidesPlayed, withdrawnTeams } from './schedule-edit.js';
import { runAsSelectionView } from './selection-run.js';

const DONE: readonly MatchState[] = ['committed', 'posted'];

export interface SelectionRules {
  allianceCount: number;
  picksPerAlliance: number;
  captainPromotion: boolean;
  declinedCannotBePicked: boolean;
  /** An alliance may play short of teams when none is left to pick. */
  incompleteAlliances?: boolean;
}

export interface AllianceView {
  alliance: number;
  captain: string;
  picks: string[];
  backup: string | null;
  replaced: string | null;
  /** The teams that play: captain and picks, with a backup in the replaced team's place. */
  lineup: string[];
  /** Every team of the alliance, also the one that sits out. Only on a selection that runs step by step. */
  members?: string[];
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
  /** Teams marked not taking part. Neither seated nor available. */
  out: string[];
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
 * least one counted match, and not withdrawn on Schedule (a withdrawn team put
 * back in the schedule since is seeded again).
 */
export function selectionSeeds(state: Pick<OpenArenaState, 'rankings' | 'schedule'>): string[] {
  const withdrawn = new Set(withdrawnTeams(state.schedule.edits));
  const rows = state.rankings.standings?.rows ?? [];
  return rows
    .filter((r) => r.matchesCounted > 0 && !withdrawn.has(r.team))
    .sort((a, b) => a.rank - b.rank)
    .map((r) => r.team);
}

/** Withdrawn teams that would be seeded if they were put back, in rank order. */
export function withdrawnSeeds(state: Pick<OpenArenaState, 'rankings' | 'schedule'>): string[] {
  const seeds = selectionSeeds(state);
  return selectionSeeds({ ...state, schedule: { ...state.schedule, edits: [] } }).filter((t) => !seeds.includes(t));
}

/** Why a team is not among the teams of alliance selection, in words that say what to do next. */
export function notSeededSays(state: Pick<OpenArenaState, 'rankings' | 'schedule' | 'playoffs'>, team: string): string {
  if (withdrawnTeams(state.schedule.edits).includes(team)) return PLAYOFF_SAYS.withdrawn(team);
  if ((state.playoffs?.selection.status ?? 'none') !== 'none' && selectionSeeds(state).includes(team)) return PLAYOFF_SAYS.notSeeded(team);
  return PLAYOFF_SAYS.notInRankings(team);
}

/** Why a team that is neither on an alliance nor in the backup pool cannot be a backup. */
export function notBackupSays(state: Pick<OpenArenaState, 'rankings' | 'schedule' | 'playoffs'>, team: string): string {
  if (state.playoffs?.notPlaying?.includes(team)) return PLAYOFF_SAYS.backupOut(team);
  if (withdrawnTeams(state.schedule.edits).includes(team)) return PLAYOFF_SAYS.backupWithdrawn(team);
  if (selectionView(state.playoffs)?.out.includes(team)) return PLAYOFF_SAYS.backupOut(team);
  return selectionSeeds(state).includes(team) ? PLAYOFF_SAYS.backupNotSeeded(team) : PLAYOFF_SAYS.notInRankings(team);
}

/**
 * How many teams the bracket size counts: every ranked team that came to a committed
 * qualification match, whether or not it takes part in the playoffs. A team
 * that was only ever a no-show is left out (FTC manual 13.7.2, Table 13-2).
 */
export function playoffTeamCount(state: Pick<OpenArenaState, 'matches' | 'rankings' | 'scoring'>): number {
  const came = new Set<string>();
  for (const { match, state: at } of Object.values(state.matches.byKey)) {
    if (match.level !== 'qualification' || !DONE.includes(at)) continue;
    for (const s of sidesPlayed(match.sides, state.scoring.results[match.matchKey])) {
      const absent = (s.noShows ?? []).map((n) => n.team);
      for (const t of s.teams) if (!absent.includes(t)) came.add(t);
    }
  }
  return (state.rankings.standings?.rows ?? []).filter((r) => came.has(r.team)).length;
}

/**
 * The fewest ranked teams any of the pack's playoff formats needs, or null without alliances or formats. One team an
 * alliance is enough when the pack lets one play short and `teamCount`, every team that played, fills them all.
 */
export function fewestPlayoffTeams(pack: Pick<SeasonPack, 'alliances' | 'playoffFormats'>, teamCount = 0): number | null {
  const size = pack.alliances?.size ?? 0;
  const counts = pack.playoffFormats.map((f) => f.alliances).filter((c) => c >= 2);
  if (size < 1 || counts.length === 0) return null;
  const fewest = Math.min(...counts);
  return pack.alliances!.incompleteAlliances && fewest * size <= teamCount ? fewest : fewest * size;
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

/**
 * Every alliance count with a playoff format and enough teams, ascending.
 * `teamCount` is every team that played qualification matches, and `present`
 * the ones taking part. Alliances must be complete unless the pack lets one
 * play short; then each still needs a captain.
 */
export function allianceCountChoices(pack: Pick<SeasonPack, 'alliances' | 'playoffFormats'>, teamCount: number, present = teamCount): AllianceCountChoice[] {
  const size = pack.alliances?.size ?? 0;
  if (!pack.alliances || size < 1) return [];
  const counts = [...new Set(pack.playoffFormats.map((f) => f.alliances))].filter((c) => c >= 2 && c * size <= teamCount && (pack.alliances!.incompleteAlliances ? c : c * size) <= present).sort((a, b) => a - b);
  return counts.map((count) => ({ count, formats: pack.playoffFormats.filter((f) => f.alliances === count).map((f) => ({ id: f.id, label: f.label })) }));
}

/** The alliance count the season manual forms from this many teams when OpenArena has no bracket for it, else null. */
export function missingManualCount(pack: Pick<SeasonPack, 'alliances'>, teamCount: number): number | null {
  return pack.alliances?.manualCountsWithoutBracket?.find(([min, max]) => teamCount >= min && teamCount <= max)?.[2] ?? null;
}

/** The count and format the desk starts with: the event settings when they fit, else the pack's row, else the largest allowed. */
export function defaultChoice(
  pack: Pick<SeasonPack, 'alliances' | 'playoffFormats'>,
  teamCount: number,
  settings?: Pick<EventSettings, 'allianceCount' | 'playoffFormat'> | null,
  present = teamCount,
): { count: number; formatId: string } | null {
  const choices = allianceCountChoices(pack, teamCount, present);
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
    const captain =
      onClock.round === 1 && rules.captainPromotion && available.length > 0 && alliances.some((x) => x.alliance > alliance && x.captain !== '' && !(rules.declinedCannotBePicked && declined.includes(x.captain)));
    stuck = !free && !captain;
  }
  return { alliances, available, declined, out: [], onClock, complete, stuck, last: answers[answers.length - 1] ?? null };
}

/** The first reason an answer is refused, or null. */
export function answerProblem(view: SelectionView, rules: SelectionRules, a: { alliance: number; team: string; response: 'accepted' | 'declined' }): string | null {
  if (view.complete || !view.onClock) return PLAYOFF_SAYS.complete;
  const clock = view.onClock;
  if (a.alliance !== clock.alliance) return PLAYOFF_SAYS.notChoosing(a.alliance, clock.alliance);
  const on = view.alliances.find((x) => x.captain === a.team || x.picks.includes(a.team));
  if (view.out.includes(a.team)) return PLAYOFF_SAYS.outRefused(a.team);
  if (!on && !view.available.includes(a.team)) return PLAYOFF_SAYS.notInRankings(a.team);
  if (on && on.captain === a.team && on.alliance !== clock.alliance) {
    if (clock.round > 1) return PLAYOFF_SAYS.captainRound;
    if (!rules.captainPromotion) return PLAYOFF_SAYS.noPromotion;
    if (on.alliance < clock.alliance) return PLAYOFF_SAYS.higherCaptain(a.team, on.alliance, clock.alliance);
    if (rules.declinedCannotBePicked && view.declined.includes(a.team)) return PLAYOFF_SAYS.declinedBefore(a.team);
    return a.response === 'accepted' && view.available.length === 0 ? PLAYOFF_SAYS.noNextCaptain(a.team) : null;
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
  return { allianceCount: s.allianceCount, picksPerAlliance: s.picksPerAlliance, captainPromotion: s.captainPromotion, declinedCannotBePicked: s.declinedCannotBePicked, ...(s.incompleteAlliances ? { incompleteAlliances: true } : {}) };
}

/** Selection as it stands, with any backup in its replaced team's place; null before it starts. */
export function selectionView(slice: PlayoffsSlice | undefined): SelectionView | null {
  const p = slice ?? emptyPlayoffs();
  if (p.selection.status === 'none') return null;
  if (p.selection.run) return runAsSelectionView(p);
  // A team not taking part is never seated, so every captain below it moves up one (FTC T701, FRC T601).
  const out = p.notPlaying ?? [];
  const view = foldSelection(out.length > 0 ? p.selection.seedOrder.filter((t) => !out.includes(t)) : p.selection.seedOrder, selectionRules(p), p.selection.answers);
  view.out = p.selection.seedOrder.filter((t) => out.includes(t));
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

/** True when selection may finish: every alliance is full, or no team is left to pick and the season lets an alliance play short. */
export function selectionCanFinish(view: SelectionView, rules: SelectionRules): boolean {
  return view.complete || (view.stuck && rules.incompleteAlliances === true && view.alliances.every((a) => a.captain !== ''));
}

/**
 * Why a team cannot be marked not taking part, or taking part again, or null.
 * Free before selection starts; after that only while no alliance that has
 * chosen would change.
 */
export function takingPartProblem(slice: PlayoffsSlice, team: string, takingPart: boolean): string | null {
  if (slice.bracket.published) return PLAYOFF_SAYS.locked;
  if (slice.selection.status === 'final') return PLAYOFF_SAYS.reopenFirst;
  const out = slice.notPlaying ?? [];
  if (out.includes(team) !== takingPart) return takingPart ? PLAYOFF_SAYS.alreadyIn(team) : PLAYOFF_SAYS.alreadyOut(team);
  if (slice.selection.status === 'none') return null;
  if (!slice.selection.seedOrder.includes(team)) return PLAYOFF_SAYS.notInRankings(team);
  const before = selectionView(slice)!;
  const picked = before.alliances.find((a) => a.picks.includes(team));
  if (picked) return PLAYOFF_SAYS.pickedAlready(team, picked.alliance);
  const after = selectionView({ ...slice, notPlaying: takingPart ? out.filter((t) => t !== team) : [...out, team] })!;
  const changed = before.alliances.find((a, i) => a.picks.length > 0 && (after.alliances[i]!.captain !== a.captain || after.alliances[i]!.picks.join() !== a.picks.join()));
  if (changed) return takingPart ? PLAYOFF_SAYS.cannotReturn(team) : PLAYOFF_SAYS.captainChose(changed.alliance);
  if (after.alliances.some((a) => a.captain === '')) return `${PLAYOFF_SAYS.tooFew(after.alliances.filter((a) => a.captain !== '').length, after.alliances.length)} ${PLAYOFF_SAYS.stuckTodo}`;
  return null;
}
