import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  funDone,
  PLAYOFF_SAYS,
  allianceCountChoices,
  allianceCountNow,
  missingManualCount,
  alliancesLeft,
  bracketView,
  allianceMembers,
  defaultChoice,
  emptyPlayoffs,
  fewestPlayoffTeams,
  matchName,
  notSeededSays,
  playoffTeamCount,
  playoffWrites,
  promotionPreview,
  selectionCanFinish,
  selectionPack,
  selectionRules,
  selectionSettings,
  selectionSeeds,
  selectionView,
  seriesTitle,
  takingPartProblem,
  teamLabel,
  type OpenArenaState,
  type SelectionRules,
  type SelectionView,
  withdrawnSeeds,
  says,
} from '@openarena/domain';
import { funToCancel } from './allinone/Fun.js';
import type { SeasonPack } from '@openarena/schemas';
import { useDesk } from '../desk.js';
import { fetchState } from '../api.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Settle } from '../shell/Settle.js';
import { Callout, EmptyState, Segmented } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { get, useAction } from './allinone/client.js';
import { Labeled, ReplyLine, Section } from './allinone/parts.js';
import { BracketBoard } from './playoffs/BracketBoard.js';
import { Lineups } from './playoffs/Lineups.js';
import { RollCall } from './playoffs/RollCall.js';
import { AllianceSettings, ClockSettings } from './playoffs/SelectionSettings.js';
import { SelectionStage } from './playoffs/SelectionStage.js';
import { Ask } from './playoffs/stage.js';
import './Playoffs.css';

type Pack = Pick<SeasonPack, 'alliances' | 'playoffFormats'>;
type Act = ReturnType<typeof useAction>;

/** Alliance selection from the rankings, then the playoff bracket. */
export function PlayoffsPage({ state }: PageProps) {
  const [pack, setPack] = useState<SeasonPack | null>(null);
  const [loaded, setLoaded] = useState(false);
  const packId = state.event.settings?.seasonPackId ?? null;
  useEffect(() => {
    setLoaded(false);
    void get('/api/pack').then((r) => {
      setPack(r.ok ? ((r.pack as SeasonPack | null) ?? null) : null);
      setLoaded(true);
    });
  }, [packId, state.event.rulesSeq]);
  return <PlayoffsBoard state={state} pack={pack} loaded={loaded} />;
}

/** No season pack to run selection from: says where to pick one. */
export function NoPack({ packId = null }: { packId?: string | null }) {
  const { go } = useDesk();
  // A season was chosen, so this version does not have it, and Settings cannot help.
  if (packId) return <EmptyState icon="results" title={says('aio.packMissing')} />;
  return (
    <EmptyState
      icon="results"
      title="Pick a season pack in Settings to run alliance selection."
      actions={
        <button type="button" className="btn" onClick={() => go('settings')}>
          Go to Settings
        </button>
      }
    />
  );
}

