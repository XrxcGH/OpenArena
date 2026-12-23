/**
 * Alliance selection and the playoff bracket: pure folds of the playoffs
 * slice, so the core, the desk, and the screens agree.
 *
 * Selection: the top seeds are captains; alliances pick in serpentine order.
 * An accepted invitation to a lower captain moves the alliances below it up
 * one and seats the highest seed left as the last captain.
 *
 * Bracket: the pack's playoff format, in its order. The trailing entries that
 * share the last entry's two slots are the finals (F1, F2, ...); every other
 * entry is a playoff match numbered in list order (M1, M2, ...). Attempt 2 and
 * later of an entry is a tie replay. The bracket moves only on a committed or
 * posted result. The format's `finals` rule says when the finals end.
 */

import { formatMatchKey, type MatchOutcome } from '@openarena/event-log';
import type { AllianceRules, BracketMatch, PlayoffFormat, PlayoffTiebreaker, SeasonPack, SlotRef } from '@openarena/schemas';
import type { EventSettings } from '../event.js';
import { LAST_FINAL, type MatchLevel, type MatchState } from '../match.js';
import { message, type MessageId } from '../messages.js';
import type { MatchResult } from '../results.js';
import type { OpenArenaState, PlayoffAnswer, PlayoffsSlice } from '../state.js';
import { emptyPlayoffs } from '../state.js';
import { sidesPlayed, withdrawnTeams } from './schedule-edit.js';

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const list = (names: readonly string[]) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`);

/** A catalog line with its values filled in. */
function line(id: MessageId, values: Record<string, string | number> = {}): string {
  const m = message(id);
  return [m.what, m.todo].filter(Boolean).join(' ').replace(/\{(\w+)\}/g, (all, key: string) => String(values[key] ?? all));
}

/** Every sentence the desk shows for alliance selection and playoffs. */
export const PLAYOFF_SAYS = {
  title: 'Alliances and playoffs',
  sub: 'Alliance selection from the qualification rankings, then the playoff bracket.',
  noAlliances: 'This program has no alliances, so there is no alliance selection.',
  linked: 'The field system runs alliance selection and playoffs in linked mode.',
  linkedTodo: 'OpenArena shows what the field system sends.',
  noRankings: 'Alliance selection opens after a qualification match is committed.',
  notStarted: 'Start alliance selection first.',
  unposted: (name: string) => `${name} is committed and not posted yet. Post it first, then start alliance selection, so the screens never show rankings from a result nobody has seen.`,
  loadAfterPost: (next: string, waiting: string) => `${next} comes from the result of ${waiting}, which is not posted yet. Post ${waiting} first.`,
  openMatches: (n: number) => `${n} qualification ${plural(n, 'match has', 'matches have')} no committed result yet.`,
  openMatchesTodo: (asOfName: string) => `Commit them first, or start anyway. Captains come from the rankings after ${asOfName}.`,
  tooFew: (teams: number, count: number) => `${teams} teams is too few for ${count} alliances.`,
  tooFewTodo: 'Choose fewer alliances.',
  tooFewForAny: (teams: number, need: number) => `${teams} ranked ${plural(teams, 'team is', 'teams is')} too few for this season's playoffs. The smallest playoff needs ${need}.`,
  tooFewForAnyTodo: 'Add teams and commit their matches, or run the event without playoffs.',
  tooFewMarkedTodo: 'Bring back a team that is marked not taking part, or run the event without playoffs.',
  manualCount: (teams: number, count: number) => `The game manual forms ${count} alliances from ${teams} teams. OpenArena has no bracket for ${count} alliances yet, so choose one of these counts.`,
  noFormat: (count: number) => `This season has no playoff format for ${count} alliances.`,
  started: (count: number) => `Alliance selection started with ${count} alliances.`,
  restarted: (count: number) => `Alliance selection started over with ${count} alliances.`,
  alreadyStarted: 'Alliance selection is already under way. Restart it to start over.',
  rankingsAfter: (asOfName: string) => `Rankings after ${asOfName}`,
  clock: (c: SelectionClock) => `Alliance ${c.alliance} is choosing. Round ${c.round}, pick ${c.pick} of ${c.of}.`,
  promotion: (team: string, captainOf: number, next: string, last: number) =>
    `Team ${team} is the captain of alliance ${captainOf}. If it accepts, the alliances below move up one, and team ${next} becomes the captain of alliance ${last}.`,
  accepted: (team: string, alliance: number) => `Team ${team} joined alliance ${alliance}.`,
  declined: (team: string, alliance: number) => `Team ${team} declined. Alliance ${alliance} chooses again.`,
  declinedNote: (team: string) => `Team ${team} cannot be picked now, but it can still become a captain.`,
  complete: 'Every alliance is full.',
  notChoosing: (alliance: number, clock: number) => `Alliance ${alliance} is not choosing now. Alliance ${clock} is.`,
  notInRankings: (team: string) => `Team ${team} is not in the qualification rankings.`,
  withdrawn: (team: string) => line('playoffs.withdrawn', { team }),
  withdrawnList: (teams: string[]) => line('playoffs.withdrawnList', { teams: teams.join(', ') }),
  notSeeded: (team: string) => line('playoffs.notSeeded', { team }),
  backupOut: (team: string) => line('playoffs.backupOut', { team }),
  backupWithdrawn: (team: string) => line('playoffs.backupWithdrawn', { team }),
  backupNotSeeded: (team: string) => line('playoffs.backupNotSeeded', { team }),
  onAlliance: (team: string, alliance: number) => `Team ${team} is already on alliance ${alliance}.`,
  declinedBefore: (team: string) => `Team ${team} declined an invitation, so it cannot be picked.`,
  higherCaptain: (team: string, captainOf: number, clock: number) => `Team ${team} is the captain of alliance ${captainOf}, which chooses before alliance ${clock}.`,
  captainRound: 'Captains can be invited only in the first round.',
  noPromotion: 'This season does not let an alliance invite another captain.',
  undone: (a: Pick<PlayoffAnswer, 'team' | 'alliance' | 'response'>) => `Undone: team ${a.team} ${a.response} alliance ${a.alliance}.`,
  undoneFinal: 'Undone: the alliances are open again.',
  nothingToUndo: 'There is no answer to undo.',
  stuck: (alliance: number) => `No team is left for alliance ${alliance} to pick.`,
  stuckTodo: 'Restart alliance selection with fewer alliances.',
  incomplete: (alliance: number) => `Alliance ${alliance} still needs a pick.`,
  shortAlliance: (alliance: number) => line('playoffs.shortAlliance', { alliance }),
  noNextCaptain: (team: string) => line('playoffs.noNextCaptain', { team }),
  out: (team: string) => line('playoffs.out', { team }),
  outRefused: (team: string) => message('playoffs.out').what.replace('{team}', team),
  outNote: line('playoffs.outNote'),
  back: (team: string) => line('playoffs.back', { team }),
  alreadyOut: (team: string) => line('playoffs.alreadyOut', { team }),
  alreadyIn: (team: string) => line('playoffs.alreadyIn', { team }),
  captainChose: (alliance: number) => line('playoffs.captainChose', { alliance }),
  pickedAlready: (team: string, alliance: number) => line('playoffs.pickedAlready', { team, alliance }),
  cannotReturn: (team: string) => line('playoffs.cannotReturn', { team }),
  reopenFirst: line('playoffs.reopenFirst'),
  extraFinal: (titles: string[]) => line('playoffs.extraFinal', { matches: titles.join(' and ') }),
  offSchedule: (title: string) => line('playoffs.offSchedule', { match: title }),
  offUntilDecided: (title: string) => line('playoffs.offUntilDecided', { match: title }),
  otherAlliances: (titles: string[]) => line('playoffs.otherAlliances', { matches: list(titles) }),
  finished: 'Alliances are set. Publish the bracket next.',
  alreadyFinished: 'The alliances are already set. Publish the bracket next.',
  notFinished: 'Finish alliance selection first.',
  locked: 'The bracket is published, so the alliances are set.',
  published: (first: string | null) => (first ? `The bracket is published. ${first} is next.` : 'The bracket is published.'),
  advanced: (alliance: number, title: string) => `Alliance ${alliance} wins ${title}.`,
  scheduledNext: (titles: string[]) => `${list(titles)} ${plural(titles.length, 'is', 'are')} scheduled.`,
  tieReplay: (title: string) => `${title} is replayed.`,
  champion: (alliance: number) => `Alliance ${alliance} wins the playoffs.`,
  correctionMoves: (title: string) => line('playoffs.correctionMoves', { match: title }),
  correctionStarted: (title: string, later: string[]) => line('playoffs.correctionStarted', { match: title, later: `${list(later)} ${plural(later.length, 'has', 'have')}` }),
  correctionUnload: (title: string, later: string[]) => line('playoffs.correctionUnload', { match: title, later: `${list(later)} ${plural(later.length, 'is', 'are')}` }),
  seedsChanged: 'The rankings or the team list changed after alliance selection started.',
  seedsChangedTodo: 'Restart alliance selection to seed from the new rankings, or go on with the captains shown here.',
  correctionRestart: 'Restart alliance selection after it, so the captains match the new rankings.',
  correctionStays: 'The bracket is published, so the alliances stay as they are.',
  bracketBehind: 'The result is committed. The bracket did not update; open Alliances and playoffs.',
  bracketCaughtUp: 'The bracket is up to date.',
  behind: 'The bracket has not followed the last result yet.',
  updateFirst: (title: string) => line('playoffs.updateFirst', { match: title }),
  noBackups: 'This season has no backup teams.',
  backupDone: (backup: string, replaced: string, alliance: number) => `Team ${backup} replaces team ${replaced} on alliance ${alliance} for the rest of the playoffs.`,
  backupTwice: (alliance: number) => `Alliance ${alliance} has already called in a backup.`,
  backupNotFree: (team: string) => `Team ${team} is already on an alliance.`,
  replacedNotOn: (team: string, alliance: number) => `Team ${team} is not on alliance ${alliance}.`,
  backupBusy: (alliance: number) => `Alliance ${alliance} is on the field. Call in the backup before its next match is loaded.`,
  backupPool: (teams: string[]) => (teams.length > 0 ? `Backup teams, in rank order: ${teams.join(', ')}` : 'There are no backup teams left.'),
  status: { waiting: 'Waiting', scheduled: 'Up next', onField: 'On the field', decided: 'Decided', tied: 'Tied', notNeeded: 'Not needed' } as Record<SeriesStatus, string>,
  replayed: 'Replayed after a tie',
  byDisqualification: 'Decided by disqualification',
  byTiebreak: (criterion: string) => `Decided on ${criterion}`,
  won: 'Won',
  columns: { upper: 'Upper bracket', lower: 'Lower bracket', finals: 'Finals' } as Record<BracketColumn, string>,
  fromSeed: (alliance: number) => `Alliance ${alliance}`,
  fromWinner: (title: string) => `Winner of ${title.charAt(0).toLowerCase()}${title.slice(1)}`,
  fromLoser: (title: string) => `Loser of ${title.charAt(0).toLowerCase()}${title.slice(1)}`,
} as const;

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Bracket shape
// ---------------------------------------------------------------------------

