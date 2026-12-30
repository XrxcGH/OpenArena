/** The four printed sheets. They print from a tab of their own, so Stop All stays free on the desk. */

import type { ReactNode } from 'react';
import { dayFormat, plannedPlayoffs, playoffName, type DayPlan, type DayResult, type DaySeason, type ScheduledMatch } from '@openarena/domain';
import { dateOf } from '../../lib/time.js';
import type { DaySheet } from '../../lib/printTab.js';
import { many, type Times } from './parts.js';

export const SHEETS: Array<[DaySheet, string]> = [
  ['matches', 'Match schedule'],
  ['day', 'Day plan'],
  ['playoffs', 'Playoff schedule'],
  ['awards', 'Award order'],
];

interface Props {
  sheet: DaySheet;
  plan: DayPlan;
  season: DaySeason;
  result: DayResult;
  matches: ScheduledMatch[];
  published: boolean;
  version: number;
  event: string;
  times: Times;
  now: number;
}

type Ref = { seed: number } | { winnerOf: string } | { loserOf: string };

export function Sheet(p: Props) {
  const { sheet, plan, season: s, result, times } = p;
  const title = SHEETS.find(([id]) => id === sheet)![1];
  const day = (i: number) => dateOf(`${plan.days[i]!.date}T12:00:00Z`, 'UTC');
  const heading = (i: number, cols: number) => (
    <tr className="line">
      <th colSpan={cols}>
        Day {i + 1}, {day(i)}
      </th>
    </tr>
  );
  let head: string[] = [];
  let rows: ReactNode = null;
  let note: ReactNode = null;
  if (sheet === 'matches') {
    const fields = s.fieldIds.length > 1;
    const sides = p.matches[0]?.sides ?? [];
    head = ['Match', 'Time', ...(fields ? ['Field'] : []), ...sides.map((x) => x.id)];
    // The fun matches with robots of the plan stand at their time between the matches. They have no number and no teams.
    const robots = new Set(plan.blocks.flatMap((b) => (b.fun?.who === 'robots' && b.fun.count > 0 ? [b.id] : [])));
    const fun = p.matches.length === 0 ? [] : result.blocks.filter((b) => robots.has(b.id)).map((b) => ({ at: b.start, m: null }));
    const lines: Array<{ at: number; m: ScheduledMatch | null }> = [...fun, ...p.matches.map((m) => ({ at: Date.parse(m.scheduledStart), m }))].sort((a, b) => a.at - b.at);
    const dayOf = (at: number) => dateOf(at, s.timeZone);
    rows = lines.map(({ at, m }, i) => (
      <SheetRows key={m?.matchKey ?? `fun-${at}`}>
        {i === 0 || dayOf(at) !== dayOf(lines[i - 1]!.at) ? (
          <tr className="line">
            <th colSpan={head.length}>{dayOf(at)}</th>
          </tr>
        ) : null}
        {m ? (
          <tr>
            <td>Q{m.number}</td>
            <td>{times.full(at)}</td>
            {fields ? <td>{m.fieldId}</td> : null}
            {m.sides.map((x) => (
              <td key={x.id}>{x.teams.map((t) => `${t}${x.surrogates?.includes(t) ? '*' : ''}`).join('   ')}</td>
            ))}
          </tr>
        ) : (
          <tr className="line">
            <th colSpan={head.length}>About {times.full(at)}, fun match, does not count</th>
          </tr>
        )}
      </SheetRows>
    ));
    note = p.matches.length === 0 ? 'Make the schedule first.' : p.matches.some((m) => m.sides.some((x) => x.surrogates?.length)) ? '* This match does not count for that team.' : null;
  } else if (sheet === 'day') {
    head = ['Starts', 'What', 'Ends'];
    rows = plan.days.map((_, i) => (
      <SheetRows key={i}>
        {heading(i, 3)}
        {result.blocks
          .filter((b) => b.day === i)
          .map((b) =>
            b.inside ? (
              <tr key={b.id} className="in">
                <td />
                <td colSpan={2}>
                  About {times.full(b.start)}: {b.title.toLowerCase()}. They do not count
                </td>
              </tr>
            ) : (
              <tr key={`${b.id}-${b.start}`}>
                <td>{times.full(b.start)}</td>
                <td>
                  {b.title}
                  {b.matches ? `, Q${b.matches[0]} to Q${b.matches[1]}` : ''}
                </td>
                <td>{b.kind === 'doors' ? '' : times.full(b.end)}</td>
              </tr>
            ),
          )}
      </SheetRows>
    ));
  } else if (sheet === 'playoffs') {
    const format = dayFormat(plan, s);
    const from = (r: Ref) => ('seed' in r ? `Alliance ${r.seed}` : 'winnerOf' in r ? `Winner of ${playoffName(format!, r.winnerOf).toLowerCase()}` : `Loser of ${playoffName(format!, r.loserOf).toLowerCase()}`);
    head = ['Match', 'Time', 'Red', 'Blue', ''];
    const entries = format ? plannedPlayoffs(format).matches : [];
    rows = result.playoffs.map((m) => {
      const e = entries.find((x) => x.id === m.id)!;
      const pause = m.breakFrom === undefined ? 0 : Math.round((m.start - m.breakFrom) / 60_000);
      return (
        <SheetRows key={m.id}>
          {pause > 0 ? (
            <tr className="line">
              <th colSpan={5}>Break, {pause} minutes</th>
            </tr>
          ) : null}
          <tr>
            <td>{playoffName(format!, m.id)}</td>
            <td>{times.full(m.start)}</td>
            <td>{from(e.red as Ref)}</td>
            <td>{from(e.blue as Ref)}</td>
            <td>{m.ifNeeded ? 'If needed' : ''}</td>
          </tr>
        </SheetRows>
      );
    });
    note = format ? 'Times are planned. A match can start later.' : 'There are no playoffs in this plan.';
  } else {
    const format = dayFormat(plan, s);
    head = ['Order', 'Award', 'Goes to', 'Minutes'];
    const places = [...result.playoffs.map((m) => m.id).filter((id) => plan.awards.some((a) => a.before === id)), null];
    rows = places.map((id) => {
      const list = plan.awards.filter((a) => a.before === id);
      if (list.length === 0) return null;
      const m = result.playoffs.find((x) => x.id === id);
      const start = m ? (m.breakFrom ?? m.start) : result.blocks.find((b) => b.id === 'awards')?.start;
      return (
        <SheetRows key={id ?? 'end'}>
          <tr className="line">
            <th colSpan={4}>
              {id && format ? `Before ${playoffName(format, id).toLowerCase()}` : 'At the end'}, from about {times.full(start)}
            </th>
          </tr>
          {list.map((a) => (
            <tr key={a.id}>
              <td>{plan.awards.indexOf(a) + 1}</td>
              <td>{a.title}</td>
              <td>{a.to === 'team' ? 'A team' : a.to === 'alliance' ? 'An alliance' : 'A person'}</td>
              <td>{a.min}</td>
            </tr>
          ))}
        </SheetRows>
      );
    });
    note = 'No winners stand on this sheet. If a break runs out, its awards move to the next place.';
  }
  return (
    <article className={`day-sheet s-${sheet}`}>
      <header>
        <h1>{title}</h1>
        <p>
          {p.event}
          {sheet === 'matches' && p.matches.length > 0 ? `, ${many(p.matches.length, 'match', 'matches')}` : ''}
        </p>
      </header>
      {p.published ? null : <p className="draft">Draft. Times can still change</p>}
      <table>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{rows}</tbody>
      </table>
      {note ? <p>{note}</p> : null}
      <footer>
        Plan {p.version}. Printed {dateOf(p.now, s.timeZone)}, {times.full(p.now)}. If a screen differs, trust the screen. A higher plan number replaces this page.
      </footer>
    </article>
  );
}

const SheetRows = ({ children }: { children: ReactNode }) => <>{children}</>;
