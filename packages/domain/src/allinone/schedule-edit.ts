/**
 * Changes to a published qualification schedule. The engine writes one public
 * match.scheduled per changed match plus one private record of the change. A
 * match that has started keeps its teams; a committed match changes only
 * through a correction.
 */

import type { TeamNumber } from '@openarena/event-log';
import { capital } from '../capital.js';
import { matchName, type NoShow, type NoShowCount, type Side } from '../match.js';
import { says } from '../messages.js';
import type { ScheduleEdit, ScheduleEditKind } from '../schedule.js';
import { wasStarted, type MatchRecord } from '../state.js';
import { compareTeamNumbers } from './teams.js';

export const SCHEDULE_EDIT_KINDS: readonly ScheduleEditKind[] = ['swap', 'noShow', 'clearNoShow', 'withdraw', 'putBack', 'lateTeam'];

/** The change in words, for the log table and schedule-changes.csv. */
export const SCHEDULE_EDIT_WORDS: Record<ScheduleEditKind, string> = {
  swap: 'Team swapped',
  noShow: 'No-show',
  clearNoShow: 'No-show cleared',
  withdraw: 'Team withdrawn',
  putBack: 'Withdrawn team put back',
  lateTeam: 'Late team added',
};

export const NO_SHOW_WORDS: Record<NoShowCount, string> = { zero: 'Counts as a zero', notCounted: 'Does not count' };

export interface ScheduleEditInput {
  kind: ScheduleEditKind;
  matchKey?: string;
  team: string;
  replacement?: string | null;
  counts?: NoShowCount;
  surrogate?: boolean;
}

export interface ScheduleEditChange {
  matchKey: string;
  before: Side[];
  after: Side[];
}

export interface ScheduleEditContext {
  /** Qualification matches only, in schedule order. */
  records: MatchRecord[];
  /** The event's team list. */
  teams: readonly string[];
  teamsPerSide: number;
  minGapMatches: number;
  matchesPerTeam: number;
  /** The changes made so far, oldest first. */
  edits?: readonly ScheduleEdit[];
}

export type ScheduleEditPlan =
  | { ok: true; changes: ScheduleEditChange[]; says: string; notes: string[] }
  | { ok: false; status: 404 | 409 | 422; says: string; problems?: string[] };

type Refusal = Extract<ScheduleEditPlan, { ok: false }>;

const no = (status: 404 | 409 | 422, text: string, problems?: string[]): Refusal => ({ ok: false, status, says: text, ...(problems ? { problems } : {}) });
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const teamsIn = (sides: readonly Side[]): string[] => sides.flatMap((s) => s.teams);
const isNoShow = (sides: readonly Side[], team: string): boolean => sides.some((s) => (s.noShows ?? []).some((n) => n.team === team));

/** A side with empty surrogates or noShows keys left out, so canonical JSON stays as the generator wrote it. */
function tidy(id: string, teams: string[], surrogates: string[], noShows: NoShow[]): Side {
  return { id, teams, ...(surrogates.length > 0 ? { surrogates } : {}), ...(noShows.length > 0 ? { noShows } : {}) };
}

/** Puts `to` in `from`'s slot, keeping the slot index. `to` is a surrogate only when asked. */
export function replaceTeam(sides: readonly Side[], from: TeamNumber, to: TeamNumber, surrogate: boolean): Side[] {
  return sides.map((s) => {
    if (!s.teams.includes(from)) return s;
    const surrogates = (s.surrogates ?? []).filter((t) => t !== from);
    if (surrogate) surrogates.push(to);
    return tidy(
      s.id,
      s.teams.map((t) => (t === from ? to : t)),
      surrogates,
      (s.noShows ?? []).filter((n) => n.team !== from),
    );
  });
}

function setNoShow(sides: readonly Side[], team: TeamNumber, counts: NoShowCount | null): Side[] {
  return sides.map((s) => {
    if (!s.teams.includes(team)) return s;
    const rest = (s.noShows ?? []).filter((n) => n.team !== team);
    return tidy(s.id, [...s.teams], [...(s.surrogates ?? [])], counts ? [...rest, { team, counts }] : rest);
  });
}

