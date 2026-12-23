import { useEffect, useState } from 'react';
import { isPracticeMatch, type Role } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Callout, EmptyState, Segmented } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { BenchView } from './robot/Bench.js';
import { HubStatusPanel } from './robot/HubStatus.js';
import { LATCH_WORDS, fetchRobot, robotAction, stopAll, type RobotPanel, type RobotStationView } from './robotApi.js';
import './Robot.css';

const POLL_MS = 250;

/** The empty state's title: off when the setting is off; stopped when the setting is on but no engine runs (after a restart). */
export function robotEmptyTitle(panel: Pick<RobotPanel, 'setting'>): string {
  return panel.setting.value === 'off' ? 'Robot control is off' : 'Robot control stopped';
}

/**
 * The field lead panel: Stop All, one tile per robot station, and the bench
 * controls. Stop All, Disable, and the team STOP never ask to confirm or sign
 * in; the controls that start a robot need the field lead's sign-in.
 */
export function RobotPage({ state }: PageProps) {
  const [panel, setPanel] = useState<RobotPanel | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [view, setView] = useState<'robot' | 'bench'>('robot');
  const { desk, go } = useDesk();
  const session = desk.session as { role: Role; roles?: Role[] } | null;
  const roles = session ? (session.roles ?? [session.role]) : [];
  const fieldLead = roles.includes('fieldLead') || roles.includes('admin');
  // The match card's default key: the practice match loaded on a field, if any (robot control is not linked to its clock).
  const practiceKey = Object.values(state?.matches.onField ?? {}).find((k) => k != null && state.matches.byKey[k] && isPracticeMatch(state.matches.byKey[k]!.match)) ?? null;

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
      {/* The warn callout below is the one statement that robot control is experimental and unverified. */}
      <PageHeader title="Robot control" sub="Stop All, Disable, and Team STOP never ask to confirm or sign in." />
      <button
        type="button"
        className="btn stop stop-all"
        onClick={() =>
          void stopAll().then(async (r) => {
            setRefused(r.refused.length > 0 ? r.refused.join(' ') : null);
            setSent(r.refused.length > 0 ? null : r.says);
            await refresh();
          })
        }
      >
        <span aria-hidden="true">✕</span> Stop All
      </button>
      {refused ? (
        <Callout kind="err" role="alert" className="robot-reply">
          {refused}
        </Callout>
      ) : null}
      {sent ? (
        <Callout kind="ok" role="status" className="robot-reply">
          {sent}
        </Callout>
      ) : null}
      {panel ? (
        <>
          <Callout kind="warn">{panel.unverified}</Callout>
          {/* Team STOP stays above the view switch, so it is reachable in both views. */}
          {panel.stations[0] || panel.bench?.run ? (
            <div className="row robot-row">
              <button type="button" className="btn stop" onClick={() => void act('team-stop')}>
                Team STOP
              </button>
            </div>
          ) : null}
          <div className="robot-view-switch">
            <Segmented<'robot' | 'bench'>
              label="View"
              value={view}
              options={[
                { value: 'robot', label: 'Match controls' },
                { value: 'bench', label: 'Bench tests' },
              ]}
              onChange={setView}
            />
          </div>
          {view === 'bench' ? (
            panel.bench ? (
              <>
                <BenchView bench={panel.bench} gate={panel.gate} fieldLead={fieldLead} />
                {fieldLead ? null : <FieldLeadSignIn />}
              </>
            ) : (
              <Callout kind="info">Bench tests are not part of this build.</Callout>
            )
          ) : panel.stations.length === 0 ? (
            <EmptyState
              icon="robot"
              title={robotEmptyTitle(panel)}
              actions={
                <button type="button" className="btn" onClick={() => go('settings')}>
                  Go to Settings
                </button>
              }
            >
              {panel.says.join(' ')}
            </EmptyState>
          ) : (
            panel.says.map((s) => <p key={s}>{s}</p>)
          )}
          <div className="tiles">
            {panel.stations.map((s) => (
              <StationTile key={s.station} s={s} onDisable={() => void act('disable', { station: s.station })} />
            ))}
          </div>
          {view === 'robot' && panel.stations[0] ? fieldLead ? <BenchControls s={panel.stations[0]} act={act} defaultKey={practiceKey} /> : <FieldLeadSignIn /> : null}
          <HubStatusPanel hub={panel.hub} />
        </>
      ) : (
        <Callout kind="err" role="alert">
          OpenArena cannot read robot control right now. If a robot is moving, press Stop All, call for the team STOP and a staff power cut.
        </Callout>
      )}
    </div>
  );
}

