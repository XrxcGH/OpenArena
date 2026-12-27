/** The six questions. The result shows from the first answer. */

import { useRef, useState, type ReactNode } from 'react';
import { MOST_MATCHES_PER_TEAM, awardPlaces, eventFormat, formatForTeams, funCount, lunchOf, movePlayoffs, moveSelection, placeAwards, placeFunAgain, setDayCount, setFunCount, setPlayoffs, type DayPlan, type DaySeason, type TimedBlock } from '@openarena/domain';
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

export function Questions({ plan, season: s, solved, each, listed, empty, badDay, locked, change, onEvent }: { plan: DayPlan; season: DaySeason; /** Where the blocks fall, and how many matches each team gets. */ solved: readonly TimedBlock[]; each: number; listed: number; empty: boolean; badDay: number | null; locked: boolean; change: Change; onEvent: () => void }) {
  const [more, setMore] = useState(false);
  /** What "None" took out, so choosing a day again brings it back. */
  const without = useRef<Pick<DayPlan, 'selection' | 'playoffs'> | null>(null);
  const playoffs = (d: number) => {
    if (d < 0) {
      if (plan.playoffs) without.current = { selection: plan.selection, playoffs: plan.playoffs };
      return change('Playoffs', setPlayoffs(plan, s, null, 0, 0));
    }
    const from = plan.playoffs ? plan : { ...plan, ...without.current };
    change('Playoffs', movePlayoffs(from, s, from.playoffs?.formatId ?? eventFormat(plan.teams, s)?.id ?? s.formats[0]!.id, d));
  };
  const days = plan.days.length;
  const official = formatForTeams(plan.teams, s);
  const format = s.formats.find((f) => f.id === plan.playoffs?.formatId);
  const day = (i: number, what: string, patch: Partial<DayPlan['days'][number]>) => change(`Day ${i + 1}: ${what}`, { ...plan, days: plan.days.map((d, j) => (j === i ? { ...d, ...patch } : d)) });
  // The bracket goes by the event settings, or by the number of teams (followSettings).
  const teams = (n: number) => change(`${n} teams`, { ...plan, teams: n });
  const lunch = (i: number, patch: { time?: string; min?: number }) => {
    const b = lunchOf(plan, i, solved);
    if (b) change(`Lunch day ${i + 1}`, { ...plan, blocks: plan.blocks.map((x) => (x === b ? { ...b, ...(patch.min ? { min: patch.min } : {}), ...(patch.time ? { place: { at: 'time' as const, day: i, time: patch.time } } : {}) } : x)) });
  };
  const afterSelection = (i: number, on: boolean) => {
    const b = lunchOf(plan, i, solved);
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
          <Choices label="Days" items={[1, 2, 3].map((n) => [n, String(n)])} value={empty ? null : days} disabled={off} onChange={(n) => change(`${n} ${n === 1 ? 'day' : 'days'}`, setDayCount(plan, n, solved))} />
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
            <div className="day-box">
              <small>Most matches for each team</small>
              <Step label="Most matches for each team" value={plan.mostEach ?? (each || null)} min={1} max={MOST_MATCHES_PER_TEAM} disabled={locked} onChange={(n) => change('Most matches', { ...plan, mostEach: n })} />
              <button type="button" className={`day-soft${plan.mostEach === null ? ' on' : ''}`} aria-pressed={plan.mostEach === null} disabled={locked} onClick={() => change('Most matches', { ...plan, mostEach: plan.mostEach === null ? Math.max(1, each) : null })}>
                As many as fit
              </button>
            </div>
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
          </div>
        </section>
      ) : null}
      <Question n={3} name="When is lunch">
        {plan.days.map((d, i) => {
          const b = lunchOf(plan, i, solved);
          return (
            <div key={d.date} className="day-lunch">
              <em>Day {i + 1}</em>
              {b ? (
                <>
                  {b.place.at === 'time' ? <TimeBox label={`Lunch, day ${i + 1}`} value={b.place.time} disabled={off} onChange={(time) => lunch(i, { time })} /> : null}
                  {b.place.at === 'match' ? <span>After Q{b.place.number}</span> : null}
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
          onChange={playoffs}
        />
        {plan.playoffs && plan.selection && !empty ? (
          <>
            <Box name={format === official ? `Official for ${plan.teams} teams` : official ? `Official is ${official.alliances}` : 'Alliances'}>
              <button type="button" className="day-soft" onClick={onEvent}>
                {format?.alliances} alliances. Change it on the Event page
              </button>
            </Box>
            {plan.playoffs.day > 0 ? (
              <Box name="Selection">
                <select value={plan.selection.day} disabled={off} onChange={(e) => change('Selection', moveSelection(plan, s, plan.playoffs!.formatId, plan.playoffs!.day, Number(e.target.value)))}>
                  {Array.from({ length: plan.playoffs.day + 1 }, (_, back) => (
                    <option key={back} value={plan.playoffs!.day - back}>
                      {back === 0 ? 'Same day' : back === 1 ? 'The day before' : `Day ${plan.playoffs!.day - back + 1}`}
                    </option>
                  ))}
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
