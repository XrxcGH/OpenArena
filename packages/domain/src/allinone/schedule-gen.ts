/**
 * OpenArena's own qualification schedule generator, written fresh.
 *
 * 1. A greedy pass deals every team its matches in rounds, so each team plays
 *    the same number of matches and the spread between a team's matches is
 *    wide from the start.
 * 2. A seeded local search swaps teams between and within matches to keep the
 *    minimum gap, spread partners and opponents as evenly as it can, and
 *    balance sides.
 * 3. Where the count does not divide evenly, a few teams play one extra match
 *    as a surrogate; the pack says which of their matches is the surrogate one.
 *
 * The same request and seed always give the same draft. Quality is checked
 * separately (checkScheduleQuality) so an imported schedule can be checked too.
 */

import { formatAt, formatMatchKey } from '@openarena/event-log';
import type { ProgramProfile } from '@openarena/schemas';
import type { ScheduledMatch, Side } from '../match.js';
import type { QualityCheck, ScheduleDraft, ScheduleFitRules, ScheduleRequest } from '../schedule.js';
import { hashString, randomInt, seededRandom, shuffled } from './random.js';
import { compareTeamNumbers } from './teams.js';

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
  if (!(req.cycleTimeSec > 0)) problems.push('The cycle time must be more than 0 seconds.');
  if (Number.isNaN(Date.parse(req.startAt))) problems.push('The start time is not a date and time.');
  if (!Number.isInteger(req.minGapMatches) || req.minGapMatches < 0) problems.push('The minimum gap must be a whole number of matches, 0 or more.');
  for (const b of req.breaks) {
    if (Number.isNaN(Date.parse(b.startsAt)) || Number.isNaN(Date.parse(b.endsAt)) || Date.parse(b.endsAt) <= Date.parse(b.startsAt)) {
      problems.push(`The break "${b.label}" needs a start before its end.`);
    }
  }
  return problems;
}

interface Layout {
  n: number;
  perMatch: number;
  tps: number;
  sides: number;
  matchCount: number;
  /** For each match, the first later match its teams may play in. */
  nextOk: Int32Array;
  /** Fitted drafts: turnaround and side balance outweigh everything else, so the search never gives them up. */
  strict: boolean;
  /** Repeats the quality check allows. A strict search works hardest on pairs past these. */
  partnerGoal: number;
  oppGoal: number;
}

/** Start times worked out beforehand, for a draft that fits its days. */
export interface ScheduleTiming {
  starts: string[];
  nextOk: Int32Array;
  /** Matches that every team may play in, however recently it played. */
  rested: Uint8Array;
}

const PARTNER_WEIGHT = 120;
const OPPONENT_WEIGHT = 10;
const SIDE_WEIGHT = 40;
const GAP_WEIGHT = 1000;
/** More than every partner and opponent cost together. */
const STRICT_WEIGHT = 1e9;
/** In a strict search: a team two matches apart on its sides, which the check allows but which is worth avoiding. */
const STRICT_SIDE_WEIGHT = 3000;
/** In a strict search: each repeat past what the quality check allows. */
const PAST_GOAL_WEIGHT = 1000;
/** The search hands control back this often, so the core can keep an event running. */
const STEPS_PER_SLICE = 1000;

/** Cubic, so one pair meeting three times costs far more than two pairs meeting twice. */
const pairPenalty = (c: number, w: number) => (c > 1 ? (c - 1) * (c - 1) * (c - 1) * w : 0);

/**
 * The search state, kept up to date one swap at a time so each step costs a
 * few dozen operations instead of a full recount. A swap is its own inverse,
 * so a rejected step is undone by swapping back.
 */
class Search {
  readonly partner: Int32Array;
  readonly opp: Int32Array;
  readonly sideCount: Int32Array;
  readonly at: number[][];
  cost = 0;

