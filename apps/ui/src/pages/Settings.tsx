import { useState } from 'react';
import { FTC_BENCH_TESTS, UNVERIFIED_LABEL, says } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { robotNotOffered, robotUiShown } from '../lib/program.js';
import { AdminGate, PageHeader, useAdmin } from '../shell/AdminGate.js';
import { AppearanceCard } from '../shell/AppearanceCard.js';
import { MainOnly, useSecondDesk } from '../shell/MainOnly.js';
import { Problems } from '../shell/Modal.js';
import { UpdateCard } from '../shell/UpdateCard.js';
import { Callout, Card, Segmented, Switch } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { robotAction } from './robotApi.js';

export function SettingsPage({ state }: PageProps) {
  const { desk, restartCore, matchRunning } = useDesk();
  const { shown: adminShown } = useAdmin();
  return (
    <>
      <PageHeader title="Settings" sub="Settings for this computer. Event settings are on the Event page." />
      <AppearanceCard />
      <UpdateCard state={state} />
      <Card title="Restart">
        <div className="card-row">
          <p>Restart OpenArena between matches after a setup change. Screens keep their last picture while it restarts.</p>
          <MainOnly>
            <button type="button" className="btn" aria-disabled={matchRunning || undefined} title={matchRunning ? 'Restart after this match ends.' : undefined} onClick={() => void restartCore()}>
              Restart OpenArena now
            </button>
          </MainOnly>
        </div>
      </Card>
      {/* A program with no robot control (FRC): one plain card in place of both robot cards. */}
      {!robotUiShown(desk, state) ? (
        <Card title="Robot control">
          <p>{robotNotOffered(desk).body[0]}</p>
        </Card>
      ) : (
        <>
          <Card title="Experimental: FTC robot control">
            <AdminGate what="change the experimental switch">
              <RobotSwitch />
            </AdminGate>
          </Card>
          {adminShown && desk.app.experimental.ftcRobotControlUnverified ? (
            <Card title="Robot control for this event">
              <RobotControlTest state={state} />
            </Card>
          ) : null}
        </>
      )}
    </>
  );
}

/** Off by default. Turning it on needs the acknowledgement and the admin code; turning it off needs neither. */
function RobotSwitch() {
  const { desk, refresh, toast } = useDesk();
  const on = desk.app.experimental.ftcRobotControlUnverified;
  const second = useSecondDesk();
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
    toast(next ? 'The experimental switch is on. It also needs to be turned on for this event.' : 'The experimental switch is off, and robot control is off with it.');
    await refresh();
  };
  return (
    <>
      <p className="hint">Turning it on needs the acknowledgment and the admin code. Turning it off needs neither.</p>
      <Callout kind="warn">{UNVERIFIED_LABEL}</Callout>
      <details className="aio-more" style={{ marginBottom: 'var(--space-3)' }}>
        <summary>{FTC_BENCH_TESTS.length} bench tests have not passed yet.</summary>
        <p>{FTC_BENCH_TESTS.join(', ')}</p>
      </details>
      <p>Even when the switch is on, FTC robot control works only at a Groundwork in-house event in all‑in‑one mode. It also needs to be turned on for this event.</p>
      {!on && desk.adminCode.isDefault ? <Callout kind="info">{says('robot.defaultCode')}</Callout> : null}
      <Problems items={problems} />
      {on ? (
        <Switch checked label="Robot control on this computer" disabled={busy} onChange={(v) => void (v ? undefined : set(false))} />
      ) : second ? (
        <MainOnly>{null}</MainOnly>
      ) : (
        <div className="col" style={{ gap: 'var(--space-3)' }}>
          <label className="checkbox">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />I read this: robot control is experimental and unverified.
          </label>
          <div className="field-row" style={{ alignSelf: 'flex-start', margin: 0 }}>
            <label htmlFor="robot-switch-code">Admin code</label>
            <input id="robot-switch-code" className="input" type="password" autoComplete="current-password" value={adminCode} onChange={(e) => setAdminCode(e.target.value)} />
          </div>
          <Switch checked={false} label="Robot control on this computer" disabled={busy || !ack || !adminCode} onChange={(v) => void (v ? set(true) : undefined)} />
        </div>
      )}
    </>
  );
}

