// Made-up but likely scores. Every value comes from the seed, so the same seed
// plays the same event. The season pack says which values a match has; the table
// below only says how big they usually are. A value it does not know gets a
// small number, so a new season pack works without a change here.

import { allPaths, emptyBreakdown, flattenBreakdown, pathsForStation } from '@openarena/domain';
import { matchLengthSec } from '@openarena/schemas';

/** From a weak alliance to a strong one. */
const USUAL = {
  autoFuel: [4, 40],
  teleopFuel: [20, 190],
  towerLevel: [0, 3],
  autoTips: [0, 2],
  teleopTips: [0, 6],
  cellElements: [0, 14],
  gardenElements: [2, 24],
  flowerElements: [0, 9],
};
/** At most this many robots of one alliance may have a yes. */
const AT_MOST = { autoTower: 2 };

/** A seeded number source (mulberry32). */
export function seeded(seed) {
  let a = 0;
  for (const ch of String(seed)) a = (Math.imul(a, 31) + ch.charCodeAt(0)) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How strong each team is, from 0 to 1. It stays the same all day, so the rankings make sense. */
export function strengths(teams, seed) {
  const random = seeded(`${seed}:teams`);
  return Object.fromEntries(teams.map((t) => [t, 0.15 + random() * 0.85]));
}

/** When in the match a value can grow, in seconds. */
function windowOf(pack, period) {
  const end = matchLengthSec(pack);
  const p = pack.periods.find((x) => x.id === period);
  if (!p) return [1, end - 1];
  // TELEOP runs on through every later part of the match.
  const to = p.robotPhase === 'teleop' ? end : p.endSec;
  return [p.startSec + 1, to - 0.5];
}

const between = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/**
 * Everything that will happen in one match: for each value, when it changes and
 * to what. Fouls are apart, since the head referee enters them.
 */
export function planMatch(pack, sides, strength, seed) {
  const random = seeded(seed);
  const paths = allPaths(pack, sides);
  const length = matchLengthSec(pack);
  const changes = [];
  const fouls = [];
  const yes = {};
  const owners = {};
  const power = (info) => {
    const teams = info.team ? [info.team] : (sides.find((s) => s.id === info.side)?.teams ?? sides.flatMap((s) => s.teams));
    const own = teams.reduce((n, t) => n + (strength[t] ?? 0.5), 0) / Math.max(1, teams.length);
    return between(own * 0.85 + (random() - 0.5) * 0.4, 0, 1);
  };
  // A choice comes before the count that belongs to its owner.
  const order = [...paths].sort((a, b) => Number(b[1].field.kind === 'choice') - Number(a[1].field.kind === 'choice'));
  for (const [path, info] of order) {
    const f = info.field;
    const [from, to] = windowOf(pack, f.period);
    const when = () => from + random() * (to - from);
    if (f.entry === 'headReferee') {
      if (f.kind !== 'count') continue;
      const major = /major/i.test(f.id);
      const r = random();
      const n = major ? (r < 0.1 ? 1 : 0) : r < 0.08 ? 2 : r < 0.35 ? 1 : 0;
      for (let i = 0; i < n; i += 1) fouls.push({ path, at: 5 + random() * (length - 10) });
      continue;
    }
    if (f.kind === 'boolean') {
      const key = `${f.id}:${info.side}`;
      if ((yes[key] ?? 0) >= (AT_MOST[f.id] ?? Infinity) || random() > 0.25 + power(info) * 0.65) continue;
      yes[key] = (yes[key] ?? 0) + 1;
      changes.push({ path, at: to - random() * 2, value: true });
      continue;
    }
    const place = path.split('.').at(-1);
    if (f.kind === 'choice') {
      const real = (f.choices ?? []).filter((c) => c !== 'none');
      const value = random() < 0.3 && f.choices.includes('none') ? 'none' : real[Math.floor(random() * real.length)];
      owners[place] ??= value;
      // The second choice of one place never names somebody while the first says nobody.
      if (owners[place] !== 'none' && value !== 'none') changes.push({ path, at: when(), value });
      continue;
    }
    if (f.credit?.to === 'owner' && owners[place] === 'none') continue;
    const min = f.min ?? 0;
    const max = f.max ?? 999;
    const [lo, hi] = USUAL[f.id] ?? [0, 6];
    const final = between(Math.round(lo + (hi - lo) * power(info)), min, max);
    // Small counts go up one at a time, big ones in bursts.
    const bursts = Math.min(final - min, 22);
    const times = Array.from({ length: bursts }, when).sort((a, b) => a - b);
    let had = min;
    times.forEach((at, i) => {
      const value = i === bursts - 1 ? final : Math.min(final, Math.round(min + ((final - min) * (i + 1)) / bursts));
      if (value > had) changes.push({ path, at, value });
      had = value;
    });
  }
  changes.sort((a, b) => a.at - b.at);
  fouls.sort((a, b) => a.at - b.at);
  return { length, start: flattenBreakdown(emptyBreakdown(pack, sides)), changes, fouls };
}

/** What one scorer tablet shows at `sec` of the match. */
export function stationValues(pack, station, sides, plan, sec) {
  const mine = pathsForStation(pack, station, sides);
  const values = Object.fromEntries([...mine.keys()].map((p) => [p, plan.start[p]]));
  for (const c of plan.changes) if (c.at <= sec && mine.has(c.path)) values[c.path] = c.value;
  return values;
}