  constructor(
    readonly L: Layout,
    readonly slots: Int32Array,
  ) {
    this.partner = new Int32Array(L.n * L.n);
    this.opp = new Int32Array(L.n * L.n);
    this.sideCount = new Int32Array(L.n * L.sides);
    this.at = Array.from({ length: L.n }, () => []);
    for (let m = 0; m < L.matchCount; m += 1) {
      for (let a = 0; a < L.perMatch; a += 1) {
        const slot = m * L.perMatch + a;
        this.at[slots[slot]!]!.push(m);
        this.sideCount[slots[slot]! * L.sides + Math.floor(a / L.tps)]! += 1;
        for (let b = a + 1; b < L.perMatch; b += 1) this.#pair(slot, m * L.perMatch + b, 1);
      }
    }
    this.cost = this.fullCost();
  }

  #pair(p: number, q: number, by: 1 | -1): number {
    const L = this.L;
    const tp = this.slots[p]!;
    const tq = this.slots[q]!;
    const key = tp < tq ? tp * L.n + tq : tq * L.n + tp;
    const same = Math.floor((p % L.perMatch) / L.tps) === Math.floor((q % L.perMatch) / L.tps);
    const arr = same ? this.partner : this.opp;
    const before = this.#pairCost(arr[key]!, same);
    arr[key]! += by;
    return this.#pairCost(arr[key]!, same) - before;
  }

  #pairCost(c: number, partners: boolean): number {
    const past = this.L.strict ? c - (partners ? this.L.partnerGoal : this.L.oppGoal) : 0;
    return pairPenalty(c, partners ? PARTNER_WEIGHT : OPPONENT_WEIGHT) + (past > 0 ? past * PAST_GOAL_WEIGHT : 0);
  }

  sideCost(t: number): number {
    const L = this.L;
    if (L.sides < 2) return 0;
    let max = 0;
    let min = Number.MAX_SAFE_INTEGER;
    for (let s = 0; s < L.sides; s += 1) {
      const c = this.sideCount[t * L.sides + s]!;
      if (c > max) max = c;
      if (c < min) min = c;
    }
    const over = max - min - 1;
    if (over <= 0) return 0;
    if (!L.strict) return over * over * SIDE_WEIGHT;
    return over > 1 ? over * STRICT_WEIGHT : STRICT_SIDE_WEIGHT;
  }

  gapCost(t: number): number {
    const at = this.at[t]!;
    const weight = this.L.strict ? STRICT_WEIGHT : GAP_WEIGHT;
    let cost = 0;
    for (let i = 1; i < at.length; i += 1) {
      const short = this.L.nextOk[at[i - 1]!]! - at[i]!;
      if (short > 0) cost += short * weight;
    }
    return cost;
  }

  fullCost(): number {
    const L = this.L;
    let cost = 0;
    for (let i = 0; i < this.partner.length; i += 1) cost += this.#pairCost(this.partner[i]!, true) + this.#pairCost(this.opp[i]!, false);
    for (let t = 0; t < L.n; t += 1) cost += this.sideCost(t) + this.gapCost(t);
    return cost;
  }

  /** Rotates whole sides in match m by `r` places: only side counts change. Returns the change in cost. */
  rotate(m: number, r: number): number {
    const L = this.L;
    const base = m * L.perMatch;
    const teamsIn = Array.from(this.slots.subarray(base, base + L.perMatch));
    let before = 0;
    for (const t of teamsIn) before += this.sideCost(t);
    teamsIn.forEach((t, k) => {
      const from = Math.floor(k / L.tps);
      const to = (from + r) % L.sides;
      this.sideCount[t * L.sides + from]! -= 1;
      this.sideCount[t * L.sides + to]! += 1;
      this.slots[base + to * L.tps + (k % L.tps)] = t;
    });
    let after = 0;
    for (const t of teamsIn) after += this.sideCost(t);
    this.cost += after - before;
    return after - before;
  }

  /** Swaps two slots, keeps every count current, and returns the change in cost. */
  swap(i: number, j: number): number {
    const L = this.L;
    const P = L.perMatch;
    const mi = Math.floor(i / P);
    const mj = Math.floor(j / P);
    const a = this.slots[i]!;
    const b = this.slots[j]!;
    const sideI = Math.floor((i % P) / L.tps);
    const sideJ = Math.floor((j % P) / L.tps);
    let delta = 0;

    // Pairs touching slot i or j, in each match involved.
    const pairs: Array<[number, number]> = [];
    const collect = (m: number) => {
      const base = m * P;
      for (let k = base; k < base + P; k += 1) {
        if (k !== i && k !== j) {
          if (Math.floor(i / P) === m) pairs.push([i, k]);
          if (Math.floor(j / P) === m) pairs.push([j, k]);
        }
      }
      if (mi === mj && m === mi) pairs.push([i, j]);
    };
    collect(mi);
    if (mj !== mi) collect(mj);
    for (const [p, q] of pairs) delta += this.#pair(p, q, -1);

    const sideBefore = this.sideCost(a) + this.sideCost(b);
    const gapBefore = mi === mj ? 0 : this.gapCost(a) + this.gapCost(b);
    this.sideCount[a * L.sides + sideI]! -= 1;
    this.sideCount[b * L.sides + sideJ]! -= 1;
    this.slots[i] = b;
    this.slots[j] = a;
    this.sideCount[b * L.sides + sideI]! += 1;
    this.sideCount[a * L.sides + sideJ]! += 1;
    if (mi !== mj) {
      const move = (t: number, from: number, to: number) => {
        const list = this.at[t]!;
        list.splice(list.indexOf(from), 1);
        let k = 0;
        while (k < list.length && list[k]! < to) k += 1;
        list.splice(k, 0, to);
      };
      move(a, mi, mj);
      move(b, mj, mi);
    }
    delta += this.sideCost(a) + this.sideCost(b) - sideBefore;
    if (mi !== mj) delta += this.gapCost(a) + this.gapCost(b) - gapBefore;

    for (const [p, q] of pairs) delta += this.#pair(p, q, 1);
    this.cost += delta;
    return delta;
  }
}

