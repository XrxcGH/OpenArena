import { useEffect, useRef, useState } from 'react';
import type { FitStop, OpenArenaState, QualityCheck, ScheduleBreakDefinition, ScheduleDraft, ScheduleFitFacts, ScheduleFitUsed, ScheduledMatch } from '@openarena/domain';
import { timeOf } from '../lib/time.js';
import { AdminGate, useAdmin } from '../shell/AdminGate.js';
import { Icon } from '../shell/icons.js';
import { Callout } from '../shell/pageKit.js';
import { post, type Reply, type useAction } from './allinone/client.js';
import { Labeled, ReplyLine } from './allinone/parts.js';

export interface BreakForm {
  label: string;
  from: string;
  to: string;
}

/** One day as the host types it. Times are the event's own clock. */
export interface DayForm {
  date: string;
  start: string;
  lunchFrom: string;
  lunchTo: string;
  stop: string;
  breaks: BreakForm[];
}

/** A null number box is untouched: it shows the season's value, and the core fills it in. */
export interface FitForm {
  days: DayForm[];
  cycleMin: string | null;
  restMin: string | null;
  most: string | null;
  takeTurns: boolean;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MOST_DAYS = 14;

function dayAfter(date: string): string {
  return DATE.test(date) ? new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : '';
}

const clock = (min: number): string => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

function usualDay(date: string, last: boolean): DayForm {
  return { date, start: '09:00', lunchFrom: '12:00', lunchTo: '13:00', stop: last ? '15:00' : '17:00', breaks: [] };
}

/** The usual day, or what is left of it when the event is today and the morning has gone. */
function dayFrom(date: string, last: boolean, now: { date: string; min: number }): DayForm {
  const day = usualDay(date, last);
  const start = Math.ceil((now.min + 10) / 15) * 15;
  if (date !== now.date || start <= 9 * 60 || start >= 23 * 60) return day;
  const stop = Math.min(24 * 60 - 1, Math.max(last ? 15 * 60 : 17 * 60, start + 3 * 60));
  return { ...day, start: clock(start), stop: clock(stop), ...(start >= 12 * 60 ? { lunchFrom: '', lunchTo: '' } : {}) };
}

/** The date and the minute of the day, by the event's clock. */
function eventNow(timeZone: string | undefined, now: Date): { date: string; min: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', ...(timeZone ? { timeZone } : {}) })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}

/** The instant of a date and time typed on the event's clock ("2027-03-13T09:00"), or undefined when it is not one. */
export function eventTimeToIso(local: string, timeZone: string | undefined): string | undefined {
  const wall = Date.parse(`${local}Z`);
  if (!local || Number.isNaN(wall)) return undefined;
  const offsetAt = (ms: number): number => {
    const there = eventNow(timeZone, new Date(ms));
    return Date.parse(`${there.date}T${clock(there.min)}Z`) - ms;
  };
  // The second look settles a time close to a clock change.
  return new Date(wall - offsetAt(wall - offsetAt(wall))).toISOString();
}

/** The form of the last draft, so a second try starts from the first, without its days that are over. Null when it was not made to fit these days. */
function formOfDraft(draft: ScheduleDraft | undefined, dates: string[], isOver: (date: string) => boolean): FitForm | null {
  const fit = draft?.request.fit;
  if (!draft || !fit || !fit.days.every((d) => d.endBy && dates.includes(d.firstMatchAt.slice(0, 10)))) return null;
  const days = fit.days.filter((d) => !isOver(d.firstMatchAt.slice(0, 10)));
  if (days.length === 0) return null;
  const time = (iso: string): string => iso.slice(11, 16);
  return {
    days: days.map((d) => {
      const lunch = d.breaks.find((b) => b.kind === 'lunch');
      return {
        date: d.firstMatchAt.slice(0, 10),
        start: time(d.firstMatchAt),
        lunchFrom: lunch ? time(lunch.startsAt) : '',
        lunchTo: lunch ? time(lunch.endsAt) : '',
        stop: time(d.endBy!),
        breaks: d.breaks.filter((b) => b !== lunch).map((b) => ({ label: b.label, from: time(b.startsAt), to: time(b.endsAt) })),
      };
    }),
    cycleMin: fit.cycleOffered ? null : minutesOf(draft.request.cycleTimeSec),
    restMin: fit.turnaroundMin === undefined ? null : String(fit.turnaroundMin),
    most: fit.maxMatchesPerTeam === undefined ? '' : String(fit.maxMatchesPerTeam),
    takeTurns: fit.takeTurns === true,
  };
}

/** The form filled in from the event: one row for each of its days that is not over. */
export function fitFormFor(state: OpenArenaState, now = new Date()): FitForm {
  const s = state.event.settings;
  const dates = [s?.startDate ?? ''];
  while (s && dates.length < MOST_DAYS && DATE.test(dates[0]!) && dates[dates.length - 1]! < s.endDate) dates.push(dayAfter(dates[dates.length - 1]!));
  const draft = state.schedule.latestDraftId ? state.schedule.drafts[state.schedule.latestDraftId] : undefined;
  const today = eventNow(s?.timeZone || undefined, now);
  const last = dates[dates.length - 1]!;
  // An event with every day behind it keeps them: its dates are wrong, or it is planned again on purpose.
  const isOver = (date: string): boolean => date < today.date && last >= today.date;
  return formOfDraft(draft, dates, isOver) ?? { days: dates.filter((d) => !isOver(d)).map((d) => dayFrom(d, d === last, today)), cycleMin: null, restMin: null, most: null, takeTurns: false };
}

/** A number, or the text as typed: the core answers a wrong one with a sentence, and never takes it for an empty box. */
function numberOr(text: string, times = 1): number | string {
  const n = Number(text);
  return Number.isFinite(n) ? Math.round(n * times * 1000) / 1000 : text;
}

/** What the form asks the core. A break with only one time set goes along, so the core says what is missing. */
export function fitRequest(form: FitForm): Record<string, unknown> {
  const given = (t: string | null): t is string => t !== null && t.trim() !== '';
  return {
    days: form.days.map((d) => {
      const at = (time: string): string => (time ? `${d.date}T${time}` : '');
      const lunch = d.lunchFrom || d.lunchTo ? [{ kind: 'lunch', label: 'Lunch', startsAt: at(d.lunchFrom), endsAt: at(d.lunchTo) }] : [];
      const breaks = d.breaks.filter((b) => b.from || b.to).map((b) => ({ kind: 'break', label: b.label.trim() || 'Break', startsAt: at(b.from), endsAt: at(b.to) }));
      return { firstMatchAt: at(d.start), ...(d.stop ? { endBy: at(d.stop) } : {}), breaks: [...lunch, ...breaks] as ScheduleBreakDefinition[] };
    }),
    ...(given(form.cycleMin) ? { cycleTimeSec: numberOr(form.cycleMin, 60) } : {}),
    ...(given(form.restMin) ? { turnaroundMin: numberOr(form.restMin) } : {}),
    ...(form.most === null ? { maxMatchesPerTeam: 'season' } : given(form.most) ? { maxMatchesPerTeam: numberOr(form.most) } : {}),
    ...(form.takeTurns ? { takeTurns: true } : {}),
  };
}

const minutesOf = (sec: number): string => String(Math.round((sec / 60) * 100) / 100);

/** Whether these matches run over more than one day by the event's clock, so their times need the weekday. */
export function onSeveralDays(matches: readonly ScheduledMatch[], timeZone: string | undefined): boolean {
  return new Set(matches.map((m) => dateOf(m.scheduledStart, timeZone))).size > 1;
}

function dateOf(iso: string, timeZone: string | undefined): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? '' : new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(timeZone ? { timeZone } : {}) }).format(t);
}

