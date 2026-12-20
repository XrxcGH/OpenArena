import { useState } from 'react';
import { UNVERIFIED_LABEL } from '@fieldside/domain';
import { post, useDesk } from '../desk.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { Problems } from '../shell/Modal.js';
import type { PageProps } from './index.js';

export function SettingsPage(_props: PageProps) {
  const { restartCore } = useDesk();
  return (
    <>
      <PageHeader title="Settings" sub="Settings for this computer. Event settings are on the Event page." />
      <div className="cards">
        <section className="card">
          <div className="card-head">Core</div>
          <div className="card-body">
            <p>Restart the Fieldside core between matches after a setup change. Screens keep their last picture while it restarts.</p>
            <button type="button" className="btn" onClick={() => void restartCore()}>
              Restart the core now
            </button>
          </div>
        </section>
      </div>
      <h2 style={{ margin: '24px 0 12px' }}>Experimental: FTC robot control</h2>
      <AdminGate what="change the experimental switch">
        <RobotSwitch />
      </AdminGate>
    </>
  );
}

/** Off by default. Turning it on needs the acknowledgement and the admin code; turning it off needs neither. */
function RobotSwitch() {
  const { desk, refresh, toast } = useDesk();
  const on = desk.app.experimental.ftcRobotControlUnverified;
  const [ack, setAck] = useState(false);
  const [adminCode, setAdminCode] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const set = async (next: boolean) => {
    setBusy(true);
    const r = await post('/api/settings/experimental', { ftcRobotControlUnverified: next, acknowledgeUnverified: ack, adminCode });
    setBusy(false);
    setAdminCode('');
    if (!r.ok) return setProblems([r.says]);
    setProblems([]);
    setAck(false);
    toast(next ? 'The experimental switch is on. Robot control still has its own gates on the event.' : 'The experimental switch is off.');
    await refresh();
  };
  return (
    <section className="panel" style={{ maxWidth: 820 }}>
      <div className="notice warn">{UNVERIFIED_LABEL}</div>
      <p>
        The switch is {on ? <strong>on</strong> : <strong>off</strong>}. Even when it is on, FTC robot control works only at a Groundwork in-house event in all-in-one mode, with its
        own gates on the event.
      </p>
      <Problems items={problems} />
      {on ? (
        <button type="button" className="btn" disabled={busy} onClick={() => void set(false)}>
          Turn the switch off
        </button>
      ) : (
        <>
          <label className="row" style={{ marginBottom: 12 }}>
            <input type="checkbox" className="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />I read this: robot control is experimental and unverified.
          </label>
          <div className="row">
            <input className="input" type="password" autoComplete="current-password" aria-label="Admin code" placeholder="Admin code" value={adminCode} onChange={(e) => setAdminCode(e.target.value)} />
            <button type="button" className="btn warn" disabled={busy || !ack || !adminCode} onClick={() => void set(true)}>
              Turn the switch on
            </button>
          </div>
        </>
      )}
    </section>
  );
}
