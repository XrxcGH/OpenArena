import { useState } from 'react';
import { lossRestores, message, says, type BackupCompare } from '@openarena/domain';
import { useDesk } from '../desk.js';
import { CompareLines } from '../events/EventDialogs.js';
import { compareSays } from '../lib/backupCompare.js';
import { stampOf } from '../lib/time.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { MainOnly } from '../shell/MainOnly.js';
import { Modal } from '../shell/Modal.js';
import { Callout, CopyPath } from '../shell/pageKit.js';
import { Settle } from '../shell/Settle.js';
import type { PageProps } from './index.js';
import { useAction, usePoll } from './allinone/client.js';
import { Labeled, ReplyLine, Section } from './allinone/parts.js';

const EXPORTS: Array<[string, string]> = [
  ['teams.csv', 'Team list'],
  ['schedule.csv', 'Schedule, with match names'],
  ['schedule-changes.csv', 'Schedule changes: swaps, no-shows, withdrawals, and late teams'],
  ['results.csv', 'Results with every scoring value'],
  ['rankings.csv', 'Rankings, with team names and named tiebreakers'],
  ['corrections.csv', 'Corrections and requests for review'],
  ['held.csv', 'Entries held when the mode changed'],
  ['alliances.csv', 'Alliances, with captains, picks, and backups'],
  ['playoffs.csv', 'Playoff bracket, with each series and its results'],
  ['pits.csv', "Pits, with each team's place"],
  ['bundle.json', 'Everything, with the event log, as JSON'],
];

/** The restore that waits. `compareState` is absent from an older core. */
interface StagedInfo {
  label: string;
  armed: boolean;
  compare?: BackupCompare | null;
  compareState?: 'done' | 'busy' | 'failed';
}

const COMPARING = 'OpenArena is still comparing this backup with the open event. Restart now and restore waits until that is done.';
const NOT_COMPARED = 'OpenArena could not compare this backup with the open event, so results may be missing from it. Check that the drive is plugged in. If you restore anyway, check the results against the paper score sheets.';

interface BackupReply {
  ok: boolean;
  status: number;
  target: { label: string; path: string; isDefault?: boolean; sameDrive?: boolean } | null;
  /** The default folder and same drive warnings. Absent from an older core. */
  warnings?: string[];
  /** A backup with this event key that OpenArena left alone because it holds another log. Absent from an older core. */
  kept?: { path: string; name: string } | null;
  lastBackup: { at: string; ok: boolean; reason: string | null; locationLabel: string } | null;
  lastGoodBackup: { at: string; throughSeq: number } | null;
  ageMs: number | null;
  amber: boolean;
  says: string | null;
  staged?: StagedInfo | null;
  restoreFailure?: { from: string; problems: string[]; at: string; keptIn?: string } | null;
}

/** What POST /api/backup/restore/check read from the backup. */
export interface RestoreCheck {
  label?: string;
  eventKey: string | null;
  writtenAt: string | null;
  throughSeq: number | null;
  files: number | null;
  otherEvent?: string | null;
  /** The backup next to the open event. Absent from an older core. */
  compare?: BackupCompare;
  /** On a run with no Events page, the folder the open event is kept in. */
  keptIn?: string | null;
  /** The setup files the backup lacks, and whether its event log has a copy. Absent from an older core. */
  missing?: Array<{ file: string; inLog: boolean }>;
}

const SETUP_FILES: Record<string, { is: string; then: string }> = {
  'event.json': { is: 'event settings file, event.json', then: 'After the restore the event has to be set up again.' },
  'teams.json': { is: 'team list file, teams.json', then: 'After the restore the team list is empty, so enter it again on the Teams page.' },
};

/** One sentence for each setup file the backup lacks. */
export function missingSays(missing: NonNullable<RestoreCheck['missing']>): string[] {
  return missing.map(({ file, inLog }) => `This backup has no ${SETUP_FILES[file]?.is ?? file}. ${inLog ? `OpenArena makes it from the event log in the backup${file === 'teams.json' ? ', without the team notes' : ''}.` : (SETUP_FILES[file]?.then ?? '')}`.trim());
}

