import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  DISPUTE_WORDS,
  DRAW_NOTE,
  RECORD_LINE,
  ROLE_LABELS,
  disputeRows,
  flattenBreakdown,
  isPracticeMatch,
  matchName,
  matchShort,
  rankingColumns,
  rankingValue,
  resultWords,
  sidesPlayed,
  teamLabel,
  winningSide,
  type CorrectionChange,
  type DisputeRow,
  type MatchResult,
  type NoShow,
  type OpenArenaState,
  type Role,
} from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { DeskContext } from '../desk.js';
import { correctionOpened, useCorrectionAsk } from '../lib/correct.js';
import { SCORE_ORDER_NOTE, rankedByScoreOrder } from '../lib/program.js';
import { stampOf, timeOf } from '../lib/time.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Settle } from '../shell/Settle.js';
import { Callout, EmptyState, TableBox } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { get, useAction, type Reply } from './allinone/client.js';
import { commitWords } from './allinone/console.js';
import { Labeled, ReplyLine, Section, sideLabel } from './allinone/parts.js';
import { SideNames } from './allinone/SideNames.js';
import { Recount } from './allinone/Recount.js';

interface PathInfo {
  label: string;
  kind: string;
  min: number | null;
  max: number | null;
  choices: string[] | null;
  /** Absent from an older core. */
  side?: string | null;
  team?: string | null;
}

const nameOf = (s: Pick<OpenArenaState, 'matches'>, k: string): string => {
  const r = s.matches.byKey[k];
  return r ? matchName(r.match) : k;
};
const PLAYOFF_LEVELS: readonly string[] = ['playoff', 'final'];

const shortOf = (s: Pick<OpenArenaState, 'matches'>, k: string): string => {
  const r = s.matches.byKey[k];
  return r ? matchShort(r.match) : k;
};

