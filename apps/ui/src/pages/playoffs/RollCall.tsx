import { useState, type ReactNode } from 'react';
import { clockNow, rollCallView, runBeforeStart, selectionSettings, type OpenArenaState } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { useNow, type useAction } from '../allinone/client.js';
import { Settle } from '../../shell/Settle.js';
import { Ico, Side, mmss } from './stage.js';

type Pack = Pick<SeasonPack, 'alliances' | 'playoffFormats'>;
const PAGE = 24;
const SAYS = { notAsked: 'NOT ASKED', here: 'HERE', left: 'LEFT' } as const;

/**
 * Before alliance selection: who is at the field. Nobody starts as here, and START SELECTION waits until every team is
 * HERE or LEFT. LEFT asks first, because that team cannot play in the playoffs.
 */
export function RollCall({ state, pack, act, count, ready, onStart, warn }: { state: OpenArenaState; pack: Pack; act: ReturnType<typeof useAction>; count: number; ready: boolean; onStart: () => void; warn?: ReactNode }) {
  const now = useNow(250);
  const { teams, missing, paged } = rollCallView(state);
  const [page, setPage] = useState(0);
  /** The question stays until it is answered: a late YES must never fall on the tile, which says HERE. */
  const [leaving, setLeaving] = useState<string | null>(null);
  const [captains, setCaptains] = useState(false);
  const s = selectionSettings(state, pack);
  const clock = state.playoffs.rollCall?.clock ?? null;
  const c = clock ? clockNow(clock, now) : null;
  const over = c !== null && c.leftMs === 0;
  const tell = (path: string, body: object) => void act.run(`/api/playoffs/roll-call${path}`, body);
  const mark = (team: string, st: 'here' | 'left' | 'notAsked') => {
    if (act.busy) return;
    if (st === 'left' && leaving !== team) return setLeaving(team);
    setLeaving(null);
    tell('', { team, state: st, ...(st === 'left' ? { confirm: true } : {}) });
  };
  // Number order, because a person says a number. A page never moves a team while the desk taps.
  const order = [...teams].sort((a, b) => a.team.localeCompare(b.team, 'en', { numeric: true }));
  const pages = Array.from({ length: Math.ceil(order.length / PAGE) }, (_, i) => order.slice(i * PAGE, i * PAGE + PAGE));
  const at = Math.min(page, pages.length - 1);
  const full = missing.length === 0;
  const showCaptains = full && captains;
  const here = teams.filter((t) => t.st === 'here').length;
  const left = teams.filter((t) => t.st === 'left').length;
  const need = count * s.size;
  // Three numbers a row; the last place says how many more there are.
  const room = c ? 12 : 18;
  const listed = missing.length > room ? room - 1 : room;
  const onScreens = paged.length > 0 && paged.length === missing.length;
  return (
    <div className="ps">
      <div className="ps-stage">
        <Side
          tone={over ? 'up' : ''}
          top="ROLL CALL"
          who={full ? 'ALL ANSWERED' : `${missing.length} MISSING`}
          mid={
            <div className="ps-missing">
              {c ? <span className="ps-lab">{over ? 'BREAK IS OVER' : c.mode === 'hold' ? 'ON HOLD' : 'SELECTION STARTS IN'}</span> : null}
              {c ? <b className="ps-clock small">{mmss(c.leftMs)}</b> : null}
              {full ? (
                <span className="ps-ok">
                  <Ico n="check" />
                </span>
              ) : (
                <p>
                  {missing.slice(0, listed).map((t) => (
                    <b key={t}>{t}</b>
                  ))}
                  {missing.length > listed ? <b>{`+ ${missing.length - listed}`}</b> : null}
                </p>
              )}
            </div>
          }
        >
          {/* Each of these presses turns into its opposite. */}
          <Settle on={`${onScreens} ${c?.mode}`}>
          {full ? null : (
            <button type="button" className={`wide tall${onScreens ? '' : ' vio'}`} onClick={() => tell('/page', { on: !onScreens })}>
              {onScreens ? 'TAKE OFF THE SCREENS' : 'PAGE THESE TEAMS'}
              <small>{onScreens ? 'The screens call them now' : paged.length > 0 ? `${paged.length} on the screens now` : 'Shows them on the screens'}</small>
            </button>
          )}
          {clock ? (
            <span className="wide row3">
              <button type="button" disabled={over} onClick={() => tell('/clock', { action: c?.mode === 'hold' ? 'go' : 'hold' })}>
                {c?.mode === 'hold' ? 'GO ON' : 'HOLD'}
              </button>
              <button type="button" onClick={() => tell('/clock', { action: 'more', minutes: 2 })}>
                +2 MIN
              </button>
              <button type="button" onClick={() => tell('/clock', { action: 'more', minutes: 5 })}>
                +5 MIN
              </button>
            </span>
          ) : (
            <button type="button" className="wide line" onClick={() => tell('/clock', { action: 'start' })}>{`START THE BREAK, ${Math.floor((s.breakBeforeSec || 480) / 60)} MIN`}</button>
          )}
          </Settle>
        </Side>
        <div className="ps-right">
          <div className="ps-head">
            <h2>{showCaptains ? 'THE CAPTAINS' : 'TAP WHO IS HERE'}</h2>
            {!showCaptains && pages.length > 1 ? (
              <span className="ps-pages">
                {pages.map((p, i) => {
                  const open = p.filter((t) => t.st === 'notAsked').length;
                  return (
                    <button key={i} type="button" className={`ps-white${i === at ? ' on' : ''}`} aria-pressed={i === at} onClick={() => setPage(i)}>
                      {`${i * PAGE + 1} TO ${i * PAGE + p.length}`}
                      <small>{open > 0 ? `${open} MISSING` : 'DONE'}</small>
                    </button>
                  );
                })}
              </span>
            ) : null}
            {full ? (
              <button type="button" className="ps-white" onClick={() => setCaptains(!captains)}>
                {showCaptains ? 'ROLL CALL' : 'THE CAPTAINS'}
              </button>
            ) : null}
          </div>
          {warn}
          {showCaptains ? (
            <div className="ps-captains" style={{ gridTemplateRows: `repeat(${Math.ceil(count / 2)}, minmax(0, 1fr))` }}>
              {runBeforeStart(state, pack, count).alliances.map(([t], i) => (
                <span key={i}>
                  <b>{i + 1}</b>
                  {t}
                </span>
              ))}
            </div>
          ) : (
            <div className="ps-roll">
              {(pages[at] ?? []).map((t) => leaving === t.team && t.st === 'notAsked' ? (
                <div key={t.team} className="ps-rt sure">
                  <Settle on={t.team}>
                    <button type="button" aria-label={`Yes, team ${t.team} has left`} onClick={() => mark(t.team, 'left')}>
                      <b>{t.team}</b>
                      <small>YES, IT LEFT</small>
                    </button>
                    <button type="button" className="lv" aria-label={`No, team ${t.team} stays`} onClick={() => setLeaving(null)}>
                      NO
                    </button>
                  </Settle>
                </div>
              ) : (
                <div key={t.team} className={`ps-rt ${t.st}`}>
                  <Settle on={t.st}>
                  <button type="button" aria-label={`Team ${t.team}, rank ${t.rank}, ${SAYS[t.st].toLowerCase()}. ${t.st === 'notAsked' ? 'Mark it here' : 'Ask it again'}`} onClick={() => mark(t.team, t.st === 'notAsked' ? 'here' : 'notAsked')}>
                    <i>{t.rank}</i>
                    <b>{t.team}</b>
                    <small>
                      {t.st === 'here' ? <Ico n="check" /> : null}
                      {SAYS[t.st]}
                    </small>
                  </button>
                  {t.st === 'notAsked' ? (
                    <button type="button" className="lv" aria-label={`Team ${t.team} has left`} onClick={() => mark(t.team, 'left')}>
                      LEFT
                    </button>
                  ) : null}
                  </Settle>
                </div>
              ))}
            </div>
          )}
          {full && here < need ? (
            <p className="ps-few">
              <Ico n="warn" />
              {`${here} HERE, ${need} NEEDED FOR FULL ALLIANCES`}
            </p>
          ) : null}
          <button type="button" className={`ps-big${full ? '' : ' shut'}`} disabled={!full || !ready || act.busy} onClick={onStart}>
            <b>START SELECTION</b>
            <small>{full ? 'Locks the alliance settings' : `Opens when every team is HERE or LEFT. ${missing.length} to go`}</small>
          </button>
        </div>
      </div>
      <footer className="ps-foot">
        <span>{`${here} HERE`}</span>
        {full ? null : <span className="late">{`${missing.length} NOT ASKED`}</span>}
        <span>{`${left} LEFT THE EVENT`}</span>
        <span className="end">{`${count} ALLIANCES OF ${s.size}`}</span>
      </footer>
    </div>
  );
}
