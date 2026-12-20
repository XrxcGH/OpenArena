/**
 * The demo-mode writer: a simulated all-in-one event on fictional data, with
 * no sources, written through this package's envelope.
 *
 * It is program-neutral. A scenario names the program, its sides (alliance
 * colors, or tables for table play), the fictional team numbers, and the
 * pack's periods; a scorer callback supplies each match's scores. With no
 * scorer, each side gets a seeded whole-number score and no breakdown.
 *
 * Output is deterministic: the same scenario and seed give byte-identical
 * NDJSON, so golden logs can be regenerated and compared in CI.
 */

import { SCHEMA_VERSION, formatAt, type AnyEnvelope, type Confidence, type Visibility } from './envelope.js';
import { TYPE_VISIBILITY, isCatalogType, type MatchResultFlag, type MatchScheduled, type PackData, type RankingsUpdated, type SideTeams, type TeamNumber } from './catalog.js';
import { formatMatchKey } from './keys.js';
import { toNdjsonLine } from './ndjson.js';
import { createUlidFactory } from './ulid.js';

/** A small seeded generator (mulberry32), so a demo run reproduces exactly. Returns [0, 1). */
export function createSeededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface DemoPeriod {
  id: string;
  startSec: number;
}

export interface DemoScenario {
  /** Program profile id. */
  program: string;
  eventKey: string;
  /** Side ids in order: alliance colors, or table ids for table play. */
  sides: string[];
  teamsPerSide: number;
  /** True for alliance play (a winner or a tie); false for table play (no result flag). */
  headToHead: boolean;
  /** Fictional team numbers from the program's fixture range. Never real teams. */
  teams: TeamNumber[];
  matchCount: number;
  fieldId: string;
  /** The pack's periods in order; empty when the program has no season pack yet. */
  periods: DemoPeriod[];
  /** Match length in seconds (the pack's last period end). */
  matchSeconds: number;
  /** Seconds from one match start to the next. */
  cycleSec: number;
  /** First match start, in ms since the epoch. */
  startMs: number;
  /** The wall-clock offset written on every `at`, in minutes east of UTC. */
  offsetMinutes: number;
  seed: number;
  /** The season pack the scores come from, or null. */
  packId: string | null;
  writerVersion: string;
}

export interface DemoMatch {
  matchKey: string;
  number: number;
  sides: SideTeams[];
}

export interface DemoMatchScore {
  sides: Array<{ id: string; score: number }>;
  /** Omit to let the writer compare totals (head-to-head only). */
  result?: MatchResultFlag;
  /** One scorer station's entry per element: a side id, or `field` for a shared-field station. */
  entries: Array<{ side: string; pack: PackData }>;
  /** Fouls the head referee entered, by the pack's foul field id. */
  fouls?: Array<{ side: string; foul: string; count: number }>;
  /** The committed breakdown and anything else the pack adds to `score.final`. */
  pack?: PackData;
}

export type DemoScorer = (match: DemoMatch, random: () => number) => DemoMatchScore;

export interface DemoCorrection {
  score: DemoMatchScore;
  reason: string;
}

export interface DemoOptions {
  scoreMatch?: DemoScorer;
  /** Match number (1-based) that gets one audited correction after it posts; 0 for none. */
  correctMatch?: number;
  correct?: (match: DemoMatch, score: DemoMatchScore, random: () => number) => DemoCorrection;
  /**
   * Standings after each commit and correction, from every result so far (the
   * latest payload per match). Omit to write no `rankings.updated`.
   */
  rank?: (results: DemoCommitted[]) => RankingsUpdated;
}

/** A committed result as the writer logged it, for the `rank` callback. */
export interface DemoCommitted {
  match: DemoMatch;
  eventId: string;
  payload: Record<string, unknown>;
}

/** The stream name Fieldside writes for an event. */
export function demoStreamName(eventKey: string): string {
  return `fieldside:${eventKey}`;
}

/** Program-neutral default scores: a seeded whole number per side, no breakdown. */
export const defaultDemoScorer: DemoScorer = (match, random) => {
  const sides = match.sides.map((s) => ({ id: s.id, score: Math.floor(random() * 121) }));
  return { sides, entries: sides.map((s) => ({ side: s.id, pack: { score: s.score } })) };
};

function defaultCorrect(_match: DemoMatch, score: DemoMatchScore): DemoCorrection {
  const sides = score.sides.map((s, i) => (i === 0 ? { ...s, score: s.score + 2 } : s));
  const corrected: DemoMatchScore = { ...score, sides };
  delete corrected.result;
  return { score: corrected, reason: 'Demo correction: the scorers missed two points on review.' };
}

function compareTotals(sides: Array<{ id: string; score: number }>): MatchResultFlag {
  const sorted = [...sides].sort((a, b) => b.score - a.score);
  if (sorted.length < 2 || sorted[0]!.score === sorted[1]!.score) return { winner: null, tie: true };
  return { winner: sorted[0]!.id, tie: false };
}

