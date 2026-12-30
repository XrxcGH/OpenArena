/**
 * The rules of one event: which values an event may set for itself, and the
 * season pack with those values laid over it. The timer, the scoring, the
 * rankings, the playoffs, and the screens all read the pack, so they follow
 * without knowing that anything was changed. An event that saved nothing gets
 * the very same pack object back.
 */

import type { Period, RankingPointRule, SeasonPack } from '@openarena/schemas';
import { withByes } from '../allinone/bracket-byes.js';
import { countsFoulsOnly } from '../allinone/crew.js';
import type { EventSettings } from '../event.js';
import { RESULT_SEC } from '../screen-times.js';

export type RuleValue = number | string;
/** Only what this event changed, by setting key. A key that is not here has the season's own value. */
export type EventRules = Readonly<Record<string, RuleValue>>;

/** A ranking bonus the event took away. */
export const GOAL_OFF = 'off';

export type SettingArea = 'times' | 'scoring' | 'alliances' | 'schedule' | 'playoffs' | 'screens';
export type SettingLock = 'lengths' | 'scoring' | 'selection' | 'schedule' | 'rest' | 'break' | 'pickClock' | 'foulRecord' | 'none';
export type SettingUnit = 'clock' | 'min' | 'points' | 'count';

export interface SettingDef {
  key: string;
  area: SettingArea;
  tab: string;
  label: string;
  help?: string;
  kind: 'number' | 'choice' | 'goal';
  unit?: SettingUnit;
  min?: number;
  max?: number;
  step?: number;
  choices?: Array<{ value: RuleValue; label: string }>;
  /** What the event has while it changed nothing: the pack's value. Null: the season has not published a number yet. */
  start: RuleValue | null;
  /** The official value to print beside it, in words. NONE: the season has no rule for it. */
  official: string;
  /** The official value to compare with. Null: there is none, so nothing here counts as changed from it. */
  officialValue: RuleValue | null;
  /** Every value the rules allow, when there are more than one. */
  officialValues?: readonly RuleValue[];
  lock: SettingLock;
  /** Kept in event.json, not in the rules of the log, because it was there first. */
  home?: 'event';
  /** The desk may change it without the admin sign-in, because it is needed while selection runs. */
  byDesk?: boolean;
  /** Playoff breaks: which bracket and which match. */
  break?: { formatId: string; matchId: string; alliances: number };
}

type Words = { label: string; help?: string };
/** Short names for the scores of the built-in games. A pack without one here shows its own label. */
const FIELD_WORDS: Record<string, Words> = {
  autoFuel: { label: 'FUEL IN AUTO' },
  teleopFuel: { label: 'FUEL IN TELEOP', help: 'In a HUB that is on' },
  autoTower: { label: 'CLIMB IN AUTO', help: '2 robots at most' },
  towerLevel: { label: 'CLIMB, EACH LEVEL', help: 'Level 3 scores it 3 times' },
  autoLeave: { label: 'LEAVE', help: 'In AUTO' },
  autoPark: { label: 'PARK IN AUTO' },
  autoTips: { label: 'HIVE TIP IN AUTO' },
  teleopTips: { label: 'HIVE TIP IN TELEOP' },
  cellElements: { label: 'PIECE LEFT IN THE CELL' },
  flowerElements: { label: 'PIECE IN A FLOWER' },
  flowerBottomNectar: { label: 'BOTTOM NECTAR' },
  gardenElements: { label: 'PIECE IN THE GARDEN' },
  teleopPark: { label: 'PARK AT THE END' },
  minorFouls: { label: 'MINOR FOUL', help: 'To the other alliance' },
  majorFouls: { label: 'MAJOR FOUL', help: 'To the other alliance' },
};
const GOAL_WORDS: Record<string, string> = { fuel: 'FUEL NEEDED', towerPoints: 'CLIMB (TOWER) POINTS NEEDED', swarm: 'LEAVE + PARK POINTS NEEDED', tips: 'TIPS NEEDED' };