/**
 * Rotating whole sides within a match changes no partner, opponent, or gap,
 * only which side each team plays, so a final pass rotates matches while that
 * evens out the sides.
 */
function balanceSides(L: Layout, input: Int32Array): Int32Array {
  if (L.sides < 2) return input;
  const slots = input.slice();
  const count = new Int32Array(L.n * L.sides);
  for (let k = 0; k < slots.length; k += 1) count[slots[k]! * L.sides + Math.floor((k % L.perMatch) / L.tps)]! += 1;
  const spreadCost = (t: number) => {
    let max = 0;
    let min = Number.MAX_SAFE_INTEGER;
    for (let s = 0; s < L.sides; s += 1) {
      const c = count[t * L.sides + s]!;
      max = Math.max(max, c);
      min = Math.min(min, c);
    }
    return (max - min) * (max - min);
  };
  for (let pass = 0; pass < 20; pass += 1) {
    let improved = false;
    for (let m = 0; m < L.matchCount; m += 1) {
      const base = m * L.perMatch;
      const teamsIn = Array.from(slots.subarray(base, base + L.perMatch));
      const costOf = () => teamsIn.reduce((sum, t) => sum + spreadCost(t), 0);
      const apply = (by: 1 | -1, rot: number) => {
        teamsIn.forEach((t, k) => {
          const side = (Math.floor(k / L.tps) + rot) % L.sides;
          count[t * L.sides + side]! += by;
        });
      };
      const before = costOf();
      let bestRot = 0;
      let bestCost = before;
      for (let rot = 1; rot < L.sides; rot += 1) {
        apply(-1, 0);
        apply(1, rot);
        const c = costOf();
        apply(-1, rot);
        apply(1, 0);
        if (c < bestCost) {
          bestCost = c;
          bestRot = rot;
        }
      }
      if (bestRot !== 0) {
        apply(-1, 0);
        apply(1, bestRot);
        teamsIn.forEach((t, k) => {
          const side = (Math.floor(k / L.tps) + bestRot) % L.sides;
          slots[base + side * L.tps + (k % L.tps)] = t;
        });
        improved = true;
      }
    }
    if (!improved) break;
  }
  return slots;
}

