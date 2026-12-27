/**
 * The status bar: left, the field link in words (or the core link while the
 * core cannot be reached); center, the event; right, screens, the log, the
 * disk, and the version. Each item shows its own state in place, so one fault
 * never hides another: the log turns into "Log not writing", the disk into
 * "Disk low". A restart is not a fault here; the restart notice owns it.
 * It fits by levels: the version goes first, then the disk while it is not
 * low, then the words get shorter, then the faults fold into one chip.
 */

import { useRef } from 'react';
import { lossOpen, type DeskInfo, type OpenArenaState } from '@openarena/domain';
import type { CoreStatus } from '../api.js';
import { Icon } from './icons.js';
import { screenCounts } from './alerts.js';
import { NOT_ANSWERING, coreStatus, deskFaults, diskFreeText, diskLow, fieldStatus } from './status.js';
import { useFitLevel } from './useFitLevel.js';

const MAX_LEVEL = 4;
const SHUT_LINK = { signIn: { tone: 'info', icon: 'clock', text: 'Second desk: not signed in' }, off: { tone: 'info', icon: 'clock', text: 'Second desk: turned off' } } as const;

export function StatusBar({ status, desk }: { status: CoreStatus; desk: DeskInfo | null }) {
  const ref = useRef<HTMLElement>(null);
  const state: OpenArenaState | null = status.kind === 'up' ? status.state : null;
  const waiting = status.kind === 'up' && status.waitingSince !== undefined;
  const link = status.kind === 'down' && status.shut ? SHUT_LINK[status.shut.why] : waiting ? NOT_ANSWERING : status.kind === 'up' && desk ? fieldStatus(state, desk) : coreStatus(status.kind === 'up' ? 'connecting' : status.kind);
  const h = desk?.health;
  const seen = screenCounts(desk?.screens);
  const disk = diskFreeText(desk);
  const low = diskLow(desk);
  const faults: string[] = [];
  if (h && !h.logOk) faults.push('Log not writing');
  if (low && disk) faults.push(`Disk low: ${disk} free`);
  const backupFailed = Boolean(state?.ops?.lastBackup && !state.ops.lastBackup.ok);
  if (backupFailed) faults.push('Backup failed');
  const codesFault = Boolean(desk?.accessFault);
  if (codesFault) faults.push('Codes file unreadable');
  const more = deskFaults(desk);
  faults.push(...more.map((f) => f.text));
  const eventName = desk?.event?.shortName || desk?.event?.name || null;
  const key = [link.text, eventName, seen?.screens, seen?.tablets, h?.screensConnected, h?.logOk, h?.unsaved, disk, faults.join('|'), state?.ops?.lastBackup?.ok, desk?.version].join('|');
  const level = useFitLevel(ref, MAX_LEVEL, key);
  const short = level >= 3;
  // At the last level the faults fold into one chip that still names each of them.
  const folded = level >= 4 && faults.length > 0;
  const faultText = faults.length > 0 ? `${faults.join('. ')}.` : '';

  return (
    <footer ref={ref} className={`statusbar${level >= 3 ? ' statusbar-tight' : ''}`}>
      <div className="statusbar-cell" role="status" aria-live="polite">
        <span className={`statusbar-conn ${link.tone}`}>
          <span className="statusbar-icon" aria-hidden="true">
            <Icon name={link.icon} size={14} />
          </span>
          {link.text}
        </span>
        {h?.restarts ? <span className="statusbar-text">{short ? `Restarts ${h.restarts}` : `Restarted ${h.restarts} times in 10 minutes`}</span> : null}
      </div>
      <div className="statusbar-cell statusbar-center">
        <span className="statusbar-text">{eventName ? `Event: ${eventName}` : status.kind === 'down' && status.shut ? '' : 'Event: not set up'}</span>
      </div>
      <div className="statusbar-cell statusbar-right">
        {/* Announces a fault as it opens or closes (sr-only takes no width), as Kinetic's status bar does. */}
        <span className="sr-only" role="status">
          {faultText}
        </span>
        {h ? (
          <>
            <span className="statusbar-item">{seen ? `Screens ${seen.screens}, tablets ${seen.tablets}` : `${h.screensConnected} connected`}</span>
            {waiting || status.kind === 'down' || (h.logOk && h.unsaved) ? (
              <span className="statusbar-item">
                <span className="badge err"><Icon name="alert" size={14} /> Saving is not confirmed</span>
              </span>
            ) : h.logOk && h.logDamage?.some(lossOpen) ? null : h.logOk ? (
              <span className="statusbar-item"><Icon name="check" size={14} /> Saving works</span>
            ) : folded ? null : (
              <span className="statusbar-item">
                <span className="badge err"><Icon name="x" size={14} /> Log not writing</span>
              </span>
            )}
          </>
        ) : null}
        {/* Low disk never drops; a disk with room is the first item to go after the version. */}
        {disk !== null && low && !folded ? (
          <span className="statusbar-item">
            <span className="badge warn"><Icon name="alert" size={14} /> Disk low: {short ? disk : `${disk} free`}</span>
          </span>
        ) : null}
        {backupFailed && !folded ? (
          <span className="statusbar-item">
            <span className="badge err"><Icon name="x" size={14} /> Backup failed</span>
          </span>
        ) : null}
        {codesFault && !folded ? (
          <span className="statusbar-item">
            <span className="badge err" title={desk?.accessFault ?? undefined}><Icon name="x" size={14} /> Codes file unreadable</span>
          </span>
        ) : null}
        {folded
          ? null
          : more.map((f) => (
              <span key={f.text} className="statusbar-item">
                <span className={`badge ${f.tone}`} title={f.says}>
                  <Icon name={f.tone === 'err' ? 'x' : 'alert'} size={14} /> {f.text}
                </span>
              </span>
            ))}
        {disk !== null && !low && level < 2 ? <span className="statusbar-item">Disk {disk} free</span> : null}
        {folded ? (
          <span className="statusbar-item">
            {/* The names ride in an sr-only child: a plain span cannot carry a name of its own. */}
            <span className="badge warn" title={faultText}>
              <Icon name="alert" size={14} /> {faults.length === 1 ? 'Fault' : `${faults.length} faults`}
              <span className="sr-only">: {faultText}</span>
            </span>
          </span>
        ) : null}
        {level < 1 && desk ? <span className="statusbar-item mono">{desk.version}</span> : null}
      </div>
    </footer>
  );
}
