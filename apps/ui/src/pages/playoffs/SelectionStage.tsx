import { useState, type ReactNode } from 'react';
import { clockNow, runView, selectionSettings, type OpenArenaState, type RunTeam, type RunView, type SelectionRun } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { useKept } from '../../lib/kept.js';
import { useNow, type useAction } from '../allinone/client.js';
import { AllianceRows, Ask, Ico, Side, TeamPicker, list, mmss } from './stage.js';
import { Settle, useSettling } from '../../shell/Settle.js';

type Pack = Pick<SeasonPack, 'alliances' | 'playoffFormats'>;
type Dialog = { kind: 'skip' | 'give' | 'restart' | 'noTeam' | 'captainGone' | 'invitedGone' | 'undoOther' } | { kind: 'isHere'; team: RunTeam };

const S = '/api/playoffs/selection/';

/** "Alliance 8 plays with 2 teams", one line for each number of teams. */
function shortLines(v: RunView, passed: readonly number[]): string[] {
  const by = new Map<number, number[]>();
  for (const a of passed) by.set(v.alliances[a - 1]!.length, [...(by.get(v.alliances[a - 1]!.length) ?? []), a]);
  return [...by].map(([n, on]) => `${on.length > 1 ? `Alliances ${list(on)} play` : `Alliance ${on[0]} plays`} with ${n} team${n === 1 ? '' : 's'}`);
}

