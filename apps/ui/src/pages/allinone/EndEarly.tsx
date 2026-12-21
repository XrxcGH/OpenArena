/**
 * End early, with a confirm: the button opens a dialog that names the match
 * and says what happens, and only End match runs /api/match/end. The route is
 * unchanged. Stop All, Emergency, Disable, and a team STOP never confirm and
 * never come through here.
 */

import { useCallback, useState } from 'react';
import { Modal } from '../../shell/Modal.js';
import { endEarlyWords } from './console.js';

export function EndEarlyDialog({ name, busy, onClose, onEnd }: { name: string; busy: boolean; onClose: () => void; onEnd: () => void }) {
  const words = endEarlyWords(name);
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
          <button type="button" className="btn primary" onClick={onEnd} disabled={busy}>
            End match
          </button>
        </>
      }
    >
      <p>{words.body}</p>
    </Modal>
  );
}

/** The End early button and its confirm. `onEnd` runs the end; the dialog closes when it is done. */
export function EndEarlyButton({ name, busy, className = 'btn', onEnd }: { name: string; busy: boolean; className?: string; onEnd: () => unknown }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button type="button" className={className} disabled={busy} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        End early…
      </button>
      {open ? (
        <EndEarlyDialog
          name={name}
          busy={busy}
          onClose={close}
          onEnd={() => {
            void Promise.resolve(onEnd()).finally(close);
          }}
        />
      ) : null}
    </>
  );
}
