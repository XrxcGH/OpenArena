/** What the Electron preload exposes. Absent when the UI is opened in a browser. */
interface OpenArenaDesktopBridge {
  version: string;
  platform: string;
  stop(): Promise<void>;
  /** Restarts the core between matches (setup changes); does not count against the crash budget. */
  restartCore?(): Promise<void>;
  /** Keeps the native title bar buttons in step with the theme. */
  setTheme?(theme: 'dark' | 'light'): Promise<void>;
}

interface Window {
  openarena?: { desktop?: OpenArenaDesktopBridge };
}
