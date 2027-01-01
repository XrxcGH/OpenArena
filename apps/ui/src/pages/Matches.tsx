import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  MATCH_STATE_LABELS,
  MATCH_STATE_TONE,
  RESULT_SEC,
  clockWords,
  isPlayoffLevel,
  funDone,
  isFunMatch,
  isPracticeMatch,
  matchName,
  matchShort,
  matchStateTone,
  matchStateWord,
  message,
  publicPlayoffs,
  says,
  resultWords,
  sidesPlayed,
  winningSide,
  type DeskCrewView,
  type EmergencyKind,
  type HeadRefereeView,
  type MatchRecord,
  type MatchResult,
  type OpenArenaState,
  type ScorerStationDefinition,
  type ScreenSeen,
  type StatusCardKind,
} from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { useDesk } from '../desk.js';
import { requestCorrection } from '../lib/correct.js';
import { stampOf, startOf, timeOf } from '../lib/time.js';
import { PageHeader } from '../shell/AdminGate.js';
import { useStopLabel } from '../shell/FieldKeys.js';
import { Icon } from '../shell/icons.js';
import { Callout, EmptyState } from '../shell/pageKit.js';
import './allinone/board.css';
import type { PageProps } from './index.js';
import { formatAgo } from './robotApi.js';
import { get, useAction, useNow, usePoll, type Reply } from './allinone/client.js';
import {
  breakdownRows,
  commitWords,
  committedLine,
  foulsLine,
  idleWords,
  consoleClock,
  lostWords,
  miniRail,
  openDialogs,
  projectorThen,
  refereeRows,
  reviewHeading,
  screenRows,
  shownOn,
  sideTeams,
  startWhy as consoleStartWhy,
  stationTeams,
  stationValues,
  tabletLine,
  winnerLine,
  type FieldNow,
  type ResultFacts,
  upcomingStart,
} from './allinone/console.js';
import { SEND_BACK_CREW, SEND_BACK_SCORERS, boardWaiting, crewBlocker, crewCanPost, headElsewhere, headRefereeLost, overAt, savedHere, sendBackText, sideOf, sinceClock, waitTablets, type SendBackChoice } from './allinone/board.js';
import { BoardFoot, CardPanel, countMarks, Go, HeadDecides, HeadRefereeLost, HeldPanel, LookedDialog, MissingList, ReplayDialog, ScoreBand, SendBackDialog, StoppedPanel, TakeOverDialog, Tiles, WaitingLine, type Tile } from './allinone/MatchBoard.js';
import { CommitDialog, LostDialog } from './allinone/CommitSheet.js';
import { EndEarlyButton } from './allinone/EndEarly.js';
import { OfficialButton, OfficialStatus, useOfficial } from './allinone/OfficialAccess.js';
import { Labeled, ReplyLine, Section, SideTeams, sideLabel } from './allinone/parts.js';
import { FunActions, FunCard, funToCancel } from './allinone/Fun.js';
import { PracticeActions, PracticeCard } from './allinone/Practice.js';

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
  /** The referee crew's part of the match; null or absent at an event without a crew. */
  crew?: DeskCrewView | null;
}

/** Why Start match is off, in sentences: tablets to sign in, tablets to wake up, and anything else that blocks. */
export const startWhy = consoleStartWhy;

