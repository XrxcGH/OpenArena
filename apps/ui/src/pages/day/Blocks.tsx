/** One day of the plan: the blocks in order, and the chosen one with everything that can change about it. */

import { useMemo, useState } from 'react';
import { addBlock, blockSec, funInLunchSec, lunchOf, placesFor, removeBlock, setFunCount, type DayBlock, type DayPlan, type DayResult, type DaySeason, type TimedBlock } from '@openarena/domain';
import { BlockRow, DayIcon, KindIcon, Line, OnOff, Step, Strip, TimeBox, many, type Times } from './parts.js';
import type { Change } from './Questions.js';

const ADD: Array<[Exclude<DayBlock['kind'], 'fun'> | 'robots' | 'people', TimedBlock['kind'], string, string]> = [
  ['robots', 'fun', 'Mentor matches', '13 min for one'],
  ['people', 'fun', 'Human player matches', '31 min for one'],
  ['break', 'break', 'Break', '15 min'],
  ['ceremony', 'ceremony', 'Ceremony', '10 min'],
  ['fieldOpen', 'fieldOpen', 'Field open for teams', '30 min, before Q1'],
  ['practice', 'practice', 'Practice', 'You type the length'],
  ['own', 'own', 'Own block', 'Your name and length'],
  ['lunch', 'lunch', 'Lunch', '60 min'],
  ['packUp', 'packUp', 'Pack up', '45 min'],
];

interface Props {
  plan: DayPlan;
  season: DaySeason;
  result: DayResult;
  day: number;
  times: Times;
  /** The schedule is published: its matches stay, and what has begun too. */
  now: number | null;
  matchRunning: boolean;
  change: Change;
  onAwards: () => void;
  onEvent: () => void;
}

export function Blocks({ plan, season: s, result, day, times, now, matchRunning, change, onAwards, onEvent }: Props) {
  const blocks = result.blocks.filter((b) => b.day === day);
  const rows = blocks.filter((b) => !b.inside);
  const [picked, setPicked] = useState<string | null>(null);
  const [view, setView] = useState<'block' | 'add' | 'where'>('block');
  const [all, setAll] = useState(false);
  const chosen = blocks.find((b) => b.id === picked) ?? rows.find((b) => b.kind === 'lunch') ?? rows.find((b) => b.kind !== 'doors') ?? null;
  const pick = (id: string) => {
    setPicked(id);
    setView('block');
  };
  const early = rows.filter((b) => b.kind === 'doors' || plan.blocks.find((x) => x.id === b.id)?.place.at === 'start');
  const shown = all || early.length < 3 ? rows : rows.filter((b) => !early.includes(b) || b.id === chosen?.id);
  const add = (kind: (typeof ADD)[number][0], title: string) => {
    if (kind === 'robots' || kind === 'people') {
      const next = setFunCount(plan, s, kind, plan.blocks.reduce((n, b) => n + (b.fun?.who === kind ? b.fun.count : 0), 0) + 1);
      change(title, next);
      setView('block');
      return;
    }
    const r = addBlock(plan, kind, day, result.blocks);
    change(title, r.plan);
    pick(r.id);
  };
  return (
    <>
      <div className="day-strip-row">
        <Strip blocks={blocks} times={times} timeZone={s.timeZone} chosen={chosen?.id ?? null} onPick={pick} {...(now !== null ? { now } : {})} />
        <button type="button" className="day-add" aria-pressed={view === 'add'} onClick={() => setView(view === 'add' ? 'block' : 'add')}>
          <DayIcon name="plus" /> Add
        </button>
      </div>
      {view === 'add' ? (
        <section className="day-kinds" aria-label="Add a block">
          {ADD.map(([kind, icon, name, line]) => {
            const has = kind === 'lunch' ? lunchOf(plan, day, result.blocks) !== undefined : kind === 'packUp' && plan.blocks.some((b) => b.kind === 'packUp');
            return (
              <button type="button" key={kind} disabled={has} onClick={() => add(kind, name)}>
                <KindIcon kind={icon} />
                <b>{name}</b>
                <small>{has ? 'It is there already' : line}</small>
              </button>
            );
          })}
        </section>
      ) : (
        <div className="day-two">
          <div className="day-rows">
            {shown.map((b) => (
              <BlockRow key={`${b.id}-${b.start}`} plan={plan} block={b} all={blocks} times={times} on={b.id === chosen?.id} past={now !== null && b.end <= now} onPick={() => pick(b.id)} />
            ))}
            {early.length >= 3 ? (
              <button type="button" className="day-row more" aria-expanded={all} onClick={() => setAll(!all)}>
                <span className="day-name">
                  <b>{all ? 'Fewer blocks' : `${early.length} more blocks`}</b>
                  <small>{early.map((b) => b.title).join(', ')}</small>
                </span>
              </button>
            ) : null}
            {rows.length === 0 ? <p className="day-none">Nothing is on this day. Give it more time in the questions, or make it a day less.</p> : null}
          </div>
          {chosen && view === 'where' ? <Where plan={plan} season={s} block={chosen} before={result} times={times} change={change} onClose={() => setView('block')} /> : chosen ? <Panel key={chosen.id} plan={plan} season={s} result={result} block={chosen} times={times} now={now} matchRunning={matchRunning} change={change} onAwards={onAwards} onEvent={onEvent} onWhere={() => setView('where')} onPick={pick} blocks={blocks} /> : null}
        </div>
      )}
    </>
  );
}

