/**
 * Opens one of OpenArena's own screens (a /s/ path) on this computer: in the
 * desktop app, an app window (full screen on a picked display); in a
 * browser, a new tab. The desktop app checks the path again before it opens.
 */

export interface ScreenChoice {
  id: number;
  label: string;
  primary: boolean;
  width: number;
  height: number;
}

/** Opens the screen; resolves to the sentence that says why it did not open, or null when it did. */
export async function openSurface(path: string, displayId: number | null = null): Promise<string | null> {
  const bridge = typeof window === 'undefined' ? undefined : window.openarena?.desktop;
  if (bridge?.openSurface) {
    try {
      const r = await bridge.openSurface(path, displayId);
      return r.ok ? null : (r.says ?? 'OpenArena could not open that screen.');
    } catch {
      return 'OpenArena could not open that screen.';
    }
  }
  window.open(path, '_blank', 'noopener');
  return null;
}

/** The displays a screen can open full screen on, in the desktop app. Empty in a browser. */
export async function loadScreenChoices(): Promise<ScreenChoice[]> {
  const bridge = typeof window === 'undefined' ? undefined : window.openarena?.desktop;
  if (!bridge?.screens) return [];
  try {
    return await bridge.screens();
  } catch {
    return [];
  }
}
