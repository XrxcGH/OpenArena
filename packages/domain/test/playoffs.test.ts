import { describe, expect, it } from 'vitest';
import { BUILTIN_PACK_FILES, type PlayoffFormat, type SeasonPack } from '@openarena/schemas';
import {
  alliancesCsv,
  allianceCountChoices,
  answerProblem,
  bracketColumn,
  bracketView,
  defaultAllianceCount,
  defaultChoice,
  emptyPlayoffs,
  fewestPlayoffTeams,
  finalGroup,
  foldSelection,
  alliancesLeft,
  funTeamProblems,
  initialState,
  matchName,
  parseCsv,
  playoffMatchOutcome,
  playoffOutcome,
  playoffsCsv,
  playoffWrites,
  promotionPreview,
  publicPlayoffs,
  selectionOrder,
  selectionSeeds,
  selectionView,
  seriesSlot,
  seriesTitle,
  type MatchResult,
  type OpenArenaState,
  type PlayoffAnswer,
  type PlayoffWrite,
  type ScheduleEdit,
  type SelectionRules,
} from '../src/index.js';
import { loadPack } from './data.js';

const demoFtc = loadPack('demo-fictional-ftc');
const fictional = loadPack('fictional-demo');
const biobuzz = loadPack('ftc-2026-27-biobuzz');
const frc = loadPack('frc-2026-alliance-score');

const FTC: SelectionRules = { allianceCount: 4, picksPerAlliance: 1, captainPromotion: true, declinedCannotBePicked: true };
const FRC: SelectionRules = { allianceCount: 4, picksPerAlliance: 2, captainPromotion: true, declinedCannotBePicked: true };
const seeds = (first: number, n: number) => Array.from({ length: n }, (_, i) => String(first + i));
const FTC_SEEDS = seeds(99901, 12);
const FRC_SEEDS = seeds(25501, 13);

let id = 0;
const ans = (alliance: number, team: string, response: 'accepted' | 'declined' = 'accepted'): PlayoffAnswer => ({ eventId: `a${(id += 1)}`, alliance, team, response });

