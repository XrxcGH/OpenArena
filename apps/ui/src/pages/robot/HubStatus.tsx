import { Callout } from '../../shell/pageKit.js';
import { HUB_LINK_WORDS, ROBOT_STATE_WORDS, formatAgo, formatFor, type HubPanel, type HubPanelOpMode } from '../robotApi.js';
import { Icon } from '../../shell/icons.js';

/**
 * The hub status panel: what the hub reports over the one link OpenArena
 * holds, from Mode D's engine or a running bench test. Display only: it has
 * no robot controls, and it never says a robot can be touched.
 */
export function HubStatusPanel({ hub }: { hub: HubPanel | null | undefined }) {
  if (!hub) {
    return (
      <section className="card hub-status" aria-label="Hub status">
        <div className="card-head">
          <h2 className="card-title truncate">Hub status</h2>
        </div>
        <div className="card-body">
          <p>No robot is connected. This fills in when robot control runs.</p>
        </div>
      </section>
    );
  }
  const { link, ping, packets, rc, battery, opModes, telemetry } = hub;
  const linkOk = link.state === 'paired';
  const robotState = rc.robotState ? (ROBOT_STATE_WORDS[rc.robotState] ?? rc.robotState) : 'Not reported';
  return (
    <section className="card hub-status" aria-label="Hub status">
      <div className="card-head">
        <h2 className="card-title truncate">Hub status{hub.source === 'bench' ? ' (bench test link)' : ''}</h2>
        <span className="spacer" />
        <span className={`badge ${linkOk ? 'ok' : link.state === 'notStarted' || link.state === 'discovering' ? 'off' : 'err'}`}>
          <Icon name={linkOk ? 'check' : 'alert'} size={14} /> {HUB_LINK_WORDS[link.state] ?? link.state}
        </span>
      </div>
      <div className="card-body">
        {link.says ? (
          <Callout kind={linkOk ? 'info' : 'warn'} className="robot-reply">
            {link.says}
          </Callout>
        ) : null}
        {battery.low ? (
          <Callout kind="warn" className="robot-reply">
            Hub battery below {battery.warnBelowV} V. Charge or swap it before the next test.
          </Callout>
        ) : null}
        <div className="hub-grid">
          <dl className="kv facts">
            <dt>Link</dt>
            <dd>
              {HUB_LINK_WORDS[link.state] ?? link.state}
              {link.pairedForMs !== null && linkOk ? ` ${formatFor(link.pairedForMs)}` : ''}
            </dd>
            <dt>Last packet</dt>
            <dd>{formatAgo(link.lastPacketAgoMs)}</dd>
            <dt>Round trip</dt>
            <dd className="mono">
              {ping.lastMs !== null ? `${Math.round(ping.lastMs)} ms` : 'not measured'}
              {ping.avgMs !== null ? `, average ${Math.round(ping.avgMs)} ms, highest ${Math.round(ping.maxMs ?? 0)} ms` : ''}
            </dd>
            <dt>Paired again</dt>
            <dd>{link.rePairs === 0 ? 'Never' : link.rePairs === 1 ? 'Once' : `${link.rePairs} times`}</dd>
            <dt>Commands</dt>
            <dd>{link.commandsBlocked ? 'Held: the link is not paired' : 'Allowed'}</dd>
            <dt>This computer</dt>
            <dd className="mono">{hub.transport === 'sim' ? 'Simulator' : (hub.thisComputer ?? 'Not on a hub network')}</dd>
            <dt>Hub address</dt>
            <dd className="mono">{hub.transport === 'sim' ? 'Simulator' : hub.hubAddress}</dd>
          </dl>
          <dl className="kv facts">
            <dt>Robot</dt>
            <dd>{robotState}</dd>
            <dt>OpMode</dt>
            <dd>{rc.activeOpMode ? `${rc.activeOpMode.name} (${rc.activeOpMode.state === 'init' ? 'INIT' : 'running'})` : rc.isStopOpMode ? 'Stopped (the stop OpMode)' : 'None reported'}</dd>
            <dt>Battery</dt>
            <dd>{battery.noSensor ? 'No reading from the hub' : battery.volts !== null ? `${battery.volts.toFixed(1)} V, ${formatAgo(battery.agoMs)}` : 'Not reported'}</dd>
            <dt>FTC SDK</dt>
            <dd>{rc.sdk ?? 'Not reported'}</dd>
            <dt>Robocol</dt>
            <dd className="mono">{rc.robocolVersion ?? 'Not reported'}</dd>
            <dt>Packets</dt>
            <dd className="mono">
              {packets.sent} sent, {packets.received} received
              {packets.unreadable > 0 ? `, ${packets.unreadable} unreadable` : ''}
              {packets.gaveUp > 0 ? `, ${packets.gaveUp} gave up` : ''}
              {packets.pending > 0 ? `, ${packets.pending} waiting` : ''}
            </dd>
          </dl>
        </div>
        {hub.systemMessage ? (
          <Callout kind={hub.systemMessage.kind === 'error' ? 'err' : 'warn'} className="robot-reply">
            Hub {hub.systemMessage.kind === 'error' ? 'error' : 'warning'}, {formatAgo(hub.systemMessage.agoMs)}: {hub.systemMessage.text}
          </Callout>
        ) : null}
        <details className="hub-more">
          <summary>
            OpModes on the hub ({opModes.autonomous.length + opModes.teleop.length + opModes.other.length})
          </summary>
          <OpModeList title="Autonomous" list={opModes.autonomous} />
          <OpModeList title="TeleOp" list={opModes.teleop} />
          {opModes.other.length > 0 ? <OpModeList title="Other" list={opModes.other} /> : null}
          {opModes.hiddenSystem > 0 ? <p className="hint">{opModes.hiddenSystem} system OpModes hidden. OpenArena never starts one.</p> : null}
        </details>
        <details className="hub-more">
          <summary>
            Telemetry{telemetry.opModeName ? ` from ${telemetry.opModeName}` : ''} ({telemetry.lines.length} lines, {formatAgo(telemetry.agoMs)})
          </summary>
          {telemetry.lines.length === 0 ? (
            <p className="hint">No telemetry yet.</p>
          ) : (
            <pre className="hub-telemetry mono">{telemetry.lines.join('\n')}</pre>
          )}
          {telemetry.stopped ? <p className="hint">The OpMode stopped. These are its last lines.</p> : null}
          {telemetry.truncated ? <p className="hint">Long lines are cut.</p> : null}
        </details>
        <details className="hub-more">
          <summary>Recent robot log ({hub.log.length})</summary>
          {hub.log.length === 0 ? (
            <p className="hint">Nothing yet.</p>
          ) : (
            <ul className="hub-log">
              {hub.log.map((l, i) => (
                <li key={`${i}-${l.text}`} className={l.source === 'alarm' ? 'alarm' : undefined}>
                  <span className="mono">{formatAgo(l.agoMs)}</span> {l.text}
                </li>
              ))}
            </ul>
          )}
        </details>
      </div>
    </section>
  );
}

function OpModeList({ title, list }: { title: string; list: HubPanelOpMode[] }) {
  return (
    <div className="hub-opmodes">
      <strong>{title}</strong>
      {list.length === 0 ? (
        <span className="hint"> none</span>
      ) : (
        <ul>
          {list.map((o) => (
            <li key={`${o.group ?? ''}/${o.name}`}>
              {o.name}
              {o.group ? <span className="hint"> ({o.group})</span> : null}
              {o.next ? <span className="hint">, then {o.next}</span> : null}
              {o.active ? <span className="badge ok">Active</span> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