/** The matches of a change where the team was a no-show before it, and how each counts. */
export function noShowsBefore(team: TeamNumber, changes: ReadonlyArray<Pick<ScheduleEditChange, 'matchKey' | 'before'>>): Record<string, NoShowCount> {
  return Object.fromEntries(changes.flatMap((c) => c.before.flatMap((s) => (s.noShows ?? []).filter((n) => n.team === team).map((n) => [c.matchKey, n.counts]))));
}

/**
 * Teams withdrawn from the schedule and not put back since. A team is back when
 * the desk puts it back or adds it as a late team, or while a swap or a cleared
 * no-show has it in a match again. Clearing a no-show from before it withdrew
 * changes nothing. A withdrawn team gets no pit in a draw and is not seated in
 * alliance selection.
 */
export function withdrawnTeams(edits: readonly ScheduleEdit[] = []): TeamNumber[] {
  const out = new Map<TeamNumber, { from: Set<string>; back: Set<string> }>();
  const plays = (team: TeamNumber, keys: readonly string[]) => keys.forEach((k) => out.get(team)?.back.add(k));
  const leaves = (team: TeamNumber, keys: readonly string[]) => keys.forEach((k) => out.get(team)?.back.delete(k));
  for (const e of edits) {
    if (e.kind === 'withdraw') out.set(e.team, { from: new Set([...(out.get(e.team)?.from ?? []), ...e.matchKeys]), back: new Set() });
    else if (e.kind === 'lateTeam' || e.kind === 'putBack') out.delete(e.team);
    else if (e.kind === 'clearNoShow') plays(e.team, e.matchKeys.filter((k) => out.get(e.team)?.from.has(k)));
    else leaves(e.team, e.matchKeys);
    // A team that only filled the place loses it again.
    if (e.kind === 'putBack') for (const w of edits) if (w.kind === 'withdraw' && w.team === e.team && w.replacement) leaves(w.replacement, e.matchKeys.filter((k) => w.matchKeys.includes(k)));
    // Where it was in the match already, it took no place, so a withdrawn one stays withdrawn.
    if (e.replacement) plays(e.replacement, e.replacementIn ?? e.matchKeys);
  }
  return [...out].filter(([, t]) => t.back.size === 0).map(([team]) => team);
}

/**
 * What a commit uses: a not-counted no-show plays as a surrogate, so its
 * match does not count; a zero no-show is in dq, so it counts as a loss with
 * no ranking points (the pack's dqCountsZero rule).
 */
export function noShowCommit(sides: readonly Side[]): { sides: Side[]; dq: TeamNumber[] } {
  const dq: TeamNumber[] = [];
  const out = sides.map((s) => {
    const noShows = s.noShows ?? [];
    for (const n of noShows) if (n.counts === 'zero' && s.teams.includes(n.team)) dq.push(n.team);
    const extra = noShows.filter((n) => n.counts === 'notCounted' && s.teams.includes(n.team) && !(s.surrogates ?? []).includes(n.team)).map((n) => n.team);
    return extra.length > 0 ? { ...s, surrogates: [...(s.surrogates ?? []), ...extra] } : s;
  });
  return { sides: out, dq };
}

/**
 * A match's sides as it was played: a correction that takes a no-show's zero back says the team was there after all.
 * It stays so when a later correction disqualifies the team.
 */
export function sidesPlayed(sides: readonly Side[], result?: { sides: ReadonlyArray<{ disqualified: readonly TeamNumber[] }>; wasThere?: readonly TeamNumber[] } | null): Side[] {
  const dq = result?.sides.flatMap((s) => s.disqualified).filter((t) => !result.wasThere?.includes(t));
  return sides.map((s) => {
    if (!dq || !s.noShows?.some((n) => n.counts === 'zero' && !dq.includes(n.team))) return s;
    const { noShows, ...side } = s;
    const absent = noShows.filter((n) => n.counts === 'notCounted' || dq.includes(n.team));
    return absent.length > 0 ? { ...side, noShows: absent } : side;
  });
}

/**
 * Problems with a changed match's sides: a side that changed length, holds
 * more than `teamsPerSide`, or a team twice in the match.
 */