export type BracketColumn = 'upper' | 'lower' | 'finals';
export type SeriesStatus = 'waiting' | 'scheduled' | 'onField' | 'decided' | 'tied' | 'notNeeded';

const sameRefs = (a: BracketMatch, b: BracketMatch) => JSON.stringify([a.red, a.blue]) === JSON.stringify([b.red, b.blue]);

/** The final group: the trailing entries that share the last entry's two slots. */
export function finalGroup(format: Pick<PlayoffFormat, 'matches'>): string[] {
  const last = format.matches[format.matches.length - 1];
  if (!last) return [];
  const out: string[] = [];
  for (let i = format.matches.length - 1; i >= 0 && sameRefs(format.matches[i]!, last); i -= 1) out.unshift(format.matches[i]!.id);
  return out;
}

/** Level and set of a bracket entry: playoff k for the k-th entry outside the finals, final j inside them. */
export function seriesSlot(format: Pick<PlayoffFormat, 'matches'>, id: string): { level: Extract<MatchLevel, 'playoff' | 'final'>; set: number } {
  const finals = finalGroup(format);
  const j = finals.indexOf(id);
  if (j >= 0) return { level: 'final', set: j + 1 };
  const others = format.matches.filter((m) => !finals.includes(m.id));
  return { level: 'playoff', set: others.findIndex((m) => m.id === id) + 1 };
}

