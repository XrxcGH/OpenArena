// The Day plan page: the questions, the ways through a late day, and the printed sheets, rendered without a browser.
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { addBlock, daySeason, firstDayPlan, setFunCount, lateWays, placeAwards, runDay, solveDay, type DayFacts, type DayRun, type ScheduledMatch } from '@openarena/domain';
import { loadPack } from '../../../packages/domain/test/data.js';
import { dayPrintUrl, daySheet, printPage, printRequest } from '../src/lib/printTab.js';
import { bandOf } from '../src/pages/DayPlan.js';
import { Questions } from '../src/pages/day/Questions.js';
import { Sheet } from '../src/pages/day/Sheets.js';
import { Today } from '../src/pages/day/Today.js';
import { timesIn } from '../src/pages/day/parts.js';

const TZ = 'America/Los_Angeles';
const MIN = 60_000;
const s = daySeason(loadPack('frc-2026-rebuilt'), { sideIds: ['red', 'blue'], teamsPerSide: 3 }, { fields: [{ fieldId: '1' }], timeZone: TZ });
const times = timesIn(TZ);
const base = firstDayPlan(s, { startDate: '2027-03-13', endDate: '2027-03-14', teams: 24 });
const added = addBlock(base, 'break', 0);
const plan = placeAwards({ ...added.plan, blocks: added.plan.blocks.map((b) => (b.id === added.id ? { ...b, min: 30, place: { at: 'time' as const, day: 0, time: '16:00' } } : b)) }, s, 'breaks');
const result = solveDay(plan, s);
const html = (el: JSX.Element) => renderToString(el).replace(/<!-- -->/g, '');

describe('the questions', () => {
  const ask = (listed: number, locked: boolean) => html(<Questions plan={plan} season={s} solved={result.blocks} each={result.each} listed={listed} empty={false} badDay={null} locked={locked} change={() => {}} onEvent={() => {}} />);
  it('offers the team list when the numbers differ, and names every box', () => {
    expect(ask(30, false)).toContain('Use the 30 in the team list');
    expect(ask(24, false)).not.toContain('Use the');
    for (const name of ['Teams', 'Mentor matches', 'Human player matches']) expect(ask(24, false)).toContain(`aria-label="${name}"`);
  });
  it('locks the number of teams once the teams have the schedule', () => {
    expect(ask(24, true)).toMatch(/<input[^>]*aria-label="Teams"[^>]*disabled/);
  });
});

describe('a late day', () => {
  const now = result.starts[0]! + 75 * MIN;
  const facts: DayFacts = { matches: result.starts.map((given, i) => ({ key: `q${i + 1}`, number: i + 1, fieldId: '1', teams: [], given, started: i === 0 ? now : null, over: false, loaded: false })), live: { now, selection: 'none', played: {}, decided: false } };
  const run = runDay(plan, s, facts) as DayRun;
  const ways = lateWays(plan, s, facts);
  it('shows at most three ways, each with the end of the day, and keeps every match', () => {
    expect(ways.length).toBeGreaterThan(1);
    expect(ways.length).toBeLessThanOrEqual(3);
    for (const w of ways) expect(w.run.starts).toHaveLength(result.starts.length);
    const page = html(<Today plan={plan} season={s} run={run} ways={ways} times={times} now={now} onChoose={() => {}} />);
    for (const w of ways) expect(page).toContain(times.full(w.run.days[0]!.ends));
    expect(page.match(/>Choose</g)).toHaveLength(ways.length - 1);
  });
});

describe('the band of a day that would end past the stop', () => {
  it('says On time while no minute is late, and Late now once one is', () => {
    const at = (lateMin: number) => bandOf({ plan, result, run: { today: 0, lateMin, days: [{ ends: 0, stop: 0, roomMin: -47 }] } as unknown as DayRun, late: true, today: true, empty: false, was: null, times, way: null });
    expect(at(0)[0]).toMatchObject({ value: 'On time', tone: 'good' });
    expect(at(0)[1]).toMatchObject({ line: '47 min past the stop', tone: 'warn' });
    expect(at(6)[0]).toMatchObject({ value: '6 min', label: 'Late now' });
  });
});

describe('the printed sheets', () => {
  const sheet = (name: 'matches' | 'day' | 'playoffs' | 'awards', published = true) => html(<Sheet sheet={name} plan={plan} season={s} result={result} matches={[]} published={published} version={4} event="Shop" times={times} now={result.starts[0]!} />);
  it('prints from a tab of its own, one address for each sheet', () => {
    const search = dayPrintUrl('awards').slice(dayPrintUrl('awards').indexOf('?'));
    expect([printPage(search), daySheet(search), printRequest(search)]).toEqual(['day', 'awards', null]);
    expect(daySheet('?print=day&sheet=other')).toBe('matches');
  });
  it('has every award and playoff match with its time, and marks a draft', () => {
    for (const a of plan.awards) expect(sheet('awards')).toContain(a.title);
    for (const p of result.playoffs) expect(sheet('playoffs')).toContain(times.full(p.start));
    expect(sheet('playoffs')).toContain('If needed');
    expect(sheet('day')).toContain('Plan 4.');
    expect(sheet('day')).not.toContain('Draft.');
    expect(sheet('day', false)).toContain('Draft.');
  });
  it('puts a shaded line for a fun match at its time in the match list, and only in a list with matches', () => {
    const withFun = setFunCount(plan, s, 'robots', 1);
    const solved = solveDay(withFun, s);
    const block = solved.blocks.find((b) => withFun.blocks.some((p) => p.id === b.id && p.fun?.who === 'robots'))!;
    const match = (number: number, at: number) => ({ matchKey: `q${number}`, number, fieldId: '1', scheduledStart: new Date(at).toISOString(), sides: [] }) as unknown as ScheduledMatch;
    const page = html(<Sheet sheet="matches" plan={withFun} season={s} result={solved} matches={[match(1, block.start - MIN), match(2, block.end)]} published version={4} event="Shop" times={times} now={block.start} />);
    const line = `About ${times.full(block.start)}, fun match, does not count`;
    expect(page.indexOf('>Q1<')).toBeGreaterThan(0);
    expect(page.indexOf('>Q1<')).toBeLessThan(page.indexOf(line));
    expect(page.indexOf(line)).toBeLessThan(page.indexOf('>Q2<'));
    expect(sheet('matches')).not.toContain('fun match');
  });
});