/** Problems with a scenario, as sentences. The writer refuses a scenario with any. */
export function demoScenarioProblems(s: DemoScenario): string[] {
  const problems: string[] = [];
  const perMatch = s.sides.length * s.teamsPerSide;
  if (s.sides.length < 1) problems.push('A demo needs at least one side.');
  if (new Set(s.teams).size !== s.teams.length) problems.push('Each demo team number may appear once.');
  if (s.teams.length < perMatch) problems.push(`A match needs ${perMatch} teams, but the demo has ${s.teams.length}.`);
  if (!Number.isInteger(s.matchCount) || s.matchCount < 1) problems.push('A demo needs at least one match.');
  if (s.cycleSec < s.matchSeconds + 90) problems.push(`The cycle must leave at least 90 s after a ${s.matchSeconds} s match for review and commit.`);
  let last = -1;
  for (const p of s.periods) {
    if (p.startSec <= last || p.startSec >= s.matchSeconds) problems.push(`Period "${p.id}" must start after the one before it and before the match ends.`);
    last = p.startSec;
  }
  return problems;
}

/** Writes a whole demo event: setup, a schedule, every match from load to post, one correction, and the close. */
export function writeDemoEvent(scenario: DemoScenario, options: DemoOptions = {}): AnyEnvelope[] {
  const problems = demoScenarioProblems(scenario);
  if (problems.length > 0) throw new Error(problems.join(' '));
  const random = createSeededRandom(scenario.seed);
  const idRandom = createSeededRandom(scenario.seed ^ 0x5eed);
  const nextId = createUlidFactory((n) => Uint8Array.from({ length: n }, () => Math.floor(idRandom() * 256)));
  const scoreMatch = options.scoreMatch ?? defaultDemoScorer;
  const correct = options.correct ?? defaultCorrect;
  const correctMatch = options.correctMatch ?? Math.min(2, scenario.matchCount);
  const stream = demoStreamName(scenario.eventKey);
  const events: AnyEnvelope[] = [];
  const committed = new Map<string, DemoCommitted>();

  const emit = (
    atMs: number,
    type: string,
    data: Record<string, unknown>,
    extra: { by?: string; matchKey?: string | null; matchClock?: number | null; confidence?: Confidence; visibility?: Visibility } = {},
  ): AnyEnvelope => {
    const fixed = isCatalogType(type) ? TYPE_VISIBILITY[type] : null;
    const ev: AnyEnvelope = {
      schemaVersion: SCHEMA_VERSION,
      stream,
      seq: events.length + 1,
      id: nextId(atMs),
      at: formatAt(new Date(atMs), scenario.offsetMinutes),
      matchClock: extra.matchClock ?? null,
      program: scenario.program,
      eventKey: scenario.eventKey,
      matchKey: extra.matchKey ?? null,
      source: 'fieldside',
      confidence: extra.confidence ?? 'authoritative',
      ...(extra.by ? { by: extra.by } : {}),
      visibility: extra.visibility ?? fixed ?? 'public',
      type,
      data,
    };
    events.push(ev);
    return ev;
  };

  // Setup, ten minutes before the first match.
  const setupMs = scenario.startMs - 10 * 60_000;
  emit(setupMs, 'log.opened', { writer: 'fieldside', writerVersion: scenario.writerVersion, mode: 'demo', clockOffsetMs: null, fieldMode: 'allInOne' }, { visibility: 'private' });
  emit(setupMs + 1000, 'event.mode.set', { fieldMode: 'allInOne', previous: null, official: false, reason: 'Demo event on fictional teams. No field system runs it.' }, { by: 'admin' });
  emit(setupMs + 1001, 'desk.mode.changed', { byRole: 'admin', afterMatch: null }, { by: 'admin' });

  // Schedule: a seeded shuffle of the teams, then a rotation. A demo stand-in, not the event generator.
  const order = [...scenario.teams];
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const perMatch = scenario.sides.length * scenario.teamsPerSide;
  const matches: DemoMatch[] = [];
  const scheduled: MatchScheduled[] = [];
  for (let i = 0; i < scenario.matchCount; i += 1) {
    const number = i + 1;
    const matchKey = formatMatchKey({ level: 'qualification', number });
    const sides: SideTeams[] = scenario.sides.map((id, s) => ({
      id,
      teams: Array.from({ length: scenario.teamsPerSide }, (_, k) => order[(i * perMatch + s * scenario.teamsPerSide + k) % order.length]!),
    }));
    matches.push({ matchKey, number, sides });
    scheduled.push({
      matchKey,
      level: 'qualification',
      number,
      fieldId: scenario.fieldId,
      scheduledStart: formatAt(new Date(scenario.startMs + i * scenario.cycleSec * 1000), scenario.offsetMinutes),
      sides,
    });
  }
  const draftId = `draft-${scenario.seed}`;
  emit(setupMs + 2000, 'schedule.generated', {
    level: 'qualification',
    method: 'demo-rotation',
    seed: String(scenario.seed),
    matchesPerTeam: Math.floor((scenario.matchCount * perMatch) / scenario.teams.length),
    draftId,
  }, { by: 'admin' });
  emit(setupMs + 3000, 'schedule.published', { level: 'qualification', matches: scheduled }, { by: 'admin' });

  for (const [i, match] of matches.entries()) {
    const start = scenario.startMs + i * scenario.cycleSec * 1000;
    const end = start + scenario.matchSeconds * 1000;
    const key = { matchKey: match.matchKey };
    emit(start - 30_000, 'match.loaded', { matchKey: match.matchKey, fieldId: scenario.fieldId, sides: match.sides, isReplay: false }, { ...key, by: 'desk' });
    emit(start, 'match.started', { matchKey: match.matchKey, fieldId: scenario.fieldId }, { ...key, by: 'desk', matchClock: 0 });
    for (const period of scenario.periods) {
      const at = start + period.startSec * 1000;
      emit(at, 'match.period', { matchKey: match.matchKey, period: period.id, startsAt: formatAt(new Date(at), scenario.offsetMinutes) }, { ...key, matchClock: period.startSec });
    }
    emit(end, 'match.ended', key, { ...key, matchClock: scenario.matchSeconds });

    const score = scoreMatch(match, random);
    if (score.entries.length > 100 || (score.fouls ?? []).length > 100) throw new Error('A demo match takes at most 100 scorer entries and 100 foul entries.');
    score.entries.forEach((entry, n) => {
      // Delivered as a scorer tablet would: station id, tablet id, and a per-station sequence number.
      const role = `scorer:${entry.side}`;
      const atMs = end + 10_000 + n * 100;
      const pack = { stationId: entry.side, device: 'demo-tablet', seq: match.number, enteredAt: formatAt(new Date(atMs), scenario.offsetMinutes), ...entry.pack };
      emit(atMs, 'score.scorer.committed', { matchKey: match.matchKey, side: entry.side, scorerRole: role, rev: 1, pack }, { ...key, by: role });
    });
    (score.fouls ?? []).forEach((foul, n) => {
      emit(end + 20_000 + n * 100, 'foul.entered', { matchKey: match.matchKey, side: foul.side, foul: foul.foul, count: foul.count, refereeRole: 'headReferee', matchClock: null }, { ...key, by: 'headReferee' });
    });
    emit(end + 30_000, 'score.review.started', { matchKey: match.matchKey, reviewerRole: 'headReferee' }, { ...key, by: 'headReferee' });
    emit(end + 40_000, 'score.review.decided', { matchKey: match.matchKey, decision: 'approved', reviewerRole: 'headReferee' }, { ...key, by: 'headReferee' });
    const final = emit(end + 40_001, 'score.final', finalPayload(scenario, match, score), { ...key, by: 'headReferee' });
    emit(end + 40_002, 'match.committed', key, { ...key, by: 'headReferee' });
    committed.set(match.matchKey, { match, eventId: final.id, payload: final.data });
    if (options.rank) emit(end + 40_003, 'rankings.updated', { ...options.rank([...committed.values()]) }, { visibility: 'public' });
    emit(end + 45_000, 'match.posted', key, { ...key, by: 'desk' });

    if (match.number === correctMatch) {
      const fix = correct(match, score, random);
      const side = match.sides[0]!;
      const team = side.teams[0]!;
      emit(end + 50_000, 'desk.score.dispute', { matchKey: match.matchKey, team, state: 'disputed' }, { ...key, by: 'headReferee' });
      const fixed = emit(end + 55_000, 'score.corrected', { ...finalPayload(scenario, match, fix.score), reason: fix.reason, supersedes: final.id }, { ...key, by: 'official' });
      committed.set(match.matchKey, { match, eventId: fixed.id, payload: fixed.data });
      if (options.rank) emit(end + 55_001, 'rankings.updated', { ...options.rank([...committed.values()]) }, { visibility: 'public' });
      emit(end + 55_002, 'desk.score.dispute', { matchKey: match.matchKey, team, state: 'corrected' }, { ...key, by: 'headReferee' });
    }
  }

  const lastEnd = scenario.startMs + (scenario.matchCount - 1) * scenario.cycleSec * 1000 + scenario.matchSeconds * 1000;
  emit(lastEnd + 5 * 60_000, 'log.closed', { reason: 'Demo event finished.' }, { visibility: 'private' });
  return events;
}

function finalPayload(scenario: DemoScenario, match: DemoMatch, score: DemoMatchScore): Record<string, unknown> {
  const byId = new Map(score.sides.map((s) => [s.id, s.score]));
  const sides = match.sides.map((s) => ({ id: s.id, teams: s.teams, score: byId.get(s.id) ?? 0 }));
  return {
    matchKey: match.matchKey,
    official: true,
    sides,
    ...(scenario.headToHead ? { result: score.result ?? compareTotals(sides) } : {}),
    ...(score.pack ? { pack: score.pack } : {}),
  };
}

/** The demo event as NDJSON text, one envelope per line. */
export function demoEventNdjson(scenario: DemoScenario, options: DemoOptions = {}): string {
  return writeDemoEvent(scenario, options).map(toNdjsonLine).join('');
}