const TIER_WORDS: Record<string, string> = { districtChampionship: 'DISTRICT CHAMP', regionalChampionship: 'REGIONAL CHAMP', firstChampionship: 'FIRST CHAMP' };
/** An event level as its season calls it. The first level is every event below the championships of that season. */
export const tierWords = (tiers: readonly string[], tier: string): string => (tier === 'standard' ? (tiers.includes('districtChampionship') ? 'REGIONAL OR DISTRICT' : 'ALL OTHER EVENTS') : (TIER_WORDS[tier] ?? tier.toUpperCase()));

export const clockWords = (sec: number): string => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

/** Does the event play this setting another way than the rules say? */
export const isChanged = (def: Pick<SettingDef, 'officialValue' | 'officialValues'>, value: RuleValue | null): boolean =>
  def.officialValue !== null && value !== def.officialValue && !(value !== null && def.officialValues?.includes(value));

/** A value as the pages print it. */
export function settingWords(def: Pick<SettingDef, 'unit' | 'choices'>, value: RuleValue | null): string {
  if (value === null) return 'NOT SET';
  if (value === GOAL_OFF && !def.choices) return 'NOT USED';
  if (def.choices) return def.choices.find((c) => c.value === value)?.label ?? String(value);
  if (typeof value !== 'number') return value;
  return def.unit === 'clock' ? clockWords(value) : def.unit === 'min' ? `${value} MIN` : String(value);
}

// ---------------------------------------------------------------------------
// Match lengths
// ---------------------------------------------------------------------------

const len = (p: Period): number => p.endSec - p.startSec;

interface Lengths {
  auto: Period | null;
  /** The stop between AUTO and TELEOP. */
  pause: Period | null;
  teleopSec: number;
  /** The periods that take the difference when TELEOP is longer or shorter. The other parts keep their length. */
  flex: Period[];
  fixedSec: number;
}

function lengthsOf(pack: Pick<SeasonPack, 'periods'>): Lengths | null {
  const autos = pack.periods.filter((p) => p.robotPhase === 'auto');
  const teleop = pack.periods.filter((p) => p.robotPhase === 'teleop');
  const pauses = pack.periods.filter((p) => p.robotPhase === null);
  if (autos.length > 1 || pauses.length > 1 || teleop.length === 0) return null;
  const shifts = teleop.filter((p) => /^shift\d+$/.test(p.id));
  const flex = shifts.length > 0 ? shifts : [teleop[0]!];
  const teleopSec = teleop.reduce((n, p) => n + len(p), 0);
  return { auto: autos[0] ?? null, pause: pauses[0] ?? null, teleopSec, flex, fixedSec: teleopSec - flex.reduce((n, p) => n + len(p), 0) };
}

/** The pack with other lengths. A sound on the edge of a period stays on that edge; one inside a period keeps its time to the period's end. */
function withLengths(pack: SeasonPack, rules: EventRules): SeasonPack {
  const l = lengthsOf(pack);
  const num = (key: string): number | null => (typeof rules[key] === 'number' ? (rules[key] as number) : null);
  const auto = num('match.autoSec');
  const pause = num('match.pauseSec');
  const teleop = num('match.teleopSec');
  if (!l || (auto === null && pause === null && teleop === null)) return pack;
  const each = teleop === null ? null : (teleop - l.fixedSec) / l.flex.length;
  const newLen = (p: Period): number => (p === l.auto && auto !== null ? auto : p === l.pause && pause !== null ? pause : each !== null && l.flex.includes(p) ? each : len(p));
  const edges = new Map<number, number>();
  const placed: Array<{ old: Period; now: Period }> = [];
  let at = 0;
  for (const p of pack.periods) {
    edges.set(p.startSec, at);
    const end = at + newLen(p);
    placed.push({ old: p, now: { ...p, startSec: at, endSec: end } });
    at = end;
  }
  edges.set(pack.periods.at(-1)!.endSec, at);
  const moved = (sec: number): number => {
    if (sec <= 0) return sec;
    const edge = edges.get(sec);
    if (edge !== undefined) return edge;
    const inside = placed.find((x) => sec > x.old.startSec && sec < x.old.endSec);
    return inside ? Math.max(inside.now.startSec, inside.now.endSec - (inside.old.endSec - sec)) : sec;
  };
  const periods = placed.map((x) => x.now).filter((p) => len(p) > 0);
  const kept = new Set(periods.map((p) => p.id));
  const skips = pack.clockAxis.skipsPeriods?.filter((id) => kept.has(id));
  const skipped = periods.filter((p) => skips?.includes(p.id)).reduce((n, p) => n + len(p), 0);
  return {
    ...pack,
    periods,
    clockAxis: { ...pack.clockAxis, playSeconds: at - skipped, ...(skips ? { skipsPeriods: skips } : {}) },
    sounds: pack.sounds.map((s) => (s.atSec === null ? s : { ...s, atSec: moved(s.atSec) })),
  };
}

