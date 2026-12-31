import { useState } from 'react';
import { MATCH_STATE_LABELS, MATCH_STATE_TONE, emptyDays, isPracticeMatch, matchShort, sidesPlayed, type OpenArenaState, type ScheduledMatch } from '@openarena/domain';
import { useDesk } from '../desk.js';
import { eventTimeToIso, timeOf } from '../lib/time.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Settle } from '../shell/Settle.js';
import { Callout, EmptyState } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { useAction, useNow } from './allinone/client.js';
import { Labeled, ReplyLine, Section } from './allinone/parts.js';
import { SideNames } from './allinone/SideNames.js';
import { ScheduleChangeLog, ScheduleChanges } from './ScheduleChanges.js';
import { PastStarts, pastSays } from './SchedulePast.js';
import { FitFacts, ScheduleFit, onSeveralDays } from './ScheduleFit.js';

const isTime = (local: string): boolean => eventTimeToIso(local, undefined) !== undefined;

/** What to fix by each box before a draft is made. A half-typed date and time reads as empty. */
export function scheduleFormProblems(form: { startAt: string; lunchFrom: string; lunchTo: string }): { startAt?: string; lunch?: string } {
  return {
    ...(isTime(form.startAt) ? {} : { startAt: 'Set the date and time of the first match.' }),
    ...(isTime(form.lunchFrom) === isTime(form.lunchTo) ? {} : { lunch: 'Set both lunch times, or leave both empty.' }),
  };
}

