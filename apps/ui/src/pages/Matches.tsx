import { Fragment, useEffect, useId, useState } from 'react';
import {
  MATCH_STATE_LABELS,
  MATCH_STATE_TONE,
  STATE_WORDS,
  formatClock,
  isPracticeMatch,
  liveComparisonWord,
  matchName,
  matchShort,
  message,
  readClock,
  resultWords,
  winningSide,
  type MatchRecord,
  type MatchResult,
} from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { useDesk } from '../desk.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Callout, EmptyState } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { get, useAction, useNow, usePoll, type Reply } from './allinone/client.js';
import { OfficialButton, OfficialStatus, useOfficial } from './allinone/OfficialAccess.js';
import { Labeled, ReplyLine, Section, SideTeams, sideLabel } from './allinone/parts.js';
import { PracticeActions, PracticeCard, practiceTitle } from './allinone/Practice.js';

/** GET /api/match/console: tablet presence, what blocks a start, and who decides a stopped match. */
export interface ConsoleReply {
  ok: boolean;
  status: number;
  matchKey: string;
  state: string;
  deskDecides: boolean;
  stations: Array<{ stationId: string; label: string; side: string; lastSeenMsAgo: number | null; here: boolean; claimed?: boolean; contested?: boolean; queued?: number | null; held?: number | null }>;
  start: { missing: Array<{ stationId: string; label: string }>; blockers: string[] } | null;
  stopped: { cause: 'stopAll' | 'eventClosed' | 'abort'; by: string | null; at: string; officialOverride: boolean } | null;
}

/** Why Start match is off, in sentences. Empty when it may start (or while the console view is unknown: the core still refuses then). */
export function startWhy(start: ConsoleReply['start'] | undefined): string[] {
  if (!start) return [];
  const missing = start.missing.length > 0 ? `Start waits for these tablets to sign in: ${start.missing.map((m) => m.label).join(', ')}.` : '';
  return [...start.blockers, missing].filter((s) => s !== '');
}