/** The state, read again right after a press, so the next moment is on the page at once and not at the next poll. */
function useFresh(polled: OpenArenaState, act: Act): OpenArenaState {
  const [read, setRead] = useState<OpenArenaState | null>(null);
  const { reply } = act;
  useEffect(() => {
    if (!reply) return undefined;
    let gone = false;
    fetchState().then(
      (s) => !gone && setRead(s.state),
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [reply]);
  return read && read.meta.lastSeq > polled.meta.lastSeq ? read : polled;
}

/** The whole page for one state and pack, so tests render it without a server. */
export function PlayoffsBoard({ state: polled, pack: season, loaded = true }: { state: OpenArenaState; pack: Pack | null; loaded?: boolean }) {
  const act = useAction();
  const state = useFresh(polled, act);
  const run = state.playoffs?.selection.run;
  // The season with this event's alliance size and a bracket for every number of alliances.
  const pack = season?.alliances ? selectionPack(season, { size: run?.size ?? selectionSettings(state, season).size }) : season;
  const slice = state.playoffs ?? emptyPlayoffs();
  const picking = !slice.bracket.published && (slice.selection.status === 'none' || run !== undefined);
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
    if (slice.bracket.published) body = <Published state={state} pack={pack} act={act} middle={season?.alliances?.selection?.captainInMiddle === true} />;
    else if (slice.selection.status === 'none' || run) body = <Selecting state={state} pack={pack} season={season!} act={act} />;
    else body = <SelectionPanel state={state} pack={pack} act={act} />;
  } else if (!loaded) {
    body = <p className="aio-muted">Loading the season pack.</p>;
  } else {
    body = <NoPack packId={state.event.settings?.seasonPackId} />;
  }
  return (
    <>
        <PageHeader title={PLAYOFF_SAYS.title} sub={PLAYOFF_SAYS.sub} />
        {body}
        {act.reply && picking ? (
          // The page itself shows what a press did, so only a refusal needs words here.
          act.reply.ok ? null : (
            <div className="ps-reply">
              <ReplyLine reply={act.reply} onRetry={act.retry} />
            </div>
          )
        ) : (
          <ReplyLine reply={act.reply} onRetry={act.retry} />
        )}
    </>
  );
}

const nameOf = (state: OpenArenaState, team: string) => teamLabel(state.teams.byNumber[team]);

function TeamCell({ state, team, none = 'Not yet' }: { state: OpenArenaState; team: string; none?: string }) {
  if (!team) return <span className="aio-muted">{none}</span>;
  return (
    <span className="po-team">
      <span className="num">{team}</span> <span className="aio-muted po-name" dir="auto">{nameOf(state, team)}</span>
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

interface CountPick {
  count: number;
  formatId: string;
}

/** The first of these picks whose alliance count is still offered, else the default for the teams there are now. */
export function countChoice(pack: Pack, settings: OpenArenaState['event']['settings'], played: number, present: number, picks: Array<CountPick | null | undefined>) {
  const choices = allianceCountChoices(pack, played, present);
  const offered = (p: CountPick | null | undefined) => choices.find((c) => c.count === p?.count);
  const pick = picks.find(offered) ?? defaultChoice(pack, played, settings, present);
  const choice = offered(pick);
  const format = choice ? (choice.formats.find((f) => f.id === pick?.formatId) ?? choice.formats[0]!) : null;
  return { choices, choice, format };
}

/** The alliance count and playoff format to start with, from every team that played and the ones taking part. Null when no count fits. */
function useCountChoice(state: OpenArenaState, pack: Pack, start?: CountPick) {
  const played = playoffTeamCount(state);
  const out = state.playoffs?.notPlaying ?? [];
  const teams = selectionSeeds(state).filter((t) => !out.includes(t)).length;
  // Null until the desk picks one: marking a team out changes which counts are offered.
  const [picked, setPicked] = useState<CountPick | null>(null);
  const { choices, choice, format } = countChoice(pack, state.event.settings, played, teams, [picked, start]);
  const pickCount = (n: number) => setPicked({ count: n, formatId: '' });
  const setFormatId = (formatId: string) => setPicked({ count: choice?.count ?? 0, formatId });
  const present = Math.min(teams, played);
  return { teams: present, played, marked: out.length > 0, manualCount: missingManualCount(pack, present), choices, choice, format, pickCount, setFormatId };
}

/** Says what to do when no alliance count has enough teams. */
function TooFew({ c, pack }: { c: ReturnType<typeof useCountChoice>; pack: Pack }) {
  const need = fewestPlayoffTeams(pack, c.played) ?? 0;
  return (
    <Callout kind="warn">
      <p>{PLAYOFF_SAYS.tooFewForAny(c.teams, need)}</p>
      <p>{c.marked && c.played >= need ? PLAYOFF_SAYS.tooFewMarkedTodo : PLAYOFF_SAYS.tooFewForAnyTodo}</p>
    </Callout>
  );
}

function CountPicker({ c }: { c: ReturnType<typeof useCountChoice> }) {
  const { choices, choice, format, manualCount } = c;
  if (!choice || !format) return null;
  return (
    <>
    <div className="aio-row">
      <Labeled label="Alliances">
        <select className="select" value={String(choice.count)} onChange={(e) => c.pickCount(Number(e.target.value))}>
          {choices.map((x) => (
            <option key={x.count} value={String(x.count)}>
              {x.count}
            </option>
          ))}
        </select>
      </Labeled>
      {choice.formats.length > 1 ? (
        <Labeled label="Playoff format">
          <select className="select" value={format.id} onChange={(e) => c.setFormatId(e.target.value)}>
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
    {manualCount ? <p>{PLAYOFF_SAYS.manualCount(c.teams, manualCount)}</p> : null}
    </>
  );
}

/** Marks a team not taking part in the playoffs, and brings one back, while its slot does not matter yet. */
function TakingPart({ state, act }: { state: OpenArenaState; act: Act }) {
  const slice = state.playoffs ?? emptyPlayoffs();
  const out = slice.notPlaying ?? [];
  const free = selectionSeeds(state).filter((t) => takingPartProblem(slice, t, false) === null);
  const [chosen, setChosen] = useState('');
  const team = free.includes(chosen) ? chosen : '';
  const set = (t: string, takingPart: boolean) => void act.run('/api/playoffs/selection/taking-part', { team: t, takingPart });
  const named = (t: string) => `${t} ${nameOf(state, t)}`.trim();
  const withdrawn = withdrawnSeeds(state);
  return (
    <Section title="Teams not taking part">
      <p>{PLAYOFF_SAYS.outNote}</p>
      {withdrawn.length > 0 ? <p>{PLAYOFF_SAYS.withdrawnList(withdrawn)}</p> : null}
      <div className="aio-row">
        <Labeled label="Team">
          <select className="select" value={team} onChange={(e) => setChosen(e.target.value)}>
            <option value="">Choose a team</option>
            {free.map((t) => (
              <option key={t} value={t}>
                {named(t)}
              </option>
            ))}
          </select>
        </Labeled>
        <button type="button" className="btn" disabled={act.busy || !team} onClick={() => set(team, false)}>
          Mark not taking part
        </button>
      </div>
      <Settle on={out.join()}>
      {out.map((t) => {
        const problem = takingPartProblem(slice, t, true);
        return (
          <div key={t} className="aio-row">
            <strong>{named(t)}</strong>
            <button type="button" className="btn" aria-label={`Bring back team ${t}`} disabled={act.busy || problem !== null} onClick={() => set(t, true)}>
              Bring back
            </button>
            {problem ? <span className="aio-muted">{problem === PLAYOFF_SAYS.notInRankings(t) ? notSeededSays(state, t) : problem}</span> : null}
          </div>
        );
      })}
      </Settle>
    </Section>
  );
}

type Tab = 'main' | 'alliances' | 'clock';

/** Roll call and the picks, with the settings of the alliances and of the pick clock beside them. */
function Selecting({ state, pack, season, act }: { state: OpenArenaState; pack: Pack; season: Pack; act: Act }) {
  const [tab, setTab] = useState<Tab>('main');
  const standings = state.rankings.standings;
  const none = state.playoffs?.selection.status === 'none' || !state.playoffs;
  if (none && (!standings?.asOfMatch || standings.rows.length === 0)) return <EmptyState icon="results" title={PLAYOFF_SAYS.noRankings} />;
  return (
    <>
      <div className="ps-tabs">
        <Segmented<Tab>
          label="Part of alliance selection"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'main', label: none ? 'Roll call' : 'Selection' },
            { value: 'alliances', label: 'Alliances' },
            { value: 'clock', label: 'Pick clock' },
          ]}
        />
      </div>
      {tab === 'alliances' ? (
        <AllianceSettings state={state} pack={season} act={act} />
      ) : tab === 'clock' ? (
        <ClockSettings state={state} pack={season} act={act} />
      ) : none ? (
        <StartPanel state={state} season={season} act={act} />
      ) : (
        <Running state={state} season={season} act={act} />
      )}
    </>
  );
}

function StartPanel({ state, season, act }: { state: OpenArenaState; season: Pack; act: Act }) {
  const standings = state.rankings.standings!;
  const [confirm, setConfirm] = useState(false);
  const [formatId, setFormatId] = useState('');
  const { count, formats, formatId: first, problem } = allianceCountNow(state, season);
  const withdrawn = withdrawnSeeds(state);
  const open = openQualifications(state);
  const asOf = state.matches.byKey[standings.asOfMatch ?? ''];
  const picked = formats.find((f) => f.id === formatId)?.id ?? first;
  const fun = Object.keys(state.matches.onField).map((f) => funToCancel(state, f)).find((r) => r && !funDone(r));
  return (
    <>
      {fun ? <Callout kind="warn">{`${matchName(fun.match)} is loaded. Starting the selection cancels it.`}</Callout> : null}
      {withdrawn.length > 0 ? <p>{PLAYOFF_SAYS.withdrawnList(withdrawn)}</p> : null}
      {problem ? (
        <Callout kind="warn">
          <p>{problem[0]}</p>
          <p>{problem[1]}</p>
        </Callout>
      ) : null}
      {formats.length > 1 ? (
        <Labeled label="Playoff format">
          <select className="select" value={picked ?? ''} onChange={(e) => setFormatId(e.target.value)}>
            {formats.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </Labeled>
      ) : null}
      <RollCall
        state={state}
        pack={season}
        act={act}
        count={count}
        ready={problem === null && picked !== null && (open === 0 || confirm)}
        onStart={() => void act.run('/api/playoffs/selection/start', { allianceCount: count, formatId: picked, confirmOpenMatches: confirm, ...(fun ? { cancelFun: true } : {}) })}
        warn={
          open > 0 ? (
            <Callout kind="warn">
              <p>{PLAYOFF_SAYS.openMatches(open)}</p>
              <label className="po-check">
                <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> Start with qualification matches still open. Captains come from the rankings after {asOf ? matchName(asOf.match) : standings.asOfMatch}.
              </label>
            </Callout>
          ) : undefined
        }
      />
    </>
  );
}

/** Publishing the bracket is final, so it asks first. */
export function PublishBracket({ className, label, fieldId, act }: { className: string; label: string; fieldId: string; act: Act }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" className={className} disabled={act.busy} onClick={() => setAsking(true)}>
        {label}
      </button>
      {asking ? (
        <Ask
          title="Publish the bracket?"
          lines={[
            ['send', 'The first playoff matches are scheduled.'],
            ['warn', 'This cannot be undone. Selection cannot be reopened, and no team can be put back.'],
          ]}
          yes="YES, PUBLISH IT"
          onNo={() => setAsking(false)}
          onYes={() => {
            setAsking(false);
            void act.run('/api/playoffs/bracket/publish', fieldId ? { fieldId } : {});
          }}
        />
      ) : null}
    </>
  );
}

/** The picks, then the finished alliances with the way to the bracket. */
function Running({ state, season, act }: { state: OpenArenaState; season: Pack; act: Act }) {
  const { selection } = state.playoffs;
  const fields = state.event.settings?.fields ?? [];
  const [fieldId, setFieldId] = useState(fields[0]?.fieldId ?? '');
  // The captains came from the rankings as they stood at the start; a correction since then can leave them out of date.
  const reseeded = selectionSeeds(state).join(' ') !== selection.seedOrder.join(' ');
  return (
    <>
      {reseeded ? (
        <Callout kind="warn">
          <p>{PLAYOFF_SAYS.seedsChanged}</p>
          <p>{PLAYOFF_SAYS.seedsChangedTodo}</p>
        </Callout>
      ) : null}
      <SelectionStage
        state={state}
        pack={season}
        act={act}
        onUndoFinal={
          <>
            {fields.length > 1 ? (
              <select className="select" aria-label="Field" value={fieldId} onChange={(e) => setFieldId(e.target.value)}>
                {fields.map((f) => (
                  <option key={f.fieldId} value={f.fieldId}>
                    {f.label}
                  </option>
                ))}
              </select>
            ) : null}
            <button type="button" disabled={act.busy} onClick={() => void act.run('/api/playoffs/selection/undo', { supersedes: state.playoffs.selection.finalEventId })}>
              REOPEN SELECTION
            </button>
            <PublishBracket className="go" label="PUBLISH THE BRACKET" fieldId={fieldId} act={act} />
          </>
        }
      />
    </>
  );
}

/** The alliances so far: captain and picks, with the alliance choosing marked. */
function AllianceTable({ state, view, picks, open = false, onInvite }: { state: OpenArenaState; view: SelectionView; picks: number; open?: boolean; onInvite?: (team: string) => void }) {
  const clock = open ? view.onClock : null;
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
                    <button type="button" className="btn small po-invite" aria-label={`Invite team ${a.captain}`} onClick={() => onInvite(a.captain)}>
                      Invite
                    </button>
                  ) : null}
                </td>
                {Array.from({ length: picks }, (_, i) => (
                  <td key={i}>
                    <TeamCell state={state} team={a.picks[i] ?? ''} none={open ? 'Not yet' : 'No team'} />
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
  const head = useRef<HTMLHeadingElement>(null);
  // The Invite button may be far down the list: bring the answer into view and move focus to it.
  useEffect(() => {
    const el = head.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: 'nearest' });
  }, [team]);
  if (!clock) return null;
  const preview = rules.captainPromotion ? promotionPreview(view, seedOrder, team) : null;
  return (
    <Callout className="po-invite-panel">
      <h3 ref={head} tabIndex={-1}>{`Invite team ${team} to alliance ${clock.alliance}`}</h3>
      {preview ? <p>{preview}</p> : null}
      <Settle on={team}>
        <div className="aio-actions">
          <button type="button" className="btn primary" onClick={() => onAnswer('accepted')}>
            Accepted
          </button>
          <button type="button" className="btn" onClick={() => onAnswer('declined')}>
            Declined
          </button>
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </Settle>
    </Callout>
  );
}

/** Starts selection over, with the alliance count and format chosen again (fewer alliances when selection got stuck). */
function Restart({ state, pack, act }: { state: OpenArenaState; pack: Pack; act: Act }) {
  const [sure, setSure] = useState(false);
  const sel = (state.playoffs ?? emptyPlayoffs()).selection;
  const c = useCountChoice(state, pack, { count: sel.allianceCount, formatId: sel.formatId ?? '' });
  return (
    <>
      <div className="aio-actions">
        <label className="po-check">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> Start over and clear every answer
        </label>
      </div>
      {sure ? c.choice ? <CountPicker c={c} /> : <TooFew c={c} pack={pack} /> : null}
      <div className="aio-actions">
        <button
          type="button"
          className="btn"
          disabled={!sure || act.busy || !c.choice || !c.format}
          onClick={() => void act.run('/api/playoffs/selection/start', { restart: true, allianceCount: c.choice!.count, formatId: c.format!.id, confirmOpenMatches: true }).then(() => setSure(false))}
        >
          Restart alliance selection
        </button>
      </div>
    </>
  );
}

function SelectionPanel({ state, pack, act }: { state: OpenArenaState; pack: Pack; act: Act }) {
  const slice = state.playoffs ?? emptyPlayoffs();
  const view = selectionView(slice)!;
  const rules = selectionRules(slice);
  const seedOrder = slice.selection.seedOrder;
  const [invite, setInvite] = useState<string | null>(null);
  const [fieldId, setFieldId] = useState(state.event.settings?.fields[0]?.fieldId ?? '');
  const open = slice.selection.status === 'open';
  const fields = state.event.settings?.fields ?? [];
  const canFinish = selectionCanFinish(view, rules);
  const answer = (response: 'accepted' | 'declined') => {
    if (!invite || !view.onClock) return;
    void act.run('/api/playoffs/selection/answer', { alliance: view.onClock.alliance, team: invite, response });
    setInvite(null);
  };
  // The captains came from the rankings as they stood at the start; a correction since then can leave them out of date.
  const reseeded = selectionSeeds(state).join(' ') !== seedOrder.join(' ');
  return (
    <>
      {reseeded ? (
        <Callout kind="warn">
          <p>{PLAYOFF_SAYS.seedsChanged}</p>
          <p>{PLAYOFF_SAYS.seedsChangedTodo}</p>
        </Callout>
      ) : null}
      <Section title={open ? 'Alliance selection' : 'Alliances'}>
        {open ? (
          view.stuck && view.onClock ? (
            <Callout kind="warn">
              {canFinish ? (
                <p>{PLAYOFF_SAYS.shortAlliance(view.onClock.alliance)}</p>
              ) : (
                <>
                  <p>{PLAYOFF_SAYS.stuck(view.onClock.alliance)}</p>
                  <p>{PLAYOFF_SAYS.stuckTodo}</p>
                </>
              )}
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
        <AllianceTable state={state} view={view} picks={slice.selection.picksPerAlliance} open={open} {...(open && rules.captainPromotion ? { onInvite: setInvite } : {})} />
        <Settle on={open}>
        <div className="aio-actions">
          <button type="button" className="btn" disabled={act.busy || (open && slice.selection.answers.length === 0)} onClick={() => void act.run('/api/playoffs/selection/undo', { supersedes: open ? slice.selection.answers.at(-1)?.eventId : slice.selection.finalEventId })}>
            {open ? 'Undo the last answer' : 'Reopen alliance selection'}
          </button>
          {open ? (
            <>
              <button type="button" className="btn primary" disabled={act.busy || !canFinish} onClick={() => void act.run('/api/playoffs/selection/finish')}>
                Finish alliance selection
              </button>
              {!canFinish && view.onClock ? <span className="aio-muted">{PLAYOFF_SAYS.incomplete(view.onClock.alliance)}</span> : null}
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
              <PublishBracket className="btn primary" label="Publish the bracket" fieldId={fieldId} act={act} />
            </>
          )}
        </div>
        </Settle>
        <Restart state={state} pack={pack} act={act} />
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
                  <th>
                    <span className="sr-only">Status</span>
                  </th>
                  <th className="actions">
                    <span className="sr-only">Invite</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {view.available.map((t) => (
                  <tr key={t}>
                    <td className="num">{seedOrder.indexOf(t) + 1}</td>
                    <td className="num">{t}</td>
                    <td className="po-name">{nameOf(state, t)}</td>
                    <td>{view.declined.includes(t) ? <span className="badge warn">Declined</span> : null}</td>
                    <td className="actions">
                      <button
                        type="button"
                        className="btn small"
                        aria-label={`Invite team ${t}`}
                        disabled={act.busy || !view.onClock || (rules.declinedCannotBePicked && view.declined.includes(t))}
                        onClick={() => setInvite(t)}
                      >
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
      {open ? <TakingPart state={state} act={act} /> : null}
    </>
  );
}

function Published({ state, pack, act, middle }: { state: OpenArenaState; pack: Pack; act: Act; middle: boolean }) {
  const slice = state.playoffs ?? emptyPlayoffs();
  const view = bracketView(state);
  const sel = selectionView(slice);
  if (!view || !sel) return null;
  const lineups = Object.fromEntries(sel.alliances.map((a) => [a.alliance, allianceMembers(a)]));
  const writes = playoffWrites(state);
  const behind = writes.length > 0;
  // Only an earlier version schedules a final the bracket does not need, and only a match off the field after a correction waits for an earlier one.
  // With anything else to write, a result was not followed.
  const drops = writes.flatMap((w) => (w.kind === 'drop' && writes.every((x) => x.kind === 'drop') ? [w] : []));
  const waits = drops.filter((w) => w.undecided);
  const titles = (waits.length > 0 ? waits : drops).map((w) => seriesTitle(slice.bracket.format!, w.seriesId));
  return (
    <>
      {behind ? (
        <Callout kind="warn">
          <p>{titles.length === 0 ? PLAYOFF_SAYS.behind : waits.length > 0 ? PLAYOFF_SAYS.waitsForEarlier(titles) : PLAYOFF_SAYS.extraFinal(titles)}</p>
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
        {view.champion === null ? <p className="aio-muted">{PLAYOFF_SAYS.rest}</p> : null}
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
      {slice.selection.run && view.champion === null ? (
        <Section title="Who plays the next match">
          <Lineups state={state} act={act} middle={middle} />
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
  // A team that said no cannot come in as a backup, so it is not offered (the core refuses it where selection runs step by step).
  const pool = state.playoffs.selection.run ? view.available.filter((t) => !view.declined.includes(t)) : view.available;
  const bracket = bracketView(state);
  const left = bracket ? alliancesLeft(bracket) : new Set<number | null>();
  const rows = view.alliances.filter((a) => a.backup || left.has(a.alliance));
  if (rows.length === 0) return null;
  return (
    <Section title="Backup teams">
      {left.size > 0 ? <p>{PLAYOFF_SAYS.backupPool(pool)}</p> : null}
      {/* A backup that is in has no button, so the next alliance comes up where it stood. */}
      <Settle on={pool.join()}>
      {rows.map((a) =>
        a.backup ? (
          <p key={a.alliance} className="aio-muted">
            {PLAYOFF_SAYS.backupDone(a.backup, a.replaced ?? '', a.alliance)}
          </p>
        ) : (
          <BackupRow key={a.alliance} state={state} alliance={a.alliance} lineup={a.lineup} pool={pool} act={act} />
        ),
      )}
      </Settle>
    </Section>
  );
}

function BackupRow({ state, alliance, lineup, pool, act }: { state: OpenArenaState; alliance: number; lineup: string[]; pool: string[]; act: Act }) {
  const [replaced, setReplaced] = useState(lineup[lineup.length - 1] ?? '');
  const [backup, setBackup] = useState(pool[0] ?? '');
  const pick = pool.includes(backup) ? backup : (pool[0] ?? '');
  return (
    <div className="aio-row backup">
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
