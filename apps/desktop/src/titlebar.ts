/**
 * Window colors for the native title bar buttons and the first paint. They
 * mirror --titlebar-bg, --titlebar-text, and --bg in
 * surfaces/shared/brand/tokens.css (a test keeps them in step). The title bar
 * is neutral in both themes, never accent-colored.
 */

export type Theme = 'dark' | 'light';

export const TITLEBAR_HEIGHT = 40;

export const TITLEBAR_COLORS: Record<Theme, { color: string; symbolColor: string; height: number }> = {
  dark: { color: '#111418', symbolColor: '#f7f4ef', height: TITLEBAR_HEIGHT },
  light: { color: '#eae5dc', symbolColor: '#1c2126', height: TITLEBAR_HEIGHT },
};

/** The window background before the UI paints: Graphite in dark, Paper in light. */
export const WINDOW_BACKGROUND: Record<Theme, string> = {
  dark: '#1c2126',
  light: '#f7f4ef',
};

/**
 * The standby page for the moments the UI is not up (starting, restarting, a start failure): surfaces/shared/standby.html,
 * loaded from the app's own resources so it reaches the bundled brand fonts with no core running. It takes its text and
 * theme from the query. `boot` draws the startup screen (the OpenArena mark as the loader and the credit footer, as the
 * UI's #boot does) with the title as the status line below it, the same line the UI's #boot shows. `busy` is a page that
 * clears by itself (a restart). `done` is a page that waits for the operator (a start failure, or the core stopped
 * restarting), so its brackets stay still.
 */
export const STANDBY_PAGE = ['shared', 'standby.html'] as const;

export type StandbyState = 'boot' | 'busy' | 'done';

export function standbyQuery(title: string, body: string, theme: Theme, state: StandbyState = 'busy'): Record<string, string> {
  return { title, body, theme, ...(state === 'boot' ? { boot: '1' } : state === 'done' ? { done: '1' } : {}) };
}