export function seriesTitle(format: Pick<PlayoffFormat, 'matches'>, id: string): string {
  const s = seriesSlot(format, id);
  if (s.level === 'playoff') return `Playoff match ${s.set}`;
  return s.set > LAST_FINAL ? `Overtime ${s.set - LAST_FINAL}` : `Final ${s.set}`;
}

export function seriesShort(format: Pick<PlayoffFormat, 'matches'>, id: string): string {
  const s = seriesSlot(format, id);
  if (s.level === 'playoff') return `M${s.set}`;
  return s.set > LAST_FINAL ? `OT${s.set - LAST_FINAL}` : `F${s.set}`;
}

/** Finals for the final group; lower when a slot comes from a loss, or from a lower entry's winner; else upper. */
export function bracketColumn(format: Pick<PlayoffFormat, 'matches'>, id: string): BracketColumn {
  if (finalGroup(format).includes(id)) return 'finals';
  const seen = new Set<string>();
  const lower = (entryId: string): boolean => {
    if (seen.has(entryId)) return false;
    seen.add(entryId);
    const m = format.matches.find((x) => x.id === entryId);
    if (!m) return false;
    return [m.red, m.blue].some((ref) => 'loserOf' in ref || ('winnerOf' in ref && lower(ref.winnerOf)));
  };
  return lower(id) ? 'lower' : 'upper';
}

// ---------------------------------------------------------------------------
// Results and writes
// ---------------------------------------------------------------------------

/** Who won a playoff match: with dqLoses, a side with a disqualified team loses (both sides: a tie). */
export function playoffMatchOutcome(result: Pick<MatchResult, 'sides' | 'result'>, dqLosesForAlliance: boolean): 'red' | 'blue' | 'tie' | null {
  if (dqLosesForAlliance) {
    const dq = (id: string) => (result.sides.find((s) => s.id === id)?.disqualified.length ?? 0) > 0;
    const red = dq('red');
    const blue = dq('blue');
    if (red && blue) return 'tie';
    if (red) return 'blue';
    if (blue) return 'red';
  }
  const flag = result.result;
  if (!flag) return null;
  if (flag.tie || flag.winner === null) return 'tie';
  return flag.winner === 'red' || flag.winner === 'blue' ? flag.winner : null;
}

/** Who won a committed playoff match: its stored outcome first, then its disqualifications and its score. */
export function playoffWinner(result: Pick<MatchResult, 'sides' | 'result' | 'outcome'>, dqLosesForAlliance: boolean): 'red' | 'blue' | 'tie' | null {
  return result.outcome ? playoffMatchOutcome({ sides: [], result: result.outcome }, false) : playoffMatchOutcome(result, dqLosesForAlliance);
}

