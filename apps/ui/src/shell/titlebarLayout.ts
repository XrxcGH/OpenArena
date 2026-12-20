// Ported from Kinetic (Apache-2.0, Copyright 2026 Eric Dean). Values follow the Groundwork product UI guide.
// The title bar's narrow-width ladder: one pure function decides which form the bar shows,
// from intrinsic widths that TitleBar.tsx measures on an off-screen copy (so the result never depends on the form on
// screen and cannot oscillate).  No imports, no DOM: `node --test` loads it.
//
//   level 0  full menubar, labeled quick actions, every center segment at full width
//   level 1  labeled actions; the center drops segments (the last one is ellipsized, then dropped, and so on)
//   level 2  icon-only actions; the center is refit with the room that freed
//   level 3  icon-only actions; the center is hidden
//   level 4  the five menus fold into one Menu button (a safety net; the audit forces it with ?titlebarLevel=4)
//
// The center is centered in the WINDOW (the bar), not in the free space between the clusters: a center of width c fits
// when W/2 - c/2 >= L + gap and W/2 + c/2 <= R - gap, with L the right edge of the left cluster and R the left edge of
// the quick actions (or of the caption reserve).  Center hidden while the actions are labeled never happens.

export type TitlebarLevel = 0 | 1 | 2 | 3 | 4;

export interface TitlebarInput {
  /** Bar width, CSS px (the whole window width). */
  width: number;
  /** The right caption reserve (the native window buttons), CSS px. */
  reserve: number;
  /** Left inset + mark + the full menubar (intrinsic), CSS px. */
  leftW: number;
  /** Left inset + mark + the single Menu button (intrinsic), CSS px. */
  menuBtnW: number;
  /** The quick actions, intrinsic, labeled and icon-only (0 when there are none). */
  actionsW: [labeled: number, icon: number];
  /** Center segment widths in order ("OpenArena" first), each with its leading separator. */
  segW: number[];
  /** Each segment's width when ellipsized to its floor (equal to segW when it cannot shrink; "OpenArena" never does). */
  segMinW: number[];
  /** Least space between the center and each cluster (default 16). */
  gap?: number;
  /** Forced level (from ?titlebarLevel=N, audit only). */
  forceLevel?: TitlebarLevel;
}

export interface TitlebarLayout {
  level: TitlebarLevel;
  /** How many center segments show (0 = the center is hidden). */
  count: number;
  /** Indexes of the shown segments that are ellipsized. */
  ellipsize: number[];
}

/** Width at or below which a fit counts (rounding of measured widths). */
const EPS = 0.5;

/** The widest center that keeps true centering between a left cluster ending at `left` and a right part `right` wide. */
function centerRoom(width: number, left: number, right: number, gap: number): number {
  const half = Math.min(width / 2 - left - gap, width / 2 - right - gap);
  return Math.max(0, 2 * half);
}

function sum(a: number[], n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) s += a[i] ?? 0;
  return s;
}

/**
 * The segments that fit in `room`: all at full width; else, from the last segment back, ellipsize it (when it can
 * shrink) and then drop it; "OpenArena" (segment 0) is never ellipsized.  count 0 when even "OpenArena" does not fit.
 */
export function fitCenter(room: number, segW: number[], segMinW: number[]): { count: number; ellipsize: number[] } {
  const n = segW.length;
  if (!n) return { count: 0, ellipsize: [] };
  if (sum(segW, n) <= room + EPS) return { count: n, ellipsize: [] };
  for (let i = n - 1; i >= 1; i--) {
    const full = segW[i] ?? 0;
    const min = Math.min(segMinW[i] ?? full, full);
    if (min < full && sum(segW, i) + min <= room + EPS) return { count: i + 1, ellipsize: [i] };
    if (sum(segW, i) <= room + EPS) return { count: i, ellipsize: [] };
  }
  return { count: 0, ellipsize: [] };
}

export function titlebarLayout(i: TitlebarInput): TitlebarLayout {
  const gap = i.gap ?? 16;
  const W = Math.max(0, i.width);
  const reserve = Math.max(0, i.reserve);
  const [labeled, icon] = i.actionsW;
  const n = i.segW.length;
  const fitWith = (left: number, actions: number) => fitCenter(centerRoom(W, left, reserve + actions, gap), i.segW, i.segMinW);

  const forced = i.forceLevel;
  if (forced !== undefined) {
    if (forced === 0) return { level: 0, count: n, ellipsize: [] };
    if (forced === 1) return { level: 1, ...fitWith(i.leftW, labeled) };
    if (forced === 2) return { level: 2, ...fitWith(i.leftW, icon) };
    if (forced === 3) return { level: 3, count: 0, ellipsize: [] };
    return { level: 4, ...fitWith(i.menuBtnW, icon) };
  }

  const l1 = fitWith(i.leftW, labeled);
  if (l1.count === n && !l1.ellipsize.length) return { level: 0, ...l1 };
  if (l1.count > 0) return { level: 1, ...l1 };
  const l2 = fitWith(i.leftW, icon);
  if (l2.count > 0) return { level: 2, ...l2 };
  if (i.leftW + gap + icon + reserve <= W + EPS) return { level: 3, count: 0, ellipsize: [] };
  return { level: 4, ...fitWith(i.menuBtnW, icon) };
}
