/**
 * The only bridge from the operator UI to the desktop app: a version string
 * and a Stop Fieldside request (which still asks for confirmation).
 */

import { contextBridge, ipcRenderer } from 'electron';

const versionArg = process.argv.find((a) => a.startsWith('--fieldside-version='));

contextBridge.exposeInMainWorld('fieldside', {
  desktop: {
    version: versionArg ? versionArg.slice('--fieldside-version='.length) : 'unknown',
    stop: () => ipcRenderer.invoke('fieldside:stop') as Promise<void>,
  },
});
