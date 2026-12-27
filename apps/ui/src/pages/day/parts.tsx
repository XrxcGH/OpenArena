/** The pieces of the day plan page: icons, the result band, the day drawn to scale, block rows, and number and time boxes. */

import { useEffect, useState, type ReactNode } from 'react';
import type { DayPlan, TimedBlock } from '@openarena/domain';
import { clock, eventNow, timeOf } from '../../lib/time.js';

const PATHS: Record<string, string> = {
  match: 'M7 6h10c3 0 5 4 5 9 0 4-3.5 4-5.5 1h-9C5.5 19 2 19 2 15c0-5 2-9 5-9zM8 9.5v4M6 11.500h4M16 11.500h.01',
  clock: 'M12 3a9 9 0 1 0 .01 0M12 7v5l3.500 2.500',
  star: 'M12 3l2.700 6 6.300.700-4.700 4.300 1.300 6.500-5.600-3.300-5.600 3.300 1.300-6.500L3 9.700 9.300 9z',
  people: 'M9 4a4 4 0 1 0 .01 0M2 21a7 7 0 0 1 14 0M16 4.500a4 4 0 0 1 0 7M18.500 15a7 7 0 0 1 3.500 6',
  cup: 'M7 3h10v7a5 5 0 0 1-10 0zM7 5H3v2a4 4 0 0 0 4 4M17 5h4v2a4 4 0 0 1-4 4M12 15v5M7.500 21h9',
  redo: 'M20 5v6h-6M19.5 11A8 8 0 1 0 20 15',
  talk: 'M3 4h18v12H11l-5 4.500V16H3z',
  pen: 'M4 20l1-4.500L16.500 4l3.500 3.500L8.500 19z',
  pin: 'M12 21.500s7-6.500 7-12a7 7 0 0 0-14 0c0 5.5 7 12 7 12zM12 7a2.500 2.500 0 1 0 .01 0',
  undo: 'M9 5L4 10l5 5M4 10h10a5 5 0 0 1 0 10h-3',
  calendar: 'M4 6h16v15H4zM4 11h16M8 3v5M16 3v5',
  food: 'M7 3v18M3.500 3v5a3.500 3.500 0 0 0 7 0V3M17 21V3c-2.500 1.500-3.500 4.500-3.500 8 0 2 1 3 3.500 3',
  door: 'M5 21V3h14v18M2.500 21h19M15 12.500h.01',
  box: 'M3 8l9-5 9 5v9l-9 5-9-5zM3 8l9 5 9-5M12 13v9',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  check: 'M4 13l5 5L20 6',
  x: 'M5 5l14 14M19 5L5 19',
  warn: 'M12 3L2 20h20zM12 9v5M12 17h.01',
  next: 'M9 4l8 8-8 8',
};

export function DayIcon({ name, size = 22 }: { name: string; size?: number }) {
  return (
    <svg className="day-icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name] ?? PATHS.clock} />
    </svg>
  );
}

const ICONS: Record<TimedBlock['kind'], string> = { qualification: 'match', lunch: 'food', break: 'clock', fun: 'star', selection: 'people', playoffs: 'cup', awards: 'star', doors: 'door', fieldOpen: 'door', practice: 'redo', ceremony: 'talk', packUp: 'box', own: 'pen' };

export function KindIcon({ kind }: { kind: TimedBlock['kind'] }) {
  return (
    <span className={`day-kind k-${kind}`}>
      <DayIcon name={ICONS[kind]} size={26} />
    </span>
  );
}

export const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;

/** Times on the page: to the nearest minute, by the event's clock. */
export interface Times {
  /** "5:31 PM" */
  full: (ms: number | null | undefined) => string;
  /** "17:31", for a time box. */
  box: (ms: number) => string;
}

export function timesIn(timeZone: string | undefined): Times {
  const near = (ms: number) => Math.round(ms / 60_000) * 60_000;
  return {
    full: (ms) => (ms === null || ms === undefined || !Number.isFinite(ms) ? '-:--' : timeOf(near(ms), timeZone)),
    box: (ms) => clock(eventNow(timeZone, new Date(near(ms))).min),
  };
}

export interface BandItem {
  value: string;
  label: string;
  line?: string;
  tone?: 'warn' | 'bad' | 'good';
  was?: string;
}

