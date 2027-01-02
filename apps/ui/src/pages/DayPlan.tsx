import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LATE_FROM_MIN, answersNow, dayFacts, dayFixes, daySeason, emptyPlayoffs, firstDayPlan, followSettings, lateWays, movedWords, newTimes, planSettings, runDay, says, solveDay, stableRun, type DayFix, type DayPlan, type DayResult, type DayRun, type DaySeason, type DayWay, type OpenArenaState, type PlanSettings, type SavedDay } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { useDesk } from '../desk.js';
import { useKept } from '../lib/kept.js';
import { linkDown } from '../lib/link.js';
import { eventNow } from '../lib/time.js';
import { daySheet, dayPrintUrl, printPage, type DaySheet } from '../lib/printTab.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Problems } from '../shell/Modal.js';
import { Settle } from '../shell/Settle.js';
import { Callout, EmptyState } from '../shell/pageKit.js';
import { get, post, useNow, type Reply } from './allinone/client.js';
import { Awards } from './day/Awards.js';
import { Blocks } from './day/Blocks.js';
import { Band, DayIcon, many, timesIn, type BandItem } from './day/parts.js';
import { Questions } from './day/Questions.js';
import { SHEETS, Sheet } from './day/Sheets.js';
import { NewTimes, Today } from './day/Today.js';
import type { PageProps } from './index.js';
import { PastStarts, pastSays } from './SchedulePast.js';
import './DayPlan.css';

/** The season and event as the planner takes them; null until the pack is here. */
function useSeason(state: OpenArenaState): { season: DaySeason | null; problem: string | null } {
  const { desk } = useDesk();
  const [got, setGot] = useState<Reply | null>(null);
  const packId = desk.event?.seasonPackId;
  useEffect(() => {
    void get('/api/pack').then(setGot);
  }, [packId, state.event.rulesSeq]);
  const fields = JSON.stringify(desk.event?.fields ?? []);
  const timeZone = desk.event?.timeZone;
  const { selection, bracket } = state.playoffs ?? emptyPlayoffs();
  // Only what the planner reads of the state, so a new copy of it does not plan the day again.
  const from = useSame({ event: { rules: state.event.rules, settings: state.event.settings }, playoffs: { selection: { run: selection.run && { count: selection.run.count }, formatId: selection.formatId }, bracket: { format: bracket.format } }, schedule: { publishedLevels: state.schedule.publishedLevels } } as Pick<OpenArenaState, 'event' | 'playoffs' | 'schedule'>);
  return useMemo(() => {
    const pack = got?.pack as SeasonPack | null | undefined;
    if (!got || !timeZone) return { season: null, problem: null };
    if (!pack) return { season: null, problem: got.says ?? (packId ? says('aio.packMissing') : 'This event has no season. Make a new event, and choose the season in its setup.') };
    const shape = { sideIds: got.sideIds as string[], teamsPerSide: (got.practiceShape as { teamsPerSide: number }).teamsPerSide };
    return { season: daySeason(pack, shape, { fields: JSON.parse(fields) as Array<{ fieldId: string }>, timeZone }, from), problem: null };
  }, [got, fields, timeZone, from]);
}

/** The same object for as long as it says the same: every event at the desk brings a new copy of the state, and the day takes a moment to work out. */
function useSame<T>(value: T): T {
  const kept = useRef<{ text: string; value: T } | null>(null);
  const text = JSON.stringify(value) ?? '';
  if (kept.current?.text !== text) kept.current = { text, value };
  return kept.current.value;
}

/** A change with no answer by then goes again, this many times in all. */
const SAVE_MS = 10_000;
const SAVE_TRIES = 3;

interface DayJob {
  plan: DayPlan;
  change: string;
  rev: number;
}

/**
 * The plan and its changes. A change shows at once and is saved behind it, one
 * at a time. One that could not be sent stays on the page until it is.
 */