/** The line that says how a stopped match was stopped. `stop` is the name of the stop button at this event, `timeZone` its time zone. */
export function stoppedLine(stopped: ConsoleReply['stopped'] | undefined, stop = 'Stop All', timeZone?: string): string {
  if (!stopped) return 'This match was stopped.';
  const time = stampOf(stopped.at, timeZone);
  if (stopped.cause === 'stopAll') {
    return stopped.officialOverride
      ? `Stopped by ${stop} at ${time}. ${stop} never waits for a code, so it is logged as an Official override.`
      : `Stopped by ${stop} at ${time}.`;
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
  view: (ResultFacts & {
    blockers: string[];
    missing: string[];
    /** Scorer stations with an entry that is not final, and not marked lost: commit waits for them too. */
    notFinal?: string[];
    differences: unknown[];
    counts?: { sentFinal: number; stations: number };
  }) | null;
  stations: Array<{ stationId: string; label?: string; side: string; lastSeenMsAgo: number | null }>;
  restoredAwaitingConfirm: boolean;
  nextUnplayed: string | null;
  /** The name of that match, such as Qualification 6. */
  nextUnplayedTitle?: string | null;
  crew?: HeadRefereeView | null;
}

/** Actions whose result the board itself shows. */
const BOARD_SAYS = new Set(['/api/match/load', '/api/match/unload', '/api/match/start', '/api/match/end', '/api/match/post', '/api/review/post', '/api/review/commit', '/api/review/announced', '/api/match/drivers-told']);

const ACTIVE = new Set(['loaded', 'running', 'scoring', 'underReview', 'committed', 'aborted']);

/** The next match waiting for a field, or for any field when none is given: scheduled or set for a replay, practice left out. */
function nextOnField(state: OpenArenaState, fieldId: string | null): MatchRecord | null {
  for (const k of state.matches.order) {
    const m = state.matches.byKey[k]!;
    if ((fieldId !== null && m.match.fieldId !== fieldId) || isPracticeMatch(m.match)) continue;
    if (m.state === 'scheduled' || m.state === 'replayPending') return m;
  }
  return null;
}

/** The match console: load, start, and end matches, watch the clock, and commit results. */
export function MatchesPage({ state }: PageProps) {
  const { go, desk } = useDesk();
  const official = useOfficial();
  const now = useNow();
  const [pack, setPack] = useState<SeasonPack | null>(null);
  const [packStations, setPackStations] = useState<ScorerStationDefinition[]>([]);
  const packId = state.event.settings?.seasonPackId ?? null;
  useEffect(() => {
    void get('/api/pack').then((r) => {
      setPack(r.ok ? ((r.pack as SeasonPack | null) ?? null) : null);
      setPackStations(r.ok && Array.isArray(r.stations) ? (r.stations as ScorerStationDefinition[]) : []);
    });
  }, [packId, state.event.rulesSeq]);

  const onField = Object.entries(state.matches.onField);
  const fields = state.event.settings?.fields ?? [];
  const allInOne = state.mode.fieldMode === 'allInOne';
  // Practice matches have their own card and console buttons; the tables list scheduled matches only.
  const scheduled = state.matches.order.filter((k) => !isPracticeMatch(state.matches.byKey[k]!.match));
  const anyOnField = Object.values(state.matches.onField).some(Boolean);
  const fieldIds = fields.length > 0 ? fields.map((f) => f.fieldId) : onField.map(([f]) => f);
  // No field: what a screen opened without one follows, the first match on a field (surfaces/shared/model.js matchOnField).
  const fieldNow = (fieldId: string | null): FieldNow => {
    const key = (fieldId === null ? Object.values(state.matches.onField).find(Boolean) : state.matches.onField[fieldId]) ?? null;
    const record = key ? (state.matches.byKey[key] ?? null) : null;
    const clock = consoleClock(pack, record, now);
    return {
      fieldId: fieldId ?? '',
      fieldLabel: fieldId === null ? '' : (fields.find((f) => f.fieldId === fieldId)?.label ?? `Field ${fieldId}`),
      record,
      clock: clock && record?.state === 'running' ? `${clock.word} ${clock.time}`.trim() : '',
      next: nextOnField(state, fieldId),
      shown: shownOn(state, fieldId, now, desk?.plannedBreak ?? null),
      idle: idleWords(publicPlayoffs(state), (state.rankings.standings?.rows.length ?? 0) > 0),
      allPlayed: publicPlayoffs(state)?.bracket?.champion != null && !nextOnField(state, null),
    };
  };
  const fieldsNow = fieldIds.map(fieldNow);
  // One field at a time fills the page; the tabs say what the others do.
  const [picked, setPicked] = useState('');
  const shown = fieldsNow.find((f) => f.fieldId === picked) ?? fieldsNow.find((f) => f.record) ?? fieldsNow[0];
  // A match on another field never takes the page away from the one that is here.
  if (shown?.record && shown.fieldId !== picked) setPicked(shown.fieldId);
  const card = state.alerts.statusCard?.kind ?? null;
  const emergency = state.alerts.emergency?.kind ?? null;
  const practiceCard = allInOne && state.event.settings ? (
    <>
      <PracticeCard state={state} />
      <FunCard state={state} />
    </>
  ) : null;

  return (
    <>
      {scheduled.length === 0 && !anyOnField ? <PageHeader title="Matches" sub="Run matches on each field. Screens follow what you do here." /> : <h1 className="sr-only">Matches</h1>}
      {!allInOne ? <Callout>{message('aio.notAllInOne').what}</Callout> : null}
      {state.ops.restoredAwaitingConfirm ? <RestoreConfirm /> : null}
      {scheduled.length === 0 && !anyOnField ? (
        <>
          {practiceCard}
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
        </>
      ) : (
        <>
          {fieldsNow.length > 1 ? (
            <div className="mb-fields" role="group" aria-label="Field">
              {fieldsNow.map((f) => (
                <button key={f.fieldId} type="button" aria-pressed={f === shown} data-state={f.record?.state} onClick={() => setPicked(f.fieldId)}>
                  {f.fieldLabel}
                  <small>{f.record ? `${matchShort(f.record.match)} ${matchStateWord(f.record)}` : 'No match'}</small>
                </button>
              ))}
            </div>
          ) : null}
          {shown ? (
            <FieldConsole
              key={shown.fieldId}
              label={shown.fieldLabel}
              fieldId={shown.fieldId}
              record={shown.record ? state.matches.byKey[shown.record.match.matchKey] : undefined}
              pack={pack}
              packStations={packStations}
              state={state}
              now={now}
              onAir={screenRows([{ ...desk?.screens?.find((s) => s.kind === 'display' && s.field === shown.fieldId), name: undefined, kind: 'display', station: null, field: shown.fieldId, address: '', since: '' }], fieldsNow, card, fieldNow(null), emergency)[0]?.shows ?? ''}
            >
              <ProjectorCard field={shown} resultSec={state.event.settings?.resultSec} untilNext={state.event.settings?.resultUntilNext} />
              <ScreensCard screens={desk?.screens ?? []} fields={fieldsNow} any={fieldNow(null)} card={card} emergency={emergency} />
              <UpNextCard field={shown} timeZone={state.event.settings?.timeZone} state={state} now={now} />
            </FieldConsole>
          ) : null}
          {official.has ? <OfficialStatus timeZone={state.event.settings?.timeZone} /> : null}
          {practiceCard}
          {scheduled.length > 0 ? (
            <Section title="Scheduled matches">
              <div className="table-box">
                <table className="table aio">
                  <thead>
                    <tr>
                      <th>Match</th>
                      <th>Field</th>
                      <th>Alliances</th>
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
                          <td>{fields.find((f) => f.fieldId === m.match.fieldId)?.label ?? `Field ${m.match.fieldId}`}</td>
                          <td>
                            {sidesPlayed(m.match.sides, r).map((s) => (
                              <SideTeams key={s.id} id={s.id} teams={sideTeams(s)} />
                            ))}
                          </td>
                          <td>
                            <span className={`badge ${matchStateTone(m)}`}>{matchStateWord(m)}</span>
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
          Confirm the next match is {review?.nextUnplayedTitle ?? 'the first unplayed match'}
        </button>
      </div>
      <ReplyLine reply={confirm.reply} />
    </Callout>
  );
}

/** The badge in the field card's head: the match state in words, with an icon from the desk's set. */
function StateBadge({ record, heading, practice }: { record: MatchRecord | undefined; heading: string; practice: boolean }) {
  if (!record) return null;
  const s = record.state;
  if (s === 'running')
    return (
      <span className="badge ok">
        <span className="dot ok" aria-hidden="true" /> Running
      </span>
    );
  if ((s === 'scoring' || s === 'underReview') && heading) {
    const ready = heading.startsWith('Ready');
    return (
      <span className={`badge ${ready ? 'ok' : 'warn'}`}>
        {ready ? <Icon name="check" size={14} /> : null}
        {heading}
      </span>
    );
  }
  if (s === 'committed')
    return (
      <span className="badge ok">
        <Icon name="check" size={14} /> {practice ? 'Final score' : 'Committed, not posted'}
      </span>
    );
  if (s === 'aborted')
    return (
      <span className="badge err">
        <Icon name="x" size={14} /> Stopped
      </span>
    );
  return <span className={`badge ${MATCH_STATE_TONE[s]}`}>{MATCH_STATE_LABELS[s]}</span>;
}

/** A side's score tile: the alliance bar, the side word (and Leading or Winner), and the score or the teams. */
function ScoreTile({ id, word, score, teams }: { id: string; word: string; score: number | null; teams: string[] }) {
  return (
    <div className="mc-tile" data-side={id}>
      <span className="mc-tile-word">{word}</span>
      {score !== null ? <span className="mc-tile-score">{score}</span> : <span className="mc-tile-teams">{teams.length > 0 ? teams.join(' ') : 'No teams'}</span>}
    </div>
  );
}

/** The mini rail under the clock. Decoration: the clock and the period word say the same in text. */
function MiniRail({ pack, record, now }: { pack: SeasonPack | null; record: MatchRecord; now: number }) {
  const rail = miniRail(pack, record, now);
  if (rail.segments.length === 0) return null;
  return (
    <div className="mc-rail" data-done={rail.done ? '' : undefined} aria-hidden="true">
      {rail.segments.map((seg, i) => (
        <div key={seg.id} className="mc-seg" style={{ flex: `${seg.flex} 1 0` }} data-gap={seg.gap ? '' : undefined} data-now={i === rail.current ? '' : undefined}>
          <span className="mc-seg-l">
            {seg.label}
            {seg.state === 'done' && seg.label ? <Icon name="check" size={12} /> : null}
          </span>
          <div className="mc-seg-t">
            <div className="mc-seg-f" style={{ width: `${seg.fill * 100}%` }} />
            {i === rail.current ? <i className="mc-head" style={{ left: `${seg.fill * 100}%` }} /> : null}
          </div>
        </div>
      ))}
    </div>
  );
}

function FieldConsole({
  label,
  fieldId,
  record,
  pack,
  packStations,
  state,
  now,
  onAir,
  children,
}: {
  label: string;
  fieldId: string;
  record: MatchRecord | undefined;
  pack: SeasonPack | null;
  packStations: ScorerStationDefinition[];
  state: PageProps['state'];
  now: number;
  /** What the audience display for this field shows now. */
  onAir: string;
  children: ReactNode;
}) {
  const act = useAction();
  const { toast, go } = useDesk();
  const official = useOfficial();
  const startWhyId = useId();
  const [choice, setChoice] = useState('');
  /** The one station the Mark lost dialog is about. */
  const [losing, setLosing] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [sendingBack, setSendingBack] = useState(false);
  const [replaying, setReplaying] = useState(false);
  const [takingOver, setTakingOver] = useState(false);
  /** What to do once the desk said that it looked at the fouls. */
  const [looking, setLooking] = useState<'post' | 'postAndLoad' | null>(null);
  const key = record?.match.matchKey ?? null;
  const name = record ? matchName(record.match) : '';
  const practice = record ? isPracticeMatch(record.match) : false;
  const fun = record ? isFunMatch(record.match) : false;
  const cancelFun = funToCancel(state, fieldId);
  const stopLabel = useStopLabel(state);
  // A practice record takes its buttons from PracticeActions; the scheduled-match buttons see no record.
  const std = practice ? undefined : record;
  const reviewing = record && (record.state === 'running' || record.state === 'scoring' || record.state === 'underReview' || record.state === 'committed');
  const reviewReply = usePoll(reviewing && key ? `/api/review?match=${encodeURIComponent(key)}` : null, 1000);
  const review = reviewReply as unknown as ReviewReply | null;
  const consoleReply = usePoll(std && key ? `/api/match/console?match=${encodeURIComponent(key)}` : null, 1000);
  const view = consoleReply?.ok ? (consoleReply as unknown as ConsoleReply) : null;
  // EQ15: at a team-hosted practice the desk decides what happens to a stopped match, so no Official sign-in is asked.
  const deskDecides = view ? view.deskDecides : state.event.settings?.hostKind === 'teamHostedPractice';
  const needsOfficial = !official.has && !deskDecides;
  const next = state.matches.order.find((k) => {
    const m = state.matches.byKey[k]!;
    return m.match.fieldId === fieldId && (m.state === 'scheduled' || m.state === 'replayPending');
  });
  const loadable = state.matches.order.filter((k) => state.matches.byKey[k]!.match.fieldId === fieldId && ['scheduled', 'replayPending'].includes(state.matches.byKey[k]!.state));
  // A match set for a replay stays on the field until another loads, so the picker offers it first.
  const loadKey = (choice && loadable.includes(choice) ? choice : '') || (record?.state === 'replayPending' && key ? key : next) || '';
  const showPicker = !record || (cancelFun !== null && loadable.length > 0) || ['posted', 'scheduled', 'replayPending'].includes(record.state);

  const clock = consoleClock(pack, record, now);
  const totals = review?.view?.totals ?? null;
  const committed = key ? state.scoring.results[key] : undefined;
  // Stations that hold the commit: no entry yet, or an entry not sent final. Either can be marked lost.
  const missing = [...(review?.view?.missing ?? []), ...(review?.view?.notFinal ?? [])];
  const missingTablets = std?.state === 'loaded' ? (view?.start?.missing ?? []) : [];
  // A match stopped before it started has nothing to score.
  const canScore = std?.startedAt ? 'score what was played, ' : '';
  const emergency = Boolean(state.alerts.emergency);
  const why = std?.state === 'loaded' ? [...(emergency ? [says('emergency.blocksStart')] : []), ...startWhy(view?.start, view?.stations ?? [])] : [];
  const waiting = record?.state === 'scoring' || record?.state === 'underReview';
  const heading = record?.endedAt
    ? 'Ended without a score'
    : waiting && review?.ok && review.view
      ? reviewHeading({
          sentFinal: review.view.sentFinal ?? [],
          stations: review.view.counts?.stations ?? review.stations.filter((s) => s.stationId !== 'headReferee').length,
          lost: Object.keys(review.view.lost ?? state.scoring.lost[key!] ?? {}),
          blockers: review.view.blockers,
          ...(view?.crew ? { crew: view.crew.submit.state } : {}),
        })
      : '';

  // An old refusal goes once the match moves on.
  const clear = act.clear;
  useEffect(() => {
    clear();
  }, [key, record?.state, clear]);
  // A dialog never carries to another match, or past the step it belongs to.
  const step = waiting ? 'review' : record?.state;
  useEffect(() => {
    setLosing(null);
    setCommitting(false);
    setSendingBack(false);
    setReplaying(false);
    setTakingOver(false);
    setLooking(null);
  }, [key, step]);
  // One that closed by itself is let go, so it never opens again without a press.
  const inReview = Boolean(waiting && !practice && review?.ok && review.view && !committed);
  const open = openDialogs({ losing, committing }, { inReview, missing });
  useEffect(() => {
    if (losing !== open.losing) setLosing(open.losing);
    if (committing !== open.committing) setCommitting(open.committing);
  }, [losing, committing, open.losing, open.committing]);
  const closeDialogs = useCallback(() => {
    setLosing(null);
    setCommitting(false);
    setSendingBack(false);
    setReplaying(false);
    setTakingOver(false);
    setLooking(null);
    clear();
  }, [clear]);

  /** Runs an action. A success goes to a toast with the core's sentence; a refusal stays under the console. */
  const run = async (path: string, body: Record<string, unknown>) => {
    const r = await act.run(path, body);
    if (r.ok) {
      // The board shows each step of the match itself, and a toast would stand over the next press.
      if (!BOARD_SAYS.has(path)) toast(typeof r.says === 'string' ? r.says : 'Saved.', 'ok');
      const backup = r.backup as { ok?: boolean; reason?: string | null } | null | undefined;
      if (backup && backup.ok === false) toast(`Committed, but the backup failed: ${backup.reason ?? 'no reason given'}`, 'warn');
      act.clear();
    }
    return r;
  };

  const stationName = (id: string) => review?.stations.find((s) => s.stationId === id)?.label ?? id;

  const markLost = async (stationId: string, reason: string) => {
    const r = await run('/api/review/lost', { matchKey: key, stationId, reason });
    if (r.ok) setLosing(null);
  };

  // Scores: the committed result, else the live totals while the match runs or waits for review.
  const scores: Record<string, number> | null = committed ? Object.fromEntries(committed.sides.map((s) => [s.id, s.score])) : reviewing && totals ? totals : null;
  const leader = (() => {
    if (!scores) return null;
    const list = Object.entries(scores);
    if (list.length < 2) return null;
    const top = Math.max(...list.map(([, v]) => v));
    const leaders = list.filter(([, v]) => v === top);
    return leaders.length === 1 ? leaders[0]![0] : null;
  })();
  const winner = committed ? winningSide(committed) : null;
  const tileWord = (id: string) => {
    if (committed) return id === winner ? `${sideLabel(id)} · winner` : sideLabel(id);
    if (record?.state === 'running' && id === leader) return `${sideLabel(id)} · leading`;
    return sideLabel(id);
  };
  const rows = committed && pack && !practice ? breakdownRows(pack, committed, record?.match.level) : null;
  const stations = view?.stations ?? [];
  const showStations = Boolean(std && ['loaded', 'running', 'scoring', 'underReview'].includes(std.state) && stations.length > 0);
  const entries = key ? (state.scoring.entries[key] ?? {}) : {};
  const lostHere = key ? (state.scoring.lost[key] ?? {}) : {};
  const sentFinal = new Set(review?.view?.sentFinal ?? []);
  const committedAt = committed?.committedAt ? stampOf(committed.committedAt, state.event.settings?.timeZone) : '';

  // ---- The board: what is done, who everyone waits for, and the next press.
  const tz = state.event.settings?.timeZone;
  const crew = view?.crew ?? null;
  // The core takes these from the head referee only. At a team-hosted practice the desk still decides a stopped match.
  const elsewhere = headElsewhere(crew);
  // The PIN was typed here, so no Official sign-in is asked as well.
  const pinHead = crew?.head.mode === 'tablet' && crew.head.holder === 'you';
  const takeOver = async (pin: string) => {
    const r = await run('/api/head-referee/claim', { fieldId, pin, takeOver: true });
    if (r.ok) setTakingOver(false);
  };
  const short = record ? matchShort(record.match) : '';
  const nextRecord = next && next !== key ? state.matches.byKey[next]! : null;
  const nextShort = nextRecord ? matchShort(nextRecord.match) : null;
  const playoff = record ? isPlayoffLevel(record.match.level) : false;
  const held = state.hold ?? null;
  const stoppedAt = record?.stopped?.at ?? view?.stopped?.at ?? null;
  // The moments this page first saw the match over and ready to post, for the color of the line only.
  const seen = useRef<{ run: string; over: number | null; post: number | null }>({ run: '', over: null, post: null });
  const runId = `${key}|${record?.startedAt}`;
  if (seen.current.run !== runId) seen.current = { run: runId, over: null, post: null };
  const canPost = crew ? crewCanPost(crew) : Boolean(std?.state === 'committed' && committed);
  if (waiting && seen.current.over === null) seen.current.over = now;
  seen.current.post = canPost ? (seen.current.post ?? now) : null;
  const tablets = waitTablets(stations, [...sentFinal, ...stations.filter((s) => entries[s.stationId]?.final).map((s) => s.stationId)], Object.keys({ ...lostHere, ...review?.view?.lost }));
  const wait = boardWaiting({
    programId: state.event.settings?.programId ?? '',
    record: std,
    short,
    next: loadKey ? matchShort(state.matches.byKey[loadKey]!.match) : null,
    tablets,
    why,
    hold: held,
    emergencyAt: state.alerts.emergency?.raisedAt || null,
    stoppedAt,
    over: overAt(pack, std, seen.current.over),
    postable: seen.current.post,
    crew,
    now,
  });

  /** Post is one press. With a next match it may load it too: the load comes after a good post, and its refusal stays on the page. */
  const postScore = async (andLoad: boolean, allSeen = false) => {
    const r = crew ? await run('/api/review/post', { matchKey: key, fingerprint: crew.submit.fingerprint, ...(allSeen ? { allSeen: true } : {}) }) : await run('/api/match/post', { matchKey: key });
    if (!r.ok) return;
    setLooking(null);
    if (andLoad && nextRecord) await run('/api/match/load', { matchKey: nextRecord.match.matchKey, fieldId });
  };
  const askPost = (andLoad: boolean) => (crew?.head.mode === 'desk' ? setLooking(andLoad ? 'postAndLoad' : 'post') : void postScore(andLoad));
  const sendBack = async (choice: SendBackChoice, text: string) => {
    const r = crew
      ? await run('/api/review/send-back', { matchKey: key, fingerprint: crew.submit.fingerprint, reason: choice.id, ...(choice.id === 'other' ? { text: text.trim() } : {}) })
      : await run('/api/review/return', { matchKey: key, reason: sendBackText(choice, text) });
    if (r.ok) setSendingBack(false);
  };

  // With no match on the field the band shows the one that comes next.
  const onBand = std ?? (loadKey ? state.matches.byKey[loadKey] : undefined);
  const startAt = onBand ? (upcomingStart(state, now, fieldId, onBand.match.matchKey)?.atMs ?? Date.parse(onBand.match.scheduledStart)) : Number.NaN;
  const startTime = Number.isFinite(startAt) ? timeOf(new Date(startAt), tz).replace(/\s?[AP]M$/i, '') : '';
  const stoppedClock = record?.state === 'aborted' && record.startedAt && stoppedAt ? consoleClock(pack, { state: 'running', startedAt: record.startedAt }, Date.parse(stoppedAt)) : null;
  const plate = ((): [string, string] => {
    // No match on the field and none to come: nothing is ready.
    if (!onBand) return ['-:--', ''];
    if (std?.state === 'running' && clock) return [clock.time, clock.word];
    if (std?.state === 'aborted') return [crew?.match.stopped?.clock ?? stoppedClock?.time ?? '0:00', 'Stopped'];
    if (std?.state === 'scoring' || std?.state === 'underReview') return ['0:00', 'Match over'];
    if (std?.state === 'committed') return ['0:00', 'Final'];
    return [startTime || (clock?.time ?? '0:00'), startTime ? 'Start' : 'Ready'];
  })();
  const showScores = Boolean(std && scores && !['loaded', 'scheduled', 'replayPending'].includes(std.state));
  const alliances = onBand && isPlayoffLevel(onBand.match.level) ? publicPlayoffs(state)?.byMatch[onBand.match.matchKey] : undefined;
  const redZero = (id: string) => crew?.match.sides.find((s) => s.id === id)?.played;
  const band = onBand
    ? sidesPlayed(onBand.match.sides, std ? committed : undefined).map((s) => ({
        id: s.id,
        label: alliances?.[s.id as 'red' | 'blue'] !== undefined ? `Alliance ${alliances[s.id as 'red' | 'blue']}` : sideLabel(s.id),
        teams: sideTeams(s),
        score: showScores ? (redZero(s.id) !== undefined ? 0 : (scores?.[s.id] ?? 0)) : null,
        ...(showScores && redZero(s.id) !== undefined ? { played: redZero(s.id) } : {}),
      }))
    : [];

  const here = crew ? crew.tablets : { here: stations.filter((s) => s.here).length, of: stations.length };
  const tabletTile: Tile = { label: 'Tablets', value: here.of > 0 ? `${here.here} of ${here.of}` : 'None needed', ok: here.here >= here.of };
  const counted = tablets.filter((t) => t.done).length;
  const countTile: Tile = { label: 'Counting', value: tablets.length > 0 ? `${counted} of ${tablets.length}` : 'Done', ok: counted >= tablets.length, marks: countMarks(tablets, (id) => sideOf(stations, id)) };
  const people = crew ? (review?.crew?.people ?? []) : [];
  const answered = people.filter((p) => p.vote === 'ready' || p.vote === 'talked' || p.vote === 'without').length;
  const refTile: Tile = !crew
    ? { label: 'Fouls', value: review?.view?.foulsChecked ? 'Checked' : 'Not checked', ok: Boolean(review?.view?.foulsChecked) }
    : people.length > 0
      ? { label: 'Referees', value: `${answered} of ${people.length}`, ok: answered >= people.length }
      : { label: 'Head referee', value: crew.submit.state === 'submitted' ? 'Sent' : crew.submit.state === 'changed' ? 'Changed' : crew.submit.state === 'sentBack' ? 'Sent back' : 'Reviews', ok: crew.submit.state === 'submitted' };
  // In playoffs the next match may not be known before this result.
  const noNext = playoff ? 'Not known yet' : 'Last match';
  const lastPosted = Object.values(state.matches.byKey)
    .filter((m) => m.state === 'posted' && m.match.fieldId === fieldId && !isPracticeMatch(m.match))
    .sort((a, b) => (b.postedSeq ?? 0) - (a.postedSeq ?? 0))[0];
  const postedTile: Tile[] = lastPosted ? [{ label: matchShort(lastPosted.match), value: 'Posted', ok: true }] : [];
  // A full disk can cut a post short after the match left the field. The same press writes the rest.
  const cutKey = !record && lastPosted && state.crew?.setup ? lastPosted.match.matchKey : null;
  const cutReply = usePoll(cutKey ? `/api/match/console?match=${encodeURIComponent(cutKey)}` : null, 3000);
  const cut = cutKey && cutReply?.ok ? ((cutReply as unknown as ConsoleReply).crew ?? null) : null;
  // Also with robot control on: OpenArena drives one robot at most, and the drivers stop the others.
  const notTold = std?.state === 'aborted' && std.startedAt !== null && record?.stopped && !record.stopped.driversTold;
  const beforePost = waiting && review?.ok ? (review.view?.blockers ?? []).map((b) => (crew ? crewBlocker(b) : b)) : [];

  const body = ((): ReactNode => {
    if (std?.state === 'aborted')
      return (
        <StoppedPanel
          stopped={crew?.match.stopped ?? (record?.stopped ? { by: record.stopped.role === 'headReferee' ? 'HEAD REFEREE' : record.stopped.role.toUpperCase(), device: record.stopped.device, clock: stoppedClock?.time ?? null } : null)}
          line={record?.stopped || crew ? (stoppedAt ? stampOf(stoppedAt, tz) : '') : stoppedLine(view?.stopped, stopLabel, tz)}
          note={
            elsewhere && !deskDecides
              ? `The head referee decides on the tablet: play it again${canScore ? ', or score what was played' : ''}.`
              : deskDecides
              ? `The desk decides what happens next: set it for a replay, ${canScore}or unload it.`
              : `Decide what happens next: set it for a replay, ${canScore}or unload it.${needsOfficial && !pinHead ? ' Each asks for an Official sign-in on this computer, with the admin code.' : ''}`
          }
        >
          {elsewhere && !deskDecides ? (
            <HeadDecides busy={act.busy} onTakeOver={() => setTakingOver(true)} />
          ) : (
            <>
              <OfficialButton label="Set for replay" verb="set for replay" needsOfficial={needsOfficial && !pinHead} busy={act.busy} onRun={() => (crew ? setReplaying(true) : run('/api/match/replay', { matchKey: key }))} />
              {std.startedAt !== null ? <OfficialButton label="Score what was played" verb="score what was played" className="btn primary" needsOfficial={needsOfficial && !pinHead} busy={act.busy} onRun={() => run('/api/match/resume', { matchKey: key })} /> : null}
              <OfficialButton label="Unload" verb="unload" title="Back to the schedule. Load it again later." needsOfficial={needsOfficial && !pinHead} busy={act.busy} onRun={() => run('/api/match/unload', { matchKey: key })} />
            </>
          )}
        </StoppedPanel>
      );
    if (std?.state === 'running') return <Tiles tiles={[tabletTile, ...(crew ? [{ label: 'Fouls', value: String(crew.fouls) }] : []), { label: 'Next', value: nextShort ?? noNext }]} />;
    if (held) return <HeldPanel hold={held} now={now} />;
    if (std?.state === 'loaded')
      return why.length > 0 ? <MissingList id={startWhyId} title="Missing before the start" items={why} /> : <Tiles tiles={[...postedTile, { label: short, value: 'Loaded', ok: true }, tabletTile]} />;
    if (std && (waiting || std.state === 'committed')) {
      if (crew && headRefereeLost(crew, std.state)) return <HeadRefereeLost saved={savedHere(crew)} missingFor={crew.head.lastSeenMsAgo === null ? null : sinceClock(new Date(now - crew.head.lastSeenMsAgo).toISOString(), now)} onAnother={() => go('crew')} onDesk={() => go('crew')} />;
      if (crew && crew.announce.needed && !crew.announce.done && crew.submit.state === 'submitted')
        return <CardPanel crew={crew} busy={act.busy} onRead={() => void run('/api/review/announced', { matchKey: key, fingerprint: crew.submit.fingerprint })} />;
      const result: Tile = committed ? { label: 'Result', value: winnerLine(committed, sideLabel), ok: true } : tabletTile;
      return (
        <>
          <Tiles tiles={committed && !crew ? [countTile, result] : [countTile, refTile, result]} />
          <MissingList title="Missing before the post" items={beforePost.length > 0 ? beforePost : crew?.waitingFor && wait?.code === 'notReady' ? [crew.waitingFor] : []} />
        </>
      );
    }
    return <Tiles tiles={[...postedTile, loadKey ? { label: 'Next', value: matchShort(state.matches.byKey[loadKey]!.match) } : { label: 'Next', value: 'No match waits' }]} />;
  })();

  const postAndLoad = Boolean(nextShort && !playoff && !held);
  const untilNext = state.event.settings?.resultUntilNext === true;
  const stays = untilNext ? 'Result stays until next match' : `Result stays ${clockWords(state.event.settings?.resultSec ?? RESULT_SEC)}`;
  const resultStays = nextShort && !playoff ? { title: stays, sub: untilNext ? undefined : `Then the screen is free until ${nextShort}` } : playoff ? { title: 'Two presses', sub: 'It sets who plays next' } : { title: stays, sub: undefined };
  const postButtons = (locked: boolean, why?: string) => (
    <>
      {playoff && nextShort ? (
        <Go locked busy={false} why={`Post ${short} first. It sets who plays next.`} onClick={() => {}}>{`Load ${nextShort}`}</Go>
      ) : null}
      {postAndLoad && !locked ? (
        <Go plain busy={act.busy} onClick={() => askPost(false)}>
          Post
        </Go>
      ) : null}
      <Go locked={locked} why={why} busy={act.busy} onClick={() => askPost(postAndLoad)}>
        {postAndLoad ? `Post and load ${nextShort}` : `Post ${short}`}
      </Go>
    </>
  );
  const backButton = (
    <button type="button" className="btn mb-go" disabled={act.busy} aria-haspopup="dialog" onClick={() => setSendingBack(true)}>
      <Icon name="undo" size={20} /> Send back
    </button>
  );
  const foot = ((): ReactNode => {
    if (notTold)
      return (
        <BoardFoot alarm title="Robots are not stopped" sub={`${short} is stopped. Tell the drivers to stop their robots`}>
          <Go plain busy={act.busy} onClick={() => void run('/api/match/drivers-told', { matchKey: key })}>
            Drivers told
          </Go>
        </BoardFoot>
      );
    if (std?.state === 'aborted') return <BoardFoot title={record?.stopped?.driversTold ? 'The drivers were told' : 'Score it or play it again'} />;
    if (std?.state === 'running')
      return (
        <BoardFoot title={`${short} is running`} sub={nextShort ? `${nextShort} is next` : undefined}>
          <EndEarlyButton name={name} busy={act.busy} className="btn mb-go" onEnd={() => run('/api/match/end', { matchKey: key })} />
        </BoardFoot>
      );
    if (std?.state === 'loaded')
      return (
        <BoardFoot title={held ? 'Teams keep their rest' : why.length > 0 ? `${why.length} ${why.length === 1 ? 'thing is' : 'things are'} missing` : lastPosted ? `${matchShort(lastPosted.match)} is posted, ${short} is loaded` : `${short} is loaded`}>
          <Go plain busy={act.busy} onClick={() => void run('/api/match/unload', { matchKey: key })}>
            <Icon name="undo" size={20} /> {`Unload ${short}`}
          </Go>
          <Go locked={why.length > 0 || Boolean(held)} why={why[0] ?? 'The event is held.'} busy={act.busy} onClick={() => void run('/api/match/start', { matchKey: key, stops: state.stops })}>{`Start ${short}`}</Go>
        </BoardFoot>
      );
    if (crew && std && (waiting || std.state === 'committed')) {
      const sent = crew.submit.state === 'submitted';
      const lead = canPost ? resultStays : { title: crew.submit.state === 'changed' ? 'Changed. The head referee sends it again' : nextShort ? `${nextShort} loads after the post` : 'Not sent yet', sub: undefined };
      return (
        <BoardFoot left={sent && crew.head.mode === 'tablet' ? backButton : undefined} {...lead}>
          {!elsewhere && !canPost ? (
            <a className="btn mb-go" href="/s/ref/" target="_blank" rel="noreferrer">
              Open the review
            </a>
          ) : null}
          {postButtons(!canPost, crew.waitingFor ?? undefined)}
        </BoardFoot>
      );
    }
    if (std?.state === 'committed' && committed)
      return (
        <BoardFoot
          left={
            <button type="button" className="btn mb-go" title="Opens the correction of this match on Results and rankings, for a signed-in Official." onClick={() => (requestCorrection(key!), go('results'))}>
              Correct score
            </button>
          }
          title={resultStays.title}
          sub={resultStays.sub}
        >
          {postButtons(false)}
        </BoardFoot>
      );
    if (std && waiting)
      return (
        <BoardFoot left={backButton} title={nextShort ? `${nextShort} is next` : playoff ? 'The next match is not known yet' : 'Last match'}>
          <Go locked={(review?.view?.blockers.length ?? 1) > 0} why={review?.view?.blockers[0] ?? 'Waiting for the counts.'} busy={act.busy || !inReview} onClick={() => setCommitting(true)}>
            Commit score…
          </Go>
        </BoardFoot>
      );
    if (std?.state === 'committed') return <BoardFoot title="The commit is not complete" sub="See the details below" />;
    return (
      <BoardFoot title={lastPosted ? `${matchShort(lastPosted.match)} is posted` : loadKey ? `${matchShort(state.matches.byKey[loadKey]!.match)} is next` : 'No match is waiting'}>
        {cut?.canPost && lastPosted ? <Go busy={act.busy} onClick={() => void run('/api/review/post', { matchKey: cutKey, fingerprint: cut.submit.fingerprint })}>{`Finish the post of ${matchShort(lastPosted.match)}`}</Go> : null}
        {loadKey ? <Go locked={Boolean(held)} why="The event is held." busy={act.busy} onClick={() => void run('/api/match/load', { matchKey: loadKey, fieldId })}>{`Load ${matchShort(state.matches.byKey[loadKey]!.match)}`}</Go> : null}
      </BoardFoot>
    );
  })();
  const dialogOpen = Boolean(open.losing || open.committing || sendingBack || replaying || takingOver || looking);
  const noLink = wait?.code === 'noLink' && waiting ? missing.find((id) => stations.some((s) => s.stationId === id && !s.here)) : undefined;
  const waitingLine = held || std?.state === 'aborted' ? null : (
    <WaitingLine wait={wait} now={now}>
      {noLink && !elsewhere ? (
        <button type="button" className="btn" disabled={act.busy} aria-haspopup="dialog" onClick={() => setLosing(noLink)}>
          Go on without it…
        </button>
      ) : wait?.code === 'noLink' || wait?.code === 'tablets' ? (
        <button type="button" className="btn" onClick={() => go(crew ? 'crew' : 'join')}>
          Use another tablet
        </button>
      ) : null}
    </WaitingLine>
  );

  return (
    <>
      {practice ? null : (
        <section className="mb" aria-label={`${label}${record ? `, ${name}` : ''}`}>
          <ScoreBand sides={band} clock={plate[0]} word={plate[1]} />
          <div className="mb-body">
            {/* Under the score, where the footer never covers it. */}
            {std?.state === 'aborted' ? <WaitingLine wait={wait} now={now} /> : waiting ? waitingLine : null}
            {body}
            <ReplyLine reply={act.reply && !act.reply.ok && !dialogOpen ? act.reply : null} onRetry={act.retry} />
            {waiting ? null : waitingLine}
          </div>
          <div className="mb-bar">
            <button type="button" className="btn" title="Shows the projector and every screen below." onClick={() => document.getElementById(`onair-${fieldId}`)?.scrollIntoView({ behavior: 'smooth' })}>
              <Icon name="displays" size={16} /> On now <b>{onAir}</b>
            </button>
            <span className="spacer" />
            {state.alerts.statusCard ? (
              <button type="button" className="btn" disabled={act.busy} title="Takes the status card down." onClick={() => void run('/api/status-card', { kind: 'cleared' })}>
                Back to normal
              </button>
            ) : null}
          </div>
          {foot}
        </section>
      )}
      {sendingBack && std && (waiting || crew) ? (
        <SendBackDialog short={short} to={crew ? 'To the head referee' : 'To the scorers. Every scorer tablet shows why.'} choices={crew ? SEND_BACK_CREW : SEND_BACK_SCORERS} busy={act.busy} reply={act.reply} onClose={closeDialogs} onSend={(c, text) => void sendBack(c, text)} />
      ) : null}
      {replaying && crew && std?.state === 'aborted' ? (
        <ReplayDialog short={short} cards={crew.cards} busy={act.busy} reply={act.reply} onClose={closeDialogs} onReplay={(b) => void run('/api/match/replay', { matchKey: key, ...b })} />
      ) : null}
      {takingOver && elsewhere ? <TakeOverDialog busy={act.busy} reply={act.reply} onClose={closeDialogs} onTakeOver={(pin) => void takeOver(pin)} /> : null}
      {looking && crew ? <LookedDialog short={short} crew={crew} busy={act.busy} reply={act.reply} onClose={closeDialogs} onPost={() => void postScore(looking === 'postAndLoad', true)} /> : null}
      <div className="mc-cols" id={`onair-${fieldId}`}>
        {std?.state === 'aborted' ? null : (
    <section className="card mc-card">
      <div className="card-head">
        <h2 className="card-title truncate">{`${label} · ${record ? name : 'No match loaded'}`}</h2>
        <span className="spacer" />
        {practice ? <span className="badge info">{fun ? 'Fun match' : 'Practice'}</span> : null}
        <StateBadge record={record} heading={heading} practice={practice} />
      </div>
      <div className="card-body mc-body">
        {record && practice ? (
          <div className="mc-top">
            <div>
              {committed ? (
                <>
                  <div className="mc-phase">Final</div>
                  <div className="mc-winner">{winnerLine(committed, sideLabel)}</div>
                  {committedAt && !practice ? <div className="mc-sub">{committedLine(key ? state.scoring.committedBy?.[key] : undefined, committed.supersedes !== undefined, committedAt)}</div> : null}
                </>
              ) : waiting ? (
                <>
                  <div className="mc-phase">Match over</div>
                  <div className="mc-winner">{heading || 'Waiting for the head referee'}</div>
                  {record.endedAt ? <div className="mc-sub">The screens say thank you.</div> : fun ? <div className="mc-sub">The screens show no result until you choose one below.</div> : totals ? <div className="mc-sub">{`${leader ? `${sideLabel(leader)} leads` : 'Tied'}, unofficial. The final score shows when ${crew ? 'the desk posts' : 'the head referee commits'} it.`}</div> : null}
                </>
              ) : record.state === 'aborted' ? (
                <>
                  <div className="mc-phase">Stopped</div>
                  <div className="mc-sub">{std ? stoppedLine(view?.stopped, stopLabel, state.event.settings?.timeZone) : fun ? 'This fun match was stopped.' : 'This practice match was stopped.'}</div>
                </>
              ) : clock ? (
                <>
                  <div className="mc-phase">{clock.word}</div>
                  <div className="mc-clock">{clock.time}</div>
                </>
              ) : (
                <div className="mc-phase">{MATCH_STATE_LABELS[record.state]}</div>
              )}
            </div>
            <div />
            {sidesPlayed(record.match.sides, committed).map((s) => (
              <ScoreTile key={s.id} id={s.id} word={tileWord(s.id)} score={scores ? (scores[s.id] ?? 0) : null} teams={sideTeams(s)} />
            ))}
          </div>
        ) : null}
        {record && (record.state === 'running' || waiting) ? <MiniRail pack={pack} record={record} now={now} /> : null}
        {record?.state === 'running' && !practice ? <p className="mc-sub">{`Live score from the scorer tablets. Unofficial until ${crew ? 'the desk posts' : 'the head referee commits'} it.`}</p> : null}

        {showStations ? (
          <div className="table-box">
            <table className="table aio mc-stations">
              <thead>
                <tr>
                  <th>Station</th>
                  <th>Team</th>
                  <th>Tablet</th>
                  <th>Filled in</th>
                  <th>Count</th>
                </tr>
              </thead>
              <tbody>
                {stations.map((s) => {
                  const def = packStations.find((d) => d.stationId === s.stationId) ?? { stationId: s.stationId, side: s.side, fields: [] };
                  const entry = entries[s.stationId];
                  const line = tabletLine(s);
                  const vals = pack && record ? stationValues(pack, def, record.match.sides, entry) : null;
                  const side = s.side === 'red' || s.side === 'blue' ? ` ${s.side}` : '';
                  return (
                    <tr key={s.stationId}>
                      <td>
                        <span className={`chip mc-bar${side}`}>{s.label}</span>
                      </td>
                      <td className="mono">{record ? stationTeams(def, record.match.sides) : ''}</td>
                      <td>
                        <span className={`mc-tablet ${line.tone}`}>
                          <Icon name={line.tone === 'ok' ? 'check' : line.tone === 'warn' ? 'alert' : 'x'} size={14} />
                          {line.text}
                        </span>
                        {s.contested ? (
                          <>
                            {' '}
                            <button type="button" className="btn small" onClick={() => void run('/api/score/release', { stationId: s.stationId })}>
                              {`Free ${s.label}`}
                            </button>
                          </>
                        ) : null}
                      </td>
                      <td>{record?.state === 'loaded' ? 'Not started' : vals ? <span className={`mc-vals${line.tone === 'ok' ? '' : ' lo'}`}>{`${vals.entered} of ${vals.total}`}</span> : ''}</td>
                      <td>
                        {entry
                          ? sentFinal.has(s.stationId) || entry.final
                            ? entry.rev > 1 ? `Done, sent ${entry.rev} times` : 'Done'
                            : lostHere[s.stationId]
                              ? 'Marked lost. What it sent counts'
                              : 'Counting'
                          : lostHere[s.stationId]
                            ? 'Marked lost'
                            : record?.state === 'loaded'
                              ? 'None yet'
                              : 'Waiting'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}

        {std && committed && committedAt ? (
          <p className="mc-sub">{`${committedLine(key ? state.scoring.committedBy?.[key] : undefined, committed.supersedes !== undefined, committedAt)}. ${std.state === 'committed' ? 'The score is committed. Screens show it only when you post.' : ''}`.trim()}</p>
        ) : null}
        {rows ? (
          <div className="table-box">
            <table className="table aio mc-breakdown">
              <thead>
                <tr>
                  <th>Part</th>
                  {committed!.sides.map((s) => (
                    <th key={s.id} className="num">
                      {sideLabel(s.id)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className={r.total ? 'tot' : undefined}>
                    <td>{r.label}</td>
                    {r.values.map((v, i) => (
                      <td key={i} className="num">
                        {v}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {fun ? <FunActions state={state} record={record!} blockers={review?.view?.blockers ?? []} /> : practice ? <PracticeActions state={state} record={record!} blockers={review?.view?.blockers ?? []} /> : null}
        {showPicker ? (
          <div className="aio-actions">
            {loadable.length === 0 ? <p className="muted">No match is waiting for this field.</p> : null}
            {loadable.length > 0 ? (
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
                <button type="button" className={`btn${cancelFun && !funDone(cancelFun) ? '' : ' primary'}`} disabled={act.busy || !loadKey} onClick={() => void run('/api/match/load', { matchKey: loadKey, fieldId, ...(cancelFun ? { cancelFun: true } : {}) })}>
                  {cancelFun && !funDone(cancelFun) ? 'Cancel the fun match and load' : 'Load'}
                </button>
              </>
            ) : null}
          </div>
        ) : null}
        {std?.state === 'loaded' && missingTablets.length > 0 ? (
          <div className="mc-actions">
            <p className="mc-note">{deskDecides ? 'The desk can start without them.' : 'An Official can start without them.'}</p>
            <OfficialButton
              label="Start without every station"
              verb="start"
              className="btn"
              needsOfficial={needsOfficial}
              busy={act.busy || emergency}
              onRun={() => run('/api/match/start', { matchKey: key, override: true, stops: state.stops })}
            />
          </div>
        ) : null}
        {std?.state === 'running' ? (
          <div className="mc-actions">
            <p className="mc-note">End early asks you to confirm, then scores what was played.</p>
            <EndEarlyButton name={name} busy={act.busy} onEnd={() => run('/api/match/end', { matchKey: key })} />
            <button type="button" className="btn abort" disabled={act.busy} onClick={() => void run('/api/match/abort', { matchKey: key })}>
              <Icon name="x" size={16} />
              Abort
            </button>
          </div>
        ) : null}
        {std?.state === 'committed' && !committed ? (
          <>
            <Callout kind="warn" role="alert">
              <p>{message('review.unfinished').what}</p>
              <p>{message('aio.commitUnfinished').todo}</p>
            </Callout>
            <div className="mc-actions">
              <a className="btn" href="/s/ref/" target="_blank" rel="noreferrer">
                Open the head referee panel
              </a>
            </div>
          </>
        ) : null}
        {waiting && !practice && review?.ok && !committed ? (
          <>
            {missing.length > 0 && elsewhere ? <HeadDecides busy={act.busy} onTakeOver={() => setTakingOver(true)} /> : missing.length > 0 ? (
              <div className="aio-actions">
                {missing.map((id) => (
                  <button key={id} type="button" className="btn" disabled={act.busy} aria-haspopup="dialog" onClick={() => setLosing(id)}>
                    {`Mark ${stationName(id)} lost…`}
                  </button>
                ))}
              </div>
            ) : null}
            <p className={`mc-tablet ${review.view?.foulsChecked ? 'ok' : 'warn'}`}>
              <Icon name={review.view?.foulsChecked ? 'check' : 'alert'} size={14} />
              {foulsLine(review.view?.foulsChecked, state.event.settings?.timeZone)}
            </p>
            {(review.view?.dqMarks ?? []).length > 0 ? <p className="mc-sub">{`Marked for disqualification: ${review.view!.dqMarks!.join(', ')}. It takes effect with the commit.`}</p> : null}
            <div className="mc-actions">
              <a className="btn" href="/s/ref/" target="_blank" rel="noreferrer">
                Open the head referee panel
              </a>
            </div>
            {/* A station that sent final since is no longer in the way, so its dialog goes. */}
            {open.losing ? (
              <LostDialog
                key={open.losing}
                words={lostWords(stationName(open.losing), {
                  here: view?.stations.find((s) => s.stationId === open.losing)?.here ?? false,
                  sent: review.view?.entered?.find((s) => s.stationId === open.losing) ?? null,
                })}
                busy={act.busy}
                reply={act.reply}
                onClose={closeDialogs}
                onLost={(reason) => void markLost(open.losing!, reason)}
              />
            ) : null}
            {open.committing && review.view ? (
              <CommitDialog
                words={commitWords(name, review.view, record.match.sides, stationName, sideLabel)}
                busy={act.busy}
                blockers={review.view.blockers}
                set={refereeRows(review.view.refereeValues, stationName, sideLabel, review.view.zeroed)}
                onDrop={(x) => void run('/api/review/adjust', { matchKey: key, values: Object.fromEntries(Object.keys(x.saw).map((p) => [p, null])), saw: x.saw, reason: x.reason })}
                reply={act.reply}
                onClose={closeDialogs}
                onCommit={() => {
                  // The marks and scores this sheet shows go with it: the core refuses the commit when they changed since.
                  void run('/api/review/commit', { matchKey: key, screen: 'desk', dq: review.view!.dqMarks ?? [], totals: review.view!.totals, ...(review.view!.foulsChecked ? {} : { confirm: true }) }).then((r) => {
                    if (r.ok) setCommitting(false);
                  });
                }}
              />
            ) : null}
          </>
        ) : reviewing && review && !review.ok ? (
          <ReplyLine reply={reviewReply as Reply} />
        ) : null}
      </div>
    </section>
        )}
        <div className="mc-stack">{children}</div>
      </div>
    </>
  );
}

/** The audience display for this field, live at one sixth, with what comes next on it. Never focusable, never clickable. */
function ProjectorCard({ field, resultSec, untilNext }: { field: FieldNow; resultSec: number | undefined; untilNext: boolean | undefined }) {
  const practice = field.record ? isPracticeMatch(field.record.match) : false;
  const then = projectorThen(field.record?.state ?? null, practice, resultSec, field.record ? isFunMatch(field.record.match) && (field.record.endedAt ? 'ended' : true) : false, untilNext);
  const src = `/s/display/?field=${encodeURIComponent(field.fieldId)}&preview=1`;
  // Committed, not posted: on air holds Under review; a second thumb shows the final screen Post puts up.
  const held = field.record?.state === 'committed' && !practice;
  return (
    <Section title="On the projector">
      <div className="mc-proj">
      {held ? (
        <div className="mc-thumbs">
          <figure className="mc-thumb">
            <figcaption>On air now</figcaption>
            <div className="mc-preview">
              <iframe src={src} title={`Audience display now, ${field.fieldLabel}`} tabIndex={-1} />
            </div>
          </figure>
          <figure className="mc-thumb">
            <figcaption>Preview: after Post</figcaption>
            <div className="mc-preview after">
              <iframe src={`${src}&as=posted`} title={`Audience display after Post, ${field.fieldLabel}`} tabIndex={-1} />
            </div>
          </figure>
        </div>
      ) : (
        <div className="mc-preview">
          <iframe src={src} title={`Audience display preview, ${field.fieldLabel}`} tabIndex={-1} />
        </div>
      )}
      {then ? (
        <dl className="mc-kv">
          <dt>Then</dt>
          <dd>{then}</dd>
        </dl>
      ) : null}
      </div>
    </Section>
  );
}

/** What each connected screen shows now, from the live feed sockets. */
function ScreensCard({ screens, fields, any, card, emergency }: { screens: readonly ScreenSeen[]; fields: FieldNow[]; any: FieldNow; card: StatusCardKind | null; emergency: EmergencyKind | null }) {
  const rows = screenRows(screens, fields, card, any, emergency);
  return (
    <Section title="Screens">
      {rows.length === 0 ? (
        <p className="mc-sub">No screens are connected. Open a display, the pit, or a timer to see it here.</p>
      ) : (
        <dl className="mc-kv">
          {rows.map((r) => (
            <Fragment key={r.key}>
              <dt>{r.label}</dt>
              <dd>{r.shows}</dd>
            </Fragment>
          ))}
        </dl>
      )}
    </Section>
  );
}

/** The next match for this field, its time and sides. Load waits until the committed match on the field is posted. */
function UpNextCard({ field, timeZone, state, now }: { field: FieldNow; timeZone: string | undefined; state: OpenArenaState; now: number }) {
  const next = field.next;
  // The same start time the projector, pit, and timer show: an estimate from the pace of play once there is one.
  const start = next ? upcomingStart(state, now, field.fieldId, next.match.matchKey) : null;
  const startAt = start ? (start.atMs ?? NaN) : next ? Date.parse(next.match.scheduledStart) : NaN;
  const startWords = next && Number.isFinite(startAt) ? `${startOf(startAt, timeZone, now)} ${start?.kind ?? 'scheduled'}` : '';
  const holding = field.record && field.record.state === 'committed' && !isPracticeMatch(field.record.match) ? field.record : null;
  return (
    <Section title="Up next">
      {next ? (
        <>
          <dl className="mc-kv">
            <dt className="mono">{matchShort(next.match)}</dt>
            <dd>
              {startWords}
              <div className="mc-qline">
                {next.match.sides.map((s) => (
                  <SideTeams key={s.id} id={s.id} teams={sideTeams(s)} />
                ))}
              </div>
            </dd>
          </dl>
          {holding ? (
            <>
              <div>
                <button type="button" className="btn" disabled>
                  {`Load ${matchShort(next.match)}`}
                </button>
              </div>
              <p className="mc-sub">{`Loads after you post ${matchName(holding.match)}.`}</p>
            </>
          ) : null}
        </>
      ) : (
        <p className="mc-sub">No match is waiting for this field.</p>
      )}
    </Section>
  );
}

/** A tablet's chip: here, not signed in, or when it was last seen, then what it holds and whether another tablet waits. */
export function presenceWord(s: ConsoleReply['stations'][number]): string {
  let text = `${s.label}: ${s.here ? 'here' : s.lastSeenMsAgo === null ? 'not signed in' : `last seen ${formatAgo(s.lastSeenMsAgo)}`}`;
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
