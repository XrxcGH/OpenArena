/**
 * The desk's two questions before a result is saved: marking one scorer
 * station lost, and the commit sheet. Both may ask; neither ever locks, so
 * one person at one computer can still run the whole match.
 */

import { useState } from 'react';
import { Callout } from '../../shell/pageKit.js';
import { Modal } from '../../shell/Modal.js';
import type { Reply } from './client.js';
import type { commitWords, lostWords } from './console.js';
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

export function CommitDialog({ words, busy, blocked, reply, onClose, onCommit }: { words: ReturnType<typeof commitWords>; busy: boolean; blocked: boolean; reply: Reply | null; onClose: () => void; onCommit: () => void }) {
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
          <button type="button" className="btn primary" onClick={onCommit} disabled={busy || blocked}>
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
      {words.ask ? <Callout kind="warn">{words.ask}</Callout> : null}
      <ReplyLine reply={reply && !reply.ok ? reply : null} />
    </Modal>
  );
}
