/**
 * The match board: the desk's first look at a field. The score and the clock,
 * what is done, who everyone is waiting for, and the one next press. It only
 * draws and asks; every press goes through the core, which checks it again.
 */

import { useCallback, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { DeskCrewView, HoldState, StoppedView, Waiting, WaitTablet } from '@openarena/domain';
import { HOLD_WORDS } from '@openarena/domain';
import { HoldDialog } from '../../shell/Hold.js';
import { Icon } from '../../shell/icons.js';
import { Modal } from '../../shell/Modal.js';
import { Settle, useSettling } from '../../shell/Settle.js';
import type { Reply } from './client.js';
import { ReplyLine } from './parts.js';
import { sinceClock, type SendBackChoice } from './board.js';

export interface BandSide {
  id: string;
  /** "Red", or "Alliance 2" in playoffs. */
  label: string;
  teams: string[];
  /** Null before the start: the teams stand big instead. */
  score: number | null;
  /** A red card in playoffs made the score 0. This is what the alliance scored on the field. */
  played?: number;
}

function BandHalf({ side, last, big }: { side: BandSide | undefined; last?: boolean; big?: boolean }) {
  if (!side) return <div className="mb-half" />;
  const teams = (
    <span className="mb-teams">
      {side.teams.map((t) => (
        <span key={t}>{t}</span>
      ))}
    </span>
  );
  return (
    <div className="mb-half" data-side={side.id} data-last={last ? '' : undefined} data-scored={side.score !== null ? '' : undefined} data-many={side.teams.length > 3 ? '' : undefined} data-big={big ? '' : undefined}>
      <small>{side.label}</small>
      <div>
        {side.score !== null ? <b>{side.score}</b> : null}
        {side.played !== undefined ? (
          <span className="mb-red">
            <i title="Red card">R</i>
            <small>{`Played ${side.played}`}</small>
          </span>
        ) : null}
        {teams}
      </div>
    </div>
  );
}

export function ScoreBand({ sides, clock, word }: { sides: BandSide[]; clock: string; word: string }) {
  // Three digits leave less room for the teams, on both sides alike.
  const big = sides.some((s) => (s.score ?? 0) > 99);
  return (
    <div className="mb-band">
      <BandHalf side={sides[0]} big={big} />
      <BandHalf side={sides[1]} big={big} last />
      <div className="mb-plate">
        <div>
          <b>{clock}</b>
          <small>{word}</small>
        </div>
      </div>
    </div>
  );
}

export interface Tile {
  label: string;
  value: string;
  ok?: boolean;
  /** One mark for each tablet, in the color of its side. */
  marks?: Array<{ id: string; side: string; done: boolean; lost?: boolean; title: string }>;
}

export function Tiles({ tiles }: { tiles: Tile[] }) {
  return (
    <div className="mb-tiles">
      {tiles.map((t) => {
        // A tablet marked lost lets the match go on, but its count is not there: no green.
        const lost = t.marks?.filter((m) => m.lost).length ?? 0;
        return (
        <div key={t.label} className="mb-tile" data-ok={t.ok && lost === 0 ? '' : undefined}>
          <small>{lost > 0 ? `${t.label}, ${lost} lost` : t.label}</small>
          <b>{t.value}</b>
          {t.marks && t.marks.length > 0 ? (
            <span className="mb-marks">
              {t.marks.map((m) => (
                <i key={m.id} data-side={m.side} data-done={m.done ? '' : undefined} title={m.title}>
                  <Icon name={m.lost ? 'x' : m.done ? 'check' : 'matches'} size={22} />
                  <span className="sr-only">{m.title}</span>
                </i>
              ))}
            </span>
          ) : null}
        </div>
        );
      })}
    </div>
  );
}

/** What is missing before a start or a post: one line for each thing. */
export function MissingList({ title, items, id }: { title: string; items: readonly string[]; id?: string }) {
  if (items.length === 0) return null;
  return (
    <div className="mb-missing" id={id}>
      <h3>{title}</h3>
      <ul>
        {items.map((w) => (
          <li key={w}>
            <Icon name="alert" size={20} /> {w}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Who everyone is waiting for. NOT NOW hides the reminder and its color; the line stays. */
export function WaitingLine({ wait, now, children }: { wait: Waiting | null; now: number; children?: ReactNode }) {
  const [hushed, setHushed] = useState('');
  if (!wait) return null;
  const own = wait.code === 'emergency' || wait.code === 'stopped' || wait.code === 'held';
  const remind = wait.tell && wait.tone === 'yellow' && wait.code !== 'noLink';
  const quiet = remind && hushed === wait.text;
  return (
    <div className="mb-wait" data-tone={quiet ? 'normal' : wait.tone} role="status">
      <Icon name={wait.code === 'held' ? 'hold' : wait.code === 'stopped' ? 'stop' : wait.code === 'emergency' ? 'about' : wait.code === 'noLink' || wait.code === 'tablets' ? 'nowifi' : 'matches'} size={26} />
      {own ? null : <small>Waiting for</small>}
      <b>{wait.text}</b>
      {wait.more > 0 ? <em>{`+${wait.more}`}</em> : null}
      {own && wait.since ? (
        <b className="mb-tick" role="timer" aria-live="off">
          {sinceClock(wait.since, now)}
        </b>
      ) : null}
      <span className="spacer" />
      {remind && !quiet ? (
        <button type="button" className="btn" onClick={() => setHushed(wait.text)}>
          Not now
        </button>
      ) : null}
      {children}
    </div>
  );
}

export function HeldPanel({ hold, now }: { hold: HoldState; now: number }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <div className="mb-held">
      <Icon name="hold" size={96} />
      <div>
        <small>{`Held by ${HOLD_WORDS[hold.heldBy]}`}</small>
        <b role="timer">{sinceClock(hold.at, now)}</b>
      </div>
      <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {hold.heldBy === 'desk' ? 'End hold' : 'Why is it held?'}
      </button>
      {/* On the body: the panel's white text would color the dialog's too. */}
      {open ? createPortal(<HoldDialog hold={hold} onClose={close} />, document.body) : null}
    </div>
  );
}

const CARD_WORD = { red: 'R', yellow: 'Y', warning: 'W' } as const;

/** Read it aloud first: the post stays locked until somebody says it was read. */
export function CardPanel({ crew, busy, onRead }: { crew: DeskCrewView; busy: boolean; onRead: () => void }) {
  const cards = crew.cards;
  return (
    <div className="mb-card" data-many={cards.length > 1 ? '' : undefined}>
      <div>
        <small>Read this aloud</small>
        {crew.announce.lines.map((line, i) => (
          <p key={`${i}${line}`}>
            {cards[i] ? (
              <i data-card={cards[i]!.card} aria-hidden="true">
                {CARD_WORD[cards[i]!.card]}
              </i>
            ) : null}
            <b>{line}</b>
          </p>
        ))}
      </div>
      <Settle on="cards">
        <button type="button" className="btn primary" disabled={busy || crew.submit.state !== 'submitted'} onClick={onRead}>
          {cards.length > 1 ? 'Cards announced' : 'Card announced'}
        </button>
      </Settle>
    </div>
  );
}

export function HeadRefereeLost({ saved, missingFor, onAnother, onDesk }: { saved: string; /** Null: nobody knows since when. */ missingFor: string | null; onAnother: () => void; onDesk: () => void }) {
  return (
    <div className="mb-lost">
      <Icon name="nowifi" size={92} />
      <h3>Head referee has no link</h3>
      <p>{saved}</p>
      <p>
        <Icon name="about" size={20} /> {`Calls ${missingFor === null ? 'made with no link' : `from the last ${missingFor}`} may be missing. Ask the head referee.`}
      </p>
      <div>
        <button type="button" className="btn primary" onClick={onAnother}>
          Use another tablet
          <small>Needs the head referee PIN</small>
        </button>
        <button type="button" className="btn" onClick={onDesk}>
          Review at the desk
          <small>For the whole event. Needs the admin code</small>
        </button>
      </div>
    </div>
  );
}

/** Who stopped it and where, then what happens with it. */
export function StoppedPanel({ stopped, line, note, children }: { stopped: Pick<StoppedView, 'by' | 'device' | 'clock'> | null; line: string; note: string; children: ReactNode }) {
  return (
    <div className="mb-stopped">
      <h3>
        <Icon name="stop" size={44} /> {stopped?.by ? `Stopped by ${stopped.by}` : 'This match was stopped'}
      </h3>
      <p>{[stopped?.device && stopped.device !== stopped.by ? stopped.device : '', stopped?.clock ? `${stopped.clock} on the clock` : '', line].filter(Boolean).join(' · ')}</p>
      <div className="mb-decide">
        <Settle on="stopped">{children}</Settle>
      </div>
      <p className="mb-note">{note}</p>
    </div>
  );
}

/** What only the head referee can do now, with the way to do it here after all. */
export function HeadDecides({ busy, onTakeOver }: { busy: boolean; onTakeOver: () => void }) {
  return (
    <div className="mb-head">
      <b>Waiting for the head referee</b>
      <button type="button" className="btn" disabled={busy} aria-haspopup="dialog" onClick={onTakeOver}>
        Take over here…
      </button>
    </div>
  );
}

/** This computer becomes the head referee, with the PIN. */
export function TakeOverDialog({ busy, reply, onClose, onTakeOver }: { busy: boolean; reply: Reply | null; onClose: () => void; onTakeOver: (pin: string) => void }) {
  const [pin, setPin] = useState('');
  return (
    <Modal
      title="Be the head referee here?"
      busy={busy}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn hold-act" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="mb-take-over" className="btn primary hold-act" disabled={busy || pin === ''}>
            Yes, take over
          </button>
        </>
      }
    >
      <form
        id="mb-take-over"
        onSubmit={(e) => {
          e.preventDefault();
          if (pin === '' || busy) return;
          onTakeOver(pin);
          setPin('');
        }}
      >
        <p>The head referee tablet stops being the head referee. It takes the job back with the PIN.</p>
        <label className="aio-field">
          <span>Head referee PIN</span>
          <input className="input" type="password" inputMode="numeric" autoComplete="off" autoFocus value={pin} onChange={(e) => setPin(e.target.value)} />
        </label>
      </form>
      <ReplyLine reply={reply && !reply.ok ? reply : null} />
    </Modal>
  );
}

/** The dark row at the bottom: what the next press does, and the press. */
export function BoardFoot({ left, title, sub, alarm, children }: { left?: ReactNode; title: string; sub?: string; alarm?: boolean; children?: ReactNode }) {
  return (
    <div className="mb-foot" data-alarm={alarm ? '' : undefined} role={alarm ? 'alert' : undefined}>
      {left}
      <p>
        <b>{title}</b>
        {sub ? <small>{sub}</small> : null}
      </p>
      {children}
    </div>
  );
}

/** The big press. Locked, it keeps its place and says why through `why`. */
export function Go({ children, locked, busy, why, plain, onClick }: { children: ReactNode; locked?: boolean; busy: boolean; why?: string; plain?: boolean; onClick: () => void }) {
  // Load, Start and Post come up in the same place: a double tap on one never presses the next.
  const settling = useSettling(typeof children === 'string' ? children : 0);
  return (
    <button type="button" className={`btn mb-go${plain || locked ? '' : ' primary'}`} disabled={busy || locked} title={locked ? why : undefined} onClick={(e) => settling(e) || onClick()}>
      {locked ? <Icon name="lock" size={20} /> : null}
      {children}
    </button>
  );
}

export function SendBackDialog({ short, to, choices, busy, reply, onClose, onSend }: { short: string; to: string; choices: readonly SendBackChoice[]; busy: boolean; reply: Reply | null; onClose: () => void; onSend: (choice: SendBackChoice, text: string) => void }) {
  const [picked, setPicked] = useState<SendBackChoice | null>(null);
  const [text, setText] = useState('');
  const ready = picked !== null && (picked.id !== 'other' || text.trim() !== '');
  return (
    <Modal
      title={`Send ${short} back?`}
      wide
      busy={busy}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn hold-act" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary hold-act mb-wide" disabled={busy || !ready} onClick={() => ready && onSend(picked, text)}>
            <Icon name="undo" size={20} /> Yes, send it back
          </button>
        </>
      }
    >
      <p className="mb-to">{to}</p>
      <div className="mb-choices" role="group" aria-label="What is wrong?">
        {choices.map((c) => (
          <button key={c.id} type="button" className="btn" aria-pressed={picked?.id === c.id} onClick={() => setPicked(c)}>
            {c.label}
            <small>{c.why}</small>
          </button>
        ))}
      </div>
      {picked?.id === 'other' ? <input className="input" aria-label="What is wrong?" autoFocus maxLength={200} value={text} onChange={(e) => setText(e.target.value)} /> : null}
      <ReplyLine reply={reply && !reply.ok ? reply : null} />
    </Modal>
  );
}

/** One mark for each scorer tablet. */
export const countMarks = (tablets: readonly WaitTablet[], side: (id: string) => string): Tile['marks'] => tablets.map((t) => ({ id: t.id, side: side(t.id), done: t.done && !t.lost, ...(t.lost ? { lost: true } : {}), title: `${t.label}: ${t.lost ? 'marked lost' : t.done ? 'done' : 'not done'}` }));

const REPLAY_CAUSES = [
  { id: 'arenaFault', label: 'Arena fault', why: 'The field went wrong' },
  { id: 'notSafe', label: 'Not safe', why: 'Damage or injury risk' },
  { id: 'other', label: 'Other', why: 'Type it' },
] as const;

/** Play it again, at an event with a crew: why, and after an arena fault whether it caused each card. */
export function ReplayDialog({ short, cards, busy, reply, onClose, onReplay }: { short: string; cards: DeskCrewView['cards']; busy: boolean; reply: Reply | null; onClose: () => void; onReplay: (body: { cause: string; text?: string; cards?: Record<string, boolean> }) => void }) {
  const [cause, setCause] = useState('');
  const [text, setText] = useState('');
  const [caused, setCaused] = useState<Record<string, boolean>>({});
  const asks = cause === 'arenaFault' ? cards : [];
  const ready = cause !== '' && (cause !== 'other' || text.trim() !== '') && asks.every((c) => c.cardId in caused);
  return (
    <Modal
      title={`Replay ${short}?`}
      wide
      busy={busy}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn hold-act" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn primary hold-act mb-wide"
            disabled={busy || !ready}
            onClick={() => onReplay({ cause, ...(cause === 'other' ? { text: text.trim() } : {}), ...(asks.length > 0 ? { cards: Object.fromEntries(asks.map((c) => [c.cardId, caused[c.cardId]!])) } : {}) })}
          >
            {cause && asks.some((c) => !(c.cardId in caused)) ? 'Answer the card first' : `Yes, replay ${short}`}
          </button>
        </>
      }
    >
      <p className="mb-to">Starts again from zero</p>
      <div className="mb-choices" role="group" aria-label="Why is it played again?">
        {REPLAY_CAUSES.map((c) => (
          <button key={c.id} type="button" className="btn" aria-pressed={cause === c.id} onClick={() => setCause(c.id)}>
            {c.label}
            <small>{c.why}</small>
          </button>
        ))}
      </div>
      {cause === 'other' ? <input className="input" aria-label="Why is it played again?" autoFocus maxLength={200} value={text} onChange={(e) => setText(e.target.value)} /> : null}
      {asks.map((c) => (
        <div key={c.cardId} className="mb-ask" role="group" aria-label={c.aloud}>
          <b>{c.aloud}</b>
          <span>Did the fault cause this card?</span>
          <button type="button" className="btn" aria-pressed={caused[c.cardId] === false} onClick={() => setCaused({ ...caused, [c.cardId]: false })}>
            No, keep it
          </button>
          <button type="button" className="btn" aria-pressed={caused[c.cardId] === true} onClick={() => setCaused({ ...caused, [c.cardId]: true })}>
            Yes, take it back
          </button>
        </div>
      ))}
      <ReplyLine reply={reply && !reply.ok ? reply : null} />
    </Modal>
  );
}

/** With the head referee at the desk, the desk says that it looked at every foul before the post. */
export function LookedDialog({ short, crew, busy, reply, onClose, onPost }: { short: string; crew: DeskCrewView; busy: boolean; reply: Reply | null; onClose: () => void; onPost: () => void }) {
  return (
    <Modal
      title={crew.fouls === 0 ? `No fouls in ${short}?` : `Did you look at ${crew.fouls === 1 ? 'the foul' : `all ${crew.fouls} fouls`} of ${short}?`}
      busy={busy}
      onClose={onClose}
      actions={
        <>
          <a className="btn hold-act" href="/s/ref/" target="_blank" rel="noreferrer">
            Open the review
          </a>
          <button type="button" className="btn primary hold-act" disabled={busy} onClick={onPost}>
            {crew.fouls === 0 ? 'No fouls is right' : 'Yes, go on'}
          </button>
        </>
      }
    >
      <p>The head referee works at the desk, so the desk checks the fouls and the cards before the post.</p>
      <ReplyLine reply={reply && !reply.ok ? reply : null} />
    </Modal>
  );
}
