/**
 * The basic source health panel: one row per source this beta has (the
 * match timer and manual entry, plus the field system in linked mode), each
 * with a state, a color word, and one line that says why.
 */

import { statfsSync } from 'node:fs';
import type { AnyEnvelope } from '@openarena/event-log';
import type { OpenArenaState, SourceHealthRow, StoredEvent } from '@openarena/domain';

const MINUTE = 60_000;

function lastAt(events: readonly AnyEnvelope[], pred: (e: AnyEnvelope) => boolean): string | null {
  for (let i = events.length - 1; i >= 0; i -= 1) if (pred(events[i]!)) return events[i]!.at;
  return null;
}

function perMinute(events: readonly AnyEnvelope[], pred: (e: AnyEnvelope) => boolean, now: number): number {
  let n = 0;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i]!;
    if (now - Date.parse(e.at) > MINUTE) break;
    if (pred(e)) n += 1;
  }
  return n;
}

const isTimer = (e: AnyEnvelope) => e.source === 'timer' || ((e.source === 'openarena' && (e.type === 'match.period' || e.type === 'match.started' || e.type === 'match.ended')));
const isManual = (e: AnyEnvelope) => e.source === 'manual';

export function sourceRows(state: OpenArenaState, event: StoredEvent | null, recent: readonly AnyEnvelope[], fieldSystemLabel: string | null, now: number): SourceHealthRow[] {
  const mode = event?.fieldSystemMode ?? state.mode.fieldMode;
  const rows: SourceHealthRow[] = [];
  const timerLast = lastAt(recent, isTimer);
  rows.push({
    id: 'timer',
    name: 'Match timer',
    kind: 'OpenArena',
    state: mode === 'allInOne' ? 'live' : 'off',
    says:
      mode === 'allInOne'
        ? 'OpenArena\'s own timer is the field clock in all-in-one mode.'
        : mode === 'linked'
          ? `${fieldSystemLabel ?? 'The field system'} runs the clock in linked mode, so OpenArena's timer is off.`
          : 'The timer starts once the event has a field system mode.',
    lastGoodAt: timerLast,
    eventsPerMinute: perMinute(recent, isTimer, now),
    errors10m: 0,
    domains: ['match state'],
  });
  rows.push({
    id: 'manual',
    name: 'Manual entry',
    kind: 'Console',
    state: mode === 'allInOne' ? 'live' : 'off',
    says:
      mode === 'allInOne'
        ? 'Console entries arrive at the head referee panel as one more scorer station.'
        : mode === 'linked'
          ? 'This beta has no manual entry in linked mode.'
          : 'Manual entry opens once the event has a field system mode.',
    lastGoodAt: lastAt(recent, isManual),
    eventsPerMinute: perMinute(recent, isManual, now),
    errors10m: 0,
    domains: mode === 'allInOne' ? ['final score'] : ['match state', 'final score', 'schedule', 'rankings'],
  });
  if (mode === 'linked') {
    rows.push({
      id: 'field',
      name: fieldSystemLabel ?? 'Field system',
      kind: 'Field adapter',
      state: 'absent',
      says: `The ${fieldSystemLabel ?? 'field system'} adapter is not in this beta, so this row stays gray and screens stay on standby. Show matches and scores from the field system itself.`,
      lastGoodAt: null,
      eventsPerMinute: 0,
      errors10m: 0,
      domains: [],
    });
  }
  return rows;
}

export function diskSpace(path: string): { free: number | null; total: number | null } {
  try {
    const s = statfsSync(path);
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  } catch {
    return { free: null, total: null };
  }
}

export function lastBackupAt(recent: readonly AnyEnvelope[]): string | null {
  return lastAt(recent, (e) => e.type === 'desk.backup.written' && (e.data as { ok?: unknown }).ok === true);
}