function Panel({ plan, season: s, result, block, blocks, times, now, matchRunning, change, onAwards, onEvent, onWhere, onPick }: Omit<Props, 'day'> & { block: TimedBlock; blocks: TimedBlock[]; onWhere: () => void; onPick: (id: string) => void }) {
  const own = plan.blocks.find((b) => b.id === block.id);
  const begun = now !== null && block.start <= now;
  const fixAt = times.box(block.start);
  const head = (remove?: () => void) => (
    <h2>
      <KindIcon kind={block.kind} />
      <span>{block.title}</span>
      {remove ? (
        <button type="button" className="day-remove" disabled={begun} onClick={remove}>
          <DayIcon name="x" size={18} /> Remove
        </button>
      ) : null}
    </h2>
  );
  const ends = result.finish ? (
    <div className="day-fin">
      <h3>Day {result.days.length} ends</h3>
      <div>
        <b>{times.full(result.finish.short)}</b>
        <span>No last final</span>
      </div>
      <div className="on">
        <b>{times.full(result.finish.planned)}</b>
        <span>Planned</span>
      </div>
      <div>
        <b>{times.full(result.finish.long)}</b>
        <span>All goes long</span>
      </div>
    </div>
  ) : null;

  if (!own) {
    if (block.kind === 'selection' && plan.selection) {
      const sel = plan.selection;
      const set = (patch: Partial<typeof sel>) => change('Selection', { ...plan, selection: { ...sel, ...patch } });
      return (
        <aside className="day-panel">
          {head()}
          <Line name="Fixed time">
            <OnOff label="Selection at a fixed time" on={sel.at !== null} disabled={begun} onChange={(on) => set({ at: on ? fixAt : null })} />
          </Line>
          {sel.at !== null ? (
            <Line name="Not before">
              <TimeBox label="Selection starts" value={sel.at} disabled={begun} onChange={(at) => set({ at })} />
            </Line>
          ) : null}
          <Line name="After Q">
            <Step label="Minutes after the last match" unit="min" value={sel.beforeMin} min={0} max={120} disabled={begun} onChange={(n) => set({ beforeMin: n })} />
          </Line>
          {sel.pickSec.map((sec, i) => (
            <Line key={i} name={sel.pickSec.length > 1 ? `Pick ${i + 1}` : 'A pick'}>
              {s.event?.pickSec ? (
                <button type="button" className="day-soft" title="Change it on the Event page" onClick={onEvent}>
                  {sec} sec
                </button>
              ) : (
              <Step label={`Seconds for pick ${i + 1}`} unit="sec" value={sec} min={15} max={600} by={15} disabled={begun} onChange={(n) => set({ pickSec: sel.pickSec.map((x, j) => (i === j ? n : x)) })} />
              )}
            </Line>
          ))}
          {!plan.blocks.some((b) => b.place.at === 'selection') && plan.playoffs?.day === sel.day ? (
            <Line name="Then a gap">
              <Step label="Minutes before the playoffs" unit="min" value={sel.gapMin} min={0} max={240} by={5} disabled={begun} onChange={(n) => set({ gapMin: n })} />
            </Line>
          ) : null}
        </aside>
      );
    }
    if (block.kind === 'playoffs' && plan.playoffs) {
      const po = plan.playoffs;
      return (
        <aside className="day-panel">
          {head()}
          <Line name="Fixed time">
            <OnOff label="Playoffs at a fixed time" on={po.at !== null} disabled={begun} onChange={(on) => change('Playoffs', { ...plan, playoffs: { ...po, at: on ? fixAt : null } })} />
          </Line>
          {po.at !== null ? (
            <Line name="Not before">
              <TimeBox label="Playoffs start" value={po.at} disabled={begun} onChange={(at) => change('Playoffs', { ...plan, playoffs: { ...po, at } })} />
            </Line>
          ) : null}
          {ends}
          <button type="button" className="day-soft" onClick={onAwards}>
            Breaks and awards <DayIcon name="next" size={18} />
          </button>
        </aside>
      );
    }
    if (block.kind === 'awards') {
      return (
        <aside className="day-panel">
          {head()}
          <Line name="Fixed time">
            <OnOff label="Awards at a fixed time" on={plan.awardsAt !== null} disabled={begun} onChange={(on) => change('Awards', { ...plan, awardsAt: on ? fixAt : null })} />
          </Line>
          {plan.awardsAt !== null ? (
            <Line name="Not before">
              <TimeBox label="Awards start" value={plan.awardsAt} disabled={begun} onChange={(at) => change('Awards', { ...plan, awardsAt: at })} />
            </Line>
          ) : null}
          {ends}
          <button type="button" className="day-soft" onClick={onAwards}>
            Breaks and awards <DayIcon name="next" size={18} />
          </button>
        </aside>
      );
    }
    return (
      <aside className="day-panel">
        {head()}
        <p>{block.kind === 'doors' ? 'The doors open at the time in the questions.' : `A match starts every ${Math.floor(plan.cycleSec / 60)}:${String(plan.cycleSec % 60).padStart(2, '0')}${s.fieldIds.length > 1 ? ` on each of ${s.fieldIds.length} fields` : ''}. Teams rest ${plan.restMin} minutes or more. These matches fill what the other blocks leave.`}</p>
      </aside>
    );
  }

  const set = (what: string, patch: Partial<DayBlock>) => change(what, { ...plan, blocks: plan.blocks.map((b) => (b.id === own.id ? { ...b, ...patch } : b)) });
  const { place } = own;
  /** A lunch stays on its day, also when its match goes to another one. */
  const onDay = own.kind === 'lunch' ? { day: block.day } : {};
  /** Where the block follows on when its clock time goes away. */
  const free = (): DayBlock['place'] => {
    if (plan.selection?.day === block.day && result.blocks.some((b) => b.kind === 'selection' && b.end <= block.start)) return { at: 'selection' };
    const before = result.starts.filter((t) => t < block.start).length;
    return before > 0 ? { at: 'match', number: before, ...onDay } : own.kind === 'lunch' ? place : { at: 'start', day: block.day };
  };
  const crew = own.kind === 'lunch' ? Math.floor((blockSec(plan, own, s) - funInLunchSec(plan, own.id, s)) / 60) : null;
  const inside = blocks.filter((b) => b.inside === own.id);
  const where = place.at === 'lunch' ? 'Inside lunch' : place.at === 'dayEnd' ? `End of day ${place.day + 1}` : place.at === 'qualEnd' ? 'End of qualification' : place.at === 'selection' ? 'After selection' : place.at === 'end' ? 'At the end' : place.at === 'start' ? 'Before the first match' : place.at === 'playoff' ? 'In a playoff break' : '';
  return (
    <aside className="day-panel">
      {head(() => change(`Remove ${own.title.toLowerCase()}`, removeBlock(plan, s, own.id)))}
      {own.kind === 'own' || own.kind === 'ceremony' || own.kind === 'practice' ? <NameBox value={own.title} disabled={begun} onChange={(title) => set(title, { title })} /> : null}
      {place.at === 'time' ? (
        <Line name="Starts">
          <TimeBox label={`${own.title} starts`} value={place.time} disabled={begun} onChange={(time) => set(own.title, { place: { ...place, time } })} />
        </Line>
      ) : place.at === 'match' ? (
        <Line name="After Q">
          <Step label="After match" value={place.number} min={1} max={999} disabled={begun} onChange={(n) => set(own.title, { place: { at: 'match', number: n, ...onDay } })} />
        </Line>
      ) : (
        <Line name="Place">
          <span className="day-where">{where}</span>
        </Line>
      )}
      {own.fun ? (
        <Line name="How many">
          <Step label={own.title} value={own.fun.count} min={1} max={9} disabled={begun} onChange={(n) => set(own.title, { fun: { ...own.fun!, count: n } })} />
        </Line>
      ) : (
        <Line name="Length">
          <Step label={`${own.title}, minutes`} unit="min" value={own.min} min={own.kind === 'lunch' ? 15 : 5} max={own.kind === 'lunch' ? 240 : 600} by={5} disabled={begun} onChange={(n) => set(`${own.title} to ${n} min`, { min: n })} />
        </Line>
      )}
      {place.at === 'lunch' || own.kind === 'packUp' ? null : (
        <Line name="Fixed time">
          <OnOff label="Fixed time" on={place.at === 'time'} disabled={begun} onChange={(on) => set(own.title, { place: on ? { at: 'time', day: block.day, time: fixAt } : free() })} />
        </Line>
      )}
      {crew !== null ? (
        <div className={`day-crew${crew < plan.crewLunchMin ? ' warn' : ''}`}>
          <DayIcon name="people" /> Crew keeps {crew} min
        </div>
      ) : null}
      {inside.map((b) => (
        <button type="button" key={b.id} className="day-soft" onClick={() => onPick(b.id)}>
          {many(plan.blocks.find((x) => x.id === b.id)?.fun?.count ?? 1, 'match', 'matches')} inside: {b.title}
        </button>
      ))}
      <div className="day-three">
        <button type="button" className="day-soft" disabled={begun || (place.at !== 'time' && place.at !== 'match')} onClick={() => set(`${own.title} earlier`, { place: earlier(place, -1) })}>
          Earlier
        </button>
        <button type="button" className="day-soft" disabled={begun || (place.at !== 'time' && place.at !== 'match')} onClick={() => set(`${own.title} later`, { place: earlier(place, 1) })}>
          Later
        </button>
        <button type="button" className="day-soft" disabled={now !== null || matchRunning} title={now !== null ? 'The schedule is published. Change the time instead.' : matchRunning ? 'Wait until the match ends.' : undefined} onClick={onWhere}>
          <DayIcon name="pin" size={18} /> Where
        </button>
      </div>
    </aside>
  );
}

