import { useState } from 'react';
import { useDesk } from '../desk.js';
import { BeforeRestart, waitsForPerson } from './EventDialogs.js';
import { restartForSwitch, switchEvent, type SwitchDone } from './eventsApi.js';

/**
 * The wizard's way back to the Events home. The setup so far stays, and the
 * event is listed as "Setup not finished". The core restarts on the lobby.
 */
export function BackToEvents() {
  const { toast } = useDesk();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<SwitchDone | null>(null);
  const back = async () => {
    setBusy(true);
    const r = await switchEvent('close');
    if (!r.ok) {
      setBusy(false);
      return toast(r.says, 'err');
    }
    if (waitsForPerson(r)) return setDone(r);
    if (!(await restartForSwitch())) setBusy(false);
  };
  return (
    <div className="toolbar">
      <button type="button" className="btn ghost" disabled={busy} onClick={() => void back()}>
        Back to events
      </button>
      {done ? <BeforeRestart done={done} onContinue={() => void restartForSwitch()} /> : null}
    </div>
  );
}