describe('selection order and counts', () => {
  it('runs serpentine', () => {
    expect(selectionOrder(4, 1)).toEqual([1, 2, 3, 4]);
    expect(selectionOrder(4, 2)).toEqual([1, 2, 3, 4, 4, 3, 2, 1]);
    expect(selectionOrder(8, 2)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 8, 7, 6, 5, 4, 3, 2, 1]);
  });

  it('reads the default alliance count from the pack rows', () => {
    expect(defaultAllianceCount(biobuzz.alliances!, 10)).toBe(2);
    expect(defaultAllianceCount(biobuzz.alliances!, 11)).toBe(4);
    expect(defaultAllianceCount(biobuzz.alliances!, 21)).toBe(6);
    expect(defaultAllianceCount(biobuzz.alliances!, 41)).toBe(8);
    expect(defaultAllianceCount(biobuzz.alliances!, 3)).toBeNull();
    expect(defaultAllianceCount(frc.alliances!, 12)).toBe(2);
    expect(defaultAllianceCount(frc.alliances!, 13)).toBe(4);
    expect(defaultAllianceCount(frc.alliances!, 25)).toBe(8);
  });

  it('offers every count with a format and enough teams', () => {
    const counts = (pack: SeasonPack, n: number) => allianceCountChoices(pack, n).map((c) => c.count);
    expect(counts(demoFtc, 12)).toEqual([2, 4]);
    expect(defaultChoice(demoFtc, 12)).toEqual({ count: 4, formatId: 'double-4' });
    expect(counts(demoFtc, 4)).toEqual([2]);
    expect(defaultChoice(demoFtc, 4)).toEqual({ count: 2, formatId: 'final-2' });
    expect(counts(biobuzz, 12)).toEqual([2, 4, 6]);
    expect(counts(frc, 13)).toEqual([2, 4]);
    expect(counts(frc, 7)).toEqual([2]);
    expect(defaultChoice(demoFtc, 12, { allianceCount: 2, playoffFormat: null })).toEqual({ count: 2, formatId: 'final-2' });
    expect(defaultChoice(demoFtc, 12, { allianceCount: 6, playoffFormat: null })).toEqual({ count: 4, formatId: 'double-4' });
    expect(allianceCountChoices({ alliances: null, playoffFormats: [] }, 12)).toEqual([]);
  });

  it('names the fewest teams any playoff needs', () => {
    expect(fewestPlayoffTeams(demoFtc)).toBe(4);
    // One team an alliance is enough when the pack lets one play short and enough teams played.
    const short = { ...demoFtc, alliances: { ...demoFtc.alliances!, incompleteAlliances: true } };
    expect(fewestPlayoffTeams(short, 12)).toBe(2);
    expect(fewestPlayoffTeams(short, 3)).toBe(4);
    expect(fewestPlayoffTeams({ ...short, alliances: { ...short.alliances, incompleteAlliances: false } }, 12)).toBe(4);
    expect(fewestPlayoffTeams(frc)).toBe(2 * frc.alliances!.size);
    expect(fewestPlayoffTeams({ alliances: null, playoffFormats: [] })).toBeNull();
  });

  it('seeds from ranked teams with a counted match that are not withdrawn', () => {
    const s = initialState();
    const row = (rank: number, team: string, matchesCounted: number) => ({ rank, team, matchesCounted, wins: 0, losses: 0, ties: 0, rankingScore: 0, tiebreakers: {} });
    s.rankings.standings = { asOfMatch: 'qm1', official: true, randomSeed: 's', rows: [row(3, '99903', 2), row(1, '99901', 3), row(2, '99902', 3), row(4, '99904', 0), row(5, '99905', 1)] };
    const edit = (kind: 'withdraw' | 'lateTeam', team: string, seq: number) => ({ seq, at: '', kind, team, replacement: null, counts: null, surrogate: false, matchKeys: [], reason: 'Fixture reason', byRole: 'admin' });
    // 99901 is withdrawn; 99905 was withdrawn and came back as a late team; 99904 never played a counted match.
    s.schedule.edits = [edit('withdraw', '99901', 1), edit('withdraw', '99905', 2), edit('lateTeam', '99905', 3)];
    expect(selectionSeeds(s)).toEqual(['99902', '99903', '99905']);
  });

  it('seats a withdrawn team again once it is put back in a match it was withdrawn from', () => {
    const s = initialState();
    s.rankings.standings = { asOfMatch: 'qm1', official: true, randomSeed: 's', rows: [{ rank: 1, team: '99901', matchesCounted: 2, wins: 0, losses: 0, ties: 0, rankingScore: 0, tiebreakers: {} }] };
    let seq = 0;
    const edit = (kind: ScheduleEdit['kind'], team: string, matchKeys: string[], replacement: string | null = null): ScheduleEdit => ({ seq: (seq += 1), at: '', kind, team, replacement, counts: null, surrogate: false, matchKeys, reason: 'Fixture reason', byRole: 'admin' });
    const seated = (...edits: ScheduleEdit[]) => selectionSeeds({ ...s, schedule: { ...s.schedule, edits } }).length === 1;
    const gone = edit('withdraw', '99901', ['qm4', 'qm6']);
    expect(seated(gone)).toBe(false);
    expect(seated(gone, edit('clearNoShow', '99901', ['qm6']))).toBe(true);
    expect(seated(gone, edit('swap', '99902', ['qm5'], '99901'))).toBe(true);
    expect(seated(gone, edit('withdraw', '99902', ['qm5'], '99901'))).toBe(true);
    expect(seated(gone, edit('lateTeam', '99901', ['qm6']))).toBe(true);
    expect(seated(gone, edit('putBack', '99901', []))).toBe(true);
    // It played match 3 after all and then left: clearing that no-show says nothing about the matches after.
    expect(seated(gone, edit('clearNoShow', '99901', ['qm3']))).toBe(false);
    // The change that put it back was itself taken back.
    expect(seated(gone, edit('clearNoShow', '99901', ['qm6']), edit('noShow', '99901', ['qm6']))).toBe(false);
    expect(seated(gone, edit('swap', '99902', ['qm5'], '99901'), edit('swap', '99901', ['qm5'], '99902'))).toBe(false);
    expect(seated(gone, edit('clearNoShow', '99901', ['qm6']), edit('withdraw', '99901', ['qm6']))).toBe(false);
  });
});

