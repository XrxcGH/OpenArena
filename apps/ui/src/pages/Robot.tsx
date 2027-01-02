import { useEffect, useState } from 'react';
import { matchShort, type OpenArenaState, type Role } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { linkDown } from '../lib/link.js';
import { RobotsLeft } from './allinone/Fun.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Callout, EmptyState, Segmented } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { BenchView } from './robot/Bench.js';
import { HubStatusPanel } from './robot/HubStatus.js';
import { HUB_LINK_WORDS, LATCH_CAUSE_WORDS, LATCH_WORDS, PERIOD_WORDS, ROBOT_STATE_WORDS, fetchRobot, opModeWords, robotAction, stopAll, type RobotPanel, type RobotStationView } from './robotApi.js';
import { Icon } from '../shell/icons.js';
import './Robot.css';

const POLL_MS = 250;

/** The empty state's title: off when the setting is off; stopped when the setting is on but no engine runs (after a restart). */
export function robotEmptyTitle(panel: Pick<RobotPanel, 'setting'>): string {
  return panel.setting.value === 'off' ? 'Robot control is off' : 'Robot control stopped';
}

/** The link's own states, in the hub status panel's words. */
const LINK_STATE_WORDS: Record<string, string> = {
  idle: HUB_LINK_WORDS.notStarted,
  pairing: HUB_LINK_WORDS.discovering,
  paired: HUB_LINK_WORDS.paired,
  rejected: HUB_LINK_WORDS.refusedOtherDs,
  versionMismatch: HUB_LINK_WORDS.refusedVersion,
  silent: HUB_LINK_WORDS.silent,
  halted: HUB_LINK_WORDS.halted,
};

/**
 * The tile's link line. Good only while OpenArena holds the robot: paired,
 * packets fresh, and not silent. A robot another Driver Station holds still
 * answers about once a second, so packet age counts only once paired; without
 * that the line would switch back and forth.
 */
export function robotLink(s: Pick<RobotStationView, 'link' | 'linkFreshness' | 'rttMs' | 'silent'>): { ok: boolean; text: string } {
  const word = LINK_STATE_WORDS[s.link] ?? s.link;
  if (s.link !== 'paired') return { ok: false, text: word };
  if (s.silent) return { ok: false, text: HUB_LINK_WORDS.silent };
  if (s.linkFreshness !== 'fresh') return { ok: false, text: s.linkFreshness === 'stale' ? HUB_LINK_WORDS.stale : HUB_LINK_WORDS.lost };
  return { ok: true, text: s.rttMs !== null ? `${word} (${Math.round(s.rttMs)} ms)` : word };
}

