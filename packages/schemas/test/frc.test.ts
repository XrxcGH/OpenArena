import { describe, expect, it } from 'vitest';
import {
  matchLengthSec,
  packDigest,
  periodAt,
  robotPhaseTimes,
  validatePackForProfile,
  validateProfile,
  type ProgramProfile,
  type SeasonPack,
} from '../src/index.js';
import { load, text } from './data.js';

const frc = () => load('profiles/frc.json') as ProgramProfile;
const FRC_PACKS = ['frc-2026-rebuilt.json', 'frc-2026-alliance-score.json'];
const rebuilt = () => load('packs/frc-2026-rebuilt.json') as SeasonPack;
const allianceScore = () => load('packs/frc-2026-alliance-score.json') as SeasonPack;

describe('both FRC packs', () => {
  it.each(FRC_PACKS)('%s validates against the FRC profile', (file) => {
    expect(validatePackForProfile(load(`packs/${file}`), frc())).toEqual([]);
  });

  it.each(FRC_PACKS)('%s carries a current digest', (file) => {
    const pack = load(`packs/${file}`) as SeasonPack;
    expect(pack.digest).toBe(packDigest(pack));
  });

  it.each(FRC_PACKS)('%s puts 3 teams on each alliance, with a captain and 2 picks', (file) => {
    const pack = load(`packs/${file}`) as SeasonPack;
    expect(pack.programId).toBe('frc');
    expect(pack.stations).toEqual(['red1', 'red2', 'red3', 'blue1', 'blue2', 'blue3']);
    expect(pack.alliances?.size).toBe(3);
    expect(pack.alliances?.picksPerAlliance).toBe(2);
    expect(pack.alliances?.backups).toBe(true);
  });

  it.each(FRC_PACKS)('%s names all of TELEOP in a score, and the first shift on the clock', (file) => {
    const teleop = (load(`packs/${file}`) as SeasonPack).periods.find((p) => p.id === 'teleop');
    expect(teleop).toMatchObject({ label: 'TELEOP, transition shift', scoreLabel: 'TELEOP' });
    expect(validatePackForProfile({ ...rebuilt(), digest: undefined, periods: rebuilt().periods.map((p) => ({ ...p, scoreLabel: '' })) }, frc())).not.toEqual([]);
  });

  it('share the REBUILT timing, sounds, and alliance rules', () => {
    const a = rebuilt();
    const b = allianceScore();
    for (const key of ['periods', 'clockAxis', 'sounds', 'stations', 'cardRules', 'schedule', 'alliances', 'playoffFormats', 'seasonNumbers'] as const) {
      expect(b[key], key).toEqual(a[key]);
    }
  });
});

/** The rest an alliance gets before a playoff match: FRC manual 10.6.2 and G208, FTC manual T406. */
const PLAYOFF_REST = { 'frc-2026-rebuilt': 15, 'frc-2026-alliance-score': 15, 'ftc-2026-27-biobuzz': 8 };