/** The desk while alliances pick: one press at a time, every press checked by the core. */
export function SelectionStage({ state, pack, act, onUndoFinal }: { state: OpenArenaState; pack: Pack; act: ReturnType<typeof useAction>; onUndoFinal?: ReactNode }) {
  const { selection } = state.playoffs;
  const run = selection.run as SelectionRun;
  const seeds = selection.seedOrder;
  const now = useNow(200);
  /** The steps pressed in this window. To take back one of another desk, UNDO asks first. */
  const [mine, setMine] = useKept<string[]>(`selectionMine|${selection.startedEventId}`, () => []);
  /** `rev`: the step it was opened on. Another desk's step meanwhile makes its answer an old press, which the core refuses. */
  const [dialog, setDialog] = useState<(Dialog & { rev: number }) | null>(null);
  const s = selectionSettings(state, pack);
  const v = runView(seeds, run);
  const c = clockNow(run.clock, now);
  const settling = useSettling(`${run.rev} ${c.mode}`);
  const final = selection.status === 'final';
  const send = (path: string, body: Record<string, unknown> = {}) => {
    if (act.busy || settling()) return;
    setDialog(null);
    void act.run(`${S}${path}`, { ...body, rev: dialog?.rev ?? run.rev }).then((r) => {
      const id = (r.result as { stepId?: string } | undefined)?.stepId;
      if (r.ok && id) setMine((m) => [...m, id]);
    });
  };
  const clock = (action: string, more: object = {}) => send('clock', { action, ...more });
  const step = (action: string, more: object = {}) => send('step', { action, ...more });
  const ask = (d: Dialog) => {
    if (!act.busy && !settling()) setDialog({ ...d, rev: run.rev });
  };
  const nameOf = (team: string) => state.teams.byNumber[team]?.displayName ?? '';
  const own = v.now > 0 ? v.alliances[v.now - 1]! : [];
  const who = `ALLIANCE ${v.now}`;
  const upNow = c.mode === 'run' && c.leftMs === 0;
  /** BACK TO 0:45 stood where SKIP stands now, so SKIP waits two seconds. */
  const justUp = upNow && now - Date.parse(run.clock.at) - run.clock.leftMs - (run.clock.autoMs ?? 0) < 2000;
  const full = mmss((s.pickSec[v.round - 1] ?? 0) * 1000);
  const give = v.best ? `GIVE THEM ${v.best.team}` : '';
  const last = run.steps.at(-1);
  const restart = (
    <button type="button" className="wide line" onClick={() => ask({ kind: 'restart' })}>
      RESTART SELECTION
    </button>
  );
  const notHere = v.leave && !run.invite ? (
    <button type="button" className="ps-gone" onClick={() => ask({ kind: 'captainGone' })}>
      CAPTAIN NOT HERE
    </button>
  ) : null;
  const happened = last ? (
    <h2 className={`ps-said${last.kind === 'join' || last.kind === 'here' ? '' : ' warned'}`}>
      <Ico n={last.kind === 'join' || last.kind === 'here' ? 'check' : last.kind === 'skip' || last.kind === 'notReady' ? 'skip' : 'x'} />
      {v.last.replace(/JOINS (\d+)$/, 'JOINS ALLIANCE $1')}
    </h2>
  ) : (
    <h2>ROUND 1 STARTS</h2>
  );
  const holdRow = (
    <span className="wide row3">
      <button type="button" disabled={c.leftMs === 0} onClick={() => clock(c.mode === 'hold' ? 'go' : 'hold')}>
        {c.mode === 'hold' ? 'GO ON' : 'HOLD'}
      </button>
      <button type="button" onClick={() => clock('more', { minutes: 2 })}>
        +2 MIN
      </button>
      <button type="button" onClick={() => clock('more', { minutes: 5 })}>
        +5 MIN
      </button>
    </span>
  );
  const big = (text: string, onClick: () => void, sub = '', cls = '') => (
    <button type="button" className={`ps-big ${cls}`} onClick={onClick}>
      <b>{text}</b>
      {sub ? <small>{sub}</small> : null}
    </button>
  );
  const pick = <TeamPicker key={run.rev} v={v} onTap={(team) => send('invite', { team })} onGone={(team) => ask({ kind: 'isHere', team })} />;

  let side: ReactNode;
  let right: ReactNode;
  if (v.done) {
    const picks = v.alliances.reduce((n, a) => n + a.length - 1, 0);
    const spare = v.list.filter((t) => !t.st).slice(0, 8);
    side = (
      <Side top={`${picks} PICKS MADE`} who={final ? 'ALLIANCES SET' : 'ALL DONE'} mid={<span className="ps-ok"><Ico n="check" /></span>}>
        {restart}
      </Side>
    );
    right = (
      <>
        <div className="ps-head">
          <h2>THE ALLIANCES</h2>
        </div>
        <AllianceRows v={v} />
        {selection.backupsAllowed && spare.length > 0 ? (
          <div className="ps-spare">
            <span className="ps-lab">BACKUP TEAMS, IN THIS ORDER</span>
            {spare.map((t) => (
              <b key={t.team}>
                <i>{t.rank}</i>
                {t.team}
              </b>
            ))}
          </div>
        ) : null}
      </>
    );
  } else if (run.invite) {
    const team = run.invite.team;
    const cap = v.caps.find((x) => x.team === team);
    const then = cap ? runView(seeds, run, [{ kind: 'join', team, alliance: v.now }]) : null;
    const timed = run.invite.clock.mode !== 'off';
    const rank = seeds.indexOf(team) + 1;
    const name = nameOf(team);
    side = <Side top={v.asked ? 'ASKED AGAIN' : timed ? `ROUND ${v.round}, NOW PICKING` : 'NOW PICKING'} who={who} own={own} {...(timed ? { clock: c, note: 'CLOCK STOPPED' } : {})} />;
    right = (
      <>
        <div className="ps-head">
          <h2>{cap ? `ALLIANCE ${v.now} INVITES CAPTAIN ${cap.alliance}` : `ALLIANCE ${v.now} INVITES`}</h2>
        </div>
        <div className={`ps-invited${then ? ' low' : ''}`}>
          <b>{team}</b>
          <span>{name ? `${name}, rank ${rank}` : `Rank ${rank}`}</span>
          {cap?.was && pack.alliances?.selection?.skippedCaptains === false ? (
            <em>
              <Ico n="warn" />
              Official rule: not a valid pick
            </em>
          ) : null}
        </div>
        {then && cap ? (
          <div className="ps-ups">
            <span className="ps-lab">IF THEY JOIN</span>
            {then.alliances.map((a, i) => (i + 1 >= cap.alliance ? (
              <span key={i}>
                <b>{i + 1}</b>
                {a[0]}
                <em className="ps-moved">{i + 1 === v.count ? 'NEW' : <Ico n="rise" />}</em>
              </span>
            ) : null))}
          </div>
        ) : null}
        <div className="ps-yesno">
          <button type="button" className="yes" onClick={() => step('joins')}>
            <b>JOINS</b>
          </button>
          <button type="button" className="no" onClick={() => step('saysNo')}>
            <b>SAYS NO</b>
            <small>{`${cap ? 'Stays captain. ' : ''}${timed ? `Clock ${cap ? 'at' : 'starts again at'} ${full}` : 'Pick again now'}`}</small>
          </button>
        </div>
        <div className="ps-other">
          <button type="button" onClick={() => step('wrongTap')}>
            <b>WRONG TAP</b>
            <small>{timed ? 'Time comes back' : 'Back to the teams'}</small>
          </button>
          {timed ? (
            <button type="button" onClick={() => step('doesNotCount')}>
              <b>DOES NOT COUNT</b>
              <small>The clock kept running</small>
            </button>
          ) : null}
          <button type="button" onClick={() => (cap ? ask({ kind: 'invitedGone' }) : step('notHere'))}>
            <b>NOT HERE</b>
            <small>{timed ? 'Out. Time comes back' : 'Out of the playoffs'}</small>
          </button>
        </div>
      </>
    );
  } else if (v.none) {
    const passed = runView(seeds, run, [{ kind: 'noTeam', alliance: v.now }]).passed;
    side = (
      <Side tone="wait" top={`ROUND ${v.round}, NEXT`} who={who} own={own}>
        {restart}
      </Side>
    );
    right = (
      <>
        <div className="ps-head">{happened}</div>
        <AllianceRows v={v} next={v.now} short={passed.length > 1 ? passed : []} />
        {v.list.length > 0 ? (
          <div className="ps-line">
            {v.list.map((t) => (
              <button key={t.team} type="button" className="ps-tile off" disabled={t.st !== 'gone'} onClick={() => ask({ kind: 'isHere', team: t })}>
                <s>{t.team}</s>
                <small>{t.st === 'gone' ? 'NOT HERE' : 'SAID NO'}</small>
              </button>
            ))}
          </div>
        ) : null}
        {big('NO TEAM LEFT', () => ask({ kind: 'noTeam' }), shortLines(v, passed).join('. '))}
      </>
    );
  } else if (c.mode === 'break' || c.mode === 'hold') {
    const over = c.leftMs === 0;
    side = (
      <Side tone={over ? 'up' : ''} top="BREAK BEFORE" who={`ROUND ${v.round}`} clock={c} note={over ? 'BREAK IS OVER' : c.mode === 'hold' ? 'ON HOLD' : undefined}>
        {holdRow}
        {restart}
      </Side>
    );
    right = (
      <>
        <div className="ps-head">{happened}</div>
        <AllianceRows v={v} next={v.now} cols={Math.min(v.size, v.round + 1)} />
        {over ? big(`ASK ALLIANCE ${v.now}`, () => clock('endBreak'), `Starts the clock at ${full}`) : big('END BREAK', () => clock('endBreak'), `Then alliance ${v.now}`, 'out')}
      </>
    );
  } else if (c.mode === 'next' || c.mode === 'ask') {
    const again = c.mode === 'ask';
    side = (
      <Side tone="wait" top={again ? 'SKIPPED BEFORE' : `ROUND ${v.round}, NEXT`} who={who} own={own} ownButton={notHere} {...(again ? {} : { clock: c, note: c.startsInMs !== null ? `STARTS IN ${mmss(c.startsInMs)}` : 'CLOCK NOT STARTED' })}>
        {restart}
      </Side>
    );
    right = (
      <>
        <div className="ps-head">{happened}</div>
        <AllianceRows v={v} next={v.now} cols={Math.min(v.size, v.round + 1)} />
        {again ? big(`ASK ALLIANCE ${v.now} AGAIN`, () => clock('start'), v.then ? `Then alliance ${v.then}` : '') : big(c.startsInMs !== null ? 'START NOW' : 'START CLOCK', () => clock('start'))}
      </>
    );
  } else if (c.mode === 'off') {
    const kind = v.everyone || v.lastOne ? 'give' : 'skip';
    side = (
      <Side top={v.everyone ? 'LAST CHANCE' : v.asked ? 'ASKED AGAIN' : 'NOW PICKING'} who={who} own={own} ownButton={notHere}>
        {v.asked && !v.everyone ? (
          <button type="button" className="wide tall" onClick={() => step('notReady')}>
            NOT READY YET
          </button>
        ) : (
          <button type="button" className="wide tall" onClick={() => ask({ kind })}>
            {kind === 'give' ? give : `SKIP ALLIANCE ${v.now}`}
            {kind === 'give' ? <small>Highest rank left</small> : null}
          </button>
        )}
        {v.asked ? null : restart}
      </Side>
    );
    right = pick;
  } else {
    const paused = c.mode === 'pause';
    side = (
      <Side
        tone={upNow ? 'up' : ''}
        top={`ROUND ${v.round}, ${v.lastOne ? 'LAST PICK' : 'NOW PICKING'}`}
        who={who}
        own={own}
        ownButton={notHere}
        clock={c}
        {...(upNow ? { note: 'TIME IS UP' } : paused ? { note: <mark>PAUSED</mark> } : {})}
      >
        {upNow ? (
          <>
            <button type="button" className="wide" onClick={() => clock('more15')}>
              <Ico n="plus" />
              0:15
            </button>
            <button type="button" className="wide tall" disabled={justUp} onClick={() => (v.lastOne ? ask({ kind: 'give' }) : step('skip'))}>
              {v.lastOne ? give : `SKIP ALLIANCE ${v.now}`}
              {v.lastOne ? <small>Highest rank left</small> : null}
            </button>
          </>
        ) : paused ? (
          <>
            <button type="button" className="wide tall go" onClick={() => clock('go')}>
              GO ON
            </button>
            <button type="button" className="wide" onClick={() => clock('full')}>{`BACK TO ${full}`}</button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => clock('pause')}>
              <Ico n="pause" />
              PAUSE
            </button>
            <button type="button" onClick={() => clock('more15')}>
              <Ico n="plus" />
              0:15
            </button>
            <button type="button" className="wide" onClick={() => clock('full')}>{`BACK TO ${full}`}</button>
          </>
        )}
      </Side>
    );
    right = pick;
  }

  const waits = v.wait.filter((a) => !v.asked || a !== v.now);
  const later = waits.length > 2 ? `${waits.join(', ')} PICK LATER` : waits.length > 1 ? `ALLIANCES ${waits[0]}, THEN ${waits[1]} PICK LATER` : waits.length > 0 ? `ALLIANCE ${waits[0]} PICKS LATER` : '';
  return (
    <div className="ps">
      <div className="ps-stage">
        {side}
        <div className="ps-right">{right}</div>
      </div>
      <footer className="ps-foot">
        <span>{final ? 'THE ALLIANCES ARE SET' : v.done ? 'CHECK EVERY NUMBER' : `${v.left} TEAMS LEFT`}</span>
        {later ? (
          <span className="late">
            <Ico n="clock" />
            {later}
          </span>
        ) : null}
        <span className="end">
          {final ? (
            <Settle on="final">{onUndoFinal}</Settle>
          ) : (
            <>
              {last && !run.invite ? (
                <button type="button" onClick={() => (last.eventId && mine.includes(last.eventId) ? send('undo') : ask({ kind: 'undoOther' }))}>
                  <Ico n="undo" />
                  {`UNDO: ${v.last}`}
                </button>
              ) : null}
              {v.done ? (
                <button type="button" className="go" onClick={() => send('finish')}>
                  FINISH
                </button>
              ) : null}
            </>
          )}
        </span>
      </footer>
      {dialog ? <StageDialog d={dialog} v={v} run={run} seeds={seeds} own={!s.clockOn} give={give} onNo={() => setDialog(null)} step={step} onRestart={() => send('restart')} onUndo={() => send('undo')} /> : null}
    </div>
  );
}

