/**
 * The seeded local search behind the schedule generator: it swaps teams
 * between and within matches to keep the minimum gap, spread partners and
 * opponents evenly, and balance sides. Every random draw happens in a fixed
 * order, because the same seed must always give the same schedule.
 */

import { randomInt, shuffled } from './random.js';
import type { ScheduleShape } from './schedule-gen.js';

export interface Layout {
  /** Team count. */
  n: number;
  perMatch: number;
  /** Teams per side. */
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
  /** In a strict search: never leave a team two matches apart on its sides. */
  evenSides?: true;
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

/** The most often two teams should partner or meet, given the team count. */
export function repeatGoals(n: number, matchesPerTeam: number, shape: ScheduleShape): { partnerGoal: number; oppGoal: number } {
  const others = Math.max(1, n - 1);
  const partnerSlots = (shape.teamsPerSide - 1) * matchesPerTeam;
  const oppSlots = shape.teamsPerSide * (shape.sideIds.length - 1) * matchesPerTeam;
  return { partnerGoal: Math.max(1, Math.ceil(partnerSlots / others)), oppGoal: Math.max(1, Math.ceil(oppSlots / others)) + 1 };
}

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
    return over > 1 || L.evenSides ? over * STRICT_WEIGHT : STRICT_SIDE_WEIGHT;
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

/** Swaps teams for so many steps, and returns the best it saw. `heat`: how freely it makes things worse on the way at first. */
function* improve(search: Search, steps: number, rand: () => number, heat = 40): Generator<void, Int32Array> {
  const { perMatch, tps, sides, matchCount } = search.L;
  let best = search.slots.slice();
  let bestCost = search.cost;
  const keepBest = () => {
    if (search.cost >= bestCost) return;
    bestCost = search.cost;
    best = search.slots.slice();
  };
  for (let it = 0; it < steps && bestCost > 0; it += 1) {
    if (it % STEPS_PER_SLICE === STEPS_PER_SLICE - 1) yield;
    const temp = heat * (1 - it / steps) ** 2 + 0.2;
    if (sides > 1 && rand() < 0.1) {
      const m = randomInt(rand, matchCount);
      const r = 1 + randomInt(rand, sides - 1);
      const delta = search.rotate(m, r);
      if (delta <= 0 || rand() < Math.exp(-delta / temp)) {
        keepBest();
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
      keepBest();
    } else {
      search.swap(i, j);
    }
  }
  return best;
}

/** Whether a team plays one side at least two times more than the other. */
function lopsided(L: Layout, slots: Int32Array): boolean {
  const more = new Int32Array(L.n);
  slots.forEach((t, k) => (more[t]! += k % L.perMatch < L.tps ? 1 : -1));
  return more.some((x) => Math.abs(x) > 1);
}

/** Pairs of teams that partner or meet more often than the quality check allows. */
function tooOften(search: Search): number {
  const { partnerGoal, oppGoal } = search.L;
  return search.partner.filter((c) => c > partnerGoal).length + search.opp.filter((c) => c > oppGoal).length;
}

/** More steps than this to even the sides improve little. */
const EVEN_STEPS = 400_000;
const EVEN_TRIES = 3;

/** Deals `remaining` appearances, searches, and returns a team index for every slot. Uses up `remaining`. */
export function* searchSlots(L: Layout, remaining: Int32Array, rand: () => number, iterations?: number, rested?: Uint8Array): Generator<void, Int32Array> {
  const { n, perMatch, sides, matchCount } = L;
  const dealt = yield* deal(n, perMatch, matchCount, remaining, rand, rested);
  const search = new Search(L, L.strict && sides === 2 ? evenSides(L, dealt) : dealt);
  const steps = iterations ?? Math.min(3_000_000, 50_000 + matchCount * perMatch * 6_000);
  const best = yield* improve(search, steps, rand);
  // A strict search already keeps sides even; turning whole matches around could undo that.
  if (L.strict && sides === 2) return best;
  const turned = balanceSides(L, best);
  if (sides !== 2 || !lopsided(L, turned)) return turned;
  // Turning whole matches was not enough. Even sides are always possible, so the search goes on from there and keeps them.
  const even: Layout = { ...L, strict: true, evenSides: true };
  const had = tooOften(new Search(even, turned.slice()));
  let least = had === 0 ? turned : null;
  let fewest = had === 0 ? 0 : Infinity;
  for (let tries = 0; tries < EVEN_TRIES; tries += 1) {
    const next = yield* improve(new Search(even, evenSides(even, turned)), Math.min(steps, EVEN_STEPS), rand, 2);
    const has = tooOften(new Search(even, next.slice()));
    if (has <= had) return next;
    if (has < fewest) [least, fewest] = [next, has];
  }
  // A draft that passed every check keeps its sides rather than fail one.
  return least ?? turned;
}
