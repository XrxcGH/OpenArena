import { useEffect, useState } from 'react';
import type { PageProps } from './index.js';
import { LATCH_WORDS, fetchRobot, robotAction, type RobotPanel, type RobotStationView } from './robotApi.js';
import './Robot.css';

const POLL_MS = 250;

/**
 * The field lead panel: Stop All, one tile per robot station, and the bench
 * controls. Stop All and Disable never ask to confirm.
 */
export function RobotPage(_props: PageProps) {
  const [panel, setPanel] = useState<RobotPanel | null>(null);
  const [refused, setRefused] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const p = await fetchRobot();
        if (!cancelled) setPanel(p);
      } catch {
        if (!cancelled) setPanel(null);
      }
    };
    void tick();
    const timer = setInterval(tick, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const act = async (action: string, body: Record<string, unknown> = {}) => {
    setRefused(await robotAction(action, body));
    try {
      setPanel(await fetchRobot());
    } catch {
      setPanel(null);
    }
  };

  return (
    <div className="robot-panel">
      <h2>Robot control (experimental)</h2>
      <button type="button" className="stop-all" onClick={() => void act('stop-all', { byRole: 'fieldLead' })}>
        STOP ALL
      </button>
      {refused ? (
        <p className="refused" role="alert">
          {refused}
        </p>
      ) : null}
      {panel ? (
        <>
          <p className="notice">{panel.unverified}</p>
          {panel.says.map((s) => (
            <p key={s}>{s}</p>
          ))}
          <div className="tiles">
            {panel.stations.map((s) => (
              <StationTile key={s.station} s={s} onDisable={() => void act('disable', { station: s.station, byRole: 'fieldLead' })} />
            ))}
          </div>
          {panel.stations[0] ? <BenchControls s={panel.stations[0]} act={act} /> : null}
        </>
      ) : (
        <p>Fieldside cannot read robot control right now. Stop All still sends when pressed.</p>
      )}
    </div>
  );
}

function StationTile({ s, onDisable }: { s: RobotStationView; onDisable: () => void }) {
  const name = s.team ? `Team ${s.team}` : `Station ${s.station}`;
  return (
    <section className={`tile${s.latch === 'match' ? ' latched' : ''}`} aria-label={name}>
      <h3>{name}</h3>
      <dl className="facts">
        <dt>Link</dt>
        <dd className={`link-${s.linkFreshness}`}>
          {s.link} ({s.linkFreshness}
          {s.rttMs !== null ? `, ${Math.round(s.rttMs)} ms` : ''})
        </dd>
        <dt>Robot</dt>
        <dd>{s.robotState ?? 'Unknown'}</dd>
        <dt>OpMode</dt>
        <dd>{s.opMode ? `${s.opMode.name} (${s.opMode.state})` : 'None'}</dd>
        <dt>Period</dt>
        <dd>{s.period}</dd>
        <dt>Latch</dt>
        <dd>
          {LATCH_WORDS[s.latch]}
          {s.latchCause ? ` (${s.latchCause})` : ''}
        </dd>
        <dt>Enabled</dt>
        <dd>{s.enabled ? 'Yes' : 'No'}</dd>
      </dl>
      <div className="marks">
        <span className={`mark${s.stopReceived ? ' on' : ''}`}>STOP received</span>
        <span className={`mark${s.opModeEnded ? ' on' : ''}`}>OpMode ended</span>
        {s.silent ? <span className="mark refused">Fieldside silent</span> : null}
      </div>
      <ul className="says">
        {s.says.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <button type="button" onClick={onDisable}>
        Disable this robot
      </button>
    </section>
  );
}

function BenchControls({ s, act }: { s: RobotStationView; act: (action: string, body?: Record<string, unknown>) => Promise<void> }) {
  const [matchKey, setMatchKey] = useState('P1');
  const normal = s.opModes.filter((n) => !n.startsWith('$'));
  const [auto, setAuto] = useState('');
  const [teleop, setTeleop] = useState('');
  const pickAuto = auto || s.autoOpMode || normal[0] || '';
  const pickTeleop = teleop || s.teleopOpMode || normal[0] || '';
  return (
    <section className="bench" aria-label="Bench controls">
      <h3>Bench controls (robot control test, adults only)</h3>
      <div className="row">
        <label>
          Match key <input value={matchKey} onChange={(e) => setMatchKey(e.target.value)} size={8} />
        </label>
        <button type="button" onClick={() => void act('new-match', { matchKey })}>
          New match
        </button>
        <button type="button" onClick={() => void act('on-field')}>
          Robot is on the field
        </button>
      </div>
      <div className="row">
        <label>
          AUTO{' '}
          <select value={pickAuto} onChange={(e) => setAuto(e.target.value)}>
            {normal.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => void act('init-auto', { name: pickAuto })}>
          INIT AUTO
        </button>
        <label>
          TeleOp{' '}
          <select value={pickTeleop} onChange={(e) => setTeleop(e.target.value)}>
            {normal.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => void act('set-teleop', { name: pickTeleop })}>
          Set TeleOp
        </button>
      </div>
      <div className="row">
        <button type="button" onClick={() => void act('go')}>
          GO
        </button>
        <button type="button" onClick={() => void act('team-init', { name: pickTeleop })}>
          Team INIT TeleOp
        </button>
        <button type="button" onClick={() => void act('team-stop')}>
          Team STOP
        </button>
      </div>
    </section>
  );
}