const STOP_WORDS: Record<FitStop, string> = { time: 'Time', turnaround: 'Team rest', limit: 'Most per team', most: 'Most allowed' };

/** The core's sentences without the ones the tiles and the day table show: the sentence on what stops one more match, then the rest. Tested against the core's own sentences. */
export function fitSentences(fit: ScheduleFitFacts): { stop: string; more: string[] } {
  const surrogates = fit.surrogates > 0 ? 1 : 0;
  const [holds, ...after] = fit.says.slice(1 + surrogates + fit.days.length);
  const together = fit.fieldsTogether ? after.splice(0, 1) : [];
  const [stop, ...rest] = after;
  if (fit.spareStarts > 0) rest.shift();
  return { stop: stop ?? '', more: [...fit.says.slice(1, 1 + surrogates), ...together, ...rest, ...(holds ? [holds] : [])] };
}

/** How a fit comes out: its numbers as tiles, each day's end, and what stops one more match. */
export function FitFacts({ fit, matchSec, quality, timeZone }: { fit: ScheduleFitFacts; matchSec: number; quality?: QualityCheck[]; timeZone: string | undefined }) {
  const { stop, more } = fitSentences(fit);
  const worst = (rule: QualityCheck['rule']) => quality?.find((q) => q.rule === rule)?.worst;
  const balance = worst('sideBalance');
  return (
    <>
      <dl className="sf-tiles">
        <div>
          <dt>Matches per team</dt>
          <dd className="num-big">{fit.matchesPerTeam}</dd>
          <dd className="hint">{fit.matches} matches in all</dd>
        </div>
        <div>
          <dt>Shortest rest</dt>
          <dd className="num-big">{worst('minTurnaround') ?? Math.floor((fit.restSec - matchSec) / 6 + 0.001) / 10} min</dd>
          <dd className="hint">At least, from the end of a match to the start of the next</dd>
        </div>
        <div>
          <dt>Red and blue</dt>
          <dd className="num-big">{balance === undefined ? 'Not yet' : balance === 0 ? 'Even' : `${balance} apart`}</dd>
          <dd className="hint">{balance === undefined ? 'Evened out when you make the schedule' : balance === 0 ? 'Every team plays both sides equally' : 'The most, for any one team'}</dd>
        </div>
        <div>
          <dt>Limited by</dt>
          <dd className="num-big">{STOP_WORDS[fit.stoppedBy]}</dd>
          <dd className="hint">{fit.spareStarts} spare start {fit.spareStarts === 1 ? 'time' : 'times'}</dd>
        </div>
      </dl>
      <div className="table-box">
        <table className="table aio">
          <thead>
            <tr>
              <th>Day</th>
              <th>Matches</th>
              <th>First match</th>
              <th>Last match</th>
              <th>Field clear at</th>
            </tr>
          </thead>
          <tbody>
            {fit.days.map((d, i) => (
              <tr key={i}>
                <td>{d.firstStart ? dateOf(d.firstStart, timeZone) : `Day ${i + 1}`}</td>
                <td className="num">{d.matches}</td>
                <td>{d.firstStart ? timeOf(d.firstStart, timeZone) : 'Not needed'}</td>
                <td>{d.lastStart ? timeOf(d.lastStart, timeZone) : ''}</td>
                <td>{d.lastEnd ? timeOf(d.lastEnd, timeZone) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {stop ? <Callout className="aio-reply">{stop}</Callout> : null}
      <ul className="sf-more aio-muted">
        {more.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </>
  );
}

interface FitProps {
  state: OpenArenaState;
  make: ReturnType<typeof useAction>;
  onMake: (body: Record<string, unknown>) => void;
}

/** The form that fits as many matches as the days hold. It checks by itself as the host types. */
export function ScheduleFit({ state, make, onMake }: FitProps) {
  return (
    <AdminGate what="make the schedule">
      <FitCard state={state} make={make} onMake={onMake} />
    </AdminGate>
  );
}

/** What the host typed, kept while the window is open: another page or a lost connection takes this one off the screen. */
let typed: { event: string; form: FitForm } | null = null;

const RETRY_MS = 3000;

function FitCard({ state, make, onMake }: FitProps) {
  const { admin } = useAdmin();
  const settings = state.event.settings;
  const event = JSON.stringify([settings?.eventKey, settings?.startDate, settings?.endDate]);
  const [form, setForm] = useState(() => (typed?.event === event ? typed.form : fitFormFor(state)));
  const addDayButton = useRef<HTMLButtonElement>(null);
  const [check, setCheck] = useState<{ key: string; reply: Reply } | null>(null);
  const [used, setUsed] = useState<ScheduleFitUsed | null>(null);

  const body = fitRequest(form);
  // Teams, fields, and the season change the answer too.
  const key = JSON.stringify([body, state.teams.order, settings?.fields.map((f) => f.fieldId), settings?.seasonPackId, settings?.timeZone]);
  useEffect(() => {
    if (!admin) return undefined;
    let stale = false;
    let t = setTimeout(ask, 300);
    async function ask() {
      const reply = await post('/api/schedule/fit', { ...body, dryRun: true });
      if (stale) return;
      setCheck({ key, reply });
      // The core names the season's values also when nothing fits.
      const values = (reply.result as { used?: ScheduleFitUsed } | undefined)?.used;
      if (values) setUsed(values);
      // No answer at all: ask again by itself, so the page does not stay stuck.
      if (reply.status === 0) t = setTimeout(ask, RETRY_MS);
    }
    return () => {
      stale = true;
      clearTimeout(t);
    };
    // The key stands for the body.
  }, [key, admin]); // eslint-disable-line react-hooks/exhaustive-deps

  const fresh = check?.key === key;
  const fit = check?.reply.ok ? (check.reply.result as { fit: ScheduleFitFacts }).fit : null;
  const change = (next: Partial<FitForm>) => {
    const now = { ...form, ...next };
    typed = { event, form: now };
    setForm(now);
    make.clear();
  };
  const setDay = (i: number, next: Partial<DayForm>) => change({ days: form.days.map((d, k) => (k === i ? { ...d, ...next } : d)) });
  const setBreak = (i: number, b: number, next: Partial<BreakForm>) => setDay(i, { breaks: form.days[i]!.breaks.map((x, k) => (k === b ? { ...x, ...next } : x)) });
  // The button that was pressed goes away, so the keyboard needs a new place to be.
  const removeDay = (i: number) => {
    change({ days: form.days.filter((_, k) => k !== i) });
    addDayButton.current?.focus();
  };
  const addDay = () => change({ days: [...form.days, { ...form.days[form.days.length - 1]!, date: dayAfter(form.days[form.days.length - 1]!.date), breaks: [] }] });
  const time = (label: string, value: string, set: (v: string) => void) => <input className="input" type="time" aria-label={label} value={value} onChange={(e) => set(e.target.value)} />;

  return (
    <>
      <p className="aio-muted">Check the times. OpenArena gives every team as many matches as fit in them, and the same number each. Times are on the event&apos;s clock. Empty lunch boxes mean no lunch break.</p>
      <div className="table-box sf-days">
        <table className="table aio">
          <thead>
            <tr>
              <th>Day</th>
              <th>First match</th>
              <th>Lunch from</th>
              <th>Lunch to</th>
              <th>Field clear by</th>
              <th className="actions">
                <span className="sr-only">Changes</span>
              </th>
            </tr>
          </thead>
          {form.days.map((d, i) => {
            const day = `Day ${i + 1}`;
            return (
              <tbody key={i}>
                <tr>
                  <td>
                    <input className="input" type="date" aria-label={`${day}: date`} value={d.date} onChange={(e) => setDay(i, { date: e.target.value })} />
                  </td>
                  <td>{time(`${day}: first match`, d.start, (start) => setDay(i, { start }))}</td>
                  <td>{time(`${day}: lunch from`, d.lunchFrom, (lunchFrom) => setDay(i, { lunchFrom }))}</td>
                  <td>{time(`${day}: lunch to`, d.lunchTo, (lunchTo) => setDay(i, { lunchTo }))}</td>
                  <td>{time(`${day}: field clear by`, d.stop, (stop) => setDay(i, { stop }))}</td>
                  <td className="actions">
                    <div className="row">
                      <button type="button" className="btn small sf-add" aria-label={`${day}: add a break`} onClick={() => setDay(i, { breaks: [...d.breaks, { label: 'Break', from: '', to: '' }] })}>
                        Add break
                      </button>
                      {form.days.length > 1 ? (
                        <button type="button" className="btn ghost icon small" aria-label={`Remove day ${i + 1}`} title={`Remove day ${i + 1}`} onClick={() => removeDay(i)}>
                          <Icon name="x" size={14} />
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
                {d.breaks.map((b, k) => (
                  <tr key={k}>
                    <td colSpan={2}>
                      <input className="input" aria-label={`${day}, break ${k + 1}: name`} value={b.label} maxLength={40} onChange={(e) => setBreak(i, k, { label: e.target.value })} />
                    </td>
                    <td>{time(`${day}, break ${k + 1}: from`, b.from, (from) => setBreak(i, k, { from }))}</td>
                    <td>{time(`${day}, break ${k + 1}: to`, b.to, (to) => setBreak(i, k, { to }))}</td>
                    <td />
                    <td className="actions">
                      <button
                        type="button"
                        className="btn ghost icon small"
                        aria-label={`${day}: remove break ${k + 1}`}
                        title="Remove this break"
                        onClick={(e) => {
                          setDay(i, { breaks: d.breaks.filter((_, x) => x !== k) });
                          e.currentTarget.closest('tbody')?.querySelector<HTMLElement>('.sf-add')?.focus();
                        }}
                      >
                        <Icon name="x" size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            );
          })}
        </table>
      </div>
      <div className="actions sf-add-day">
        <button ref={addDayButton} type="button" className="btn small" disabled={form.days.length >= MOST_DAYS} onClick={addDay}>
          Add a day
        </button>
      </div>
      <div className="field-grid">
        <Labeled label="Minutes between starts on one field">
          <input className="input" inputMode="decimal" value={form.cycleMin ?? (used ? minutesOf(used.cycleTimeSec) : '')} onChange={(e) => change({ cycleMin: e.target.value })} />
        </Labeled>
        <Labeled label="Shortest team rest in minutes">
          <input className="input" inputMode="decimal" value={form.restMin ?? (used?.turnaroundMin != null ? String(used.turnaroundMin) : '')} onChange={(e) => change({ restMin: e.target.value })} />
        </Labeled>
        <Labeled label="Most matches per team (optional)">
          <input className="input" inputMode="numeric" value={form.most ?? (used ? String(used.matchesPerTeam) : '')} onChange={(e) => change({ most: e.target.value })} />
        </Labeled>
      </div>
      <p className="aio-muted">Team rest runs from the end of one match to the start of the next. If your rules count it from the posted result, add the minutes you need to score and post.</p>
      {(settings?.fields.length ?? 0) > 1 ? (
        <label className="checkbox">
          <input type="checkbox" checked={form.takeTurns} onChange={(e) => change({ takeTurns: e.target.checked })} />
          Fields take turns, for one crew that serves them all. Otherwise they start together when that fits more matches.
        </label>
      ) : null}
      <div className="sf-answer" aria-busy={!fresh} aria-live="polite">
        {fit && used ? <FitFacts fit={fit} matchSec={used.matchSec} timeZone={settings?.timeZone || undefined} /> : check ? <ReplyLine reply={check.reply} /> : <p className="aio-muted">Working out how many matches fit.</p>}
      </div>
      <div className="actions end">
        <button type="button" className="btn primary" disabled={make.busy || !fresh || !fit} onClick={() => onMake(body)}>
          {make.busy ? 'Making the schedule' : 'Make the schedule'}
        </button>
      </div>
      {/* The tiles already say what the core's sentences would repeat here. */}
      <ReplyLine reply={make.reply?.ok ? { status: make.reply.status, ok: true } : make.reply} done="Schedule made. Read the lines under the draft below, then publish it." />
    </>
  );
}