describe('alliance selection (FTC rules)', () => {
  it('seats the top four seeds as captains and moves the clock on an accept', () => {
    const v = foldSelection(FTC_SEEDS, FTC, []);
    expect(v.alliances.map((a) => a.captain)).toEqual(['99901', '99902', '99903', '99904']);
    expect(v.onClock).toEqual({ alliance: 1, round: 1, pick: 1, of: 4 });
    const after = foldSelection(FTC_SEEDS, FTC, [ans(1, '99905')]);
    expect(after.alliances[0]!.picks).toEqual(['99905']);
    expect(after.alliances[0]!.lineup).toEqual(['99901', '99905']);
    expect(after.onClock?.alliance).toBe(2);
    expect(after.available).not.toContain('99905');
  });

  it('keeps the clock on a decline and refuses the declined team after', () => {
    const v = foldSelection(FTC_SEEDS, FTC, [ans(1, '99907', 'declined')]);
    expect(v.onClock?.alliance).toBe(1);
    expect(v.declined).toEqual(['99907']);
    expect(v.available).toContain('99907');
    expect(answerProblem(v, FTC, { alliance: 1, team: '99907', response: 'accepted' })).toBe('Team 99907 declined an invitation, so it cannot be picked.');
    const lenient: SelectionRules = { ...FTC, declinedCannotBePicked: false };
    expect(answerProblem(foldSelection(FTC_SEEDS, lenient, [ans(1, '99907', 'declined')]), lenient, { alliance: 1, team: '99907', response: 'accepted' })).toBeNull();
  });

  it('promotes the captains below when a lower captain accepts, and says so first', () => {
    const before = foldSelection(FTC_SEEDS, FTC, []);
    expect(promotionPreview(before, FTC_SEEDS, '99903')).toBe(
      'Team 99903 is the captain of alliance 3. If it accepts, the alliances below move up one, and team 99905 becomes the captain of alliance 4.',
    );
    expect(promotionPreview(before, FTC_SEEDS, '99906')).toBeNull();
    const v = foldSelection(FTC_SEEDS, FTC, [ans(1, '99903')]);
    expect(v.alliances.map((a) => a.captain)).toEqual(['99901', '99902', '99904', '99905']);
    expect(v.alliances[0]!.picks).toEqual(['99903']);
  });

  it('lets a declined team become a captain through promotion', () => {
    const v = foldSelection(FTC_SEEDS, FTC, [ans(1, '99905', 'declined'), ans(1, '99902')]);
    expect(v.alliances.map((a) => a.captain)).toEqual(['99901', '99903', '99904', '99905']);
  });

  it('refuses in plain sentences', () => {
    const v = foldSelection(FTC_SEEDS, FTC, [ans(1, '99905'), ans(2, '99906')]);
    expect(answerProblem(v, FTC, { alliance: 3, team: '99902', response: 'accepted' })).toBe('Team 99902 is the captain of alliance 2, which chooses before alliance 3.');
    expect(answerProblem(v, FTC, { alliance: 2, team: '99907', response: 'accepted' })).toBe('Alliance 2 is not choosing now. Alliance 3 is.');
    expect(answerProblem(v, FTC, { alliance: 3, team: '99950', response: 'accepted' })).toBe('Team 99950 is not in the qualification rankings.');
    expect(answerProblem(v, FTC, { alliance: 3, team: '99905', response: 'accepted' })).toBe('Team 99905 is already on alliance 1.');
    expect(answerProblem(v, FTC, { alliance: 3, team: '99904', response: 'accepted' })).toBeNull();
    const strict: SelectionRules = { ...FTC, captainPromotion: false };
    expect(answerProblem(foldSelection(FTC_SEEDS, strict, []), strict, { alliance: 1, team: '99903', response: 'accepted' })).toBe(
      'This season does not let an alliance invite another captain.',
    );
  });

  it('completes after every alliance picks, and an undo gives the earlier fold', () => {
    const answers = [ans(1, '99905'), ans(2, '99906'), ans(3, '99907'), ans(4, '99908')];
    const v = foldSelection(FTC_SEEDS, FTC, answers);
    expect(v.complete).toBe(true);
    expect(v.onClock).toBeNull();
    expect(answerProblem(v, FTC, { alliance: 1, team: '99909', response: 'accepted' })).toBe('Every alliance is full.');
    const dropped = foldSelection(FTC_SEEDS, FTC, answers.slice(0, -1));
    expect({ ...dropped, last: null }).toEqual({ ...foldSelection(FTC_SEEDS, FTC, answers.slice(0, 3)), last: null });
    expect(dropped.onClock?.alliance).toBe(4);
  });

  it('is stuck when the alliance on the clock has no team to pick', () => {
    const v = foldSelection(seeds(99901, 5), FTC, [ans(1, '99905')]);
    expect(v.onClock?.alliance).toBe(2);
    expect(v.stuck).toBe(true);
  });
});

describe('alliance selection (FRC rules)', () => {
  it('puts alliance 4 on the clock twice in a row and closes captains after round 1', () => {
    const v = foldSelection(FRC_SEEDS, FRC, [ans(1, '25505'), ans(2, '25506'), ans(3, '25507')]);
    expect(v.onClock).toEqual({ alliance: 4, round: 1, pick: 4, of: 4 });
    const next = foldSelection(FRC_SEEDS, FRC, [ans(1, '25505'), ans(2, '25506'), ans(3, '25507'), ans(4, '25508')]);
    expect(next.onClock).toEqual({ alliance: 4, round: 2, pick: 1, of: 4 });
    expect(answerProblem(next, FRC, { alliance: 4, team: '25503', response: 'accepted' })).toBe('Captains can be invited only in the first round.');
  });

  it('puts a backup in the replaced team\'s place', () => {
    const slice = emptyPlayoffs();
    slice.selection = { ...slice.selection, status: 'final', allianceCount: 4, picksPerAlliance: 2, captainPromotion: true, declinedCannotBePicked: true, seedOrder: FRC_SEEDS };
    slice.selection.answers = [25505, 25506, 25507, 25508, 25509, 25510, 25511, 25512].map((t, i) => ans([1, 2, 3, 4, 4, 3, 2, 1][i]!, String(t)));
    slice.backups = [{ eventId: 'b1', alliance: 2, replaced: '25506', backup: '25513' }];
    const v = selectionView(slice)!;
    const a2 = v.alliances[1]!;
    expect(a2.lineup).toEqual(['25502', '25513', '25511']);
    expect(a2.lineup).toHaveLength(3);
    expect(a2.backup).toBe('25513');
    expect(v.available).toEqual([]);
  });
});

