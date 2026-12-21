import { useEffect, useState, type ReactNode } from 'react';
import {
  PLAYOFF_SAYS,
  allianceCountChoices,
  bracketView,
  defaultChoice,
  emptyPlayoffs,
  matchName,
  playoffWrites,
  promotionPreview,
  selectionRules,
  selectionView,
  teamLabel,
  type OpenArenaState,
  type SelectionRules,
  type SelectionView,
} from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { PageHeader } from '../shell/AdminGate.js';
import { Callout, EmptyState } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { get, useAction } from './allinone/client.js';
import { Labeled, ReplyLine, Section } from './allinone/parts.js';
import { BracketBoard } from './playoffs/BracketBoard.js';
import './Playoffs.css';

type Pack = Pick<SeasonPack, 'alliances' | 'playoffFormats'>;
type Act = ReturnType<typeof useAction>;

/** Alliance selection from the rankings, then the playoff bracket. */
export function PlayoffsPage({ state }: PageProps) {
  const [pack, setPack] = useState<SeasonPack | null>(null);
  const packId = state.event.settings?.seasonPackId ?? null;
  useEffect(() => {
    void get('/api/pack').then((r) => setPack(r.ok ? ((r.pack as SeasonPack | null) ?? null) : null));
  }, [packId]);
  return <PlayoffsBoard state={state} pack={pack} />;
}

/** The whole page for one state and pack, so tests render it without a server. */
export function PlayoffsBoard({ state, pack }: { state: OpenArenaState; pack: Pack | null }) {
  const act = useAction();
  const slice = state.playoffs ?? emptyPlayoffs();
  let body: ReactNode = null;
  if (state.mode.fieldMode === 'linked') {
    body = (
      <Callout>
        <p>{PLAYOFF_SAYS.linked}</p>
        <p>{PLAYOFF_SAYS.linkedTodo}</p>
      </Callout>
    );
  } else if (pack && !pack.alliances) {
    body = <EmptyState icon="teams" title={PLAYOFF_SAYS.noAlliances} />;
  } else if (pack) {
    if (slice.bracket.published) body = <Published state={state} pack={pack} act={act} />;
    else if (slice.selection.status === 'none') body = <StartPanel state={state} pack={pack} act={act} />;
    else body = <SelectionPanel state={state} act={act} />;
  }
  return (
    <>
      <PageHeader title={PLAYOFF_SAYS.title} sub={PLAYOFF_SAYS.sub} />
      {body}
      <ReplyLine reply={act.reply} onRetry={act.retry} />
    </>
  );
}

const nameOf = (state: OpenArenaState, team: string) => teamLabel(state.teams.byNumber[team]);

function TeamCell({ state, team }: { state: OpenArenaState; team: string }) {
  if (!team) return <span className="aio-muted">Not yet</span>;
  return (
    <span className="po-team">
      <span className="num">{team}</span> <span className="aio-muted po-name">{nameOf(state, team)}</span>
    </span>
  );
}

function openQualifications(state: OpenArenaState): number {
  return state.matches.order.map((k) => state.matches.byKey[k]!).filter((r) => r.match.level === 'qualification' && r.state !== 'committed' && r.state !== 'posted').length;
}

function rankingsLine(state: OpenArenaState): string {
  const asOf = state.rankings.standings?.asOfMatch;
  const record = asOf ? state.matches.byKey[asOf] : undefined;
  return asOf ? PLAYOFF_SAYS.rankingsAfter(record ? matchName(record.match) : asOf) : '';
}

