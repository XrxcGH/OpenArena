import { useState } from 'react';
import { useDesk } from '../desk.js';
import { UnconfirmedStop } from './EventDialogs.js';
import { restartForSwitch, switchEvent } from './eventsApi.js';

/**
 * The wizard's way back to the Events home. The setup so far stays, and the
 * event is listed as "Setup not finished". The core restarts on the lobby.
 */
export function BackToEvents() {
  const { toast } = useDesk();
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const back = async () => {
    setBusy(true);
    const r = await switchEvent('close');
    if (!r.ok) {
      setBusy(false);
      return toast(r.says, 'err');
    }
    if (r.robotStop === 'unconfirmed') return setUnconfirmed(true);
    if (!(await restartForSwitch())) setBusy(false);
  };
  return (
    <div className="toolbar">
      <button type="button" className="btn ghost" disabled={busy} onClick={() => void back()}>
        Back to events
      </button>
      {unconfirmed ? <UnconfirmedStop onContinue={() => void restartForSwitch()} /> : null}
    </div>
  );
}