/**
 * The outcome to store with a bracket match's result when a disqualification
 * or one of the season's tiebreakers, not the score, decided it. Undefined
 * when the score decided it, when a tie stands or is replayed, and for a
 * match outside the bracket. Everyone else reads the stored outcome.
 */
export function playoffOutcome(slice: PlayoffsSlice | undefined, matchKey: string, result: Pick<MatchResult, 'sides' | 'result'>, tiebreakers: readonly PlayoffTiebreaker[] = []): MatchOutcome | undefined {
  const series = slice?.bracket.matchSeries[matchKey];
  if (!slice || !series) return undefined;
  const decided = playoffMatchOutcome(result, slice.bracket.dqLosesForAlliance);
  if (decided === null) return undefined;
  if (decided === playoffMatchOutcome(result, false)) {
    const format = slice.bracket.format;
    const disqualified = slice.bracket.dqLosesForAlliance && result.sides.some((s) => s.disqualified.length > 0);
    if (decided !== 'tie' || disqualified || !format || tieStands(format, series.seriesId)) return undefined;
    return tiebreak(result, tiebreakers);
  }
  return { winner: decided === 'tie' ? null : decided, tie: decided === 'tie', reason: 'disqualification' };
}

/** The first tiebreaker the two alliances are not level on, or undefined when they are level on all of them. */
function tiebreak(result: Pick<MatchResult, 'sides'>, tiebreakers: readonly PlayoffTiebreaker[]): MatchOutcome | undefined {
  const of = (side: string, t: PlayoffTiebreaker) => result.sides.find((s) => s.id === side)?.aggregates[t.aggregate] ?? 0;
  const t = tiebreakers.find((x) => of('red', x) !== of('blue', x));
  return t ? { winner: of('red', t) > of('blue', t) ? 'red' : 'blue', tie: false, reason: 'tiebreak', criterion: t.label } : undefined;
}

/** True for a final whose tie counts for neither alliance: no tiebreaker and no replay. Overtime is not one. */
function tieStands(format: PlayoffFormat, seriesId: string): boolean {
  return format.finals?.tiesStand === true && finalGroup(format).includes(seriesId) && !format.matches.find((m) => m.id === seriesId)?.overtime;
}

/**
 * The bracket with its season's finals rule. An earlier version saved a
 * bracket without one and played every finals to two wins with ties replayed.
 * `formats` are the event's season's: the one with the same id gives the rule
 * and any overtime. Without it the bracket keeps the old rule. The same state when there is nothing to add.
 */
export function withPlayoffRules(state: OpenArenaState, formats: readonly PlayoffFormat[] = []): OpenArenaState {
  const format = state.playoffs?.bracket.format;
  if (!format || format.finals || format.kind === 'singleElimination') return state;
  const season = formats.find((f) => f.id === format.id);
  const later = finalGroup(format).slice(1);
  const matches = season?.finals?.endsWhen === 'secondLoss' ? format.matches.map((m) => (later.includes(m.id) ? { ...m, ifNeeded: true } : m)) : format.matches;
  const overtime = season?.matches.filter((m) => m.overtime) ?? [];
  const next: PlayoffFormat = { ...format, finals: season?.finals ?? { endsWhen: 'twoWins' }, matches: [...matches, ...overtime] };
  return { ...state, playoffs: { ...state.playoffs, bracket: { ...state.playoffs.bracket, format: next } } };
}

/** Adds the outcome to results a log or snapshot from before it was stored left without one. The same state when none is missing. */
export function withPlayoffOutcomes(state: OpenArenaState): OpenArenaState {
  let results = state.scoring.results;
  for (const key of Object.keys(state.playoffs?.bracket.matchSeries ?? {})) {
    const r = results[key];
    const outcome = r && !r.outcome ? playoffOutcome(state.playoffs, key, r) : undefined;
    if (r && outcome) results = { ...results, [key]: { ...r, outcome } };
  }
  return results === state.scoring.results ? state : { ...state, scoring: { ...state.scoring, results } };
}

export type PlayoffWrite =
  /** A match still scheduled that the bracket does not need, or (`undecided`) not before the matches ahead of it are decided again. */
  | { kind: 'drop'; seriesId: string; matchKey: string; undecided?: true }
  | { kind: 'advance'; seriesId: string; winner: number; loser: number; matchKey: string }
  /** A new match, or one still scheduled that a correction gave other alliances. */
  | { kind: 'schedule'; seriesId: string; matchKey: string; level: Extract<MatchLevel, 'playoff' | 'final'>; set: number; number: number; red: number; blue: number };

const DONE: readonly MatchState[] = ['committed', 'posted'];
const WAITS: readonly MatchState[] = ['scheduled', 'replayPending'];