/** Make a qualification schedule, read its quality lines, and publish it. */
export function SchedulePage({ state }: PageProps) {
  const { go } = useDesk();
  const [form, setForm] = useState({ matchesPerTeam: '', cycleMin: '', startAt: '', lunchFrom: '', lunchTo: '', seed: '' });
  const [checked, setChecked] = useState(false);
  const problems = checked ? scheduleFormProblems(form) : {};
  const [acceptedId, setAcceptedId] = useState<string | null>(null);
  const make = useAction();
  const generate = useAction();
  const publish = useAction();
  const draft = state.schedule.latestDraftId ? state.schedule.drafts[state.schedule.latestDraftId] : undefined;
  // This page hears of a new draft a moment after the reply. Until then the draft it shows is the old one, which must not be published.
  const [replaced, setReplaced] = useState<string | null>(null);
  const draftComing = make.busy || generate.busy || (draft !== undefined && replaced === draft.draftId);
  // Accepting the lines marked Check is for the draft that was read, not the next one.
  const accept = draft !== undefined && acceptedId === draft.draftId;
  const now = useNow(10_000);
  const [pastId, setPastId] = useState<string | null>(null);
  const past = draft ? pastSays(draft.matches, now, state.event.settings?.timeZone || undefined) : null;
  const pastOk = past === null || pastId === draft?.draftId;
  const teamsChanged = draft !== undefined && [...draft.request.teams].sort().join() !== [...state.teams.order].sort().join();
  const toIso = (local: string) => eventTimeToIso(local, state.event.settings?.timeZone || undefined);
  const published = state.schedule.publishedLevels.includes('qualification');
  const noTeams = Object.keys(state.teams.byNumber).length === 0;
  // A draft of an older version did not note its empty days.
  const differs = draft ? [...new Set([...(draft.differs ?? []), ...emptyDays(draft)])] : [];
  const toAccept = (draft?.quality.filter((q) => !q.passed).length ?? 0) + differs.length;
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const request = () => {
    const lunchFrom = toIso(form.lunchFrom);
    const lunchTo = toIso(form.lunchTo);
    return {
      ...(form.matchesPerTeam ? { matchesPerTeam: Number(form.matchesPerTeam) } : {}),
      // What is not a number goes as typed, for the core to refuse: JSON would drop it, and the default would be used.
      ...(form.cycleMin ? { cycleTimeSec: Number.isFinite(Number(form.cycleMin)) ? Math.round(Number(form.cycleMin) * 60) : form.cycleMin } : {}),
      ...(isTime(form.startAt) ? { startAt: toIso(form.startAt) } : {}),
      ...(form.seed ? { seed: form.seed } : {}),
      breaks: lunchFrom && lunchTo ? [{ kind: 'lunch', startsAt: lunchFrom, endsAt: lunchTo, label: 'Lunch' }] : [],
    };
  };

  /** Makes a draft one of the two ways, and drops what the other way said about the draft before it. */
  const draftWith = async (way: typeof make, other: typeof make, path: string, body: unknown) => {
    const old = draft?.draftId ?? null;
    other.clear();
    publish.clear();
    if ((await way.run(path, body)).ok) setReplaced(old);
  };

  const submit = () => {
    setChecked(true);
    if (Object.keys(scheduleFormProblems(form)).length > 0) return;
    void draftWith(generate, make, '/api/schedule/generate', request());
  };

  return (
    <>
      <PageHeader title="Schedule" sub="Make the qualification schedule, check it, and publish it." />
      {published ? (
        <Callout>The qualification schedule is published, so it cannot be generated again. For a no-show, a withdrawal, or a late team, use Change the schedule below.</Callout>
      ) : noTeams ? (
        <EmptyState
          icon="teams"
          title="No teams yet"
          actions={
            <button type="button" className="btn" onClick={() => go('teams')}>
              Go to Teams
            </button>
          }
        >
          Add teams before generating a schedule.
        </EmptyState>
      ) : (
        <Section title="Make the schedule">
          <ScheduleFit state={state} make={make} onMake={(body) => void draftWith(make, generate, '/api/schedule/fit', body)} />
          <details className="aio-more">
            <summary>Set the matches per team yourself</summary>
            <p className="aio-muted">
              First match is required. Times are on the event&apos;s clock. The season pack fills in an empty Matches per team or Minutes between starts. Empty lunch boxes mean no lunch break, and an empty Seed is picked for you. The same seed always gives the same schedule.
            </p>
            <div className="field-grid">
              <Labeled label="Matches per team">
                <input className="input" inputMode="numeric" value={form.matchesPerTeam} onChange={set('matchesPerTeam')} />
              </Labeled>
              <Labeled label="Minutes between starts on one field">
                <input className="input" inputMode="decimal" value={form.cycleMin} onChange={set('cycleMin')} />
              </Labeled>
              <Labeled label="First match (required)">
                <input className="input" type="datetime-local" required aria-invalid={problems.startAt ? true : undefined} aria-describedby={problems.startAt ? 'schedule-start-problem' : undefined} value={form.startAt} onChange={set('startAt')} />
                {problems.startAt ? (
                  <span id="schedule-start-problem" className="hint err" role="alert">
                    {problems.startAt}
                  </span>
                ) : null}
              </Labeled>
              <Labeled label="Shuffle number (optional)">
                <input className="input" value={form.seed} onChange={set('seed')} />
              </Labeled>
              <Labeled label="Lunch from">
                <input className="input" type="datetime-local" value={form.lunchFrom} onChange={set('lunchFrom')} />
              </Labeled>
              <Labeled label="Lunch to">
                <input className="input" type="datetime-local" aria-invalid={problems.lunch ? true : undefined} aria-describedby={problems.lunch ? 'schedule-lunch-problem' : undefined} value={form.lunchTo} onChange={set('lunchTo')} />
                {problems.lunch ? (
                  <span id="schedule-lunch-problem" className="hint err" role="alert">
                    {problems.lunch}
                  </span>
                ) : null}
              </Labeled>
            </div>
            <div className="actions end">
              <button type="button" className="btn primary" disabled={generate.busy} onClick={submit}>
                {generate.busy ? 'Generating' : 'Generate a draft'}
              </button>
            </div>
            <ReplyLine reply={generate.reply} done="Draft generated. Check it below, then publish." />
          </details>
        </Section>
      )}

      {draft && !published ? (
        <Section title={`Draft ${draft.draftId} (seed ${draft.seed})`}>
          {teamsChanged ? <Callout kind="warn">The team list changed after this draft was made. Make the schedule again, so every team on the list plays.</Callout> : null}
          {draft.fit && draft.request.fit ? <FitFacts fit={draft.fit} matchSec={draft.request.fit.matchSec} quality={draft.quality} timeZone={state.event.settings?.timeZone || undefined} /> : null}
          {differs.map((line) => (
            <p key={line} className="aio-check fail">
              {line}
            </p>
          ))}
          {draft.quality.map((q) => (
            <p key={q.rule} className={`aio-check ${q.passed ? 'pass' : 'fail'}`}>
              {q.says}
            </p>
          ))}
          {toAccept > 0 ? (
            <label className="checkbox">
              <input type="checkbox" checked={accept} onChange={(e) => setAcceptedId(e.target.checked ? draft.draftId : null)} />
              Publish anyway. I read the lines marked Check.
            </label>
          ) : null}
          <PastStarts says={past} accepted={pastOk} onAccept={(yes) => setPastId(yes ? draft.draftId : null)} />
          <Settle on={draft.draftId}>
            <div className="actions end" style={{ marginBlock: 'var(--space-3)' }}>
              <button
                type="button"
                className="btn primary"
                disabled={publish.busy || draftComing || !pastOk || (toAccept > 0 && !accept)}
                onClick={() => void publish.run('/api/schedule/publish', { draftId: draft.draftId, acceptFailedChecks: accept })}
              >
                {draftComing ? 'Waiting for the new draft' : 'Publish this schedule'}
              </button>
            </div>
          </Settle>
          <ReplyLine reply={publish.reply} done="Schedule published." />
          <MatchTable state={state} matches={draft.matches} />
        </Section>
      ) : null}

      {state.matches.order.some((k) => !isPracticeMatch(state.matches.byKey[k]!.match)) ? (
        <Section title="Published matches">
          <MatchTable state={state} withState matches={state.matches.order.map((k) => state.matches.byKey[k]!.match).filter((m) => !isPracticeMatch(m))} />
        </Section>
      ) : null}

      {published ? (
        <>
          <ScheduleChanges state={state} />
          <ScheduleChangeLog state={state} />
        </>
      ) : null}
    </>
  );
}

