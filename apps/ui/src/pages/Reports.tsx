import { useState } from 'react';
import { message } from '@openarena/domain';
import { PageHeader } from '../shell/AdminGate.js';
import { Callout } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { useAction, usePoll } from './allinone/client.js';
import { Labeled, ReplyLine, Section } from './allinone/parts.js';

const EXPORTS: Array<[string, string]> = [
  ['teams.csv', 'Team list'],
  ['schedule.csv', 'Schedule'],
  ['results.csv', 'Results with every scoring value'],
  ['rankings.csv', 'Rankings with tiebreakers'],
  ['corrections.csv', 'Corrections and disputes report'],
  ['held.csv', 'Entries held when the mode changed'],
  ['bundle.json', 'Everything, with the event log, as JSON'],
];

interface BackupReply {
  ok: boolean;
  status: number;
  target: { label: string; path: string } | null;
  lastBackup: { at: string; ok: boolean; reason: string | null; locationLabel: string } | null;
  lastGoodBackup: { at: string; throughSeq: number } | null;
  ageMs: number | null;
  amber: boolean;
  says: string | null;
}

/** Result exports, the backup location and status, and staging a restore. */
export function ReportsPage(_props: PageProps) {
  const backupReply = usePoll('/api/backup', 5000);
  const backup = backupReply as unknown as BackupReply | null;
  const write = useAction();
  const now = useAction();
  const location = useAction();
  const restore = useAction();
  const [path, setPath] = useState('');
  const [label, setLabel] = useState('');
  const [restorePath, setRestorePath] = useState('');

  return (
    <>
      <PageHeader title="Reports and backup" sub="Result exports, the backup folder and its status, and a restore." />
      <Section title="Exports">
        <p className="aio-muted">Every file carries the record line. Spreadsheet formulas in team names are neutralized.</p>
        <div className="table-box">
          <table className="table">
            <thead>
              <tr>
                <th>Export</th>
                <th>File</th>
              </tr>
            </thead>
            <tbody>
              {EXPORTS.map(([name, label]) => (
                <tr key={name}>
                  <td>
                    <a href={`/api/export/${name}`} download={name}>
                      {label}
                    </a>
                  </td>
                  <td className="mono muted">{name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="actions end">
          <button type="button" className="btn" disabled={write.busy} onClick={() => void write.run('/api/export/write')}>
            Write every export to the event folder
          </button>
        </div>
        <ReplyLine reply={write.reply} done="Exports written to the exports folder." />
      </Section>

      <Section title="Backup">
        {backup && backup.status === 200 && !backup.target ? (
          // No folder yet: one warning, and the folder form below is the action (no Back up now that cannot act).
          <Callout kind="warn">{message('backup.noLocation').what} Set a backup folder below.</Callout>
        ) : backup && backup.status === 200 && backup.target ? (
          <>
            <p>
              Location: <strong>{backup.target.label}</strong> <span className="aio-muted">({backup.target.path})</span>
            </p>
            <p>
              {backup.lastGoodBackup
                ? `Last good backup ${Math.round((backup.ageMs ?? 0) / 60000)} minutes ago, through log entry ${backup.lastGoodBackup.throughSeq}.`
                : 'No backup has been written yet.'}
            </p>
            {backup.says || (backup.lastBackup && !backup.lastBackup.ok) ? (
              <Callout kind="warn">
                {[backup.says, backup.lastBackup && !backup.lastBackup.ok ? `The last try failed: ${backup.lastBackup.reason}` : null].filter(Boolean).join(' ')}
              </Callout>
            ) : null}
            <div className="actions end">
              <button type="button" className="btn primary" disabled={now.busy} onClick={() => void now.run('/api/backup/now')}>
                Back up now
              </button>
            </div>
            <ReplyLine reply={now.reply} done="Backup written." />
          </>
        ) : (
          <ReplyLine reply={backupReply} />
        )}
        <p className="aio-muted">
          OpenArena backs up after every commit and every 5 minutes. Choose a folder on another drive, such as a USB drive. Admin, on
          this computer only.
        </p>
        <div className="field-grid">
          <Labeled label="Backup folder">
            <input className="input" value={path} onChange={(e) => setPath(e.target.value)} />
          </Labeled>
          <Labeled label="Label (shown on screens)">
            <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} />
          </Labeled>
        </div>
        <div className="actions end">
          <button type="button" className="btn" disabled={location.busy || !path.trim()} onClick={() => void location.run('/api/backup/location', { path, label })}>
            Set backup folder
          </button>
        </div>
        <ReplyLine reply={location.reply} done="Backup folder set, and a first backup written." />
      </Section>

      <Section title="Restore from a backup">
        <p className="aio-muted">
          Use this when the desk computer is replaced. Type the backup folder, then restart OpenArena. The current event folder is kept
          beside the restored one, and the head referee confirms the next match before anything starts.
        </p>
        <div className="field-grid">
          <Labeled label="Backup folder to restore">
            <input className="input" value={restorePath} onChange={(e) => setRestorePath(e.target.value)} />
          </Labeled>
        </div>
        <div className="actions end">
          <button type="button" className="btn stop" disabled={restore.busy || !restorePath.trim()} onClick={() => void restore.run('/api/backup/restore', { path: restorePath })}>
            Restore at next start
          </button>
        </div>
        <ReplyLine reply={restore.reply} />
      </Section>
    </>
  );
}