function useSavedPlan(saved: SavedDay | undefined, tell: (text: string) => void, eventKey: string) {
  const [reply, setReply] = useState<SavedDay | null>(null);
  const [local, setLocal] = useState<DayPlan | null>(null);
  const [unsent, setUnsent] = useState(false);
  const day = useSame(reply && reply.rev > (saved?.rev ?? 0) ? reply : saved);
  const rev = useRef(0);
  rev.current = day?.rev ?? 0;
  /** `rev`: the plan this one was made from, so a change that waits never covers one of another desk. */
  const waiting = useRef<DayJob | null>(null);
  /** Sent, and no answer came: it may be saved. It goes again before a newer change, so that one is not taken for a clash. */
  const doubt = useRef<DayJob | null>(null);
  /** The last plan this window saved. Undo is only for that one. */
  const [mine, setMine] = useKept<number | null>(`dayMine|${eventKey}`, () => null);
  const busy = useRef(false);
  const send = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    let tries = 0;
    while (waiting.current) {
      const again = doubt.current;
      const job = again ?? waiting.current;
      const r = await post('/api/day/save', job, SAVE_MS);
      tries += 1;
      doubt.current = r.status === 0 ? job : null;
      if (r.ok) {
        tries = 0;
        const next = r.day as SavedDay;
        rev.current = next.rev;
        setReply(next);
        // No `seq`: it was saved already, by the copy that had no answer or by another desk that chose the same.
        if (r.seq !== null || (again && next.rev === job.rev + 1)) setMine(next.rev);
        setUnsent(false);
        if (waiting.current === job) {
          waiting.current = null;
          setLocal(null);
        } else if (waiting.current) waiting.current.rev = next.rev;
      } else if (r.status === 0 && tries < SAVE_TRIES && !linkDown.get()) {
        continue;
      } else if (r.status === 0 || r.status === 401 || r.status === 403) {
        setUnsent(true);
        break;
      } else {
        waiting.current = null;
        setLocal(null);
        setUnsent(false);
        tell([r.says, ...(r.problems ?? [])].filter(Boolean).join(' '));
      }
    }
    busy.current = false;
  }, [tell]);
  const change = useCallback(
    (what: string, plan: DayPlan) => {
      waiting.current = { plan, change: what, rev: waiting.current?.rev ?? rev.current };
      setLocal(plan);
      void send();
    },
    [send],
  );
  return { day, plan: local ?? day?.plan ?? null, unsent, change, mine: mine !== null && mine === day?.rev, retry: () => void send(), took: setReply };
}

type Tab = 'today' | 'ask' | 'awards' | 'print' | number;

