/**
 * The status words Groundwork products share: a noun,
 * a colon, and a lowercase state, always with a glyph, so color is never the
 * only cue. Kinetic says "Robot: connected"; OpenArena says "Field: connected".
 */

import { DISK_LOW_BYTES, MATCH_STATE_TONE, matchShort, message, says, type DeskInfo, type MatchState, type OpenArenaState, type RestartReason, type SourceState } from '@openarena/domain';

export type Tone = 'ok' | 'info' | 'warn' | 'err' | 'off';

export interface StatusWord {
  tone: Tone;
  glyph: string;
  text: string;
}

/** What the status bar says a match on the field is doing, in all-in-one mode. */
export const FIELD_STATE_WORDS: Record<MatchState, string> = {
  scheduled: 'loaded',
  loaded: 'loaded',
  running: 'running',
  scoring: 'scoring',
  underReview: 'in review',
  committed: 'committed',
  posted: 'posted',
  aborted: 'stopped',
  replayPending: 'waiting for a replay',
};

const TONE_GLYPH: Record<Exclude<Tone, 'off'>, string> = { ok: '✓', info: '●', warn: '!', err: '✕' };

/**
 * The field: in linked mode the field adapter's state; in all-in-one mode the match on the field and what it is
 * doing (OpenArena is the field system then); before setup picks a mode, not set up.
 */
export function fieldStatus(state: OpenArenaState | null, desk: DeskInfo | null): StatusWord {
  const mode = state?.mode.fieldMode ?? desk?.event?.fieldSystemMode ?? null;
  if (mode === 'linked') {
    const row = desk?.sources.find((s) => s.id === 'field');
    return fieldWord(row?.state ?? 'absent');
  }
  if (mode === null) return { tone: 'off', glyph: '⏻', text: 'Field: not set up' };
  const on = Object.entries(state?.matches.onField ?? {}).find(([, k]) => k && state?.matches.byKey[k]);
  if (!on || !state) return { tone: 'ok', glyph: '✓', text: 'Field: all-in-one' };
  const m = state.matches.byKey[on[1]!]!;
  const fields = state.event.settings?.fields ?? desk?.event?.fields ?? [];
  const prefix = fields.length > 1 ? (fields.find((f) => f.fieldId === on[0])?.label ?? on[0]) : 'Field';
  const t = MATCH_STATE_TONE[m.state];
  const tone: Exclude<Tone, 'off'> = t === 'off' ? 'info' : t;
  return { tone, glyph: TONE_GLYPH[tone], text: `${prefix}: ${matchShort(m.match)} ${FIELD_STATE_WORDS[m.state]}` };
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