function MatchTable({ state, matches, withState = false }: { state: OpenArenaState; matches: ScheduledMatch[]; withState?: boolean }) {
  const fields = state.event.settings?.fields ?? [];
  const showField = fields.length > 1 || new Set(matches.map((m) => m.fieldId)).size > 1;
  const fieldLabel = (id: string): string => fields.find((f) => f.fieldId === id)?.label ?? `Field ${id}`;
  const timeZone = state.event.settings?.timeZone || undefined;
  const severalDays = onSeveralDays(matches, timeZone);
  const anySurrogate = matches.some((m) => m.sides.some((s) => (s.surrogates ?? []).length > 0));
  const played = (m: ScheduledMatch) => sidesPlayed(m.sides, state.scoring.results[m.matchKey]);
  const anyNoShow = matches.some((m) => played(m).some((s) => (s.noShows ?? []).length > 0));
  const changed = new Set((state.schedule.edits ?? []).flatMap((e) => e.matchKeys));
  return (
    <>
      <div className="table-box">
        <table className="table aio">
          <thead>
            <tr>
              <th>Match</th>
              {showField ? <th>Field</th> : null}
              <th>Time</th>
              <th>Alliances</th>
              {withState ? <th>State</th> : null}
            </tr>
          </thead>
          <tbody>
            {matches.map((m) => {
              const st = state.matches.byKey[m.matchKey]?.state;
              return (
                <tr key={m.matchKey}>
                  <td className="num">
                    {matchShort(m)}
                    {changed.has(m.matchKey) ? (
                      <>
                        {' '}
                        <span className="badge info">Changed</span>
                      </>
                    ) : null}
                  </td>
                  {showField ? <td>{fieldLabel(m.fieldId)}</td> : null}
                  <td>{timeOf(m.scheduledStart, timeZone, severalDays)}</td>
                  <td>
                    {played(m).map((s) => (
                      <SideNames key={s.id} state={state} id={s.id} teams={s.teams} mark={(t) => (s.noShows?.some((n) => n.team === t) ? `${t} (no-show)` : s.surrogates?.includes(t) ? `${t}*` : t)} />
                    ))}
                  </td>
                  {withState ? <td>{st ? <span className={`badge ${MATCH_STATE_TONE[st]}`}>{MATCH_STATE_LABELS[st]}</span> : null}</td> : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {anySurrogate ? <p className="aio-muted">* Plays as a surrogate. This match does not count toward that team&apos;s ranking.</p> : null}
      {anyNoShow ? <p className="aio-muted">(no-show) The team did not come to the field. Schedule changes says how it counts.</p> : null}
    </>
  );
}