// ---------------------------------------------------------------------------
// The pack of this event
// ---------------------------------------------------------------------------

const isFoul = (f: { tags?: string[] }): boolean => f.tags?.includes('foul') ?? false;

type Threshold = Extract<RankingPointRule, { when: 'threshold' }>;
const isGoal = (r: RankingPointRule): r is Threshold => r.when === 'threshold';
const goalAt = (r: Threshold, tier: string): number | null => (tier in r.atLeast ? r.atLeast[tier]! : r.atLeast.standard);

/** The season pack with this event's own values in it. The same object when the event changed nothing. */
export function packWithRules(pack: SeasonPack, rules: EventRules | undefined, tier = 'standard'): SeasonPack {
  if (!rules || Object.keys(rules).length === 0) return pack;
  const num = (key: string): number | null => (typeof rules[key] === 'number' ? (rules[key] as number) : null);
  const next = withLengths(pack, rules);
  const out: SeasonPack = {
    ...next,
    scoringSchema: { ...pack.scoringSchema, fields: pack.scoringSchema.fields.map((f) => (num(`points.${f.id}`) === null ? f : { ...f, points: num(`points.${f.id}`)! })) },
    ranking: {
      ...pack.ranking,
      rankingPointRules: pack.ranking.rankingPointRules.flatMap((r) => {
        const v = isGoal(r) ? rules[`goal.${r.id}`] : undefined;
        if (!isGoal(r) || v === undefined) return [r];
        if (v === GOAL_OFF) return [];
        if (typeof v !== 'number') return [r];
        return [{ ...r, atLeast: { ...r.atLeast, [tier]: v }, phrase: r.phrase.replace(new RegExp(`\\b${r.atLeast.standard}\\b`), String(v)) }];
      }),
    },
    schedule: { ...pack.schedule },
    alliances: pack.alliances ? { ...pack.alliances } : null,
    playoffFormats: pack.playoffFormats.map((f) =>
      f.matches.some((m) => num(`playoffs.break.${f.id}.${m.id}`) !== null)
        ? {
            ...f,
            matches: f.matches.map((m) => {
              const v = num(`playoffs.break.${f.id}.${m.id}`);
              if (v === null) return m;
              const { breakBeforeMin: _old, ...rest } = m;
              return v > 0 ? { ...rest, breakBeforeMin: v } : rest;
            }),
          }
        : f,
    ),
  };
  const size = num('selection.teamsPerAlliance');
  if (size !== null && out.alliances) {
    out.alliances.size = size;
    out.alliances.picksPerAlliance = size - 1;
    // Bigger alliances need more teams for the same bracket, so each count starts where its alliances can be filled.
    if (size > pack.alliances!.size) {
      const table = pack.alliances!.allianceCountByTeams;
      const from = (i: number): number => Math.max(table[i]![0], table[i]![2] * size);
      out.alliances.allianceCountByTeams = table.map(([, max, count], i) => [from(i), i + 1 < table.length ? from(i + 1) - 1 : Math.max(max, from(i)), count]);
      delete out.alliances.manualCountsWithoutBracket;
      out.alliances.playing = pack.alliances!.size;
    }
    // FRC: a fourth team on the alliance is its backup, so none is called from outside.
    if (size > 3) out.alliances.backups = false;
  }
  const each = num('schedule.matchesPerTeam');
  if (each !== null) {
    out.schedule.matchesPerTeamDefault = each;
    if (!out.schedule.matchesPerTeamOptions.includes(each)) out.schedule.matchesPerTeamOptions = [...out.schedule.matchesPerTeamOptions, each].sort((a, b) => a - b);
  }
  const rest = num('schedule.restMin');
  if (rest !== null) out.schedule.minTurnaroundMin = rest;
  const playoffRest = num('playoffs.restMin');
  // A season with one rest for the whole event: its playoff rest is that one, whatever the schedule's was changed to.
  if (playoffRest !== null || rest !== null) out.schedule.playoffMinTurnaroundMin = playoffRest ?? pack.schedule.playoffMinTurnaroundMin ?? pack.schedule.minTurnaroundMin;
  // It no longer is the pack the digest was made for.
  delete out.digest;
  return out;
}

