import { useEffect, useState } from 'react';
import { STATE_WORDS, formatClock, isPracticeMatch, liveComparisonWord, message, readClock, type MatchRecord } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { useDesk } from '../desk.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Callout, EmptyState } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { get, useAction, useNow, usePoll, type Reply } from './allinone/client.js';
import { Labeled, ReplyLine, Section, SideTeams, sideLabel } from './allinone/parts.js';
import { PracticeActions, PracticeCard, practiceTitle } from './allinone/Practice.js';

interface ReviewReply {
  ok: boolean;
  status: number;
  matchKey: string | null;
  view: { blockers: string[]; totals: Record<string, number>; missing: string[]; differences: unknown[] } | null;
  stations: Array<{ stationId: string; label?: string; side: string; lastSeenMsAgo: number | null }>;
  restoredAwaitingConfirm: boolean;
  nextUnplayed: string | null;
}

const ACTIVE = new Set(['loaded', 'running', 'scoring', 'underReview', 'committed', 'aborted']);

/** The match console: load, start, and end matches, watch the clock, and commit results. */
export function MatchesPage({ state }: PageProps) {
  const { go } = useDesk();
  const [pack, setPack] = useState<SeasonPack | null>(null);
  const packId = state.event.settings?.seasonPackId ?? null;
  useEffect(() => {
    void get('/api/pack').then((r) => setPack(r.ok ? ((r.pack as SeasonPack | null) ?? null) : null));
  }, [packId]);

  const onField = Object.entries(state.matches.onField);
  const fields = state.event.settings?.fields ?? [];
  const allInOne = state.mode.fieldMode === 'allInOne';
  // Practice matches have their own card and console buttons; the tables list scheduled matches only.
  const scheduled = state.matches.order.filter((k) => !isPracticeMatch(state.matches.byKey[k]!.match));
  const anyOnField = Object.values(state.matches.onField).some(Boolean);

  return (
    <>
      <PageHeader title="Matches" sub="The match console: load, start, and end each field's match, watch the clock, and commit results." />
      {!allInOne ? <Callout>{message('aio.notAllInOne').what}</Callout> : null}
      {state.ops.restoredAwaitingConfirm ? <RestoreConfirm /> : null}
      {allInOne && state.event.settings ? <PracticeCard state={state} /> : null}
      {scheduled.length === 0 && !anyOnField ? (
        <EmptyState
          icon="schedule"
          title="No scheduled matches yet"
          actions={
            <button type="button" className="btn" onClick={() => go('schedule')}>
              Go to Schedule
            </button>
          }
        >
          {allInOne && state.event.settings ? 'Publish a qualification schedule, or run a practice match above.' : 'Publish a qualification schedule first.'}
        </EmptyState>
      ) : (
        <>
      {(fields.length > 0 ? fields.map((f) => f.fieldId) : onField.map(([f]) => f)).map((fieldId) => {
        const key = state.matches.onField[fieldId] ?? null;
        const record = key ? state.matches.byKey[key] : undefined;
        const label = fields.find((f) => f.fieldId === fieldId)?.label ?? `Field ${fieldId}`;
        return <FieldConsole key={fieldId} label={label} fieldId={fieldId} record={record} pack={pack} state={state} />;
      })}
      {scheduled.length > 0 ? (
      <Section title="Scheduled matches">
        <div className="table-box">
        <table className="table aio">
          <thead>
            <tr>
              <th>Match</th>
              <th>Field</th>
              <th>Sides</th>
              <th>State</th>
              <th>Score</th>
            </tr>
          </thead>
          <tbody>
            {scheduled.map((k) => {
              const m = state.matches.byKey[k]!;
              const r = state.scoring.results[k];
              return (
                <tr key={k} className={ACTIVE.has(m.state) ? 'current' : undefined}>
                  <td className="num">{k}</td>
                  <td>{m.match.fieldId}</td>
                  <td>
                    {m.match.sides.map((s) => (
                      <SideTeams key={s.id} id={s.id} teams={s.teams} />
                    ))}
                  </td>
                  <td>{STATE_WORDS[m.state]}</td>
                  <td className="num">{r ? r.sides.map((s) => s.score).join(' to ') : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </Section>
      ) : null}
        </>
      )}
    </>
  );
}

function RestoreConfirm() {
  const confirm = useAction();
  const review = usePoll('/api/review', 3000) as ReviewReply | null;
  return (
    <Callout kind="warn" role="alert">
      <p>
        {message('backup.restoredConfirm').what} {message('backup.restoredConfirm').todo}
      </p>
      <div className="aio-actions">
        <button type="button" className="btn primary" disabled={confirm.busy} onClick={() => void confirm.run('/api/review/confirm-restore', { nextMatch: review?.nextUnplayed ?? null })}>
          Confirm the next match is {review?.nextUnplayed ?? 'the first unplayed match'}
        </button>
      </div>
      <ReplyLine reply={confirm.reply} />
    </Callout>
  );
}

function FieldConsole({ label, fieldId, record, pack, state }: { label: string; fieldId: string; record: MatchRecord | undefined; pack: SeasonPack | null; state: PageProps['state'] }) {
  const act = useAction();
  const now = useNow();
  const [choice, setChoice] = useState('');
  const [lostReason, setLostReason] = useState('');
  const key = record?.match.matchKey ?? null;
  const practice = record ? isPracticeMatch(record.match) : false;
  // A practice record takes its buttons from PracticeActions; the scheduled-match buttons see no record.
  const std = practice ? undefined : record;
  const reviewing = record && (record.state === 'running' || record.state === 'scoring' || record.state === 'underReview' || record.state === 'committed');
  const reviewReply = usePoll(reviewing && key ? `/api/review?match=${encodeURIComponent(key)}` : null, 1000);
  const review = reviewReply as unknown as ReviewReply | null;
  const next = state.matches.order.find((k) => {
    const m = state.matches.byKey[k]!;
    return m.match.fieldId === fieldId && (m.state === 'scheduled' || m.state === 'replayPending');
  });
  const loadKey = choice || next || '';
  const loadable = state.matches.order.filter((k) => state.matches.byKey[k]!.match.fieldId === fieldId && ['scheduled', 'replayPending'].includes(state.matches.byKey[k]!.state));

  const started = record?.startedAt ? Date.parse(record.startedAt) : null;
  const clock = pack && started !== null && record?.state === 'running' ? readClock(pack, now - started) : null;
  const totals = review?.view?.totals ?? null;
  const committed = key ? state.scoring.results[key] : undefined;
  const missing = review?.view?.missing ?? [];

  return (
    <Section title={practice ? <>{practiceTitle(label, record!)} <span className="badge info">Practice</span></> : `${label}: ${key ? `${key}, ${STATE_WORDS[record!.state]}` : 'no match loaded'}`}>
      {record ? (
        <div className="aio-row">
          {record.match.sides.map((s) => (
            <SideTeams key={s.id} id={s.id} teams={s.teams} />
          ))}
        </div>
      ) : null}
      {clock ? (
        <div className="aio-row">
          <span className="aio-clock">{formatClock(clock.displaySec)}</span>
          <span className="aio-period">{clock.period?.label ?? ''}</span>
        </div>
      ) : null}

      {practice ? <PracticeActions state={state} record={record!} blockers={review?.view?.blockers ?? []} /> : null}
      <div className="aio-actions">
        {(!record || record.state === 'posted' || record.state === 'scheduled') && loadable.length === 0 ? <p className="muted">No match is waiting for this field.</p> : null}
        {(!record || record.state === 'posted' || record.state === 'scheduled') && loadable.length > 0 ? (
          <>
            <Labeled label="Match to load">
              <select className="select" value={loadKey} onChange={(e) => setChoice(e.target.value)}>
                {loadable.map((k) => (
                  <option key={k} value={k}>
                    {k}
                    {state.matches.byKey[k]!.state === 'replayPending' ? ' (replay)' : ''}
                  </option>
                ))}
              </select>
            </Labeled>
            <button type="button" className="btn primary" disabled={act.busy || !loadKey} onClick={() => void act.run('/api/match/load', { matchKey: loadKey, fieldId })}>
              Load
            </button>
          </>
        ) : null}
        {std?.state === 'loaded' ? (
          <>
            <button type="button" className="btn primary" disabled={act.busy} onClick={() => void act.run('/api/match/start', { matchKey: key })}>
              Start match
            </button>
            <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/match/start', { matchKey: key, override: true })}>
              Start without every station (Official)
            </button>
            <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/match/unload', { matchKey: key })}>
              Unload
            </button>
          </>
        ) : null}
        {std?.state === 'running' ? (
          <>
            <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/match/end', { matchKey: key })}>
              End early
            </button>
            <button type="button" className="btn stop" disabled={act.busy} onClick={() => void act.run('/api/match/abort', { matchKey: key })}>
              Abort (Official)
            </button>
          </>
        ) : null}
        {std?.state === 'aborted' ? (
          <>
            <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/match/replay', { matchKey: key })}>
              Set for replay
            </button>
            <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/match/resume', { matchKey: key })}>
              Score what was played
            </button>
          </>
        ) : null}
        {std?.state === 'committed' ? (
          <button type="button" className="btn primary" disabled={act.busy} onClick={() => void act.run('/api/match/post', { matchKey: key })}>
            Post to screens
          </button>
        ) : null}
      </div>

      {reviewing && review?.ok ? (
        <>
          <div className="aio-row">
            {Object.entries(committed ? Object.fromEntries(committed.sides.map((s) => [s.id, s.score])) : (totals ?? {})).map(([side, score]) => (
              <span key={side} className={`chip aio-side${side === 'red' || side === 'blue' ? ` ${side}` : ''}`}>
                <strong>{sideLabel(side)}</strong> <span className="mono">{score}</span>
              </span>
            ))}
            <strong>
              {committed
                ? committed.result?.tie
                  ? `Tie${practice ? '' : ', committed'}`
                  : `${sideLabel(committed.result?.winner ?? '')} wins${practice ? '' : ', committed'}`
                : totals
                  ? liveComparisonWord(Object.values(totals))
                  : ''}
            </strong>
          </div>
          {!committed && !practice ? <p className="aio-muted">{message('aio.reviewWaiting').what}</p> : null}
          <div className="table-box">
        <table className="table aio">
            <thead>
              <tr>
                <th>Station</th>
                <th>Side</th>
                <th>Tablet</th>
                <th>Entry</th>
              </tr>
            </thead>
            <tbody>
              {review.stations.map((s) => (
                <tr key={s.stationId}>
                  <td>{s.label ?? s.stationId}</td>
                  <td>{sideLabel(s.side)}</td>
                  <td>{s.lastSeenMsAgo === null ? 'Not signed in' : s.lastSeenMsAgo < 20_000 ? 'Here' : `Last seen ${Math.round(s.lastSeenMsAgo / 1000)} s ago`}</td>
                  <td>
                    {state.scoring.entries[key!]?.[s.stationId]
                      ? `Received, revision ${state.scoring.entries[key!]![s.stationId]!.rev}`
                      : state.scoring.lost[key!]?.[s.stationId]
                        ? 'Marked lost'
                        : 'Waiting'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
          {!committed && !practice && (record.state === 'scoring' || record.state === 'underReview') ? (
            <>
              {(review.view?.blockers ?? []).map((b) => (
                <p key={b} className="aio-check fail">
                  {b}
                </p>
              ))}
              {missing.length > 0 ? (
                <div className="aio-row">
                  <Labeled label={`Reason ${missing.join(' and ')} cannot sync`}>
                    <input className="input" size={40} value={lostReason} onChange={(e) => setLostReason(e.target.value)} />
                  </Labeled>
                  <button
                    type="button"
                    className="btn"
                    disabled={act.busy || !lostReason.trim()}
                    onClick={() => void Promise.all(missing.map((stationId) => act.run('/api/review/lost', { matchKey: key, stationId, reason: lostReason })))}
                  >
                    Mark lost
                  </button>
                </div>
              ) : null}
              <div className="aio-actions">
                <a className="btn ghost" href="/s/ref/" target="_blank" rel="noreferrer">
                  Open the head referee panel
                </a>
                <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/review/return', { matchKey: key })}>
                  Send back to scorers
                </button>
                <button type="button" className="btn primary" disabled={act.busy || (review.view?.blockers.length ?? 1) > 0} onClick={() => void act.run('/api/review/commit', { matchKey: key })}>
                  Commit result
                </button>
              </div>
            </>
          ) : null}
        </>
      ) : reviewing && review && !review.ok ? (
        <ReplyLine reply={reviewReply as Reply} />
      ) : null}
      <ReplyLine reply={act.reply} />
    </Section>
  );
}