/** The line that says how a stopped match was stopped. */
export function stoppedLine(stopped: ConsoleReply['stopped'] | undefined): string {
  if (!stopped) return 'This match was stopped.';
  const time = new Date(stopped.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  if (stopped.cause === 'stopAll') {
    return stopped.officialOverride
      ? `Stopped by Stop All at ${time}. Stop All never waits for a code, so it is logged as an Official override.`
      : `Stopped by Stop All at ${time}.`;
  }
  if (stopped.cause === 'eventClosed') return `Stopped when the event closed at ${time}.`;
  return `Stopped by an abort at ${time}.`;
}

/** A committed score for the table: every side and its score, the winner in bold, then who won. */
function ScoreCell({ result }: { result: MatchResult }) {
  const winner = winningSide(result);
  const words = resultWords(result, sideLabel);
  return (
    <>
      {result.sides.map((s, i) => (
        <Fragment key={s.id}>
          {i > 0 ? ', ' : ''}
          {s.id === winner ? <strong>{`${sideLabel(s.id)} ${s.score}`}</strong> : `${sideLabel(s.id)} ${s.score}`}
        </Fragment>
      ))}
      {words ? `. ${words}` : ''}
    </>
  );
}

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
  const official = useOfficial();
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
      <PageHeader title="Matches" sub="The match console: load, start, and end each field's match, watch the clock, and commit results.">
        {official.has ? <OfficialStatus /> : null}
      </PageHeader>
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
                  <td className="num">{matchShort(m.match)}</td>
                  <td>{m.match.fieldId}</td>
                  <td>
                    {m.match.sides.map((s) => (
                      <SideTeams key={s.id} id={s.id} teams={s.teams} />
                    ))}
                  </td>
                  <td>
                    <span className={`badge ${MATCH_STATE_TONE[m.state]}`}>{MATCH_STATE_LABELS[m.state]}</span>
                  </td>
                  <td className="num">{r ? <ScoreCell result={r} /> : ''}</td>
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
  const { toast } = useDesk();
  const official = useOfficial();
  const now = useNow();
  const startWhyId = useId();
  const [choice, setChoice] = useState('');
  const [lostReason, setLostReason] = useState('');
  const key = record?.match.matchKey ?? null;
  const name = record ? matchName(record.match) : '';
  const practice = record ? isPracticeMatch(record.match) : false;
  // A practice record takes its buttons from PracticeActions; the scheduled-match buttons see no record.
  const std = practice ? undefined : record;
  const reviewing = record && (record.state === 'running' || record.state === 'scoring' || record.state === 'underReview' || record.state === 'committed');
  const reviewReply = usePoll(reviewing && key ? `/api/review?match=${encodeURIComponent(key)}` : null, 1000);
  const review = reviewReply as unknown as ReviewReply | null;
  const consoleReply = usePoll(std && key ? `/api/match/console?match=${encodeURIComponent(key)}` : null, 1000);
  const view = consoleReply?.ok ? (consoleReply as unknown as ConsoleReply) : null;
  // EQ15: at a team-hosted practice the desk decides what happens to a stopped match, so no Official code is asked.
  const deskDecides = view ? view.deskDecides : state.event.settings?.hostKind === 'teamHostedPractice';
  const needsOfficial = !official.has && !deskDecides;
  const next = state.matches.order.find((k) => {
    const m = state.matches.byKey[k]!;
    return m.match.fieldId === fieldId && (m.state === 'scheduled' || m.state === 'replayPending');
  });
  const loadable = state.matches.order.filter((k) => state.matches.byKey[k]!.match.fieldId === fieldId && ['scheduled', 'replayPending'].includes(state.matches.byKey[k]!.state));
  // A match set for a replay stays on the field until another loads, so the picker offers it first.
  const loadKey = (choice && loadable.includes(choice) ? choice : '') || (record?.state === 'replayPending' && key ? key : next) || '';
  const showPicker = !record || ['posted', 'scheduled', 'replayPending'].includes(record.state);

  const started = record?.startedAt ? Date.parse(record.startedAt) : null;
  const clock = pack && started !== null && record?.state === 'running' ? readClock(pack, now - started) : null;
  const readyClock = pack && std?.state === 'loaded' ? readClock(pack, 0) : null;
  const totals = review?.view?.totals ?? null;
  const committed = key ? state.scoring.results[key] : undefined;
  const missing = review?.view?.missing ?? [];
  const missingTablets = std?.state === 'loaded' ? (view?.start?.missing ?? []) : [];
  const why = std?.state === 'loaded' ? startWhy(view?.start) : [];

  // An old refusal goes once the match moves on.
  const clear = act.clear;
  useEffect(() => {
    clear();
  }, [key, record?.state, clear]);

  /** Runs an action. A success goes to a toast with the core's sentence; a refusal stays under the console. */
  const run = async (path: string, body: Record<string, unknown>) => {
    const r = await act.run(path, body);
    if (r.ok) {
      toast(typeof r.says === 'string' ? r.says : 'Saved.', 'ok');
      const backup = r.backup as { ok?: boolean; reason?: string | null } | null | undefined;
      if (backup && backup.ok === false) toast(`Committed, but the backup failed: ${backup.reason ?? 'no reason given'}`, 'warn');
      act.clear();
    }
    return r;
  };

  /** Marks each waiting station lost, one after another, with one message at the end. */
  const markLost = async () => {
    const labels: string[] = [];
    for (const stationId of missing) {
      const r = await act.run('/api/review/lost', { matchKey: key, stationId, reason: lostReason });
      if (!r.ok) return;
      labels.push(review?.stations.find((s) => s.stationId === stationId)?.label ?? stationId);
    }
    act.clear();
    setLostReason('');
    toast(`${labels.join(', ')} marked lost for ${name}.`, 'ok');
  };

  return (
    <Section title={practice ? <>{practiceTitle(label, record!)} <span className="badge info">Practice</span></> : `${label}: ${record ? `${name}, ${STATE_WORDS[record.state]}` : 'no match loaded'}`}>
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
      {readyClock ? (
        <div className="aio-row">
          <span className="aio-clock">{formatClock(readyClock.displaySec)}</span>
          <span className="aio-period">Ready</span>
        </div>
      ) : null}
      {std && ['loaded', 'running', 'scoring', 'underReview'].includes(std.state) && view ? <StationPresence stations={view.stations} onFree={(stationId) => void run('/api/score/release', { stationId })} /> : null}
      {std?.state === 'aborted' ? (
        <>
          <p>{stoppedLine(view?.stopped)}</p>
          <p className="aio-muted">
            {deskDecides
              ? 'The desk decides what happens next: set it for a replay, score what was played, or unload it.'
              : 'An Official decides what happens next: set it for a replay, score what was played, or unload it. Each asks for the Official code on this computer.'}
          </p>
        </>
      ) : null}

      {practice ? <PracticeActions state={state} record={record!} blockers={review?.view?.blockers ?? []} /> : null}
      <div className="aio-actions">
        {showPicker && loadable.length === 0 ? <p className="muted">No match is waiting for this field.</p> : null}
        {showPicker && loadable.length > 0 ? (
          <>
            <Labeled label="Match to load">
              <select className="select" value={loadKey} onChange={(e) => setChoice(e.target.value)}>
                {loadable.map((k) => (
                  <option key={k} value={k}>
                    {`${matchName(state.matches.byKey[k]!.match)}${state.matches.byKey[k]!.state === 'replayPending' ? ' (replay)' : ''}`}
                  </option>
                ))}
              </select>
            </Labeled>
            <button type="button" className="btn primary" disabled={act.busy || !loadKey} onClick={() => void run('/api/match/load', { matchKey: loadKey, fieldId })}>
              Load
            </button>
          </>
        ) : null}
        {std?.state === 'loaded' ? (
          <>
            <button
              type="button"
              className="btn primary"
              disabled={act.busy || why.length > 0}
              aria-describedby={why.length > 0 ? startWhyId : undefined}
              onClick={() => void run('/api/match/start', { matchKey: key })}
            >
              Start match
            </button>
            {missingTablets.length > 0 ? (
              <OfficialButton
                label="Start without every station"
                verb="start"
                className="btn"
                needsOfficial={needsOfficial}
                busy={act.busy}
                onRun={() => run('/api/match/start', { matchKey: key, override: true })}
              />
            ) : null}
            <button type="button" className="btn" disabled={act.busy} onClick={() => void run('/api/match/unload', { matchKey: key })}>
              Unload
            </button>
          </>
        ) : null}
        {std?.state === 'running' ? (
          <>
            <button type="button" className="btn" disabled={act.busy} onClick={() => void run('/api/match/end', { matchKey: key })}>
              End early
            </button>
            <OfficialButton label="Abort" verb="abort" className="btn abort" needsOfficial={needsOfficial} busy={act.busy} onRun={() => run('/api/match/abort', { matchKey: key })} />
          </>
        ) : null}
        {std?.state === 'aborted' ? (
          <>
            <OfficialButton label="Set for replay" verb="set for replay" needsOfficial={needsOfficial} busy={act.busy} onRun={() => run('/api/match/replay', { matchKey: key })} />
            <OfficialButton label="Score what was played" verb="score what was played" needsOfficial={needsOfficial} busy={act.busy} onRun={() => run('/api/match/resume', { matchKey: key })} />
            <OfficialButton
              label="Unload"
              verb="unload"
              title="Back to the schedule. Load it again later."
              needsOfficial={needsOfficial}
              busy={act.busy}
              onRun={() => run('/api/match/unload', { matchKey: key })}
            />
          </>
        ) : null}
        {std?.state === 'committed' ? (
          <button type="button" className="btn primary" disabled={act.busy} onClick={() => void run('/api/match/post', { matchKey: key })}>
            Post to screens
          </button>
        ) : null}
      </div>
      {why.length > 0 ? (
        <div id={startWhyId}>
          {why.map((w) => (
            <p key={w} className="aio-check fail">
              {w}
            </p>
          ))}
          {missingTablets.length > 0 ? <p className="aio-muted">{deskDecides ? 'The desk can start without them.' : 'An Official can start without them.'}</p> : null}
        </div>
      ) : null}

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
                    onClick={() => void markLost()}
                  >
                    Mark lost
                  </button>
                </div>
              ) : null}
              <div className="aio-actions">
                <a className="btn ghost" href="/s/ref/" target="_blank" rel="noreferrer">
                  Open the head referee panel
                </a>
                <button type="button" className="btn" disabled={act.busy} onClick={() => void run('/api/review/return', { matchKey: key })}>
                  Send back to scorers
                </button>
                <button type="button" className="btn primary" disabled={act.busy || (review.view?.blockers.length ?? 1) > 0} onClick={() => void run('/api/review/commit', { matchKey: key })}>
                  Commit result
                </button>
              </div>
            </>
          ) : null}
        </>
      ) : reviewing && review && !review.ok ? (
        <ReplyLine reply={reviewReply as Reply} />
      ) : null}
      <ReplyLine reply={act.reply && !act.reply.ok ? act.reply : null} onRetry={act.retry} />
    </Section>
  );
}

