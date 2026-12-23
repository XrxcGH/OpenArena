/**
 * Validators for program profiles and season packs. Each problem is a path
 * plus a plain sentence. A pack that fails never loads.
 */

import { PROGRAM_ID_PATTERN, canonicalize } from '@openarena/event-log';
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
  } else if (p.robotControl.notOffered !== undefined) {
    const n = p.robotControl.notOffered;
    if (p.robotControl.allowed === true) add('robotControl.notOffered', 'A program that allows robot control has no not-offered text.');
    if (!isObject(n)) add('robotControl.notOffered', 'notOffered needs a title and a body.');
    else {
      str(add, n, 'title', 'robotControl.notOffered.');
      if (!Array.isArray(n.body) || n.body.length === 0 || n.body.some((line) => typeof line !== 'string' || line.length === 0)) {
        add('robotControl.notOffered.body', 'body must be a list of one or more sentences.');
      }
    }
  }
  arr(add, p, 'ruleNotes', '');
  if (p.defaultPackId !== undefined && (typeof p.defaultPackId !== 'string' || p.defaultPackId.length === 0)) {
    add('defaultPackId', 'defaultPackId must be a pack id when present.');
  }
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
  /** Teams per side from the program profile, for the station count. */
  teamsPerSide?: number;
}

const ENTRY_TIMES = ['endOfAuto', 'endOfMatch', 'live', 'headReferee'];
const TIEBREAKER_KINDS = ['rankingScore', 'average', 'total', 'max', 'random'];
const FINALS_ENDS = ['secondLoss', 'twoWins'];
const PLAYOFF_KINDS = ['doubleElimination', 'singleElimination', 'bestOf'];

