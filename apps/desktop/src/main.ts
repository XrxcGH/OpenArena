/**
 * Fieldside desktop app (Electron main process).
 *
 * Starts the core as a utility process, keeps it running with the
 * supervisor, and opens the operator UI the core serves on this computer.
 */

import { join } from 'node:path';
import { BrowserWindow, app, dialog, ipcMain, powerSaveBlocker, utilityProcess } from 'electron';
import { CoreSupervisor, type CoreProcess, type SupervisorEvent } from './supervisor.js';

const isPackaged = app.isPackaged;
const resources = isPackaged ? process.resourcesPath : join(__dirname, '..', '..');
const corePath = isPackaged ? join(resources, 'core', 'core.cjs') : join(resources, 'core', 'dist', 'core.cjs');
const uiDir = isPackaged ? join(resources, 'ui') : join(resources, 'ui', 'dist');
const surfacesDir = isPackaged ? join(resources, 'surfaces') : join(resources, '..', 'surfaces');
const devUiUrl = process.env.FIELDSIDE_UI_DEV_URL;

let win: BrowserWindow | null = null;
let coreOrigin: string | null = null;
let quitting = false;

function launchCore(): CoreProcess {
  const child = utilityProcess.fork(corePath, [], {
    serviceName: 'Fieldside core',
    stdio: 'inherit',
    env: {
      ...process.env,
      FIELDSIDE_DATA_DIR: process.env.FIELDSIDE_DATA_DIR ?? join(app.getPath('documents'), 'Fieldside', 'events', 'default'),
      FIELDSIDE_SURFACES_DIR: surfacesDir,
      FIELDSIDE_UI_DIR: uiDir,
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
  const html = `<!doctype html><meta charset="utf-8"><title>Fieldside</title><body style="font-family:system-ui;background:#f4f5f7;color:#1b1f27;display:grid;place-content:center;min-height:90vh;text-align:center"><h1 style="font-size:1.4rem">${title}</h1><p>${body}</p></body>`;
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

function onSupervisor(event: SupervisorEvent): void {
  if (event.t === 'ready') {
    coreOrigin = `http://127.0.0.1:${event.port}`;
    void win?.loadURL(devUiUrl ?? `${coreOrigin}/app/`);
  } else if (event.t === 'restarting') {
    showStandby('The Fieldside core stopped and is restarting.', 'Screens keep their last picture. Nothing to do unless this repeats.');
  } else if (event.t === 'gaveUp') {
    showStandby('The Fieldside core stopped 3 times in 10 minutes, so Fieldside stopped restarting it.', 'Close Fieldside, start it again, and make a diagnostics bundle if it happens again.');
  } else if (event.t === 'fatal') {
    showStandby('Fieldside could not start.', event.says);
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
    width: 1400,
    height: 900,
    title: 'Fieldside',
    backgroundColor: '#f4f5f7',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      additionalArguments: [`--fieldside-version=${app.getVersion()}`],
    },
  });
  showStandby('Starting Fieldside.', 'The core is starting on this computer.');
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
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