function inMatch(slots: Int32Array, perMatch: number, m: number, team: number): boolean {
  const base = m * perMatch;
  for (let k = 0; k < perMatch; k += 1) if (slots[base + k] === team) return true;
  return false;
}

/** Deals appearances match by match: most matches left first, then longest since last played, ties at random. */
function* deal(n: number, perMatch: number, matchCount: number, remaining: Int32Array, rand: () => number, rested?: Uint8Array): Generator<void, Int32Array> {
  const slots = new Int32Array(matchCount * perMatch);
  const last = new Int32Array(n).fill(-1_000_000);
  const jitter = new Float64Array(n);
  for (let m = 0; m < matchCount; m += 1) {
    for (let t = 0; t < n; t += 1) jitter[t] = rand();
    // After a break everyone is rested, so the order starts fresh and teams mix.
    if (rested?.[m]) last.fill(-1_000_000);
    const pool: number[] = [];
    for (let t = 0; t < n; t += 1) if (remaining[t]! > 0) pool.push(t);
    pool.sort((a, b) => remaining[b]! - remaining[a]! || last[a]! - last[b]! || jitter[a]! - jitter[b]!);
    const picked = pool.slice(0, perMatch);
    if (picked.length < perMatch) throw new Error('deal ran out of teams');
    const order = shuffled(picked, rand);
    order.forEach((t, k) => {
      slots[m * perMatch + k] = t;
      remaining[t]! -= 1;
      last[t] = m;
    });
    yield;
  }
  return slots;
}

/**
 * Splits each match into two sides so that every team plays the sides within
 * one match of each other. Each team's matches are taken in pairs, one on each
 * side; so are the slots that face each other in a match. Those pairs only
 * form even loops, so the two sides can always be handed out in turn.
 */
