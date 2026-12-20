/**
 * Demo mode from a program profile and a season pack: fictional teams from
 * the profile's fixture range, the pack's periods, and seeded breakdowns
 * scored by the one evaluator. Nothing here knows a game; every value comes
 * from the profile and the pack.
 */

import type { DemoCommitted, DemoCorrection, DemoMatch, DemoMatchScore, DemoOptions, DemoScenario, MatchResultFlag, RankingsUpdated } from '@openarena/event-log';
import { matchLengthSec, type ProgramProfile, type ScoringField, type SeasonPack } from '@openarena/schemas';
import { emptyBreakdown, type EntryValue, type MatchBreakdown } from './scoring.js';
import type { MatchResult } from './results.js';
import { buildCommit, FIELD_STATION_SIDE, flattenBreakdown, type CommitPack } from './allinone/review.js';
import { computeStandings } from './allinone/rankings.js';

export interface DemoScenarioOptions {
  eventKey: string;
  matchCount: number;
  teamCount: number;
  seed: number;
  /** First match start, ms since the epoch. */
  startMs: number;
  offsetMinutes: number;
  writerVersion: string;
  fieldId?: string;
  /** Tables in play at once, for table play. */
  tables?: number;
  /** Demo pacing when the program has no season pack yet. Ignored when a pack is given. */
  matchSeconds?: number;
}

/** A demo scenario for a program, from its profile and (when it has one) its season pack. */
export function demoScenarioFor(profile: ProgramProfile, pack: SeasonPack | null, options: DemoScenarioOptions): DemoScenario {
  if (pack && pack.programId !== profile.programId) throw new Error(`The pack is for "${pack.programId}", not "${profile.programId}".`);
  const range = profile.fixtureTeamRange;
  if (options.teamCount > range.max - range.min + 1) {
    throw new Error(`${profile.displayName} has ${range.max - range.min + 1} fixture team numbers, fewer than ${options.teamCount}.`);
  }
  const teams = Array.from({ length: options.teamCount }, (_, i) => String(range.min + i));
  const alliance = profile.shape.kind === 'alliance' ? profile.shape : null;
  const sides = alliance ? alliance.sides.map((s) => s.id) : Array.from({ length: options.tables ?? 4 }, (_, i) => `table${i + 1}`);
  const matchSeconds = pack ? matchLengthSec(pack) : options.matchSeconds;
  if (matchSeconds === undefined) throw new Error('With no season pack, say how long a demo match runs (matchSeconds).');
  const reset = pack ? pack.fieldResetSec : 120;
  return {
    program: profile.programId,
    eventKey: options.eventKey,
    sides,
    teamsPerSide: alliance ? alliance.teamsPerSide : 1,
    headToHead: alliance !== null,
    teams,
    matchCount: options.matchCount,
    fieldId: options.fieldId ?? '1',
    periods: pack ? pack.periods.map((p) => ({ id: p.id, startSec: p.startSec })) : [],
    matchSeconds,
    cycleSec: matchSeconds + Math.max(reset, 90),
    startMs: options.startMs,
    offsetMinutes: options.offsetMinutes,
    seed: options.seed,
    packId: pack ? pack.packId : null,
    writerVersion: options.writerVersion,
  };
}

function randomValue(field: ScoringField, random: () => number): EntryValue {
  if (field.kind === 'boolean') return random() < 0.5;
  if (field.kind === 'choice') {
    const choices = field.choices ?? [];
    return choices[Math.floor(random() * choices.length)] ?? 'none';
  }
  const min = field.min ?? 0;
  // Head referee entries (fouls) are rare and small; scorer counts are modest.
  if (field.entry === 'headReferee') return random() < 0.6 ? min : min + Math.floor(random() * 3);
  const max = Math.min(field.max ?? min + 10, min + 10);
  return min + Math.floor(random() * (max - min + 1));
}

/** A seeded breakdown that passes the pack's own checks. */
export function randomBreakdown(pack: SeasonPack, sides: DemoMatch['sides'], random: () => number): MatchBreakdown {
  const b = emptyBreakdown(pack, sides);
  for (const f of pack.scoringSchema.fields) {
    if (f.scope === 'field') b.field[f.id] = (b.field[f.id] ?? []).map(() => randomValue(f, random));
    else
      for (const side of Object.values(b.sides)) {
        if (f.scope === 'side') side.values[f.id] = randomValue(f, random);
        else for (const robot of side.robots) robot.values[f.id] = randomValue(f, random);
      }
  }
  return b;
}

