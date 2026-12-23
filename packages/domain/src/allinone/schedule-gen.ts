/**
 * OpenArena's own qualification schedule generator. The same request and seed
 * always give the same draft. Where the count does not divide evenly, a few
 * teams play one extra match as a surrogate; the pack says which of their
 * matches is the surrogate one.
 */

import { formatAt, formatMatchKey } from '@openarena/event-log';
import type { ProgramProfile } from '@openarena/schemas';
import type { ScheduledMatch, Side } from '../match.js';
import type { ScheduleDraft, ScheduleRequest } from '../schedule.js';
import { hashString, seededRandom, shuffled } from './random.js';
import { checkScheduleQuality } from './schedule-quality.js';
import { repeatGoals, searchSlots, type Layout, type ScheduleTiming } from './schedule-search.js';
import { compareTeamNumbers } from './teams.js';

export type { ScheduleTiming };

export interface ScheduleShape {
  /** Side ids in order (red, blue) or table ids for table play. */
  sideIds: string[];
  teamsPerSide: number;
}

export interface GenerateOptions {
  /** Local search steps. More is slower and a little better. */
  iterations?: number;
  /** Which of a surrogate team's appearances is the surrogate one (1-based); null for the last. */
  surrogateMatchIndex?: number | null;
}

export const GENERATOR_METHOD = 'openarena-swap-v1';

export function shapeFromProfile(profile: Pick<ProgramProfile, 'shape'>, tableIds: string[] = []): ScheduleShape {
  if (profile.shape.kind === 'alliance') return { sideIds: profile.shape.sides.map((s) => s.id), teamsPerSide: profile.shape.teamsPerSide };
  return { sideIds: tableIds, teamsPerSide: 1 };
}

/** Plain sentences for every reason a request cannot be generated; empty when it can. */
export function scheduleRequestProblems(req: ScheduleRequest, shape: ScheduleShape): string[] {
  const problems: string[] = [];
  const perMatch = shape.sideIds.length * shape.teamsPerSide;
  if (shape.sideIds.length === 0) problems.push('This program has no sides or tables set up yet.');
  if (new Set(req.teams).size !== req.teams.length) problems.push('A team appears twice in the team list.');
  if (req.teams.length < perMatch) problems.push(`A schedule needs at least ${perMatch} teams; there are ${req.teams.length}.`);
  if (!Number.isInteger(req.matchesPerTeam) || req.matchesPerTeam < 1 || req.matchesPerTeam > 20) {
    problems.push('Matches per team must be a whole number from 1 to 20.');
  }
  if (req.fieldIds.length === 0) problems.push('Choose at least one field.');
  if (Number.isNaN(Date.parse(req.startAt))) problems.push('The start time is not a date and time.');
  if (!(req.cycleTimeSec > 0)) problems.push('Minutes between starts on one field must be a number more than 0.');
  // The core works the gap out from the time between starts, so a wrong time is named alone.
  else if (!Number.isInteger(req.minGapMatches) || req.minGapMatches < 0) problems.push('The minimum gap must be a whole number of matches, 0 or more.');
  for (const b of req.breaks) {
    if (Number.isNaN(Date.parse(b.startsAt)) || Number.isNaN(Date.parse(b.endsAt)) || Date.parse(b.endsAt) <= Date.parse(b.startsAt)) {
      problems.push(`The break "${b.label}" needs a start before its end.`);
    }
  }
  return problems;
}