function evenSides(L: Layout, slots: Int32Array): Int32Array {
  const teamPair = new Int32Array(slots.length).fill(-1);
  const open = new Int32Array(L.n).fill(-1);
  slots.forEach((t, k) => {
    if (open[t] === -1) open[t] = k;
    else {
      teamPair[k] = open[t]!;
      teamPair[open[t]!] = k;
      open[t] = -1;
    }
  });
  const facing = (k: number) => (k % L.perMatch < L.tps ? k + L.tps : k - L.tps);
  const side = new Int8Array(slots.length).fill(-1);
  const walk = (from: number) => {
    // Give this slot side 0 and the one facing it side 1, then go on to that team's paired match.
    for (let k = from; k !== -1 && side[k] === -1; k = teamPair[facing(k)]!) {
      side[k] = 0;
      side[facing(k)] = 1;
    }
  };
  for (let k = 0; k < slots.length; k += 1) if (teamPair[k] === -1 && side[k] === -1) walk(k);
  for (let k = 0; k < slots.length; k += 1) if (side[k] === -1) walk(k);
  const out = new Int32Array(slots.length);
  for (let m = 0; m < L.matchCount; m += 1) {
    const next = [m * L.perMatch, m * L.perMatch + L.tps];
    for (let k = m * L.perMatch; k < (m + 1) * L.perMatch; k += 1) out[next[side[k]!]!++] = slots[k]!;
  }
  return out;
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

  // Who plays an extra (surrogate) match.
  const surrogateTeams = new Set(shuffled([...Array(n).keys()], rand).slice(0, extra));
  const remaining = new Int32Array(n).fill(req.matchesPerTeam);
  for (const t of surrogateTeams) remaining[t]! += 1;

  // The widest gap a team can have and still fit, so a small event is not asked for the impossible.
  const reachableGap = Math.max(0, Math.floor(n / perMatch) - 1);
  const minGap = Math.min(req.minGapMatches, reachableGap);
  const nextOk = timing?.nextOk ?? Int32Array.from({ length: matchCount }, (_, m) => m + minGap + 1);
  const L: Layout = { n, perMatch, tps, sides, matchCount, nextOk, strict: timing !== undefined, ...repeatGoals(n, req.matchesPerTeam, shape) };
  const dealt = yield* deal(n, perMatch, matchCount, remaining, rand, timing?.rested);
  const search = new Search(L, timing && sides === 2 ? evenSides(L, dealt) : dealt);
  let best = search.slots.slice();
  let bestCost = search.cost;

  const iterations = options.iterations ?? Math.min(3_000_000, 50_000 + matchCount * perMatch * 6_000);
  for (let it = 0; it < iterations && bestCost > 0; it += 1) {
    if (it % STEPS_PER_SLICE === STEPS_PER_SLICE - 1) yield;
    const temp = 40 * (1 - it / iterations) ** 2 + 0.2;
    if (sides > 1 && rand() < 0.1) {
      const m = randomInt(rand, matchCount);
      const r = 1 + randomInt(rand, sides - 1);
      const delta = search.rotate(m, r);
      if (delta <= 0 || rand() < Math.exp(-delta / temp)) {
        if (search.cost < bestCost) {
          bestCost = search.cost;
          best = search.slots.slice();
        }
      } else search.rotate(m, sides - r);
      continue;
    }
    const i = randomInt(rand, search.slots.length);
    let j: number;
    if (rand() < 0.2 && sides > 1) {
      const base = Math.floor(i / perMatch) * perMatch;
      j = base + randomInt(rand, perMatch);
      if (Math.floor((j - base) / tps) === Math.floor((i - base) / tps)) continue;
    } else {
      j = randomInt(rand, search.slots.length);
      const mi = Math.floor(i / perMatch);
      const mj = Math.floor(j / perMatch);
      if (mi === mj) continue;
      if (inMatch(search.slots, perMatch, mj, search.slots[i]!) || inMatch(search.slots, perMatch, mi, search.slots[j]!)) continue;
    }
    const delta = search.swap(i, j);
    if (delta <= 0 || rand() < Math.exp(-delta / temp)) {
      if (search.cost < bestCost) {
        bestCost = search.cost;
        best = search.slots.slice();
      }
    } else {
      search.swap(i, j);
    }
  }
  // A strict search already keeps sides even; turning whole matches around could undo that.
  const slots = L.strict && sides === 2 ? best : balanceSides(L, best);

  // Which appearance is each surrogate team's surrogate match.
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

/** The most often two teams should partner or meet, given the team count. */
function repeatGoals(n: number, matchesPerTeam: number, shape: ScheduleShape): { partnerGoal: number; oppGoal: number } {
  const others = Math.max(1, n - 1);
  const partnerSlots = (shape.teamsPerSide - 1) * matchesPerTeam;
  const oppSlots = shape.teamsPerSide * (shape.sideIds.length - 1) * matchesPerTeam;
  return { partnerGoal: Math.max(1, Math.ceil(partnerSlots / others)), oppGoal: Math.max(1, Math.ceil(oppSlots / others)) + 1 };
}

function list(items: string[], max = 4): string {
  const shown = items.slice(0, max);
  const more = items.length - shown.length;
  const body = shown.length <= 2 ? shown.join(' and ') : `${shown.slice(0, -1).join(', ')}, and ${shown[shown.length - 1]}`;
  return more > 0 ? `${shown.join(', ')}, and ${more} more` : body;
}

/** Turnaround in real time, for a fitted draft: a break or a night counts as rest, and fields run at once. */
function restCheck(matches: ScheduledMatch[], appearances: Map<string, number[]>, fit: ScheduleFitRules): QualityCheck {
  const starts = matches.map((m) => Date.parse(m.scheduledStart));
  let least = Number.POSITIVE_INFINITY;
  let where = '';
  for (const [team, at] of appearances) {
    for (let i = 1; i < at.length; i += 1) {
      const between = starts[at[i]!]! - starts[at[i - 1]!]!;
      if (between >= least) continue;
      least = between;
      where = `team ${team} between ${matches[at[i - 1]!]!.matchKey} and ${matches[at[i]!]!.matchKey}`;
    }
  }
  if (least === Number.POSITIVE_INFINITY) return { rule: 'minTurnaround', passed: true, says: 'No team plays twice, so every team is rested.' };
  const restMin = (ms: number) => Math.floor((ms / 1000 - fit.matchSec) / 6 + 0.001) / 10;
  // Starts are written in whole milliseconds, so allow for the rounding.
  const passed = least >= fit.restSec * 1000 - 1;
  return {
    rule: 'minTurnaround',
    passed,
    worst: restMin(least),
    says: passed
      ? `Every team has at least ${restMin(least)} minutes from the end of one match to the start of its next.`
      : `Only ${restMin(least)} minutes of rest for ${where}; the minimum is ${restMin(fit.restSec * 1000)}.`,
  };
}

/** The quality rules, each with a plain sentence, for any schedule (generated or imported). */
export function checkScheduleQuality(matches: ScheduledMatch[], req: Pick<ScheduleRequest, 'teams' | 'matchesPerTeam' | 'minGapMatches' | 'fit'>, shape: ScheduleShape): QualityCheck[] {
  const scored = new Map<string, number>(req.teams.map((t) => [t, 0]));
  const appearances = new Map<string, number[]>(req.teams.map((t) => [t, []]));
  const sideCounts = new Map<string, Map<string, number>>(req.teams.map((t) => [t, new Map(shape.sideIds.map((s) => [s, 0]))]));
  const partners = new Map<string, number>();
  const opponents = new Map<string, number>();
  const pairKey = (a: string, b: string) => (compareTeamNumbers(a, b) < 0 ? `${a}|${b}` : `${b}|${a}`);
  let surrogateCount = 0;
  const surrogateTeams: string[] = [];

  matches.forEach((match, m) => {
    for (const side of match.sides) {
      for (const team of side.teams) {
        appearances.get(team)?.push(m);
        const sc = sideCounts.get(team);
        if (sc) sc.set(side.id, (sc.get(side.id) ?? 0) + 1);
        if (side.surrogates?.includes(team)) {
          surrogateCount += 1;
          surrogateTeams.push(team);
        } else scored.set(team, (scored.get(team) ?? 0) + 1);
      }
      for (let a = 0; a < side.teams.length; a += 1) {
        for (let b = a + 1; b < side.teams.length; b += 1) {
          const k = pairKey(side.teams[a]!, side.teams[b]!);
          partners.set(k, (partners.get(k) ?? 0) + 1);
        }
      }
    }
    for (let s = 0; s < match.sides.length; s += 1) {
      for (let o = s + 1; o < match.sides.length; o += 1) {
        for (const a of match.sides[s]!.teams) {
          for (const b of match.sides[o]!.teams) {
            const k = pairKey(a, b);
            opponents.set(k, (opponents.get(k) ?? 0) + 1);
          }
        }
      }
    }
  });

  // In a fitted draft the turnaround usually keeps the same teams together, and another seed seldom changes that.
  const tryNext = req.fit ? 'A shorter turnaround helps most. A different limit on matches per team or a new seed may help too.' : 'Generate again with a new seed.';
  const checks: QualityCheck[] = [];
  const n = req.teams.length;
  const M = req.matchesPerTeam;
  const { partnerGoal, oppGoal } = repeatGoals(n, M, shape);

  const off = [...scored.entries()].filter(([, c]) => c !== M).map(([t, c]) => `team ${t} (${c})`);
  checks.push({
    rule: 'equalMatches',
    passed: off.length === 0,
    says: off.length === 0 ? `Every team plays ${M} scored matches.` : `Not every team plays ${M} scored matches: ${list(off)}.`,
  });

  let worstGap = Number.MAX_SAFE_INTEGER;
  let worstAt = '';
  for (const [team, at] of appearances) {
    for (let i = 1; i < at.length; i += 1) {
      const gap = at[i]! - at[i - 1]! - 1;
      if (gap < worstGap) {
        worstGap = gap;
        worstAt = `team ${team} between ${matches[at[i - 1]!]!.matchKey} and ${matches[at[i]!]!.matchKey}`;
      }
    }
  }
  if (worstGap === Number.MAX_SAFE_INTEGER) worstGap = matches.length;
  const perMatch = shape.sideIds.length * shape.teamsPerSide;
  const reachable = Math.max(0, Math.floor(n / Math.max(1, perMatch)) - 1);
  const gapGoal = Math.min(req.minGapMatches, reachable);
  // The turnaround rule is met only at the gap asked for. When fewer teams than that allow, the best
  // that fits is still a failed check, so publishing needs the admin's explicit accept.
  if (req.fit) checks.push(restCheck(matches, appearances, req.fit));
  else checks.push({
    rule: 'minTurnaround',
    passed: worstGap >= req.minGapMatches,
    worst: worstGap,
    says:
      worstGap >= req.minGapMatches
        ? `Every team has at least ${worstGap} ${worstGap === 1 ? 'match' : 'matches'} between its own matches.`
        : worstGap >= gapGoal
          ? `Every team has at least ${worstGap} ${worstGap === 1 ? 'match' : 'matches'} between its own matches. With ${n} teams, ${gapGoal} is the most that fits, not the ${req.minGapMatches} the turnaround rule needs. Lengthen the cycle time or use one field, or accept this check when publishing.`
          : `Only ${worstGap} ${worstGap === 1 ? 'match' : 'matches'} for ${worstAt}; the minimum is ${req.minGapMatches}.`,
  });

  if (shape.teamsPerSide > 1) {
    const maxPartner = Math.max(0, ...partners.values());
    checks.push({
      rule: 'partnerRepeats',
      passed: maxPartner <= partnerGoal,
      worst: maxPartner,
      says:
        maxPartner <= 1
          ? 'No team has the same partner twice.'
          : maxPartner <= partnerGoal
            ? `Two teams partner at most ${maxPartner} times, which is as even as ${n} teams allow.`
            : `Two teams partner ${maxPartner} times; with ${n} teams, ${partnerGoal} should be enough. ${tryNext}`,
    });
  } else {
    checks.push({ rule: 'partnerRepeats', passed: true, worst: 0, says: 'Each table has one team, so there are no partners to repeat.' });
  }

  const maxOpp = Math.max(0, ...opponents.values());
  checks.push({
    rule: 'opponentRepeats',
    passed: maxOpp <= oppGoal,
    worst: maxOpp,
    says:
      maxOpp <= 1
        ? 'No team meets the same opponent twice.'
        : maxOpp <= oppGoal
          ? `Two teams meet at most ${maxOpp} times, which is as even as ${n} teams allow.`
          : `Two teams meet ${maxOpp} times; with ${n} teams, ${oppGoal} should be enough. ${tryNext}`,
  });

  // Balanced: every side count is within one match of an even split (7 and 5 of 12 is; 8 and 4 is not).
  let worstSpread = 0;
  const lopsided: string[] = [];
  for (const [team, counts] of sideCounts) {
    const values = [...counts.values()];
    const total = values.reduce((a, b) => a + b, 0);
    const even = total / Math.max(1, values.length);
    const off = Math.max(...values.map((v) => Math.abs(v - even)));
    const spread = Math.max(...values) - Math.min(...values);
    if (spread > worstSpread) worstSpread = spread;
    if (off > 1) lopsided.push(`team ${team}`);
  }
  const sideWords = list(shape.sideIds);
  checks.push({
    rule: 'sideBalance',
    passed: lopsided.length === 0,
    worst: worstSpread,
    says:
      lopsided.length === 0
        ? `Every team plays ${sideWords} within one match of an even split.`
        : `Some teams play one side more than an even split allows: ${list(lopsided)}.`,
  });

  checks.push({
    rule: 'surrogates',
    passed: surrogateCount < Math.max(1, perMatch),
    worst: surrogateCount,
    says:
      surrogateCount === 0
        ? 'No surrogate matches are needed.'
        : `${surrogateCount} ${surrogateCount === 1 ? 'team plays' : 'teams play'} one extra match as a surrogate (${list(surrogateTeams.sort(compareTeamNumbers).map((t) => `team ${t}`))}). A surrogate match does not count toward that team's ranking.`,
  });
  return checks;
}