/** Scores a breakdown into what the demo writer commits, in the shapes the scorer tablets and the head referee write. */
export function scoreBreakdown(pack: SeasonPack, sides: DemoMatch['sides'], breakdown: MatchBreakdown, tier = 'standard'): DemoMatchScore {
  const sideIds = sides.map((s) => s.id);
  const headReferee = new Set(pack.scoringSchema.fields.filter((f) => f.entry === 'headReferee').map((f) => f.id));
  const flat = flattenBreakdown(breakdown);
  const stationFlat = (keep: (path: string) => boolean) =>
    Object.fromEntries(Object.entries(flat).filter(([path]) => keep(path) && !headReferee.has(path.split('.').pop()!)));
  const entries: DemoMatchScore['entries'] = sideIds.map((id) => ({
    side: id,
    pack: { flat: stationFlat((path) => path.startsWith(`s.${id}.`) || path.startsWith(`r.${id}.`)) },
  }));
  if (Object.keys(breakdown.field).length > 0) entries.push({ side: FIELD_STATION_SIDE, pack: { flat: stationFlat((path) => path.startsWith('f.')) } });
  const fouls: NonNullable<DemoMatchScore['fouls']> = [];
  for (const f of pack.scoringSchema.fields) {
    if (!headReferee.has(f.id) || f.scope !== 'side') continue;
    for (const id of sideIds) {
      const count = breakdown.sides[id]?.values[f.id];
      if (typeof count === 'number' && count > 0) fouls.push({ side: id, foul: f.id, count });
    }
  }
  const commit = buildCommit(pack, sides, breakdown, { tier, headToHead: sideIds.length > 1 });
  return {
    sides: commit.sides.map((s) => ({ id: s.id, score: s.score })),
    ...(commit.result ? { result: commit.result } : {}),
    entries,
    fouls,
    pack: commit.pack,
  };
}

/** A committed demo payload as the reducer reads it, for standings. */
function demoResult(c: DemoCommitted): MatchResult {
  const data = c.payload as { matchKey: string; official: boolean; sides: Array<{ id: string; teams: string[]; score: number }>; result?: MatchResultFlag; pack?: Partial<CommitPack> };
  const p = data.pack ?? {};
  return {
    matchKey: data.matchKey,
    eventId: c.eventId,
    official: data.official,
    source: 'openarena',
    sides: data.sides.map((s) => ({
      id: s.id,
      teams: s.teams,
      score: s.score,
      disqualified: [...(p.dq?.[s.id] ?? [])],
      surrogates: [...(p.surrogates?.[s.id] ?? [])],
      rankingPoints: { ...(p.rp?.[s.id] ?? {}) },
      aggregates: { ...(p.aggregates?.[s.id] ?? {}) },
    })),
    ...(data.result ? { result: data.result } : {}),
    breakdown: p.breakdown ?? { sides: {}, field: {} },
    committedAt: '',
  };
}

/** Standings for `rankings.updated`, written as the core writes them after a commit or correction. */
export function demoRankings(pack: SeasonPack, eventKey: string, teams: readonly string[], committed: DemoCommitted[]): RankingsUpdated {
  const results = committed.map(demoResult);
  const last = committed.length > 0 ? committed.reduce((a, b) => (b.match.number > a.match.number ? b : a)).match.matchKey : null;
  const st = computeStandings(pack, results, teams, { seed: eventKey, asOfMatch: last, official: true });
  return {
    asOfMatch: st.asOfMatch,
    official: true,
    rows: st.rows.map((r) => ({
      team: r.team,
      rank: r.rank,
      record: { wins: r.wins, losses: r.losses, ties: r.ties },
      pack: { rankingScore: r.rankingScore, matchesCounted: r.matchesCounted, tiebreakers: r.tiebreakers },
    })),
  };
}

/** Demo scoring options for a pack: seeded breakdowns, and a correction that adds one missed scorer count. */
export function packDemoOptions(pack: SeasonPack, scenario?: Pick<DemoScenario, 'eventKey' | 'teams'>): Pick<DemoOptions, 'scoreMatch' | 'correct' | 'rank'> {
  return {
    ...(scenario ? { rank: (committed: DemoCommitted[]) => demoRankings(pack, scenario.eventKey, scenario.teams, committed) } : {}),
    scoreMatch: (match, random) => scoreBreakdown(pack, match.sides, randomBreakdown(pack, match.sides, random)),
    correct: (match, score): DemoCorrection => {
      const before = (score.pack as { breakdown: MatchBreakdown }).breakdown;
      const breakdown = JSON.parse(JSON.stringify(before)) as MatchBreakdown;
      const sideId = match.sides[0]!.id;
      const side = breakdown.sides[sideId]!;
      const field = pack.scoringSchema.fields.find(
        (f) => f.scope === 'side' && f.kind === 'count' && f.entry !== 'headReferee' && f.points > 0 && Number(side.values[f.id] ?? 0) < (f.max ?? Infinity),
      );
      if (!field) throw new Error(`Pack "${pack.packId}" has no side count a demo correction can add to.`);
      side.values[field.id] = Number(side.values[field.id] ?? 0) + 1;
      return { score: scoreBreakdown(pack, match.sides, breakdown), reason: `Demo correction: one missed on review (${field.label}).` };
    },
  };
}
