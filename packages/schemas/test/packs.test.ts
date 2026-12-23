import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_PACK_FILES,
  BUILTIN_PROFILE_FILES,
  matchLengthSec,
  packDigest,
  periodAt,
  robotPhaseTimes,
  validatePack,
  validatePackForProfile,
  type ProgramProfile,
  type SeasonPack,
} from '../src/index.js';

const load = (path: string) => JSON.parse(readFileSync(new URL(`../data/${path}`, import.meta.url), 'utf8'));
const profiles = Object.fromEntries(
  BUILTIN_PROFILE_FILES.map((f) => {
    const p = load(`profiles/${f}`) as ProgramProfile;
    return [p.programId, p];
  }),
) as Record<string, ProgramProfile>;
const packs = Object.fromEntries(
  BUILTIN_PACK_FILES.map((f) => {
    const p = load(`packs/${f}`) as SeasonPack;
    return [p.packId, p];
  }),
) as Record<string, SeasonPack>;
const biobuzz = () => load('packs/ftc-2026-27-biobuzz.json') as Record<string, any>;
const messages = (pack: unknown) => validatePack(pack).map((p) => `${p.path}: ${p.message}`);

describe('every built-in pack', () => {
  it.each(BUILTIN_PACK_FILES)('%s validates against its program profile', (file) => {
    const pack = load(`packs/${file}`) as SeasonPack;
    const profile = profiles[pack.programId];
    expect(profile, `no profile for ${pack.programId}`).toBeDefined();
    expect(validatePackForProfile(pack, profile!)).toEqual([]);
  });

  it.each(BUILTIN_PACK_FILES)('%s carries a current digest', (file) => {
    const pack = load(`packs/${file}`) as SeasonPack;
    expect(pack.digest).toBe(packDigest(pack));
  });

  it('has unique pack ids', () => {
    expect(Object.keys(packs)).toHaveLength(BUILTIN_PACK_FILES.length);
  });

  it('stores both season numbers explicitly', () => {
    for (const pack of Object.values(packs)) {
      expect(pack.seasonNumbers.startYear).toBeGreaterThan(2000);
      expect(pack.seasonNumbers.endYear).toBe(pack.seasonNumbers.startYear + 1);
    }
  });

  it('points each profile default at a pack for that program', () => {
    for (const profile of Object.values(profiles)) {
      if (!profile.defaultPackId) continue;
      const pack = packs[profile.defaultPackId];
      expect(pack, profile.defaultPackId).toBeDefined();
      expect(pack!.programId).toBe(profile.programId);
    }
    expect(profiles.ftc!.defaultPackId).toBe('ftc-2026-27-biobuzz');
    expect(profiles.fictional!.defaultPackId).toBe('fictional-demo');
  });

  it('refuses a pack for another program', () => {
    const problems = validatePackForProfile(packs['fictional-demo'], profiles.ftc!);
    expect(problems.map((p) => p.path)).toContain('programId');
  });
});

