import { useState } from 'react';
import { MATCH_STATE_LABELS, MATCH_STATE_TONE, isPracticeMatch, matchShort, type OpenArenaState, type ScheduledMatch } from '@openarena/domain';
import { useDesk } from '../desk.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Callout, EmptyState } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { useAction } from './allinone/client.js';
import { Labeled, ReplyLine, Section } from './allinone/parts.js';
import { SideNames } from './allinone/SideNames.js';
import { ScheduleChangeLog, ScheduleChanges } from './ScheduleChanges.js';
import { FitFacts, ScheduleFit, timeOf } from './ScheduleFit.js';

function localToIso(local: string): string | undefined {
  if (!local) return undefined;
  const t = Date.parse(local);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
}

/** What to fix by each box before a draft is made. A half-typed date and time reads as empty. */
export function scheduleFormProblems(form: { startAt: string; lunchFrom: string; lunchTo: string }): { startAt?: string; lunch?: string } {
  return {
    ...(localToIso(form.startAt) ? {} : { startAt: 'Set the date and time of the first match.' }),
    ...(Boolean(localToIso(form.lunchFrom)) === Boolean(localToIso(form.lunchTo)) ? {} : { lunch: 'Set both lunch times, or leave both empty.' }),
  };
}

/** Make a qualification schedule, read its quality lines, and publish it. */
export function SchedulePage({ state }: PageProps) {
  const { go } = useDesk();
  const [form, setForm] = useState({ matchesPerTeam: '', cycleMin: '', startAt: '', lunchFrom: '', lunchTo: '', seed: '' });
  const [checked, setChecked] = useState(false);
  const problems = checked ? scheduleFormProblems(form) : {};
  const [acceptedId, setAcceptedId] = useState<string | null>(null);
  const generate = useAction();
  const publish = useAction();
  const draft = state.schedule.latestDraftId ? state.schedule.drafts[state.schedule.latestDraftId] : undefined;
  // Accepting the lines marked Check is for the draft that was read, not the next one.
  const accept = draft !== undefined && acceptedId === draft.draftId;
  const published = state.schedule.publishedLevels.includes('qualification');
  const noTeams = Object.keys(state.teams.byNumber).length === 0;
  const failed = draft?.quality.filter((q) => !q.passed) ?? [];
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const request = () => {
    const lunchFrom = localToIso(form.lunchFrom);
    const lunchTo = localToIso(form.lunchTo);
    return {
      ...(form.matchesPerTeam ? { matchesPerTeam: Number(form.matchesPerTeam) } : {}),
      ...(form.cycleMin ? { cycleTimeSec: Math.round(Number(form.cycleMin) * 60) } : {}),
      ...(localToIso(form.startAt) ? { startAt: localToIso(form.startAt) } : {}),
      ...(form.seed ? { seed: form.seed } : {}),
      breaks: lunchFrom && lunchTo ? [{ kind: 'lunch', startsAt: lunchFrom, endsAt: lunchTo, label: 'Lunch' }] : [],
    };
  };

  const submit = () => {
    setChecked(true);
    if (Object.keys(scheduleFormProblems(form)).length > 0) return;
    void generate.run('/api/schedule/generate', request());
  };

  return (
    <>
      <PageHeader title="Schedule" sub="Make a qualification schedule, read its quality lines, and publish it." />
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
          <ScheduleFit state={state} />
          <details className="aio-more">
            <summary>Set the matches per team yourself</summary>
            <p className="aio-muted">
              First match is required. The season pack fills in an empty Matches per team or Minutes between starts. Empty lunch boxes mean no lunch break, and an empty Seed is picked for you. The same seed always gives the same schedule.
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
              <Labeled label="Seed">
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
            <ReplyLine reply={generate.reply} done="Draft generated. Read the quality lines below, then publish." />
          </details>
        </Section>
      )}

      {draft && !published ? (
        <Section title={`Draft ${draft.draftId} (seed ${draft.seed})`}>
          {draft.fit && draft.request.fit ? <FitFacts fit={draft.fit} matchSec={draft.request.fit.matchSec} quality={draft.quality} timeZone={state.event.settings?.timeZone || undefined} /> : null}
          {draft.quality.map((q) => (
            <p key={q.rule} className={`aio-check ${q.passed ? 'pass' : 'fail'}`}>
              {q.says}
            </p>
          ))}
          {failed.length > 0 ? (
            <label className="checkbox">
              <input type="checkbox" checked={accept} onChange={(e) => setAcceptedId(e.target.checked ? draft.draftId : null)} />
              Publish anyway. I read the lines marked Check.
            </label>
          ) : null}
          <div className="actions end">
            <button
              type="button"
              className="btn primary"
              disabled={publish.busy || (failed.length > 0 && !accept)}
              onClick={() => void publish.run('/api/schedule/publish', { draftId: draft.draftId, acceptFailedChecks: accept })}
            >
              Publish this schedule
            </button>
          </div>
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
  const severalDays = new Set(matches.map((m) => m.scheduledStart.slice(0, 10))).size > 1;
  const anySurrogate = matches.some((m) => m.sides.some((s) => (s.surrogates ?? []).length > 0));
  const anyNoShow = matches.some((m) => m.sides.some((s) => (s.noShows ?? []).length > 0));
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
              <th>Sides</th>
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
                    {m.sides.map((s) => (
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
