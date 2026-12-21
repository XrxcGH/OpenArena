import type { DeskInfo } from '@openarena/domain';

/** The label for a field system source, from the program's list; the source itself when unknown. */
export function fieldSystemLabel(desk: DeskInfo | null, source: string | null | undefined): string | null {
  if (!source) return null;
  for (const p of desk?.programs ?? []) for (const f of p.fieldSystems) if (f.source === source) return f.label;
  return source;
}

/** The short mode word for badges and the title bar; modeBadge() gives the full sentence. */
export function modeWord(mode: 'linked' | 'allInOne' | null | undefined): string {
  if (mode === 'linked') return 'Linked';
  if (mode === 'allInOne') return 'All-in-one';
  return 'Mode not chosen';
}

/** Bytes as GB with one decimal. */
export function gb(bytes: number | null): string {
  return bytes === null ? 'Unknown' : `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/** "3 minutes ago" style, for health rows. */
export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return 'Never';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}
