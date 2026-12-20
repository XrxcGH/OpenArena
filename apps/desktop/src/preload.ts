/**
 * The only bridge from the operator UI to the desktop app: a version string,
 * the platform, a Stop OpenArena request (which still asks for confirmation),
 * a core restart after a setup change, and the theme for the native title bar
 * buttons.
 */

import { contextBridge, ipcRenderer } from 'electron';

const versionArg = process.argv.find((a) => a.startsWith('--openarena-version='));

contextBridge.exposeInMainWorld('openarena', {
  desktop: {
    version: versionArg ? versionArg.slice('--openarena-version='.length) : 'unknown',
    platform: process.platform,
    stop: () => ipcRenderer.invoke('openarena:stop') as Promise<void>,
    restartCore: () => ipcRenderer.invoke('openarena:restart-core') as Promise<void>,
    setTheme: (theme: 'dark' | 'light') => ipcRenderer.invoke('openarena:set-theme', theme) as Promise<void>,
  },
});
