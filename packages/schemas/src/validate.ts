/**
 * Validators for program profiles and season packs. Each problem is a path
 * plus a plain sentence. A pack that fails never loads.
 */

import { PROGRAM_ID_PATTERN, canonicalize } from '@fieldside/event-log';
import { MATCH_LEVELS, type ProgramProfile } from './profile.js';
import type { SeasonPack, ScoringField, SlotRef } from './pack.js';
import { sha256Hex } from './sha256.js';

export interface SchemaProblem {
  path: string;
  message: string;
}

type Add = (path: string, message: string) => void;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(add: Add, obj: Record<string, unknown>, key: string, path: string): void {
  if (typeof obj[key] !== 'string' || (obj[key] as string).length === 0) add(`${path}${key}`, `${key} must be a non-empty string.`);
}

function num(add: Add, obj: Record<string, unknown>, key: string, path: string, min = -Infinity): void {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) add(`${path}${key}`, `${key} must be a number${min > -Infinity ? ` of at least ${min}` : ''}.`);
}

function arr(add: Add, obj: Record<string, unknown>, key: string, path: string): unknown[] {
  const v = obj[key];
  if (!Array.isArray(v)) {
    add(`${path}${key}`, `${key} must be a list.`);
    return [];
  }
  return v;
}

export function validateProfile(value: unknown): SchemaProblem[] {
  const problems: SchemaProblem[] = [];
  const add: Add = (path, message) => problems.push({ path, message });
  if (!isObject(value)) return [{ path: '', message: 'A program profile must be a JSON object.' }];
  const p = value;
  if (typeof p.programId !== 'string' || !PROGRAM_ID_PATTERN.test(p.programId)) {
    add('programId', 'programId must be a lowercase id such as ftc.');
  }
  str(add, p, 'displayName', '');
  str(add, p, 'matchKeyFormat', '');
  const shape = p.shape;
  if (!isObject(shape)) add('shape', 'shape must say alliance or tables.');
  else if (shape.kind === 'alliance') {
    const sides = arr(add, shape, 'sides', 'shape.');
    if (sides.length < 2) add('shape.sides', 'Alliance play needs at least two sides.');
    const ids = new Set<string>();
    sides.forEach((s, i) => {
      if (!isObject(s) || typeof s.id !== 'string' || typeof s.label !== 'string') add(`shape.sides[${i}]`, 'Each side needs an id and a label.');
      else if (ids.has(s.id)) add(`shape.sides[${i}].id`, `Side id "${s.id}" is used twice.`);
      else ids.add(s.id);
    });
    if (ids.has('none')) add('shape.sides', '"none" is reserved and cannot be a side id.');
    num(add, shape, 'teamsPerSide', 'shape.', 1);
    if (typeof shape.playoffBackup !== 'boolean') add('shape.playoffBackup', 'playoffBackup must be true or false.');
  } else if (shape.kind === 'tables') {
    str(add, shape, 'tableLabel', 'shape.');
    if (shape.teamsPerTable !== 1) add('shape.teamsPerTable', 'Table play has one team per table.');
  } else add('shape.kind', 'shape.kind must be alliance or tables.');
  const levels = arr(add, p, 'matchLevels', '');
  levels.forEach((l, i) => {
    if (!MATCH_LEVELS.includes(l as never)) add(`matchLevels[${i}]`, `"${String(l)}" is not a match level.`);
  });
  if (!isObject(p.teamNumber)) add('teamNumber', 'teamNumber needs a pattern and a rule.');
  else {
    str(add, p.teamNumber, 'pattern', 'teamNumber.');
    str(add, p.teamNumber, 'rule', 'teamNumber.');
    if (typeof p.teamNumber.pattern === 'string') {
      try {
        new RegExp(p.teamNumber.pattern);
      } catch {
        add('teamNumber.pattern', 'teamNumber.pattern is not a valid regular expression.');
      }
    }
  }
  if (!isObject(p.fixtureTeamRange)) add('fixtureTeamRange', 'fixtureTeamRange needs min and max.');
  else {
    num(add, p.fixtureTeamRange, 'min', 'fixtureTeamRange.', 1);
    num(add, p.fixtureTeamRange, 'max', 'fixtureTeamRange.', 1);
  }
  arr(add, p, 'fieldSystems', '');
  num(add, p, 'queueLeadMatches', '', 0);
  if (!isObject(p.robotControl) || typeof p.robotControl.allowed !== 'boolean' || !Array.isArray(p.robotControl.links)) {
    add('robotControl', 'robotControl needs allowed (true or false) and a links list.');
  }
  arr(add, p, 'ruleNotes', '');
  if (problems.length === 0) {
    // Fixture numbers must pass the program's own validator.
    const profile = p as unknown as ProgramProfile;
    for (const n of [profile.fixtureTeamRange.min, profile.fixtureTeamRange.max]) {
      if (!checkTeamNumber(profile, String(n)).ok) add('fixtureTeamRange', `Fixture team ${n} fails this program's own team-number rule.`);
    }
  }
  return problems;
}

