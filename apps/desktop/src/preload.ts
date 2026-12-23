/**
 * The only bridge from the operator UI to the desktop app: a version string,
 * the platform, a Stop OpenArena request (which still asks for confirmation),
 * a core restart after a setup change, the theme and color theme for the
 * native title bar buttons, opening OpenArena's own screens in a window, and
 * saving and opening files without a window that blocks Stop All.
 */

import { contextBridge, ipcRenderer } from 'electron';

const versionArg = process.argv.find((a) => a.startsWith('--openarena-version='));

contextBridge.exposeInMainWorld('openarena', {
  desktop: {
    version: versionArg ? versionArg.slice('--openarena-version='.length) : 'unknown',
    platform: process.platform,
    stop: () => ipcRenderer.invoke('openarena:stop') as Promise<void>,
    restartCore: () => ipcRenderer.invoke('openarena:restart-core') as Promise<void>,
    setTheme: (theme: 'dark' | 'light', colors?: 'iris' | 'graphite') => ipcRenderer.invoke('openarena:set-theme', theme, colors) as Promise<void>,
    // Opens a /s/ screen in an app window, full screen on a picked display. The main process checks the path.
    openSurface: (path: string, displayId?: number | null) => ipcRenderer.invoke('openarena:open-surface', path, displayId ?? null) as Promise<{ ok: boolean; says?: string }>,
    screens: () => ipcRenderer.invoke('openarena:screens') as Promise<Array<{ id: number; label: string; primary: boolean; width: number; height: number }>>,
    // Every export goes straight to the event's exports folder; onSaved says where each one went.
    savePdf: (name: string) => ipcRenderer.invoke('openarena:save-pdf', name) as Promise<void>,
    showSaved: (path?: string) => ipcRenderer.invoke('openarena:show-saved', path ?? null) as Promise<void>,
    onSaved: (cb: (file: unknown) => void) => {
      const listener = (_e: unknown, file: unknown) => cb(file);
      ipcRenderer.on('openarena:saved', listener);
      return () => void ipcRenderer.removeListener('openarena:saved', listener);
    },
    openCsv: () => ipcRenderer.invoke('openarena:open-csv') as Promise<unknown>,
    // The desktop Stop All key (F13 to F24): learn, test, arm, and turn off. Presses come back through onPressed.
    stopKey: {
      get: () => ipcRenderer.invoke('openarena:stop-key:get') as Promise<unknown>,
      learn: (input: { code: string; ctrl: boolean; alt: boolean; shift: boolean; meta: boolean }) => ipcRenderer.invoke('openarena:stop-key:learn', input) as Promise<unknown>,
      arm: () => ipcRenderer.invoke('openarena:stop-key:arm') as Promise<unknown>,
      test: () => ipcRenderer.invoke('openarena:stop-key:test') as Promise<unknown>,
      off: () => ipcRenderer.invoke('openarena:stop-key:off') as Promise<unknown>,
      onPressed: (cb: (press: unknown) => void) => {
        const listener = (_e: unknown, press: unknown) => cb(press);
        ipcRenderer.on('openarena:stop-key:pressed', listener);
        return () => void ipcRenderer.removeListener('openarena:stop-key:pressed', listener);
      },
    },
  },
});