describe('the FTC 2026-27 pack', () => {
  const pack = () => packs['ftc-2026-27-biobuzz']!;

  it('is a real season pack with both FTC season numbers', () => {
    expect(pack().fictional).toBe(false);
    expect(pack().seasonLabel).toBe('2026-27');
    expect(pack().seasonNumbers.bySource).toEqual({ ftcevents: 2026, ftclive: 2027 });
    expect(pack().manualVersion).toMatch(/Team Update 14/);
  });

  it('times AUTO, the transition, and TELEOP on the wall clock', () => {
    expect(matchLengthSec(pack())).toBe(158);
    expect(periodAt(pack(), 0)?.id).toBe('auto');
    expect(periodAt(pack(), 29.999)?.id).toBe('auto');
    expect(periodAt(pack(), 30)?.id).toBe('transition');
    expect(periodAt(pack(), 30)?.poweredMovement).toBe(false);
    expect(periodAt(pack(), 38)?.id).toBe('teleop');
    expect(periodAt(pack(), 98)?.id).toBe('flowers');
    expect(periodAt(pack(), 158)).toBeNull();
    const phases = pack().periods.map((p) => p.robotPhase);
    expect(phases).toEqual(['auto', null, 'teleop', 'teleop']);
  });

  it('gives robot control its phase times from the periods', () => {
    expect(robotPhaseTimes(pack())).toEqual({ autoEndSec: 30, teleopStartSec: 38, matchEndSec: 158 });
    expect(robotPhaseTimes(packs['fictional-demo']!)).toEqual({ autoEndSec: 15, teleopStartSec: 15, matchEndSec: 150 });
    expect(robotPhaseTimes({ periods: [{ id: 'play', label: 'Play', startSec: 0, endSec: 60, robotPhase: null }] })).toEqual({
      autoEndSec: null,
      teleopStartSec: null,
      matchEndSec: 60,
    });
  });

  it('counts the displayed clock down over 2:30 of play, skipping the transition', () => {
    expect(pack().clockAxis).toEqual({ direction: 'down', zeroAt: 'matchEnd', playSeconds: 150, skipsPeriods: ['transition'] });
  });

  it('cues sounds on the period boundaries', () => {
    const at = Object.fromEntries(pack().sounds.map((s) => [s.id, s.atSec]));
    expect(at).toEqual({
      countdown: -3,
      start: 0,
      autoEnd: 30,
      pickUp: 30,
      teleopStart: 38,
      flowersOpen: 98,
      final20: 138,
      end: 158,
      abort: null,
    });
    const boundaries = new Set(pack().periods.flatMap((p) => [p.startSec, p.endSec]));
    for (const id of ['start', 'autoEnd', 'teleopStart', 'flowersOpen', 'end']) expect(boundaries.has(at[id] as number)).toBe(true);
    expect(pack().sounds.every((s) => s.assetRef === null)).toBe(true);
  });

  it('puts two teams on each alliance in stations red1, red2, blue1, blue2', () => {
    expect(pack().stations).toEqual(['red1', 'red2', 'blue1', 'blue2']);
    expect(pack().alliances?.size).toBe(2);
    expect(pack().alliances?.backups).toBe(false);
  });

  it('scores the published point values', () => {
    const points = Object.fromEntries(pack().scoringSchema.fields.map((f) => [f.id, f.points]));
    expect(points).toEqual({
      autoLeave: 3,
      autoPark: 5,
      autoTips: 20,
      teleopTips: 20,
      cellElements: 2,
      flowerOwner: 0,
      flowerElements: 2,
      flowerBottomNectar: 5,
      gardenElements: 1,
      teleopPark: 5,
      minorFouls: 5,
      majorFouls: 20,
    });
    const fouls = pack().scoringSchema.fields.filter((f) => f.tags?.includes('foul'));
    expect(fouls.map((f) => [f.id, f.credit.to, f.entry])).toEqual([
      ['minorFouls', 'opponent', 'headReferee'],
      ['majorFouls', 'opponent', 'headReferee'],
    ]);
  });

  it('enters FLOWERS once per FLOWER on a shared panel, not per alliance', () => {
    const flowers = pack().scoringSchema.fields.filter((f) => f.id.startsWith('flower'));
    expect(flowers.every((f) => f.scope === 'field' && f.instances === 4)).toBe(true);
  });

  it('cites a rule for every scoring field', () => {
    for (const f of pack().scoringSchema.fields) expect(f.ruleRef, f.id).toMatch(/Competition Manual/);
  });

  it('has the ranking point rules with thresholds by event tier', () => {
    const rules = pack().ranking.rankingPointRules;
    expect(rules.map((r) => [r.id, r.rp])).toEqual([
      ['win', 3],
      ['tie', 1],
      ['swarm', 1],
      ['pollinator1', 1],
      ['pollinator2', 1],
    ]);
    const swarm = rules.find((r) => r.id === 'swarm');
    expect(swarm?.when === 'threshold' && swarm.atLeast).toEqual({ standard: 16, regionalChampionship: 16, firstChampionship: null });
    expect(pack().ranking.method).toBe('averageRp');
  });

  it('sorts by the five keys in manual order', () => {
    expect(pack().ranking.tiebreakers.map((t) => t.id)).toEqual(['rankingScore', 'avgNoFouls', 'avgTips', 'avgAuto', 'random']);
    expect(pack().ranking.excludeSurrogate).toBe(true);
    expect(pack().ranking.dqCountsZero).toBe(true);
  });

  it('has a double-elimination bracket for every alliance count', () => {
    const sizes = pack().playoffFormats.map((f) => f.alliances).sort((a, b) => a - b);
    expect(sizes).toEqual([2, 4, 6, 8]);
    expect(pack().alliances?.allianceCountByTeams.map((r) => r[2])).toEqual([2, 4, 6, 8]);
  });

  it('lists its open readings for the approval sheet', () => {
    expect(pack().openItems?.length).toBeGreaterThan(3);
  });
});

