import type { AnyEnvelope, DeskBackupWritten, DeskMatchStartOverride } from '@fieldside/event-log';
import type { OpsSlice } from '@fieldside/domain';

/** Backups, restore confirmation, and logged start overrides. */
export function opsSlice(slice: OpsSlice, ev: AnyEnvelope): OpsSlice {
  switch (ev.type) {
    case 'desk.backup.written': {
      const d = ev.data as unknown as DeskBackupWritten;
      const status = { at: ev.at, throughSeq: d.throughSeq, ok: d.ok, locationLabel: d.locationLabel, reason: d.reason ?? null };
      return { ...slice, lastBackup: status, lastGoodBackup: d.ok ? status : slice.lastGoodBackup };
    }
    case 'desk.backup.restored':
      return { ...slice, restoredAwaitingConfirm: true };
    case 'desk.restore.confirmed':
      return { ...slice, restoredAwaitingConfirm: false };
    case 'desk.match.startOverride': {
      const d = ev.data as unknown as DeskMatchStartOverride;
      return { ...slice, startOverrides: [...slice.startOverrides, { matchKey: d.matchKey, missing: [...d.missing], at: ev.at }] };
    }
    default:
      return slice;
  }
}