describe('the REBUILT 2026 pack', () => {
  it('says how the HUBs take turns: the alliance with more AUTO FUEL is inactive first, and a tie is picked by the field', () => {
    expect(rebuilt().goalShifts).toEqual({ goal: 'HUB', periods: ['shift1', 'shift2', 'shift3', 'shift4'], countField: 'autoFuel', inactiveFirst: 'most', onTie: 'fieldPicks', graceSec: 3, ruleRef: 'Game Manual 6.4.1 and 6.5' });
    // Without a count of AUTO FUEL a person says it.
    expect(allianceScore().goalShifts?.countField).toBeUndefined();
    const wrong = (change: object) => validatePackForProfile({ ...rebuilt(), digest: undefined, goalShifts: { ...rebuilt().goalShifts, ...change } }, frc()).filter((p) => p.path.startsWith('goalShifts')).map((p) => p.path);
    expect(wrong({})).toEqual([]);
    expect(wrong({ periods: ['shift1', 'shift9'] })).toEqual(['goalShifts.periods[1]']);
    expect(wrong({ periods: [] })).not.toEqual([]);
    expect(wrong({ countField: 'towerLevel' })).toEqual(['goalShifts.countField']);
    expect(wrong({ inactiveFirst: 'red' })).toEqual(['goalShifts.inactiveFirst']);
    expect(wrong({ onTie: 'red' })).toEqual(['goalShifts.onTie']);
    expect(wrong({ graceSec: -1 })).toEqual(['goalShifts.graceSec']);
  });

  it.each(Object.entries(PLAYOFF_REST))('%s gives an alliance the rest of its manual in the playoffs', (id, min) => {
    expect((load(`packs/${id}.json`) as SeasonPack).schedule.playoffMinTurnaroundMin).toBe(min);
  });

  it('is a real season pack for the 2026 FRC season', () => {
    const pack = rebuilt();
    expect(pack.fictional).toBe(false);
    expect(pack.gameName).toBe('REBUILT');
    expect(pack.seasonNumbers.bySource).toEqual({ frcevents: 2026 });
  });

  it('times AUTO, the pause, and TELEOP on the wall clock', () => {
    const pack = rebuilt();
    expect(matchLengthSec(pack)).toBe(163);
    expect(pack.clockAxis.playSeconds).toBe(160);
    expect(pack.clockAxis.skipsPeriods).toEqual(['pause']);
    expect(robotPhaseTimes(pack)).toEqual({ autoEndSec: 20, teleopStartSec: 23, matchEndSec: 163 });
    expect(periodAt(pack, 21)?.id).toBe('pause');
    expect(periodAt(pack, 21)?.poweredMovement).toBe(false);
    expect(periodAt(pack, 40)?.id).toBe('shift1');
    expect(periodAt(pack, 133)?.id).toBe('endGame');
    expect(periodAt(pack, 163)).toBeNull();
  });

  it('cues a sound at every boundary', () => {
    const timed = rebuilt()
      .sounds.filter((s) => typeof s.atSec === 'number' && s.atSec >= 0)
      .map((s) => s.atSec);
    expect(timed).toEqual([0, 20, 23, 33, 58, 83, 108, 133, 163]);
    expect(rebuilt().sounds.every((s) => s.assetRef === null)).toBe(true);
  });

  it('scores the published point values, with fouls to the opponent', () => {
    const points = Object.fromEntries(rebuilt().scoringSchema.fields.map((f) => [f.id, [f.points, f.credit.to]]));
    expect(points).toEqual({
      autoFuel: [1, 'self'],
      autoTower: [15, 'self'],
      teleopFuel: [1, 'self'],
      towerLevel: [10, 'self'],
      minorFouls: [5, 'opponent'],
      majorFouls: [15, 'opponent'],
    });
    for (const f of rebuilt().scoringSchema.fields) expect(f.ruleRef, f.id).toMatch(/Game Manual/);
  });

  it('has the FRC ranking point rules and tiebreakers in manual order', () => {
    const ranking = rebuilt().ranking;
    expect(ranking.method).toBe('averageRp');
    expect(ranking.rankingPointRules.map((r) => [r.id, r.rp])).toEqual([
      ['win', 3],
      ['tie', 1],
      ['energized', 1],
      ['supercharged', 1],
      ['traversal', 1],
    ]);
    const atLeast = Object.fromEntries(ranking.rankingPointRules.flatMap((r) => (r.when === 'threshold' ? [[r.id, r.atLeast]] : [])));
    expect(atLeast).toEqual({
      energized: { standard: 100, districtChampionship: 240, firstChampionship: 360 },
      supercharged: { standard: 360, districtChampionship: 360, firstChampionship: 500 },
      traversal: { standard: 50, districtChampionship: 50, firstChampionship: 50 },
    });
    expect(ranking.tiebreakers.map((t) => t.id)).toEqual(['rankingScore', 'avgNoFouls', 'avgAutoFuel', 'avgTower', 'random']);
    expect(ranking.excludeSurrogate).toBe(true);
    expect(rebuilt().schedule.surrogateMatchIndex).toBe(3);
  });

  it('cites the card section and clears cards after each match level, as the manual says', () => {
    expect(rebuilt().cardRules.ruleRef).toBe('Game Manual 6.6.1');
    expect(rebuilt().cardRules.clearAfter).toEqual(['practice', 'qualification', 'playoff']);
  });

  it('states its open readings, with the manual grace period and no win or tie doubt', () => {
    const items = rebuilt().openItems ?? [];
    expect(items.some((t) => /up to 3 s after it goes inactive/.test(t))).toBe(true);
    expect(items.some((t) => /3 s after 0:00/.test(t))).toBe(true);
    expect(items.some((t) => /end of AUTO and of TELEOP/.test(t))).toBe(true);
    expect(items.some((t) => /10\.6\.2\.1/.test(t) && /Overtime/.test(t))).toBe(true);
    expect(items.some((t) => /10\.6\.6/.test(t))).toBe(true);
    expect(items.some((t) => /first to 2 wins/.test(t))).toBe(true);
    expect(items.some((t) => /placeholder/.test(t))).toBe(true);
    expect(items.some((t) => /not stated/.test(t))).toBe(false);
    expect(items.some((t) => /Win 3 RP/.test(t))).toBe(false);
    expect(items.some((t) => /when cards clear/.test(t))).toBe(false);
  });
});