function StartPanel({ state, pack, act }: { state: OpenArenaState; pack: Pack; act: Act }) {
  const standings = state.rankings.standings;
  const teams = standings?.rows.length ?? 0;
  const choices = allianceCountChoices(pack, teams);
  const def = defaultChoice(pack, teams, state.event.settings);
  const [count, setCount] = useState<number>(def?.count ?? 0);
  const [formatId, setFormatId] = useState<string>(def?.formatId ?? '');
  const [confirm, setConfirm] = useState(false);
  if (!standings?.asOfMatch || teams === 0) return <EmptyState icon="results" title={PLAYOFF_SAYS.noRankings} />;
  const choice = choices.find((c) => c.count === count) ?? choices[0];
  if (!choice) return <Callout kind="warn">{`${PLAYOFF_SAYS.tooFew(teams, 2)} ${PLAYOFF_SAYS.tooFewTodo}`}</Callout>;
  const format = choice.formats.find((f) => f.id === formatId) ?? choice.formats[0]!;
  const open = openQualifications(state);
  const asOf = state.matches.byKey[standings.asOfMatch];
  return (
    <Section title="Start alliance selection">
      <p>{rankingsLine(state)}</p>
      <div className="aio-row">
        <Labeled label="Alliances">
          <select
            className="select"
            value={String(choice.count)}
            onChange={(e) => {
              const n = Number(e.target.value);
              setCount(n);
              setFormatId(choices.find((c) => c.count === n)?.formats[0]?.id ?? '');
            }}
          >
            {choices.map((c) => (
              <option key={c.count} value={String(c.count)}>
                {c.count}
              </option>
            ))}
          </select>
        </Labeled>
        {choice.formats.length > 1 ? (
          <Labeled label="Playoff format">
            <select className="select" value={format.id} onChange={(e) => setFormatId(e.target.value)}>
              {choice.formats.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </Labeled>
        ) : (
          <p className="po-format">{format.label}</p>
        )}
      </div>
      {open > 0 ? (
        <>
          <Callout kind="warn">
            <p>{PLAYOFF_SAYS.openMatches(open)}</p>
            <p>{PLAYOFF_SAYS.openMatchesTodo(asOf ? matchName(asOf.match) : standings.asOfMatch)}</p>
          </Callout>
          <label className="po-check">
            <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> Start with qualification matches still open
          </label>
        </>
      ) : null}
      <div className="aio-actions">
        <button
          type="button"
          className="btn primary"
          disabled={act.busy || (open > 0 && !confirm)}
          onClick={() => void act.run('/api/playoffs/selection/start', { allianceCount: choice.count, formatId: format.id, confirmOpenMatches: confirm })}
        >
          Start alliance selection
        </button>
      </div>
    </Section>
  );
}

/** The alliances so far: captain and picks, with the alliance choosing marked. */
function AllianceTable({ state, view, picks, onInvite }: { state: OpenArenaState; view: SelectionView; picks: number; onInvite?: (team: string) => void }) {
  const clock = view.onClock;
  const backups = view.alliances.some((a) => a.backup);
  return (
    <div className="table-box">
      <table className="table aio po-alliances">
        <thead>
          <tr>
            <th>Alliance</th>
            <th>Captain</th>
            {Array.from({ length: picks }, (_, i) => (
              <th key={i}>{`Pick ${i + 1}`}</th>
            ))}
            {backups ? <th>Backup</th> : null}
          </tr>
        </thead>
        <tbody>
          {view.alliances.map((a) => {
            const choosing = clock?.alliance === a.alliance;
            const invitable = onInvite && clock && clock.round === 1 && a.alliance > clock.alliance;
            return (
              <tr key={a.alliance} className={choosing ? 'current' : undefined}>
                <td className="num">
                  {a.alliance} {choosing ? <span className="badge info">Choosing</span> : null}
                </td>
                <td>
                  <TeamCell state={state} team={a.captain} />
                  {invitable ? (
                    <button type="button" className="btn ghost po-invite" onClick={() => onInvite(a.captain)}>
                      Invite
                    </button>
                  ) : null}
                </td>
                {Array.from({ length: picks }, (_, i) => (
                  <td key={i}>
                    <TeamCell state={state} team={a.picks[i] ?? ''} />
                  </td>
                ))}
                {backups ? <td>{a.backup ? <TeamCell state={state} team={a.backup} /> : null}</td> : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Asks how an invited team answered, with what a captain's acceptance would do. */
export function InvitePanel({
  view,
  rules,
  seedOrder,
  team,
  onAnswer,
  onCancel,
}: {
  view: SelectionView;
  rules: SelectionRules;
  seedOrder: readonly string[];
  team: string;
  onAnswer: (response: 'accepted' | 'declined') => void;
  onCancel: () => void;
}) {
  const clock = view.onClock;
  if (!clock) return null;
  const preview = rules.captainPromotion ? promotionPreview(view, seedOrder, team) : null;
  return (
    <Callout className="po-invite-panel">
      <h3>{`Invite team ${team} to alliance ${clock.alliance}`}</h3>
      {preview ? <p>{preview}</p> : null}
      <div className="aio-actions">
        <button type="button" className="btn primary" onClick={() => onAnswer('accepted')}>
          Accepted
        </button>
        <button type="button" className="btn" onClick={() => onAnswer('declined')}>
          Declined
        </button>
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </Callout>
  );
}

function Restart({ state, act }: { state: OpenArenaState; act: Act }) {
  const [sure, setSure] = useState(false);
  const sel = (state.playoffs ?? emptyPlayoffs()).selection;
  return (
    <div className="aio-actions">
      <label className="po-check">
        <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> Start over and clear every answer
      </label>
      <button
        type="button"
        className="btn"
        disabled={!sure || act.busy}
        onClick={() => void act.run('/api/playoffs/selection/start', { restart: true, allianceCount: sel.allianceCount, formatId: sel.formatId, confirmOpenMatches: true }).then(() => setSure(false))}
      >
        Restart alliance selection
      </button>
    </div>
  );
}

function SelectionPanel({ state, act }: { state: OpenArenaState; act: Act }) {
  const slice = state.playoffs ?? emptyPlayoffs();
  const view = selectionView(slice)!;
  const rules = selectionRules(slice);
  const seedOrder = slice.selection.seedOrder;
  const [invite, setInvite] = useState<string | null>(null);
  const [fieldId, setFieldId] = useState(state.event.settings?.fields[0]?.fieldId ?? '');
  const open = slice.selection.status === 'open';
  const fields = state.event.settings?.fields ?? [];
  const answer = (response: 'accepted' | 'declined') => {
    if (!invite || !view.onClock) return;
    void act.run('/api/playoffs/selection/answer', { alliance: view.onClock.alliance, team: invite, response });
    setInvite(null);
  };
  return (
    <>
      <Section title={open ? 'Alliance selection' : 'Alliances'}>
        {open ? (
          view.stuck && view.onClock ? (
            <Callout kind="warn">
              <p>{PLAYOFF_SAYS.stuck(view.onClock.alliance)}</p>
              <p>{PLAYOFF_SAYS.stuckTodo}</p>
            </Callout>
          ) : view.onClock ? (
            <p className="po-clock">{PLAYOFF_SAYS.clock(view.onClock)}</p>
          ) : (
            <p className="po-clock">{PLAYOFF_SAYS.complete}</p>
          )
        ) : (
          <p className="po-clock">{PLAYOFF_SAYS.finished}</p>
        )}
        {invite ? <InvitePanel view={view} rules={rules} seedOrder={seedOrder} team={invite} onAnswer={answer} onCancel={() => setInvite(null)} /> : null}
        <AllianceTable state={state} view={view} picks={slice.selection.picksPerAlliance} {...(open && rules.captainPromotion ? { onInvite: setInvite } : {})} />
        <div className="aio-actions">
          <button type="button" className="btn" disabled={act.busy || (open && slice.selection.answers.length === 0)} onClick={() => void act.run('/api/playoffs/selection/undo')}>
            Undo the last answer
          </button>
          {open ? (
            <>
              <button type="button" className="btn primary" disabled={act.busy || !view.complete} onClick={() => void act.run('/api/playoffs/selection/finish')}>
                Finish alliance selection
              </button>
              {!view.complete && view.onClock ? <span className="aio-muted">{PLAYOFF_SAYS.incomplete(view.onClock.alliance)}</span> : null}
            </>
          ) : (
            <>
              {fields.length > 1 ? (
                <Labeled label="Field">
                  <select className="select" value={fieldId} onChange={(e) => setFieldId(e.target.value)}>
                    {fields.map((f) => (
                      <option key={f.fieldId} value={f.fieldId}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </Labeled>
              ) : null}
              <button type="button" className="btn primary" disabled={act.busy} onClick={() => void act.run('/api/playoffs/bracket/publish', fieldId ? { fieldId } : {})}>
                Publish the bracket
              </button>
            </>
          )}
        </div>
        <Restart state={state} act={act} />
      </Section>
      {open ? (
        <Section title="Available teams">
          <div className="table-box">
            <table className="table aio">
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Team</th>
                  <th>Name</th>
                  <th />
                  <th />
                </tr>
              </thead>
              <tbody>
                {view.available.map((t) => (
                  <tr key={t}>
                    <td className="num">{seedOrder.indexOf(t) + 1}</td>
                    <td className="num">{t}</td>
                    <td className="po-name">{nameOf(state, t)}</td>
                    <td>{view.declined.includes(t) ? <span className="badge warn">Declined</span> : null}</td>
                    <td>
                      <button type="button" className="btn ghost" disabled={act.busy || !view.onClock} onClick={() => setInvite(t)}>
                        Invite
                      </button>
                    </td>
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

function Published({ state, pack, act }: { state: OpenArenaState; pack: Pack; act: Act }) {
  const slice = state.playoffs ?? emptyPlayoffs();
  const view = bracketView(state);
  const sel = selectionView(slice);
  if (!view || !sel) return null;
  const lineups = Object.fromEntries(sel.alliances.map((a) => [a.alliance, a.lineup]));
  const behind = playoffWrites(state).length > 0;
  return (
    <>
      {behind ? (
        <Callout kind="warn">
          <p>{PLAYOFF_SAYS.behind}</p>
          <div className="aio-actions">
            <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/playoffs/bracket/publish')}>
              Update the bracket
            </button>
          </div>
        </Callout>
      ) : null}
      {view.champion !== null ? (
        <Callout kind="ok">{PLAYOFF_SAYS.champion(view.champion)}</Callout>
      ) : null}
      <Section title={`Playoff bracket: ${view.label}`}>
        <BracketBoard view={view} teams={lineups} />
      </Section>
      {view.places.length > 0 ? (
        <Section title="Places">
          <div className="table-box">
            <table className="table aio">
              <thead>
                <tr>
                  <th>Place</th>
                  <th>Alliance</th>
                  <th>Teams</th>
                </tr>
              </thead>
              <tbody>
                {view.places.map((p) => (
                  <tr key={p.alliance}>
                    <td className="num">{p.place}</td>
                    <td className="num">{p.alliance}</td>
                    <td className="num">{(lineups[p.alliance] ?? []).join(' ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      ) : null}
      <Section title="Alliances">
        <AllianceTable state={state} view={sel} picks={slice.selection.picksPerAlliance} />
      </Section>
      {pack.alliances?.backups ? <Backups state={state} view={sel} act={act} /> : null}
    </>
  );
}

function Backups({ state, view, act }: { state: OpenArenaState; view: SelectionView; act: Act }) {
  return (
    <Section title="Backup teams">
      <p>{PLAYOFF_SAYS.backupPool(view.available)}</p>
      {view.alliances.map((a) =>
        a.backup ? (
          <p key={a.alliance} className="aio-muted">
            {PLAYOFF_SAYS.backupDone(a.backup, a.replaced ?? '', a.alliance)}
          </p>
        ) : (
          <BackupRow key={a.alliance} state={state} alliance={a.alliance} lineup={a.lineup} pool={view.available} act={act} />
        ),
      )}
    </Section>
  );
}

function BackupRow({ state, alliance, lineup, pool, act }: { state: OpenArenaState; alliance: number; lineup: string[]; pool: string[]; act: Act }) {
  const [replaced, setReplaced] = useState(lineup[lineup.length - 1] ?? '');
  const [backup, setBackup] = useState(pool[0] ?? '');
  const pick = pool.includes(backup) ? backup : (pool[0] ?? '');
  return (
    <div className="aio-row">
      <strong>{`Alliance ${alliance}`}</strong>
      <Labeled label="Replace">
        <select className="select" value={replaced} onChange={(e) => setReplaced(e.target.value)}>
          {lineup.map((t) => (
            <option key={t} value={t}>
              {`${t} ${nameOf(state, t)}`.trim()}
            </option>
          ))}
        </select>
      </Labeled>
      <Labeled label="With">
        <select className="select" value={pick} onChange={(e) => setBackup(e.target.value)}>
          {pool.map((t) => (
            <option key={t} value={t}>
              {`${t} ${nameOf(state, t)}`.trim()}
            </option>
          ))}
        </select>
      </Labeled>
      <button type="button" className="btn" disabled={act.busy || !pick} onClick={() => void act.run('/api/playoffs/backup', { alliance, replaced, backup: pick })}>
        Call in the backup
      </button>
    </div>
  );
}