/** The day plan: six questions, the day as blocks, the late day, and the printed schedules. */
export function DayPlanPage({ state }: PageProps) {
  const { desk, go, toast, matchRunning } = useDesk();
  const { season, problem } = useSeason(state);
  const printing = printPage() === 'day';
  const event = desk.event;
  const published = state.schedule.publishedLevels.includes('qualification');
  const tell = useCallback((text: string) => toast(text, 'err'), [toast]);
  const { day, plan: savedPlan, unsent, change: save, retry, took, mine } = useSavedPlan(state.schedule.day, tell, event?.eventKey ?? '');
  const listed = state.teams.order.length;

  // Before MAKE MY DAY the answers are kept in this window, with the event settings they were given at. A setting that changes later counts.
  const [kept, setFirst] = useKept<{ plan: DayPlan; set: PlanSettings } | null>(event ? `dayFirst|${event.eventKey}` : null, () => null);
  const set = useMemo(() => planSettings(season), [season]);
  const first = useMemo(() => kept && (season ? answersNow(kept.plan, kept.set, set) : kept.plan), [kept, season, set]);
  const start = useMemo(() => (season && event ? firstDayPlan(season, { startDate: event.startDate, endDate: event.endDate, teams: listed }) : null), [season, event?.startDate, event?.endDate, listed]);
  const answers = savedPlan ?? first ?? start;
  const followed = useMemo(() => (answers && season ? followSettings(answers, season) : null), [answers, season]);
  const empty = !savedPlan && !first && listed === 0;
  const change = useCallback((what: string, next: DayPlan) => (savedPlan ? save(what, next) : setFirst({ plan: next, set })), [savedPlan !== null, save, set]);

  // To the minute: the day is worked out again only when that can change it.
  const now = Math.floor(useNow(1000) / 60_000) * 60_000;
  const result = useMemo<DayResult | null>(() => (followed && season && !empty ? solveDay(followed, season) : null), [followed, season, empty]);
  const facts = useSame(useMemo(() => dayFacts(state, now), [state.matches, state.playoffs, now]));
  const run = useMemo<DayRun | null>(() => {
    if (!published || !followed || !season) return null;
    const r = runDay(followed, season, facts);
    return 'problem' in r ? null : r;
  }, [published, followed, season, facts]);
  // A lunch that could not stay after its match shows where it went.
  const plan = (published ? run : result)?.settled ?? followed;
  const isToday = run !== null && season !== null && plan!.days.some((d) => d.date === eventNow(season.timeZone, new Date(now)).date);
  const ways = useMemo<DayWay[]>(() => {
    // Working them out takes up to a second, and Stop must never wait for it.
    if (matchRunning || !run || !isToday || !plan || !season) return [];
    try {
      return lateWays(plan, season, facts);
    } catch {
      return [];
    }
  }, [matchRunning, run, isToday, plan, season, facts]);

  const [goal, setGoal] = useGoal(plan, result, savedPlan !== null && !published);

  const [tab, setTab] = useState<Tab | null>(printing ? 'print' : null);
  const [sheet, setSheet] = useState<DaySheet>(daySheet());
  const [way, setWay] = useState<DayWay | { id: 'plan'; title: string; run: DayRun } | null>(null);
  const [fixes, setFixes] = useState<ReturnType<typeof dayFixes> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [refused, setRefused] = useState<string[] | null>(null);
  /** The draft whose publish failed on its checks. The person may publish that one anyway. */
  const [checks, setChecks] = useState<string | null>(null);
  useEffect(() => setFixes(null), [plan]);
  // Another desk made a new draft or changed the plan: what was said about the old one is over.
  useEffect(() => {
    if (!checks || checks === day?.draftId) return;
    setChecks(null);
    setRefused(null);
  }, [checks, day?.draftId]);

  /** The draft whose past start times were accepted. */
  const [pastId, setPastId] = useState<string | null>(null);
  /** The day as it stands with its new times published. */
  const settled = useMemo(() => (run && plan && season ? stableRun(plan, season, facts, run) : run), [run, plan, season, facts]);
  if (!season || !plan || !event) {
    return (
      <div className="dayplan">
        <PageHeader title="Day plan" sub="Answer six questions, and OpenArena plans the whole event." />
        {problem || !event ? (
          <EmptyState icon="day" title="Set up the event first" actions={<button type="button" className="btn" onClick={() => go('event')}>Go to Event</button>}>
            {problem ?? 'The day plan needs the dates, the fields and the season.'}
          </EmptyState>
        ) : null}
      </div>
    );
  }

  const times = timesIn(season.timeZone);
  const shown = run ?? result;
  const at: Tab = tab ?? (isToday ? 'today' : savedPlan ? 0 : 'ask');
  const tabs: Array<[Tab, string]> = [...(isToday ? ([['today', 'Today']] as Array<[Tab, string]>) : []), ['ask', 'Questions'], ...(savedPlan ? plan.days.map((_, i): [Tab, string] => [i, `Day ${i + 1}`]) : []), ...(savedPlan ? ([['awards', plan.playoffs ? 'Breaks and awards' : 'Awards'], ['print', 'Print']] as Array<[Tab, string]>) : [])];
  const view = typeof at === 'number' && at >= plan.days.length ? 0 : at;
  const show = (t: Tab) => {
    setTab(t);
    setWay(null);
    setFixes(null);
    setRefused(null);
    setChecks(null);
  };

  const lost = result && !published && result.each > 0 ? Math.max(0, goal - result.each) : 0;
  const none = result !== null && result.each === 0;
  const red = result?.problems.filter((p) => p.level === 'red') ?? [];
  const amber = run ? run.problems : result && !none ? result.problems.filter((p) => p.level === 'amber') : [];
  const late = run !== null && isToday && (run.lateMin >= LATE_FROM_MIN || ways.length > 1);
  // A minute or two comes and goes. New times are offered once a match moves by as much as counts as late.
  const moved = settled ? newTimes(facts, settled) : [];
  const pending = moved.some((c) => c.start - c.was >= LATE_FROM_MIN * 60_000) ? moved : [];
  const drafted = Boolean(state.schedule.latestDraftId) && !published;

  // The draft is published as it is, so its past times are asked about here too, as on Schedule.
  const draft = !published && day?.draftId ? state.schedule.drafts[day.draftId] : undefined;
  const past = draft ? pastSays(draft.matches, now, season.timeZone, 'Set a later first match in Questions and make the schedule again.') : null;
  const pastOk = past === null || pastId === draft?.draftId;

  // Lines after the first are checks that somebody may accept. A plain no has none.
  const canAccept = refused !== null && refused.length > 1;

  const act = async (what: string, path: string, body: object, done?: (r: Reply) => void) => {
    setBusy(what);
    setRefused(null);
    setChecks(null);
    const r = await post(path, body);
    setBusy(null);
    if (!r.ok) {
      setChecks(what === 'publish' && (r.problems ?? []).length > 0 ? (day?.draftId ?? null) : null);
      return setRefused([r.says ?? 'That did not work.', ...(r.problems ?? [])]);
    }
    if (r.day) took(r.day as SavedDay);
    toast(r.says ?? 'The schedule is published.');
    done?.(r);
  };
  /** An answer to a question. One that takes the place of a block away says where the block went. */
  const answer = (what: string, next: DayPlan) => {
    const words = what === 'Fun matches' ? [] : movedWords(plan, followSettings(next, season));
    if (words.length > 0) toast(words.join(' '), 'warn');
    change(what, next);
  };
  const makeDay = () => {
    save('First plan', plan);
    show(0);
  };
  const findFixes = () => setFixes(dayFixes(plan, season, lost > 0 ? goal : 1));

  const band = bandOf({ plan, result, run, late, today: isToday, empty, was: lost > 0 ? goal : null, times, way: way?.run ?? null });
  const main = !savedPlan ? (
    <button type="button" className="day-go" disabled={empty || none} onClick={makeDay}>
      <DayIcon name="calendar" /> Make my day
    </button>
  ) : published ? (
    pending.length > 0 && !way && view !== 'print' ? (
      <button type="button" className={late ? 'day-ghost' : 'day-go'} onClick={() => setWay({ id: 'plan', title: 'Times as they are now', run: settled! })}>
        See {many(pending.length, 'new time')}
      </button>
    ) : null
  ) : day?.draftId ? (
    <>
      <button type="button" className="day-ghost" onClick={() => go('schedule')}>
        See the matches
      </button>
      <button type="button" className="day-go" disabled={busy !== null || !pastOk} onClick={() => void act('publish', '/api/day/publish', { rev: day.rev, acceptFailedChecks: canAccept })}>
        {canAccept ? 'Publish anyway' : 'Publish the schedule'}
      </button>
    </>
  ) : (
    <button type="button" className="day-go" disabled={busy !== null || none || matchRunning || unsent} title={matchRunning ? 'Make the schedule after this match ends.' : undefined} onClick={() => void act('schedule', '/api/day/schedule', {})}>
      <DayIcon name="calendar" /> {busy === 'schedule' ? 'Making it...' : drafted ? 'Make it again' : 'Make the schedule'}
    </button>
  );

  // The questions show the first warning below. A block that had to move is said above them too.
  const told = view === 'print' ? [] : view === 'ask' ? amber.filter((p) => p.moved) : amber;
  const quiet = view === 'ask' ? amber.find((p) => !p.moved)?.says : undefined;
  const status: [string, string, string] = empty
    ? ['', 'Start with the number of teams', '']
    : none
      ? ['bad', red[0]?.says ?? 'Not one match each fits', 'More time, fewer teams or fewer fun matches help']
      : unsent
        ? ['warn', 'Not saved yet', 'The change stays here until it is sent']
        : lost > 0
          ? ['warn', `${many(lost, 'match', 'matches')} less for each team`, drafted ? 'The draft schedule is old. Make it again' : 'Nobody sees this plan yet']
          : !savedPlan
            ? quiet
              ? ['warn', quiet, 'Nothing is saved before you make the day']
              : ['', 'All 6 answered', 'Nothing is saved before you make the day']
            : published
              ? late
                ? ['warn', run!.lateMin > 0 ? `${run!.lateMin} min late` : `${-run!.days[run!.today]!.roomMin} min past the stop`, 'Teams keep their times until new times are published']
                : ['good', `Plan ${day?.rev ?? 1}`, 'Teams have these times']
              : day?.draftId
                ? ['good', `The schedule is made: ${result?.matches} matches`, 'Nobody sees it before you publish']
                : quiet
                  ? ['warn', quiet, 'Saved. Nobody sees this plan yet']
                  : ['good', 'Saved', drafted ? 'The draft schedule is old. Make it again' : 'Nobody sees this plan yet'];

  return (
    <div className={`dayplan${printing ? ' printing' : ''}`}>
      <PageHeader title="Day plan">
        <div className="day-tabs" role="group" aria-label="Parts of the day plan">
          {tabs.map(([id, name]) => (
            <button type="button" key={id} aria-pressed={id === view} className={id === view ? 'on' : ''} onClick={() => show(id)}>
              {name}
            </button>
          ))}
        </div>
      </PageHeader>
      <Band items={band} />
      {listed > 0 && savedPlan && !published && listed !== plan.teams && view !== 'ask' ? (
        <Callout kind="warn">
          {`The plan is for ${plan.teams} teams and the team list has ${listed}. `}
          <button type="button" className="btn small" onClick={() => show('ask')}>
            Go to the questions
          </button>
        </Callout>
      ) : null}
      {told.length > 0 ? (
        <ul className="day-warnings">
          {told.map((p) => (
            <li key={p.says}>
              <DayIcon name="warn" size={18} /> {p.says}
            </li>
          ))}
        </ul>
      ) : null}
      {refused ? <Problems items={refused.slice(0, 8)} /> : null}
      {way ? null : <PastStarts says={past} accepted={pastOk} onAccept={(yes) => setPastId(yes ? (draft?.draftId ?? null) : null)} />}
      {refused && checks && checks === day?.draftId ? (
        <Settle on="checks">
          <div className="actions">
            <button type="button" className="btn warn" disabled={busy !== null || !pastOk} onClick={() => void act('publish', '/api/day/publish', { rev: day.rev, acceptFailedChecks: true })}>
              Publish it anyway
            </button>
          </div>
        </Settle>
      ) : null}
      {fixes ? (
        <Fixes fixes={fixes} plan={plan} times={times} onChoose={(f) => (f.kind === 'less' ? setGoal(f.result.each) : change(f.title, f.plan), setFixes(null))} onClose={() => setFixes(null)} />
      ) : way ? (
        <NewTimes state={state} facts={facts} run={way.run} times={times} />
      ) : view === 'today' && run ? (
        <Today plan={plan} season={season} run={run} ways={ways} waiting={late && matchRunning} times={times} now={now} onChoose={setWay} />
      ) : view === 'ask' ? (
        <Questions plan={plan} season={season} solved={shown?.blocks ?? []} each={result?.each ?? 0} listed={listed} empty={empty} badDay={none ? plan.days.length - 1 : null} locked={published} change={answer} onEvent={() => go('event')} />
      ) : view === 'awards' && shown ? (
        <Awards plan={plan} season={season} result={shown} times={times} now={run ? now : null} change={change} />
      ) : view === 'print' && shown ? (
        <section className="day-print">
          <div className="day-tabs" role="group" aria-label="Sheets">
            {SHEETS.map(([id, name]) => (
              <button type="button" key={id} aria-pressed={id === sheet} className={id === sheet ? 'on' : ''} onClick={() => setSheet(id)}>
                {name}
              </button>
            ))}
          </div>
          <Sheet sheet={sheet} plan={plan} season={season} result={shown} matches={sheetMatches(state, day)} published={published} version={day?.rev ?? 1} event={event.name} times={times} now={now} />
        </section>
      ) : typeof view === 'number' && shown ? (
        <Blocks key={view} plan={plan} season={season} result={shown} day={view} times={times} now={run ? now : null} matchRunning={matchRunning} change={change} onAwards={() => show('awards')} onEvent={() => go('event')} />
      ) : null}
      <footer className="day-foot">
        <div className={status[0]} role="status">
          <b>
            {status[0] === 'good' ? <DayIcon name="check" /> : status[0] ? <DayIcon name="warn" /> : null}
            {status[1]}
          </b>
          <small>{status[2]}</small>
        </div>
        {/* Make my day, Make the schedule and Publish follow each other in one place. */}
        <Settle on={`${Boolean(savedPlan)} ${day?.draftId} ${published} ${way?.id} ${canAccept}`}>
          {unsent ? (
            <button type="button" className="day-warnbtn" onClick={retry}>
              Save again
            </button>
          ) : null}
          {way ? (
            <>
              <button type="button" className="day-go" disabled={busy !== null || !day || (matchRunning && way.id !== 'plan')} title={matchRunning && way.id !== 'plan' ? 'Wait until the match ends.' : undefined} onClick={() => void act('times', '/api/day/times', { rev: day!.rev, way: way.id }, () => setWay(null))}>
                Publish new times
              </button>
              <button type="button" className="day-ghost" onClick={() => setWay(null)}>
                Put it back
              </button>
            </>
          ) : view === 'print' ? (
            <PrintButton sheet={sheet} printing={printing} matchRunning={matchRunning} />
          ) : (
            <>
              {(none || lost > 0) && !published && !fixes ? (
                <button type="button" className="day-warnbtn" disabled={matchRunning} title={matchRunning ? 'Wait until the match ends.' : undefined} onClick={findFixes}>
                  {lost > 0 ? `See ways to keep ${goal}` : 'See ways'}
                </button>
              ) : null}
              {day?.previous && mine && !published && !fixes && !unsent ? (
                <button type="button" className="day-ghost" title={day.change} onClick={() => save('Undo', day.previous!)}>
                  <DayIcon name="undo" size={18} /> {day.change === 'Undo' ? 'Do it again' : lost > 0 || none || day.draftId ? 'Undo' : `Undo: ${day.change}`}
                </button>
              ) : null}
              {main}
            </>
          )}
        </Settle>
      </footer>
    </div>
  );
}

