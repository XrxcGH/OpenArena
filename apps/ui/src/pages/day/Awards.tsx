/** The breaks between playoff matches, and the awards with their places. No winner stands anywhere. */

import { useState } from 'react';
import { breakRow, dayFormat, officialBreaks, playoffName, type DayAward, type DayPlan, type DayResult, type DaySeason } from '@openarena/domain';
import { NameBox } from './Blocks.js';
import { Choices, DayIcon, Line, Step, many, type Times } from './parts.js';
import type { Change } from './Questions.js';

export function Awards({ plan, season: s, result, times, now, change }: { plan: DayPlan; season: DaySeason; result: DayResult; times: Times; now: number | null; change: Change }) {
  const [picked, setPicked] = useState<string | null>(null);
  const format = dayFormat(plan, s);
  const official = format ? officialBreaks(format) : {};
  const ids = result.playoffs.filter((m) => official[m.id] !== undefined || (plan.playoffs?.breaks[m.id] ?? 0) > 0);
  const chosen = plan.awards.find((a) => a.id === picked) ?? null;
  const at = chosen ? plan.awards.indexOf(chosen) : -1;
  const before = (id: string | null) => (id && format ? `Before ${playoffName(format, id).toLowerCase()}` : 'At the end');
  const setBreak = (id: string, min: number) => change('Playoff break', { ...plan, playoffs: { ...plan.playoffs!, breaks: { ...plan.playoffs!.breaks, [id]: min } } });
  const set = (patch: Partial<DayAward>) => change('Award', { ...plan, awards: plan.awards.map((a) => (a.id === chosen!.id ? { ...a, ...patch } : a)) });
  const move = (by: number) => {
    const list = [...plan.awards];
    [list[at], list[at + by]] = [list[at + by]!, list[at]!];
    change('Award order', { ...plan, awards: list });
  };
  const add = () => {
    let n = 1;
    while (plan.awards.some((a) => a.id === `a${n}`)) n += 1;
    change('Add an award', { ...plan, awards: [...plan.awards, { id: `a${n}`, title: `Award ${plan.awards.length + 1}`, to: 'team', min: 3, before: null }] });
    setPicked(`a${n}`);
  };
  return (
    <div className="day-awards">
      {plan.playoffs && ids.length > 0 ? (
        <section aria-label="Playoff breaks">
          <h2>
            Playoff breaks
            <button type="button" className="day-soft" disabled={now !== null && result.playoffs.some((m) => m.start <= now)} onClick={() => change('Official breaks', { ...plan, playoffs: { ...plan.playoffs!, breaks: official } })}>
              Use official
            </button>
          </h2>
          {ids.map((m) => {
            const row = breakRow(plan, s, m.id);
            const awards = plan.awards.filter((a) => a.before === m.id).length;
            const fun = plan.blocks.filter((b) => b.place.at === 'playoff' && b.place.before === m.id);
            const items = [...fun.map((b) => b.title), awards > 0 ? many(awards, 'award') : ''].filter(Boolean).join(', ');
            return (
              <div key={m.id} className={`day-break${row.content > row.min ? ' warn' : ''}`}>
                <span className="day-name">
                  <b>{before(m.id)}</b>
                  <small>
                    {m.ifNeeded ? <em>If needed</em> : null}
                    {items ? `${items}, ${Math.ceil(row.content)} min` : 'Empty'}
                  </small>
                  <span className="day-fill">
                    <i style={{ width: `${Math.min(100, row.min > 0 ? (row.content / row.min) * 100 : row.content > 0 ? 100 : 0)}%` }} />
                  </span>
                </span>
                <Step label={`Break ${before(m.id).toLowerCase()}`} unit="min" value={row.min} min={0} max={120} disabled={now !== null && m.start <= now} onChange={(n) => setBreak(m.id, n)} />
                <span className="day-small">
                  <small>Official</small>
                  <b>{official[m.id] ?? 0} min</b>
                </span>
                <span className="day-small">
                  <small>Next start</small>
                  <b>{times.full(m.start)}</b>
                </span>
              </div>
            );
          })}
        </section>
      ) : null}
      <section aria-label="Awards">
        <h2>
          Awards
          <button type="button" className="day-soft" onClick={add}>
            <DayIcon name="plus" size={18} /> Award
          </button>
        </h2>
        {plan.awards.length === 0 ? <p className="day-none">No awards in this plan.</p> : null}
        {plan.awards.map((a, i) => (
          <div key={a.id}>
            <button type="button" className={`day-award${a === chosen ? ' on' : ''}`} aria-expanded={a === chosen} onClick={() => setPicked(a === chosen ? null : a.id)}>
              <i>{i + 1}</i>
              <b>{a.title}</b>
              <small>{a.to}</small>
              <span>{before(a.before)}</span>
              <em>{a.min} min</em>
            </button>
            {a === chosen ? (
              <div className="day-award-edit">
                <NameBox key={a.id} value={a.title} onChange={(title) => set({ title })} />
                <Line name="For">
                  <Choices label="For" items={[['team', 'Team'], ['alliance', 'Alliance'], ['person', 'Person']]} value={a.to} onChange={(to) => set({ to })} />
                </Line>
                <Line name="Minutes">
                  <Step label="Minutes" unit="min" value={a.min} min={1} max={60} onChange={(min) => set({ min })} />
                </Line>
                {plan.playoffs ? (
                  <Line name="Place">
                    <Choices label="Place" items={[...ids.map((m): [string, string] => [m.id, before(m.id)]), ['', 'At the end']]} value={a.before ?? ''} onChange={(id) => set({ before: id || null })} />
                  </Line>
                ) : null}
                <div className="day-three">
                  <button type="button" className="day-soft" disabled={at === 0} onClick={() => move(-1)}>
                    Earlier
                  </button>
                  <button type="button" className="day-soft" disabled={at === plan.awards.length - 1} onClick={() => move(1)}>
                    Later
                  </button>
                  <button type="button" className="day-remove" onClick={() => change('Remove an award', { ...plan, awards: plan.awards.filter((x) => x !== a) })}>
                    <DayIcon name="x" size={18} /> Remove
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ))}
      </section>
    </div>
  );
}