/** Committed results, uncommitted live comparisons, rankings, and audited corrections. */
export function ResultsPage({ state }: PageProps) {
  const allInOne = state.mode.fieldMode === 'allInOne';
  const crew = Boolean(state.crew?.setup);
  const standings = state.rankings.standings;
  // A pack with no ranking points lists teams by plain score; say so above the table.
  const deskCtx = useContext(DeskContext);
  const scoreOrder = deskCtx ? rankedByScoreOrder(deskCtx.desk) : false;
  const [pack, setPack] = useState<SeasonPack | null>(null);
  const packId = state.event.settings?.seasonPackId ?? null;
  useEffect(() => {
    void get('/api/pack').then((r) => setPack(r.ok ? ((r.pack as SeasonPack | null) ?? null) : null));
  }, [packId, state.event.rulesSeq]);
  const requests = disputeRows(state.scoring.disputes);
  const openKeys = new Set(requests.filter((d) => d.open).map((d) => d.matchKey));
  // Practice matches never count toward results.
  const counted = state.matches.order.filter((k) => !isPracticeMatch(state.matches.byKey[k]!.match));
  const committedKeys = counted.filter((k) => state.scoring.results[k]);
  const isPlayoff = (k: string) => PLAYOFF_LEVELS.includes(state.matches.byKey[k]!.match.level);
  const qualKeys = committedKeys.filter((k) => !isPlayoff(k));
  const playoffKeys = committedKeys.filter(isPlayoff);
  // Once playoffs exist, the rankings are the qualification rankings; a quals-only event reads as before.
  const hasPlayoffs = counted.some(isPlayoff);
  const rankingsWord = hasPlayoffs ? 'Qualification rankings' : 'Rankings';
  const pending = counted.filter((k) => !state.scoring.results[k] && state.scoring.entries[k] && Object.keys(state.scoring.entries[k]!).length > 0);

  return (
    <>
      <PageHeader title="Results and rankings" sub="Results, rankings, and score corrections." />
      {allInOne ? <Callout>{`${RECORD_LINE}.`}</Callout> : null}

      {pending.length > 0 ? (
        <Section title="Waiting for the head referee">
          <p className="aio-muted">Scorers have sent entries for these. A result shows here once {crew ? 'the desk posts' : 'the head referee commits'} it.</p>
          <ul>
            {pending.map((k) => {
              const n = Object.keys(state.scoring.entries[k]!).length;
              return <li key={k}>{`${nameOf(state, k)}: ${n} scorer ${n === 1 ? 'entry' : 'entries'} received`}</li>;
            })}
          </ul>
        </Section>
      ) : null}

      <Section title={qualKeys.length > 0 ? `Qualification results (${qualKeys.length})` : 'Qualification results'}>
        <ResultsTable state={state} keys={qualKeys} openKeys={openKeys} />
      </Section>

      {playoffKeys.length > 0 ? (
        <Section title={`Playoff results (${playoffKeys.length})`}>
          <ResultsTable state={state} keys={playoffKeys} openKeys={openKeys} />
        </Section>
      ) : null}

      <Section title={standings?.asOfMatch ? `${rankingsWord} after ${nameOf(state, standings.asOfMatch)}` : rankingsWord}>
        {scoreOrder ? <Callout>{SCORE_ORDER_NOTE}</Callout> : null}
        {standings && standings.rows.length > 0 ? (
          <RankingsTable state={state} pack={pack} />
        ) : (
          <EmptyState compact icon="results" title="No rankings yet">
            {`Rankings appear once ${crew ? 'the desk posts' : 'the head referee commits'} a result.`}
          </EmptyState>
        )}
      </Section>

      {committedKeys.length > 0 ? <CorrectionForm state={state} keys={committedKeys} /> : null}

      {allInOne && qualKeys.length > 0 ? <Recount state={state} /> : null}

      {state.scoring.corrections.length > 0 ? (
        <Section title="Corrections report">
          <div className="table-box">
        <table className="table aio">
            <thead>
              <tr>
                <th>Match</th>
                <th>When</th>
                <th>Before</th>
                <th>After</th>
                <th>Reason</th>
                <th>By</th>
              </tr>
            </thead>
            <tbody>
              {state.scoring.corrections.map((c) => (
                <tr key={c.eventId}>
                  <td className="num">{shortOf(state, c.matchKey)}</td>
                  <td>{stampOf(c.at, state.event.settings?.timeZone)}</td>
                  <td className="num">{Object.entries(c.beforeScores).map(([id, v]) => `${sideLabel(id)} ${v}`).join(', ') + dqNote(c.changes, 'before')}</td>
                  <td className="num">{Object.entries(c.afterScores).map(([id, v]) => `${sideLabel(id)} ${v}`).join(', ') + dqNote(c.changes, 'after')}</td>
                  <td>{c.reason}</td>
                  <td>{`${ROLE_LABELS[c.byRole as Role] ?? c.byRole}${c.secondConfirmation ? ', confirmed twice' : ''}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </Section>
      ) : null}

      {requests.length > 0 ? <ReviewRequests state={state} rows={requests} /> : null}
    </>
  );
}

/** The no-shows of a committed match, without a team a correction said was there. */
function absentIn(state: Pick<OpenArenaState, 'matches' | 'scoring'>, matchKey: string): NoShow[] {
  return sidesPlayed(state.matches.byKey[matchKey]?.match.sides ?? [], state.scoring.results[matchKey]).flatMap((s) => s.noShows ?? []);
}

/** One block of committed results: match, sides, score, and the result in words. */
function ResultsTable({ state, keys, openKeys }: { state: OpenArenaState; keys: string[]; openKeys: ReadonlySet<string> }) {
  return (
    <TableBox empty={keys.length === 0 ? { icon: 'results', title: 'No results yet', hint: state.crew?.setup ? 'Results appear when the desk posts a match.' : 'Results appear when the head referee commits a match.' } : null}>
      <table className="table aio">
        <thead>
          <tr>
            <th>Match</th>
            <th>Sides</th>
            <th>Score</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((k) => {
            const r = state.scoring.results[k]!;
            const w = winningSide(r);
            const notes = [resultWords(r, sideLabel), r.supersedes ? 'corrected' : '', openKeys.has(k) ? 'review requested' : ''].filter(Boolean).join(', ');
            return (
              <tr key={k}>
                <td className="num">{shortOf(state, k)}</td>
                <td>
                  {r.sides.map((s) => (
                    <SideNames
                      key={s.id}
                      state={state}
                      id={s.id}
                      teams={s.teams}
                      mark={(t) => {
                        const absent = absentIn(state, k).find((n) => n.team === t);
                        // A no-show that counts as a zero is saved as disqualified, so it needs only the one mark.
                        const marks = [absent ? 'no-show' : '', s.disqualified.includes(t) && absent?.counts !== 'zero' ? 'DQ' : ''].filter(Boolean);
                        return marks.length > 0 ? `${t} (${marks.join(', ')})` : t;
                      }}
                    />
                  ))}
                </td>
                <td className="num">
                  {r.sides.map((s, i) => {
                    const text = `${sideLabel(s.id)} ${s.score}`;
                    return (
                      <span key={s.id}>
                        {i > 0 ? ', ' : ''}
                        {s.id === w ? <strong>{text}</strong> : text}
                      </span>
                    );
                  })}
                </td>
                <td>{notes ? notes[0]!.toUpperCase() + notes.slice(1) : ''}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableBox>
  );
}

/** The standings: one score column, then the pack's named tiebreakers in its order. No raw ids. */
export function RankingsTable({ state, pack }: { state: OpenArenaState; pack: Pick<SeasonPack, 'ranking'> | null }) {
  const rows = state.rankings.standings?.rows ?? [];
  const layout = rankingColumns(pack?.ranking ?? null);
  const cols = [layout.score, ...layout.tiebreakers];
  return (
    <>
      <div className="table-box">
        <table className="table aio rank-table">
          <thead>
            <tr>
              <th className="num">Rank</th>
              <th className="team">Team</th>
              <th className="num">Played</th>
              <th className="num">W-L-T</th>
              {cols.map((c) => (
                <th key={c.id} className="num">{c.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.team}>
                <td className="num">{r.rank}</td>
                <td>
                  <span className="num">{r.team}</span> <span className="aio-muted">{teamLabel(state.teams.byNumber[r.team])}</span>
                </td>
                <td className="num">{r.matchesCounted}</td>
                <td className="num">{`${r.wins}-${r.losses}-${r.ties}`}</td>
                {cols.map((c) => (
                  <td key={c.id} className="num">
                    {rankingValue(r, c)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {layout.draw ? <p className="aio-muted">{DRAW_NOTE}</p> : null}
    </>
  );
}

/** Teams' requests for review, with the outcome. Open requests first. */
function ReviewRequests({ state, rows }: { state: OpenArenaState; rows: DisputeRow[] }) {
  const act = useAction();
  const open = rows.filter((d) => d.open).length;
  return (
    <Section title={open > 0 ? `Requests for review (${open} open)` : 'Requests for review'}>
      <p className="aio-muted">A team asked the head referee to look at a score. Record the outcome here, or with the form above.</p>
      {/* Open requests come first, so the next one comes up where the last one stood. */}
      <Settle on={rows.map((d) => `${d.matchKey} ${d.team} ${d.state}`).join()}>
      <div className="table-box">
        <table className="table aio">
          <thead>
            <tr>
              <th>Match</th>
              <th>Team</th>
              <th>Status</th>
              <th>Recorded</th>
              <th>Outcome</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={`${d.matchKey}-${d.team}`}>
                <td className="num">{shortOf(state, d.matchKey)}</td>
                <td>
                  <span className="num">{d.team}</span> <span className="aio-muted">{teamLabel(state.teams.byNumber[d.team])}</span>
                </td>
                <td>
                  <span className={`badge ${d.open ? 'warn' : 'ok'}`}>{DISPUTE_WORDS[d.state]}</span>
                </td>
                <td>{timeOf(d.at, state.event.settings?.timeZone)}</td>
                <td>
                  {d.open ? (
                    <div className="aio-row">
                      <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/dispute', { matchKey: d.matchKey, team: d.team, state: 'upheld' })}>
                        Score stands
                      </button>
                      <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/dispute', { matchKey: d.matchKey, team: d.team, state: 'corrected' })}>
                        Score corrected
                      </button>
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </Settle>
      <ReplyLine reply={act.reply} done="Recorded." onRetry={act.retry} />
    </Section>
  );
}

/** What a correction asks to be confirmed, or null. A refusal that cannot be confirmed offers no second button. */
export function askToConfirm(r: Reply): string | null {
  return !r.ok && r.code === 'confirm' ? (r.says ?? null) : null;
}

/** The disqualified teams a correction changed, after the scores in the corrections report. */
export function dqNote(changes: readonly CorrectionChange[] | undefined, when: 'before' | 'after'): string {
  const side = (path: string) => sideLabel(path.slice(0, -'.disqualified'.length));
  return (changes ?? [])
    .filter((x) => x.path.endsWith('.disqualified'))
    .map((x) => `. ${side(x.path)} disqualified: ${String(x[when] ?? '').split(' ').join(', ') || 'none'}`)
    .join('');
}

/** The disqualified teams after a correction with these `marks` (team to disqualified or not), and what they change. */
export function dqAfter(result: Pick<MatchResult, 'sides'> | undefined, marks: Readonly<Record<string, boolean>>): { teams: string[]; changed: string[] } {
  const all = result?.sides.flatMap((s) => s.teams.map((team) => ({ team, was: s.disqualified.includes(team) }))) ?? [];
  const now = all.map((x) => ({ ...x, is: marks[x.team] ?? x.was }));
  return { teams: now.filter((x) => x.is).map((x) => x.team), changed: now.filter((x) => x.is !== x.was).map((x) => x.team) };
}

/** What the disqualified teams of a correction mean, in the words of the commit sheet. */
export function dqLines(state: Pick<OpenArenaState, 'matches' | 'playoffs' | 'scoring'>, matchKey: string, dq: readonly string[]): string[] {
  const sides = state.matches.byKey[matchKey]?.match.sides ?? [];
  const bracket = state.playoffs?.bracket;
  const noShows = absentIn(state, matchKey).filter((n) => n.counts !== 'zero' || dq.includes(n.team));
  const zero = noShows.filter((n) => n.counts === 'zero').map((n) => n.team);
  const dqLoses = bracket?.dqLosesForAlliance && bracket.matchSeries[matchKey] ? { sides: sides.filter((s) => s.teams.some((t) => zero.includes(t))).map((s) => s.id) } : null;
  return commitWords('', { totals: {}, dqMarks: [...dq], noShows, dqLoses }, sides, (id) => id, sideLabel).lines;
}

/** What the page sends. The disqualified teams go with it only when they change, so any other correction keeps them. */
export function correctionBody(matchKey: string, values: Record<string, unknown>, dq: ReturnType<typeof dqAfter>, reason: string, confirm: boolean): Record<string, unknown> {
  return { matchKey, values, ...(dq.changed.length > 0 ? { dq: dq.teams } : {}), reason, confirm };
}

/** The edited values as they are sent, and the names of the boxes without a whole number. Their text goes as it is, never as 0, so the core refuses it too. */
export function correctionValues(edits: Record<string, string>, current: Record<string, unknown>, paths: Record<string, PathInfo>): { changed: Record<string, unknown>; notWhole: string[] } {
  const whole = (v: string) => /^-?\d+$/.test(v.trim());
  return {
    changed: Object.fromEntries(
      Object.entries(edits)
        .filter(([p, v]) => String(current[p] ?? '') !== v)
        .map(([p, v]) => [p, paths[p]?.kind === 'boolean' ? v === 'true' : paths[p]?.kind === 'choice' || !whole(v) ? v : Number(v)]),
    ),
    notWhole: Object.entries(edits).flatMap(([p, v]) => (paths[p]?.kind === 'count' && !whole(v) ? [paths[p].label] : [])),
  };
}

/** The question before a correction that needs one, scrolled into view: it opens under a long form. */
export function ConfirmCorrection({ question, busy, onYes, onNo }: { question: string; busy: boolean; onYes: () => void; onNo: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // In braces: scrollIntoView returns a promise in newer Chromium, and React would call it as the cleanup.
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' });
  }, [question]);
  return (
    <div ref={box}>
      <Callout kind="warn" role="alert">
        <p>{question}</p>
        <Settle on={question}>
          <div className="aio-row">
            <button type="button" className="btn" disabled={busy} onClick={onNo}>
              Keep the old result
            </button>
            <button type="button" className="btn danger" disabled={busy} onClick={onYes}>
              Yes, correct it anyway
            </button>
          </div>
        </Settle>
      </Callout>
    </div>
  );
}

/** The values of a match: one row for each value, with a column for each side, so Red and Blue read across. */
export function CorrectionValues({ sides, paths, valueOf, onEdit }: { sides: string[]; paths: Record<string, PathInfo>; valueOf: (path: string) => string | undefined; onEdit: (path: string, value: string) => void }) {
  const rows = new Map<string, { label: string; cells: Record<string, string>; whole?: string }>();
  const place = new Map<string, number>();
  for (const [p, info] of Object.entries(paths)) {
    const side = info.side;
    if (!side || !sides.includes(side)) {
      rows.set(p, { label: info.label, cells: {}, whole: p });
      continue;
    }
    const [scope, , station, field] = p.split('.');
    let key = p.replace(`.${side}.`, '.');
    let robot = '';
    if (scope === 'r') {
      // The first robot of Red beside the first robot of Blue, whatever the pack calls their stations.
      const at = `${side}.${field}`;
      const n = place.get(at) ?? 0;
      place.set(at, n + 1);
      key = `r.${n}.${field}`;
      robot = `, robot ${n + 1}`;
    }
    const row = rows.get(key) ?? { label: `${info.label.slice(info.label.indexOf(': ') + 2)}${robot}`, cells: {} };
    row.cells[side] = p;
    rows.set(key, row);
  }
  const input = (p: string) => {
    const info = paths[p]!;
    return info.kind === 'boolean' ? (
      <select className="select" aria-label={info.label} value={valueOf(p) ?? 'false'} onChange={(e) => onEdit(p, e.target.value)}>
        <option value="false">No</option>
        <option value="true">Yes</option>
      </select>
    ) : info.kind === 'choice' ? (
      <select className="select" aria-label={info.label} value={valueOf(p) ?? 'none'} onChange={(e) => onEdit(p, e.target.value)}>
        {(info.choices ?? []).map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
    ) : (
      <input className="input mono" aria-label={info.label} inputMode="numeric" value={valueOf(p) ?? '0'} onChange={(e) => onEdit(p, e.target.value)} />
    );
  };
  return (
    <div className="table-box">
      <table className="table aio fix-table">
        <thead>
          <tr>
            <th>Value</th>
            {sides.map((id) => (
              <th key={id} className="fix-side" data-side={id}>
                {sideLabel(id)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...rows].map(([key, row]) => (
            <tr key={key}>
              <td>{row.label}</td>
              {row.whole ? (
                <td className="fix-whole" colSpan={Math.max(1, sides.length)}>{input(row.whole)}</td>
              ) : (
                sides.map((id) => {
                  const p = row.cells[id];
                  return (
                    <td key={id}>
                      {p ? input(p) : null}
                      {p && paths[p]!.team ? <span className="aio-muted num">{paths[p]!.team}</span> : null}
                    </td>
                  );
                })
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CorrectionForm({ state, keys }: { state: PageProps['state']; keys: string[] }) {
  const [matchKey, setMatchKey] = useState(keys[keys.length - 1]!);
  const [paths, setPaths] = useState<Record<string, PathInfo>>({});
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [marks, setMarks] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState('');
  const [needsConfirm, setNeedsConfirm] = useState<string | null>(null);
  /** The head referee's PIN, once the core asked for it: a crew has the head referee decide here too. */
  const [pin, setPin] = useState<string | null>(null);
  const [disputeTeam, setDisputeTeam] = useState('');
  const act = useAction();
  const dispute = useAction();
  // Correct score on Matches: this match, with the form in view and the keyboard on it.
  const asked = useCorrectionAsk();
  const picker = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (!asked || !keys.includes(asked)) return;
    setMatchKey(asked);
    correctionOpened();
    picker.current?.focus({ preventScroll: true });
    picker.current?.closest('section, .card')?.scrollIntoView({ block: 'start' });
  }, [asked, keys]);
  const result = state.scoring.results[matchKey];
  const current = useMemo(() => (result ? flattenBreakdown(result.breakdown) : {}), [result]);

  useEffect(() => {
    setEdits({});
    setMarks({});
    setNeedsConfirm(null);
    setPin(null);
    // The team numbers stand beside the values, so those of another match never show.
    setPaths({});
    let gone = false;
    void get(`/api/review?match=${encodeURIComponent(matchKey)}`).then((r) => {
      const view = r.view as { paths?: Record<string, PathInfo> } | null;
      if (!gone) setPaths(view?.paths ?? {});
    });
    return () => {
      gone = true;
    };
  }, [matchKey]);

  const { changed, notWhole } = correctionValues(edits, current, paths);

  const dq = dqAfter(result, marks);

  // A question already asked was about the values it showed, so a change asks again.
  const edit = (p: string, v: string) => {
    setEdits({ ...edits, [p]: v });
    setNeedsConfirm(null);
  };
  const mark = (team: string, on: boolean) => {
    setMarks({ ...marks, [team]: on });
    setNeedsConfirm(null);
  };

  const submit = async (confirm: boolean) => {
    const r = await act.run('/api/correction', { ...correctionBody(matchKey, changed, dq, reason, confirm), ...(pin ? { pin } : {}) });
    const question = askToConfirm(r);
    setNeedsConfirm(confirm ? null : question);
    if (r.code === 'pinNeeded' || r.code === 'pinWrong') setPin('');
    // The yes to the question sends it once more.
    else if (r.ok || !question) setPin(null);
    if (r.ok) {
      setEdits({});
      setMarks({});
      setReason('');
    }
  };

  const keepOld = () => {
    setEdits({});
    setMarks({});
    setNeedsConfirm(null);
    setPin(null);
    act.clear();
  };

  const teams = result?.sides.flatMap((s) => s.teams) ?? [];
  // Its match does not count, so there is nothing to disqualify.
  const notCounted = absentIn(state, matchKey).filter((n) => n.counts === 'notCounted').map((n) => n.team);

  return (
    <Section title="Correct a committed score (Official)">
      <p className="aio-muted">A correction keeps the old result in the log with the reason, and the rankings and the playoff bracket follow the corrected result.</p>
      <div className="aio-row">
        <Labeled label="Match">
          <select ref={picker} className="select" value={matchKey} onChange={(e) => setMatchKey(e.target.value)}>
            {keys.map((k) => (
              <option key={k} value={k}>
                {nameOf(state, k)}
              </option>
            ))}
          </select>
        </Labeled>
      </div>
      <CorrectionValues sides={(result?.sides ?? []).map((x) => x.id)} paths={paths} valueOf={(p) => edits[p] ?? (current[p] === undefined || current[p] === null ? undefined : String(current[p]))} onEdit={edit} />
      <div className="table-box">
        <table className="table aio">
        <tbody>
          {(result?.sides ?? []).flatMap((s) =>
            s.teams.map((t) => {
              const on = dq.teams.includes(t);
              const out = notCounted.includes(t) && !on && !dq.changed.includes(t);
              return (
                <tr key={`dq-${t}`}>
                  <td>
                    {`Team ${t} (${sideLabel(s.id)})`} <span className="aio-muted">{teamLabel(state.teams.byNumber[t])}</span>
                  </td>
                  <td>
                    <div className="aio-row">
                      <span>{out ? 'No-show. This match does not count for it.' : `${on ? 'Disqualified' : 'Not disqualified'}${dq.changed.includes(t) ? ', not saved yet' : ''}`}</span>
                      {out ? null : (
                        <button type="button" className="btn" aria-label={on ? `Take back the disqualification of ${t}` : `Disqualify ${t}`} disabled={act.busy} onClick={() => mark(t, !on)}>
                          {on ? 'Take back' : 'Disqualify'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            }),
          )}
        </tbody>
      </table>
        </div>
      {dq.changed.length > 0 ? (
        <Callout kind="warn">
          <p>{`After this correction: ${dqLines(state, matchKey, dq.teams).join(' ')}`}</p>
        </Callout>
      ) : null}
      {notWhole.length > 0 ? (
        <Callout kind="warn">
          {notWhole.map((name) => (
            <p key={name}>{`Type a whole number for ${name}.`}</p>
          ))}
        </Callout>
      ) : null}
      <div className="aio-row">
        <Labeled label="Reason (kept in the log)">
          <input className="input" size={56} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Labeled>
        {pin === null ? null : (
          <Labeled label="Head referee PIN">
            <input className="input" type="password" inputMode="numeric" autoComplete="off" size={12} maxLength={12} autoFocus value={pin} onChange={(e) => setPin(e.target.value)} />
          </Labeled>
        )}
        <button type="button" className="btn primary" disabled={act.busy || pin === '' || !reason.trim() || notWhole.length > 0 || (Object.keys(changed).length === 0 && dq.changed.length === 0)} onClick={() => void submit(false)}>
          Correct the score
        </button>
      </div>
      {needsConfirm ? (
        <ConfirmCorrection question={needsConfirm} busy={act.busy} onYes={() => void submit(true)} onNo={keepOld} />
      ) : (
        <ReplyLine reply={act.reply} done="Score corrected. Rankings recomputed." onRetry={() => submit(false)} />
      )}
      <div className="aio-row">
        <Labeled label="Team asking for review">
          <select className="select" value={disputeTeam} onChange={(e) => setDisputeTeam(e.target.value)}>
            <option value="">Choose a team</option>
            {teams.map((t) => (
              <option key={t} value={t}>
                {`${t}${teamLabel(state.teams.byNumber[t]) ? ` ${teamLabel(state.teams.byNumber[t])}` : ''}`}
              </option>
            ))}
          </select>
        </Labeled>
        {(['disputed', 'upheld', 'corrected'] as const).map((s) => (
          <button key={s} type="button" className="btn" disabled={dispute.busy || !disputeTeam} onClick={() => void dispute.run('/api/dispute', { matchKey, team: disputeTeam, state: s })}>
            {s === 'disputed' ? 'Record request' : s === 'upheld' ? 'Score stands' : 'Score corrected'}
          </button>
        ))}
      </div>
      <ReplyLine reply={dispute.reply} done="Recorded." onRetry={dispute.retry} />
    </Section>
  );
}