/** The finals must be able to end the way the format says they do. */
function finalsProblems(add: Add, format: Record<string, unknown>, bracket: unknown[], path: string): void {
  const rule = format.finals;
  if (rule === undefined && format.kind === 'singleElimination') return;
  if (!isObject(rule) || !FINALS_ENDS.includes(rule.endsWhen as string)) return add(`${path}.finals`, 'finals must say when they end: secondLoss or twoWins.');
  if (rule.tiesStand !== undefined && typeof rule.tiesStand !== 'boolean') add(`${path}.finals.tiesStand`, 'tiesStand must be true or false when present.');
  const matches = bracket.filter(isObject);
  const slots = (m: Record<string, unknown> | undefined) => JSON.stringify([m?.red, m?.blue]);
  let first = matches.length;
  while (first > 0 && slots(matches[first - 1]) === slots(matches[matches.length - 1])) first -= 1;
  const finals = matches.slice(first);
  // f: a final that is always played, n: one played if needed, o: overtime.
  const shape = finals.map((m) => (m.overtime === true ? (m.ifNeeded === true ? 'o' : '?') : m.ifNeeded === true ? 'n' : 'f')).join('');
  if (rule.endsWhen === 'secondLoss') {
    if (format.kind !== 'doubleElimination') add(`${path}.finals`, 'Only double elimination ends at the second loss.');
    if (shape !== 'fn' || rule.tiesStand === true) add(`${path}.finals`, 'Finals that end at the second loss are one final and one more if needed, with ties replayed.');
  } else if (shape !== (rule.tiesStand === true ? 'ffnooo' : 'ffn')) {
    add(`${path}.finals`, rule.tiesStand === true ? 'Finals to two wins whose ties stand need three finals and three overtime matches, the third final and overtime if needed.' : 'Finals to two wins need three finals, the third if needed.');
  }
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
  const periodLengths = new Map<string, number>();
  let lastEnd = 0;
  periods.forEach((raw, i) => {
    if (!isObject(raw)) return add(`periods[${i}]`, 'Each period must be an object.');
    if (typeof raw.id !== 'string') return add(`periods[${i}].id`, 'Each period needs an id.');
    if (periodIds.has(raw.id)) add(`periods[${i}].id`, `Period id "${raw.id}" is used twice. Period ids are unique within a pack.`);
    periodIds.add(raw.id);
    str(add, raw, 'label', `periods[${i}].`);
    if (raw.scoreLabel !== undefined) str(add, raw, 'scoreLabel', `periods[${i}].`);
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
    if (raw.poweredMovement !== undefined && typeof raw.poweredMovement !== 'boolean') {
      add(`periods[${i}].poweredMovement`, 'poweredMovement must be true or false when present.');
    }
    if (typeof raw.startSec === 'number' && typeof raw.endSec === 'number') periodLengths.set(raw.id, raw.endSec - raw.startSec);
  });
  if (periods.length === 0) add('periods', 'A pack needs at least one period.');
  const matchLength = lastEnd;

  if (!isObject(p.clockAxis)) add('clockAxis', 'clockAxis is required.');
  else {
    if (!['down', 'up'].includes(p.clockAxis.direction as string)) add('clockAxis.direction', 'direction must be down or up.');
    if (!['matchEnd', 'matchStart'].includes(p.clockAxis.zeroAt as string)) add('clockAxis.zeroAt', 'zeroAt must be matchEnd or matchStart.');
    num(add, p.clockAxis, 'playSeconds', 'clockAxis.', 1);
    let skipped = 0;
    if (p.clockAxis.skipsPeriods !== undefined) {
      if (!Array.isArray(p.clockAxis.skipsPeriods)) add('clockAxis.skipsPeriods', 'skipsPeriods must be a list of period ids.');
      else
        p.clockAxis.skipsPeriods.forEach((id, i) => {
          if (typeof id !== 'string' || !periodIds.has(id)) add(`clockAxis.skipsPeriods[${i}]`, `"${String(id)}" is not a period in this pack.`);
          else skipped += periodLengths.get(id) ?? 0;
        });
    }
    if (typeof p.clockAxis.playSeconds === 'number' && periods.length > 0 && p.clockAxis.playSeconds !== matchLength - skipped) {
      add(
        'clockAxis.playSeconds',
        `playSeconds is ${p.clockAxis.playSeconds}, but the periods the clock counts add up to ${matchLength - skipped} s.`,
      );
    }
  }

  const soundIds = new Set<string>();
  arr(add, p, 'sounds', '').forEach((s, i) => {
    if (!isObject(s) || typeof s.id !== 'string') return add(`sounds[${i}]`, 'Each sound needs an id.');
    if (soundIds.has(s.id)) add(`sounds[${i}].id`, `Sound id "${s.id}" is used twice.`);
    soundIds.add(s.id);
    str(add, s, 'label', `sounds[${i}].`);
    if (s.atSec !== null && (typeof s.atSec !== 'number' || !Number.isFinite(s.atSec))) {
      add(`sounds[${i}].atSec`, 'atSec must be seconds from match start, or null for a cue with no fixed time.');
    } else if (typeof s.atSec === 'number' && periods.length > 0 && (s.atSec < -10 || s.atSec > matchLength)) {
      add(`sounds[${i}].atSec`, `Sound "${s.id}" at ${s.atSec} s falls outside the match (-10 s to ${matchLength} s).`);
    }
    if (s.assetRef !== null && typeof s.assetRef !== 'string') add(`sounds[${i}].assetRef`, 'assetRef must be an asset id or null.');
  });
  const stations = arr(add, p, 'stations', '');
  if (new Set(stations).size !== stations.length) add('stations', 'Station ids must be unique.');
  if (stations.length === 0) add('stations', 'A pack needs at least one station.');
  if (context.sideIds) {
    for (const station of stations) {
      if (typeof station !== 'string' || !context.sideIds.some((side) => station.startsWith(side))) {
        add('stations', `Station "${String(station)}" does not start with a side id (${context.sideIds.join(', ')}).`);
      }
    }
    if (context.teamsPerSide !== undefined) {
      for (const side of context.sideIds) {
        const count = stations.filter((s) => typeof s === 'string' && s.startsWith(side)).length;
        if (count !== context.teamsPerSide) {
          add('stations', `Side "${side}" has ${count} stations, but the program puts ${context.teamsPerSide} teams on a side.`);
        }
      }
    }
  }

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
      if (!ENTRY_TIMES.includes(raw.entry as string)) add(`${path}.entry`, 'entry must be endOfAuto, endOfMatch, live, or headReferee.');
      if (raw.kind === 'count') {
        if (raw.min !== undefined) num(add, raw, 'min', `${path}.`, 0);
        if (raw.max !== undefined) num(add, raw, 'max', `${path}.`, 0);
        if (typeof raw.min === 'number' && typeof raw.max === 'number' && raw.max < raw.min) add(`${path}.max`, 'max must be at least min.');
      }
      if (raw.tags !== undefined && (!Array.isArray(raw.tags) || raw.tags.some((t) => typeof t !== 'string'))) add(`${path}.tags`, 'tags must be a list of words.');
      if (raw.kind === 'choice') {
        if (!Array.isArray(raw.choices) || raw.choices.length < 2) add(`${path}.choices`, 'A choice field needs at least two choices.');
        else if (new Set(raw.choices).size !== raw.choices.length) add(`${path}.choices`, 'Each choice may appear once.');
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
    const allTags = new Set<string>();
    for (const f of fieldIds.values()) if (Array.isArray(f.tags)) for (const t of f.tags) allTags.add(t);
    const aggregates = arr(add, p.scoringSchema, 'aggregates', 'scoringSchema.');
    const aggIds = new Set<string>();
    aggregates.forEach((raw, i) => {
      const path = `scoringSchema.aggregates[${i}]`;
      if (!isObject(raw) || typeof raw.id !== 'string') return add(path, 'Each aggregate needs an id.');
      if (aggIds.has(raw.id)) add(`${path}.id`, `Aggregate "${raw.id}" is used twice.`);
      aggIds.add(raw.id);
      if (!['points', 'count'].includes(raw.measure as string)) add(`${path}.measure`, 'measure must be points or count.');
      arr(add, raw, 'select', `${path}.`).forEach((sel, j) => {
        if (!isObject(sel)) return add(`${path}.select[${j}]`, 'Each selector must be an object.');
        if (typeof sel.field === 'string' && !fieldIds.has(sel.field)) add(`${path}.select[${j}].field`, `"${sel.field}" is not a scoring field.`);
        for (const key of ['tag', 'excludeTag'] as const) {
          if (typeof sel[key] === 'string' && !allTags.has(sel[key] as string)) add(`${path}.select[${j}].${key}`, `No scoring field has the tag "${sel[key] as string}".`);
        }
        if (typeof sel.period === 'string' && sel.period !== 'any' && !periodIds.has(sel.period)) {
          add(`${path}.select[${j}].period`, `"${sel.period}" is not a period in this pack.`);
        }
      });
    });
    if (!aggIds.has('total')) add('scoringSchema.aggregates', 'The scoring schema needs a "total" aggregate.');

    if (p.playoffTiebreakers !== undefined) {
      const ids = new Set<string>();
      arr(add, p, 'playoffTiebreakers', '').forEach((t, i) => {
        const path = `playoffTiebreakers[${i}]`;
        if (!isObject(t) || typeof t.id !== 'string' || t.id.length === 0) return add(path, 'Each playoff tiebreaker needs an id.');
        if (ids.has(t.id)) add(`${path}.id`, `Playoff tiebreaker "${t.id}" is used twice.`);
        ids.add(t.id);
        str(add, t, 'label', `${path}.`);
        if (!aggIds.has(t.aggregate as string)) add(`${path}.aggregate`, `"${String(t.aggregate)}" is not an aggregate.`);
      });
    }

    // Ranking references.
    if (!isObject(p.ranking)) add('ranking', 'ranking is required.');
    else {
      if (!['averageRp', 'totalRp'].includes(p.ranking.method as string)) add('ranking.method', 'method must be averageRp or totalRp.');
      const tiers = Array.isArray(p.eventTiers) ? (p.eventTiers as unknown[]) : [];
      const ruleIds = new Set<string>();
      arr(add, p.ranking, 'rankingPointRules', 'ranking.').forEach((r, i) => {
        const path = `ranking.rankingPointRules[${i}]`;
        if (!isObject(r)) return add(path, 'Each ranking point rule must be an object.');
        if (typeof r.id !== 'string' || r.id.length === 0) add(`${path}.id`, 'Each ranking point rule needs an id.');
        else if (ruleIds.has(r.id)) add(`${path}.id`, `Ranking point rule "${r.id}" is used twice.`);
        else ruleIds.add(r.id);
        num(add, r, 'rp', `${path}.`, 0);
        if (r.when === 'threshold') {
          if (!aggIds.has(r.aggregate as string)) add(`${path}.aggregate`, `"${String(r.aggregate)}" is not an aggregate.`);
          if (!isObject(r.atLeast) || typeof r.atLeast.standard !== 'number') add(`${path}.atLeast`, 'A threshold rule needs atLeast.standard.');
          else
            for (const [tier, v] of Object.entries(r.atLeast)) {
              if (!tiers.includes(tier)) add(`${path}.atLeast.${tier}`, `"${tier}" is not one of this pack's event tiers.`);
              if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v < 0)) add(`${path}.atLeast.${tier}`, 'A threshold is a number of at least 0, or null when not published yet.');
            }
        } else if (!['win', 'tie', 'loss'].includes(r.when as string)) add(`${path}.when`, 'when must be win, tie, loss, or threshold.');
        str(add, r, 'phrase', `${path}.`);
      });
      const breakerIds = new Set<string>();
      const breakers = arr(add, p.ranking, 'tiebreakers', 'ranking.');
      breakers.forEach((t, i) => {
        const path = `ranking.tiebreakers[${i}]`;
        if (!isObject(t) || !isObject(t.key)) return add(path, 'Each tiebreaker needs a key.');
        if (typeof t.id !== 'string' || t.id.length === 0) add(`${path}.id`, 'Each tiebreaker needs an id.');
        else if (breakerIds.has(t.id)) add(`${path}.id`, `Tiebreaker "${t.id}" is used twice.`);
        else breakerIds.add(t.id);
        const k = t.key;
        if (!TIEBREAKER_KINDS.includes(k.kind as string)) {
          add(`${path}.key.kind`, 'Unknown tiebreaker kind.');
        } else if (['average', 'total', 'max'].includes(k.kind as string) && !aggIds.has(k.aggregate as string)) {
          add(`${path}.key.aggregate`, `"${String(k.aggregate)}" is not an aggregate.`);
        }
        if ((k.kind === 'random') !== (t.order === 'random')) add(`${path}.order`, 'A random key, and only a random key, sorts in random order.');
        else if (k.kind !== 'random' && !['asc', 'desc'].includes(t.order as string)) add(`${path}.order`, 'order must be asc or desc.');
        if (k.kind === 'random' && i !== breakers.length - 1) add(path, 'The random draw must be the last tiebreaker.');
        if (k.kind === 'rankingScore' && i !== 0) add(path, 'The ranking score must be the first sort key.');
      });
      if (breakers.length > 0 && isObject(breakers[0]) && isObject(breakers[0].key) && breakers[0].key.kind !== 'rankingScore') {
        add('ranking.tiebreakers[0]', 'The first sort key must be the ranking score.');
      }
      if (typeof p.ranking.excludeSurrogate !== 'boolean') add('ranking.excludeSurrogate', 'excludeSurrogate must be true or false.');
      if (typeof p.ranking.dqCountsZero !== 'boolean') add('ranking.dqCountsZero', 'dqCountsZero must be true or false.');
    }
  }

  // Cards.
  if (!isObject(p.cardRules)) add('cardRules', 'cardRules is required.');
  else {
    const cards = arr(add, p.cardRules, 'cards', 'cardRules.');
    if (cards.length === 0) add('cardRules.cards', 'cardRules needs at least one card.');
    const cardIds = new Set<string>();
    cards.forEach((c, i) => {
      if (!isObject(c) || typeof c.id !== 'string' || typeof c.label !== 'string') return add(`cardRules.cards[${i}]`, 'Each card needs an id and a label.');
      if (cardIds.has(c.id)) add(`cardRules.cards[${i}].id`, `Card "${c.id}" is used twice.`);
      cardIds.add(c.id);
    });
    num(add, p.cardRules, 'escalateCount', 'cardRules.', 1);
    if (typeof p.cardRules.carryForward !== 'boolean') add('cardRules.carryForward', 'carryForward must be true or false.');
    if (typeof p.cardRules.playoffAppliesToAlliance !== 'boolean') add('cardRules.playoffAppliesToAlliance', 'playoffAppliesToAlliance must be true or false.');
    arr(add, p.cardRules, 'clearAfter', 'cardRules.').forEach((l, i) => {
      if (!MATCH_LEVELS.includes(l as never)) add(`cardRules.clearAfter[${i}]`, `"${String(l)}" is not a match level.`);
    });
  }

  // Schedule.
  if (!isObject(p.schedule)) add('schedule', 'schedule is required.');
  else {
    const s = p.schedule;
    num(add, s, 'matchesPerTeamDefault', 'schedule.', 1);
    const options = arr(add, s, 'matchesPerTeamOptions', 'schedule.');
    if (typeof s.matchesPerTeamDefault === 'number' && !options.includes(s.matchesPerTeamDefault)) {
      add('schedule.matchesPerTeamDefault', 'The default matches per team must be one of the options.');
    }
    num(add, s, 'minTurnaroundMin', 'schedule.', 0);
    if (s.playoffMinTurnaroundMin !== undefined) num(add, s, 'playoffMinTurnaroundMin', 'schedule.', 0);
    if (s.surrogateMatchIndex !== null) {
      const min = Math.min(...options.filter((o): o is number => typeof o === 'number'));
      if (typeof s.surrogateMatchIndex !== 'number' || !Number.isInteger(s.surrogateMatchIndex) || s.surrogateMatchIndex < 1 || s.surrogateMatchIndex > min) {
        add('schedule.surrogateMatchIndex', `surrogateMatchIndex must be null or a match number from 1 to ${Number.isFinite(min) ? min : 'the fewest matches per team'}.`);
      }
    }
    if (arr(add, s, 'priorities', 'schedule.').length === 0) add('schedule.priorities', 'Say the generator priorities in plain words.');
  }

  // Alliances: count rows in order with no gaps or overlaps, each with a playoff format.
  const formatSizes = new Set<number>();
  if (Array.isArray(p.playoffFormats)) for (const f of p.playoffFormats) if (isObject(f) && typeof f.alliances === 'number') formatSizes.add(f.alliances);
  if (p.alliances !== null) {
    if (!isObject(p.alliances)) add('alliances', 'alliances must be an object, or null when the program has no alliance play.');
    else {
      const a = p.alliances;
      num(add, a, 'size', 'alliances.', 1);
      num(add, a, 'picksPerAlliance', 'alliances.', 0);
      if (typeof a.size === 'number' && typeof a.picksPerAlliance === 'number' && a.picksPerAlliance !== a.size - 1) {
        add('alliances.picksPerAlliance', `An alliance of ${a.size} is a captain and ${a.size - 1} pick${a.size - 1 === 1 ? '' : 's'}.`);
      }
      for (const key of ['captainPromotion', 'declinedCannotBePicked', 'backups']) {
        if (typeof a[key] !== 'boolean') add(`alliances.${key}`, `${key} must be true or false.`);
      }
      if (a.incompleteAlliances !== undefined && typeof a.incompleteAlliances !== 'boolean') add('alliances.incompleteAlliances', 'incompleteAlliances must be true or false when present.');
      let lastMax = 0;
      arr(add, a, 'allianceCountByTeams', 'alliances.').forEach((row, i) => {
        const path = `alliances.allianceCountByTeams[${i}]`;
        if (!Array.isArray(row) || row.length !== 3 || row.some((n) => typeof n !== 'number' || !Number.isInteger(n) || n < 1)) {
          return add(path, 'Each row is [fewest teams, most teams, alliances], all whole numbers.');
        }
        const [lo, hi, count] = row as [number, number, number];
        if (hi < lo) add(path, 'The most teams must be at least the fewest.');
        if (i > 0 && lo !== lastMax + 1) add(path, `This row must start at ${lastMax + 1} teams, right after the row before it.`);
        lastMax = hi;
        if (typeof a.size === 'number' && count * a.size > lo) add(path, `${count} alliances of ${a.size} need at least ${count * a.size} teams.`);
        if (!formatSizes.has(count)) add(path, `No playoff format is for ${count} alliances.`);
      });
      if (a.manualCountsWithoutBracket !== undefined) {
        arr(add, a, 'manualCountsWithoutBracket', 'alliances.').forEach((row, i) => {
          const path = `alliances.manualCountsWithoutBracket[${i}]`;
          if (!Array.isArray(row) || row.length !== 3 || row.some((n) => typeof n !== 'number' || !Number.isInteger(n) || n < 1)) {
            return add(path, 'Each row is [fewest teams, most teams, alliances], all whole numbers.');
          }
          if (formatSizes.has(row[2])) add(path, `A playoff format is for ${row[2]} alliances, so this row is not needed.`);
        });
      }
    }
  }

  // Playoff brackets reference only earlier matches and seeds within range.
  const formatIds = new Set<string>();
  arr(add, p, 'playoffFormats', '').forEach((raw, i) => {
    if (!isObject(raw)) return;
    if (typeof raw.id !== 'string' || raw.id.length === 0) add(`playoffFormats[${i}].id`, 'Each playoff format needs an id.');
    else if (formatIds.has(raw.id)) add(`playoffFormats[${i}].id`, `Playoff format "${raw.id}" is used twice.`);
    else formatIds.add(raw.id);
    if (!PLAYOFF_KINDS.includes(raw.kind as string)) add(`playoffFormats[${i}].kind`, 'kind must be doubleElimination, singleElimination, or bestOf.');
    num(add, raw, 'alliances', `playoffFormats[${i}].`, 2);
    const seen = new Set<string>();
    const seeds = new Set<number>();
    const alliances = typeof raw.alliances === 'number' ? raw.alliances : 0;
    const bracket = arr(add, raw, 'matches', `playoffFormats[${i}].`);
    bracket.forEach((m, j) => {
      if (!isObject(m) || typeof m.id !== 'string') return add(`playoffFormats[${i}].matches[${j}]`, 'Each bracket match needs an id.');
      if (seen.has(m.id)) add(`playoffFormats[${i}].matches[${j}].id`, `Bracket match "${m.id}" is used twice.`);
      if (m.ifNeeded === true && m.overtime !== true && bracket.slice(j + 1).some((x) => !isObject(x) || x.overtime !== true)) {
        add(`playoffFormats[${i}].matches[${j}].ifNeeded`, 'Only the last match of a bracket is played if needed, and overtime after it.');
      }
      for (const side of ['red', 'blue'] as const) {
        const ref = m[side];
        if (isObject(ref) && typeof ref.seed === 'number') seeds.add(ref.seed);
      }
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
    finalsProblems(add, raw, bracket, `playoffFormats[${i}]`);
    for (let seed = 1; seed <= alliances; seed += 1) {
      if (!seeds.has(seed)) add(`playoffFormats[${i}].matches`, `Alliance ${seed} never enters the bracket.`);
    }
  });

  arr(add, p, 'eventTiers', '');
  if (Array.isArray(p.eventTiers) && p.eventTiers[0] !== 'standard') add('eventTiers', 'The first event tier must be "standard".');
  num(add, p, 'fieldResetSec', '', 0);
  if (p.openItems !== undefined && (!Array.isArray(p.openItems) || p.openItems.some((t) => typeof t !== 'string' || t.length === 0))) {
    add('openItems', 'openItems must be a list of sentences.');
  }
  if (p.digest !== undefined) {
    if (typeof p.digest !== 'string' || !/^[0-9a-f]{64}$/.test(p.digest)) add('digest', 'digest must be 64 lowercase hex characters.');
    else if (problems.length === 0 && p.digest !== packDigest(p)) {
      add('digest', 'digest does not match the pack. Recompute it after every edit (npm run packs:digest).');
    }
  }
  return problems;
}

/** Validates a pack against the program profile it names: the program, the sides, and the stations. */
export function validatePackForProfile(pack: unknown, profile: ProgramProfile): SchemaProblem[] {
  const context: PackContext =
    profile.shape.kind === 'alliance' ? { sideIds: profile.shape.sides.map((s) => s.id), teamsPerSide: profile.shape.teamsPerSide } : {};
  const problems = validatePack(pack, context);
  if (isObject(pack) && pack.programId !== profile.programId) {
    problems.push({ path: 'programId', message: `This pack is for "${String(pack.programId)}", not "${profile.programId}".` });
  }
  return problems;
}

/** SHA-256 of the pack's canonical JSON, without any `digest` member. */
export function packDigest(pack: SeasonPack | Record<string, unknown>): string {
  const { digest: _ignored, ...rest } = pack as Record<string, unknown>;
  return sha256Hex(canonicalize(rest));
}
