/**
 * Appearance, saved per computer: the color theme (Iris, the default, or
 * Graphite) and the mode (dark or light). Kinetic's theme picker, cut to
 * OpenArena's two themes. public/theme-boot.js sets both on <html>
 * (data-colors, data-theme) before the first paint; this store keeps them,
 * saves them to localStorage, and tells the desktop app, so the native title
 * bar buttons match. The display screens keep their own event theme.
 */

import { createStore, readLS, useStore, writeLS } from '../lib/store.js';

export type Mode = 'dark' | 'light';
export type Colors = 'iris' | 'graphite';

export interface Appearance {
  colors: Colors;
  mode: Mode;
}

export const MODE_KEY = 'openarena.theme';
export const COLORS_KEY = 'openarena.colors';

export const COLOR_THEMES: ReadonlyArray<{ value: Colors; label: string }> = [
  { value: 'iris', label: 'Iris' },
  { value: 'graphite', label: 'Graphite' },
];

export const MODES: ReadonlyArray<{ value: Mode; label: string }> = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
];

export const toColors = (v: unknown): Colors => (v === 'graphite' ? 'graphite' : 'iris');
export const toMode = (v: unknown): Mode => (v === 'light' ? 'light' : 'dark');

/** What is on <html> now (theme-boot.js set it from the saved choice), else the saved choice, else Iris dark. */
function readAppearance(): Appearance {
  const root = typeof document === 'undefined' ? null : document.documentElement;
  return {
    colors: toColors(root?.getAttribute('data-colors') ?? readLS(COLORS_KEY)),
    mode: toMode(root?.getAttribute('data-theme') ?? readLS(MODE_KEY)),
  };
}

const store = createStore<Appearance>(readAppearance());

function paint(a: Appearance): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-theme', a.mode);
  root.setAttribute('data-colors', a.colors);
  root.style.colorScheme = a.mode;
}

/** Keeps the desktop app's title bar buttons and first paint in step. No bridge in a browser. */
export function syncDesktopAppearance(a: Appearance = store.get()): void {
  if (typeof window === 'undefined') return;
  void window.openarena?.desktop?.setTheme?.(a.mode, a.colors);
}

export function setAppearance(next: Partial<Appearance>): void {
  const a: Appearance = { colors: toColors(next.colors ?? store.get().colors), mode: toMode(next.mode ?? store.get().mode) };
  paint(a);
  writeLS(MODE_KEY, a.mode);
  writeLS(COLORS_KEY, a.colors);
  store.set((prev) => (prev.colors === a.colors && prev.mode === a.mode ? prev : a));
  syncDesktopAppearance(a);
}

export const setMode = (mode: Mode): void => setAppearance({ mode });
export const setColors = (colors: Colors): void => setAppearance({ colors });

export function getAppearance(): Appearance {
  return store.get();
}

export function useAppearance(): Appearance {
  return useStore(store);
}