export function sideProblems(after: readonly Side[], teamsPerSide: number, before?: readonly Side[]): string[] {
  const problems: string[] = [];
  for (const s of after) {
    const was = before?.find((b) => b.id === s.id);
    if (was && was.teams.length !== s.teams.length) problems.push(`${capital(s.id)} had ${was.teams.length} teams and would have ${s.teams.length}.`);
    if (s.teams.length > teamsPerSide) problems.push(`${capital(s.id)} has ${s.teams.length} teams. A side holds at most ${teamsPerSide}.`);
  }
  const all = teamsIn(after);
  for (const t of new Set(all.filter((t, i) => all.indexOf(t) !== i))) problems.push(`Team ${t} is in the match twice.`);
  return problems;
}

/** Matches a single-match change can name. Withdraw and late team pick a team, not a match. */
export function scheduleEditTargets(records: readonly MatchRecord[], kind: ScheduleEditKind): MatchRecord[] {
  const open = (r: MatchRecord) => r.state !== 'committed' && r.state !== 'posted';
  switch (kind) {
    case 'swap':
      return records.filter(fresh);
    case 'noShow':
      return records.filter(open);
    case 'clearNoShow':
      return records.filter((r) => open(r) && r.match.sides.some((s) => (s.noShows ?? []).length > 0));
    default:
      return [];
  }
}

/** Teams that still play a match that has not started or waits for its replay, lowest number first. */
export function teamsWithRemaining(records: readonly MatchRecord[]): string[] {
  return [...new Set(records.filter(waits).flatMap((r) => teamsIn(r.match.sides)))].sort(compareTeamNumbers);
}

/** Teams the desk can put back: withdrawn, or back in one match with others still to give back. Lowest number first. */
export function teamsToPutBack(records: MatchRecord[], teams: readonly string[], edits: readonly ScheduleEdit[] = []): string[] {
  const ctx: ScheduleEditContext = { records, teams, edits, teamsPerSide: Infinity, minGapMatches: 0, matchesPerTeam: 0 };
  return [...new Set(edits.filter((e) => e.kind === 'withdraw').map((e) => e.team))].filter((team) => planScheduleEdit(ctx, { kind: 'putBack', team }).ok).sort(compareTeamNumbers);
}

/** Notes for a team placed in new matches: its other matches that are close. A note never blocks. */
export function gapNotes(ctx: ScheduleEditContext, team: TeamNumber, matchNumbers: readonly number[], exceptKeys: readonly string[]): string[] {
  const notes: string[] = [];
  for (const n of matchNumbers) {
    for (const r of ctx.records) {
      if (exceptKeys.includes(r.match.matchKey) || !teamsIn(r.match.sides).includes(team)) continue;
      const d = Math.abs(r.match.number - n);
      if (d <= ctx.minGapMatches) notes.push(`Team ${team} also plays ${matchName(r.match)}, ${plural(d, 'match', 'matches')} away.`);
    }
  }
  return [...new Set(notes)];
}

/** A match whose teams can still change: not started, or waiting for its replay. */
const waits = (r: MatchRecord): boolean => r.state === 'scheduled' || r.state === 'replayPending';
/** A match that nobody has started, so any team may still change. One that was stopped and unloaded is not. */
const fresh = (r: MatchRecord): boolean => r.state === 'scheduled' && !wasStarted(r);
/** What a match on the field that has to come off first is, in a word. Null for any other. */
const onField = (r: MatchRecord): string | null => (r.state === 'loaded' ? 'loaded' : r.state === 'aborted' ? 'stopped' : null);

const committedCopy = (r: MatchRecord): string => `${matchName(r.match)} is ${r.state === 'posted' ? 'posted' : 'committed'}. A committed match changes only through a correction.`;

function openRecord(ctx: ScheduleEditContext, matchKey: string | undefined): MatchRecord | Refusal {
  const r = matchKey ? ctx.records.find((x) => x.match.matchKey === matchKey) : undefined;
  if (!r) return no(404, says('aio.matchNotFound'));
  if (r.state === 'committed' || r.state === 'posted') return no(409, committedCopy(r));
  return r;
}

function onListProblem(ctx: ScheduleEditContext, team: string): Refusal | null {
  return ctx.teams.includes(team) ? null : no(422, `Team ${team} is not on the team list. Add it on Teams first.`);
}