function offsetMinutesOf(iso: string): number {
  if (/Z$/.test(iso)) return 0;
  const m = /([+-])(\d{2}):(\d{2})$/.exec(iso);
  if (!m) return -new Date(Date.parse(iso)).getTimezoneOffset();
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

/** Start times: matches alternate across fields; a start inside a break moves to the break's end. */
export function scheduleTimes(count: number, req: Pick<ScheduleRequest, 'startAt' | 'cycleTimeSec' | 'fieldIds' | 'breaks'>): string[] {
  const spacingMs = (req.cycleTimeSec * 1000) / Math.max(1, req.fieldIds.length);
  const breaks = req.breaks.map((b) => [Date.parse(b.startsAt), Date.parse(b.endsAt)] as const).sort((a, b) => a[0] - b[0]);
  const offset = offsetMinutesOf(req.startAt);
  const out: string[] = [];
  let t = Date.parse(req.startAt);
  for (let i = 0; i < count; i += 1) {
    if (i > 0) t += spacingMs;
    for (const [s, e] of breaks) if (t >= s && t < e) t = e;
    out.push(formatAt(new Date(Math.round(t)), offset));
  }
  return out;
}

export type GenerateResult = { ok: true; draft: ScheduleDraft } | { ok: false; problems: string[] };

/** Runs a search to its end in one go. */
export function runSteps<T>(steps: Generator<void, T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

export function generateSchedule(req: ScheduleRequest, shape: ScheduleShape, options: GenerateOptions = {}): GenerateResult {
  const problems = scheduleRequestProblems(req, shape);
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, draft: runSteps(scheduleSteps(req, shape, options)) };
}

/** Builds the draft for a checked request, stopping between slices of the search. */
export function* scheduleSteps(req: ScheduleRequest, shape: ScheduleShape, options: GenerateOptions = {}, timing?: ScheduleTiming): Generator<void, ScheduleDraft> {
  const teams = [...req.teams].sort(compareTeamNumbers);
  const n = teams.length;
  const tps = shape.teamsPerSide;
  const sides = shape.sideIds.length;
  const perMatch = sides * tps;
  const matchCount = Math.ceil((n * req.matchesPerTeam) / perMatch);
  const extra = matchCount * perMatch - n * req.matchesPerTeam;
  const rand = seededRandom(`${req.seed}|${teams.join(',')}|${req.matchesPerTeam}|${perMatch}`);

  const surrogateTeams = new Set(shuffled([...Array(n).keys()], rand).slice(0, extra));
  const remaining = new Int32Array(n).fill(req.matchesPerTeam);
  for (const t of surrogateTeams) remaining[t]! += 1;

  // The widest gap a team can have and still fit, so a small event is not asked for the impossible.
  const reachableGap = Math.max(0, Math.floor(n / perMatch) - 1);
  const minGap = Math.min(req.minGapMatches, reachableGap);
  const nextOk = timing?.nextOk ?? Int32Array.from({ length: matchCount }, (_, m) => m + minGap + 1);
  const L: Layout = { n, perMatch, tps, sides, matchCount, nextOk, strict: timing !== undefined, ...repeatGoals(n, req.matchesPerTeam, shape) };
  const slots = yield* searchSlots(L, remaining, rand, options.iterations, timing?.rested);

  const surrogateAt = new Set<number>();
  for (const t of surrogateTeams) {
    const at: number[] = [];
    for (let k = 0; k < slots.length; k += 1) if (slots[k] === t) at.push(k);
    const idx = options.surrogateMatchIndex;
    const pick = idx !== null && idx !== undefined && idx >= 1 && idx <= at.length ? at[idx - 1]! : at[at.length - 1]!;
    surrogateAt.add(pick);
  }

  yield;
  const times = timing?.starts ?? scheduleTimes(matchCount, req);
  const matches: ScheduledMatch[] = [];
  for (let m = 0; m < matchCount; m += 1) {
    const sideList: Side[] = shape.sideIds.map((id, s) => {
      const side: Side = { id, teams: [] };
      const sur: string[] = [];
      for (let k = 0; k < tps; k += 1) {
        const slot = m * perMatch + s * tps + k;
        const team = teams[slots[slot]!]!;
        side.teams.push(team);
        if (surrogateAt.has(slot)) sur.push(team);
      }
      if (sur.length > 0) side.surrogates = sur;
      return side;
    });
    matches.push({
      matchKey: formatMatchKey({ level: req.level, number: m + 1 }),
      level: req.level,
      number: m + 1,
      fieldId: req.fieldIds[m % req.fieldIds.length]!,
      scheduledStart: times[m]!,
      sides: sideList,
    });
  }

  yield;
  const draftId = `d${hashString(`${req.seed}|${JSON.stringify(req)}`).toString(36)}`;
  return { draftId, seed: req.seed, method: GENERATOR_METHOD, request: req, matches, quality: checkScheduleQuality(matches, req, shape) };
}