// Brackets

const DOUBLE4 = demoFtc.playoffFormats.find((f) => f.id === 'double-4')!;
const FINAL2 = demoFtc.playoffFormats.find((f) => f.id === 'final-2')!;

/** A state with this bracket published and nothing played. */
function published(format: PlayoffFormat, dqLoses = true): OpenArenaState {
  const s = initialState();
  s.playoffs.selection.status = 'final';
  s.playoffs.selection.allianceCount = format.alliances;
  s.playoffs.bracket = { ...s.playoffs.bracket, published: true, format, fieldId: '1', dqLosesForAlliance: dqLoses };
  return s;
}

function apply(s: OpenArenaState, writes: PlayoffWrite[]): void {
  for (const w of writes) {
    if (w.kind === 'advance') s.playoffs.bracket.advanced.push({ eventId: `adv-${w.seriesId}`, seriesId: w.seriesId, winner: w.winner, loser: w.loser, matchKey: w.matchKey });
    else if (w.kind === 'schedule') {
      s.playoffs.bracket.matchSeries[w.matchKey] = { seriesId: w.seriesId, red: w.red, blue: w.blue };
      s.matches.byKey[w.matchKey] = {
        match: { matchKey: w.matchKey, level: w.level, set: w.set, number: w.number, fieldId: '1', scheduledStart: '2027-03-06T12:00:00.000-08:00', sides: [] },
        state: 'scheduled',
        isReplay: false,
        period: null,
        startedAt: null,
      };
      s.matches.order.push(w.matchKey);
    }
  }
}

function commit(s: OpenArenaState, key: string, outcome: 'red' | 'blue' | 'tie'): void {
  const side = (sid: string, score: number) => ({ id: sid, teams: [], score, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} });
  const result: MatchResult = {
    matchKey: key,
    eventId: `final-${key}`,
    official: true,
    source: 'openarena',
    sides: [side('red', outcome === 'red' ? 50 : 40), side('blue', outcome === 'blue' ? 50 : 40)],
    result: outcome === 'tie' ? { winner: null, tie: true } : { winner: outcome, tie: false },
    breakdown: { sides: {}, field: {} } as unknown as MatchResult['breakdown'],
    committedAt: '2027-03-06T12:10:00.000-08:00',
  };
  s.scoring.results[key] = result;
  s.matches.byKey[key]!.state = 'committed';
}

/** The next playable match: scheduled and not committed. */
const pending = (s: OpenArenaState) => s.matches.order.find((k) => s.matches.byKey[k]!.state === 'scheduled');

/** Plays a bracket with a chooser for each match's winning alliance; returns the keys in play order. */
function play(format: PlayoffFormat, choose: (seriesId: string, red: number, blue: number) => number): { state: OpenArenaState; keys: string[] } {
  const s = published(format);
  apply(s, playoffWrites(s));
  const keys: string[] = [];
  for (let guard = 0; guard < 100; guard += 1) {
    const key = pending(s);
    if (!key) break;
    const ms = s.playoffs.bracket.matchSeries[key]!;
    const winner = choose(ms.seriesId, ms.red, ms.blue);
    commit(s, key, winner === ms.red ? 'red' : 'blue');
    keys.push(key);
    apply(s, playoffWrites(s));
  }
  return { state: s, keys };
}

interface WalkPath {
  winners: Map<string, number>;
  out: Array<{ alliance: number; place: number | undefined }>;
  champion: number;
}

