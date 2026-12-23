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
 * posted result.
 */

import { formatMatchKey, type MatchOutcome } from '@openarena/event-log';
import type { AllianceRules, BracketMatch, PlayoffFormat, SeasonPack, SlotRef } from '@openarena/schemas';
import type { EventSettings } from '../event.js';
import type { MatchLevel, MatchState } from '../match.js';
import type { MatchResult } from '../results.js';
import type { OpenArenaState, PlayoffAnswer, PlayoffsSlice } from '../state.js';
import { emptyPlayoffs } from '../state.js';

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** Every sentence the desk shows for alliance selection and playoffs. */
export const PLAYOFF_SAYS = {
  title: 'Alliances and playoffs',
  sub: 'Alliance selection from the qualification rankings, then the playoff bracket.',
  noAlliances: 'This program has no alliances, so there is no alliance selection.',
  linked: 'The field system runs alliance selection and playoffs in linked mode.',
  linkedTodo: 'OpenArena shows what the field system sends.',
  noRankings: 'Alliance selection opens after a qualification match is committed.',
  notStarted: 'Start alliance selection first.',
  openMatches: (n: number) => `${n} qualification ${plural(n, 'match has', 'matches have')} no committed result yet.`,
  openMatchesTodo: (asOfName: string) => `Commit them first, or start anyway. Captains come from the rankings after ${asOfName}.`,
  tooFew: (teams: number, count: number) => `${teams} teams is too few for ${count} alliances.`,
  tooFewTodo: 'Choose fewer alliances.',
  tooFewForAny: (teams: number, need: number) => `${teams} ranked ${plural(teams, 'team is', 'teams is')} too few for this season's playoffs. The smallest playoff needs ${need}.`,
  tooFewForAnyTodo: 'Add teams and commit their matches, or run the event without playoffs.',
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
  finished: 'Alliances are set. Publish the bracket next.',
  alreadyFinished: 'The alliances are already set. Publish the bracket next.',
  notFinished: 'Finish alliance selection first.',
  locked: 'The bracket is published, so the alliances are set.',
  published: (first: string | null) => (first ? `The bracket is published. ${first} is next.` : 'The bracket is published.'),
  advanced: (alliance: number, title: string) => `Alliance ${alliance} wins ${title}.`,
  scheduledNext: (titles: string[]) => (titles.length === 1 ? `${titles[0]} is scheduled.` : `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]} are scheduled.`),
  tieReplay: (title: string) => `${title} is replayed.`,
  champion: (alliance: number) => `Alliance ${alliance} wins the playoffs.`,
  correctionRefused: (title: string) =>
    `This correction changes who won ${title}. The bracket has already moved, so OpenArena cannot apply it, and the committed score stays. Write down the correct score, record a request for review on Results and rankings, and tell the event lead. The backup OpenArena keeps already has this commit, so restoring it does not undo it.`,
  seedsChanged: 'The rankings or the team list changed after alliance selection started.',
  seedsChangedTodo: 'Restart alliance selection to seed from the new rankings, or go on with the captains shown here.',
  correctionRestart: 'Restart alliance selection after it, so the captains match the new rankings.',
  correctionStays: 'The bracket is published, so the alliances stay as they are.',
  bracketBehind: 'The result is committed. The bracket did not update; open Alliances and playoffs.',
  bracketCaughtUp: 'The bracket is up to date.',
  behind: 'The bracket has not followed the last result yet.',
  noBackups: 'This season has no backup teams.',
  backupDone: (backup: string, replaced: string, alliance: number) => `Team ${backup} replaces team ${replaced} on alliance ${alliance} for the rest of the playoffs.`,
  backupTwice: (alliance: number) => `Alliance ${alliance} has already called in a backup.`,
  backupNotFree: (team: string) => `Team ${team} is already on an alliance.`,
  replacedNotOn: (team: string, alliance: number) => `Team ${team} is not on alliance ${alliance}.`,
  backupBusy: (alliance: number) => `Alliance ${alliance} is on the field. Call in the backup before its next match is loaded.`,
  backupPool: (teams: string[]) => (teams.length > 0 ? `Backup teams, in rank order: ${teams.join(', ')}` : 'There are no backup teams left.'),
  status: { waiting: 'Waiting', scheduled: 'Up next', onField: 'On the field', decided: 'Decided', notNeeded: 'Not needed' } as Record<SeriesStatus, string>,
  replayed: 'Replayed after a tie',
  byDisqualification: 'Decided by disqualification',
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

// ---------------------------------------------------------------------------
// Bracket shape
// ---------------------------------------------------------------------------

export type BracketColumn = 'upper' | 'lower' | 'finals';
export type SeriesStatus = 'waiting' | 'scheduled' | 'onField' | 'decided' | 'notNeeded';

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
  return s.level === 'final' ? `Final ${s.set}` : `Playoff match ${s.set}`;
}