/** Checks a team number against a profile's rule. */
export function checkTeamNumber(profile: ProgramProfile, team: string): { ok: boolean; reason?: string } {
  if (!new RegExp(`^(?:${profile.teamNumber.pattern})$`).test(team)) return { ok: false, reason: profile.teamNumber.rule };
  const numeric = Number.parseInt(team, 10);
  if (profile.teamNumber.max !== undefined && Number.isFinite(numeric) && numeric > profile.teamNumber.max) {
    return { ok: false, reason: profile.teamNumber.rule };
  }
  return { ok: true };
}

export interface PackContext {
  /** Side ids from the program profile, for choice and credit checks. */
  sideIds?: string[];
}

export function validatePack(value: unknown, context: PackContext = {}): SchemaProblem[] {
  const problems: SchemaProblem[] = [];
  const add: Add = (path, message) => problems.push({ path, message });
  if (!isObject(value)) return [{ path: '', message: 'A season pack must be a JSON object.' }];
  const p = value;
  for (const key of ['packId', 'programId', 'seasonLabel', 'gameName']) str(add, p, key, '');
  if (typeof p.fictional !== 'boolean') add('fictional', 'fictional must be true or false.');
  if (!isObject(p.seasonNumbers)) add('seasonNumbers', 'seasonNumbers needs startYear and endYear, stored explicitly.');
  else {
    num(add, p.seasonNumbers, 'startYear', 'seasonNumbers.', 1990);
    num(add, p.seasonNumbers, 'endYear', 'seasonNumbers.', 1990);
  }

  // Periods: unique ids, ordered, no overlaps or gaps.
  const periods = arr(add, p, 'periods', '');
  const periodIds = new Set<string>();
  let lastEnd = 0;
  periods.forEach((raw, i) => {
    if (!isObject(raw)) return add(`periods[${i}]`, 'Each period must be an object.');
    if (typeof raw.id !== 'string') return add(`periods[${i}].id`, 'Each period needs an id.');
    if (periodIds.has(raw.id)) add(`periods[${i}].id`, `Period id "${raw.id}" is used twice. Period ids are unique within a pack.`);
    periodIds.add(raw.id);
    str(add, raw, 'label', `periods[${i}].`);
    num(add, raw, 'startSec', `periods[${i}].`, 0);
    num(add, raw, 'endSec', `periods[${i}].`, 0);
    if (typeof raw.startSec === 'number' && typeof raw.endSec === 'number') {
      if (raw.endSec <= raw.startSec) add(`periods[${i}]`, `Period "${raw.id}" must end after it starts.`);
      if (raw.startSec !== lastEnd) add(`periods[${i}].startSec`, `Period "${raw.id}" must start where the one before it ends (${lastEnd} s).`);
      lastEnd = raw.endSec;
    }
    if (!['auto', 'teleop', null].includes(raw.robotPhase as never)) {
      add(`periods[${i}].robotPhase`, 'robotPhase must be auto, teleop, or null.');
    }
  });
  if (periods.length === 0) add('periods', 'A pack needs at least one period.');

  if (!isObject(p.clockAxis)) add('clockAxis', 'clockAxis is required.');
  else {
    if (!['down', 'up'].includes(p.clockAxis.direction as string)) add('clockAxis.direction', 'direction must be down or up.');
    num(add, p.clockAxis, 'playSeconds', 'clockAxis.', 1);
  }

  const soundIds = new Set<string>();
  arr(add, p, 'sounds', '').forEach((s, i) => {
    if (!isObject(s) || typeof s.id !== 'string') return add(`sounds[${i}]`, 'Each sound needs an id.');
    if (soundIds.has(s.id)) add(`sounds[${i}].id`, `Sound id "${s.id}" is used twice.`);
    soundIds.add(s.id);
  });
  const stations = arr(add, p, 'stations', '');
  if (new Set(stations).size !== stations.length) add('stations', 'Station ids must be unique.');

  // Scoring schema.
  const sideIds = context.sideIds;
  const fieldIds = new Map<string, ScoringField>();
  if (!isObject(p.scoringSchema)) add('scoringSchema', 'scoringSchema is required.');
  else {
    const fields = arr(add, p.scoringSchema, 'fields', 'scoringSchema.');
    fields.forEach((raw, i) => {
      const path = `scoringSchema.fields[${i}]`;
      if (!isObject(raw) || typeof raw.id !== 'string') return add(path, 'Each scoring field needs an id.');
      if (fieldIds.has(raw.id)) add(`${path}.id`, `Scoring field "${raw.id}" is used twice.`);
      fieldIds.set(raw.id, raw as unknown as ScoringField);
      str(add, raw, 'label', `${path}.`);
      if (!['robot', 'side', 'field'].includes(raw.scope as string)) add(`${path}.scope`, 'scope must be robot, side, or field.');
      if (!['boolean', 'count', 'choice'].includes(raw.kind as string)) add(`${path}.kind`, 'kind must be boolean, count, or choice.');
      num(add, raw, 'points', `${path}.`);
      if (raw.period !== 'any' && !periodIds.has(raw.period as string)) add(`${path}.period`, `period "${String(raw.period)}" is not a period in this pack.`);
      if (raw.scope === 'field' && (typeof raw.instances !== 'number' || raw.instances < 1)) add(`${path}.instances`, 'Field-scope entries need a number of instances.');
      if (raw.kind === 'choice') {
        if (!Array.isArray(raw.choices) || raw.choices.length < 2) add(`${path}.choices`, 'A choice field needs at least two choices.');
        else if (sideIds) {
          for (const c of raw.choices) if (c !== 'none' && !sideIds.includes(c as string)) add(`${path}.choices`, `Choice "${String(c)}" is not a side id or none.`);
        }
      }
      const credit = raw.credit;
      if (!isObject(credit) || !['self', 'opponent', 'choice', 'owner'].includes(credit.to as string)) {
        add(`${path}.credit`, 'credit.to must be self, opponent, choice, or owner.');
      } else {
        if ((credit.to === 'choice' || credit.to === 'owner') && raw.scope !== 'field') add(`${path}.credit`, `credit "${String(credit.to)}" is only for field-scope entries.`);
        if (credit.to === 'choice' && raw.kind !== 'choice') add(`${path}.credit`, 'credit "choice" needs a choice field.');
        if ((credit.to === 'self' || credit.to === 'opponent') && raw.scope === 'field') add(`${path}.credit`, 'A field-scope entry is credited by choice or owner.');
      }
    });
    // Second pass: owner references.
    for (const [id, f] of fieldIds) {
      if (f.credit?.to === 'owner') {
        const owner = fieldIds.get(f.credit.ownerField);
        if (!owner || owner.kind !== 'choice' || owner.scope !== 'field' || owner.instances !== f.instances) {
          add(`scoringSchema.fields.${id}.credit.ownerField`, `ownerField must name a field-scope choice field with the same number of instances.`);
        }
      }
    }
    const aggregates = arr(add, p.scoringSchema, 'aggregates', 'scoringSchema.');
    const aggIds = new Set<string>();
    aggregates.forEach((raw, i) => {
      const path = `scoringSchema.aggregates[${i}]`;
      if (!isObject(raw) || typeof raw.id !== 'string') return add(path, 'Each aggregate needs an id.');
      if (aggIds.has(raw.id)) add(`${path}.id`, `Aggregate "${raw.id}" is used twice.`);
      aggIds.add(raw.id);
      if (!['points', 'count'].includes(raw.measure as string)) add(`${path}.measure`, 'measure must be points or count.');
      arr(add, raw, 'select', `${path}.`).forEach((sel, j) => {
        if (isObject(sel) && typeof sel.field === 'string' && !fieldIds.has(sel.field)) add(`${path}.select[${j}].field`, `"${sel.field}" is not a scoring field.`);
      });
    });
    if (!aggIds.has('total')) add('scoringSchema.aggregates', 'The scoring schema needs a "total" aggregate.');

    // Ranking references.
    if (!isObject(p.ranking)) add('ranking', 'ranking is required.');
    else {
      if (!['averageRp', 'totalRp'].includes(p.ranking.method as string)) add('ranking.method', 'method must be averageRp or totalRp.');
      arr(add, p.ranking, 'rankingPointRules', 'ranking.').forEach((r, i) => {
        if (!isObject(r)) return;
        if (r.when === 'threshold') {
          if (!aggIds.has(r.aggregate as string)) add(`ranking.rankingPointRules[${i}].aggregate`, `"${String(r.aggregate)}" is not an aggregate.`);
          if (!isObject(r.atLeast) || typeof r.atLeast.standard !== 'number') add(`ranking.rankingPointRules[${i}].atLeast`, 'A threshold rule needs atLeast.standard.');
        } else if (!['win', 'tie', 'loss'].includes(r.when as string)) add(`ranking.rankingPointRules[${i}].when`, 'when must be win, tie, loss, or threshold.');
        str(add, r, 'phrase', `ranking.rankingPointRules[${i}].`);
      });
      arr(add, p.ranking, 'tiebreakers', 'ranking.').forEach((t, i) => {
        if (!isObject(t) || !isObject(t.key)) return add(`ranking.tiebreakers[${i}]`, 'Each tiebreaker needs a key.');
        const k = t.key;
        if (['average', 'total', 'max'].includes(k.kind as string) && !aggIds.has(k.aggregate as string)) {
          add(`ranking.tiebreakers[${i}].key.aggregate`, `"${String(k.aggregate)}" is not an aggregate.`);
        } else if (!['rankingScore', 'average', 'total', 'max', 'random'].includes(k.kind as string)) {
          add(`ranking.tiebreakers[${i}].key.kind`, 'Unknown tiebreaker kind.');
        }
      });
    }
  }

  // Playoff brackets reference only earlier matches and seeds within range.
  arr(add, p, 'playoffFormats', '').forEach((raw, i) => {
    if (!isObject(raw)) return;
    const seen = new Set<string>();
    const alliances = typeof raw.alliances === 'number' ? raw.alliances : 0;
    arr(add, raw, 'matches', `playoffFormats[${i}].`).forEach((m, j) => {
      if (!isObject(m) || typeof m.id !== 'string') return;
      for (const side of ['red', 'blue'] as const) {
        const ref = m[side] as SlotRef | undefined;
        const path = `playoffFormats[${i}].matches[${j}].${side}`;
        if (!ref || typeof ref !== 'object') add(path, 'Each bracket slot needs a seed, winnerOf, or loserOf.');
        else if ('seed' in ref && (ref.seed < 1 || ref.seed > alliances)) add(path, `Seed ${ref.seed} is outside 1 to ${alliances}.`);
        else if ('winnerOf' in ref && !seen.has(ref.winnerOf)) add(path, `"${ref.winnerOf}" is not an earlier match.`);
        else if ('loserOf' in ref && !seen.has(ref.loserOf)) add(path, `"${ref.loserOf}" is not an earlier match.`);
      }
      seen.add(m.id);
    });
  });

  arr(add, p, 'eventTiers', '');
  if (Array.isArray(p.eventTiers) && p.eventTiers[0] !== 'standard') add('eventTiers', 'The first event tier must be "standard".');
  num(add, p, 'fieldResetSec', '', 0);
  return problems;
}

/** SHA-256 of the pack's canonical JSON, without any `digest` member. */
export function packDigest(pack: SeasonPack | Record<string, unknown>): string {
  const { digest: _ignored, ...rest } = pack as Record<string, unknown>;
  return sha256Hex(canonicalize(rest));
}