/** Checks one change against the schedule and says what it does, or why it cannot. */
export function planScheduleEdit(ctx: ScheduleEditContext, input: ScheduleEditInput): ScheduleEditPlan {
  const plan = planOnly(ctx, input);
  if (!plan.ok) return plan;
  const problems = plan.changes.flatMap((c) => {
    const r = ctx.records.find((x) => x.match.matchKey === c.matchKey);
    const name = r ? matchName(r.match) : c.matchKey;
    return sideProblems(c.after, ctx.teamsPerSide, c.before).map((p) => `${name}: ${p}`);
  });
  if (problems.length > 0) return no(409, 'The schedule was not changed.', problems);
  return plan;
}

function planOnly(ctx: ScheduleEditContext, input: ScheduleEditInput): ScheduleEditPlan {
  const team = String(input.team ?? '').trim();
  const replacement = input.replacement ? String(input.replacement).trim() || null : null;
  const surrogate = input.surrogate === true;
  switch (input.kind) {
    case 'swap':
    case 'noShow':
    case 'clearNoShow': {
      const r = openRecord(ctx, input.matchKey);
      if ('ok' in r) return r;
      return input.kind === 'swap' ? planSwap(ctx, r, team, replacement, surrogate) : planNoShow(r, team, input.kind, input.counts ?? 'zero');
    }
    case 'withdraw':
      return planWithdraw(ctx, team, replacement, surrogate);
    case 'putBack':
      return planPutBack(ctx, team);
    case 'lateTeam':
      return planLateTeam(ctx, team);
    default:
      return no(422, 'Choose a change: swap, noShow, clearNoShow, withdraw, putBack, or lateTeam.');
  }
}

const change = (r: MatchRecord, after: Side[]): ScheduleEditChange => ({ matchKey: r.match.matchKey, before: r.match.sides, after });

function planSwap(ctx: ScheduleEditContext, r: MatchRecord, team: string, replacement: string | null, surrogate: boolean): ScheduleEditPlan {
  const name = matchName(r.match);
  if (r.state === 'loaded') return no(409, `${name} is loaded on the field. Unload it first, then change its teams.`);
  if (!fresh(r)) return no(409, `${name} has started, so its teams stay. Mark a no-show instead.`);
  if (!teamsIn(r.match.sides).includes(team)) return no(422, `Team ${team} is not in ${name}.`);
  if (!replacement) return no(422, 'Choose the team that plays in its place.');
  const off = onListProblem(ctx, replacement);
  if (off) return off;
  if (teamsIn(r.match.sides).includes(replacement)) return no(409, `Team ${replacement} is already in ${name}.`);
  const after = replaceTeam(r.match.sides, team, replacement, surrogate);
  return {
    ok: true,
    changes: [change(r, after)],
    says: `${name}: ${replacement} plays in place of ${team}.${surrogate ? ` It plays as a surrogate, so ${name} does not count toward ${replacement}'s ranking.` : ''}`,
    notes: gapNotes(ctx, replacement, [r.match.number], [r.match.matchKey]),
  };
}

function planNoShow(r: MatchRecord, team: string, kind: 'noShow' | 'clearNoShow', counts: NoShowCount): ScheduleEditPlan {
  const name = matchName(r.match);
  if (!teamsIn(r.match.sides).includes(team)) return no(422, `Team ${team} is not in ${name}.`);
  if (kind === 'clearNoShow') {
    if (!isNoShow(r.match.sides, team)) return no(409, `Team ${team} is not marked a no-show in ${name}.`);
    return { ok: true, changes: [change(r, setNoShow(r.match.sides, team, null))], says: `${name}: the no-show for ${team} is cleared.`, notes: [] };
  }
  if (isNoShow(r.match.sides, team)) return no(409, `Team ${team} is already a no-show in ${name}.`);
  if (counts !== 'zero' && counts !== 'notCounted') return no(422, 'Choose how the no-show counts: as a zero or not at all.');
  return {
    ok: true,
    changes: [change(r, setNoShow(r.match.sides, team, counts))],
    says: `${name}: ${team} is a no-show.${counts === 'zero' ? ` It counts as a zero for ${team}, by the season rules.` : ` ${name} does not count toward ${team}'s ranking.`}`,
    notes: [],
  };
}