/** A tablet's chip: here, not signed in, or when it was last seen, then what it holds and whether another tablet waits. */
export function presenceWord(s: ConsoleReply['stations'][number]): string {
  let text = `${s.label}: ${s.here ? 'here' : s.lastSeenMsAgo === null ? 'not signed in' : `last seen ${Math.round(s.lastSeenMsAgo / 1000)} s ago`}`;
  if (s.held && s.held > 0) text += `, ${s.held} ${s.held === 1 ? 'entry' : 'entries'} not sent`;
  if (s.queued && s.queued > 0) text += `, ${s.queued} waiting to send`;
  if (s.contested) text += ', another tablet is waiting';
  return text;
}

/** Each scorer tablet while a match is on the field. A station another tablet waits for offers Free; it never sits with Stop All. */
export function StationPresence({ stations, onFree }: { stations: ConsoleReply['stations']; onFree: (stationId: string) => void }) {
  if (stations.length === 0) return null;
  return (
    <div className="aio-presence" role="group" aria-label="Scorer tablets">
      {stations.map((s) => (
        <span key={s.stationId}>
          <span className={`chip ${s.here ? 'here' : 'missing'}`}>{presenceWord(s)}</span>
          {s.contested ? (
            <button type="button" className="btn small" onClick={() => onFree(s.stationId)}>
              {`Free ${s.label}`}
            </button>
          ) : null}
        </span>
      ))}
    </div>
  );
}