/** Match keys of an entry's attempts, first to last. The match order puts the replay of a match played before its turn ahead of it. */
function attemptsOf(state: OpenArenaState, slice: PlayoffsSlice, seriesId: string): string[] {
  const number = (k: string) => state.matches.byKey[k]!.match.number;
  return state.matches.order.filter((k) => slice.bracket.matchSeries[k]?.seriesId === seriesId).sort((a, b) => number(a) - number(b));
}

/** A finished attempt's outcome, or null while it is not committed. */
function attemptOutcome(state: OpenArenaState, slice: PlayoffsSlice, key: string): 'red' | 'blue' | 'tie' | null {
  const record = state.matches.byKey[key];
  const result = state.scoring.results[key];
  if (!record || !result || !DONE.includes(record.state)) return null;
  return playoffWinner(result, slice.bracket.dqLosesForAlliance);
}

/** The attempts that count. A replay still scheduled does not, once a correction decided the attempt before it. */
function countedAttempts(state: OpenArenaState, slice: PlayoffsSlice, seriesId: string): string[] {
  const keys = attemptsOf(state, slice, seriesId);
  const i = keys.findIndex((k) => ['red', 'blue'].includes(attemptOutcome(state, slice, k) ?? ''));
  return keys.filter((k, j) => i < 0 || j <= i || !WAITS.includes(state.matches.byKey[k]!.state));
}

type Decided = Map<string, { winner: number; loser: number }>;

/** The alliance with two wins among these entries, or null. */
function twoWins(decided: Decided, ids: readonly string[]): number | null {
  const wins = new Map<number, number>();
  for (const id of ids) {
    const d = decided.get(id);
    if (d) wins.set(d.winner, (wins.get(d.winner) ?? 0) + 1);
  }
  return [...wins].find(([, w]) => w >= 2)?.[0] ?? null;
}

/** True while an if-needed final still has to be played, by the format's finals rule. */
function stillNeeded(format: PlayoffFormat, decided: Decided): boolean {
  if (format.kind === 'singleElimination') return true;
  if (format.finals?.endsWhen !== 'secondLoss') return twoWins(decided, finalGroup(format)) === null;
  const losses = new Map<number, number>();
  for (const d of decided.values()) losses.set(d.loser, (losses.get(d.loser) ?? 0) + 1);
  return Array.from({ length: format.alliances }, (_, i) => i + 1).filter((a) => (losses.get(a) ?? 0) < 2).length > 1;
}

function resolveRef(ref: SlotRef, decided: Decided): number | null {
  if ('seed' in ref) return ref.seed;
  if ('winnerOf' in ref) return decided.get(ref.winnerOf)?.winner ?? null;
  return decided.get(ref.loserOf)?.loser ?? null;
}

interface EntryPlan {
  entry: BracketMatch;
  red: number | null;
  blue: number | null;
  status: 'decided' | 'tied' | 'notNeeded' | 'blocked' | 'ready';
}

const SETTLED: ReadonlySet<EntryPlan['status']> = new Set(['decided', 'tied', 'notNeeded']);

/** Each entry's slots and whether it may be played, from the decided entries and the finals whose tie stands. */
function planEntries(format: PlayoffFormat, decided: Decided, tied: ReadonlySet<string>): EntryPlan[] {
  const finals = finalGroup(format);
  const out: EntryPlan[] = [];
  format.matches.forEach((entry, i) => {
    const red = resolveRef(entry.red, decided);
    const blue = resolveRef(entry.blue, decided);
    if (decided.has(entry.id)) return out.push({ entry, red, blue, status: 'decided' });
    if (tied.has(entry.id)) return out.push({ entry, red, blue, status: 'tied' });
    const earlierSettled = out.slice(0, i).every((p) => SETTLED.has(p.status));
    if (finals.includes(entry.id) && !earlierSettled) return out.push({ entry, red, blue, status: 'blocked' });
    if (entry.ifNeeded && earlierSettled && !stillNeeded(format, decided)) return out.push({ entry, red, blue, status: 'notNeeded' });
    if (entry.ifNeeded && !earlierSettled) return out.push({ entry, red, blue, status: 'blocked' });
    out.push({ entry, red, blue, status: red !== null && blue !== null ? 'ready' : 'blocked' });
  });
  return out;
}

/** The entries the log advanced. */
function decidedOf(slice: PlayoffsSlice): Decided {
  const decided: Decided = new Map(slice.bracket.advanced.map((a) => [a.seriesId, { winner: a.winner, loser: a.loser }]));
  const format = slice.bracket.format;
  if (format?.finals?.endsWhen !== 'secondLoss') return decided;
  // An earlier version played on after the second loss. A champion it crowned, by two wins, stays; otherwise a final past the end counts for nothing.
  const finals = finalGroup(format);
  if (twoWins(decided, finals) !== null) return decided;
  const kept: Decided = new Map([...decided].filter(([id]) => !finals.includes(id)));
  for (const id of finals) {
    const d = decided.get(id);
    if (d && stillNeeded(format, kept)) kept.set(id, d);
  }
  return kept;
}

