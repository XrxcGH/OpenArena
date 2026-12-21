/**
 * Window colors for the native title bar buttons and the first paint. They
 * mirror --titlebar-bg, --titlebar-text, and --bg in
 * surfaces/shared/brand/tokens.css for each color theme and mode (a test keeps
 * them in step). Iris (Iris Ink) is the default; Graphite is the other choice.
 */

export type Theme = 'dark' | 'light';

/** The color theme, picked per computer in Settings, Appearance. */
export type Colors = 'iris' | 'graphite';

export const TITLEBAR_HEIGHT = 40;

export const TITLEBAR_COLORS: Record<Colors, Record<Theme, { color: string; symbolColor: string; height: number }>> = {
  iris: {
    dark: { color: '#0d0914', symbolColor: '#f5f1fb', height: TITLEBAR_HEIGHT },
    light: { color: '#e7def3', symbolColor: '#1e1530', height: TITLEBAR_HEIGHT },
  },
  graphite: {
    dark: { color: '#111418', symbolColor: '#f7f4ef', height: TITLEBAR_HEIGHT },
    light: { color: '#eae5dc', symbolColor: '#1c2126', height: TITLEBAR_HEIGHT },
  },
};

/** The window background before the UI paints: --bg of the theme and mode. */
export const WINDOW_BACKGROUND: Record<Colors, Record<Theme, string>> = {
  iris: { dark: '#15101f', light: '#f6f2fb' },
  graphite: { dark: '#1c2126', light: '#f7f4ef' },
};

/** A saved color theme, or Iris for anything else. */
export function readColors(value: unknown): Colors {
  return value === 'graphite' ? 'graphite' : 'iris';
}

/**
 * The standby page for the moments the UI is not up (starting, restarting, a start failure): surfaces/shared/standby.html,
 * loaded from the app's own resources so it reaches the bundled brand fonts with no core running. It takes its text,
 * mode (theme), and color theme (colors) from the query. `boot` draws the startup screen (the OpenArena mark as the loader and the credit footer, as the
 * UI's #boot does) with the title as the status line below it, the same line the UI's #boot shows. `busy` is a page that
 * clears by itself (a restart). `done` is a page that waits for the operator (a start failure, or the core stopped
 * restarting), so its brackets stay still.
 */
export const STANDBY_PAGE = ['shared', 'standby.html'] as const;

export type StandbyState = 'boot' | 'busy' | 'done';

export function standbyQuery(title: string, body: string, theme: Theme, state: StandbyState = 'busy', colors: Colors = 'iris'): Record<string, string> {
  return { title, body, theme, colors, ...(state === 'boot' ? { boot: '1' } : state === 'done' ? { done: '1' } : {}) };
}
