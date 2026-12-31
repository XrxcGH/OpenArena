/**
 * Which pages the desktop app opens in their own window: only OpenArena's
 * screens and tablet pages under /s/, from the core on this computer. Pure,
 * so it is tested without Electron. Surface windows get no preload, so a
 * screen never reaches the desktop bridge.
 */

export const SURFACE_KINDS = ['display', 'timer', 'pit', 'testcard', 'score', 'ref'] as const;
export type SurfaceKind = (typeof SURFACE_KINDS)[number];

const SURFACE_PATH = /^\/s\/(display|timer|pit|testcard|score|ref)\/$/;
const SURFACE_PARAM = /^[A-Za-z0-9 _-]{1,40}$/;
/** A screen's name takes letters of every language, as the core does (SCREEN_NAME in domain/crowd.ts). */
const KEPT_PARAMS = { station: SURFACE_PARAM, field: SURFACE_PARAM, name: /^[\p{L}\p{N} _-]{1,24}$/u } as const;

const TITLES: Record<SurfaceKind, string> = {
  display: 'Audience display',
  timer: 'Field timer',
  pit: 'Pit display',
  testcard: 'Test card',
  score: 'Scorer',
  ref: 'Head referee panel',
};

/**
 * The canonical surface path, such as '/s/ref/?field=1', when the URL is one of OpenArena's surfaces on one of
 * these origins. Only station, field, and name are kept; any other query is dropped. Null for anything else.
 */
export function surfacePathFrom(url: string, origins: Array<string | null>): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!origins.some((o) => o !== null && o === u.origin)) return null;
  if (!SURFACE_PATH.test(u.pathname)) return null;
  const q = new URLSearchParams();
  for (const [k, allowed] of Object.entries(KEPT_PARAMS)) {
    const v = u.searchParams.get(k);
    if (v === null) continue;
    if (!allowed.test(v)) return null;
    q.set(k, v);
  }
  const query = q.toString();
  return query ? `${u.pathname}?${query}` : u.pathname;
}

/** A root-relative surface path from the operator UI, checked the same way. */
export function surfacePathOk(path: string): string | null {
  if (typeof path !== 'string' || !path.startsWith('/')) return null;
  return surfacePathFrom(`http://x${path}`, ['http://x']);
}

/** The window title, such as 'OpenArena: Head referee panel'. */
export function surfaceTitle(path: string): string {
  const kind = /^\/s\/([a-z]+)\//.exec(path)?.[1] as SurfaceKind | undefined;
  return `OpenArena: ${kind && kind in TITLES ? TITLES[kind] : 'Screen'}`;
}

export interface ScreenChoice {
  id: number;
  label: string;
  primary: boolean;
  width: number;
  height: number;
}

/**
 * The displays a screen may open full screen on. The display that holds the main window is left out, so a
 * full-screen surface never covers the event bar's Stop All.
 */
export function screenChoices(displays: Array<{ id: number; label?: string; size: { width: number; height: number } }>, primaryId: number, mainWindowDisplayId: number | null = null): ScreenChoice[] {
  return displays
    .map((d, i) => ({ id: d.id, label: d.label || `Display ${i + 1}`, primary: d.id === primaryId, width: d.size.width, height: d.size.height }))
    .filter((c) => c.id !== mainWindowDisplayId);
}

/**
 * True when a surface window must leave full screen: it is full screen on the display that holds the main
 * window, so it would cover the event bar's Stop All. Checked again whenever a display or a window moves.
 */
export function coversMainWindow(fullScreen: boolean, surfaceDisplayId: number, mainWindowDisplayId: number | null): boolean {
  return fullScreen && mainWindowDisplayId !== null && surfaceDisplayId === mainWindowDisplayId;
}
