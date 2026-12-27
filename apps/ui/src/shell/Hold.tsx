/**
 * HOLD EVENT on the desk: the button in the event bar, and the dialog that
 * says why it is held and ends it. The first press holds at once; why comes
 * after. It never stops a match, so it never stands in the way of a stop.
 */

import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { HOLD_REASONS, HOLD_WORDS, type HoldState } from '@openarena/domain';
import { useAction } from '../pages/allinone/client.js';
import { ReplyLine } from '../pages/allinone/parts.js';
import { OwnFault } from './Fault.js';
import { Icon } from './icons.js';
import { Modal } from './Modal.js';
import { notify } from './toast.js';

export function HoldDialog({ hold, onClose }: { hold: HoldState; onClose: () => void }) {
  const act = useAction();
  const mine = hold.heldBy === 'desk';
  const end = async () => {
    const r = await act.run('/api/hold/end', { at: hold.at, ...(mine ? {} : { sure: true }) });
    if (!r.ok) return;
    notify('The hold is over.', 'ok');
    onClose();
  };
  return (
    <Modal
      title="Why is it held?"
      onClose={onClose}
      busy={act.busy}
      actions={
        <>
          <button type="button" className="btn hold-act" disabled={act.busy} onClick={() => void end()}>
            {mine ? 'End hold' : 'Head referee is gone: end hold'}
          </button>
          <button type="button" className="btn primary hold-act" disabled={act.busy} onClick={onClose}>
            Keep holding
          </button>
        </>
      }
    >
      {mine ? (
        <div className="hold-why" role="group" aria-label="Why is it held?">
          {HOLD_REASONS.map((r) => (
            <button key={r} type="button" className="btn" aria-pressed={hold.reason === r} disabled={act.busy} onClick={() => void act.run('/api/hold/why', { reason: r })}>
              {HOLD_WORDS[r]}
            </button>
          ))}
        </div>
      ) : (
        <div className="hold-said">
          <span>The head referee said</span>
          <strong>{hold.reason ? HOLD_WORDS[hold.reason] : 'NOTHING YET'}</strong>
        </div>
      )}
      <p>Nothing loads and nothing starts. A match that runs goes on.</p>
      <ReplyLine reply={act.reply && !act.reply.ok ? act.reply : null} />
    </Modal>
  );
}

export function HoldButton({ hold }: { hold: HoldState | null | undefined }) {
  const act = useAction();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  // Another desk ended it. The next hold must not open the dialog here by itself.
  const held = Boolean(hold);
  useEffect(() => {
    if (!held) setOpen(false);
  }, [held]);
  const press = async () => {
    if (!hold) {
      const r = await act.run('/api/hold/start');
      if (!r.ok) return notify(r.says ?? 'OpenArena did not hold the event.', 'err');
    }
    setOpen(true);
  };
  return (
    <>
      <button type="button" className="btn connbar-hold" data-on={hold ? '' : undefined} aria-haspopup="dialog" title={hold ? 'Shows why, and ends the hold.' : 'Nothing loads and nothing starts until you end the hold.'} onClick={() => void press()}>
        <Icon name="hold" size={16} /> {hold ? 'Event is held' : 'Hold event'}
      </button>
      {/* On the body, not in this bar: the bar stands above every dialog, and a dialog inside it would cover Stop All. */}
      <OwnFault onClose={close}>{open && hold ? createPortal(<HoldDialog hold={hold} onClose={close} />, document.body) : null}</OwnFault>
    </>
  );
}
