/**
 * Backup and restore routes, spliced into API_ROUTES (allinone/api.ts).
 *
 * - Backups are on from the start (a folder on this computer until the admin
 *   chooses another), and every reply names the same drive warning.
 * - A restore is checked first, then staged with a confirm and the admin code
 *   typed again. It runs only when the operator restarts OpenArena from here,
 *   never after a crash or a supervisor kill, and it can be cancelled.
 */

import { basename, dirname } from 'node:path';
import { message, says, type Role } from '@openarena/domain';
import { codeDevice } from '../desk/access.js';
import { setupFilesMissing } from '../desk/eventStore.js';
import { LIBRARY_SAYS } from '../desk/library.js';
import { secondNever } from '../desk/second-desk.js';
import { EventFolder } from '../folder.js';
import { compareBackup, isOtherEvent } from '../log-compare.js';
import { DriveBusyError, DriveSilentError, readOutside } from '../outside.js';
import type { ApiRoute } from './api.js';
import { BACKUP_AMBER_MS, BACKUP_SAYS, backupInfo, backupProblems, driveSays, sameDrive, type RestoreStager } from './backup.js';

type Deps = Parameters<ApiRoute['handle']>[0];
type Ctx = Parameters<ApiRoute['handle']>[1];
type Reply = Awaited<ReturnType<ApiRoute['handle']>>;

/** What the restore routes need beyond ApiDeps. core.ts passes it as apiDeps.restore. */
export interface RestoreDeps {
  stager: RestoreStager;
  /** The folder that holds every event folder, or null on a pinned run. */
  eventsRoot: string | null;
  currentEventKey: () => string;
  /** True when another event on this computer uses this key. */
  keyTakenByOther: (key: string) => boolean;
  /** Writes desk.config.changed with the section, byRole, and these details. */
  logChange: (data: { section: string; byRole: string } & Record<string, unknown>) => void;
}

const ok = (body: unknown = { ok: true }): Reply => ({ status: 200, body });
const fail = (status: number, text: string, problems?: string[]): Reply => ({ status, body: { ok: false, says: text, ...(problems ? { problems } : {}) } });

const restoreOf = (d: Deps): RestoreDeps | null => (d as Deps & { restore?: RestoreDeps }).restore ?? null;
const pathOf = (c: Ctx): string => (typeof c.body.path === 'string' ? c.body.path.trim() : '');

const ADMIN: Role[] = ['admin'];

/** How long a page that asks every few seconds waits for the backup drive, and a person who asked for a check. */
const POLL_WAIT_MS = 4000;
const CHECK_WAIT_MS = 30_000;
/** After this long of nothing but "busy", a page is told that there is no comparison, so no button waits for good. */
const BUSY_LIMIT_MS = 2 * CHECK_WAIT_MS;
const busySince = new WeakMap<RestoreStager, number>();

/** What `use` says about a backup folder, or that its drive does not answer. */
const reading = (path: string, use: () => Reply): Promise<Reply> =>
  readOutside(path, CHECK_WAIT_MS, use).catch((err) => {
    if (err instanceof DriveSilentError) return fail(503, driveSays(err));
    throw err;
  });

/** Folder paths stay on this computer: any other device gets the names alone. */
async function backupStatus(d: Deps, c: Ctx): Promise<Reply> {
  const t = d.backups.target();
  const last = d.engine.state.ops.lastGoodBackup;
  const ageMs = last ? d.now() - Date.parse(last.at) : null;
  const r = restoreOf(d);
  const staged = r?.stager.staged() ?? null;
  const kept = d.backups.kept();
  const failure = r?.stager.lastFailure() ?? null;
  // Matches go on after a restore is staged, so what it would leave behind is read again each time.
  let silent: string | null = null;
  let busy = false;
  const compare = staged?.armed
    ? await readOutside(staged.path, POLL_WAIT_MS, () => (backupProblems(staged.path).length === 0 ? compareBackup(d.folder.root, staged.path) : null)).catch((err) => {
        if (err instanceof DriveBusyError) busy = true;
        else if (err instanceof DriveSilentError) silent = driveSays(err);
        return null;
      })
    : null;
  let compareState: 'done' | 'busy' | 'failed' = compare ? 'done' : 'failed';
  if (r && busy) {
    const since = busySince.get(r.stager) ?? performance.now();
    busySince.set(r.stager, since);
    if (performance.now() - since < BUSY_LIMIT_MS) compareState = 'busy';
  } else if (r) busySince.delete(r.stager);
  return ok({
    target: t ? { label: t.label, path: c.loopback ? t.path : '', isDefault: t.isDefault, sameDrive: sameDrive(t.path, d.folder.root) } : null,
    warnings: [...(silent ? [silent] : []), ...d.backups.targetWarnings(d.folder.root)],
    kept: kept && !c.loopback ? { ...kept, path: '' } : kept,
    lastBackup: d.engine.state.ops.lastBackup,
    lastGoodBackup: last,
    ageMs,
    amber: ageMs === null || ageMs > BACKUP_AMBER_MS,
    says: !t ? says('backup.noLocation') : ageMs !== null && ageMs > BACKUP_AMBER_MS ? says('backup.stale') : null,
    restoredAwaitingConfirm: d.engine.state.ops.restoredAwaitingConfirm,
    // The staged restore names its backup by label; the full path stays on this computer.
    staged: staged ? { label: staged.label, eventKey: staged.eventKey, writtenAt: staged.writtenAt, throughSeq: staged.throughSeq, stagedAt: staged.stagedAt, armed: staged.armed, compare, ...(staged.armed ? { compareState } : {}) } : null,
    restoreFailure: failure && !c.loopback ? { ...failure, ...(failure.keptIn ? { keptIn: basename(failure.keptIn) } : {}) } : failure,
  });
}