describe('the fictional demo pack', () => {
  const pack = () => packs['fictional-demo']!;

  it('belongs to the fictional program and is marked fictional', () => {
    expect(pack().programId).toBe('fictional');
    expect(pack().fictional).toBe(true);
    expect(pack().gameName).toMatch(/fictional/);
  });

  it('exercises shapes the FTC pack does not: a count-up clock, total RP, and other tiebreaker kinds', () => {
    expect(pack().clockAxis.direction).toBe('up');
    expect(pack().ranking.method).toBe('totalRp');
    expect(new Set(pack().ranking.tiebreakers.map((t) => t.key.kind))).toEqual(new Set(['rankingScore', 'total', 'max', 'average', 'random']));
    expect(pack().playoffFormats.map((f) => f.kind)).toContain('singleElimination');
  });
});

describe('pack validation, new checks', () => {
  it('refuses a clock that does not add up', () => {
    const pack = biobuzz();
    pack.clockAxis.playSeconds = 158;
    expect(messages(pack).some((m) => m.startsWith('clockAxis.playSeconds') && m.includes('add up to 150 s'))).toBe(true);
    pack.clockAxis.skipsPeriods = ['nope'];
    expect(messages(pack).some((m) => m.includes('"nope" is not a period'))).toBe(true);
  });

  it('refuses a sound outside the match', () => {
    const pack = biobuzz();
    pack.sounds[1].atSec = 200;
    expect(messages(pack).some((m) => m.includes('falls outside the match'))).toBe(true);
  });

  it('refuses stations that do not fit the profile', () => {
    const pack = biobuzz();
    pack.stations = ['red1', 'blue1', 'blue2', 'green1'];
    const problems = validatePackForProfile(pack, profiles.ftc!).map((p) => p.message);
    expect(problems.some((m) => m.includes('"green1" does not start with a side id'))).toBe(true);
    expect(problems.some((m) => m.includes('Side "red" has 1 stations'))).toBe(true);
  });

  it('refuses an aggregate that selects a tag no field has', () => {
    const pack = biobuzz();
    pack.scoringSchema.aggregates[5].select = [{ tag: 'tipz' }];
    expect(messages(pack).some((m) => m.includes('No scoring field has the tag "tipz"'))).toBe(true);
  });

  it('refuses a threshold for an unknown event tier', () => {
    const pack = biobuzz();
    pack.ranking.rankingPointRules[2].atLeast.premier = 20;
    expect(messages(pack).some((m) => m.includes('"premier" is not one of this pack'))).toBe(true);
  });

  it('refuses duplicate rule ids and a random key that is not last', () => {
    const pack = biobuzz();
    pack.ranking.rankingPointRules[4].id = 'pollinator1';
    const [random] = pack.ranking.tiebreakers.splice(4, 1);
    pack.ranking.tiebreakers.splice(2, 0, random);
    const all = messages(pack);
    expect(all.some((m) => m.includes('"pollinator1" is used twice'))).toBe(true);
    expect(all.some((m) => m.includes('random draw must be the last'))).toBe(true);
  });

  it('refuses a ranking that does not start with the ranking score', () => {
    const pack = biobuzz();
    pack.ranking.tiebreakers.reverse();
    expect(messages(pack).some((m) => m.includes('first sort key must be the ranking score'))).toBe(true);
  });

  it('refuses bad card, schedule, and alliance rules', () => {
    const pack = biobuzz();
    pack.cardRules.clearAfter = ['qualifiers'];
    pack.schedule.matchesPerTeamDefault = 7;
    pack.schedule.surrogateMatchIndex = 9;
    pack.alliances.picksPerAlliance = 2;
    pack.alliances.allianceCountByTeams[1] = [12, 20, 4];
    const all = messages(pack);
    expect(all.some((m) => m.includes('"qualifiers" is not a match level'))).toBe(true);
    expect(all.some((m) => m.includes('default matches per team must be one of the options'))).toBe(true);
    expect(all.some((m) => m.includes('surrogateMatchIndex must be null or a match number from 1 to 5'))).toBe(true);
    expect(all.some((m) => m.includes('a captain and 1 pick'))).toBe(true);
    expect(all.some((m) => m.includes('must start at 11 teams'))).toBe(true);
  });

  it('refuses an alliance count with no playoff format', () => {
    const pack = biobuzz();
    pack.playoffFormats = pack.playoffFormats.filter((f: { alliances: number }) => f.alliances !== 6);
    expect(messages(pack).some((m) => m.includes('No playoff format is for 6 alliances'))).toBe(true);
  });

  it('refuses a bracket that leaves a seed out or plays an early match if needed', () => {
    const pack = biobuzz();
    pack.playoffFormats[1].matches[0].blue = { seed: 1 };
    pack.playoffFormats[1].matches[2].ifNeeded = true;
    const all = messages(pack);
    expect(all.some((m) => m.includes('Alliance 4 never enters the bracket'))).toBe(true);
    expect(all.some((m) => m.includes('Only the last match of a bracket'))).toBe(true);
  });

  it('refuses finals that cannot end the way the format says', () => {
    const with4 = (change: (f: { finals?: unknown; matches: Array<Record<string, unknown>> }) => void) => {
      const pack = biobuzz();
      change(pack.playoffFormats.find((f: { id: string }) => f.id === 'double-4'));
      return messages(pack);
    };
    expect(with4((f) => { delete f.finals; }).some((m) => m.includes('finals must say when they end'))).toBe(true);
    expect(with4((f) => { f.finals = { endsWhen: 'twoWins' }; }).some((m) => m.includes('Finals to two wins need three finals'))).toBe(true);
    expect(with4((f) => { delete f.matches.at(-1)!.ifNeeded; }).some((m) => m.includes('one final and one more if needed'))).toBe(true);
    expect(with4((f) => { f.finals = { endsWhen: 'twoWins', tiesStand: true }; }).some((m) => m.includes('three overtime matches'))).toBe(true);
  });

  it('refuses a playoff tiebreaker on an aggregate the pack does not have', () => {
    const pack = biobuzz();
    pack.playoffTiebreakers = [{ id: 'x', label: 'x points', aggregate: 'nope' }];
    expect(messages(pack).some((m) => m.includes('"nope" is not an aggregate'))).toBe(true);
  });

  it('refuses a digest that does not match after an edit', () => {
    const pack = biobuzz();
    pack.scoringSchema.fields[0].points = 4;
    expect(messages(pack).some((m) => m.startsWith('digest:'))).toBe(true);
    delete pack.digest;
    expect(validatePack(pack)).toEqual([]);
  });
});
