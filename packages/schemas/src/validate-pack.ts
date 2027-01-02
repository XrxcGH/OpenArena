import { canonicalize } from '@openarena/event-log';
import { arr, bool, isObject, num, str, type Add, type SchemaProblem } from './check.js';
import { CARD_ICONS, type SeasonPack, type ScoringField, type SlotRef } from './pack.js';
import { MATCH_LEVELS, type ProgramProfile } from './profile.js';
import { sha256Hex } from './sha256.js';

export interface PackContext {
  /** Side ids from the program profile, for choice and credit checks. */
  sideIds?: string[];
  /** Teams per side from the program profile, for the station count. */
  teamsPerSide?: number;
}

interface Periods {
  ids: Set<string>;
  lengths: Map<string, number>;
  count: number;
  matchLength: number;
}

const ENTRY_TIMES = ['endOfAuto', 'endOfMatch', 'live', 'headReferee'];
const TIEBREAKER_KINDS = ['rankingScore', 'average', 'total', 'max', 'random'];
const FINALS_ENDS = ['secondLoss', 'twoWins'];
const PLAYOFF_KINDS = ['doubleElimination', 'singleElimination', 'bestOf'];

/** Every problem as a path and a plain sentence. A pack with any never loads. */
export function validatePack(value: unknown, context: PackContext = {}): SchemaProblem[] {
  const problems: SchemaProblem[] = [];
  const add: Add = (path, message) => problems.push({ path, message });
  if (!isObject(value)) return [{ path: '', message: 'A season pack must be a JSON object.' }];
  const p = value;
  for (const key of ['packId', 'programId', 'seasonLabel', 'gameName']) str(add, p, key, '');
  bool(add, p, 'fictional', '');
  if (!isObject(p.seasonNumbers)) add('seasonNumbers', 'seasonNumbers needs startYear and endYear, stored explicitly.');
  else {
    num(add, p.seasonNumbers, 'startYear', 'seasonNumbers.', 1990);
    num(add, p.seasonNumbers, 'endYear', 'seasonNumbers.', 1990);
  }
  const periods = checkPeriods(add, p);
  checkClockAxis(add, p.clockAxis, periods);
  checkSounds(add, p, periods);
  checkStations(add, p, context);
  checkGoalShifts(add, p, periods.ids);
  if (!isObject(p.scoringSchema)) add('scoringSchema', 'scoringSchema is required.');
  else {
    const aggregateIds = checkScoring(add, p.scoringSchema, periods.ids, context.sideIds, { crewed: p.foulRules !== undefined, fictional: p.fictional === true });
    checkPlayoffTiebreakers(add, p, aggregateIds);
    checkRanking(add, p.ranking, p.eventTiers, aggregateIds);
    checkScreenWords(add, p, aggregateIds);
  }
  checkFoulRules(add, p);
  checkCards(add, p.cardRules);
  checkSchedule(add, p.schedule);
  checkAlliances(add, p.alliances, p.playoffFormats);
  checkPlayoffs(add, p);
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

/** Also checks the program, sides, and stations against the profile the pack names. */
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

/** Unique ids, in order, with no overlaps or gaps. */
function checkPeriods(add: Add, p: Record<string, unknown>): Periods {
  const periods = arr(add, p, 'periods', '');
  const ids = new Set<string>();
  const lengths = new Map<string, number>();
  let matchLength = 0;
  periods.forEach((raw, i) => {
    if (!isObject(raw)) return add(`periods[${i}]`, 'Each period must be an object.');
    if (typeof raw.id !== 'string') return add(`periods[${i}].id`, 'Each period needs an id.');
    if (ids.has(raw.id)) add(`periods[${i}].id`, `Period id "${raw.id}" is used twice. Period ids are unique within a pack.`);
    ids.add(raw.id);
    str(add, raw, 'label', `periods[${i}].`);
    if (raw.scoreLabel !== undefined) str(add, raw, 'scoreLabel', `periods[${i}].`);
    num(add, raw, 'startSec', `periods[${i}].`, 0);
    num(add, raw, 'endSec', `periods[${i}].`, 0);
    if (typeof raw.startSec === 'number' && typeof raw.endSec === 'number') {
      if (raw.endSec <= raw.startSec) add(`periods[${i}]`, `Period "${raw.id}" must end after it starts.`);
      if (raw.startSec !== matchLength) add(`periods[${i}].startSec`, `Period "${raw.id}" must start where the one before it ends (${matchLength} s).`);
      matchLength = raw.endSec;
      lengths.set(raw.id, raw.endSec - raw.startSec);
    }
    if (!['auto', 'teleop', null].includes(raw.robotPhase as never)) {
      add(`periods[${i}].robotPhase`, 'robotPhase must be auto, teleop, or null.');
    }
    if (raw.poweredMovement !== undefined && typeof raw.poweredMovement !== 'boolean') {
      add(`periods[${i}].poweredMovement`, 'poweredMovement must be true or false when present.');
    }
  });
  if (periods.length === 0) add('periods', 'A pack needs at least one period.');
  return { ids, lengths, count: periods.length, matchLength };
}

function checkGoalShifts(add: Add, p: Record<string, unknown>, periodIds: Set<string>): void {
  const g = p.goalShifts;
  if (g === undefined) return;
  if (!isObject(g)) return add('goalShifts', 'goalShifts must be an object when present.');
  str(add, g, 'goal', 'goalShifts.');
  num(add, g, 'graceSec', 'goalShifts.', 0);
  const ids = arr(add, g, 'periods', 'goalShifts.');
  if (ids.length === 0) add('goalShifts.periods', 'goalShifts needs at least one period.');
  ids.forEach((id, i) => {
    if (typeof id !== 'string' || !periodIds.has(id)) add(`goalShifts.periods[${i}]`, `"${String(id)}" is not a period in this pack.`);
  });
  if (g.inactiveFirst !== 'most' && g.inactiveFirst !== 'fewest') add('goalShifts.inactiveFirst', 'inactiveFirst must be most or fewest.');
  if (g.onTie !== 'fieldPicks') add('goalShifts.onTie', 'onTie must be fieldPicks.');
  if (g.countField === undefined) return;
  const fields = isObject(p.scoringSchema) && Array.isArray(p.scoringSchema.fields) ? p.scoringSchema.fields : [];
  if (!fields.some((f) => isObject(f) && f.id === g.countField && f.scope === 'side' && f.kind === 'count')) add('goalShifts.countField', `"${String(g.countField)}" is not a count for each side in this pack.`);
}

function checkScreenWords(add: Add, p: Record<string, unknown>, aggIds: Set<string>): void {
  const w = p.screenWords;
  if (w === undefined) return;
  if (!isObject(w)) return add('screenWords', 'screenWords must be an object when present.');
  const fields = isObject(p.scoringSchema) && Array.isArray(p.scoringSchema.fields) ? p.scoringSchema.fields.filter(isObject) : [];
  const tagged = (tag: unknown) => fields.filter((f) => Array.isArray(f.tags) && f.tags.includes(tag));
  const icon = (o: Record<string, unknown>, path: string) => {
    if (!CARD_ICONS.includes(o.icon as never)) add(`${path}.icon`, `icon must be one of ${CARD_ICONS.join(', ')}.`);
  };
  for (const [tag, card] of Object.entries(isObject(w.cards) ? w.cards : {})) {
    const path = `screenWords.cards.${tag}`;
    if (tagged(tag).length === 0) add(path, `No scoring field has the tag "${tag}".`);
    if (!isObject(card)) add(path, 'Each score card needs a label and an icon.');
    else {
      str(add, card, 'label', `${path}.`);
      icon(card, path);
    }
  }
  if (isObject(w.pieces)) {
    for (const key of ['label', 'one']) str(add, w.pieces, key, 'screenWords.pieces.');
    icon(w.pieces, 'screenWords.pieces');
    if (!tagged(w.pieces.tag).some((f) => f.scope === 'side' && f.kind === 'count')) add('screenWords.pieces.tag', `No count for each side has the tag "${String(w.pieces.tag)}".`);
  }
  for (const [id, word] of Object.entries(isObject(w.goals) ? w.goals : {})) {
    if (!aggIds.has(id)) add(`screenWords.goals.${id}`, `"${id}" is not an aggregate.`);
    if (typeof word !== 'string' || word.length === 0) add(`screenWords.goals.${id}`, 'Each goal needs a word.');
  }
}

function checkFoulRules(add: Add, p: Record<string, unknown>): void {
  if (p.foulRules === undefined) return;
  const codes = new Set<unknown>();
  arr(add, p, 'foulRules', '').forEach((r, i) => {
    const path = `foulRules[${i}]`;
    if (!isObject(r) || typeof r.code !== 'string' || r.code.length === 0) return add(path, 'Each foul rule needs a code.');
    if (codes.has(r.code)) add(`${path}.code`, `Foul rule "${r.code}" is used twice.`);
    codes.add(r.code);
    if (typeof r.label !== 'string') add(`${path}.label`, 'label must be text; it may be empty.');
    if (!Array.isArray(r.fouls) || r.fouls.some((k) => k !== 'minor' && k !== 'major')) add(`${path}.fouls`, 'fouls must be a list of minor and major.');
    for (const key of ['card', 'cardNeedsMajor']) bool(add, r, key, `${path}.`);
  });
}

function checkClockAxis(add: Add, clockAxis: unknown, periods: Periods): void {
  if (!isObject(clockAxis)) return add('clockAxis', 'clockAxis is required.');
  if (!['down', 'up'].includes(clockAxis.direction as string)) add('clockAxis.direction', 'direction must be down or up.');
  if (!['matchEnd', 'matchStart'].includes(clockAxis.zeroAt as string)) add('clockAxis.zeroAt', 'zeroAt must be matchEnd or matchStart.');
  num(add, clockAxis, 'playSeconds', 'clockAxis.', 1);
  let skipped = 0;
  if (clockAxis.skipsPeriods !== undefined) {
    if (!Array.isArray(clockAxis.skipsPeriods)) add('clockAxis.skipsPeriods', 'skipsPeriods must be a list of period ids.');
    else
      clockAxis.skipsPeriods.forEach((id, i) => {
        if (typeof id !== 'string' || !periods.ids.has(id)) add(`clockAxis.skipsPeriods[${i}]`, `"${String(id)}" is not a period in this pack.`);
        else skipped += periods.lengths.get(id) ?? 0;
      });
  }
  if (typeof clockAxis.playSeconds === 'number' && periods.count > 0 && clockAxis.playSeconds !== periods.matchLength - skipped) {
    add('clockAxis.playSeconds', `playSeconds is ${clockAxis.playSeconds}, but the periods the clock counts add up to ${periods.matchLength - skipped} s.`);
  }
}

function checkSounds(add: Add, p: Record<string, unknown>, periods: Periods): void {
  const soundIds = new Set<string>();
  arr(add, p, 'sounds', '').forEach((s, i) => {
    if (!isObject(s) || typeof s.id !== 'string') return add(`sounds[${i}]`, 'Each sound needs an id.');
    if (soundIds.has(s.id)) add(`sounds[${i}].id`, `Sound id "${s.id}" is used twice.`);
    soundIds.add(s.id);
    str(add, s, 'label', `sounds[${i}].`);
    if (s.atSec !== null && (typeof s.atSec !== 'number' || !Number.isFinite(s.atSec))) {
      add(`sounds[${i}].atSec`, 'atSec must be seconds from match start, or null for a cue with no fixed time.');
    } else if (typeof s.atSec === 'number' && periods.count > 0 && (s.atSec < -10 || s.atSec > periods.matchLength)) {
      add(`sounds[${i}].atSec`, `Sound "${s.id}" at ${s.atSec} s falls outside the match (-10 s to ${periods.matchLength} s).`);
    }
    if (s.assetRef !== null && typeof s.assetRef !== 'string') add(`sounds[${i}].assetRef`, 'assetRef must be an asset id or null.');
  });
}

function checkStations(add: Add, p: Record<string, unknown>, { sideIds, teamsPerSide }: PackContext): void {
  const stations = arr(add, p, 'stations', '');
  if (new Set(stations).size !== stations.length) add('stations', 'Station ids must be unique.');
  if (stations.length === 0) add('stations', 'A pack needs at least one station.');
  if (!sideIds) return;
  for (const station of stations) {
    if (typeof station !== 'string' || !sideIds.some((side) => station.startsWith(side))) {
      add('stations', `Station "${String(station)}" does not start with a side id (${sideIds.join(', ')}).`);
    }
  }
  if (teamsPerSide === undefined) return;
  for (const side of sideIds) {
    const count = stations.filter((s) => typeof s === 'string' && s.startsWith(side)).length;
    if (count !== teamsPerSide) {
      add('stations', `Side "${side}" has ${count} stations, but the program puts ${teamsPerSide} teams on a side.`);
    }
  }
}

/** Checks the scoring fields and aggregates, and returns the aggregate ids. */
function checkScoring(add: Add, scoringSchema: Record<string, unknown>, periodIds: Set<string>, sideIds: string[] | undefined, { crewed, fictional }: { crewed: boolean; fictional: boolean }): Set<string> {
  const fieldIds = new Map<string, ScoringField>();
  const fields = arr(add, scoringSchema, 'fields', 'scoringSchema.');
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
    if (raw.maxRobots !== undefined) {
      num(add, raw, 'maxRobots', `${path}.`, 1);
      if (raw.scope !== 'robot' || raw.kind !== 'boolean') add(`${path}.maxRobots`, 'maxRobots is only for a yes or no for each robot.');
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
  // A crew's fouls are counted under these two ids. With any other, they would give no points and nobody would see it.
  const fouls = [...fieldIds.values()].filter((f) => f.entry === 'headReferee' || (Array.isArray(f.tags) && f.tags.includes('foul')));
  if (crewed || (fouls.length > 0 && !fictional)) {
    const missing = ['minorFouls', 'majorFouls'].filter((id) => !fouls.some((f) => f.id === id && f.scope === 'side' && f.kind === 'count' && f.entry === 'headReferee'));
    if (missing.length > 0) add('scoringSchema.fields', `Missing: ${missing.join(' and ')}. Each is a count for a side, with entry headReferee.`);
    for (const f of fouls) {
      if ((f.id === 'minorFouls' || f.id === 'majorFouls') && !(f.credit?.to === 'opponent' && f.points > 0)) add(`scoringSchema.fields.${f.id}`, 'A foul needs credit "opponent" and points above 0.');
    }
  }
  // A second pass, because an owner field may come after the field that names it.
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
  const aggregates = arr(add, scoringSchema, 'aggregates', 'scoringSchema.');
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
  return aggIds;
}

function checkPlayoffTiebreakers(add: Add, p: Record<string, unknown>, aggIds: Set<string>): void {
  if (p.playoffTiebreakers === undefined) return;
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

function checkRanking(add: Add, ranking: unknown, eventTiers: unknown, aggIds: Set<string>): void {
  if (!isObject(ranking)) return add('ranking', 'ranking is required.');
  if (!['averageRp', 'totalRp'].includes(ranking.method as string)) add('ranking.method', 'method must be averageRp or totalRp.');
  const tiers: unknown[] = Array.isArray(eventTiers) ? eventTiers : [];
  const ruleIds = new Set<string>();
  arr(add, ranking, 'rankingPointRules', 'ranking.').forEach((r, i) => {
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
      if (r.also !== undefined)
        arr(add, r, 'also', `${path}.`).forEach((a, j) => {
          if (!isObject(a)) return add(`${path}.also[${j}]`, 'Each extra condition needs an aggregate and atLeast.');
          if (!aggIds.has(a.aggregate as string)) add(`${path}.also[${j}].aggregate`, `"${String(a.aggregate)}" is not an aggregate.`);
          num(add, a, 'atLeast', `${path}.also[${j}].`, 0);
        });
    } else if (!['win', 'tie', 'loss'].includes(r.when as string)) add(`${path}.when`, 'when must be win, tie, loss, or threshold.');
    str(add, r, 'phrase', `${path}.`);
  });
  const breakerIds = new Set<string>();
  const breakers = arr(add, ranking, 'tiebreakers', 'ranking.');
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
  bool(add, ranking, 'excludeSurrogate', 'ranking.');
  bool(add, ranking, 'dqCountsZero', 'ranking.');
}

function checkCards(add: Add, cardRules: unknown): void {
  if (!isObject(cardRules)) return add('cardRules', 'cardRules is required.');
  const cards = arr(add, cardRules, 'cards', 'cardRules.');
  if (cards.length === 0) add('cardRules.cards', 'cardRules needs at least one card.');
  const cardIds = new Set<string>();
  cards.forEach((c, i) => {
    if (!isObject(c) || typeof c.id !== 'string' || typeof c.label !== 'string') return add(`cardRules.cards[${i}]`, 'Each card needs an id and a label.');
    if (cardIds.has(c.id)) add(`cardRules.cards[${i}].id`, `Card "${c.id}" is used twice.`);
    cardIds.add(c.id);
  });
  num(add, cardRules, 'escalateCount', 'cardRules.', 1);
  bool(add, cardRules, 'carryForward', 'cardRules.');
  bool(add, cardRules, 'playoffAppliesToAlliance', 'cardRules.');
  arr(add, cardRules, 'clearAfter', 'cardRules.').forEach((l, i) => {
    if (!MATCH_LEVELS.includes(l as never)) add(`cardRules.clearAfter[${i}]`, `"${String(l)}" is not a match level.`);
  });
}

function checkSchedule(add: Add, s: unknown): void {
  if (!isObject(s)) return add('schedule', 'schedule is required.');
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

/** Count rows run in order with no gaps or overlaps, each with a playoff format. */
function checkAlliances(add: Add, a: unknown, playoffFormats: unknown): void {
  if (a === null) return;
  if (!isObject(a)) return add('alliances', 'alliances must be an object, or null when the program has no alliance play.');
  const formatSizes = new Set<unknown>(Array.isArray(playoffFormats) ? playoffFormats.map((f) => (isObject(f) ? f.alliances : undefined)) : []);
  num(add, a, 'size', 'alliances.', 1);
  num(add, a, 'picksPerAlliance', 'alliances.', 0);
  if (typeof a.size === 'number' && typeof a.picksPerAlliance === 'number' && a.picksPerAlliance !== a.size - 1) {
    add('alliances.picksPerAlliance', `An alliance of ${a.size} is a captain and ${a.size - 1} pick${a.size - 1 === 1 ? '' : 's'}.`);
  }
  for (const key of ['captainPromotion', 'declinedCannotBePicked', 'backups']) bool(add, a, key, 'alliances.');
  if (a.incompleteAlliances !== undefined && typeof a.incompleteAlliances !== 'boolean') add('alliances.incompleteAlliances', 'incompleteAlliances must be true or false when present.');
  if (a.selection !== undefined) {
    const s = a.selection;
    const seconds = (n: unknown): boolean => typeof n === 'number' && Number.isInteger(n) && n >= 0;
    if (!isObject(s) || !Array.isArray(s.pickSec) || s.pickSec.length === 0 || ![...s.pickSec, s.breakBeforeSec, s.breakSec].every(seconds) || typeof s.skippedCaptains !== 'boolean' || typeof s.captainInMiddle !== 'boolean') {
      add('alliances.selection', 'selection needs pickSec, breakBeforeSec, and breakSec in whole seconds, and skippedCaptains and captainInMiddle as true or false.');
    }
  }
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

/** Brackets reference only earlier matches and seeds within range. */
function checkPlayoffs(add: Add, p: Record<string, unknown>): void {
  const formatIds = new Set<string>();
  arr(add, p, 'playoffFormats', '').forEach((raw, i) => {
    if (!isObject(raw)) return;
    const path = `playoffFormats[${i}]`;
    if (typeof raw.id !== 'string' || raw.id.length === 0) add(`${path}.id`, 'Each playoff format needs an id.');
    else if (formatIds.has(raw.id)) add(`${path}.id`, `Playoff format "${raw.id}" is used twice.`);
    else formatIds.add(raw.id);
    if (!PLAYOFF_KINDS.includes(raw.kind as string)) add(`${path}.kind`, 'kind must be doubleElimination, singleElimination, or bestOf.');
    num(add, raw, 'alliances', `${path}.`, 2);
    const seen = new Set<string>();
    const seeds = new Set<number>();
    const alliances = typeof raw.alliances === 'number' ? raw.alliances : 0;
    const bracket = arr(add, raw, 'matches', `${path}.`);
    bracket.forEach((m, j) => {
      const matchPath = `${path}.matches[${j}]`;
      if (!isObject(m) || typeof m.id !== 'string') return add(matchPath, 'Each bracket match needs an id.');
      if (seen.has(m.id)) add(`${matchPath}.id`, `Bracket match "${m.id}" is used twice.`);
      if (m.ifNeeded === true && m.overtime !== true && bracket.slice(j + 1).some((x) => !isObject(x) || x.overtime !== true)) {
        add(`${matchPath}.ifNeeded`, 'Only the last match of a bracket is played if needed, and overtime after it.');
      }
      if (m.breakBeforeMin !== undefined) num(add, m, 'breakBeforeMin', `${matchPath}.`, 0);
      for (const side of ['red', 'blue'] as const) {
        const ref = m[side] as SlotRef | undefined;
        const slotPath = `${matchPath}.${side}`;
        if (ref && typeof ref === 'object' && 'seed' in ref && typeof ref.seed === 'number') seeds.add(ref.seed);
        if (!ref || typeof ref !== 'object') add(slotPath, 'Each bracket slot needs a seed, winnerOf, or loserOf.');
        else if ('seed' in ref && (ref.seed < 1 || ref.seed > alliances)) add(slotPath, `Seed ${ref.seed} is outside 1 to ${alliances}.`);
        else if ('winnerOf' in ref && !seen.has(ref.winnerOf)) add(slotPath, `"${ref.winnerOf}" is not an earlier match.`);
        else if ('loserOf' in ref && !seen.has(ref.loserOf)) add(slotPath, `"${ref.loserOf}" is not an earlier match.`);
      }
      seen.add(m.id);
    });
    finalsProblems(add, raw, bracket, path);
    for (let seed = 1; seed <= alliances; seed += 1) {
      if (!seeds.has(seed)) add(`${path}.matches`, `Alliance ${seed} never enters the bracket.`);
    }
  });
}