/** An independent walker: every outcome path, as season-packs.test.ts walks them. */
function walk(format: PlayoffFormat): WalkPath[] {
  const paths: WalkPath[] = [];
  const n = format.alliances;
  // The pack says how the finals end: first to two wins whatever was lost before (FRC manual 10.6.2.2), or at the second loss (FTC manual 13.7.2).
  const finals = finalGroup(format);
  const majority = 2;
  const seriesWins = (winners: Map<string, number>, a: number) => finals.filter((id) => winners.get(id) === a).length;
  const step = (i: number, winners: Map<string, number>, losers: Map<string, number>, wins: number[], losses: number[], out: WalkPath['out']) => {
    if (i === format.matches.length) {
      const alive = Array.from({ length: n }, (_, k) => k + 1).filter((a) => !out.some((o) => o.alliance === a));
      const last = [...format.matches].reverse().find((m) => winners.has(m.id))!;
      paths.push({ winners, out, champion: format.kind === 'bestOf' ? winners.get(last.id)! : alive[0]! });
      return;
    }
    const m = format.matches[i]!;
    const inFinals = format.finals?.endsWhen === 'twoWins' && format.kind === 'doubleElimination' && finals.includes(m.id);
    const needed =
      format.kind === 'bestOf'
        ? !wins.some((w) => w >= 2)
        : inFinals
          ? !Array.from({ length: n }, (_, k) => k + 1).some((a) => seriesWins(winners, a) >= majority)
          : format.kind === 'doubleElimination'
            ? losses.filter((l, k) => k > 0 && l < 2).length > 1
            : true;
    if (m.ifNeeded && !needed) return step(i + 1, winners, losers, wins, losses, out);
    const resolve = (ref: (typeof m)['red']) => ('seed' in ref ? ref.seed : 'winnerOf' in ref ? winners.get(ref.winnerOf)! : losers.get(ref.loserOf)!);
    const red = resolve(m.red);
    const blue = resolve(m.blue);
    for (const [w, l] of [
      [red, blue],
      [blue, red],
    ] as const) {
      const nw = wins.slice();
      const nl = losses.slice();
      nw[w] = (nw[w] ?? 0) + 1;
      nl[l] = (nl[l] ?? 0) + 1;
      const nextWinners = new Map(winners).set(m.id, w);
      const eliminated = inFinals
        ? seriesWins(nextWinners, w) === majority
        : format.kind === 'doubleElimination'
          ? nl[l] === 2
          : format.kind === 'singleElimination'
            ? true
            : nw[w] === 2;
      step(i + 1, nextWinners, new Map(losers).set(m.id, l), nw, nl, eliminated ? [...out, { alliance: l, place: m.loserPlace }] : out);
    }
  };
  step(0, new Map(), new Map(), Array(n + 1).fill(0), Array(n + 1).fill(0), []);
  return paths;
}

const allFormats = BUILTIN_PACK_FILES.flatMap((file) => loadPack(file.replace('.json', '')).playoffFormats.map((f) => [`${file} ${f.id}`, f] as const));

