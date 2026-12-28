import { useEffect, useRef, useState } from 'react';
import { crowdFeature } from '@openarena/domain';
import { useDesk } from '../../desk.js';
import { timeOf } from '../../lib/time.js';
import { Icon } from '../../shell/icons.js';
import { Modal } from '../../shell/Modal.js';
import { Settle, useSettling } from '../../shell/Settle.js';
import type { CrowdOn } from './parts.js';
import { DUE_MS } from './strip.js';
import { KIND_NAME, answers, asksToKeep, clock, followOf, itemOn, mainScreens, onNow, screenList, showTiles, showsWords } from './words.js';

/** What the main screen shows, what may go on it, and what the other screens show. */
export function ScreensNow({ on }: { on: CrowdOn }) {
  const { now, at } = on;
  const { desk } = useDesk();
  const [picked, setPicked] = useState<string | null>(null);
  const [anyway, setAnyway] = useState('');
  const screen = now.screens.find((s) => s.fieldId === picked) ?? now.screens[0]!;
  // SHOW ANYWAY is for one pick over one match: it ends with either.
  const over = screen.anyway ? `${screen.kind} ${screen.match?.matchKey}` : '';
  const open = over !== '' && anyway === over;
  const { item } = now.live;
  const up = screen.item;
  const { strip } = now;
  const [asking, setAsking] = useState(false);
  // A match that is due soon would wait for the ceremony.
  const due = strip.next && strip.next.at - at < DUE_MS ? strip.next : null;
  const ceremony = () => (setAsking(false), void on.change({ ceremony: true }));
  const pinned = item?.pin === true;
  const canPin = screen.fieldId === null && (up !== null || screen.kind === 'break' || (screen.kind === 'turns' && ['upNext', 'rankings'].includes(screen.auto ?? '')));
  const seen = itemOn(now, screen);
  const keep = asksToKeep(now, at);
  const fresh = useSettling(keep !== null);
  const feature = item ? crowdFeature(item.id)! : null;
  const label = (fieldId: string) => now.fields.find((f) => f.fieldId === fieldId)?.label ?? `Field ${fieldId}`;
  const many = now.fields.length > 1;
  const matches = now.loaded.filter((m) => screen.fieldId === null || m.fieldId === screen.fieldId);
  const running = screen.fieldId === null && now.running.length > 1 ? now.running : [];
  const waited = screen.match && matches.find((m) => m.matchKey === screen.match!.matchKey)?.since;
  const side = screenList(now.seen).filter((s) => s.kind === 'pit');
  const chosen = Boolean(item || now.live.match || now.live.running);
  const src = `/s/display/?${screen.fieldId === null ? '' : `field=${encodeURIComponent(screen.fieldId)}&`}preview=1`;
  // The picture turns with the real screen, never by itself.
  const frame = useRef<HTMLIFrameElement>(null);
  const follow = JSON.stringify(followOf(now, screen.fieldId));
  const tellFrame = () => frame.current?.contentWindow?.postMessage({ t: 'follow', follow: JSON.parse(follow) }, window.location.origin);
  useEffect(tellFrame, [follow, src]);
  const silent = !mainScreens(now, screen.fieldId).some((s) => answers(now, s));

  return (
    <div className="cr-now">
      <div className="cr-main">
        {now.screens.length > 1 ? (
          <div className="cr-picks" role="group" aria-label="Which main screen">
            {now.screens.map((s) => (
              <button key={s.fieldId ?? ''} type="button" aria-pressed={s === screen} onClick={() => setPicked(s.fieldId)}>
                {s.fieldId === null ? 'ALL FIELDS' : label(s.fieldId).toUpperCase()}
              </button>
            ))}
          </div>
        ) : null}
        <h2>
          MAIN SCREEN
          {seen ? <span data-less={seen.on < seen.of ? '' : undefined}>{seen.of === 0 ? 'NO SCREEN IS CONNECTED' : `ON ${seen.on} OF ${seen.of}`}</span> : null}
        </h2>
        <div className="cr-tv">
          <iframe key={src} ref={frame} src={src} title="Main screen now" tabIndex={-1} onLoad={tellFrame} />
          {silent ? <span>WHAT A SCREEN WOULD SHOW</span> : null}
        </div>
        <dl>
          <div>
            <dt>ON NOW</dt>
            <dd>{onNow(now, screen)}</dd>
          </div>
          {up && !up.pin && crowdFeature(up.id)!.lengthSec !== null ? (
            <div>
              <dt>TIME LEFT</dt>
              <dd>{clock(Math.ceil((up.until - at) / 1000))}</dd>
            </div>
          ) : null}
          {screen.takes ? (
            <div>
              <dt>{screen.takes.sec === null ? 'WAITS' : 'TAKES THE SCREEN'}</dt>
              <dd>
                {screen.takes.name}
                {screen.takes.sec === null ? '' : ` IN ${clock(screen.takes.sec)}`}
              </dd>
            </div>
          ) : null}
        </dl>
        {keep !== null ? (
          <div className="cr-ask" role="alert" onClickCapture={(e) => fresh(e) && e.stopPropagation()}>
            <b>
              KEEP {feature!.name}? {clock(keep)}
            </b>
            <button type="button" onClick={() => void on.press('/api/crowd/keep', { n: item!.n })}>
              YES, KEEP IT
            </button>
          </div>
        ) : null}
        <div className="cr-acts">
          {matches.map((m) => (
            <button key={m.matchKey} type="button" aria-pressed={screen.kind === 'loaded' && screen.match?.matchKey === m.matchKey} disabled={now.emergency || now.live.match === m.matchKey} onClick={() => void on.press('/api/crowd/match', { matchKey: m.matchKey })}>
              SHOW {m.name}
              {many ? `, ${label(m.fieldId).toUpperCase()}` : ''}
            </button>
          ))}
          {running.map((m) => (
            <button key={m.matchKey} type="button" aria-pressed={screen.match?.matchKey === m.matchKey} disabled={now.emergency} onClick={() => void on.press('/api/crowd/follow', { matchKey: m.matchKey })}>
              FOLLOW {m.name}, {label(m.fieldId).toUpperCase()}
            </button>
          ))}
          {pinned ? (
            <button type="button" onClick={() => void on.press('/api/crowd/unpin')}>
              UNPIN
            </button>
          ) : (
            <button type="button" disabled={!canPin || now.emergency} onClick={() => void on.press('/api/crowd/pin')}>
              PIN
            </button>
          )}
          {/* The slide changes by itself, and never under a finger. */}
          <Settle on={`${item?.n} ${up?.n}`}>
            {up?.id === 'thanks' && up.card ? (
              <button type="button" onClick={() => void on.change({ card: { id: up.card!, off: true } })}>
                NEVER SHOW THIS AGAIN
              </button>
            ) : item ? (
              <button type="button" onClick={() => void on.change({ on: { [item.id]: false } })}>
                TURN OFF {feature!.name}
              </button>
            ) : null}
          </Settle>
          <button type="button" aria-pressed={strip.held !== null} disabled={on.busy} onClick={() => void on.change({ hold: strip.held === null })}>
            {strip.held === null ? 'HOLD SCREENS' : 'RELEASE SCREENS'}
          </button>
          <button type="button" aria-pressed={strip.ceremony !== null} disabled={on.busy || now.linked || (strip.ceremony === null && (now.running.length > 0 || screen.kind === 'selection'))} onClick={() => (strip.ceremony !== null ? void on.change({ ceremony: false }) : due ? setAsking(true) : ceremony())}>
            {strip.ceremony === null ? 'START CEREMONY' : 'END CEREMONY'}
          </button>
          <button type="button" disabled={!chosen && !strip.autopilot} onClick={() => void on.press('/api/crowd/normal')}>
            BACK TO NORMAL
          </button>
        </div>
        {now.break ? <BreakButtons on={on} /> : null}
        {asking && due ? (
          <Modal
            title="START THE CEREMONY?"
            onClose={() => setAsking(false)}
            actions={
              <>
                <button type="button" className="btn" onClick={() => setAsking(false)}>
                  CANCEL
                </button>
                <button type="button" className="btn primary" onClick={ceremony}>
                  START CEREMONY
                </button>
              </>
            }
          >
            <p>
              {due.name} AT {timeOf(due.at, desk.event?.timeZone)} WAITS UNTIL YOU END IT
            </p>
          </Modal>
        ) : null}
      </div>
      <div className="cr-side">
        <h2>{screen.locked && !open ? screen.locked : screen.freeSec === null ? 'SHOW NOW' : `SHOW NOW: ${clock(screen.freeSec)} FREE`}</h2>
        {/* Without SHOW ANYWAY the picks move up to its place, and they are open. */}
        <Settle on={`${over} ${open}`}>
          {screen.anyway && !open ? (
            <button type="button" className="cr-any" onClick={() => setAnyway(over)}>
              SHOW ANYWAY
              {waited ? <small>LOADED {Math.max(0, Math.floor((at - waited) / 60_000))} MIN AGO</small> : null}
            </button>
          ) : null}
          {showTiles(now, screen, open).map((t) => (
            <button key={t.id} type="button" className="cr-tile" aria-pressed={up?.id === t.id} disabled={!t.open} onClick={() => (setAnyway(''), void on.press('/api/crowd/show', { id: t.id, seq: now.seq, ...(screen.fieldId === null ? {} : { fieldId: screen.fieldId }), ...(open ? { anyway: true } : {}) }))}>
              <b>{t.name}</b>
              <span>{up?.id === t.id ? 'ON NOW' : t.says}</span>
            </button>
          ))}
        </Settle>
        <h2>OTHER SCREENS</h2>
        {side.length === 0 ? <p className="cr-none">NO PIT OR LOBBY SCREEN IS CONNECTED</p> : null}
        {side.map((s, i) => (
          <p key={s.id ?? i} className="cr-other">
            <Icon name="displays" size={18} />
            <span>{KIND_NAME(s)}</span>
            <b>{showsWords(now, s)}</b>
          </p>
        ))}
      </div>
    </div>
  );
}

/** The break that is on: longer, or over. */
export function BreakButtons({ on }: { on: CrowdOn }) {
  const b = on.now.break;
  if (!b) return null;
  const name = b.title.toUpperCase();
  return (
    <div className="cr-break">
      <b>
        {name} {clock(Math.ceil((b.to - on.at) / 1000))}
      </b>
      {[2, 5].map((min) => (
        <button key={min} type="button" disabled={on.busy} onClick={() => void on.press('/api/day/break', { action: 'more', min })}>
          +{min} MIN
        </button>
      ))}
      <button type="button" disabled={on.busy} onClick={() => void on.press('/api/day/break', { action: 'end' })}>
        END {name}
      </button>
    </div>
  );
}