/** The matches on the fields, each with its field's label: what the robot's match key can be. */
export function fieldMatches(state: OpenArenaState | null): Array<{ key: string; label: string }> {
  return Object.entries(state?.matches.onField ?? {}).flatMap(([fieldId, key]) => {
    const record = key ? state!.matches.byKey[key] : undefined;
    const field = state!.event.settings?.fields.find((f) => f.fieldId === fieldId)?.label || `Field ${fieldId}`;
    return record ? [{ key: record.match.matchKey, label: `${matchShort(record.match)} on ${field}` }] : [];
  });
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
  const onField = fieldMatches(state);

  useEffect(() => {
    let cancelled = false;
    // One question at a time, like usePoll: a silent core leaves room for Stop All.
    let asking = false;
    const tick = async () => {
      if (asking || linkDown.get()) return;
      asking = true;
      try {
        const p = await fetchRobot(AbortSignal.timeout(10_000));
        if (!cancelled) setPanel(p);
      } catch {
        // The page keeps the last answer while the link is lost, like usePoll.
        if (!cancelled && !linkDown.get()) setPanel(null);
      }
      asking = false;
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
    const r = await robotAction(action, { ...body, stops: panel?.stops });
    setRefused(r.refused);
    setSent(r.notSaved);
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
        <Icon name="stop" size={18} /> Stop All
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
          <RobotsLeft state={state} />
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
                <BenchView stops={panel.stops} bench={panel.bench} gate={panel.gate} fieldLead={fieldLead} />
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
              {panel.says.map((s) => s.replace(`${robotEmptyTitle(panel)}. `, '').replace('FTC robot control is off. ', '')).join(' ')}
            </EmptyState>
          ) : (
            panel.says.map((s) => <p key={s}>{s}</p>)
          )}
          <div className="tiles">
            {panel.stations.map((s) => (
              <StationTile key={s.station} s={s} onDisable={() => void act('disable', { station: s.station })} />
            ))}
          </div>
          {view === 'robot' && panel.stations[0] ? fieldLead ? <BenchControls s={panel.stations[0]} act={act} matches={onField} oneField={state?.event.settings?.fields.length === 1} /> : <FieldLeadSignIn /> : null}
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
  const link = robotLink(s);
  return (
    <section className={`card tile${s.latch === 'match' ? ' latched' : ''}`} aria-label={name}>
      <div className="card-head">
        <span className="truncate">{name}</span>
        <span className="spacer" />
        {s.latch === 'match' ? <span className="badge err"><Icon name="x" size={14} /> Latched</span> : null}
      </div>
      <div className="card-body">
      <dl className="kv facts">
        <dt>Link</dt>
        <dd className={link.ok ? 'link-ok' : 'link-bad'}>
          <Icon name={link.ok ? 'check' : 'alert'} size={14} /> {link.text}
        </dd>
        <dt>Robot</dt>
        <dd>{ROBOT_STATE_WORDS[s.robotState ?? 'UNKNOWN'] ?? s.robotState}</dd>
        <dt>OpMode</dt>
        <dd>{opModeWords(s.opMode)}</dd>
        <dt>Period</dt>
        <dd>{PERIOD_WORDS[s.period] ?? s.period}</dd>
        <dt>Latch</dt>
        <dd>
          {LATCH_WORDS[s.latch]}
          {s.latchCause ? ` (${LATCH_CAUSE_WORDS[s.latchCause] ?? s.latchCause})` : ''}
        </dd>
        <dt>Enabled</dt>
        <dd>{s.enabled ? 'Yes' : 'No'}</dd>
      </dl>
      <div className="marks">
        <span className={`badge ${s.stopReceived ? 'ok' : 'off'}`}><Icon name={s.stopReceived ? 'check' : 'dot'} size={14} /> STOP received</span>
        <span className={`badge ${s.opModeEnded ? 'ok' : 'off'}`}><Icon name={s.opModeEnded ? 'check' : 'dot'} size={14} /> OpMode ended</span>
        {s.silent ? <span className="badge err"><Icon name="x" size={14} /> OpenArena silent</span> : null}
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

export function BenchControls({ s, act, matches, oneField }: { s: RobotStationView; act: (action: string, body?: Record<string, unknown>) => Promise<void>; matches: Array<{ key: string; label: string }>; oneField: boolean }) {
  const [typedKey, setMatchKey] = useState<string | null>(null);
  // The key the robot has stays while its match is on a field, so another match that loads changes nothing here.
  const held = matches.find((m) => m.key === s.matchKey)?.key;
  // Never a guess at an event with two fields, also when only one has a match: a wrong key would keep the robot going through a stop on its own field.
  const matchKey = typedKey ?? held ?? ((oneField && matches[0]?.key) || 'P1');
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
      {matches.length > 0 ? (
        <div className="row">
          <span>Matches on the fields</span>
          <Segmented<string> label="Matches on the fields" value={matchKey} options={matches.map((m) => ({ value: m.key, label: m.label }))} onChange={setMatchKey} />
        </div>
      ) : null}
      {matches.length > 0 && !matches.some((m) => m.key === matchKey) ? <p>Until a match is chosen, a stop on any field stops this robot.</p> : null}
      {s.matchKey !== null && s.matchKey !== matchKey ? <p>The robot has match key {s.matchKey}. Press New match to send {matchKey}.</p> : null}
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