export type BackupNote = { kind: 'info' | 'warn' | 'err'; text: string };

/** The warnings and failures the Backup section shows, most urgent last. */
export function backupNotes(b: Pick<BackupReply, 'says' | 'lastBackup'> & Partial<Pick<BackupReply, 'warnings' | 'restoreFailure'>>, timeZone?: string): BackupNote[] {
  const notes: BackupNote[] = [];
  for (const w of b.warnings ?? []) notes.push({ kind: 'warn', text: w });
  if (b.says) notes.push({ kind: 'warn', text: b.says });
  if (b.lastBackup && !b.lastBackup.ok) notes.push({ kind: 'err', text: `The last backup failed at ${stampOf(b.lastBackup.at, timeZone, true)}: ${b.lastBackup.reason ?? 'no reason was given.'} ${message('backup.failed').todo}`.trim() });
  if (b.restoreFailure) {
    const { from, problems, keptIn } = b.restoreFailure;
    const where = keptIn ? `OpenArena could not put the event back in its folder. Everything in it is kept beside that, in the folder ${keptIn}.` : 'The event folder is as it was before.';
    notes.push({ kind: 'err', text: `The restore from ${from} did not finish: ${problems[0] ?? ''} ${where}` });
  }
  return notes;
}

/** The rows the restore dialog shows about a backup. */
export function restoreRows(check: RestoreCheck, timeZone?: string): Array<[string, string]> {
  const unknown = 'Not recorded';
  return [
    ['Event key', check.eventKey ?? unknown],
    ['Written', check.writtenAt ? stampOf(check.writtenAt, timeZone, true) : unknown],
    ['Through log entry', check.throughSeq === null ? unknown : String(check.throughSeq)],
    ['Files', check.files === null ? unknown : String(check.files)],
  ];
}

const MISSING_LEAD = 'Missing after the restore';

/** What the restore question says about the open event: how the backup compares with it, that it is kept, and where. */
export function RestoreSummary({ info, timeZone }: { info: RestoreCheck; timeZone?: string | undefined }) {
  const compare = info.compare ? compareSays(info.compare, 'The open event', MISSING_LEAD, timeZone) : null;
  const where = info.keptIn ? `in a folder with "before-restore" in its name, in ${info.keptIn}` : `on the Events page and under File, Open event, marked "${says('events.movedAside')}"`;
  return (
    <>
      {info.otherEvent ? <Callout kind="warn">{info.otherEvent}</Callout> : null}
      {compare ? <CompareLines says={compare} /> : null}
      {missingSays(info.missing ?? []).map((t) => (
        <Callout key={t} kind="warn">
          {t}
        </Callout>
      ))}
      <p>{info.compare?.behind ? `The open event is kept as it is now. After the restore, find it ${where}.` : 'The current event folder is moved aside and kept.'}</p>
      <p>
        The event goes back to this backup. The head referee confirms the next match before anything starts. The restore runs only when you press Restart now and restore.
      </p>
    </>
  );
}

/** The core's words (LIBRARY_SAYS.emergency): a restore now would take the banner off every screen. */
const BANNER_UP = 'The emergency banner is up. Clear it first, so no screen drops it without someone deciding to.';

/** What the staged restore waits for. One that ran and failed is told apart from one that never ran. */
export function stagedSays(staged: { label: string; armed: boolean }, failed: boolean, banner = false): string {
  if (banner) return `A restore from ${staged.label} is waiting. ${BANNER_UP}${staged.armed ? '' : ' Then prepare the restore again, or cancel it.'}`;
  if (staged.armed) return `A restore from ${staged.label} is ready. It runs only when you press Restart now and restore. After any other close or restart, it still waits here.`;
  return failed ? `The restore from ${staged.label} did not finish. Prepare it again, or cancel it.` : `The restore from ${staged.label} did not run. Prepare it again, or cancel it.`;
}

const minutesAgo = (ms: number) => {
  const n = Math.floor(ms / 60_000);
  return n < 1 ? 'less than a minute ago' : n === 1 ? '1 minute ago' : `${n} minutes ago`;
};