/** Problems with a backup to restore, or the 409 for a key another event uses. Only inside `reading`. */
function checkBackup(d: Deps, r: RestoreDeps, path: string): Reply | null {
  const problems = path ? backupProblems(path) : ['Type the backup folder to restore from.'];
  if (problems.length > 0) return fail(422, 'Nothing was restored.', problems);
  const info = backupInfo(path);
  if (info.eventKey && info.eventKey !== r.currentEventKey() && r.keyTakenByOther(info.eventKey)) return fail(409, BACKUP_SAYS.keyClash(info.eventKey));
  return null;
}

export const BACKUP_API_ROUTES: ApiRoute[] = [
  { method: 'GET', path: '/api/backup', roles: ['desk', 'admin', 'official'], loopbackOnly: false, says: 'Backup location, warnings, the last backup, and any staged restore.', handle: backupStatus },
  {
    method: 'POST',
    path: '/api/backup/now',
    roles: ['desk', 'admin'],
    loopbackOnly: false,
    says: 'Writes a backup now.',
    handle: async (d) => {
      const r = await d.backupNow('manual');
      if (!r) return fail(409, says('backup.noLocation'));
      return r.ok ? ok() : fail(500, `${r.reason ?? ''} ${message('backup.failed').todo}`.trim());
    },
  },
  {
    method: 'POST',
    path: '/api/backup/location',
    roles: ADMIN,
    ...secondNever('Folder paths are chosen only there.'),
    says: 'Sets the backup folder (on this computer).',
    handle: async (d, c) => {
      const problems = await d.backups.setTarget(c.body.path, c.body.label, d.folder.root, restoreOf(d)?.eventsRoot ?? null);
      if (problems.length > 0) return fail(422, 'The backup folder was not set.', problems);
      d.configChanged('backup', 'admin');
      const r = await d.backupNow('manual');
      return ok({ ok: true, firstBackup: r, warnings: d.backups.targetWarnings(d.folder.root) });
    },
  },
  {
    method: 'POST',
    path: '/api/backup/restore/check',
    roles: ADMIN,
    ...secondNever('A restore is made only there.'),
    says: 'Reads a backup folder before a restore (on this computer).',
    handle: (d, c) => {
      const r = restoreOf(d);
      if (!r) return fail(409, 'This run cannot restore. Restart OpenArena and try again.');
      const path = pathOf(c);
      return reading(path, () => {
        const refused = checkBackup(d, r, path);
        if (refused) return refused;
        const info = backupInfo(path);
        const current = r.currentEventKey();
        const otherEvent = info.eventKey && info.eventKey !== current ? BACKUP_SAYS.otherEvent(info.eventKey, current) : info.eventKey && isOtherEvent(d.folder.root, path) ? BACKUP_SAYS.sameKey : null;
        return ok({ ok: true, label: basename(path), ...info, otherEvent, compare: compareBackup(d.folder.root, path), keptIn: r.eventsRoot ? null : dirname(d.folder.root), missing: setupFilesMissing(new EventFolder(path)) });
      });
    },
  },
  {
    method: 'POST',
    path: '/api/backup/restore',
    roles: ADMIN,
    ...secondNever('A restore is made only there.'),
    says: 'Stages a restore for the next restart from here, with a confirm and the admin code (on this computer).',
    handle: async (d, c) => {
      const r = restoreOf(d);
      if (!r) return fail(409, 'This run cannot restore. Restart OpenArena and try again.');
      if (c.body.confirm !== true) return fail(400, BACKUP_SAYS.confirmFirst);
      if (d.engine.state.alerts.emergency) return fail(409, LIBRARY_SAYS.emergency);
      const code = c.body.adminCode;
      if (typeof code !== 'string' || code.length === 0) return fail(403, says('access.adminCodeNeeded'));
      const check = await d.access.check(codeDevice(c.req), code, { address: c.req.socket.remoteAddress ?? '', loopback: c.loopback });
      if (!check.ok) return fail(403, check.says);
      const path = pathOf(c);
      let info = null as ReturnType<typeof backupInfo> | null;
      const refused = await reading(path, () => checkBackup(d, r, path) ?? ok((info = backupInfo(path))));
      if (!info) return refused;
      const staged = await r.stager.stage({ path, label: basename(path), eventKey: info.eventKey, writtenAt: info.writtenAt, throughSeq: info.throughSeq }, new Date(d.now()));
      r.logChange({ section: 'restore', byRole: 'admin', action: 'staged' });
      return ok({ ok: true, says: BACKUP_SAYS.staged, staged: { label: staged.label, eventKey: staged.eventKey, writtenAt: staged.writtenAt, throughSeq: staged.throughSeq, stagedAt: staged.stagedAt, armed: staged.armed } });
    },
  },
  {
    method: 'POST',
    path: '/api/backup/restore/cancel',
    roles: ADMIN,
    ...secondNever('A restore is made only there.'),
    says: 'Cancels a staged restore (on this computer).',
    handle: async (d) => {
      const r = restoreOf(d);
      if (!r) return ok({ ok: true, says: BACKUP_SAYS.noneStaged });
      const keptIn = r.stager.lastFailure()?.keptIn;
      const had = await r.stager.cancel();
      if (had) r.logChange({ section: 'restore', byRole: 'admin', action: 'cancelled' });
      return ok({ ok: true, says: had && keptIn ? BACKUP_SAYS.cancelledKeptIn(keptIn) : had ? BACKUP_SAYS.cancelled : BACKUP_SAYS.noneStaged });
    },
  },
];
