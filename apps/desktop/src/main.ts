/**
 * Fieldside desktop app (Electron main process).
 *
 * Starts the core as a utility process, keeps it running with the
 * supervisor, and opens the operator UI the core serves on this computer.
 */

import { join } from 'node:path';
import { BrowserWindow, app, dialog, ipcMain, nativeTheme, powerSaveBlocker, shell, utilityProcess } from 'electron';
import { CoreSupervisor, type CoreProcess, type SupervisorEvent } from './supervisor.js';
import { TITLEBAR_COLORS, WINDOW_BACKGROUND, standbyHtml, type Theme } from './titlebar.js';

const isPackaged = app.isPackaged;
const resources = isPackaged ? process.resourcesPath : join(__dirname, '..', '..');
const corePath = isPackaged ? join(resources, 'core', 'core.cjs') : join(resources, 'core', 'dist', 'core.cjs');
const uiDir = isPackaged ? join(resources, 'ui') : join(resources, 'ui', 'dist');
const surfacesDir = isPackaged ? join(resources, 'surfaces') : join(resources, '..', 'surfaces');
const devUiUrl = process.env.FIELDSIDE_UI_DEV_URL;

let win: BrowserWindow | null = null;
let coreOrigin: string | null = null;
let quitting = false;
let theme: Theme = 'dark';
/** Set when the operator picks another port after a port conflict; saved to machine settings by the core. */
let portOverride: number | null = null;

function launchCore(): CoreProcess {
  const child = utilityProcess.fork(corePath, [], {
    serviceName: 'Fieldside core',
    stdio: 'inherit',
    env: {
      ...process.env,
      FIELDSIDE_DATA_DIR: process.env.FIELDSIDE_DATA_DIR ?? join(app.getPath('documents'), 'Fieldside', 'events', 'default'),
      FIELDSIDE_SURFACES_DIR: surfacesDir,
      FIELDSIDE_UI_DIR: uiDir,
      // Machine settings (codes, sessions, network, the local certificate) live with the app, outside the event folder.
      FIELDSIDE_SETTINGS_DIR: process.env.FIELDSIDE_SETTINGS_DIR ?? join(app.getPath('userData'), 'machine'),
      FIELDSIDE_RESTARTS: String(supervisor.restartsInWindow),
      ...(portOverride ? { FIELDSIDE_PORT: String(portOverride), FIELDSIDE_PORT_SAVE: '1' } : {}),
    },
  });
  return {
    onMessage: (listener) => child.on('message', listener),
    onExit: (listener) => child.on('exit', (code) => listener(code)),
    send: (message) => child.postMessage(message),
    kill: () => {
      child.kill();
    },
  };
}

function showStandby(title: string, body: string): void {
  if (!win) return;
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(standbyHtml(title, body, theme))}`);
}

function applyTheme(next: Theme): void {
  theme = next;
  nativeTheme.themeSource = next;
  if (!win) return;
  win.setBackgroundColor(WINDOW_BACKGROUND[next]);
  if (process.platform !== 'darwin') win.setTitleBarOverlay(TITLEBAR_COLORS[next]);
}

/** The core could not use its port: offer the next free one instead of a dead end. */
async function offerOtherPort(says: string, suggestedPort: number): Promise<void> {
  if (!win) return;
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: [`Use port ${suggestedPort}`, 'Stop Fieldside'],
    defaultId: 0,
    cancelId: 1,
    title: 'Port in use',
    message: says,
    detail: `Port ${suggestedPort} is free. Fieldside remembers it, and tablets use the new address shown on Open on tablets.`,
  });
  if (r.response === 0) {
    portOverride = suggestedPort;
    showStandby('Starting Fieldside.', `The core is starting on port ${suggestedPort}.`);
    supervisor.restart();
  } else {
    await stopAndQuit();
  }
}

function onSupervisor(event: SupervisorEvent): void {
  if (event.t === 'ready') {
    portOverride = null;
    coreOrigin = `http://127.0.0.1:${event.port}`;
    void win?.loadURL(devUiUrl ?? `${coreOrigin}/app/`);
  } else if (event.t === 'restarting') {
    showStandby('The Fieldside core stopped and is restarting.', 'Screens keep their last picture. Nothing to do unless this repeats.');
  } else if (event.t === 'gaveUp') {
    showStandby('The Fieldside core stopped 3 times in 10 minutes, so Fieldside stopped restarting it.', 'Close Fieldside, start it again, and make a diagnostics bundle if it happens again.');
  } else if (event.t === 'planned') {
    showStandby('Restarting the Fieldside core.', 'It opens the event with the new settings in a few seconds. Screens keep their last picture.');
  } else if (event.t === 'fatal') {
    showStandby('Fieldside could not start.', event.says);
    if (event.suggestedPort) void offerOtherPort(event.says, event.suggestedPort);
  }
}

const supervisor = new CoreSupervisor(launchCore, onSupervisor);

async function confirmStop(): Promise<boolean> {
  if (!win) return true;
  const r = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['Keep running', 'Stop Fieldside'],
    defaultId: 0,
    cancelId: 0,
    title: 'Stop Fieldside?',
    message: 'Stop Fieldside?',
    detail: 'Screens and tablets lose their connection until Fieldside starts again. The event log is kept.',
  });
  return r.response === 1;
}

async function stopAndQuit(): Promise<void> {
  quitting = true;
  await supervisor.stop();
  app.quit();
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1600,
    height: 960,
    minWidth: 1024,
    minHeight: 680,
    title: 'Fieldside',
    backgroundColor: WINDOW_BACKGROUND[theme],
    // The app draws its own neutral title bar; Windows keeps its own buttons over the right end.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : { titleBarStyle: 'hidden' as const, titleBarOverlay: TITLEBAR_COLORS[theme] }),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      additionalArguments: [`--fieldside-version=${app.getVersion()}`],
    },
  });
  showStandby('Starting Fieldside.', 'The core is starting on this computer.');
  // Only the Groundwork site opens, in the system browser (the About endorsement link).
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url === 'https://groundworkrobotics.org' || url.startsWith('https://groundworkrobotics.org/')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const allowed = [coreOrigin, devUiUrl ? new URL(devUiUrl).origin : null].filter(Boolean) as string[];
    if (!allowed.some((origin) => url.startsWith(`${origin}/`))) e.preventDefault();
  });
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    void confirmStop().then((stop) => {
      if (stop) void stopAndQuit();
    });
  });
  win.on('closed', () => {
    win = null;
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  ipcMain.handle('fieldside:stop', async () => {
    if (await confirmStop()) await stopAndQuit();
  });
  ipcMain.handle('fieldside:restart-core', () => {
    supervisor.restart();
  });
  ipcMain.handle('fieldside:set-theme', (_e, next: unknown) => {
    if (next === 'dark' || next === 'light') applyTheme(next);
  });
  void app.whenReady().then(() => {
    // Keep the screen awake during an event.
    powerSaveBlocker.start('prevent-display-sleep');
    createWindow();
    supervisor.start();
  });
  app.on('window-all-closed', () => {
    if (quitting) app.quit();
  });
}
