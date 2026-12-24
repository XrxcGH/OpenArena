/** The six questions. The result shows from the first answer. */

import { useState, type ReactNode } from 'react';
import { awardPlaces, formatForTeams, funCount, lunchOf, placeAwards, placeFunAgain, setDayCount, setFunCount, setPlayoffs, type DayPlan, type DaySeason } from '@openarena/domain';
import { Choices, OnOff, Step, TimeBox } from './parts.js';

export type Change = (what: string, plan: DayPlan) => void;

function Question({ n, name, children }: { n: number; name: string; children: ReactNode }) {
  return (
    <section className="day-q" aria-label={name}>
      <span>{n}</span>
      <h3>{name}</h3>
      <div>{children}</div>
    </section>
  );
}

const Box = ({ name, children }: { name: string; children: ReactNode }) => (
  <label className="day-box">
    <small>{name}</small>
    {children}
  </label>
);

export function Questions({ plan, season: s, listed, empty, badDay, locked, change }: { plan: DayPlan; season: DaySeason; listed: number; empty: boolean; badDay: number | null; locked: boolean; change: Change }) {
  const [more, setMore] = useState(false);
  const days = plan.days.length;
  const official = formatForTeams(plan.teams, s);
  const format = s.formats.find((f) => f.id === plan.playoffs?.formatId);
  const day = (i: number, what: string, patch: Partial<DayPlan['days'][number]>) => change(`Day ${i + 1}: ${what}`, { ...plan, days: plan.days.map((d, j) => (j === i ? { ...d, ...patch } : d)) });
  const teams = (n: number) => {
    const next = { ...plan, teams: n };
    const now = formatForTeams(n, s);
    // The bracket follows the number of teams for as long as it is the official one.
    const follows = plan.playoffs && plan.selection && plan.playoffs.formatId === official?.id && now;
    change(`${n} teams`, follows ? setPlayoffs(next, s, now.id, plan.playoffs!.day, plan.selection!.day) : next);
  };
  const lunch = (i: number, patch: { time?: string; min?: number }) => {
    const b = lunchOf(plan, i);
    if (b) change(`Lunch day ${i + 1}`, { ...plan, blocks: plan.blocks.map((x) => (x === b ? { ...b, ...(patch.min ? { min: patch.min } : {}), ...(patch.time ? { place: { at: 'time' as const, day: i, time: patch.time } } : {}) } : x)) });
  };
  const afterSelection = (i: number, on: boolean) => {
    const b = lunchOf(plan, i);
    if (b) change(`Lunch day ${i + 1}`, { ...plan, blocks: plan.blocks.map((x) => (x === b ? { ...b, place: on ? { at: 'selection' as const } : { at: 'time' as const, day: i, time: '12:00' } } : x)) });
  };
  const off = locked || empty;
  return (
    <div className="day-questions">
      <Question n={1} name="How many teams">
        <Step label="Teams" value={empty ? null : plan.teams} min={s.perMatch} max={200} disabled={locked} onChange={teams} />
        {listed > 0 && listed !== plan.teams && !locked ? (
          <button type="button" className="day-soft warn" onClick={() => teams(listed)}>
            Use the {listed} in the team list
          </button>
        ) : (
          <small>{listed > 0 ? 'As many as in the team list' : 'What you expect. The real list can come later'}</small>
        )}
      </Question>
      <Question n={2} name="How many days">
        <div className="day-stack">
          <Choices label="Days" items={[1, 2, 3].map((n) => [n, String(n)])} value={empty ? null : days} disabled={off} onChange={(n) => change(`${n} ${n === 1 ? 'day' : 'days'}`, setDayCount(plan, n))} />
          <button type="button" className="day-soft" aria-expanded={more} disabled={off} onClick={() => setMore(!more)}>
            {more ? 'Less' : 'More'}
          </button>
        </div>
        <div className="day-days">
          {plan.days.map((d, i) => (
            <div key={d.date}>
              <em>Day {i + 1}</em>
              <Box name="Doors open">
                <TimeBox label={`Day ${i + 1}, doors open`} value={d.doors} disabled={off} onChange={(t) => day(i, 'doors', { doors: t })} />
              </Box>
              <Box name="First match">
                <TimeBox label={`Day ${i + 1}, first match`} value={d.first} disabled={off} onChange={(t) => day(i, 'first match', { first: t })} />
              </Box>
              <Box name="Last thing ends">
                <TimeBox label={`Day ${i + 1}, last thing ends`} value={d.stop} disabled={empty} bad={badDay === i} onChange={(t) => day(i, 'stop', { stop: t })} />
              </Box>
            </div>
          ))}
        </div>
      </Question>
      {more && !empty ? (
        <section className="day-q day-more" aria-label="More">
          <div>
            <Box name="A match starts every, seconds">
              <Step label="Seconds between match starts" value={plan.cycleSec} min={s.matchSec + 30} max={3600} by={30} disabled={locked} onChange={(n) => change('Time between matches', { ...plan, cycleSec: n })} />
            </Box>
            <Box name="Rest between matches">
              <Step label="Rest between matches" unit="min" value={plan.restMin} min={0} max={60} disabled={locked} onChange={(n) => change('Rest', { ...plan, restMin: n })} />
            </Box>
            <Box name="Keep free each day">
              <Step label="Minutes kept free" unit="min" value={plan.keepFreeMin ?? 10} min={0} max={90} by={5} disabled={locked} onChange={(n) => change('Free time', { ...plan, keepFreeMin: n })} />
            </Box>
            <Box name="The crew's own lunch">
              <Step label="The crew's own lunch" unit="min" value={plan.crewLunchMin} min={15} max={90} by={5} onChange={(n) => change("The crew's lunch", { ...plan, crewLunchMin: n })} />
            </Box>
            <div className="day-box">
              <small>Fun matches inside lunch</small>
              <OnOff label="Fun matches inside lunch" on={plan.funInLunch} disabled={locked} onChange={(on) => change('Fun matches', placeFunAgain({ ...plan, funInLunch: on }, s))} />
            </div>
            {plan.days.map((d, i) => (
              <Box key={d.date} name={`Building closes, day ${i + 1}`}>
                <TimeBox label={`Building closes, day ${i + 1}`} value={d.closes} onChange={(t) => day(i, 'building closes', { closes: t })} />
              </Box>
            ))}
            <Box name="A late day: shortest break">
              <Step label="Shortest break" unit="min" value={plan.least.breakMin} min={0} max={30} onChange={(n) => change('Shortest break', { ...plan, least: { ...plan.least, breakMin: n } })} />
            </Box>
            <Box name="Shortest award">
              <Step label="Shortest award" unit="min" value={plan.least.awardMin} min={1} max={15} onChange={(n) => change('Shortest award', { ...plan, least: { ...plan.least, awardMin: n } })} />
            </Box>
            <Box name="Shortest lunch">
              <Step label="Shortest lunch" unit="min" value={plan.least.lunchMin} min={15} max={90} by={5} onChange={(n) => change('Shortest lunch', { ...plan, least: { ...plan.least, lunchMin: n } })} />
            </Box>
          </div>
        </section>
      ) : null}
      <Question n={3} name="When is lunch">
        {plan.days.map((d, i) => {
          const b = lunchOf(plan, i);
          return (
            <div key={d.date} className="day-lunch">
              <em>Day {i + 1}</em>
              {b ? (
                <>
                  {b.place.at === 'time' ? <TimeBox label={`Lunch, day ${i + 1}`} value={b.place.time} disabled={off} onChange={(time) => lunch(i, { time })} /> : null}
                  {plan.selection?.day === i ? (
                    <button type="button" className={`day-soft${b.place.at === 'selection' ? ' on' : ''}`} aria-pressed={b.place.at === 'selection'} disabled={off} onClick={() => afterSelection(i, b.place.at !== 'selection')}>
                      After selection
                    </button>
                  ) : null}
                  <Step label={`Minutes of lunch, day ${i + 1}`} unit="min" value={b.min} min={15} max={180} by={5} disabled={off} onChange={(min) => lunch(i, { min })} />
                </>
              ) : (
                <small>No lunch</small>
              )}
            </div>
          );
        })}
      </Question>
      <Question n={4} name="Playoffs">
        <Choices
          label="Playoffs"
          items={[...plan.days.map((_, i): [number, string] => [i, days === 1 ? 'Yes' : i === days - 1 ? 'Last day' : `Day ${i + 1}`]).reverse(), [-1, 'None']]}
          value={empty ? null : (plan.playoffs?.day ?? -1)}
          disabled={off || s.formats.length === 0}
          onChange={(d) => change('Playoffs', setPlayoffs(plan, s, d < 0 ? null : (plan.playoffs?.formatId ?? official?.id ?? s.formats[0]!.id), d, Math.min(plan.selection?.day ?? d, d)))}
        />
        {plan.playoffs && plan.selection && !empty ? (
          <>
            <Box name={format === official ? `Official for ${plan.teams} teams` : official ? `Official is ${official.alliances}` : 'Alliances'}>
              <select value={plan.playoffs.formatId} disabled={off} onChange={(e) => change('Alliances', setPlayoffs(plan, s, e.target.value, plan.playoffs!.day, plan.selection!.day))}>
                {s.formats.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.alliances} alliances{s.formats.filter((x) => x.alliances === f.alliances).length > 1 ? `, ${f.label}` : ''}
                  </option>
                ))}
              </select>
            </Box>
            {plan.playoffs.day > 0 ? (
              <Box name="Selection">
                <select value={plan.selection.day} disabled={off} onChange={(e) => change('Selection', setPlayoffs(plan, s, plan.playoffs!.formatId, plan.playoffs!.day, Number(e.target.value)))}>
                  <option value={plan.playoffs.day}>Same day</option>
                  <option value={plan.playoffs.day - 1}>The day before</option>
                </select>
              </Box>
            ) : null}
          </>
        ) : null}
      </Question>
      <Question n={5} name="Fun matches">
        {(['robots', 'people'] as const).map((who) => (
          <div key={who} className="day-fun">
            <em>{who === 'robots' ? 'Mentor' : 'Human player'}</em>
            <Step label={who === 'robots' ? 'Mentor matches' : 'Human player matches'} value={empty ? null : funCount(plan, who)} min={0} max={9} disabled={off} onChange={(n) => change('Fun matches', setFunCount(plan, s, who, n))} />
          </div>
        ))}
        <button type="button" className="day-soft end" disabled={off || !plan.blocks.some((b) => b.fun)} onClick={() => change('Fun matches', placeFunAgain(plan, s))}>
          Place for me
        </button>
      </Question>
      <Question n={6} name="Awards">
        <Choices label="Awards" items={plan.playoffs ? [['end', 'All at the end'], ['breaks', 'In the playoff breaks'], ['none', 'None']] : [['end', 'All at the end'], ['none', 'None']]} value={empty ? null : awardPlaces(plan)} disabled={empty} onChange={(w) => change('Awards', placeAwards(plan, s, w))} />
      </Question>
    </div>
  );
}