/** Fifteen minutes, or two matches, either way. */
function earlier(place: DayBlock['place'], way: 1 | -1): DayBlock['place'] {
  if (place.at === 'match') return { ...place, number: Math.max(1, place.number + 2 * way) };
  if (place.at !== 'time') return place;
  const [h, m] = place.time.split(':').map(Number);
  const min = Math.min(24 * 60 - 15, Math.max(0, h! * 60 + m! + 15 * way));
  return { ...place, time: `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}` };
}

export function NameBox({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const done = () => {
    if (text !== null && text.trim() && text.trim() !== value) onChange(text.trim());
    setText(null);
  };
  return (
    <Line name="Name">
      <input className="day-text" aria-label="Name" maxLength={40} disabled={disabled} value={text ?? value} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => (e.key === 'Enter' ? done() : undefined)} />
    </Line>
  );
}

function Where({ plan, season, block, before, times, change, onClose }: { plan: DayPlan; season: DaySeason; block: TimedBlock; before: DayResult; times: Times; change: Change; onClose: () => void }) {
  const places = useMemo(() => placesFor(plan, season, block.id), [plan, season, block.id]);
  const now = JSON.stringify(plan.blocks.find((b) => b.id === block.id)?.place);
  return (
    <aside className="day-panel where">
      <h2>
        <KindIcon kind={block.kind} />
        <span>{block.title}</span>
        <button type="button" className="day-soft" onClick={onClose}>
          Cancel
        </button>
      </h2>
      <table>
        <thead>
          <tr>
            <th>Place, best first</th>
            <th>Each</th>
            {before.days.map((_, i) => (
              <th key={i}>Day {i + 1} ends</th>
            ))}
            <th />
          </tr>
        </thead>
        <tbody>
          {places.map((p) => {
            const on = JSON.stringify(p.place) === now;
            return (
              <tr key={p.label} className={p.why ? 'no' : on ? 'on' : ''}>
                <td>{p.label}</td>
                {p.result ? (
                  <>
                    <td>
                      <i className={p.result.each < before.each ? 'warn' : ''}>{p.result.each}</i>
                    </td>
                    {p.result.days.map((d, i) => (
                      <td key={i}>{times.full(d.ends)}</td>
                    ))}
                    <td>
                      <button
                        type="button"
                        className="day-soft"
                        disabled={on}
                        onClick={() => {
                          change(block.title, { ...plan, blocks: plan.blocks.map((b) => (b.id === block.id ? { ...b, place: p.place } : b)) });
                          onClose();
                        }}
                      >
                        {on ? 'Here' : 'Choose'}
                      </button>
                    </td>
                  </>
                ) : (
                  <td colSpan={before.days.length + 2}>{p.why}</td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </aside>
  );
}