function planWithdraw(ctx: ScheduleEditContext, team: string, replacement: string | null, surrogate: boolean): ScheduleEditPlan {
  if (!ctx.records.some((r) => teamsIn(r.match.sides).includes(team))) return no(422, `Team ${team} is not in the schedule.`);
  const mine = ctx.records.filter((r) => teamsIn(r.match.sides).includes(team));
  const remaining = mine.filter(waits);
  const stays = mine.filter((r) => onField(r) && !isNoShow(r.match.sides, team)).map((r) => `${matchName(r.match)} is ${onField(r)} and still has team ${team}. Mark a no-show there, or unload it and withdraw the team again.`);
  if (remaining.length === 0) return no(409, stays.join(' ') || `Team ${team} has no matches left that have not started.`);
  if (replacement) {
    const off = onListProblem(ctx, replacement);
    if (off) return off;
    if (replacement === team) return no(422, `Team ${team} is the team being withdrawn. Choose another team, or no replacement.`);
  }
  const notes: string[] = stays;
  const placed: MatchRecord[] = [];
  const changes = remaining.map((r) => {
    const sides = r.match.sides;
    if (replacement && !teamsIn(sides).includes(replacement)) {
      placed.push(r);
      return change(r, replaceTeam(sides, team, replacement, surrogate));
    }
    if (replacement) notes.push(`Team ${replacement} is already in ${matchName(r.match)}, so ${team} stays there as a no-show that does not count.`);
    return change(r, setNoShow(sides, team, 'notCounted'));
  });
  const names = remaining.map((r) => matchName(r.match)).join(', ');
  if (replacement && placed.length > 0) {
    notes.push(...gapNotes(ctx, replacement, placed.map((r) => r.match.number), remaining.map((r) => r.match.matchKey)));
  }
  return {
    ok: true,
    changes,
    says: `Team ${team} is withdrawn from ${plural(remaining.length, 'match', 'matches')}: ${names}.${replacement ? ` Team ${replacement} plays in its place.` : ' It is a no-show there, and those matches do not count toward its ranking.'}`,
    notes,
  };
}

function planPutBack(ctx: ScheduleEditContext, team: string): ScheduleEditPlan {
  const off = onListProblem(ctx, team);
  if (off) return off;
  const taken = new Map<string, ScheduleEdit>();
  /** The no-shows from before it withdrew. A second withdrawal finds only the mark of the first. */
  const absent = new Map<string, NoShowCount>();
  for (const e of ctx.edits ?? []) {
    // A swap, or a place it filled for another team, has it play there again: the old mark is over.
    if (e.kind === 'swap' ? e.team === team || e.replacement === team : e.replacement === team) for (const k of e.matchKeys) if (e.kind === 'swap' || taken.get(k)?.replacement) absent.delete(k);
    if (e.team !== team) continue;
    if (e.kind === 'withdraw') {
      for (const k of e.matchKeys) {
        if (!taken.has(k) && e.noShowIn?.[k]) absent.set(k, e.noShowIn[k]!);
        taken.set(k, e);
      }
    } else if (e.kind === 'clearNoShow') for (const k of e.matchKeys) absent.delete(k);
    // Given back since, or a no-show the desk marked on its own: not the withdrawal's to undo.
    else if (e.kind === 'putBack' || e.kind === 'lateTeam' || e.kind === 'noShow') {
      for (const k of e.matchKeys) {
        taken.delete(k);
        absent.delete(k);
      }
    }
  }
  const changes: ScheduleEditChange[] = [];
  const names: string[] = [];
  const notes: string[] = [];
  for (const r of ctx.records) {
    const e = taken.get(r.match.matchKey);
    if (!e || r.state === 'committed' || r.state === 'posted') continue;
    const { matchKey, sides } = r.match;
    const name = matchName(r.match);
    const here = teamsIn(sides).includes(team);
    if (here && !isNoShow(sides, team)) continue;
    const holder = e.replacement && teamsIn(sides).includes(e.replacement) ? e.replacement : null;
    if (!waits(r)) {
      if (here) notes.push(`Team ${team} is still a no-show in ${name}. If it plays there, clear that no-show.`);
      else if (holder && onField(r)) notes.push(`${name} is ${onField(r)} with ${holder} in place of ${team}. Unload it, then put the team back again.`);
      else if (holder) notes.push(`${name} has started with ${holder} in place of ${team}, so it stays as it is.`);
      continue;
    }
    if (!here && !holder) {
      notes.push(`Another team has the place of ${team} in ${name} now, so that match stays as it is.`);
      continue;
    }
    const was = absent.get(matchKey) ?? null;
    changes.push(change(r, setNoShow(here ? sides : replaceTeam(sides, holder!, team, e.surrogateIn?.includes(matchKey) === true), team, was)));
    if (was) notes.push(`Team ${team} is a no-show in ${name} again, as before it withdrew. If it plays there, clear that no-show.`);
    else names.push(here ? name : `${name} in place of ${holder}`);
  }
  if (changes.length === 0 && !withdrawnTeams(ctx.edits).includes(team)) return no(409, `Team ${team} is not withdrawn, so there is nothing to put back.`);
  return {
    ok: true,
    changes,
    says: names.length > 0 ? `Team ${team} is back and plays ${plural(names.length, 'match', 'matches')}: ${names.join(', ')}.` : `Team ${team} is back.${changes.length > 0 ? '' : ' No match changes.'}`,
    notes,
  };
}

