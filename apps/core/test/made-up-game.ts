/**
 * A made-up FRC game for the tests, written the way a new season's file is
 * written. It differs from the real games where a new one usually does: other
 * periods and no pause, other points, a climb whose levels are not one step
 * apart, elements both alliances want, ranking points with two conditions,
 * other fouls, and its own words and rule codes. It says nothing about a real game.
 * A test puts it in the place of a built-in pack, so nothing else knows it.
 */
import { readFileSync } from 'node:fs';
import type { ScoringField, SeasonPack } from '@openarena/schemas';

const like = JSON.parse(readFileSync(new URL('../../../packages/schemas/data/packs/frc-2026-rebuilt.json', import.meta.url), 'utf8')) as SeasonPack;

const side = (id: string, label: string, points: number, period: string, tags: string[], max: number, entry: ScoringField['entry'] = 'endOfMatch'): ScoringField => ({
  id, label, scope: 'side', kind: 'count', points, credit: { to: 'self' }, period, entry, min: 0, max, tags,
});
const foul = (id: string, label: string, points: number): ScoringField => ({ ...side(id, label, points, 'any', ['foul'], 99, 'headReferee'), credit: { to: 'opponent' } });

const pack: SeasonPack = {
  packId: 'frc-made-up',
  programId: 'frc',
  seasonLabel: 'Made up',
  seasonNumbers: { startYear: 2027, endYear: 2028 },
  gameName: 'HARBOR DAY',
  fictional: true,
  manualVersion: null,
  periods: [
    { id: 'opening', label: 'AUTO', startSec: 0, endSec: 12, robotPhase: 'auto' },
    { id: 'loading', label: 'LOADING', startSec: 12, endSec: 87, robotPhase: 'teleop' },
    { id: 'highTide', label: 'HIGH TIDE', startSec: 87, endSec: 107, robotPhase: 'teleop' },
    { id: 'lastBoat', label: 'LAST BOAT', startSec: 107, endSec: 147, robotPhase: 'teleop' },
  ],
  clockAxis: { direction: 'down', zeroAt: 'matchEnd', playSeconds: 147 },
  sounds: [
    { id: 'start', atSec: 0, label: 'Match start', assetRef: null },
    { id: 'highTide', atSec: 87, label: 'High tide', assetRef: null },
    { id: 'end', atSec: 147, label: 'Match end', assetRef: null },
    { id: 'abort', atSec: null, label: 'Match stopped', assetRef: null },
  ],
  stations: like.stations,
  scoringSchema: {
    fields: [
      { id: 'undocked', label: 'Left the dock in AUTO', scope: 'robot', kind: 'boolean', points: 4, credit: { to: 'self' }, period: 'opening', entry: 'endOfAuto', tags: ['leave'] },
      { id: 'flagUp', label: 'Raised the flag in AUTO (1 robot)', scope: 'robot', kind: 'boolean', points: 9, credit: { to: 'self' }, period: 'opening', entry: 'endOfAuto', tags: ['leave'], maxRobots: 1 },
      side('earlyCrates', 'Crates in AUTO', 6, 'opening', ['crates'], 60, 'endOfAuto'),
      side('crates', 'Crates', 3, 'loading', ['crates'], 200),
      side('tideCrates', 'Crates at HIGH TIDE', 7, 'highTide', ['crates'], 60),
      // A climb worth 2, 7, or 13 points: one count for each level, since a count is always worth the same for each.
      side('pier1', 'Robots on PIER LEVEL 1', 2, 'lastBoat', ['pier'], 3),
      side('pier2', 'Robots on PIER LEVEL 2', 7, 'lastBoat', ['pier'], 3),
      side('pier3', 'Robots on PIER LEVEL 3', 13, 'lastBoat', ['pier'], 3),
      { id: 'buoy', label: 'Buoy', scope: 'field', kind: 'choice', choices: ['red', 'blue', 'none'], instances: 2, points: 11, credit: { to: 'choice' }, period: 'lastBoat', entry: 'endOfMatch', tags: ['buoy'] },
      foul('minorFouls', 'Minor fouls committed', 4),
      foul('majorFouls', 'Major fouls committed', 10),
    ],
    aggregates: [
      { id: 'total', label: 'Match points', measure: 'points', select: [] },
      { id: 'totalNoFouls', label: 'Match points without fouls', measure: 'points', select: [{ excludeTag: 'foul' }] },
      { id: 'undocked', label: 'Robots that left', measure: 'count', select: [{ field: 'undocked' }] },
      { id: 'earlyCrates', label: 'Crates in AUTO', measure: 'count', select: [{ field: 'earlyCrates' }] },
      { id: 'allCrates', label: 'Crates', measure: 'count', select: [{ tag: 'crates' }] },
      { id: 'pierPoints', label: 'Pier points', measure: 'points', select: [{ tag: 'pier' }] },
    ],
  },
  ranking: {
    method: 'averageRp',
    rankingPointRules: [
      { id: 'win', label: 'Win', rp: 2, when: 'win', phrase: 'More match points than the other alliance.' },
      { id: 'tie', label: 'Tie', rp: 1, when: 'tie', phrase: 'Same match points.' },
      // Two conditions in one ranking point.
      { id: 'earlyBird', label: 'EARLY BIRD', rp: 1, when: 'threshold', aggregate: 'earlyCrates', atLeast: { standard: 1, districtChampionship: 3 }, also: [{ aggregate: 'undocked', atLeast: 3 }], phrase: 'All 3 robots leave, and 1 or more crates are in by the end of AUTO.' },
      { id: 'fullHold', label: 'FULL HOLD', rp: 2, when: 'threshold', aggregate: 'allCrates', atLeast: { standard: 25, districtChampionship: 40, firstChampionship: null }, phrase: '25 or more crates.' },
      { id: 'allAshore', label: 'ALL ASHORE', rp: 1, when: 'threshold', aggregate: 'pierPoints', atLeast: { standard: 16 }, phrase: '16 or more pier points.' },
    ],
    tiebreakers: [
      { id: 'rankingScore', label: 'Ranking score (average RP)', key: { kind: 'rankingScore' }, order: 'desc' },
      { id: 'avgPier', label: 'Average pier points', key: { kind: 'average', aggregate: 'pierPoints' }, order: 'desc' },
      { id: 'random', label: 'Random draw', key: { kind: 'random' }, order: 'random' },
    ],
    excludeSurrogate: true,
    dqCountsZero: true,
  },
  cardRules: like.cardRules,
  schedule: { ...like.schedule, matchesPerTeamDefault: 2, matchesPerTeamOptions: [2, 4], surrogateMatchIndex: 2 },
  alliances: like.alliances,
  playoffFormats: like.playoffFormats,
  playoffTiebreakers: [{ id: 'pierPoints', label: 'pier points', aggregate: 'pierPoints' }],
  eventTiers: ['standard', 'districtChampionship', 'firstChampionship'],
  screenWords: {
    cards: { crates: { label: 'CRATES', icon: 'goal' }, pier: { label: 'PIER', icon: 'climb' }, leave: { label: 'LEAVE', icon: 'park' }, buoy: { label: 'BUOYS', icon: 'star' } },
    pieces: { tag: 'crates', label: 'CRATES', one: 'CRATE', icon: 'goal' },
    goals: { earlyCrates: 'EARLY CRATES', allCrates: 'CRATES', pierPoints: 'PIER PTS' },
  },
  foulRules: [
    { code: 'H7', label: 'Blocked pier', fouls: ['major'], card: true, cardNeedsMajor: true },
    { code: 'H2', label: 'Held a crate', fouls: ['minor'], card: false, cardNeedsMajor: false },
  ],
  fieldResetSec: 200,
};
export default pack;
