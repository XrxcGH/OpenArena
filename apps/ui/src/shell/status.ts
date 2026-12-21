/**
 * The status words Groundwork products share: a noun,
 * a colon, and a lowercase state, always with a glyph, so color is never the
 * only cue. Kinetic says "Robot: connected"; OpenArena says "Field: connected".
 */

import { DISK_LOW_BYTES, message, says, type DeskInfo, type OpenArenaState, type RestartReason, type SourceState } from '@openarena/domain';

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

/**
 * Free space as Windows shows it (1024^3 bytes per GB): one decimal under 10 GB, whole numbers above. Null when
 * unknown. A share of the whole drive is the wrong measure for an event log: 4 GB free on a 950 GB drive is "0%".
 */
export function diskFreeText(desk: DeskInfo | null): string | null {
  const f = desk?.health.diskFreeBytes;
  if (f == null) return null;
  const gb = f / 1024 ** 3;
  return `${gb < 10 ? gb.toFixed(1) : Math.round(gb).toLocaleString()} GB`;
}

/** True when free space is under the fixed low line (DISK_LOW_BYTES, 2 GB), the same line on every page. */
export function diskLow(desk: DeskInfo | null): boolean {
  const f = desk?.health.diskFreeBytes;
  return f != null && f < DISK_LOW_BYTES;
}

/**
 * The restart notice says what changed. One reason: its own two sentences. Several: each change, then one line
 * that says to restart. A core that sends no reasons (an older one) gets the general sentence.
 */
export function restartNoticeText(reasons: readonly RestartReason[] | undefined): string {
  if (!reasons || reasons.length === 0) return says('setup.restartNeeded');
  if (reasons.length === 1) return says(`restart.${reasons[0]!}`);
  return `${reasons.map((r) => message(`restart.${r}`).what).join(' ')} Restart the core between matches to use these changes.`;
}