/** Finals whose last attempt was committed as a tie that stands. */
function tiedOf(state: OpenArenaState, slice: PlayoffsSlice, format: PlayoffFormat): Set<string> {
  const stands = (id: string) => {
    const last = tieStands(format, id) ? attemptsOf(state, slice, id).at(-1) : undefined;
    return last !== undefined && attemptOutcome(state, slice, last) === 'tie';
  };
  return new Set(format.matches.map((m) => m.id).filter(stands));
}

/** The entries decided so far, with the committed results the log has not advanced yet. */
function followResults(state: OpenArenaState, slice: PlayoffsSlice, format: PlayoffFormat): { decided: Decided; advances: PlayoffWrite[] } {
  const advances: PlayoffWrite[] = [];
  const decided = decidedOf(slice);
  const earlier: Decided = new Map();
  for (const entry of format.matches) {
    if (decided.has(entry.id)) {
      earlier.set(entry.id, decided.get(entry.id)!);
      continue;
    }
    // A final played after the bracket ended (an earlier version scheduled it) decides nothing.
    if (entry.ifNeeded && !stillNeeded(format, earlier)) continue;
    const key = countedAttempts(state, slice, entry.id).at(-1);
    if (!key) continue;
    const outcome = attemptOutcome(state, slice, key);
    const sides = slice.bracket.matchSeries[key]!;
    if (outcome !== 'red' && outcome !== 'blue') continue;
    const winner = outcome === 'red' ? sides.red : sides.blue;
    const loser = outcome === 'red' ? sides.blue : sides.red;
    advances.push({ kind: 'advance', seriesId: entry.id, winner, loser, matchKey: key });
    decided.set(entry.id, { winner, loser });
    earlier.set(entry.id, { winner, loser });
  }
  return { decided, advances };
}

/**
 * What the bracket should write now: advances for committed results, then
 * scheduled matches it does not need, and matches whose slots are known.
 * Applying them and calling again gives [].
 */
export function playoffWrites(state: OpenArenaState): PlayoffWrite[] {
  const slice = state.playoffs ?? emptyPlayoffs();
  const format = slice.bracket.format;
  if (!slice.bracket.published || !format) return [];
  const { decided, advances } = followResults(state, slice, format);
  const drops: PlayoffWrite[] = [];
  const schedules: PlayoffWrite[] = [];
  for (const plan of planEntries(format, decided, tiedOf(state, slice, format))) {
    const attempts = countedAttempts(state, slice, plan.entry.id);
    const undecided = plan.status === 'blocked';
    for (const matchKey of attemptsOf(state, slice, plan.entry.id)) {
      if (!WAITS.includes(state.matches.byKey[matchKey]!.state) || (attempts.includes(matchKey) && plan.status !== 'notNeeded' && !undecided)) continue;
      drops.push({ kind: 'drop', seriesId: plan.entry.id, matchKey, ...(undecided ? { undecided: true as const } : {}) });
    }
    if (plan.status !== 'ready') continue;
    const last = attempts.at(-1);
    const slot = seriesSlot(format, plan.entry.id);
    const schedule = (n: number) =>
      schedules.push({ kind: 'schedule', seriesId: plan.entry.id, matchKey: formatMatchKey({ level: slot.level, set: slot.set, number: n }), level: slot.level, set: slot.set, number: n, red: plan.red!, blue: plan.blue! });
    if (!last) schedule(1);
    else if (format.tiesReplay && attemptOutcome(state, slice, last) === 'tie') schedule(attempts.length + 1);
    else if (WAITS.includes(state.matches.byKey[last]!.state) && !hasSides(slice, last, plan)) schedule(attempts.length);
  }
  return [...advances, ...drops, ...schedules];
}

const hasSides = (slice: PlayoffsSlice, key: string, plan: EntryPlan): boolean => slice.bracket.matchSeries[key]!.red === plan.red && slice.bracket.matchSeries[key]!.blue === plan.blue;

/** The bracket matches that do not follow from the results before them: other alliances, a replay of a decided match, or a match that is not needed. */
function outOfPlace(state: OpenArenaState): Set<string> {
  const slice = state.playoffs ?? emptyPlayoffs();
  const format = slice.bracket.format;
  const out = new Set<string>();
  if (!format) return out;
  const { decided } = followResults(state, slice, format);
  const earlier: Decided = new Map();
  let settled = true;
  for (const plan of planEntries(format, decided, tiedOf(state, slice, format))) {
    const id = plan.entry.id;
    const needed = !plan.entry.ifNeeded || (settled && stillNeeded(format, earlier));
    let over = false;
    for (const key of attemptsOf(state, slice, id)) {
      if (over || !needed || !hasSides(slice, key, plan)) out.add(key);
      over ||= ['red', 'blue'].includes(attemptOutcome(state, slice, key) ?? '');
    }
    if (decided.has(id)) earlier.set(id, decided.get(id)!);
    settled &&= SETTLED.has(plan.status);
  }
  return out;
}