/**
 * Robot control for this event, once the machine switch is on: test only,
 * adults only, with the admin code, a reason for the log, and the
 * acknowledgment typed again. Turning it off never needs the code.
 */
function RobotControlTest({ state }: PageProps) {
  const { toast, go } = useDesk();
  const second = useSecondDesk();
  const setting = state.robot.setting ?? { value: 'off', transport: null, acknowledgedUnverified: false, changedAt: null };
  const [transport, setTransport] = useState<'sim' | 'bench' | 'practice'>('sim');
  const [team, setTeam] = useState('');
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  const [ack, setAck] = useState(false);
  const [fieldLead, setFieldLead] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const turnOn = async () => {
    setBusy(true);
    // Mode D is bench tests on one hub, or practice matches with a hub that passed the bench (the core checks the gate).
    const link = transport === 'sim' ? { transport: 'sim' } : { transport: 'udp', purpose: transport };
    const { refused: says } = await robotAction('setting', { value: 'test', ...link, team: team.trim() || null, adminCode: code, reason, acknowledgeUnverified: ack, fieldLeadConfirmed: fieldLead, stops: state.stops });
    setBusy(false);
    setCode('');
    if (says) return setProblems([says]);
    setProblems([]);
    toast('Robot control test is on. Open the Robot control page.', 'ok');
    go('robot');
  };
  const turnOff = async () => {
    setBusy(true);
    const { refused: says, notSaved } = await robotAction('setting', { value: 'off', reason: 'Turned off in Settings.' });
    setBusy(false);
    if (says) return setProblems([says]);
    setProblems([]);
    toast(notSaved ? 'Robot control is off, but that is not saved to the event log yet.' : 'Robot control is off.');
  };

  return (
    <>
      <p>
        Robot control is <strong>{setting.value}</strong>
        {setting.transport ? ` (${setting.transport === 'sim' ? 'simulator' : setting.purpose === 'practice' ? 'this laptop as the Driver Station, practice matches' : 'this laptop, bench tests on one hub'})` : ''}. This beta allows test only, with adults only.
      </p>
      <Problems items={problems} />
      {setting.value === 'off' && second ? (
        <MainOnly>{null}</MainOnly>
      ) : setting.value === 'off' ? (
        <form
          className="col"
          style={{ gap: 'var(--space-3)' }}
          onSubmit={(e) => {
            e.preventDefault();
            void turnOn();
          }}
        >
          <div className="form-grid">
            <span className="label" id="robot-link">
              Robot link
            </span>
            <Segmented<'sim' | 'bench' | 'practice'>
              label="Robot link"
              value={transport}
              onChange={setTransport}
              options={[
                { value: 'sim', label: 'Simulator (no real robot)' },
                { value: 'bench', label: 'Bench tests on one Groundwork hub (Mode D)' },
                { value: 'practice', label: 'Practice matches with a bench-passed hub (Mode D)' },
              ]}
            />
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
          <label className="checkbox">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />I understand robot control is unverified: bench tests B0 to B16 have not passed.
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={fieldLead} onChange={(e) => setFieldLead(e.target.checked)} />A named adult field lead with a current certificate is at this field.
          </label>
          <div className="actions end">
            <button type="submit" className="btn warn" disabled={busy || !ack || !fieldLead || !code || !reason.trim()}>
              Turn on robot control test
            </button>
          </div>
        </form>
      ) : (
        <div className="actions end">
          <button type="button" className="btn" disabled={busy} onClick={() => void turnOff()}>
            Turn off robot control
          </button>
        </div>
      )}
    </>
  );
}
