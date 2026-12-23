import type { ScheduledMatch } from '../match.js';
import type { QualityCheck, ScheduleFitRules, ScheduleRequest } from '../schedule.js';
import type { ScheduleShape } from './schedule-gen.js';
import { repeatGoals } from './schedule-search.js';
import { compareTeamNumbers } from './teams.js';

type Request = Pick<ScheduleRequest, 'teams' | 'matchesPerTeam' | 'minGapMatches' | 'fit'>;

interface Tally {
  /** Matches that count, by team. */
  scored: Map<string, number>;
  /** Match indexes each team plays, in order. */
  appearances: Map<string, number[]>;
  sideCounts: Map<string, Map<string, number>>;
  /** Times each pair played together, and against each other, by pairKey. */
  partners: Map<string, number>;
  opponents: Map<string, number>;
  surrogateTeams: string[];
}

const pairKey = (a: string, b: string) => (compareTeamNumbers(a, b) < 0 ? `${a}|${b}` : `${b}|${a}`);
const bump = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
const perMatchOf = (shape: ScheduleShape) => shape.sideIds.length * shape.teamsPerSide;
// In a fitted draft the turnaround usually keeps the same teams together, and another seed seldom changes that.
const tryNext = (req: Request) => (req.fit ? 'A shorter team rest helps most. A different limit on matches per team or a new seed may help too.' : 'Generate again with a new seed.');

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
export function checkScheduleQuality(matches: ScheduledMatch[], req: Request, shape: ScheduleShape): QualityCheck[] {
  const t = tally(matches, req, shape);
  return [
    equalMatches(t, req),
    minTurnaround(t, matches, req, shape),
    partnerRepeats(t, req, shape),
    opponentRepeats(t, req, shape),
    sideBalance(t, shape),
    surrogates(t, shape),
  ];
}

function tally(matches: ScheduledMatch[], req: Request, shape: ScheduleShape): Tally {
  const scored = new Map<string, number>(req.teams.map((t) => [t, 0]));
  const appearances = new Map<string, number[]>(req.teams.map((t) => [t, []]));
  const sideCounts = new Map<string, Map<string, number>>(req.teams.map((t) => [t, new Map(shape.sideIds.map((s) => [s, 0]))]));
  const partners = new Map<string, number>();
  const opponents = new Map<string, number>();
  const surrogateTeams: string[] = [];

  matches.forEach((match, m) => {
    for (const side of match.sides) {
      for (const team of side.teams) {
        appearances.get(team)?.push(m);
        const counts = sideCounts.get(team);
        if (counts) bump(counts, side.id);
        if (side.surrogates?.includes(team)) surrogateTeams.push(team);
        else bump(scored, team);
      }
      for (let a = 0; a < side.teams.length; a += 1) {
        for (let b = a + 1; b < side.teams.length; b += 1) {
          bump(partners, pairKey(side.teams[a]!, side.teams[b]!));
        }
      }
    }
    for (let s = 0; s < match.sides.length; s += 1) {
      for (let o = s + 1; o < match.sides.length; o += 1) {
        for (const a of match.sides[s]!.teams) {
          for (const b of match.sides[o]!.teams) bump(opponents, pairKey(a, b));
        }
      }
    }
  });
  return { scored, appearances, sideCounts, partners, opponents, surrogateTeams };
}

function equalMatches(t: Tally, req: Request): QualityCheck {
  const off = [...t.scored.entries()].filter(([, c]) => c !== req.matchesPerTeam).map(([team, c]) => `team ${team} (${c})`);
  return {
    rule: 'equalMatches',
    passed: off.length === 0,
    says: off.length === 0 ? `Every team plays ${req.matchesPerTeam} scored matches.` : `Not every team plays ${req.matchesPerTeam} scored matches: ${list(off)}.`,
  };
}

