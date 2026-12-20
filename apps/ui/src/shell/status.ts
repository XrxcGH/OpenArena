/**
 * The shared status words (the Groundwork product UI guide, section 5): a noun,
 * a colon, and a lowercase state, always with a glyph, so color is never the
 * only cue. Kinetic says "Robot: connected"; OpenArena says "Field: connected".
 */

import type { DeskInfo, OpenArenaState, SourceState } from '@openarena/domain';

export type Tone = 'ok' | 'info' | 'warn' | 'err' | 'off';

export interface StatusWord {
  tone: Tone;
  glyph: string;
  text: string;
}

/** The field link: off in all-in-one mode (no field system), else the field adapter's state. */
export function fieldStatus(state: OpenArenaState | null, desk: DeskInfo | null): StatusWord {
  const mode = state?.mode.fieldMode ?? desk?.event?.fieldSystemMode ?? null;
  if (mode !== 'linked') return { tone: 'off', glyph: '⏻', text: 'Field: off' };
  const row = desk?.sources.find((s) => s.id === 'field');
  return fieldWord(row?.state ?? 'absent');
}

export function fieldWord(s: SourceState): StatusWord {
  switch (s) {
    case 'live':
      return { tone: 'ok', glyph: '✓', text: 'Field: connected' };
    case 'connecting':
      return { tone: 'info', glyph: '…', text: 'Field: connecting…' };
    case 'stale':
    case 'changed':
      return { tone: 'warn', glyph: '⟲', text: 'Field: reconnecting' };
    case 'off':
      return { tone: 'off', glyph: '⏻', text: 'Field: off' };
    default:
      return { tone: 'err', glyph: '✕', text: 'Field: disconnected' };
  }
}

/** The core link, shown in place of the field while the core cannot be reached. */
export function coreStatus(kind: 'connecting' | 'up' | 'down'): StatusWord {
  if (kind === 'up') return { tone: 'ok', glyph: '✓', text: 'Core: connected' };
  if (kind === 'down') return { tone: 'err', glyph: '✕', text: 'Core: disconnected' };
  return { tone: 'info', glyph: '…', text: 'Core: connecting…' };
}

/** Free disk space as a whole percent, or null when unknown. */
export function diskFreePercent(desk: DeskInfo | null): number | null {
  const h = desk?.health;
  if (!h || h.diskFreeBytes === null || !h.diskTotalBytes) return null;
  return Math.round((h.diskFreeBytes / h.diskTotalBytes) * 100);
}