// ---------------------------------------------------------------------------
// The list of settings
// ---------------------------------------------------------------------------

const ON_OFF = [
  { value: 'on', label: 'ON' },
  { value: 'off', label: 'OFF' },
];

/** What the event saves of each foul: `full` or `countOnly`. */
export const FOUL_RECORD = 'crew.foulRecord';
export const foulRecordOf = (rules: EventRules | undefined): 'full' | 'countOnly' => (rules?.[FOUL_RECORD] === 'countOnly' ? 'countOnly' : 'full');

/** Seconds the next pick clock may wait before it starts by itself. */
const AUTO_START = [5, 10, 15, 20, 30];

/** Who picks when, the rule about skipped captains, and the pick clock. Read back by selectionSettings(). */
function selectionDefs(pack: SeasonPack, own: number): SettingDef[] {
  const s = pack.alliances!.selection;
  const defs: SettingDef[] = [];
  // Alliances may have one team more than the season's, so that round is here too.
  const rounds = Array.from({ length: own }, (_, i) => ({ n: i + 1, help: i === own - 1 ? `With ${own + 1} teams in an alliance` : undefined }));
  const choice = (key: string, tab: string, label: string, help: string | undefined, choices: SettingDef['choices'], start: RuleValue, official: string | null, lock: SettingLock): void => {
    defs.push({ key: `selection.${key}`, area: 'alliances', tab, label, ...(help ? { help } : {}), kind: 'choice', choices: choices!, start, official: official ?? 'NONE', officialValue: official === null ? null : start, lock, ...(lock === 'pickClock' ? { byDesk: true } : {}) });
  };
  const time = (key: string, label: string, help: string | undefined, start: number, min: number, max: number, step: number, ruled: boolean): void => {
    defs.push({ key: `selection.${key}`, area: 'alliances', tab: 'PICK CLOCK', label, ...(help ? { help } : {}), kind: 'number', unit: 'clock', min, max, step, start, official: ruled ? clockWords(start) : 'NONE', officialValue: ruled ? start : null, lock: 'pickClock', byDesk: true });
  };
  // The manuals turn the order around in round 2 only.
  for (const { n, help } of rounds) choice(`order${n}`, 'ALLIANCES', `ROUND ${n} STARTS WITH`, help, [{ value: 'first', label: 'ALLIANCE 1' }, { value: 'last', label: 'THE LAST' }], n === 2 ? 'last' : 'first', n === 2 ? 'THE LAST' : 'ALLIANCE 1', 'selection');
  const may = s?.skippedCaptains ?? true;
  choice('skippedCaptains', 'ALLIANCES', 'SKIPPED MAY INVITE A SKIPPED CAPTAIN', 'A captain below it that was skipped too', [{ value: 'off', label: 'NO' }, { value: 'on', label: 'YES' }], may ? 'on' : 'off', may ? 'YES' : 'NO', 'selection');

  choice('clock', 'PICK CLOCK', 'PICK CLOCK', undefined, ON_OFF, s ? 'on' : 'off', s ? 'ON' : 'OFF', 'pickClock');
  for (const { n, help } of rounds) time(`pickSec${n}`, `ROUND ${n}, EACH PICK`, help, s?.pickSec[n - 1] ?? [45, 60, 60][n - 1] ?? 60, 5, 600, 5, s?.pickSec[n - 1] !== undefined);
  time('breakBeforeSec', 'BREAK BEFORE SELECTION', undefined, s?.breakBeforeSec ?? 0, 0, 3600, 60, s !== undefined);
  time('breakSec', 'BREAK BETWEEN ROUNDS', undefined, s?.breakSec ?? 0, 0, 3600, 30, s !== undefined);
  time('warnSec', 'WARNING, TIME LEFT', undefined, 5, 0, 60, 5, false);
  choice('sound', 'PICK CLOCK', 'WARNING SOUND', 'On the audience screen, after one click on it', ON_OFF, 'on', null, 'pickClock');
  choice('autoSec', 'PICK CLOCK', 'NEXT CLOCK STARTS', undefined, [{ value: 'hand', label: 'BY HAND' }, ...AUTO_START.map((n) => ({ value: n, label: `AFTER ${n} S` }))], 'hand', null, 'pickClock');
  return defs;
}