function StationTile({ s, onDisable }: { s: RobotStationView; onDisable: () => void }) {
  const name = s.team ? `Team ${s.team}` : `Station ${s.station}`;
  return (
    <section className={`card tile${s.latch === 'match' ? ' latched' : ''}`} aria-label={name}>
      <div className="card-head">
        <span className="truncate">{name}</span>
        <span className="spacer" />
        {s.latch === 'match' ? <span className="badge err">✕ Latched</span> : null}
      </div>
      <div className="card-body">
      <dl className="kv facts">
        <dt>Link</dt>
        <dd className={`link-${s.linkFreshness}`}>
          {s.linkFreshness === 'fresh' ? '✓ ' : '! '}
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
        <span className={`badge ${s.stopReceived ? 'ok' : 'off'}`}>{s.stopReceived ? '✓' : '○'} STOP received</span>
        <span className={`badge ${s.opModeEnded ? 'ok' : 'off'}`}>{s.opModeEnded ? '✓' : '○'} OpMode ended</span>
        {s.silent ? <span className="badge err">✕ OpenArena silent</span> : null}
      </div>
      <ul className="says">
        {s.says.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <button type="button" className="btn stop" onClick={onDisable}>
        Disable this robot
      </button>
      </div>
    </section>
  );
}

function BenchControls({ s, act, defaultKey }: { s: RobotStationView; act: (action: string, body?: Record<string, unknown>) => Promise<void>; defaultKey: string | null }) {
  const [typedKey, setMatchKey] = useState<string | null>(null);
  const matchKey = typedKey ?? defaultKey ?? 'P1';
  const normal = s.opModes.filter((n) => !n.startsWith('$'));
  const [auto, setAuto] = useState('');
  const [teleop, setTeleop] = useState('');
  const pickAuto = auto || s.autoOpMode || normal[0] || '';
  const pickTeleop = teleop || s.teleopOpMode || normal[0] || '';
  return (
    <section className="card bench" aria-label="Match controls">
      <div className="card-head">Match controls (robot control test, adults only)</div>
      <div className="card-body">
      <div className="row">
        <label>
          Match key <input className="input mono" value={matchKey} onChange={(e) => setMatchKey(e.target.value)} size={8} />
        </label>
        <button type="button" className="btn" onClick={() => void act('new-match', { matchKey })}>
          New match
        </button>
        <button type="button" className="btn" onClick={() => void act('on-field')}>
          Robot is on the field
        </button>
      </div>
      <div className="row">
        <label>
          AUTO{' '}
          <select className="select" value={pickAuto} onChange={(e) => setAuto(e.target.value)}>
            {normal.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button type="button" className="btn" onClick={() => void act('init-auto', { name: pickAuto })}>
          INIT AUTO
        </button>
        <label>
          TeleOp{' '}
          <select className="select" value={pickTeleop} onChange={(e) => setTeleop(e.target.value)}>
            {normal.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button type="button" className="btn" onClick={() => void act('set-teleop', { name: pickTeleop })}>
          Set TeleOp
        </button>
      </div>
      <div className="row">
        <button type="button" className="btn go" onClick={() => void act('go')}>
          GO
        </button>
        <button type="button" className="btn" onClick={() => void act('team-init', { name: pickTeleop })}>
          Team INIT TeleOp
        </button>
      </div>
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
    <section className="card bench" aria-label="Field lead sign-in">
      <div className="card-head">Field lead sign-in</div>
      <div className="card-body">
      <p>New match, INIT, and GO need the field lead. Sign in as Field lead with the admin code. Stop All, Disable, and Team STOP work without signing in.</p>
      {problem ? (
        <Callout kind="err" role="alert" className="robot-reply">
          {problem}
        </Callout>
      ) : null}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void signIn();
        }}
      >
        <input className="input" type="password" autoComplete="current-password" aria-label="Admin code" value={code} onChange={(e) => setCode(e.target.value)} />
        <button type="submit" className="btn primary" disabled={busy || code.length === 0}>
          Sign in
        </button>
      </form>
      </div>
    </section>
  );
}
