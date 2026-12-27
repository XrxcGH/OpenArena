/** Counting the ranking points of every qualification match again, back to the official number (core: two-yes.ts). */

import { useEffect, useRef, useState } from 'react';
import type { OpenArenaState, RankMove, RecountChoice } from '@openarena/domain';
import { stampOf } from '../../lib/time.js';
import { Modal } from '../../shell/Modal.js';
import { Callout } from '../../shell/pageKit.js';
import { Settle } from '../../shell/Settle.js';
import { TwoYes, useAgree } from '../../shell/TwoYes.js';
import { useAction, usePoll } from './client.js';
import { Labeled, ReplyLine, Section } from './parts.js';

type Choice = RecountChoice & { counted: number; changed: number; moves: RankMove[] };
interface RecountView {
  /** Why nothing can be counted again now. */
  waits: string | null;
  choices: Choice[];
  /** What stays because alliance selection used the old ranks. */
  alliances: string | null;
  /** The new ranking did not reach the log. */
  behind: boolean;
}

const idOf = (c: Pick<RecountChoice, 'key' | 'value'>): string => `${c.key}=${c.value}`;

/** Every rank that moves, the new top of the list first. */
export function RankMoves({ moves }: { moves: readonly RankMove[] }) {
  if (moves.length === 0) return <p>No team changes rank.</p>;
  return (
    <ul className="rc-moves" aria-label="Ranks that change">
      {[...moves].sort((a, b) => a.to - b.to).map((m) => (
        <li key={m.team}>
          <b>{m.team}</b>
          <span className={m.to < m.from ? 'up' : 'down'}>{`${m.from} to ${m.to} ${m.to < m.from ? '▲' : '▼'}`}</span>
        </li>
      ))}
    </ul>
  );
}

/** What the announcer reads. */
export function toldWords(says: string, moves: readonly RankMove[]): string {
  return `The ranking points of all qualification matches were counted again. ${says}. Scores and winners stay. ${moves.length === 0 ? 'No team changes rank.' : 'Some ranks changed. Please check your new rank.'}`;
}

export function Recount({ state }: { state: OpenArenaState }) {
  const polled = usePoll('/api/recount', 5000);
  const asked = useAgree()?.questions.some((q) => q.kind === 'recount') ?? false;
  const act = useAction();
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  // The last answer may be a second old.
  const open = asked && done === null;
  const timeZone = state.event.settings?.timeZone;
  const recounts = state.scoring.recounts ?? [];
  const last = recounts.at(-1);
  // The last good answer stays, so a moment without the core never closes the dialog.
  const [view, setView] = useState<RecountView | null>(null);
  useEffect(() => {
    if (polled?.ok) setView(polled as unknown as RecountView);
  }, [polled]);
  // The second yes may come from the head referee's tablet or another desk.
  const decided = useRef(last?.eventId);
  useEffect(() => {
    if (decided.current === last?.eventId) return;
    decided.current = last?.eventId;
    if (!asking) return;
    setAsking(false);
    setDone('The ranking points are counted again.');
  }, [last?.eventId, asking]);
  if (!view || (recounts.length === 0 && !open && view.waits === null && view.choices.length === 0)) return null;
  return (
    <Section title="Count the ranking again">
      <p className="aio-muted">For a ranking bonus or an event level that was wrong when the matches were played. The event lead and the head referee both agree. Scores and winners stay.</p>
      {view.behind ? (
        <Callout kind="warn" role="alert">
          <p>The ranking points are counted again, but the new ranking is not saved yet.</p>
          <Settle on={act.busy}>
            <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/recount/finish')}>
              Save the ranking
            </button>
          </Settle>
        </Callout>
      ) : null}
      {last && !last.told ? (
        <Callout kind="warn">
          <p>
            <b>Tell the teams.</b> {toldWords(last.says, last.moves)}
          </p>
          <Settle on={`${last.eventId} ${view.behind} ${act.busy}`}>
            <div className="aio-actions">
              <button type="button" className="btn primary" disabled={act.busy} onClick={() => void act.run('/api/recount/told', { screens: true })}>
                Show it on the screens
              </button>
              <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/recount/told', { screens: false })}>
                The teams know
              </button>
            </div>
          </Settle>
        </Callout>
      ) : null}
      {view.waits ? <Callout>{view.waits}</Callout> : null}
      <div className="aio-actions">
        <button type="button" className={`btn${open ? ' primary' : ''}`} disabled={view.waits !== null || (!open && view.choices.length === 0)} onClick={() => { setDone(null); setAsking(true); }}>
          {open ? 'One yes is missing' : 'Count again'}
        </button>
      </div>
      {done ? <Callout role="status">{done}</Callout> : null}
      <ReplyLine reply={act.reply} />
      {recounts.length > 0 ? (
        <div className="table-box">
          <table className="table aio">
            <thead>
              <tr>
                <th>When</th>
                <th>What changed</th>
                <th>Ranks changed</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {recounts.map((r) => (
                <tr key={r.eventId}>
                  <td>{stampOf(r.at, timeZone)}</td>
                  <td>{r.says}</td>
                  <td className="num">{r.moves.length === 0 ? 'None' : r.moves.map((m) => `${m.team}: ${m.from} to ${m.to}`).join(', ')}</td>
                  <td>{r.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {asking ? <CountAgain view={view} timeZone={timeZone} onClose={() => setAsking(false)} onDone={(says) => { setAsking(false); setDone(says); }} /> : null}
    </Section>
  );
}

function CountAgain({ view, timeZone, onClose, onDone }: { view: RecountView; timeZone: string | undefined; onClose: () => void; onDone: (says: string) => void }) {
  const q = useAgree()?.questions.find((x) => x.kind === 'recount');
  const [picked, setPicked] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  // A question that is open already is about its own number, whoever opens this.
  useEffect(() => {
    if (!q?.change) return;
    setPicked(idOf(q.change));
    setReason(q.reason ?? '');
  }, [q?.id]);
  const choice = view.choices.find((c) => idOf(c) === picked) ?? null;
  const missing = view.waits ?? (q ? null : !choice ? 'Choose what was wrong first.' : reason.trim().length < 3 ? 'Type the reason first.' : null);
  return (
    <Modal
      title="Count the ranking again?"
      wide
      onClose={onClose}
      actions={
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      }
    >
      {view.waits ? null : (
        <fieldset className="rc-list" disabled={Boolean(q)}>
          <legend>What was wrong?</legend>
          {view.choices.filter((c) => !q || idOf(c) === picked).map((c) => (
            <label key={idOf(c)}>
              <input type="radio" name="recount" checked={picked === idOf(c)} onChange={() => setPicked(idOf(c))} />
              <span>
                <b>{`${c.label}: ${c.from} to ${c.to}`}</b>
                {c.numbers ? <small>{`Its official numbers: ${c.numbers}`}</small> : null}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {choice ? (
        <>
          <p>{`${choice.counted} ${choice.counted === 1 ? 'match is' : 'matches are'} counted again. The ranking points change in ${choice.changed}. Scores and winners stay.`}</p>
          <RankMoves moves={choice.moves} />
          {view.alliances ? <Callout kind="warn">{view.alliances}</Callout> : null}
        </>
      ) : null}
      <Labeled label="Reason">
        <input className="input" maxLength={200} value={reason} disabled={Boolean(q)} onChange={(e) => setReason(e.target.value)} />
      </Labeled>
      <TwoYes kind="recount" {...(choice ? { ask: { change: { key: choice.key, value: choice.value }, reason } } : {})} missing={missing} timeZone={timeZone} onDecided={onDone} />
    </Modal>
  );
}