function minTurnaround(t: Tally, matches: ScheduledMatch[], req: Request, shape: ScheduleShape): QualityCheck {
  if (req.fit) return restCheck(matches, t.appearances, req.fit);
  let worstGap = Number.MAX_SAFE_INTEGER;
  let worstAt = '';
  for (const [team, at] of t.appearances) {
    for (let i = 1; i < at.length; i += 1) {
      const gap = at[i]! - at[i - 1]! - 1;
      if (gap < worstGap) {
        worstGap = gap;
        worstAt = `team ${team} between ${matches[at[i - 1]!]!.matchKey} and ${matches[at[i]!]!.matchKey}`;
      }
    }
  }
  if (worstGap === Number.MAX_SAFE_INTEGER) worstGap = matches.length;
  const n = req.teams.length;
  const reachable = Math.max(0, Math.floor(n / Math.max(1, perMatchOf(shape))) - 1);
  const gapGoal = Math.min(req.minGapMatches, reachable);
  const gapWords = `${worstGap} ${worstGap === 1 ? 'match' : 'matches'}`;
  // The turnaround rule is met only at the gap asked for. When fewer teams than that allow, the best
  // that fits is still a failed check, so publishing needs the admin's explicit accept.
  return {
    rule: 'minTurnaround',
    passed: worstGap >= req.minGapMatches,
    worst: worstGap,
    says:
      worstGap >= req.minGapMatches
        ? `Every team has at least ${gapWords} between its own matches.`
        : worstGap >= gapGoal
          ? `Every team has at least ${gapWords} between its own matches. With ${n} teams, ${gapGoal} is the most that fits, not the ${req.minGapMatches} that team rest needs. Set more Minutes between starts on one field, use one field, or accept this check when publishing.`
          : `Only ${gapWords} for ${worstAt}; the minimum is ${req.minGapMatches}.`,
  };
}

function partnerRepeats(t: Tally, req: Request, shape: ScheduleShape): QualityCheck {
  if (shape.teamsPerSide <= 1) return { rule: 'partnerRepeats', passed: true, worst: 0, says: 'Each table has one team, so there are no partners to repeat.' };
  const maxPartner = Math.max(0, ...t.partners.values());
  const n = req.teams.length;
  const { partnerGoal } = repeatGoals(n, req.matchesPerTeam, shape);
  return {
    rule: 'partnerRepeats',
    passed: maxPartner <= partnerGoal,
    worst: maxPartner,
    says:
      maxPartner <= 1
        ? 'No team has the same partner twice.'
        : maxPartner <= partnerGoal
          ? `Two teams partner at most ${maxPartner} times, which is as even as ${n} teams allow.`
          : `Two teams partner ${maxPartner} times; with ${n} teams, ${partnerGoal} should be enough. ${tryNext(req)}`,
  };
}

function opponentRepeats(t: Tally, req: Request, shape: ScheduleShape): QualityCheck {
  const maxOpp = Math.max(0, ...t.opponents.values());
  const n = req.teams.length;
  const { oppGoal } = repeatGoals(n, req.matchesPerTeam, shape);
  return {
    rule: 'opponentRepeats',
    passed: maxOpp <= oppGoal,
    worst: maxOpp,
    says:
      maxOpp <= 1
        ? 'No team meets the same opponent twice.'
        : maxOpp <= oppGoal
          ? `Two teams meet at most ${maxOpp} times, which is as even as ${n} teams allow.`
          : `Two teams meet ${maxOpp} times; with ${n} teams, ${oppGoal} should be enough. ${tryNext(req)}`,
  };
}

/** Balanced: every side count is within one match of an even split (7 and 5 of 12 is; 8 and 4 is not). */
function sideBalance(t: Tally, shape: ScheduleShape): QualityCheck {
  let worstSpread = 0;
  const lopsided: string[] = [];
  for (const [team, counts] of t.sideCounts) {
    const values = [...counts.values()];
    const total = values.reduce((a, b) => a + b, 0);
    const even = total / Math.max(1, values.length);
    const off = Math.max(...values.map((v) => Math.abs(v - even)));
    const spread = Math.max(...values) - Math.min(...values);
    if (spread > worstSpread) worstSpread = spread;
    if (off > 1) lopsided.push(`team ${team}`);
  }
  const sideWords = list(shape.sideIds);
  return {
    rule: 'sideBalance',
    passed: lopsided.length === 0,
    worst: worstSpread,
    says:
      lopsided.length === 0
        ? `Every team plays ${sideWords} within one match of an even split.`
        : `Some teams play one side more than an even split allows: ${list(lopsided)}.`,
  };
}

function surrogates({ surrogateTeams }: Tally, shape: ScheduleShape): QualityCheck {
  const count = surrogateTeams.length;
  return {
    rule: 'surrogates',
    passed: count < Math.max(1, perMatchOf(shape)),
    worst: count,
    says:
      count === 0
        ? 'No surrogate matches are needed.'
        : `${count} ${count === 1 ? 'team plays' : 'teams play'} one extra match as a surrogate (${list(surrogateTeams.sort(compareTeamNumbers).map((team) => `team ${team}`))}). A surrogate match does not count toward that team's ranking.`,
  };
}