function StageDialog({ d, v, run, seeds, own, give, onNo, step, onRestart, onUndo }: { d: Dialog; v: RunView; run: SelectionRun; seeds: string[]; own: boolean; give: string; onNo: () => void; step: (action: string, more?: object) => void; onRestart: () => void; onUndo: () => void }) {
  if (d.kind === 'undoOther')
    return <Ask title="Take back what another desk did?" lines={[['undo', v.last ?? 'The last step'], ['warn', 'It was not pressed in this window. Ask that desk first.']]} yes="TAKE IT BACK" danger onNo={onNo} onYes={onUndo} />;
  if (d.kind === 'restart')
    return <Ask title="Start selection again?" lines={[['x', 'Every pick is taken back.'], ['check', 'Roll call and settings open again.']]} yes="TAKE BACK ALL PICKS" danger onNo={onNo} onYes={onRestart} />;
  if (d.kind === 'skip')
    return <Ask title={`Skip alliance ${v.now}?`} lines={[['send', `Alliance ${v.now} is asked again later.`], ['warn', "No time ran out. This is your event's own rule."]]} yes="YES, SKIP IT" onNo={onNo} onYes={() => step('skip')} />;
  if (d.kind === 'give' && v.best)
    return (
      <Ask
        title={`Give ${v.best.team} to alliance ${v.now}?`}
        lines={[['check', `Rank ${v.best.rank}, the highest team left.`], ...(own ? ([['warn', "The game manual has no such rule. This is your event's own rule."]] as Array<['warn', string]>) : v.lastOne ? ([['send', `This ends round ${v.round}.`]] as Array<['send', string]>) : [])]}
        yes={`YES, GIVE ${v.best.team}`}
        onNo={onNo}
        onYes={() => step('give')}
      />
    );
  if (d.kind === 'isHere')
    return <Ask title={`Is team ${d.team.team} here now?`} lines={[['check', `Rank ${d.team.rank}. Captains can invite it again.`], ['warn', 'Official: only if its name was not called yet.']]} yes={`${d.team.team} IS HERE`} onNo={onNo} onYes={() => step('isHere', { team: d.team.team })} />;
  if (d.kind === 'noTeam') {
    const passed = runView(seeds, run, [{ kind: 'noTeam', alliance: v.now }]);
    return (
      <Ask
        title="Play with fewer teams?"
        lines={[['x', 'No team can be invited.'], ...shortLines(v, passed.passed).map((t): ['warn', string] => ['warn', `${t}.`]), ...(passed.done ? ([['send', 'This ends alliance selection.']] as Array<['send', string]>) : [])]}
        yes="PLAY WITH FEWER TEAMS"
        onNo={onNo}
        onYes={() => step('noTeam')}
      />
    );
  }
  const team = d.kind === 'invitedGone' ? run.invite?.team : v.alliances[v.now - 1]?.[0];
  if (!team) return null;
  const after = runView(seeds, run, [{ kind: 'notHere', team }]);
  const moves = v.alliances.flatMap((a, i) => (after.alliances[i]?.[0] !== a[0] ? [[i + 1, a[0], after.alliances[i]?.[0] ?? 'nobody'] as const] : []));
  return <Ask title={`Is captain ${team} not here?`} lines={moves.map(([a, from, to]) => ['send', <span key={a}>{`Alliance ${a}: ${from} to `}<b>{to}</b></span>])} yes={`${team} NOT HERE`} onNo={onNo} onYes={() => step(d.kind === 'invitedGone' ? 'notHere' : 'captainGone')} />;
}
