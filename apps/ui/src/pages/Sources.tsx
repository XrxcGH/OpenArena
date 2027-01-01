import { says, type SourceState } from '@openarena/domain';
import { useDesk } from '../desk.js';
import { screenCounts } from '../shell/alerts.js';
import { ago, gb } from '../lib/labels.js';
import { stampOf } from '../lib/time.js';
import { PageHeader } from '../shell/AdminGate.js';
import { certificateNote, damagedWord, diskLow, logDamageNotes, setupRepairNotes } from '../shell/status.js';
import { useSecondDesk } from '../shell/MainOnly.js';
import { Icon } from '../shell/icons.js';
import { Card, CopyPath, TableBox } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { usePoll } from './allinone/client.js';

/** What GET /api/backup says about where backups go and how the last one went. */
interface BackupGlance {
  status: number;
  target: { label: string; isDefault?: boolean; sameDrive?: boolean } | null;
  lastBackup: { at: string; ok: boolean; reason: string | null } | null;
}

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
export function SourcesPage(_props: PageProps) {
  const { desk } = useDesk();
  const second = useSecondDesk();
  const h = desk.health;
  const seen = screenCounts(desk.screens);
  const tz = desk.event?.timeZone;
  const low = diskLow(desk);
  const certNote = certificateNote(desk);
  const backupReply = usePoll('/api/backup', 5000) as unknown as BackupGlance | null;
  const backup = backupReply && backupReply.status === 200 ? backupReply : null;
  const lastBackupFailed = backup?.lastBackup && !backup.lastBackup.ok ? backup.lastBackup : null;
  return (
    <>
      <PageHeader title="Sources and health" sub={`Where each kind of data comes from, and how ${second ? 'the OpenArena computer' : 'this computer'} is doing.`} />
      <Card title="Sources">
        <TableBox>
          <table className="table sources-table">
            <thead>
              <tr>
                <th>Source</th>
                <th>State</th>
                <th>Gives</th>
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
                    {/* Live with nothing heard yet is ready, not live. */}
                    {s.state === 'live' && s.lastGoodAt === null ? <span className="badge off">Ready, no data yet</span> : <span className={`badge ${STATE_TONE[s.state]}`}>{STATE_WORD[s.state]}</span>}
                  </td>
                  <td>{s.domains.map((d, i) => (i === 0 ? d[0]!.toUpperCase() + d.slice(1) : d)).join(', ')}</td>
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
          <div className="card-head">{second ? 'The OpenArena computer' : 'This computer'}</div>
          <div className="card-body">
            <dl className="kv">
              <dt>Running since</dt>
              <dd className="mono">{stampOf(h.startedAt, tz, true)}</dd>
              <dt>Event log</dt>
              <dd>
                {h.logOk ? <span className="badge ok">Saving</span> : <span className="badge err">Not saving</span>}
                {h.logOk ? null : <div className="muted">The last write to the event log failed. Free disk space or check the drive. New entries are not saved until a write works.</div>}
                {logDamageNotes(desk).map((n) => (
                  <div key={n}>
                    <span className="badge err">Damaged</span> {n}
                  </div>
                ))}
                {setupRepairNotes(desk).map((n, i) => (
                  <div key={n}>
                    <span className="badge warn">{desk?.health?.setupRepairs?.[i]?.level ? 'Event level set back' : damagedWord(desk?.health?.setupRepairs?.[i]?.file ?? '')}</span> {n}
                  </div>
                ))}
                {h.snapshotOk === false ? (
                  <div>
                    <span className="badge warn"><Icon name="alert" size={14} /> Disk write failed</span> {says('log.snapshotFailed')}
                  </div>
                ) : null}
              </dd>
              {certNote ? (
                <>
                  <dt>Certificate</dt>
                  <dd>
                    <span className="badge warn"><Icon name="alert" size={14} /> Set up devices</span> {certNote}
                  </dd>
                </>
              ) : null}
              <dt>Response</dt>
              <dd>
                {h.maxLoopLagMs > 200 ? (
                  <span className="badge warn">
                    <Icon name="alert" size={14} /> Slow
                  </span>
                ) : (
                  'Normal'
                )}
                <div className="muted">Longest wait in the last 10 minutes: {h.maxLoopLagMs} ms</div>
              </dd>
              {desk.accessFault ? (
                <>
                  <dt>Codes file</dt>
                  <dd>
                    <span className="badge err">Cannot read</span> {desk.accessFault}
                  </dd>
                </>
              ) : null}
              <dt>Restarts in the last 10 minutes</dt>
              <dd className={h.restarts === null ? undefined : 'mono'}>{h.restarts === null ? 'Not counted without the desktop app' : h.restarts}</dd>
              <dt>Connected</dt>
              <dd className="mono">{seen ? `Screens ${seen.screens}, tablets ${seen.tablets}` : h.screensConnected}</dd>
              <dt>Log entries</dt>
              <dd className="mono">{h.lastSeq}</dd>
            </dl>
          </div>
        </section>
        <section className="card">
          <div className="card-head">Storage</div>
          <div className="card-body">
            <dl className="kv">
              <dt>Free space</dt>
              <dd>
                {low ? <span className="badge warn"><Icon name="alert" size={14} /> Disk low</span> : null}{' '}
                <span className="mono">
                  {gb(h.diskFreeBytes)} of {gb(h.diskTotalBytes)}
                </span>
              </dd>
              {backup?.target ? (
                <>
                  <dt>Backup folder</dt>
                  <dd>
                    {backup.target.label}
                    {backup.target.sameDrive ? (
                      <>
                        {' '}
                        <span className="badge warn"><Icon name="alert" size={14} /> Same drive</span>
                      </>
                    ) : null}
                  </dd>
                </>
              ) : null}
              <dt>Last backup</dt>
              {lastBackupFailed ? (
                <dd>
                  <span className="badge err">Failed</span> {stampOf(lastBackupFailed.at, tz, true)}: {lastBackupFailed.reason}
                </dd>
              ) : (
                <dd className={h.lastBackupAt ? 'mono' : undefined}>{h.lastBackupAt ? stampOf(h.lastBackupAt, tz, true) : 'None yet'}</dd>
              )}
              <dt>Event folder</dt>
              <dd>
                {desk.dataDir ? <CopyPath path={desk.dataDir} label="Copy the event folder path" /> : 'On the OpenArena computer'}
              </dd>
            </dl>
          </div>
        </section>
      </div>
    </>
  );
}