/** The state after a result changed: a series that moved on the old winner of this match is open again, so the bracket follows the new one. */
export function withCorrectedBracket(before: OpenArenaState, after: OpenArenaState, matchKey: string): OpenArenaState {
  const slice = after.playoffs;
  const was = before.scoring.results[matchKey];
  const now = after.scoring.results[matchKey];
  if (!slice || !was || !now || !slice.bracket.advanced.some((a) => a.matchKey === matchKey)) return after;
  if (playoffWinner(was, slice.bracket.dqLosesForAlliance) === playoffWinner(now, slice.bracket.dqLosesForAlliance)) return after;
  return { ...after, playoffs: { ...slice, bracket: { ...slice.bracket, advanced: slice.bracket.advanced.filter((a) => a.matchKey !== matchKey) } } };
}

/**
 * What stands in the way of a correction that changes who won a playoff
 * match, or null when it keeps the winner. A later match that would get other
 * alliances, or would not be played at all, must not have started
 * (`started`), and must be off the field (`loaded`).
 */
export function correctionInTheWay(state: OpenArenaState, matchKey: string, result: MatchResult): { started: string[]; loaded: string[] } | null {
  const slice = state.playoffs;
  const was = state.scoring.results[matchKey];
  if (!slice?.bracket.matchSeries[matchKey] || !was) return null;
  const dq = slice.bracket.dqLosesForAlliance;
  if (playoffWinner(was, dq) === playoffWinner(result, dq)) return null;
  const after = withCorrectedBracket(state, { ...state, scoring: { ...state.scoring, results: { ...state.scoring.results, [matchKey]: result } } }, matchKey);
  const before = outOfPlace(state);
  const started: string[] = [];
  const loaded: string[] = [];
  for (const key of outOfPlace(after)) {
    if (before.has(key)) continue;
    const r = state.matches.byKey[key]!;
    // Stopped and taken off the field again still counts as started.
    if (r.isReplay || r.startedAt !== null || !['scheduled', 'loaded', 'aborted'].includes(r.state)) started.push(key);
    else if (r.state !== 'scheduled') loaded.push(key);
  }
  return { started, loaded };
}

/** The state as if the matches in `held` had no result yet and moved nothing. Matches scheduled from them go too, when named in `drop`. */
export function withoutPlayoffResults(state: OpenArenaState, held: ReadonlySet<string>, drop: ReadonlySet<string> = new Set()): OpenArenaState {
  const slice = state.playoffs;
  if (!slice || ![...held].some((k) => slice.bracket.matchSeries[k])) return state;
  const keep = <T>(map: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(map).filter(([k]) => !drop.has(k)));
  return {
    ...state,
    matches: { ...state.matches, byKey: keep(state.matches.byKey), order: state.matches.order.filter((k) => !drop.has(k)) },
    scoring: { ...state.scoring, results: Object.fromEntries(Object.entries(state.scoring.results).filter(([k]) => !held.has(k))) },
    playoffs: { ...slice, bracket: { ...slice.bracket, matchSeries: keep(slice.bracket.matchSeries), advanced: slice.bracket.advanced.filter((a) => !held.has(a.matchKey)) } },
  };
}

