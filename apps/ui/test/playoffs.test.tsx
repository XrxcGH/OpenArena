import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SeasonPack } from '@openarena/schemas';
import { allianceCountNow, foldSelection, selectionScreen, initialState, missingManualCount, playoffWrites, type DeskInfo, type MatchResult, type OpenArenaState, type PlayoffAnswer, type Team } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { InvitePanel, PlayoffsBoard, countChoice } from '../src/pages/Playoffs.js';
import { Lineups } from '../src/pages/playoffs/Lineups.js';
import { AllianceSettings } from '../src/pages/playoffs/SelectionSettings.js';
import { PAGES } from '../src/pages/index.js';

const load = (id: string) => JSON.parse(readFileSync(new URL(`../../../packages/schemas/data/packs/${id}.json`, import.meta.url), 'utf8')) as SeasonPack;
const pack = load('demo-fictional-ftc');
const frc = load('frc-2026-alliance-score');
const rebuilt = load('frc-2026-rebuilt');

const SEEDS = Array.from({ length: 12 }, (_, i) => String(99901 + i));
const team = (number: string, i: number): Team => ({ number, displayName: `Fixture Team ${i + 1}`, shortName: '', pronunciation: '', city: '', region: '', pitLocation: '' }) as unknown as Team;
const side = (id: string, score: number) => ({ id, teams: [], score, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} });
let n = 0;
const ans = (alliance: number, t: string, response: 'accepted' | 'declined' = 'accepted'): PlayoffAnswer => ({ eventId: `a${(n += 1)}`, alliance, team: t, response });

/** Twelve ranked teams after six committed qualification matches; `open` more are still to play. */
function ranked(open = 0): OpenArenaState {
  const s = initialState();
  s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  s.teams = { byNumber: Object.fromEntries(SEEDS.map((t, i) => [t, team(t, i)])), order: SEEDS };
  for (let q = 1; q <= 6 + open; q += 1) {
    const key = `qm${q}`;
    s.matches.byKey[key] = { match: { matchKey: key, level: 'qualification', number: q, fieldId: '1', scheduledStart: '', sides: [{ id: 'red', teams: SEEDS }] }, state: q <= 6 ? 'posted' : 'scheduled', isReplay: false, period: null, startedAt: null };
    s.matches.order.push(key);
  }
  s.rankings.standings = { asOfMatch: 'qm6', official: true, randomSeed: 's', rows: SEEDS.map((t, i) => ({ rank: i + 1, team: t, matchesCounted: 3, wins: 1, losses: 1, ties: 1, rankingScore: 12 - i, tiebreakers: {} })) };
  return s;
}

function selecting(answers: PlayoffAnswer[], status: 'open' | 'final' = 'open'): OpenArenaState {
  const s = ranked();
  s.playoffs.selection = { ...s.playoffs.selection, status, allianceCount: 4, picksPerAlliance: 1, captainPromotion: true, declinedCannotBePicked: true, formatId: 'double-4', seedOrder: SEEDS, asOfMatch: 'qm6', answers };
  return s;
}

const T = '2026-01-10T18:00:00.000Z';
const OFF = { mode: 'off' as const, leftMs: 0, ofMs: 0, at: T };
/** A selection of the new kind, after these teams joined in turn. */
function running(size = 2, count = 4, joined = ['99905']): OpenArenaState {
  const s = selecting([]);
  s.playoffs.selection.allianceCount = count;
  s.playoffs.selection.picksPerAlliance = size - 1;
  s.playoffs.selection.run = { size, playing: Math.min(size, 3), count, down: [true, false, true], skippedCaptains: true, absent: [], steps: joined.map((team) => ({ kind: 'join' as const, team })), clock: OFF, invite: null, rev: 1 };
  return s;
}

function apply(s: OpenArenaState): void {
  for (const w of playoffWrites(s)) {
    if (w.kind === 'advance') s.playoffs.bracket.advanced.push({ eventId: `adv-${w.seriesId}`, seriesId: w.seriesId, winner: w.winner, loser: w.loser, matchKey: w.matchKey });
    else if (w.kind === 'schedule') {
      s.playoffs.bracket.matchSeries[w.matchKey] = { seriesId: w.seriesId, red: w.red, blue: w.blue };
      s.matches.byKey[w.matchKey] = { match: { matchKey: w.matchKey, level: w.level, set: w.set, number: w.number, fieldId: '1', scheduledStart: '', sides: [] }, state: 'scheduled', isReplay: false, period: null, startedAt: null };
      s.matches.order.push(w.matchKey);
    }
  }
}

