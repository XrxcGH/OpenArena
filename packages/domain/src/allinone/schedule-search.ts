/**
 * The seeded local search behind the schedule generator: it swaps teams
 * between and within matches to keep the minimum gap, spread partners and
 * opponents evenly, and balance sides. Every random draw happens in a fixed
 * order, because the same seed must always give the same schedule.
 */

import { randomInt, shuffled } from './random.js';

export interface Layout {
  /** Team count. */
  n: number;
  perMatch: number;
  /** Teams per side. */
  tps: number;
  sides: number;
  matchCount: number;
  minGap: number;
}

const PARTNER_WEIGHT = 120;
const OPPONENT_WEIGHT = 10;
const SIDE_WEIGHT = 40;
const GAP_WEIGHT = 1000;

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
    const w = same ? PARTNER_WEIGHT : OPPONENT_WEIGHT;
    const before = pairPenalty(arr[key]!, w);
    arr[key]! += by;
    return pairPenalty(arr[key]!, w) - before;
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
    return max - min > 1 ? (max - min - 1) * (max - min - 1) * SIDE_WEIGHT : 0;
  }

  gapCost(t: number): number {
    const at = this.at[t]!;
    let cost = 0;
    for (let i = 1; i < at.length; i += 1) {
      const gap = at[i]! - at[i - 1]! - 1;
      if (gap < this.L.minGap) cost += (this.L.minGap - gap) * GAP_WEIGHT;
    }
    return cost;
  }

  fullCost(): number {
    const L = this.L;
    let cost = 0;
    for (let i = 0; i < this.partner.length; i += 1) cost += pairPenalty(this.partner[i]!, PARTNER_WEIGHT) + pairPenalty(this.opp[i]!, OPPONENT_WEIGHT);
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
function deal(n: number, perMatch: number, matchCount: number, remaining: Int32Array, rand: () => number): Int32Array {
  const slots = new Int32Array(matchCount * perMatch);
  const last = new Int32Array(n).fill(-1_000_000);
  const jitter = new Float64Array(n);
  for (let m = 0; m < matchCount; m += 1) {
    for (let t = 0; t < n; t += 1) jitter[t] = rand();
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
  }
  return slots;
}

/** Deals `remaining` appearances, searches, and returns a team index for every slot. Uses up `remaining`. */
export function searchSlots(L: Layout, remaining: Int32Array, rand: () => number, iterations?: number): Int32Array {
  const { n, perMatch, tps, sides, matchCount } = L;
  const search = new Search(L, deal(n, perMatch, matchCount, remaining, rand));
  let best = search.slots.slice();
  let bestCost = search.cost;
  const keepBest = () => {
    if (search.cost >= bestCost) return;
    bestCost = search.cost;
    best = search.slots.slice();
  };

  const steps = iterations ?? Math.min(3_000_000, 50_000 + matchCount * perMatch * 6_000);
  for (let it = 0; it < steps && bestCost > 0; it += 1) {
    const temp = 40 * (1 - it / steps) ** 2 + 0.2;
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
  return balanceSides(L, best);
}
