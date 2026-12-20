import { useEffect, useState } from 'react';
import type { Role } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import type { PageProps } from './index.js';
import { LATCH_WORDS, fetchRobot, robotAction, stopAll, type RobotPanel, type RobotStationView } from './robotApi.js';
import './Robot.css';

const POLL_MS = 250;

/**
 * The field lead panel: Stop All, one tile per robot station, and the bench
 * controls. Stop All, Disable, and the team STOP never ask to confirm or sign
 * in; the controls that start a robot need the field lead's sign-in.
 */
export function RobotPage(_props: PageProps) {
  const [panel, setPanel] = useState<RobotPanel | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const { desk } = useDesk();
  const session = desk.session as { role: Role; roles?: Role[] } | null;
  const roles = session ? (session.roles ?? [session.role]) : [];
  const fieldLead = roles.includes('fieldLead') || roles.includes('admin');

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

  const refresh = async () => {
    try {
      setPanel(await fetchRobot());
    } catch {
      setPanel(null);
    }
  };

  const act = async (action: string, body: Record<string, unknown> = {}) => {
    setSent(null);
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
      <button
        type="button"
        className="stop-all"
        onClick={() =>
          void stopAll().then(async (r) => {
            setRefused(r.refused.length > 0 ? r.refused.join(' ') : null);
            setSent(r.refused.length > 0 ? null : r.says);
            await refresh();
          })
        }
      >
        STOP ALL
      </button>
      {refused ? (
        <p className="refused" role="alert">
          {refused}
        </p>
      ) : null}
      {sent ? <p role="status">{sent}</p> : null}
      {panel ? (
        <>
          <p className="notice">{panel.unverified}</p>
          {panel.says.map((s) => (
            <p key={s}>{s}</p>
          ))}
          <div className="tiles">
            {panel.stations.map((s) => (
              <StationTile key={s.station} s={s} onDisable={() => void act('disable', { station: s.station })} />
            ))}
          </div>
          {panel.stations[0] ? (
            <>
              <div className="row">
                <button type="button" onClick={() => void act('team-stop')}>
                  Team STOP
                </button>
              </div>
              {fieldLead ? <BenchControls s={panel.stations[0]} act={act} /> : <FieldLeadSignIn />}
            </>
          ) : null}
        </>
      ) : (
        <p>OpenArena cannot read robot control right now. If a robot is moving, press Stop All, call for the team STOP and a staff power cut.</p>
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
        {s.silent ? <span className="mark refused">OpenArena silent</span> : null}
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
      </div>
    </section>
  );
}

/** The controls that start a robot need the field lead. The code goes only in a POST body. */
function FieldLeadSignIn() {
  const { refresh } = useDesk();
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signIn = async () => {
    setBusy(true);
    const r = await post('/api/session', { role: 'fieldLead', code });
    setBusy(false);
    setCode('');
    if (!r.ok) return setProblem(r.says);
    setProblem(null);
    await refresh();
  };
  return (
    <section className="bench" aria-label="Field lead sign-in">
      <h3>Field lead sign-in</h3>
      <p>New match, INIT, and GO need the field lead. Stop All, Disable, and Team STOP work without signing in.</p>
      {problem ? (
        <p className="refused" role="alert">
          {problem}
        </p>
      ) : null}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void signIn();
        }}
      >
        <input type="password" autoComplete="current-password" aria-label="Field lead code" value={code} onChange={(e) => setCode(e.target.value)} />
        <button type="submit" disabled={busy || code.length === 0}>
          Sign in
        </button>
      </form>
    </section>
  );
}