describe('the alliance-score pack', () => {
  it('has one alliance score entry and no ranking points', () => {
    const pack = allianceScore();
    expect(pack.gameName).toBe('Alliance score only, REBUILT timing');
    expect(pack.scoringSchema.fields.map((f) => [f.id, f.scope, f.kind, f.max])).toEqual([['allianceScore', 'side', 'count', 999]]);
    expect(pack.ranking.rankingPointRules).toEqual([]);
    expect(pack.ranking.tiebreakers.map((t) => t.id)).toEqual(['rankingScore', 'avgAllianceScore', 'random']);
    expect(pack.eventTiers).toEqual(['standard']);
  });

  it('says it ranks in plain score order', () => {
    const pack = allianceScore();
    expect(pack.explainerSlides?.[0]?.title).toBe('Plain score order');
    expect(pack.openItems?.[0]).toMatch(/plain score order/);
    expect(pack.openItems?.some((t) => /10\.6\.2\.1/.test(t) && /Overtime/.test(t))).toBe(true);
  });
});

describe('the FRC profile', () => {
  it('validates, offers no robot control, and names the reason', () => {
    const profile = frc();
    expect(validateProfile(profile)).toEqual([]);
    expect(profile.robotControl.allowed).toBe(false);
    expect(profile.robotControl.links).toEqual([]);
    expect(profile.robotControl.notOffered?.title).toBe('FRC robot control is not offered');
    expect(profile.robotControl.notOffered?.body).toHaveLength(2);
  });

  it('starts a new event on the REBUILT pack', () => {
    expect(frc().defaultPackId).toBe('frc-2026-rebuilt');
  });

  it('refuses not-offered text with an empty body, or on a program that allows robot control', () => {
    const empty = frc() as unknown as { robotControl: { allowed: boolean; links: string[]; notOffered: { title: string; body: string[] } } };
    empty.robotControl.notOffered.body = [];
    expect(validateProfile(empty).map((p) => p.path)).toEqual(['robotControl.notOffered.body']);

    const allowed = frc() as unknown as typeof empty;
    allowed.robotControl.allowed = true;
    expect(validateProfile(allowed)).toEqual([
      { path: 'robotControl.notOffered', message: 'A program that allows robot control has no not-offered text.' },
    ]);

    const blankTitle = frc() as unknown as typeof empty;
    blankTitle.robotControl.notOffered.title = '';
    expect(validateProfile(blankTitle).map((p) => p.path)).toEqual(['robotControl.notOffered.title']);
  });
});

describe('FRC copy', () => {
  it('uses no en or em dashes', () => {
    for (const path of ['profiles/frc.json', ...FRC_PACKS.map((f) => `packs/${f}`)]) {
      expect(text(path), path).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