function publishedState(): OpenArenaState {
  const s = selecting([ans(1, '99905'), ans(2, '99906'), ans(3, '99907'), ans(4, '99908')], 'final');
  s.playoffs.bracket = { ...s.playoffs.bracket, published: true, format: pack.playoffFormats.find((f) => f.id === 'double-4')!, fieldId: '1', dqLosesForAlliance: true };
  apply(s);
  return s;
}

/** Red wins every match. */
function doneState(): OpenArenaState {
  const s = publishedState();
  for (let guard = 0; guard < 20; guard += 1) {
    const key = s.matches.order.find((k) => s.matches.byKey[k]!.state === 'scheduled' && s.playoffs.bracket.matchSeries[k]);
    if (!key) break;
    s.scoring.results[key] = { matchKey: key, eventId: `f-${key}`, official: true, source: 'openarena', sides: [side('red', 50), side('blue', 40)], result: { winner: 'red', tie: false }, breakdown: { sides: {}, field: {} } as unknown as MatchResult['breakdown'], committedAt: '' };
    s.matches.byKey[key]!.state = 'committed';
    apply(s);
  }
  return s;
}

const html = (state: OpenArenaState, p: SeasonPack = pack) => renderToString(<PlayoffsBoard state={state} pack={p} />);
const desk: DeskContextValue = { desk: {} as DeskInfo, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
function page(id: string, state: OpenArenaState): string {
  const Page = PAGES.find((p) => p.id === id)!.component;
  return renderToString(
    <DeskContext.Provider value={desk}>
      <Page state={state} />
    </DeskContext.Provider>,
  );
}

describe('the Alliances and playoffs page', () => {
  it('sits in the Run section, only in all-in-one mode', () => {
    const entry = PAGES.find((p) => p.id === 'playoffs')!;
    expect(entry.label).toBe('Alliances and playoffs');
    expect(entry.section).toBe('Run');
    expect(entry.shown!({} as DeskInfo, ranked())).toBe(true);
    expect(entry.shown!({} as DeskInfo, { ...ranked(), mode: { ...ranked().mode, fieldMode: 'linked' } })).toBe(false);
    expect(new Set(PAGES.map((p) => p.label)).size).toBe(PAGES.length);
  });

  it('starts with the count of the game manual, also where the bracket needs byes', () => {
    expect(html(ranked(), frc)).toContain('3 ALLIANCES OF 3');
    expect([5, 7, 9, 10, 12, 13, 15, 16, 20, 24, 25, 40].map((n) => missingManualCount(rebuilt, n))).toEqual([null, null, null, 3, 3, null, null, 5, 6, 7, null, null]);
  });

  it('opens with roll call: everyone is missing, and nothing can start', () => {
    const page = html(ranked());
    expect(page).toContain('Alliance selection from the qualification rankings, then the playoff bracket.');
    expect(page).toContain('12 MISSING');
    expect(page.match(/NOT ASKED<\/small>/g)).toHaveLength(12);
    expect(page).toContain('PAGE THESE TEAMS');
    expect(page).toMatch(/<button[^>]*disabled=""[^>]*><b>START SELECTION/);
    expect(page).toContain('4 ALLIANCES OF 2');
    expect(page).not.toContain('Start with qualification matches still open');
    const open = html(ranked(2));
    expect(open).toContain('2 qualification matches have no committed result yet.');
    expect(open).toContain('Start with qualification matches still open');
  });

  it('opens START SELECTION once every team is here or has left', () => {
    const s = ranked();
    s.playoffs.notPlaying = ['99912'];
    s.playoffs.rollCall = { here: SEEDS.slice(0, 10), paged: ['99911'], clock: null };
    expect(html(s)).toContain('1 MISSING');
    expect(html(s)).toContain('TAKE OFF THE SCREENS');
    expect(html(s)).toMatch(/<button[^>]*disabled=""[^>]*><b>START SELECTION/);
    s.playoffs.rollCall.here = SEEDS.slice(0, 11);
    expect(html(s)).toContain('ALL ANSWERED');
    expect(html(s)).not.toMatch(/<button[^>]*disabled=""[^>]*><b>START SELECTION/);
  });

  it('says that starting the selection takes a loaded fun match off, but not one that is over', () => {
    const s = ranked();
    const match = { matchKey: 'pm1', level: 'practice', number: 1, fieldId: '1', scheduledStart: '', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }], fun: { format: 'mentor', title: 'Mentor match', sideNames: {} } };
    const on = (state: string) => {
      s.matches = { ...s.matches, byKey: { ...s.matches.byKey, pm1: { match, state, isReplay: false, period: null, startedAt: null } as never }, onField: { '1': 'pm1' } };
      return html(s);
    };
    expect(on('loaded')).toContain('Mentor match is loaded. Starting the selection cancels it.');
    expect(on('committed')).not.toContain('Starting the selection cancels it');
  });

  it('shows the alliance on the clock, the team it invited, and who said no', () => {
    const s = running();
    expect(html(s)).toContain('ALLIANCE 2');
    expect(html(s)).toContain('TAP THE INVITED TEAM');
    expect(html(s)).toContain('UNDO: 99905 JOINS 1');
    s.playoffs.selection.run!.invite = { team: '99906', alliance: 2, at: T, clock: OFF };
    const invited = html(s);
    for (const word of ['ALLIANCE 2 INVITES', 'JOINS', 'SAYS NO', 'WRONG TAP', 'NOT HERE']) expect(invited).toContain(word);
  });

  it('shows who plays and who sits out in an alliance of 4', () => {
    const s = running(4, 2, ['99903', '99904', '99905', '99906', '99907', '99908']);
    s.playoffs.selection.status = 'final';
    const act = { busy: false } as Parameters<typeof Lineups>[0]['act'];
    const lineups = renderToString(<Lineups state={s} act={act} middle />);
    expect(lineups.match(/SITS OUT/g)).toHaveLength(2);
    s.playoffs.lineups = { 1: ['99908', '99901', '99903'] };
    expect(renderToString(<Lineups state={s} act={act} middle />)).toMatch(/>99906<small>SITS OUT/);
  });

  it('puts a backup in the place of the team it replaces, when nobody has set who plays', () => {
    const s = running(3, 2, ['99903', '99904', '99905', '99906']);
    s.playoffs.selection.status = 'final';
    s.playoffs.backups = [{ eventId: 'b1', alliance: 1, replaced: '99903', backup: '99909' }];
    const page = renderToString(<Lineups state={s} act={{ busy: false } as Parameters<typeof Lineups>[0]['act']} middle />);
    expect(page).toMatch(/>99909<small>STATION 1</);
    expect(page).toMatch(/>99901<small>STATION 2</);
    expect(page).toMatch(/>99903<small>SITS OUT/);
  });

  it('never offers a team that said no as a backup', () => {
    const s = publishedState();
    s.playoffs.selection.run = { ...running(3, 4).playoffs.selection.run!, steps: [{ kind: 'no', team: '99906' }, { kind: 'join', team: '99905' }] };
    const page = html(s, frc);
    const backups = page.slice(page.indexOf('In rank order: '));
    expect(backups).toContain('99907');
    expect(backups).not.toContain('99906');
  });

  it('shows one number of alliances on the settings, in roll call, and to the audience', () => {
    const act = { busy: false } as Parameters<typeof AllianceSettings>[0]['act'];
    const s = ranked();
    s.playoffs.rollCall = { here: SEEDS, paged: [], clock: OFF };
    const three = (count: number | null) => {
      s.event.settings = { ...s.event.settings, allianceCount: count } as never;
      const pressed = renderToString(<AllianceSettings state={s} pack={frc} act={act} />).match(/aria-pressed="true"><span class="[^"]*">(\d)</)![1];
      return [Number(pressed), Number(html(s, frc).match(/(\d+) ALLIANCES OF 3/)![1]), selectionScreen(s, frc)!.alliances.length, allianceCountNow(s, frc).count];
    };
    expect(three(null)).toEqual([3, 3, 3, 3]);
    // 12 teams for 8 alliances: the desk chose it, so some have fewer teams.
    expect(three(8)).toEqual([8, 8, 8, 8]);
    expect(html(s, frc)).not.toMatch(/<button[^>]*disabled=""[^>]*><b>START SELECTION/);
    // With 7 teams there is no captain for alliance 8, and the page says so before START.
    s.playoffs.notPlaying = SEEDS.slice(7);
    s.playoffs.rollCall.here = SEEDS.slice(0, 7);
    expect(html(s, frc)).toContain('7 teams is too few for 8 alliances.');
    expect(html(s, frc)).toMatch(/<button[^>]*disabled=""[^>]*><b>START SELECTION/);
    expect(renderToString(<AllianceSettings state={s} pack={frc} act={act} />)).toContain('Selection cannot start. 7 teams is too few for 8 alliances.');
  });

  it('goes to the season\'s count, not the smallest, when marking teams out rules out the one shown', () => {
    const at = (present: number, ...picks: Parameters<typeof countChoice>[4]) => countChoice(rebuilt, null, 25, present, picks).choice?.count;
    expect(at(25)).toBe(8);
    expect(at(23)).toBe(4);
    expect(at(23, { count: 8, formatId: '' })).toBe(4);
    expect(at(23, { count: 2, formatId: '' })).toBe(2);
    // Restart: the desk's pick first, then the count selection started with.
    expect(at(25, null, { count: 2, formatId: '' })).toBe(2);
    expect(at(23, null, { count: 8, formatId: '' })).toBe(4);
  });

  it('says why there is nothing to start', () => {
    expect(html(initialState())).toContain('Alliance selection opens after a qualification match is committed.');
    const linked = ranked();
    linked.mode = { ...linked.mode, fieldMode: 'linked' };
    expect(html(linked)).toContain('The field system runs alliance selection and playoffs in linked mode.');
    expect(html(ranked(), { ...pack, alliances: null })).toContain('This program has no alliances, so there is no alliance selection.');
  });

  it('runs selection: the clock, available teams, declined tags, and undo', () => {
    const page = html(selecting([ans(1, '99907', 'declined')]));
    expect(page).toContain('Alliance 1 is choosing. Round 1, pick 1 of 4.');
    expect(page).toContain('Available teams');
    expect(page).toContain('Invite');
    expect(page).toContain('Declined');
    expect(page).toContain('Undo the last answer');
    expect(page).toContain('Finish alliance selection');
    expect(page).toContain('Alliance 1 still needs a pick.');
    expect(page).toContain('Restart alliance selection');
    expect(page).toContain('Fixture Team 1');
  });

  it('asks for the answer, with what a captain accepting would do', () => {
    const rules = { allianceCount: 4, picksPerAlliance: 1, captainPromotion: true, declinedCannotBePicked: true };
    const view = foldSelection(SEEDS, rules, []);
    const panel = renderToString(<InvitePanel view={view} rules={rules} seedOrder={SEEDS} team="99903" onAnswer={() => {}} onCancel={() => {}} />);
    expect(panel).toContain('Invite team 99903 to alliance 1');
    expect(panel).toContain('Team 99903 is the captain of alliance 3. If it accepts, the alliances below move up one, and team 99905 becomes the captain of alliance 4.');
    expect(panel).toContain('Accepted');
    expect(panel).toContain('Declined');
  });

  it('publishes from set alliances', () => {
    const page = html(selecting([ans(1, '99905'), ans(2, '99906'), ans(3, '99907'), ans(4, '99908')], 'final'));
    expect(page).toContain('Alliances are set. Publish the bracket next.');
    expect(page).toContain('Publish the bracket');
  });

  it('shows the bracket with where each waiting slot comes from', () => {
    const page = html(publishedState());
    for (const word of ['Upper bracket', 'Lower bracket', 'Finals', 'Playoff match 1', 'Up next', 'Waiting', 'Winner of playoff match 1', 'Alliance 1']) expect(page).toContain(word);
    expect(page).not.toContain('Backup teams');
    expect(page).toContain('Rest time counts from when the head referee commits the result, not from the post.');
  });

  it('names the champion and the places when the bracket is done', () => {
    const page = html(doneState());
    expect(page).toContain('Alliance 1 wins the playoffs.');
    expect(page).toContain('Places');
    expect(page).toContain('Won');
    expect(page).toContain('Not needed');
  });

  it('says which matches wait for an earlier one, and not that an alliance is out', () => {
    const s = publishedState();
    for (const key of ['sf1m1', 'sf2m1']) {
      s.scoring.results[key] = { matchKey: key, eventId: `f-${key}`, official: true, source: 'openarena', sides: [side('red', 50), side('blue', 40)], result: { winner: 'red', tie: false }, breakdown: { sides: {}, field: {} } as unknown as MatchResult['breakdown'], committedAt: '' };
      s.matches.byKey[key]!.state = 'posted';
    }
    apply(s);
    // Match 1 becomes a tie, and its replay is scheduled, while the matches after it are still there.
    s.scoring.results.sf1m1!.result = { winner: null, tie: true };
    s.playoffs.bracket.advanced = s.playoffs.bracket.advanced.filter((a) => a.matchKey !== 'sf1m1');
    apply(s);
    expect(html(s)).toContain('The matches before Playoff match 3 and Playoff match 4 are not all decided. Update the bracket to take Playoff match 3 and Playoff match 4 off the schedule until they are.');
    expect(html(s)).not.toContain('second loss');
  });

  it('offers backup teams where the season has them', () => {
    expect(html(publishedState(), frc)).toContain('Backup teams');
  });

  it('names each Invite button, and disables it for a team that declined when the season says so', () => {
    const page = html(selecting([ans(1, '99907', 'declined')]));
    expect(page).toContain('aria-label="Invite team 99905"');
    expect(page).toMatch(/aria-label="Invite team 99907" disabled=""/);
    expect(page).not.toMatch(/aria-label="Invite team 99905" disabled=""/);
    expect(page).toContain('<span class="sr-only">Invite</span>');
  });

  it('names the withdrawn teams that were ranked, and where to put one back', () => {
    const s = ranked();
    s.schedule.edits = [{ seq: 1, at: '', kind: 'withdraw', team: '99903', replacement: null, counts: 'notCounted', surrogate: false, matchKeys: ['qm6'], reason: 'Left early', byRole: 'admin' }];
    expect(html(s)).toContain('Withdrawn on Schedule, so not in alliance selection: 99903. If a team is here, put it back under Change the schedule on Schedule.');
    expect(html(ranked())).not.toContain('Withdrawn on Schedule');
    // Marked out first and withdrawn after: the reason is the withdrawal, not the rankings.
    const picking = selecting([]);
    picking.schedule.edits = s.schedule.edits;
    picking.playoffs.selection.seedOrder = SEEDS.filter((t) => t !== '99903');
    picking.playoffs.notPlaying = ['99903'];
    expect(html(picking)).toContain('Team 99903 is withdrawn on Schedule');
    expect(html(picking)).not.toContain('is not in the qualification rankings');
  });

  it('says when the rankings changed after selection started', () => {
    const s = selecting([ans(1, '99905')]);
    expect(html(s)).not.toContain('changed after alliance selection started');
    const rows = s.rankings.standings!.rows;
    [rows[0]!.team, rows[1]!.team] = [rows[1]!.team, rows[0]!.team];
    const notice = 'The rankings or the team list changed after alliance selection started.';
    expect(html(s)).toContain(notice);
    expect(html(s)).toContain('Restart alliance selection to seed from the new rankings, or go on with the captains shown here.');
    s.playoffs.selection.status = 'final';
    expect(html(s)).toContain(notice);
    const published = publishedState();
    const r = published.rankings.standings!.rows;
    [r[0]!.team, r[1]!.team] = [r[1]!.team, r[0]!.team];
    expect(html(published)).not.toContain(notice);
  });

  it('says a disqualification decided a match, on the bracket and on Results', () => {
    const s = publishedState();
    s.scoring.results.sf1m1 = { matchKey: 'sf1m1', eventId: 'f', official: true, source: 'openarena', sides: [{ ...side('red', 50), disqualified: ['99901'] }, side('blue', 40)], result: { winner: 'red', tie: false }, outcome: { winner: 'blue', tie: false, reason: 'disqualification' }, breakdown: { sides: {}, field: {} } as unknown as MatchResult['breakdown'], committedAt: '' };
    s.matches.byKey.sf1m1!.state = 'committed';
    apply(s);
    expect(html(s)).toContain('Decided by disqualification');
    const results = page('results', s);
    expect(results).toContain('Blue wins by disqualification');
    expect(results).toContain('<strong>Blue 40</strong>');
    expect(results).not.toContain('Red wins');
  });

  it('says which tiebreaker decided a match, on the bracket and on Results', () => {
    const s = publishedState();
    s.scoring.results.sf1m1 = { matchKey: 'sf1m1', eventId: 'f', official: true, source: 'openarena', sides: [side('red', 50), side('blue', 50)], result: { winner: null, tie: true }, outcome: { winner: 'blue', tie: false, reason: 'tiebreak', criterion: 'major foul points' }, breakdown: { sides: {}, field: {} } as unknown as MatchResult['breakdown'], committedAt: '' };
    s.matches.byKey.sf1m1!.state = 'committed';
    apply(s);
    expect(html(s)).toContain('Decided on major foul points');
    expect(page('results', s)).toContain('Blue wins on major foul points');
  });

  it('marks a team not taking part during a selection of an older version, and offers it back', () => {
    const s = selecting([]);
    s.playoffs.notPlaying = ['99902'];
    const open = html(s);
    expect(open).toContain('aria-label="Bring back team 99902"');
    expect(open).not.toMatch(/aria-label="Bring back team 99902" disabled=""/);
    // Alliance 1 chose the team that would lose its captain place, so 99902 cannot come back.
    s.playoffs.selection.answers = [ans(1, '99906'), ans(2, '99907')];
    expect(html(s)).toMatch(/aria-label="Bring back team 99902" disabled=""/);
    expect(html(s)).toContain('it cannot come back now');
    expect(html(publishedState())).not.toContain('Teams not taking part');
  });

  it('keeps the bracket size when a team is marked not taking part (FTC manual Table 13-2)', () => {
    const s = ranked();
    s.playoffs.notPlaying = SEEDS.slice(0, 5);
    expect(html(s)).toContain('4 ALLIANCES OF 2');
  });

  it('lets selection finish with a short alliance when no team is left and the season allows it', () => {
    const s = selecting([]);
    s.playoffs.selection.incompleteAlliances = true;
    s.playoffs.notPlaying = SEEDS.slice(7);
    s.playoffs.selection.answers = [ans(1, '99905'), ans(2, '99906'), ans(3, '99907')];
    const page = html(s);
    expect(page).toContain('No team is left for alliance 4 to pick. Finish alliance selection, and each alliance plays with the teams it has.');
    expect(page).toMatch(/<button[^>]*(?<!disabled="")>Finish alliance selection/);
  });

  it('says Reopen once the alliances are set', () => {
    const page = html(selecting([ans(1, '99905'), ans(2, '99906'), ans(3, '99907'), ans(4, '99908')], 'final'));
    expect(page).toContain('Reopen alliance selection');
    expect(page).not.toContain('Undo the last answer');
  });

  it('names the teams the smallest playoff needs when there are too few', () => {
    const few = ranked();
    few.rankings.standings!.rows = few.rankings.standings!.rows.slice(0, 3);
    const page = html(few);
    expect(page).toContain('3 ranked teams is too few for this season&#x27;s playoffs. The smallest playoff needs 4.');
    expect(page).toContain('Add teams and commit their matches, or run the event without playoffs.');
    // With one of the three marked out, bringing it back is still too few.
    few.playoffs.notPlaying = [SEEDS[2]!];
    expect(html(few)).toContain('2 ranked teams is too few for this season&#x27;s playoffs. The smallest playoff needs 4.');
    expect(html(few)).toContain('Add teams and commit their matches, or run the event without playoffs.');
  });

  it('splits Results into qualification and playoff results once the bracket is played', () => {
    const results = page('results', doneState());
    expect(results).toContain('Playoff results (');
    expect(results).toContain('Qualification rankings after Qualification 6');
    const quals = page('results', ranked());
    expect(quals).toContain('Rankings after Qualification 6');
    expect(quals).not.toContain('Qualification rankings');
  });

  it('lists the alliances and the bracket on Reports', () => {
    const reports = page('reports', doneState());
    expect(reports).toContain('Alliances, with captains, picks, and backups');
    expect(reports).toContain('href="/api/export/alliances.csv"');
    expect(reports).toContain('Playoff bracket, with each series and its results');
    expect(reports).toContain('href="/api/export/playoffs.csv"');
    expect(reports).toContain('href="/api/export/pits.csv"');
  });

  it('says it is loading the season pack, never a blank page', () => {
    expect(renderToString(<PlayoffsBoard state={ranked()} pack={null} loaded={false} />)).toContain('Loading the season pack.');
  });
});