describe('playoff brackets', () => {
  it.each(allFormats)('%s: every path ends with one champion, as the walker says', (_name, format) => {
    const finals = finalGroup(format);
    // Eight alliances have tens of thousands of paths: a fixed stride through them keeps every shape and the run short.
    const paths = walk(format);
    const stride = Math.max(1, Math.floor(paths.length / 300));
    for (const path of paths.filter((_, i) => i % stride === 0 || i === paths.length - 1)) {
      const { state, keys } = play(format, (seriesId) => path.winners.get(seriesId)!);
      expect(playoffWrites(state)).toEqual([]);
      const view = bracketView(state)!;
      expect(view.done).toBe(true);
      expect(view.champion).toBe(path.champion);
      expect(view.finalist).not.toBeNull();
      expect(view.places.map((p) => p.alliance).sort((a, b) => a - b)).toEqual(Array.from({ length: format.alliances }, (_, i) => i + 1));
      for (const o of path.out) {
        if (o.alliance === view.finalist) continue;
        expect(view.places.find((p) => p.alliance === o.alliance)?.place).toBe(o.place);
      }
      // Every entry the walker played was played here, and a final waits for every earlier entry.
      expect(new Set(keys.map((k) => state.playoffs.bracket.matchSeries[k]!.seriesId))).toEqual(new Set(path.winners.keys()));
      const firstFinal = keys.findIndex((k) => finals.includes(state.playoffs.bracket.matchSeries[k]!.seriesId));
      const before = new Set(keys.slice(0, firstFinal).map((k) => state.playoffs.bracket.matchSeries[k]!.seriesId));
      for (const m of format.matches) if (!finals.includes(m.id)) expect(before.has(m.id), m.id).toBe(true);
    }
  });

  it('lends no robot of a team that can still be needed to a fun match', () => {
    const s = published(DOUBLE4);
    s.teams.order = FRC_SEEDS;
    s.teams.lends = FRC_SEEDS;
    Object.assign(s.playoffs.selection, { picksPerAlliance: 2, captainPromotion: true, declinedCannotBePicked: true, seedOrder: FRC_SEEDS, backupsAllowed: true, answers: [25505, 25506, 25507, 25508, 25509, 25510, 25511, 25512].map((t, i) => ans([1, 2, 3, 4, 4, 3, 2, 1][i]!, String(t))) });
    apply(s, playoffWrites(s));
    const teams = (alliance: number) => selectionView(s.playoffs)!.alliances[alliance - 1]!.lineup;
    const free = () => [1, 2, 3, 4].filter((a) => funTeamProblems(s, teams(a)).length === 0);
    const lost = new Map<number, number>();
    for (let key = pending(s); key; key = pending(s)) {
      // An alliance is free from its second loss on, and nobody else before the champion is known.
      expect(free()).toEqual([1, 2, 3, 4].filter((a) => (lost.get(a) ?? 0) >= 2));
      expect([1, 2, 3, 4].filter((a) => !alliancesLeft(bracketView(s)!).has(a))).toEqual(free());
      expect(funTeamProblems(s, ['25513'])).toEqual(['Team 25513 can still be called as a backup.']);
      expect(funTeamProblems(s, ['25513'], ['25513'])).toEqual([]);
      const { red, blue } = s.playoffs.bracket.matchSeries[key]!;
      const loser = Math.max(red, blue);
      lost.set(loser, (lost.get(loser) ?? 0) + 1);
      commit(s, key, loser === red ? 'blue' : 'red');
      apply(s, playoffWrites(s));
    }
    expect(bracketView(s)!.champion).toBe(1);
    expect(alliancesLeft(bracketView(s)!)).toEqual(new Set());
    expect(free()).toEqual([1, 2, 3, 4]);
    expect(funTeamProblems(s, ['25513'])).toEqual([]);
    s.playoffs.selection.backupsAllowed = false;
    expect(funTeamProblems(s, ['25599'])).toEqual(['Team 25599 is not on the team list. Only a team of this event lends its robot.']);
  });

  it('plays FRC finals as first to 2 wins, whatever either alliance lost before them (manual 10.6.2.2)', () => {
    const DOUBLE4 = frc.playoffFormats.find((f) => f.id === 'double-4')!;
    const upper = play(DOUBLE4, (_sid, red) => red);
    expect(upper.keys.slice(-2)).toEqual(['f1m1', 'f2m1']);
    expect(bracketView(upper.state)!.series.find((x) => x.seriesId === 'F3')!.status).toBe('notNeeded');
    expect(bracketView(upper.state)!.champion).toBe(upper.state.playoffs.bracket.matchSeries.f1m1!.red);

    const lower = play(DOUBLE4, (sid, red, blue) => (sid === 'F1' || sid === 'F2' ? blue : red));
    expect(lower.keys).not.toContain('f3m1');
    expect(bracketView(lower.state)!.champion).toBe(lower.state.playoffs.bracket.matchSeries.f1m1!.blue);

    // Lower, upper, lower: one win each after Final 2, so Final 3 decides it and the lower winner takes the playoffs.
    const split = play(DOUBLE4, (sid, red, blue) => (sid === 'F1' || sid === 'F3' ? blue : red));
    expect(split.keys.slice(-3)).toEqual(['f1m1', 'f2m1', 'f3m1']);
    const sides = split.state.playoffs.bracket.matchSeries.f1m1!;
    expect(bracketView(split.state)).toMatchObject({ done: true, champion: sides.blue, finalist: sides.red });
  });

  it('schedules best-of Final 3 only at one win each', () => {
    expect(play(FINAL2, () => 1).keys).toEqual(['f1m1', 'f2m1']);
    expect(play(FINAL2, (sid) => (sid === 'F1' ? 1 : 2)).keys).toEqual(['f1m1', 'f2m1', 'f3m1']);
  });

  it('schedules only the first round at publish', () => {
    expect(playoffWrites(published(DOUBLE4)).map((w) => w.matchKey)).toEqual(['sf1m1', 'sf2m1']);
    expect(playoffWrites(published(FINAL2)).map((w) => w.matchKey)).toEqual(['f1m1']);
    expect(playoffWrites(initialState())).toEqual([]);
  });

  it('replays a tie and never advances on it', () => {
    const s = published(DOUBLE4);
    apply(s, playoffWrites(s));
    commit(s, 'sf1m1', 'red');
    commit(s, 'sf2m1', 'blue');
    apply(s, playoffWrites(s));
    commit(s, 'sf3m1', 'tie');
    const writes = playoffWrites(s);
    expect(writes).toEqual([{ kind: 'schedule', seriesId: 'M3', matchKey: 'sf3m2', level: 'playoff', set: 3, number: 2, red: 4, blue: 2 }]);
    apply(s, writes);
    expect(playoffWrites(s)).toEqual([]);
    expect(matchName(s.matches.byKey.sf3m2!.match)).toBe('Playoff match 3 (tie replay)');
    const view = bracketView(s)!;
    expect(view.series.find((x) => x.seriesId === 'M3')).toMatchObject({ replays: 1, status: 'scheduled' });

    const f = published(FINAL2);
    apply(f, playoffWrites(f));
    commit(f, 'f1m1', 'tie');
    expect(playoffWrites(f).map((w) => w.matchKey)).toEqual(['f1m2']);
  });

  it('names keys, titles, and columns by the one rule', () => {
    expect(seriesSlot(DOUBLE4, 'M3')).toEqual({ level: 'playoff', set: 3 });
    expect(seriesTitle(DOUBLE4, 'M3')).toBe('Playoff match 3');
    expect(bracketColumn(DOUBLE4, 'M3')).toBe('lower');
    expect(bracketColumn(DOUBLE4, 'M4')).toBe('upper');
    expect(seriesSlot(DOUBLE4, 'F1')).toEqual({ level: 'final', set: 1 });
    expect(seriesTitle(DOUBLE4, 'F1')).toBe('Final 1');
    const d8 = biobuzz.playoffFormats.find((f) => f.id === 'double-8')!;
    expect(seriesSlot(d8, 'M14')).toEqual({ level: 'final', set: 1 });
    expect(bracketColumn(d8, 'M11')).toBe('upper');
    expect(bracketColumn(d8, 'M9')).toBe('lower');
    const single = fictional.playoffFormats.find((f) => f.id === 'single-4')!;
    expect(seriesSlot(single, 'S2')).toEqual({ level: 'playoff', set: 2 });
    expect(seriesSlot(single, 'F1')).toEqual({ level: 'final', set: 1 });
    expect(finalGroup(FINAL2)).toEqual(['F1', 'F2', 'F3']);
  });

  it('shows where a waiting slot comes from', () => {
    const s = published(DOUBLE4);
    apply(s, playoffWrites(s));
    const view = bracketView(s)!;
    expect(view.columns).toEqual(['upper', 'lower', 'finals']);
    expect(view.series[0]).toMatchObject({ title: 'Playoff match 1', status: 'scheduled', red: 1, blue: 4 });
    expect(view.series.find((x) => x.seriesId === 'M4')).toMatchObject({ status: 'waiting', redFrom: 'Winner of playoff match 1', blueFrom: 'Winner of playoff match 2' });
    expect(view.series.find((x) => x.seriesId === 'M3')!.redFrom).toBe('Loser of playoff match 1');
  });
});

