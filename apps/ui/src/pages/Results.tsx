import { useContext, useEffect, useMemo, useState } from 'react';
import { RECORD_LINE, flattenBreakdown, isPracticeMatch, liveComparisonWord } from '@openarena/domain';
import { DeskContext } from '../desk.js';
import { SCORE_ORDER_NOTE, rankedByScoreOrder } from '../lib/program.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Callout, EmptyState, TableBox } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { get, useAction } from './allinone/client.js';
import { Labeled, ReplyLine, Section, SideTeams, sideLabel } from './allinone/parts.js';

interface PathInfo {
  label: string;
  kind: string;
  min: number | null;
  max: number | null;
  choices: string[] | null;
}

/** Committed results, uncommitted live comparisons, rankings, and audited corrections. */
export function ResultsPage({ state }: PageProps) {
  const allInOne = state.mode.fieldMode === 'allInOne';
  const standings = state.rankings.standings;
  // A pack with no ranking points lists teams by plain score; say so above the table.
  const deskCtx = useContext(DeskContext);
  const scoreOrder = deskCtx ? rankedByScoreOrder(deskCtx.desk) : false;
  const tiebreakers = standings?.rows[0] ? Object.keys(standings.rows[0].tiebreakers) : [];
  // Practice matches never count toward results.
  const counted = state.matches.order.filter((k) => !isPracticeMatch(state.matches.byKey[k]!.match));
  const committedKeys = counted.filter((k) => state.scoring.results[k]);
  const pending = counted.filter((k) => !state.scoring.results[k] && state.scoring.entries[k] && Object.keys(state.scoring.entries[k]!).length > 0);

  return (
    <>
      <PageHeader title="Results and rankings" sub="Committed results, live comparisons, rankings, and audited corrections." />
      {allInOne ? <Callout>{`${RECORD_LINE}.`}</Callout> : null}

      {pending.length > 0 ? (
        <Section title="Waiting for the head referee">
          <p className="aio-muted">These show Leading or Level until the head referee commits them.</p>
          <ul>
            {pending.map((k) => (
              <li key={k}>
                {k}: {Object.keys(state.scoring.entries[k]!).length} station entries received
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title={committedKeys.length > 0 ? `Results (${committedKeys.length})` : 'Results'}>
        <TableBox empty={committedKeys.length === 0 ? { icon: 'results', title: 'No results yet', hint: 'Results appear when the head referee commits a match.' } : null}>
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
            {committedKeys.map((k) => {
              const r = state.scoring.results[k]!;
              return (
                <tr key={k}>
                  <td className="num">{k}</td>
                  <td>
                    {r.sides.map((s) => (
                      <SideTeams key={s.id} id={s.id} teams={s.teams.map((t) => (s.disqualified.includes(t) ? `${t} (DQ)` : t))} />
                    ))}
                  </td>
                  <td className="num">{r.sides.map((s) => s.score).join(' to ')}</td>
                  <td>
                    {!r.official
                      ? liveComparisonWord(r.sides.map((s) => s.score))
                      : r.result?.tie
                        ? 'Tie'
                        : r.result?.winner
                          ? `${sideLabel(r.result.winner)} wins`
                          : ''}
                    {r.supersedes ? ', corrected' : ''}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </TableBox>
      </Section>

      <Section title={standings ? `Rankings after ${standings.asOfMatch ?? 'no matches'}` : 'Rankings'}>
        {scoreOrder ? <Callout>{SCORE_ORDER_NOTE}</Callout> : null}
        {standings && standings.rows.length > 0 ? (
          <div className="table-box">
        <table className="table aio">
            <thead>
              <tr>
                <th>Rank</th>
                <th>Team</th>
                <th>Played</th>
                <th>W-L-T</th>
                <th>Ranking score</th>
                {tiebreakers.map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {standings.rows.map((r) => (
                <tr key={r.team}>
                  <td className="num">{r.rank}</td>
                  <td className="num">
                    {r.team} <span className="aio-muted">{state.teams.byNumber[r.team]?.shortName ?? ''}</span>
                  </td>
                  <td className="num">{r.matchesCounted}</td>
                  <td className="num">
                    {r.wins}-{r.losses}-{r.ties}
                  </td>
                  <td className="num">{r.rankingScore.toFixed(2)}</td>
                  {tiebreakers.map((t) => (
                    <td key={t} className="num">
                      {Number.isInteger(r.tiebreakers[t]) ? r.tiebreakers[t] : (r.tiebreakers[t] ?? 0).toFixed(2)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        ) : (
          <EmptyState compact icon="results" title="No rankings yet">
            Rankings appear once the head referee commits a result.
          </EmptyState>
        )}
      </Section>

      {committedKeys.length > 0 ? <CorrectionForm state={state} keys={committedKeys} /> : null}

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
                  <td className="num">{c.matchKey}</td>
                  <td>{new Date(c.at).toLocaleTimeString()}</td>
                  <td className="num">{Object.values(c.beforeScores).join(' to ')}</td>
                  <td className="num">{Object.values(c.afterScores).join(' to ')}</td>
                  <td>{c.reason}</td>
                  <td>{c.byRole}{c.secondConfirmation ? ', confirmed twice' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </Section>
      ) : null}
    </>
  );
}

function CorrectionForm({ state, keys }: { state: PageProps['state']; keys: string[] }) {
  const [matchKey, setMatchKey] = useState(keys[keys.length - 1]!);
  const [paths, setPaths] = useState<Record<string, PathInfo>>({});
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [needsConfirm, setNeedsConfirm] = useState<string | null>(null);
  const [disputeTeam, setDisputeTeam] = useState('');
  const act = useAction();
  const dispute = useAction();
  const result = state.scoring.results[matchKey];
  const current = useMemo(() => (result ? flattenBreakdown(result.breakdown) : {}), [result]);

  useEffect(() => {
    setEdits({});
    setNeedsConfirm(null);
    void get(`/api/review?match=${encodeURIComponent(matchKey)}`).then((r) => {
      const view = r.view as { paths?: Record<string, PathInfo> } | null;
      setPaths(view?.paths ?? {});
    });
  }, [matchKey]);

  const changed = Object.fromEntries(
    Object.entries(edits)
      .filter(([p, v]) => String(current[p] ?? '') !== v)
      .map(([p, v]) => [p, paths[p]?.kind === 'boolean' ? v === 'true' : paths[p]?.kind === 'choice' ? v : Number(v)]),
  );

  const submit = async (confirm: boolean) => {
    const r = await act.run('/api/correction', { matchKey, values: changed, reason, confirm });
    setNeedsConfirm(!r.ok && r.status === 409 && !confirm ? (r.says ?? null) : null);
    if (r.ok) {
      setEdits({});
      setReason('');
    }
  };

  const teams = result?.sides.flatMap((s) => s.teams) ?? [];

  return (
    <Section title="Correct a committed score (Official)">
      <p className="aio-muted">A correction keeps the old result in the log with the reason, and rankings recompute from it.</p>
      <div className="aio-row">
        <Labeled label="Match">
          <select className="select" value={matchKey} onChange={(e) => setMatchKey(e.target.value)}>
            {keys.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </Labeled>
      </div>
      <div className="table-box">
        <table className="table aio">
        <tbody>
          {Object.entries(paths).map(([p, info]) => (
            <tr key={p}>
              <td>{info.label}</td>
              <td>
                {info.kind === 'boolean' ? (
                  <select className="select" value={edits[p] ?? String(current[p] ?? false)} onChange={(e) => setEdits({ ...edits, [p]: e.target.value })}>
                    <option value="false">No</option>
                    <option value="true">Yes</option>
                  </select>
                ) : info.kind === 'choice' ? (
                  <select className="select" value={edits[p] ?? String(current[p] ?? '')} onChange={(e) => setEdits({ ...edits, [p]: e.target.value })}>
                    <option value="">None</option>
                    {(info.choices ?? []).map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="input mono"
                    inputMode="numeric"
                    size={5}
                    value={edits[p] ?? String(current[p] ?? 0)}
                    onChange={(e) => setEdits({ ...edits, [p]: e.target.value })}
                  />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
        </div>
      <div className="aio-row">
        <Labeled label="Reason (kept in the log)">
          <input className="input" size={56} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Labeled>
        <button type="button" className="btn primary" disabled={act.busy || !reason.trim() || Object.keys(changed).length === 0} onClick={() => void submit(false)}>
          Correct the score
        </button>
      </div>
      {needsConfirm ? (
        <Callout kind="warn" role="alert">
          <p>{needsConfirm}</p>
          <button type="button" className="btn stop" disabled={act.busy} onClick={() => void submit(true)}>
            Yes, correct it anyway
          </button>
        </Callout>
      ) : (
        <ReplyLine reply={act.reply} done="Score corrected. Rankings recomputed." />
      )}
      <div className="aio-row">
        <Labeled label="Team asking for review">
          <select className="select" value={disputeTeam} onChange={(e) => setDisputeTeam(e.target.value)}>
            <option value="">Choose a team</option>
            {teams.map((t) => (
              <option key={t} value={t}>
                {t}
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
      <ReplyLine reply={dispute.reply} done="Recorded." />
    </Section>
  );
}