/** The places a late team takes: its own first, then a withdrawn team's, then a surrogate's. */
function planLateTeam(ctx: ScheduleEditContext, team: string): ScheduleEditPlan {
  const off = onListProblem(ctx, team);
  if (off) return off;
  const counted = ctx.records.filter((r) => r.match.sides.some((s) => s.teams.includes(team) && !(s.surrogates ?? []).includes(team) && !(s.noShows ?? []).some((n) => n.team === team && n.counts === 'notCounted'))).length;
  const need = ctx.matchesPerTeam - counted;
  if (need <= 0) return no(409, `Team ${team} already has ${plural(counted, 'match', 'matches')}.${withdrawnTeams(ctx.edits).includes(team) ? ' Use Put a withdrawn team back instead.' : ''}`);
  const mine = ctx.records.filter((r) => teamsIn(r.match.sides).includes(team)).map((r) => r.match.number);
  const changes: ScheduleEditChange[] = [];
  const said: string[] = [];
  // Its own places come first: it was withdrawn from them, or marked as not coming.
  for (const r of ctx.records) {
    const own = r.match.sides.find((s) => (s.noShows ?? []).some((n) => n.team === team && n.counts === 'notCounted'));
    if (changes.length >= need || !fresh(r) || !own || (own.surrogates ?? []).includes(team)) continue;
    changes.push(change(r, setNoShow(r.match.sides, team, null)));
    said.push(`${matchName(r.match)} in its own place`);
  }
  for (const r of ctx.records) {
    if (changes.length >= need) break;
    if (!fresh(r) || teamsIn(r.match.sides).includes(team)) continue;
    if (mine.some((n) => Math.abs(n - r.match.number) <= ctx.minGapMatches)) continue;
    const sides = r.match.sides;
    const slot =
      sides.flatMap((s) => (s.noShows ?? []).filter((n) => n.counts === 'notCounted').map((n) => n.team))[0] ??
      sides.flatMap((s) => (s.surrogates ?? []).filter((t) => !(s.noShows ?? []).some((n) => n.team === t)))[0];
    if (!slot) continue;
    changes.push(change(r, replaceTeam(sides, slot, team, false)));
    said.push(`${matchName(r.match)} in place of ${slot}`);
    mine.push(r.match.number);
  }
  if (changes.length === 0) {
    return no(409, `There is no open place for ${team}. A late team takes the place of a withdrawn team or a surrogate, in matches that have not started.`);
  }
  const k = changes.length;
  return {
    ok: true,
    changes,
    says: `Team ${team} plays ${plural(k, 'match', 'matches')}: ${said.join(', ')}.${k < need ? ` That is ${counted + k} of the ${ctx.matchesPerTeam} the others play.` : ''}`,
    notes: [],
  };
}