export function seriesShort(format: Pick<PlayoffFormat, 'matches'>, id: string): string {
  const s = seriesSlot(format, id);
  return s.level === 'final' ? `F${s.set}` : `M${s.set}`;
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

/**
 * The outcome to store with a bracket match's result when a disqualification,
 * not the score, decided it. Undefined when the score decided it, and for a
 * match outside the bracket. Everyone else reads the stored outcome.
 */
export function playoffOutcome(slice: PlayoffsSlice | undefined, matchKey: string, result: Pick<MatchResult, 'sides' | 'result'>): MatchOutcome | undefined {
  if (!slice?.bracket.matchSeries[matchKey]) return undefined;
  const decided = playoffMatchOutcome(result, slice.bracket.dqLosesForAlliance);
  if (decided === null || decided === playoffMatchOutcome(result, false)) return undefined;
  return { winner: decided === 'tie' ? null : decided, tie: decided === 'tie', reason: 'disqualification' };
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
  | { kind: 'advance'; seriesId: string; winner: number; loser: number; matchKey: string }
  | { kind: 'schedule'; seriesId: string; matchKey: string; level: Extract<MatchLevel, 'playoff' | 'final'>; set: number; number: number; red: number; blue: number };

const DONE: readonly MatchState[] = ['committed', 'posted'];

/** Match keys of an entry's attempts, in published order. */
function attemptsOf(state: OpenArenaState, slice: PlayoffsSlice, seriesId: string): string[] {
  return state.matches.order.filter((k) => slice.bracket.matchSeries[k]?.seriesId === seriesId);
}

/** A finished attempt's outcome, or null while it is not committed. */
function attemptOutcome(state: OpenArenaState, slice: PlayoffsSlice, key: string): 'red' | 'blue' | 'tie' | null {
  const record = state.matches.byKey[key];
  const result = state.scoring.results[key];
  if (!record || !result || !DONE.includes(record.state)) return null;
  return playoffMatchOutcome(result, slice.bracket.dqLosesForAlliance);
}

/**
 * True while an if-needed entry still has to be played. A double elimination
 * final group is a series: it ends when one alliance has won most of its
 * entries, whatever either alliance lost before the finals.
 */
function stillNeeded(format: PlayoffFormat, decided: Map<string, { winner: number; loser: number }>, entryId: string): boolean {
  const finals = finalGroup(format);
  if (format.kind === 'doubleElimination' && finals.includes(entryId)) {
    const groupWins = new Map<number, number>();
    for (const id of finals) {
      const d = decided.get(id);
      if (d) groupWins.set(d.winner, (groupWins.get(d.winner) ?? 0) + 1);
    }
    const majority = Math.floor(finals.length / 2) + 1;
    return ![...groupWins.values()].some((w) => w >= majority);
  }
  const wins = new Map<number, number>();
  const losses = new Map<number, number>();
  for (const d of decided.values()) {
    wins.set(d.winner, (wins.get(d.winner) ?? 0) + 1);
    losses.set(d.loser, (losses.get(d.loser) ?? 0) + 1);
  }
  if (format.kind === 'bestOf') return ![...wins.values()].some((w) => w >= 2);
  if (format.kind === 'doubleElimination') return Array.from({ length: format.alliances }, (_, i) => i + 1).filter((a) => (losses.get(a) ?? 0) < 2).length > 1;
  return true;
}

function resolveRef(ref: SlotRef, decided: Map<string, { winner: number; loser: number }>): number | null {
  if ('seed' in ref) return ref.seed;
  if ('winnerOf' in ref) return decided.get(ref.winnerOf)?.winner ?? null;
  return decided.get(ref.loserOf)?.loser ?? null;
}

interface EntryPlan {
  entry: BracketMatch;
  red: number | null;
  blue: number | null;
  status: 'decided' | 'notNeeded' | 'blocked' | 'ready';
}

/** Each entry's slots and whether it may be played, from the decided entries. */
function planEntries(format: PlayoffFormat, decided: Map<string, { winner: number; loser: number }>): EntryPlan[] {
  const finals = finalGroup(format);
  const out: EntryPlan[] = [];
  format.matches.forEach((entry, i) => {
    const red = resolveRef(entry.red, decided);
    const blue = resolveRef(entry.blue, decided);
    if (decided.has(entry.id)) return out.push({ entry, red, blue, status: 'decided' });
    const earlierSettled = out.slice(0, i).every((p) => p.status === 'decided' || p.status === 'notNeeded');
    if (finals.includes(entry.id) && !earlierSettled) return out.push({ entry, red, blue, status: 'blocked' });
    if (entry.ifNeeded && earlierSettled && !stillNeeded(format, decided, entry.id)) return out.push({ entry, red, blue, status: 'notNeeded' });
    if (entry.ifNeeded && !earlierSettled) return out.push({ entry, red, blue, status: 'blocked' });
    out.push({ entry, red, blue, status: red !== null && blue !== null ? 'ready' : 'blocked' });
  });
  return out;
}

function decidedOf(slice: PlayoffsSlice): Map<string, { winner: number; loser: number }> {
  return new Map(slice.bracket.advanced.map((a) => [a.seriesId, { winner: a.winner, loser: a.loser }]));
}

/**
 * What the bracket should write now: advances for committed results, then
 * matches whose slots are known. Applying them and calling again gives [].
 */
export function playoffWrites(state: OpenArenaState): PlayoffWrite[] {
  const slice = state.playoffs ?? emptyPlayoffs();
  const format = slice.bracket.format;
  if (!slice.bracket.published || !format) return [];
  const writes: PlayoffWrite[] = [];
  const decided = decidedOf(slice);
  for (const entry of format.matches) {
    if (decided.has(entry.id)) continue;
    const key = attemptsOf(state, slice, entry.id).at(-1);
    if (!key) continue;
    const outcome = attemptOutcome(state, slice, key);
    const sides = slice.bracket.matchSeries[key]!;
    if (outcome !== 'red' && outcome !== 'blue') continue;
    const winner = outcome === 'red' ? sides.red : sides.blue;
    const loser = outcome === 'red' ? sides.blue : sides.red;
    writes.push({ kind: 'advance', seriesId: entry.id, winner, loser, matchKey: key });
    decided.set(entry.id, { winner, loser });
  }
  for (const plan of planEntries(format, decided)) {
    if (plan.status !== 'ready') continue;
    const attempts = attemptsOf(state, slice, plan.entry.id);
    const last = attempts.at(-1);
    const slot = seriesSlot(format, plan.entry.id);
    const schedule = (n: number) =>
      writes.push({ kind: 'schedule', seriesId: plan.entry.id, matchKey: formatMatchKey({ level: slot.level, set: slot.set, number: n }), level: slot.level, set: slot.set, number: n, red: plan.red!, blue: plan.blue! });
    if (!last) schedule(1);
    else if (format.tiesReplay && attemptOutcome(state, slice, last) === 'tie') schedule(attempts.length + 1);
  }
  return writes;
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
  /** Set when a disqualification, not the score, decided the series. */
  decidedBy: 'disqualification' | null;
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
  const plans = planEntries(format, decided);
  const series: SeriesView[] = plans.map((p) => {
    const id = p.entry.id;
    const keys = attemptsOf(state, slice, id);
    const last = keys.at(-1);
    const record = last ? state.matches.byKey[last] : undefined;
    const result = last ? state.scoring.results[last] : undefined;
    let status: SeriesStatus = 'waiting';
    if (p.status === 'decided') status = 'decided';
    else if (p.status === 'notNeeded') status = 'notNeeded';
    else if (record) status = ON_FIELD.includes(record.state) ? 'onField' : 'scheduled';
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
    };
  });
  const settled = plans.every((p) => p.status === 'decided' || p.status === 'notNeeded');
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
  /** Alliance numbers on each side of every playoff match, by match key. */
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
    byMatch: Object.fromEntries(Object.entries(slice.bracket.matchSeries).map(([k, v]) => [k, { red: v.red, blue: v.blue }])),
  };
}