/** The restore that waits, with what it would leave behind and its two buttons. */
export function StagedRestore({ staged, failed, banner, timeZone, restart, cancel, cancelBusy }: { staged: StagedInfo; failed: boolean; banner: boolean; timeZone?: string | undefined; restart: () => void; cancel: () => void; cancelBusy: boolean }) {
  return (
    <Callout kind="warn" role="status">
      <p>{stagedSays(staged, failed, banner)}</p>
      {staged.compare?.behind ? compareSays(staged.compare, 'The open event', MISSING_LEAD, timeZone).lines.map((l) => <p key={l}>{l}</p>) : null}
      {staged.compareState === 'busy' ? <p>{COMPARING}</p> : staged.compareState === 'failed' ? <p>{NOT_COMPARED}</p> : null}
      <Settle on={staged.label}>
        <div className="actions">
          <MainOnly>
            {staged.armed ? (
              <button type="button" className="btn warn" disabled={banner || staged.compareState === 'busy'} onClick={restart}>
                Restart now and restore
              </button>
            ) : null}
            <button type="button" className="btn" disabled={cancelBusy} onClick={cancel}>
              Cancel the restore
            </button>
          </MainOnly>
        </div>
      </Settle>
    </Callout>
  );
}

/** Result exports, the backup location and status, and staging a restore. */
export function ReportsPage({ state }: PageProps) {
  const backupReply = usePoll('/api/backup', 5000);
  const backup = backupReply as unknown as BackupReply | null;
  const write = useAction();
  const now = useAction();
  const location = useAction();
  const check = useAction();
  const restore = useAction();
  const cancel = useAction();
  const { desk, restartCore } = useDesk();
  const timeZone = desk.event?.timeZone;
  const bridge = typeof window === 'undefined' ? undefined : window.openarena?.desktop;
  const [path, setPath] = useState('');
  const [label, setLabel] = useState('');
  // The backup that still has lost results, so nobody has to type its path.
  const [restorePath, setRestorePath] = useState(() => desk.health?.logDamage?.find(lossRestores)?.backup?.path ?? '');
  const [checked, setChecked] = useState<{ path: string; info: RestoreCheck } | null>(null);
  const [adminCode, setAdminCode] = useState('');
  const closeCheck = () => {
    setChecked(null);
    setAdminCode('');
  };
  const checkBackup = async (from = restorePath) => {
    const r = await check.run('/api/backup/restore/check', { path: from });
    if (r?.ok) setChecked({ path: from, info: r as unknown as RestoreCheck });
  };
  const kept = backup && backup.status === 200 ? (backup.kept ?? null) : null;
  const stage = async () => {
    if (!checked) return;
    const r = await restore.run('/api/backup/restore', { path: checked.path, confirm: true, adminCode });
    setAdminCode('');
    if (r?.ok) {
      setChecked(null);
      cancel.clear();
    }
  };
  const staged = backup && backup.status === 200 ? (backup.staged ?? null) : null;
  const banner = state.alerts.emergency !== null;
  const locationWarnings = location.reply?.ok && Array.isArray(location.reply.warnings) ? (location.reply.warnings as string[]) : [];

  return (
    <>
      <PageHeader title="Reports and backup" sub="Result exports, the backup folder and its status, and a restore." />
      <Section title="Exports">
        <p className="aio-muted">A file shows the event as it is when you download it. Its name says which event, but not what time, so keep the newest one. The files are safe to open in a spreadsheet.</p>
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
        {bridge?.showSaved ? <p className="aio-muted">Files are saved in the exports folder of this event: {desk.dataDir}</p> : null}
        <div className="actions">
          {bridge?.showSaved ? (
            <button type="button" className="btn" onClick={() => void bridge.showSaved?.()}>
              Open folder
            </button>
          ) : null}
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
              Location: <strong>{backup.target.label}</strong>
            </p>
            {backup.target.path ? <CopyPath path={backup.target.path} label="Copy the backup folder path" /> : null}
            <p>
              {backup.lastGoodBackup
                ? `Last good backup ${minutesAgo(backup.ageMs ?? 0)}.`
                : 'No backup has been written yet.'}
            </p>
            {backupNotes(backup, timeZone).map((n, i) => (
              <Callout key={i} kind={n.kind} role={n.kind === 'err' ? 'alert' : undefined}>
                {n.text}
              </Callout>
            ))}
            <div className="actions">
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
          OpenArena backs up after every commit and every 5 minutes.
        </p>
        <MainOnly>
          <AdminGate what="set the backup folder">
            <div className="field-grid">
              <Labeled label="Backup folder" wide>
                <input className="input" value={path} onChange={(e) => setPath(e.target.value)} />
              </Labeled>
              <Labeled label="Name for this folder (for example: Blue USB drive)" wide>
                <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} />
              </Labeled>
            </div>
            <div className="actions">
              <button type="button" className="btn" disabled={location.busy || !path.trim()} onClick={() => void location.run('/api/backup/location', { path, label })}>
                Set backup folder
              </button>
            </div>
            <ReplyLine reply={location.reply} done="Backup folder set, and a first backup written." />
            {locationWarnings.map((w, i) => (
              <Callout key={i} kind="warn">
                {w}
              </Callout>
            ))}
          </AdminGate>
        </MainOnly>
      </Section>

      <Section title="Restore from a backup">
        {staged ? (
          <StagedRestore staged={staged} failed={Boolean(backup?.restoreFailure)} banner={banner} timeZone={timeZone} restart={() => void restartCore(true)} cancelBusy={cancel.busy} cancel={() => {
            restore.clear();
            void cancel.run('/api/backup/restore/cancel');
          }} />
        ) : null}
        <ReplyLine reply={cancel.reply} />
        <MainOnly>
          <AdminGate what="restore from a backup">
            <p className="aio-muted">
              Use this when the desk computer is replaced, or when the event log lost results. Type the backup folder and check it. The restore runs when you press Restart now and restore, and the head referee
              confirms the next match before anything starts.
            </p>
            <div className="field-grid">
              <Labeled label="Backup folder to restore" wide>
                <input className="input" value={restorePath} onChange={(e) => setRestorePath(e.target.value)} />
              </Labeled>
            </div>
            <div className="actions">
              {kept ? (
                <button
                  type="button"
                  className="btn"
                  disabled={check.busy}
                  onClick={() => {
                    setRestorePath(kept.path);
                    void checkBackup(kept.path);
                  }}
                >
                  Check {kept.name}
                </button>
              ) : null}
              <button type="button" className="btn" disabled={check.busy || !restorePath.trim()} onClick={() => void checkBackup()}>
                Check this backup
              </button>
            </div>
            {check.reply && !check.reply.ok ? <ReplyLine reply={check.reply} /> : null}
            {restore.reply?.ok && !staged && !banner ? <ReplyLine reply={restore.reply} /> : null}
          </AdminGate>
        </MainOnly>
        {checked ? (
          <Modal
            title="Restore from this backup?"
            onClose={closeCheck}
            busy={restore.busy}
            actions={
              <>
                <button type="button" className="btn" onClick={closeCheck} disabled={restore.busy}>
                  Keep the current event
                </button>
                <button type="button" className="btn warn" disabled={restore.busy || adminCode.length === 0} onClick={() => void stage()}>
                  Prepare the restore
                </button>
              </>
            }
          >
            <dl className="kv">
              {restoreRows(checked.info, timeZone).flatMap(([k, v]) => [<dt key={`${k}-k`}>{k}</dt>, <dd key={`${k}-v`}>{v}</dd>])}
            </dl>
            <RestoreSummary info={checked.info} timeZone={timeZone} />
            <Labeled label="Admin code">
              <input className="input" type="password" autoComplete="off" aria-label="Admin code" value={adminCode} onChange={(e) => setAdminCode(e.target.value)} />
            </Labeled>
            {restore.reply && !restore.reply.ok ? <ReplyLine reply={restore.reply} /> : null}
          </Modal>
        ) : null}
      </Section>
    </>
  );
}
