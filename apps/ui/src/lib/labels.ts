import { matchShort, type DeskInfo } from '@openarena/domain';
import { parseMatchKey } from '@openarena/event-log';
import { coreNow } from './coreClock.js';

/** The short name of a match that may not be in this event's schedule, such as one in a backup: "Q5" for qm5. */
export function shortFromKey(key: string): string {
  const parts = parseMatchKey(key);
  return parts ? matchShort(parts) : key;
}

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
export function ago(iso: string | null, now = coreNow()): string {
  if (!iso) return 'Never';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Event dates as words: "Jan 16, 2027", "Jan 16 to 17, 2027", or "Jan 31 to Feb 1, 2027". Never a dash; empty when not set. */
export function dateRange(start: string | null | undefined, end?: string | null): string {
  const parse = (iso: string | null | undefined) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
    if (!m) return null;
    const month = MONTHS[Number(m[2]) - 1];
    return month ? { y: Number(m[1]), mon: month, d: Number(m[3]) } : null;
  };
  const a = parse(start);
  const b = parse(end);
  if (!a) return b ? `${b.mon} ${b.d}, ${b.y}` : '';
  if (!b || (a.y === b.y && a.mon === b.mon && a.d === b.d)) return `${a.mon} ${a.d}, ${a.y}`;
  if (a.y !== b.y) return `${a.mon} ${a.d}, ${a.y} to ${b.mon} ${b.d}, ${b.y}`;
  if (a.mon === b.mon) return `${a.mon} ${a.d} to ${b.d}, ${a.y}`;
  return `${a.mon} ${a.d} to ${b.mon} ${b.d}, ${a.y}`;
}