/** The most matches each that this plan gave while the page is open, to say what later changes cost. It starts over with another number of teams or days. */
function useGoal(plan: DayPlan | null, result: DayResult | null, saved: boolean): [number, (each: number) => void] {
  const key = `${plan?.teams}|${plan?.days.length}`;
  const [goal, setGoal] = useState({ key, each: 0 });
  const each = saved ? (result?.each ?? 0) : 0;
  useEffect(() => setGoal((g) => (g.key !== key || each > g.each ? { key, each } : g)), [key, each]);
  return [goal.key === key ? goal.each : 0, (n) => setGoal({ key, each: n })];
}

function sheetMatches(state: PageProps['state'], day: SavedDay | undefined) {
  const own = state.matches.order.map((k) => state.matches.byKey[k]!.match).filter((m) => m.level === 'qualification');
  return own.length > 0 ? own : day?.draftId ? (state.schedule.drafts[day.draftId]?.matches ?? []) : [];
}

export function bandOf({ plan, result, run, late, today, empty, was, times, way }: { plan: DayPlan; result: DayResult | null; run: DayRun | null; late: boolean; today: boolean; empty: boolean; was: number | null; times: ReturnType<typeof timesIn>; way: DayRun | null }): BandItem[] {
  if (empty || !result) return [{ value: '--', label: 'Matches each' }, { value: '--', label: 'Matches' }, ...plan.days.map((_, i) => ({ value: '-:--', label: `Day ${i + 1} ends` }))];
  if (run && today) {
    const r = way ?? run;
    const d = r.days[run.today]!;
    const line = d.roomMin < 0 ? `${-d.roomMin} min past the stop` : way ? `Without this ${times.full(run.days[run.today]!.ends)}` : 'In time';
    return [
      // `late` is also a day that would end past the stop while no match is behind yet.
      late && run.lateMin > 0 ? { value: `${run.lateMin} min`, label: 'Late now', tone: 'warn' } : { value: 'On time', label: 'Now', tone: 'good' },
      { value: times.full(d.ends), label: `Day ${run.today + 1} ends`, line, ...(d.roomMin < 0 ? { tone: 'warn' as const } : {}) },
      { value: times.full(d.stop), label: 'Stop' },
      d.roomMin < 0 ? { value: times.full(d.ends), label: 'New stop', line: 'If nothing else changes' } : { value: `${d.roomMin} min`, label: 'Room for delay' },
    ];
  }
  if (result.each === 0 && !run) return [{ value: '0', label: 'Matches each', line: 'Not one match each fits', tone: 'bad' }, { value: '0', label: 'Matches', tone: 'bad' }, ...plan.days.map((_, i) => ({ value: '-:--', label: `Day ${i + 1} ends` }))];
  const r = run ?? result;
  return [
    { value: String(r.each), label: 'Matches each', line: many(plan.teams, 'team'), ...(was ? { was: String(was), tone: 'warn' as const } : {}) },
    { value: String(r.matches), label: 'Matches', line: r.days.length > 1 ? r.days.map((d) => d.matches).join(' and ') : r.surrogates > 0 ? `${many(r.surrogates, 'team')} ${r.surrogates === 1 ? 'plays' : 'play'} 1 extra` : '' },
    ...r.days.map((d, i): BandItem => ({ value: times.full(d.ends), label: `Day ${i + 1} ends`, line: d.ends === null ? 'Nothing planned' : `Room for delay ${d.roomMin} min`, ...(d.ends !== null && d.roomMin < 5 ? { tone: 'warn' as const } : {}) })),
  ];
}

