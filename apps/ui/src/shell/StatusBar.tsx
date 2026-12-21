/**
 * The status bar: left, the field link in words (or the core link while the
 * core cannot be reached); center, the event; right, screens, the log, the
 * disk, any fault, and the version. It fits by levels: the version goes first,
 * then the disk, then the words get shorter, then the fault chip says "Fault".
 */

import { useRef } from 'react';
import type { DeskInfo, OpenArenaState } from '@openarena/domain';
import type { CoreStatus } from '../api.js';
import { coreStatus, diskFreePercent, fieldStatus } from './status.js';
import { useFitLevel } from './useFitLevel.js';

const MAX_LEVEL = 4;

export function StatusBar({ status, desk }: { status: CoreStatus; desk: DeskInfo | null }) {
  const ref = useRef<HTMLElement>(null);
  const state: OpenArenaState | null = status.kind === 'up' ? status.state : null;
  const link = status.kind === 'up' && desk ? fieldStatus(state, desk) : coreStatus(status.kind === 'up' ? 'connecting' : status.kind);
  const h = desk?.health;
  const disk = diskFreePercent(desk);
  const fault = !desk ? null : !h?.logOk ? 'Log not writing' : desk.lan.restartNeeded && !desk.wizard.needed ? 'Restart needed' : disk !== null && disk < 5 ? 'Disk almost full' : null;
  const eventName = desk?.event?.shortName || desk?.event?.name || null;
  const key = [link.text, eventName, h?.screensConnected, h?.logOk, disk, fault, desk?.version].join('|');
  const level = useFitLevel(ref, MAX_LEVEL, key);
  const short = level >= 3;

  return (
    <footer ref={ref} className={`statusbar${level >= 3 ? ' statusbar-tight' : ''}`}>
      <div className="statusbar-cell" role="status" aria-live="polite">
        <span className={`statusbar-conn ${link.tone}`}>
          <span className="statusbar-icon" aria-hidden="true">
            {link.glyph}
          </span>
          {link.text}
        </span>
        {h?.restarts ? <span className="statusbar-text">{short ? `Restarts ${h.restarts}` : `Restarted ${h.restarts} times in 10 minutes`}</span> : null}
      </div>
      <div className="statusbar-cell statusbar-center">
        <span className="statusbar-text">{eventName ? `Event: ${eventName}` : 'Event: not set up'}</span>
      </div>
      <div className="statusbar-cell statusbar-right">
        {h ? (
          <>
            <span className="statusbar-item">{short ? `Screens ${h.screensConnected}` : `Screens ${h.screensConnected} connected`}</span>
            <span className={`statusbar-item${h.logOk ? '' : ' text-stop'}`}>{h.logOk ? '✓ Log OK' : '✕ Log failed'}</span>
          </>
        ) : null}
        {/* While the disk is the fault, the chip carries the percentage and the plain item goes, so the disk shows once. */}
        {level < 2 && disk !== null && fault !== 'Disk almost full' ? <span className="statusbar-item">Disk {disk}% free</span> : null}
        {fault ? (
          <span className="statusbar-item">
            <span className="badge warn">! {level >= 4 ? 'Fault' : fault === 'Disk almost full' ? `Disk ${disk}% free` : fault}</span>
          </span>
        ) : null}
        {level < 1 && desk ? <span className="statusbar-item mono">{desk.version}</span> : null}
      </div>
    </footer>
  );
}
