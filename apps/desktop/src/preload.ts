/**
 * The only bridge from the operator UI to the desktop app: a version string,
 * the platform, a Stop OpenArena request (which still asks for confirmation),
 * a core restart after a setup change, and the theme and color theme for the
 * native title bar buttons.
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