export function Band({ items }: { items: BandItem[] }) {
  return (
    <section className="day-band" aria-live="polite">
      {items.map((x) => (
        <div key={x.label} className={x.tone}>
          <b>
            {x.value}
            {x.was ? <i>Was {x.was}</i> : null}
          </b>
          <span>{x.label}</span>
          <small>{x.line ?? ''}</small>
        </div>
      ))}
    </section>
  );
}

/** Any of the day, drawn to scale. */
export function Strip({ blocks, times, timeZone, now, chosen, onPick }: { blocks: TimedBlock[]; times: Times; timeZone: string | undefined; now?: number; chosen?: string | null; onPick?: (id: string) => void }) {
  if (blocks.length === 0) return null;
  const HOUR = 3_600_000;
  // The hours of the event's clock, which may be off the computer's by half an hour.
  const minute = (ms: number) => eventNow(timeZone, new Date(ms)).min % 60;
  const first = Math.min(...blocks.map((b) => b.start));
  const last = Math.max(...blocks.map((b) => b.end));
  const from = Math.floor(first / 60_000) * 60_000 - minute(first) * 60_000;
  const to = from + Math.max(1, Math.ceil((last - from) / HOUR - 1e-6)) * HOUR;
  const x = (ms: number) => ((ms - from) / (to - from)) * 100;
  /** The widest part of a block that no later block covers: its name stands there. */
  const free = (b: TimedBlock) => {
    let best = { from: b.start, to: b.start };
    let at = b.start;
    for (const o of [...blocks.filter((o) => !o.inside && o.start > b.start && o.start < b.end).sort((p, q) => p.start - q.start), { start: b.end, end: b.end }]) {
      if (o.start - at > best.to - best.from) best = { from: at, to: o.start };
      at = Math.max(at, Math.min(o.end, b.end));
    }
    return best;
  };
  const text = (b: TimedBlock) => (b.matches ? `Q${b.matches[0]} to Q${b.matches[1]}` : b.kind === 'doors' ? 'Doors' : b.kind === 'selection' ? 'Selection' : b.title);
  return (
    <section className="day-strip" aria-label="The day drawn to scale">
      <div>
        {blocks.map((b) => {
          const width = x(b.end) - x(b.start);
          const label = text(b);
          const open = free(b);
          return (
            <button type="button" tabIndex={-1} key={`${b.id}-${b.start}`} title={`${b.title}, ${times.full(b.start)} to ${times.full(b.end)}`} disabled={!onPick} onClick={() => onPick?.(b.inside && b.kind === 'awards' ? b.inside : b.id)} className={`k-${b.kind}${b.inside ? ' in' : ''}${chosen === b.id ? ' on' : ''}${now !== undefined && b.end <= now ? ' past' : ''}`} style={{ left: `${x(b.start)}%`, width: `max(3px, calc(${width}% - 2px))`, paddingLeft: `max(0%, ${x(open.from) - x(b.start)}%)`, paddingRight: `max(0%, ${x(b.end) - x(open.to)}%)` }}>
              {!b.inside && (x(open.to) - x(open.from)) * 9 > label.length * 10 ? label : ''}
            </button>
          );
        })}
        {now !== undefined && now > from && now < to ? <u style={{ left: `${x(now)}%` }} /> : null}
      </div>
      <ol aria-hidden="true">
        {Array.from({ length: Math.round((to - from) / HOUR) + 1 }, (_, i) => (
          <li key={i} style={{ left: `${x(from + i * HOUR)}%` }}>
            {times.full(from + i * HOUR).replace(/:00/, '').replace(/ ?[AP]M/i, '')}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** What a row says under its name. */
export function blockLine(plan: DayPlan, b: TimedBlock, all: readonly TimedBlock[]): string {
  if (b.matches) return `${many(b.matches[1] - b.matches[0] + 1, 'match', 'matches')}, Q${b.matches[0]} to Q${b.matches[1]}`;
  const min = `${Math.round((b.end - b.start) / 60_000)} min`;
  const own = plan.blocks.find((x) => x.id === b.id);
  if (own?.fun) return `${many(own.fun.count, 'match', 'matches')}, ${min}`;
  if (b.kind === 'doors') return '';
  if (b.kind === 'awards') return `${many(plan.awards.filter((a) => a.before === null).length, 'award')}, ${min}`;
  if (b.kind === 'playoffs') {
    const breaks = Object.values(plan.playoffs?.breaks ?? {}).filter((n) => n > 0).length;
    const awards = plan.awards.filter((a) => a.before).length;
    return [breaks ? many(breaks, 'break') : '', awards ? many(awards, 'award') : ''].filter(Boolean).join(', ') || min;
  }
  const inside = b.kind === 'lunch' ? all.filter((x) => x.inside === b.id).map((x) => many(plan.blocks.find((y) => y.id === x.id)?.fun?.count ?? 1, x.title.toLowerCase().replace(/matches$/, 'match'), x.title.toLowerCase())) : [];
  return inside.length > 0 ? `${min}, ${inside.join(' and ')} inside` : min;
}

export function BlockRow({ plan, block, all, times, on, past, onPick }: { plan: DayPlan; block: TimedBlock; all: readonly TimedBlock[]; times: Times; on?: boolean; past?: boolean; onPick?: () => void }) {
  return (
    <button type="button" className={`day-row${on ? ' on' : ''}${past ? ' past' : ''}`} aria-pressed={on ?? false} disabled={!onPick} onClick={onPick}>
      <KindIcon kind={block.kind} />
      <span className="day-name">
        <b>{block.title}</b>
        <small>{blockLine(plan, block, all)}</small>
      </span>
      <span className="day-time">
        <b>
          {block.fixed ? <DayIcon name="pin" size={18} /> : null}
          {times.full(block.start)}
        </b>
        {block.end > block.start ? <small>to {times.full(block.end)}</small> : null}
      </span>
    </button>
  );
}

/** A number with minus and plus, that can also be typed. A typed number counts on Enter or when the box is left. */
export function Step({ label, value, onChange, min, max, by = 1, unit = '', disabled }: { label: string; value: number | null; onChange: (n: number) => void; min: number; max: number; by?: number; unit?: string; disabled?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const set = (n: number) => onChange(Math.min(max, Math.max(min, n)));
  const done = () => {
    const n = Math.round(Number(text));
    if (text !== null && text.trim() !== '' && Number.isFinite(n) && n !== value) set(n);
    setText(null);
  };
  return (
    <div className="day-step" role="group" aria-label={label}>
      <button type="button" aria-label={`${label}: less`} disabled={disabled || value === null || value <= min} onClick={() => set((value ?? min) - by)}>
        <DayIcon name="minus" />
      </button>
      <label>
        <input aria-label={label} inputMode="numeric" disabled={disabled} size={Math.max(2, String(text ?? value ?? '--').length)} value={text ?? (value === null ? '' : String(value))} placeholder="--" onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => (e.key === 'Enter' ? done() : e.key === 'Escape' ? setText(null) : undefined)} />
        {unit ? <span>{unit}</span> : null}
      </label>
      <button type="button" aria-label={`${label}: more`} disabled={disabled || (value !== null && value >= max)} onClick={() => set(value === null ? min : value + by)}>
        <DayIcon name="plus" />
      </button>
    </div>
  );
}

/** A time that counts when the box is left, so half a typed time never moves the day. */
export function TimeBox({ label, value, onChange, disabled, bad }: { label: string; value: string | null; onChange: (time: string) => void; disabled?: boolean; bad?: boolean }) {
  const [text, setText] = useState(value ?? '');
  useEffect(() => setText(value ?? ''), [value]);
  const done = () => (text && text !== value ? onChange(text) : setText(value ?? ''));
  return <input className={`day-timebox${bad ? ' bad' : ''}`} type="time" aria-label={label} disabled={disabled} value={text} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => (e.key === 'Enter' ? done() : undefined)} />;
}

export function Choices<T extends string | number>({ label, items, value, onChange, disabled }: { label: string; items: Array<[T, string]>; value: T | null; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <div className="day-choices" role="group" aria-label={label}>
      {items.map(([v, text]) => (
        <button type="button" key={v} disabled={disabled} aria-pressed={v === value} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function OnOff({ label, on, onChange, disabled }: { label: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`day-switch${on ? ' on' : ''}`} onClick={() => onChange(!on)}>
      <span>{on ? 'On' : 'Off'}</span>
      <i />
    </button>
  );
}

export function Line({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="day-line">
      <b>{name}</b>
      {children}
    </div>
  );
}