/** Matches on the schedule only because of a result in `held`: the next ones in the bracket, or a tie's replay. One already on a field is not among them. */
export function unpostedPlayoffMatches(state: OpenArenaState, held: ReadonlySet<string>): ReadonlySet<string> {
  const before = withoutPlayoffResults(state, held);
  const slice = before.playoffs;
  const format = slice?.bracket.format;
  if (before === state || !slice || !format) return new Set();
  const out = new Set<string>();
  for (const plan of planEntries(format, decidedOf(slice), tiedOf(before, slice, format))) {
    let afterHeld = false;
    for (const k of attemptsOf(before, slice, plan.entry.id)) {
      if (before.matches.byKey[k]!.state === 'scheduled' && (afterHeld || plan.status === 'blocked')) out.add(k);
      afterHeld ||= held.has(k);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface SeriesView {
  seriesId: string;
  title: string;
  short: string;
  /** The pack's own label. */
  label: string;
  column: BracketColumn;
  red: number | null;
  blue: number | null;
  redFrom: string;
  blueFrom: string;
  status: SeriesStatus;
  matchKeys: string[];
  replays: number;
  scores: { red: number; blue: number } | null;
  winner: number | null;
  /** Set when a disqualification or a tiebreaker, not the score, decided the series. */
  decidedBy: MatchOutcome['reason'] | null;
  /** What broke the tie, such as "major foul points". Only when `decidedBy` is `tiebreak`. */
  criterion?: string;
}

export interface BracketView {
  formatId: string;
  label: string;
  kind: PlayoffFormat['kind'];
  columns: BracketColumn[];
  series: SeriesView[];
  champion: number | null;
  finalist: number | null;
  places: Array<{ place: number; alliance: number }>;
  done: boolean;
}

const ON_FIELD: readonly MatchState[] = ['loaded', 'running', 'scoring', 'underReview', 'aborted'];

function fromLine(format: PlayoffFormat, ref: SlotRef): string {
  if ('seed' in ref) return PLAYOFF_SAYS.fromSeed(ref.seed);
  if ('winnerOf' in ref) return PLAYOFF_SAYS.fromWinner(seriesTitle(format, ref.winnerOf));
  return PLAYOFF_SAYS.fromLoser(seriesTitle(format, ref.loserOf));
}

/** The bracket as it stands, for the desk and the screens; null before it is published. */
export function bracketView(state: OpenArenaState): BracketView | null {
  const slice = state.playoffs ?? emptyPlayoffs();
  const format = slice.bracket.format;
  if (!slice.bracket.published || !format) return null;
  const decided = decidedOf(slice);
  const plans = planEntries(format, decided, tiedOf(state, slice, format));
  // Overtime is on the bracket only once it is scheduled: most finals never need it.
  const shown = plans.filter((p) => !p.entry.overtime || attemptsOf(state, slice, p.entry.id).length > 0);
  const series: SeriesView[] = shown.map((p) => {
    const id = p.entry.id;
    const keys = attemptsOf(state, slice, id);
    const last = keys.at(-1);
    const record = last ? state.matches.byKey[last] : undefined;
    const result = last ? state.scoring.results[last] : undefined;
    let status: SeriesStatus = 'waiting';
    if (p.status === 'decided' || p.status === 'tied' || p.status === 'notNeeded') status = p.status;
    // Committed with no result here: its score waits for the desk to post it.
    else if (record) status = ON_FIELD.includes(record.state) || (record.state === 'committed' && !result) ? 'onField' : 'scheduled';
    const score = (side: string) => result?.sides.find((s) => s.id === side)?.score ?? 0;
    return {
      seriesId: id,
      title: seriesTitle(format, id),
      short: seriesShort(format, id),
      label: p.entry.label,
      column: bracketColumn(format, id),
      red: last ? slice.bracket.matchSeries[last]!.red : p.red,
      blue: last ? slice.bracket.matchSeries[last]!.blue : p.blue,
      redFrom: fromLine(format, p.entry.red),
      blueFrom: fromLine(format, p.entry.blue),
      status,
      matchKeys: keys,
      replays: Math.max(0, keys.length - 1),
      scores: result ? { red: score('red'), blue: score('blue') } : null,
      winner: decided.get(id)?.winner ?? null,
      decidedBy: status === 'decided' ? (result?.outcome?.reason ?? null) : null,
      ...(status === 'decided' && result?.outcome?.criterion ? { criterion: result.outcome.criterion } : {}),
    };
  });
  const settled = plans.every((p) => SETTLED.has(p.status));
  const lastDecided = [...plans].reverse().find((p) => p.status === 'decided');
  const champion = settled && lastDecided ? decided.get(lastDecided.entry.id)!.winner : null;
  const finalist = settled && lastDecided ? decided.get(lastDecided.entry.id)!.loser : null;
  const places: Array<{ place: number; alliance: number }> = [];
  if (champion !== null && finalist !== null) {
    places.push({ place: 1, alliance: champion }, { place: 2, alliance: finalist });
    for (let a = 1; a <= format.alliances; a += 1) {
      if (a === champion || a === finalist) continue;
      const out = [...plans].reverse().find((p) => p.status === 'decided' && decided.get(p.entry.id)!.loser === a);
      if (out?.entry.loserPlace !== undefined) places.push({ place: out.entry.loserPlace, alliance: a });
    }
    places.sort((x, y) => x.place - y.place || x.alliance - y.alliance);
  }
  const columns = (['upper', 'lower', 'finals'] as const).filter((c) => series.some((s) => s.column === c));
  return { formatId: format.id, label: format.label, kind: format.kind, columns, series, champion, finalist, places, done: champion !== null };
}

export interface PublicPlayoffs {
  selection: {
    status: PlayoffsSlice['selection']['status'];
    picksPerAlliance: number;
    alliances: Array<Pick<AllianceView, 'alliance' | 'captain' | 'picks' | 'backup' | 'lineup'>>;
    onClock: SelectionClock | null;
    last: { team: string; alliance: number; response: 'accepted' | 'declined' } | null;
  };
  bracket: BracketView | null;
  /** Alliance numbers on each side of every playoff match on the schedule, by match key. */
  byMatch: Record<string, { red: number; blue: number }>;
}

/** What the screens may show: team numbers and alliance numbers only. Null before selection starts. */
export function publicPlayoffs(state: OpenArenaState): PublicPlayoffs | null {
  const slice = state.playoffs ?? emptyPlayoffs();
  const view = selectionView(slice);
  if (!view) return null;
  const last = view.last;
  return {
    selection: {
      status: slice.selection.status,
      picksPerAlliance: slice.selection.picksPerAlliance,
      alliances: view.alliances.map((a) => ({ alliance: a.alliance, captain: a.captain, picks: a.picks, backup: a.backup, lineup: a.lineup })),
      onClock: slice.selection.status === 'open' ? view.onClock : null,
      last: last ? { team: last.team, alliance: last.alliance, response: last.response } : null,
    },
    bracket: bracketView(state),
    byMatch: Object.fromEntries(Object.entries(slice.bracket.matchSeries).filter(([k]) => state.matches.byKey[k]).map(([k, v]) => [k, { red: v.red, blue: v.blue }])),
  };
}
