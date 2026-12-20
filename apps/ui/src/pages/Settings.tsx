import { useState } from 'react';
import { FTC_BENCH_TESTS, UNVERIFIED_LABEL } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { Problems } from '../shell/Modal.js';
import type { PageProps } from './index.js';
import { robotAction } from './robotApi.js';

export function SettingsPage({ state }: PageProps) {
  const { desk, restartCore } = useDesk();
  return (
    <>
      <PageHeader title="Settings" sub="Settings for this computer. Event settings are on the Event page." />
      <div className="cards">
        <section className="card">
          <div className="card-head">Core</div>
          <div className="card-body">
            <p>Restart the OpenArena core between matches after a setup change. Screens keep their last picture while it restarts.</p>
            <button type="button" className="btn" onClick={() => void restartCore()}>
              Restart the core now
            </button>
          </div>
        </section>
      </div>
      <h2 style={{ margin: '24px 0 12px' }}>Experimental: FTC robot control</h2>
      <AdminGate what="change the experimental switch">
        <RobotSwitch />
        {desk.app.experimental.ftcRobotControlUnverified ? <RobotControlTest state={state} /> : null}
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
    toast(next ? 'The experimental switch is on. Robot control still has its own gates on the event.' : 'The experimental switch is off, and robot control is off with it.');
    await refresh();
  };
  return (
    <section className="panel" style={{ maxWidth: 820 }}>
      <div className="notice warn">{UNVERIFIED_LABEL}</div>
      <p>Bench tests not yet passed: {FTC_BENCH_TESTS.join(', ')}.</p>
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

/**
 * Robot control for this event, once the machine switch is on: test only,
 * adults only, with the admin code, a reason for the log, and the
 * acknowledgment typed again. Turning it off never needs the code.
 */
function RobotControlTest({ state }: PageProps) {
  const { toast, go } = useDesk();
  const setting = state.robot.setting ?? { value: 'off', transport: null, acknowledgedUnverified: false, changedAt: null };
  const [transport, setTransport] = useState<'sim' | 'udp'>('sim');
  const [team, setTeam] = useState('');
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  const [ack, setAck] = useState(false);
  const [fieldLead, setFieldLead] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const turnOn = async () => {
    setBusy(true);
    const says = await robotAction('setting', { value: 'test', transport, team: team.trim() || null, adminCode: code, reason, acknowledgeUnverified: ack, fieldLeadConfirmed: fieldLead });
    setBusy(false);
    setCode('');
    if (says) return setProblems([says]);
    setProblems([]);
    toast('Robot control test is on. Open the Robot control page.', 'ok');
    go('robot');
  };
  const turnOff = async () => {
    setBusy(true);
    const says = await robotAction('setting', { value: 'off', reason: 'Turned off in Settings.' });
    setBusy(false);
    if (says) return setProblems([says]);
    setProblems([]);
    toast('Robot control is off.');
  };

  return (
    <section className="panel" style={{ maxWidth: 820, marginTop: 16 }}>
      <div className="panel-head">Robot control for this event</div>
      <p>
        Robot control is <strong>{setting.value}</strong>
        {setting.transport ? ` (${setting.transport === 'sim' ? 'simulator' : 'this laptop as the Driver Station'})` : ''}. This beta allows test only, with adults only.
      </p>
      <Problems items={problems} />
      {setting.value === 'off' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void turnOn();
          }}
        >
          <div className="form-grid" style={{ marginBottom: 12 }}>
            <label className="label" htmlFor="robot-link">
              Robot link
            </label>
            <select id="robot-link" className="select" value={transport} onChange={(e) => setTransport(e.target.value === 'udp' ? 'udp' : 'sim')}>
              <option value="sim">Simulator (no real robot)</option>
              <option value="udp">This laptop as one team&apos;s Driver Station (Mode D, bench only)</option>
            </select>
            <label className="label" htmlFor="robot-team">
              Team number
            </label>
            <input id="robot-team" className="input" value={team} onChange={(e) => setTeam(e.target.value)} size={8} inputMode="numeric" />
            <label className="label" htmlFor="robot-reason">
              Reason (goes in the log)
            </label>
            <input id="robot-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
            <label className="label" htmlFor="robot-code">
              Admin code
            </label>
            <input id="robot-code" className="input" type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
          <label className="row" style={{ marginBottom: 12 }}>
            <input type="checkbox" className="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />I understand robot control is unverified: bench tests B0 to B16 have not
            passed.
          </label>
          <label className="row" style={{ marginBottom: 12 }}>
            <input type="checkbox" className="checkbox" checked={fieldLead} onChange={(e) => setFieldLead(e.target.checked)} />A named adult field lead with a current certificate is at this field.
          </label>
          <button type="submit" className="btn warn" disabled={busy || !ack || !fieldLead || !code || !reason.trim()}>
            Turn on robot control test
          </button>
        </form>
      ) : (
        <button type="button" className="btn" disabled={busy} onClick={() => void turnOff()}>
          Turn off robot control
        </button>
      )}
    </section>
  );
}