describe('playoff results', () => {
  const side = (id: string, dq: string[] = []) => ({ id, teams: ['1', '2'], score: 10, disqualified: dq, surrogates: [], rankingPoints: {}, aggregates: {} });
  it('lets a disqualification lose the match for the alliance', () => {
    const flag = { winner: 'red', tie: false } as const;
    expect(playoffMatchOutcome({ sides: [side('red', ['1']), side('blue')], result: flag }, true)).toBe('blue');
    expect(playoffMatchOutcome({ sides: [side('red', ['1']), side('blue', ['2'])], result: flag }, true)).toBe('tie');
    expect(playoffMatchOutcome({ sides: [side('red', ['1']), side('blue')], result: flag }, false)).toBe('red');
    expect(playoffMatchOutcome({ sides: [side('red'), side('blue')], result: { winner: null, tie: true } }, false)).toBe('tie');
    expect(playoffMatchOutcome({ sides: [side('red'), side('blue')] }, false)).toBeNull();
  });

  it('stores an outcome only when a disqualification changed who won a bracket match', () => {
    const slice = emptyPlayoffs();
    slice.bracket.dqLosesForAlliance = true;
    slice.bracket.matchSeries.sf1m1 = { seriesId: 'M1', red: 1, blue: 4 };
    const flag = { winner: 'red', tie: false };
    expect(playoffOutcome(slice, 'sf1m1', { sides: [side('red', ['1']), side('blue')], result: flag })).toEqual({ winner: 'blue', tie: false, reason: 'disqualification' });
    expect(playoffOutcome(slice, 'sf1m1', { sides: [side('red', ['1']), side('blue', ['2'])], result: flag })).toEqual({ winner: null, tie: true, reason: 'disqualification' });
    // The disqualified side had already lost, or the match is not in the bracket: the score decides.
    expect(playoffOutcome(slice, 'sf1m1', { sides: [side('red'), side('blue', ['2'])], result: flag })).toBeUndefined();
    expect(playoffOutcome(slice, 'qm1', { sides: [side('red', ['1']), side('blue')], result: flag })).toBeUndefined();
    slice.bracket.dqLosesForAlliance = false;
    expect(playoffOutcome(slice, 'sf1m1', { sides: [side('red', ['1']), side('blue')], result: flag })).toBeUndefined();
  });

  it('gives the screens alliance numbers and team numbers only', () => {
    expect(publicPlayoffs(initialState())).toBeNull();
    const s = published(DOUBLE4);
    s.playoffs.selection = { ...s.playoffs.selection, seedOrder: FTC_SEEDS, picksPerAlliance: 1, captainPromotion: true, declinedCannotBePicked: true, answers: [ans(1, '99905'), ans(2, '99906'), ans(3, '99907'), ans(4, '99908')] };
    s.teams.byNumber['99901'] = { number: '99901', displayName: 'Demo Team 1', shortName: 'Demo 1' } as never;
    apply(s, playoffWrites(s));
    const p = publicPlayoffs(s)!;
    expect(p.byMatch).toEqual({ sf1m1: { red: 1, blue: 4 }, sf2m1: { red: 2, blue: 3 } });
    expect(p.selection.alliances[0]!.lineup).toEqual(['99901', '99905']);
    expect(JSON.stringify(p)).not.toContain('Demo Team');
  });
});