/** Seconds a result may stay on the big screens. */
export const RESULT_SECS = [15, 20, 30, 45, 60, 90, 120];
/** A result that stays until the next match. Other things wait RESULT_SEC for it. */
const UNTIL_NEXT = 'untilNext';
/** Seconds before its start that a loaded match may take the big screen. */
export const LEAD_SECS = [45, 90, 120, 180, 300];

/** Every setting this event has, in page order. `pack` is the season's own pack, not the event's. Only settings something reads are here. */
export function settingDefs(pack: SeasonPack, settings: Pick<EventSettings, 'eventTier'>): SettingDef[] {
  const tier = settings.eventTier || 'standard';
  const defs: SettingDef[] = [];
  const number = (key: string, area: SettingArea, tab: string, words: Words, unit: SettingUnit, start: number, min: number, max: number, lock: SettingLock, more: Partial<SettingDef> = {}): void => {
    defs.push({ key, area, tab, ...words, kind: 'number', unit, min, max, step: 1, start, official: settingWords({ unit }, start), officialValue: start, lock, ...more });
  };

  const l = lengthsOf(pack);
  if (l) {
    if (l.auto) number('match.autoSec', 'times', 'TIMES', { label: 'AUTO' }, 'clock', len(l.auto), 5, 60, 'lengths');
    if (l.pause) number('match.pauseSec', 'times', 'TIMES', { label: 'PAUSE AFTER AUTO', help: pack.sounds.some((s) => s.id === 'pickUp') ? 'Drivers pick up controllers' : 'Before TELEOP starts' }, 'clock', len(l.pause), 0, 30, 'lengths');
    const n = l.flex.length;
    const min = l.fixedSec + 10 * n;
    const parts = n > 1 ? `Changes the ${n} shifts, ${n} s a step` : l.fixedSec > 0 ? `The last ${clockWords(l.fixedSec)} stays as it is` : 'All of driver control';
    number('match.teleopSec', 'times', 'TIMES', { label: 'TELEOP', help: parts }, 'clock', l.teleopSec, min, l.fixedSec + Math.floor((300 - l.fixedSec) / n) * n, 'lengths', { step: n });
  }

  const scored = pack.scoringSchema.fields.filter((f) => f.points !== 0);
  // A pack of one field takes the alliance's score as it stands, so there is no worth to set.
  const fields = scored.length > 1 ? scored : [];
  const points = (list: typeof fields): void => {
    for (const f of list) number(`points.${f.id}`, 'scoring', isFoul(f) ? 'FOULS' : 'GAME POINTS', FIELD_WORDS[f.id] ?? { label: f.label.toUpperCase() }, 'points', f.points, 0, 100, 'scoring');
  };
  points(fields.filter((f) => !isFoul(f)));

  if (pack.eventTiers.length > 1) {
    defs.push({ key: 'event.tier', area: 'scoring', tab: 'RANKING BONUS', label: 'EVENT LEVEL', kind: 'choice', choices: pack.eventTiers.map((t) => ({ value: t, label: tierWords(pack.eventTiers, t) })), start: 'standard', official: 'NONE', officialValue: null, lock: 'scoring', home: 'event' });
  }
  for (const r of pack.ranking.rankingPointRules.filter(isGoal)) {
    const start = goalAt(r, tier);
    const agg = pack.scoringSchema.aggregates.find((a) => a.id === r.aggregate);
    defs.push({
      key: `goal.${r.id}`, area: 'scoring', tab: 'RANKING BONUS', label: r.label.toUpperCase(), help: GOAL_WORDS[r.aggregate] ?? `${(agg?.label ?? r.aggregate).toUpperCase()} NEEDED`,
      kind: 'goal', unit: 'count', min: 1, max: 9999, step: 1, start, official: start === null ? 'NOT YET PUBLISHED' : String(start), officialValue: start, lock: 'scoring',
    });
  }

  points(fields.filter(isFoul));
  if (countsFoulsOnly(pack.programId) && fields.some(isFoul)) {
    defs.push({ key: FOUL_RECORD, area: 'scoring', tab: 'FOULS', label: 'FOUL RECORD', help: 'With a referee crew', kind: 'choice', choices: [{ value: 'full', label: 'EVERY DETAIL' }, { value: 'countOnly', label: 'ONLY HOW MANY' }], start: 'full', official: 'NONE', officialValue: null, lock: 'foulRecord' });
  }

  if (pack.alliances) {
    const own = pack.alliances.size;
    const sizes = [own, own + 1];
    // Both manuals give an alliance one team more at the FIRST Championship.
    const official = tier === 'firstChampionship' ? own + 1 : own;
    defs.push({ key: 'selection.teamsPerAlliance', area: 'alliances', tab: 'ALLIANCES', label: 'TEAMS IN AN ALLIANCE', help: 'With the captain', kind: 'choice', unit: 'count', choices: sizes.map((n) => ({ value: n, label: String(n) })), start: own, official: String(official), officialValue: official, lock: 'selection' });
    const counts = [...new Set(withByes(pack).playoffFormats.map((f) => f.alliances))].filter((c) => c >= 2).sort((a, b) => a - b);
    if (counts.length > 1) {
      defs.push({ key: 'selection.allianceCount', area: 'alliances', tab: 'ALLIANCES', label: 'ALLIANCES', help: 'BY TEAMS: the count the rules give', kind: 'choice', choices: [{ value: 'auto', label: 'BY TEAMS' }, ...counts.map((c) => ({ value: c, label: String(c) }))], start: 'auto', official: 'BY TEAMS', officialValue: 'auto', lock: 'selection', home: 'event' });
    }
    defs.push(...selectionDefs(pack, own));
  }

  const s = pack.schedule;
  // A manual that sets the number gives one or two. A longer list is only what the schedule offers.
  const ruled = s.matchesPerTeamOptions.length <= 2;
  number('schedule.matchesPerTeam', 'schedule', 'MATCHES', { label: 'MATCHES FOR EACH TEAM' }, 'count', s.matchesPerTeamDefault, s.surrogateMatchIndex ?? 1, 20, 'schedule', { official: ruled ? s.matchesPerTeamOptions.join(' OR ') : 'NONE', officialValue: ruled ? s.matchesPerTeamDefault : null, ...(ruled ? { officialValues: s.matchesPerTeamOptions } : {}) });
  number('schedule.restMin', 'schedule', 'MATCHES', { label: 'REST BETWEEN MATCHES', help: 'For every team' }, 'min', s.minTurnaroundMin, 0, 60, 'schedule');

  if (pack.playoffFormats.length > 0) {
    number('playoffs.restMin', 'playoffs', 'TIMES', { label: 'PLAYOFF REST', help: 'Before the next match of an alliance' }, 'min', s.playoffMinTurnaroundMin ?? s.minTurnaroundMin, 0, 60, 'rest');
    for (const f of pack.playoffFormats) {
      for (const m of f.matches) {
        if (m.breakBeforeMin === undefined || m.overtime) continue;
        number(`playoffs.break.${f.id}.${m.id}`, 'playoffs', 'BREAKS', { label: `BEFORE ${m.label.replace(/\s*\(.*\)/, '').toUpperCase()}`, ...(m.ifNeeded ? { help: 'If it is needed' } : {}) }, 'min', m.breakBeforeMin, 0, 60, 'break', { break: { formatId: f.id, matchId: m.id, alliances: f.alliances } });
      }
    }
  }

  const screen = (key: string, label: string, help: string, choices: SettingDef['choices'], start: RuleValue): void => {
    defs.push({ key, area: 'screens', tab: 'SCREENS', label, help, kind: 'choice', choices: choices!, start, official: 'NONE', officialValue: null, lock: 'none', home: 'event' });
  };
  screen('screens.theme', 'COLORS', 'Of the big screens', [{ value: 'iris', label: 'IRIS' }, { value: 'graphite', label: 'GRAPHITE' }], 'iris');
  screen('screens.result', 'A RESULT STAYS', 'On the big screens', [...RESULT_SECS.map((n) => ({ value: n, label: clockWords(n) })), { value: UNTIL_NEXT, label: 'UNTIL THE NEXT MATCH' }], RESULT_SEC);
  screen('screens.lead', 'A LOADED MATCH SHOWS', 'On the big screens, before its start', [{ value: 'atOnce', label: 'AT ONCE' }, ...LEAD_SECS.map((n) => ({ value: n, label: `${clockWords(n)} BEFORE` }))], 'atOnce');
  screen('screens.credit', 'OPENARENA CREDIT', 'A small line on the screens', ON_OFF, 'on');
  screen('screens.pitList', 'PIT LIST', 'Anyone can see where a team is', ON_OFF, 'off');
  return defs;
}

