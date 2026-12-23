/**
 * The desk's two questions before a result is saved: marking one scorer
 * station lost, and the commit sheet. Both may ask; neither ever locks, so
 * one person at one computer can still run the whole match.
 */

import { useState } from 'react';
import { message } from '@openarena/domain';
import { Callout } from '../../shell/pageKit.js';
import { Modal } from '../../shell/Modal.js';
import type { Reply } from './client.js';
import type { commitWords, lostWords, refereeRows } from './console.js';
import { Labeled, ReplyLine } from './parts.js';

export function LostDialog({ words, busy, reply, onClose, onLost }: { words: ReturnType<typeof lostWords>; busy: boolean; reply: Reply | null; onClose: () => void; onLost: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  return (
    <Modal
      title={words.title}
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Go back
          </button>
          <button type="button" className="btn primary" onClick={() => onLost(reason)} disabled={busy || reason.trim().length < 3}>
            {words.yes}
          </button>
        </>
      }
    >
      <Callout kind="warn">
        {words.warn.map((w) => (
          <p key={w}>{w}</p>
        ))}
      </Callout>
      <Labeled label="Why can it not send final? (kept in the log)">
        <input className="input" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Labeled>
      <ReplyLine reply={reply && !reply.ok ? reply : null} />
    </Modal>
  );
}

export function CommitDialog({ words, busy, blockers, set, reply, onClose, onDrop, onCommit }: { words: ReturnType<typeof commitWords>; busy: boolean; blockers: string[]; set: ReturnType<typeof refereeRows>; reply: Reply | null; onClose: () => void; onDrop: (row: ReturnType<typeof refereeRows>[number]) => void; onCommit: () => void }) {
  return (
    <Modal
      title={words.title}
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Go back
          </button>
          <button type="button" className="btn primary" onClick={onCommit} disabled={busy || blockers.length > 0}>
            {words.yes}
          </button>
        </>
      }
    >
      <p>
        <strong>{words.scores}</strong>
      </p>
      {words.lines.map((l) => (
        <p key={l}>{l}</p>
      ))}
      {blockers.map((b) => (
        <Callout key={b} kind="warn">
          {b}
        </Callout>
      ))}
      {words.ask ? <Callout kind="warn">{words.ask}</Callout> : null}
      {set.length > 0 ? (
        <>
          <p>{`${message('review.refValues').what.replace('{values}', set.length === 1 ? '1 value' : `${set.length} values`)} ${message('review.refValues').todo}`}</p>
          <ul className="mc-set">
            {set.map((x) => (
              <li key={x.path}>
                <span>
                  {x.label}
                  <small>{x.who}</small>
                </span>
                <button type="button" className="btn" aria-label={`Drop the head referee's value: ${x.label}`} onClick={() => onDrop(x)} disabled={busy}>
                  Drop
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <ReplyLine reply={reply && !reply.ok ? reply : null} />
    </Modal>
  );
}
