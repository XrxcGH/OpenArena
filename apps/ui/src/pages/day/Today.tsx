/** The day of the event: on time or late, the ways through a late day, and the new times before they are published. */

import { matchShort, newTimes, type DayFacts, type DayPlan, type DayRun, type DaySeason, type DayWay, type OpenArenaState } from '@openarena/domain';
import { BlockRow, DayIcon, Strip, many, type Times } from './parts.js';

export function Today({ plan, season: s, run, ways, waiting = false, times, now, onChoose }: { waiting?: boolean; plan: DayPlan; season: DaySeason; run: DayRun; ways: DayWay[]; times: Times; now: number; onChoose: (way: DayWay) => void }) {
  const blocks = run.blocks.filter((b) => b.day === run.today);
  const ahead = blocks.filter((b) => !b.inside && b.end > now);
  return (
    <>
      <Strip blocks={blocks} times={times} timeZone={s.timeZone} now={now} />
      {ways.length > 1 ? (
        <section className="day-ways" aria-label="Ways to go on">
          {ways.map((w, i) => (
            <div key={w.id} className={w.id === 'keep' ? 'on' : ''}>
              <i>{i + 1}</i>
              <span className="day-name">
                <b>{w.title}</b>
                {w.lines.map((l) => (
                  <small key={l}>{l}</small>
                ))}
              </span>
              {w.run.days.map((d, day) =>
                day < run.today ? null : (
                  <span key={day} className={`day-small${d.roomMin < 0 ? ' warn' : ''}`}>
                    <b>{times.full(d.ends)}</b>
                    <small>Day {day + 1} ends</small>
                  </span>
                ),
              )}
              {w.id === 'keep' ? (
                <span className="day-now">Now</span>
              ) : (
                <button type="button" className="day-soft" onClick={() => onChoose(w)}>
                  Choose
                </button>
              )}
            </div>
          ))}
        </section>
      ) : (
        <section className="day-rows" aria-label="Still to come">
          {waiting ? <p className="day-none">The ways to catch up show when this match ends.</p> : null}
          <h3>Still to come</h3>
          {ahead.map((b) => (
            <BlockRow key={`${b.id}-${b.start}`} plan={plan} block={b} all={blocks} times={times} />
          ))}
          {ahead.length === 0 ? <p className="day-none">Nothing more is planned today.</p> : null}
        </section>
      )}
    </>
  );
}

/** Which matches get a later time. Nothing is saved before it is published. */
export function NewTimes({ state, facts, run, times }: { state: OpenArenaState; facts: DayFacts; run: DayRun; times: Times }) {
  const list = newTimes(facts, run);
  const teams = new Set(list.flatMap((c) => facts.matches.find((m) => m.key === c.matchKey)?.teams ?? []));
  return (
    <section className="day-new" aria-label="New times">
      <p>
        <DayIcon name="check" /> <b>No match is dropped.</b> No match gets an earlier time.
      </p>
      {list.length > 0 ? (
        <>
          <h3>
            {many(list.length, 'match', 'matches')} later, {many(teams.size, 'team')}
          </h3>
          <ul>
            {list.map((c) => (
              <li key={c.matchKey}>
                <b>{matchShort(state.matches.byKey[c.matchKey]!.match)}</b>
                <s>{times.full(c.was)}</s>
                <DayIcon name="next" size={16} />
                <strong>{times.full(c.start)}</strong>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>All matches keep the times teams have.</p>
      )}
    </section>
  );
}