/** What event.json says for a setting that lives there. */
export function eventValue(key: string, s: Partial<EventSettings>): RuleValue {
  if (key === 'event.tier') return s.eventTier || 'standard';
  if (key === 'selection.allianceCount') return s.allianceCount ?? 'auto';
  if (key === 'screens.theme') return s.eventTheme ?? 'iris';
  if (key === 'screens.credit') return s.groundworkCredit === false ? 'off' : 'on';
  if (key === 'screens.result') return s.resultUntilNext === true ? UNTIL_NEXT : (s.resultSec ?? RESULT_SEC);
  if (key === 'screens.lead') return s.screenLeadSec ?? 'atOnce';
  return s.pitList === true ? 'on' : 'off';
}

/** The change to event.json that sets it. */
export function eventPatch(key: string, value: RuleValue): Partial<EventSettings> {
  if (key === 'event.tier') return { eventTier: String(value) };
  if (key === 'selection.allianceCount') return { allianceCount: typeof value === 'number' ? value : null };
  if (key === 'screens.theme') return { eventTheme: value as 'iris' | 'graphite' };
  if (key === 'screens.credit') return { groundworkCredit: value === 'on' };
  if (key === 'screens.result') return value === UNTIL_NEXT ? { resultSec: RESULT_SEC, resultUntilNext: true } : { resultSec: Number(value), resultUntilNext: false };
  if (key === 'screens.lead') return { screenLeadSec: typeof value === 'number' ? value : null };
  return { pitList: value === 'on' };
}

/** Why this value cannot be saved, or null. Every page and every request is checked by this. */
export function settingProblem(def: SettingDef, value: unknown): string | null {
  if (def.choices) return def.choices.some((c) => c.value === value) ? null : `${def.label}: CHOOSE ${def.choices.map((c) => c.label).join(' OR ')}`;
  if (def.kind === 'goal' && value === GOAL_OFF) return null;
  if (typeof value !== 'number' || !Number.isInteger(value)) return `${def.label}: TYPE A WHOLE NUMBER`;
  const show = (n: number) => settingWords(def, n);
  if (def.kind === 'goal' && value < 1) return `${def.label}: AT LEAST 1. PRESS REMOVE TO TAKE THE BONUS AWAY`;
  if (value < def.min! || value > def.max!) return `${def.label}: ${show(def.min!)} TO ${show(def.max!)}`;
  const step = def.step ?? 1;
  const over = (value - def.min!) % step;
  if (over !== 0) return `${def.label}: USE ${show(value - over)} OR ${show(value - over + step)}`;
  return null;
}
