import { useState } from 'react';
import { isPracticeMatch } from '@openarena/domain';
import { useDesk } from '../desk.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Callout, EmptyState } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { useAction } from './allinone/client.js';
import { Labeled, ReplyLine, Section, SideTeams } from './allinone/parts.js';

function localToIso(local: string): string | undefined {
  if (!local) return undefined;
  const t = Date.parse(local);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
}

function clockTime(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? '' : new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** Generate a qualification schedule, read its quality lines, and publish it. */
export function SchedulePage({ state }: PageProps) {
  const { go } = useDesk();
  const [form, setForm] = useState({ matchesPerTeam: '', cycleMin: '', startAt: '', lunchFrom: '', lunchTo: '', seed: '' });
  const [accept, setAccept] = useState(false);
  const generate = useAction();
  const publish = useAction();
  const draft = state.schedule.latestDraftId ? state.schedule.drafts[state.schedule.latestDraftId] : undefined;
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

  return (
    <>
      <PageHeader title="Schedule" sub="Generate a qualification schedule, read its quality lines, and publish it." />
      {published ? (
        <Callout>The qualification schedule is published. Change single matches instead of generating again.</Callout>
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
        <Section title="Generate">
          <p className="aio-muted">
            Leave a box empty to use the season pack&apos;s value. The same seed always gives the same schedule.
          </p>
          <div className="field-grid">
            <Labeled label="Matches per team">
              <input className="input" inputMode="numeric" value={form.matchesPerTeam} onChange={set('matchesPerTeam')} />
            </Labeled>
            <Labeled label="Minutes between starts on one field">
              <input className="input" inputMode="decimal" value={form.cycleMin} onChange={set('cycleMin')} />
            </Labeled>
            <Labeled label="First match">
              <input className="input" type="datetime-local" value={form.startAt} onChange={set('startAt')} />
            </Labeled>
            <Labeled label="Seed">
              <input className="input" value={form.seed} onChange={set('seed')} />
            </Labeled>
            <Labeled label="Lunch from">
              <input className="input" type="datetime-local" value={form.lunchFrom} onChange={set('lunchFrom')} />
            </Labeled>
            <Labeled label="Lunch to">
              <input className="input" type="datetime-local" value={form.lunchTo} onChange={set('lunchTo')} />
            </Labeled>
          </div>
          <div className="actions end">
            <button type="button" className="btn primary" disabled={generate.busy} onClick={() => void generate.run('/api/schedule/generate', request())}>
              {generate.busy ? 'Generating' : 'Generate a draft'}
            </button>
          </div>
          <ReplyLine reply={generate.reply} done="Draft generated. Read the quality lines below, then publish." />
        </Section>
      )}

      {draft && !published ? (
        <Section title={`Draft ${draft.draftId} (seed ${draft.seed})`}>
          {draft.quality.map((q) => (
            <p key={q.rule} className={`aio-check ${q.passed ? 'pass' : 'fail'}`}>
              {q.says}
            </p>
          ))}
          {failed.length > 0 ? (
            <label className="checkbox">
              <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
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
          <MatchTable matches={draft.matches} />
        </Section>
      ) : null}

      {state.matches.order.some((k) => !isPracticeMatch(state.matches.byKey[k]!.match)) ? (
        <Section title="Published matches">
          <MatchTable matches={state.matches.order.map((k) => state.matches.byKey[k]!.match).filter((m) => !isPracticeMatch(m))} />
        </Section>
      ) : null}
    </>
  );
}

function MatchTable({ matches }: { matches: Array<{ matchKey: string; fieldId: string; scheduledStart: string; sides: Array<{ id: string; teams: string[]; surrogates?: string[] }> }> }) {
  return (
    <div className="table-box">
        <table className="table aio">
      <thead>
        <tr>
          <th>Match</th>
          <th>Field</th>
          <th>Time</th>
          <th>Sides</th>
        </tr>
      </thead>
      <tbody>
        {matches.map((m) => (
          <tr key={m.matchKey}>
            <td className="num">{m.matchKey}</td>
            <td>{m.fieldId}</td>
            <td>{clockTime(m.scheduledStart)}</td>
            <td>
              {m.sides.map((s) => (
                <SideTeams key={s.id} id={s.id} teams={s.teams.map((t) => (s.surrogates?.includes(t) ? `${t}*` : t))} />
              ))}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
        </div>
  );
}