describe('playoff exports', () => {
  /** The rows after the column header: the title, the record line, and a blank row come first. */
  const table = (csv: string) => {
    const rows = parseCsv(csv);
    const at = rows.findIndex((r) => r[0] === 'alliance' || r[0] === 'series');
    return { header: rows[at]!, rows: rows.slice(at + 1) };
  };

  it('writes the header alone before selection and before the bracket', () => {
    expect(table(alliancesCsv(null, {}, 1))).toEqual({ header: ['alliance', 'captain', 'pick 1', 'backup', 'lineup'], rows: [] });
    expect(table(playoffsCsv(null))).toEqual({ header: ['series', 'name', 'red alliance', 'blue alliance', 'matches', 'matchNames', 'results', 'winner', 'status'], rows: [] });
    expect(alliancesCsv(null)).toContain('Results recorded by OpenArena for this event');
  });

  it('lists the alliances in column order, with a backup in the lineup', () => {
    const s = initialState();
    s.playoffs.selection = { ...s.playoffs.selection, status: 'final', allianceCount: 4, picksPerAlliance: 2, captainPromotion: true, declinedCannotBePicked: true, seedOrder: FRC_SEEDS, answers: [] };
    s.playoffs.selection.answers = [1, 2, 3, 4, 4, 3, 2, 1].map((a, i) => ans(a, FRC_SEEDS[4 + i]!));
    s.playoffs.backups = [{ eventId: 'b1', alliance: 2, backup: '25513', replaced: '25511' }];
    const { header, rows } = table(alliancesCsv(selectionView(s.playoffs), { '25501': 'Fixture Team 1' }, 2));
    expect(header).toEqual(['alliance', 'captain', 'pick 1', 'pick 2', 'backup', 'lineup']);
    expect(rows[0]).toEqual(['1', '25501 Fixture Team 1', '25505', '25512', '', '25501 25505 25512']);
    expect(rows[1]).toEqual(['2', '25502', '25506', '25511', '25513 (replaces 25511)', '25502 25506 25513']);
    expect(rows.filter((r) => r[4] !== '')).toHaveLength(1);
  });

  it('writes each series with its matches, scores, winner, and status', () => {
    const { state } = play(FINAL2, (_id, red) => red);
    const view = bracketView(state)!;
    const names = Object.fromEntries(state.matches.order.map((k) => [k, matchName(state.matches.byKey[k]!.match)]));
    const { header, rows } = table(playoffsCsv(view, names, state.scoring.results));
    expect(header).toEqual(['series', 'name', 'red alliance', 'blue alliance', 'matches', 'matchNames', 'results', 'winner', 'status']);
    const decided = rows.filter((r) => r[8] === 'Decided');
    expect(decided.length).toBeGreaterThan(0);
    expect(decided[decided.length - 1]![7]).toBe('Alliance 1');
    expect(decided[0]!.slice(0, 4)).toEqual(['F1', 'Final 1', '1', '2']);
    expect(decided[0]![5]).toBe(names[decided[0]![4]!]);
    expect(decided[0]![6]).toBe('Red 50, Blue 40');
    expect(rows.some((r) => r[8] === 'Not needed' && r[6] === '')).toBe(true);
  });

  it('names where a waiting slot comes from', () => {
    const s = published(DOUBLE4);
    apply(s, playoffWrites(s));
    const { rows } = table(playoffsCsv(bracketView(s)));
    expect(rows[0]!.slice(0, 4)).toEqual(['M1', 'Playoff match 1', '1', '4']);
    expect(rows[0]![6]).toBe('not played');
    expect(rows.find((r) => r[0] === 'M4')!.slice(2, 4)).toEqual(['Winner of playoff match 1', 'Winner of playoff match 2']);
    expect(rows.find((r) => r[0] === 'M4')![8]).toBe('Waiting');
  });
});
