import { useState } from 'react';
import { FTC_BENCH_TESTS, UNVERIFIED_LABEL } from '@fieldside/domain';
import type { PageProps } from './index.js';
import { robotAction } from './robotApi.js';
import './Robot.css';

export function SettingsPage({ state }: PageProps) {
  const setting = state.robot.setting ?? { value: 'off', transport: null, acknowledgedUnverified: false, changedAt: null };
  const [transport, setTransport] = useState<'sim' | 'udp'>('sim');
  const [team, setTeam] = useState('');
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  const [ack, setAck] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const turnOn = async () => {
    const says = await robotAction('setting', { value: 'test', transport, team: team.trim() || null, adminCode: code, reason, acknowledgeUnverified: ack, byRole: 'admin' });
    setCode('');
    setResult(says ?? 'Robot control test is on. Open the Robot control page.');
  };
  const turnOff = async () => {
    const says = await robotAction('setting', { value: 'off', reason: 'Turned off in Settings.', byRole: 'admin' });
    setResult(says ?? 'Robot control is off.');
  };

  return (
    <>
      <h2>Settings</h2>
      <h3>Experimental: FTC robot control</h3>
      <p className="notice">{UNVERIFIED_LABEL}</p>
      <p>Bench tests not yet passed: {FTC_BENCH_TESTS.join(', ')}.</p>
      <p>
        FTC robot control is <strong>{setting.value}</strong>
        {setting.transport ? ` (${setting.transport === 'sim' ? 'simulator' : 'this laptop as the Driver Station'})` : ''}. It can be turned on only
        with the admin code, a reason, and the acknowledgment below, and only as test, with adults only. Turning it off never needs the code.
      </p>
      <form
        className="robot-setting"
        onSubmit={(e) => {
          e.preventDefault();
          void turnOn();
        }}
      >
        <label>
          Robot link{' '}
          <select value={transport} onChange={(e) => setTransport(e.target.value === 'udp' ? 'udp' : 'sim')}>
            <option value="sim">Simulator (no real robot)</option>
            <option value="udp">This laptop as one team&apos;s Driver Station (Mode D, bench only)</option>
          </select>
        </label>
        <label>
          Team number <input value={team} onChange={(e) => setTeam(e.target.value)} size={8} inputMode="numeric" />
        </label>
        <label>
          Admin code <input type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
        <label>
          Reason (goes in the log) <input value={reason} onChange={(e) => setReason(e.target.value)} size={40} maxLength={200} />
        </label>
        <label>
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I understand robot control is unverified: bench tests B0 to B16 have
          not passed.
        </label>
        <button type="submit">Turn on robot control test</button>{' '}
        <button type="button" onClick={() => void turnOff()}>
          Turn off robot control
        </button>
        {result ? <p role="status">{result}</p> : null}
      </form>
    </>
  );
}
