/**
 * The only bridge from the operator UI to the desktop app: a version string,
 * the platform, a Stop Fieldside request (which still asks for confirmation),
 * a core restart after a setup change, and the theme for the native title bar
 * buttons.
 */

import { contextBridge, ipcRenderer } from 'electron';

const versionArg = process.argv.find((a) => a.startsWith('--fieldside-version='));

contextBridge.exposeInMainWorld('fieldside', {
  desktop: {
    version: versionArg ? versionArg.slice('--fieldside-version='.length) : 'unknown',
    platform: process.platform,
    stop: () => ipcRenderer.invoke('fieldside:stop') as Promise<void>,
    restartCore: () => ipcRenderer.invoke('fieldside:restart-core') as Promise<void>,
    setTheme: (theme: 'dark' | 'light') => ipcRenderer.invoke('fieldside:set-theme', theme) as Promise<void>,
  },
});
