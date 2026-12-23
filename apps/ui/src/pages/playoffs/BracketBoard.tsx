import { PLAYOFF_SAYS, type BracketView, type SeriesView } from '@openarena/domain';

const TONE: Record<SeriesView['status'], string> = { waiting: 'off', scheduled: 'info', onField: 'warn', decided: 'ok', tied: 'ok', notNeeded: 'off' };

/** One side of a bracket card: the alliance and its teams, or where it comes from while it waits. */
function SideRow({ series, side, lineups }: { series: SeriesView; side: 'red' | 'blue'; lineups: Record<number, string[]> }) {
  const alliance = series[side];
  const won = alliance !== null && series.winner === alliance;
  const score = series.scores ? series.scores[side] : null;
  return (
    <li className={`po-side ${side}${won ? ' won' : ''}`}>
      {alliance !== null ? (
        <>
          <span className="po-alliance">{`Alliance ${alliance}`}</span>
          <span className="po-teams num">{(lineups[alliance] ?? []).join(' ')}</span>
        </>
      ) : (
        <span className="po-from">{side === 'red' ? series.redFrom : series.blueFrom}</span>
      )}
      <span className="po-score num">{score !== null ? score : ''}</span>
      <span className="po-won">{won ? PLAYOFF_SAYS.won : ''}</span>
    </li>
  );
}

/** The playoff bracket: one column per part of the bracket, one card per bracket match. */
export function BracketBoard({ view, teams }: { view: BracketView; teams: Record<number, string[]> }) {
  return (
    <div className="po-bracket">
      {view.columns.map((col) => (
        <section key={col} className="po-column" aria-label={PLAYOFF_SAYS.columns[col]}>
          <h3 className="label">{PLAYOFF_SAYS.columns[col]}</h3>
          <ol className="po-cards">
            {view.series
              .filter((s) => s.column === col)
              .map((s) => (
                <li key={s.seriesId} className={`po-card${s.status === 'notNeeded' ? ' muted' : ''}`}>
                  <div className="po-card-head">
                    <strong>{s.title}</strong>
                    <span className={`badge ${TONE[s.status]}`}>{PLAYOFF_SAYS.status[s.status]}</span>
                  </div>
                  <ul className="po-sides">
                    <SideRow series={s} side="red" lineups={teams} />
                    <SideRow series={s} side="blue" lineups={teams} />
                  </ul>
                  {s.decidedBy ? <p className="aio-muted po-note">{s.decidedBy === 'tiebreak' ? PLAYOFF_SAYS.byTiebreak(s.criterion ?? 'a tiebreaker') : PLAYOFF_SAYS.byDisqualification}</p> : null}
                  {s.replays > 0 ? <p className="aio-muted po-note">{PLAYOFF_SAYS.replayed}</p> : null}
                </li>
              ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
