import type { SourceState } from '@openarena/domain';
import { useDesk } from '../desk.js';
import { ago, gb } from '../lib/labels.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Card, CopyPath, TableBox } from '../shell/pageKit.js';
import type { PageProps } from './index.js';

const STATE_TONE: Record<SourceState, string> = {
  absent: 'off',
  off: 'off',
  connecting: 'warn',
  live: 'ok',
  stale: 'warn',
  changed: 'warn',
  needsApproval: 'warn',
  failed: 'err',
};

const STATE_WORD: Record<SourceState, string> = {
  absent: 'Not built yet',
  off: 'Off',
  connecting: 'Connecting',
  live: 'Live',
  stale: 'Stale',
  changed: 'Changed',
  needsApproval: 'Needs approval',
  failed: 'Failed',
};

/** Sources and health: where each kind of data comes from, and how the core itself is doing. */
export function SourcesPage({ state }: PageProps) {
  const { desk } = useDesk();
  const h = desk.health;
  const diskLow = h.diskFreeBytes !== null && h.diskFreeBytes < 2 * 1024 ** 3;
  return (
    <>
      <PageHeader title="Sources and health" sub="Where each kind of data comes from, and how the OpenArena core is doing." />
      <Card title="Sources">
        <TableBox>
          <table className="table">
            <thead>
              <tr>
                <th>Source</th>
                <th>State</th>
                <th>Feeds</th>
                <th>Last good</th>
                <th>Per minute</th>
                <th>Errors (10 min)</th>
                <th>Why</th>
              </tr>
            </thead>
            <tbody>
              {desk.sources.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td>
                    <span className={`badge ${STATE_TONE[s.state]}`}>{STATE_WORD[s.state]}</span>
                  </td>
                  <td>{s.domains.join(', ')}</td>
                  <td>{ago(s.lastGoodAt)}</td>
                  <td className="mono">{s.eventsPerMinute}</td>
                  <td className="mono">{s.errors10m}</td>
                  <td className="muted">{s.says}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableBox>
      </Card>
      <div className="cards">
        <section className="card">
          <div className="card-head">Core watchdog</div>
          <div className="card-body">
            <dl className="kv">
              <dt>Running since</dt>
              <dd className="mono">{new Date(h.startedAt).toLocaleString()}</dd>
              <dt>Event log</dt>
              <dd>
                {h.logOk ? <span className="badge ok">Writing</span> : <span className="badge err">Not writing</span>} at {h.lastSeq}
              </dd>
              <dt>Event loop delay</dt>
              <dd>
                {h.maxLoopLagMs > 200 ? <span className="badge warn">! Slow</span> : null}{' '}
                <span className="mono">
                  {h.loopLagMs} ms now, {h.maxLoopLagMs} ms worst
                </span>
              </dd>
              <dt>Restarts (10 min)</dt>
              <dd className={h.restarts === null ? undefined : 'mono'}>{h.restarts === null ? 'Run without the desktop app' : h.restarts}</dd>
              <dt>Screens connected</dt>
              <dd className="mono">{h.screensConnected}</dd>
            </dl>
          </div>
        </section>
        <section className="card">
          <div className="card-head">Storage</div>
          <div className="card-body">
            <dl className="kv">
              <dt>Free space</dt>
              <dd>
                {diskLow ? <span className="badge err">✕ Disk low</span> : null}{' '}
                <span className="mono">
                  {gb(h.diskFreeBytes)} of {gb(h.diskTotalBytes)}
                </span>
              </dd>
              <dt>Last backup</dt>
              <dd className={h.lastBackupAt ? 'mono' : undefined}>{h.lastBackupAt ? new Date(h.lastBackupAt).toLocaleString() : 'None yet'}</dd>
              <dt>Event folder</dt>
              <dd>
                <CopyPath path={desk.dataDir} label="Copy the event folder path" />
              </dd>
              <dt>Log stream</dt>
              <dd className="mono">{state.meta.stream}</dd>
            </dl>
          </div>
        </section>
      </div>
    </>
  );
}
