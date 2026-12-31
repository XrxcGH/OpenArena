/** What the Electron preload exposes. Absent when the UI is opened in a browser. */
interface OpenArenaDesktopBridge {
  version: string;
  platform: string;
  stop(): Promise<void>;
  /** Restarts the core between matches (setup changes); does not count against the crash budget. A refusal says why. */
  restartCore?(): Promise<{ ok: true } | { ok: false; says: string }>;
  /** Keeps the native title bar buttons in step with the theme (mode) and the color theme. */
  setTheme?(theme: 'dark' | 'light', colors?: 'iris' | 'graphite'): Promise<void>;
  /** The desktop Stop All key (F13 to F24), read by the main process even when OpenArena is not in front. */
  stopKey?: OpenArenaStopKeyBridge;
  /** The Stop All button: the app goes on with a press when this page has no answer or is taken away. */
  stopAll?: {
    press(press: { id: string; at: number }): Promise<void>;
    /** This page has its answer. */
    done(id: string): Promise<void>;
    get(): Promise<OpenArenaStopNews>;
    onNews(cb: (news: OpenArenaStopNews) => void): () => void;
  };
  /** Opens one of OpenArena's own /s/ screens in an app window, full screen on a picked display. */
  openSurface?(path: string, displayId?: number | null): Promise<{ ok: boolean; says?: string }>;
  /** Displays a screen can open full screen on. The one holding the main window is left out. */
  screens?(): Promise<Array<{ id: number; label: string; primary: boolean; width: number; height: number }>>;
  /** Saves this page as a PDF in the event's exports folder, in place of the print window. */
  savePdf?(name: string): Promise<void>;
  /** Opens the folder of a file saved in this run, or the exports folder. */
  showSaved?(path?: string): Promise<void>;
  /** Every file the app saved, or could not. Returns the unsubscribe. */
  onSaved?(cb: (file: { ok: boolean; path: string; name: string; folder: string }) => void): () => void;
  /** Updates of OpenArena itself. The app checks who asks, and the core checks the admin's sign-in before an install. */
  updates?: OpenArenaUpdateBridge;
  /** Pastes into the field that has the focus. */
  paste?(): Promise<void>;
  /** The event simulator: a made-up event in windows of its own. */
  simulation?: {
    /** What it can play. Null: one runs already, and its control page came to the front. */
    programs(): Promise<Array<{ programId: string; displayName: string }> | null>;
    /** `speed`: 1 or 4 times as fast between matches, or 0 for no waiting. */
    start(program: string, speed: number): Promise<{ ok: boolean; says?: string }>;
  };
  /** Opens a CSV through a window that leaves the main one working. */
  openCsv?(): Promise<{ ok: true; text: string } | { ok: false; says?: string }>;
}

/** What the updater says (apps/desktop/src/updater.ts). */
interface OpenArenaUpdateView {
  version: string;
  newest: string | null;
  checkedAt: string | null;
  state: 'notHere' | 'notChecked' | 'checking' | 'upToDate' | 'available' | 'loading' | 'ready' | 'waits' | 'failed';
  percent: number | null;
  /** A match on the field holds the download. */
  paused: boolean;
  /** Why it waits, with state `waits`. */
  waitsFor: string | null;
  says: string | null;
  /** It installs by itself when OpenArena closes. */
  auto: boolean;
  byItself: boolean;
  betas: boolean;
  /** Update now makes a backup of the open event first. */
  backsUp: boolean;
}

/** Every answer is null for a page that is not the operator page. */
interface OpenArenaUpdateBridge {
  get(): Promise<OpenArenaUpdateView | null>;
  check(): Promise<OpenArenaUpdateView | null>;
  /** Downloads the newest version, also with updates by themselves turned off. */
  load(): Promise<void>;
  /** Installs the loaded version now. Resolves only when that was refused, or as the app closes. */
  now(): Promise<{ ok: boolean; says?: string } | null>;
  set(patch: { byItself?: boolean; betas?: boolean }): Promise<OpenArenaUpdateView | null>;
  whatsNew(): Promise<void>;
  /** Returns the unsubscribe. */
  onChanged(cb: (view: OpenArenaUpdateView) => void): () => void;
}

/** Whether a Stop All still waits for the core, and the last answer the app got for a button press that waited. */
interface OpenArenaStopNews {
  waiting: boolean;
  said: { id: string; ok: boolean; says: string } | null;
}

interface OpenArenaStopKeySnapshot {
  state: 'off' | 'testing' | 'armed' | 'refused';
  accelerator: string | null;
  says: string | null;
}

type OpenArenaStopKeyPress =
  | { mode: 'test'; accelerator: string; focused: boolean; at: number }
  | { mode: 'armed'; accelerator: string; focused: boolean; at: number; ok: boolean; says: string; wait?: 'waiting' | 'over' };

interface OpenArenaStopKeyBridge {
  get(): Promise<OpenArenaStopKeySnapshot>;
  learn(input: { code: string; ctrl: boolean; alt: boolean; shift: boolean; meta: boolean }): Promise<OpenArenaStopKeySnapshot>;
  arm(): Promise<OpenArenaStopKeySnapshot>;
  test(): Promise<OpenArenaStopKeySnapshot>;
  off(): Promise<OpenArenaStopKeySnapshot>;
  /** Returns the unsubscribe. */
  onPressed(cb: (press: OpenArenaStopKeyPress) => void): () => void;
}

interface Window {
  openarena?: { desktop?: OpenArenaDesktopBridge };
}