function Fixes({ fixes, plan, times, onChoose, onClose }: { fixes: ReturnType<typeof dayFixes>; plan: DayPlan; times: ReturnType<typeof timesIn>; onChoose: (f: DayFix) => void; onClose: () => void }) {
  return (
    <section className="day-ways" aria-label="Ways to keep the matches">
      <header>
        {fixes.missing ? (
          <p>
            <b>{fixes.missing.min}</b> more minutes on day {fixes.missing.day + 1} would do it
          </p>
        ) : (
          <p>Even a much longer day does not give that many matches</p>
        )}
        <button type="button" className="day-soft" onClick={onClose}>
          Close
        </button>
      </header>
      {fixes.fixes.map((f, i) => (
        <div key={f.title}>
          <i>{i + 1}</i>
          <span className="day-name">
            <b>{f.title}</b>
            <small>{f.line}</small>
          </span>
          <span className="day-small">
            <b>{f.result.each}</b>
            <small>Each</small>
          </span>
          {plan.days.map((_, d) => (
            <span key={d} className="day-small">
              <b>{times.full(f.result.days[d]?.ends)}</b>
              <small>Day {d + 1} ends</small>
            </span>
          ))}
          <button type="button" className="day-soft" onClick={() => onChoose(f)}>
            Choose
          </button>
        </div>
      ))}
      {fixes.fixes.length === 0 ? <p className="day-none">No small change is enough. Add a day, or plan for fewer teams.</p> : null}
    </section>
  );
}

function PrintButton({ sheet, printing, matchRunning }: { sheet: DaySheet; printing: boolean; matchRunning: boolean }) {
  const savePdf = typeof window === 'undefined' ? undefined : window.openarena?.desktop?.savePdf;
  // A print window blocks the page, and Stop All with it, as on Join codes.
  if (savePdf)
    return (
      <button type="button" className="day-go" onClick={() => void savePdf(`${sheet}-sheet.pdf`)}>
        Save a PDF to print
      </button>
    );
  if (!printing)
    return (
      <button type="button" className="day-go" title="Opens the sheet in another tab to print, so Stop All keeps working here." onClick={() => window.open(dayPrintUrl(sheet), '_blank', 'noopener')}>
        Open a tab to print
      </button>
    );
  return (
    <button type="button" className="day-go" disabled={matchRunning} title={matchRunning ? 'Print after this match ends.' : undefined} onClick={() => window.print()}>
      Print
    </button>
  );
}
