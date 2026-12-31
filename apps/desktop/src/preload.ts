/** The only bridge from the operator UI to the desktop app. Stop OpenArena still asks for confirmation, and no file opens a window that blocks Stop All. */

import { contextBridge, ipcRenderer } from 'electron';

const versionArg = process.argv.find((a) => a.startsWith('--openarena-version='));

contextBridge.exposeInMainWorld('openarena', {
  desktop: {
    version: versionArg ? versionArg.slice('--openarena-version='.length) : 'unknown',
    platform: process.platform,
    stop: () => ipcRenderer.invoke('openarena:stop') as Promise<void>,
    restartCore: () => ipcRenderer.invoke('openarena:restart-core') as Promise<{ ok: true } | { ok: false; says: string }>,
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
    // A page may not read the clipboard by itself, so Edit, Paste asks the app.
    paste: () => ipcRenderer.invoke('openarena:paste') as Promise<void>,
    // A made-up event in windows of its own. The main process checks who asks, and that no real event is open.
    simulation: {
      programs: () => ipcRenderer.invoke('openarena:simulation:programs') as Promise<unknown>,
      start: (program: string, speed: number) => ipcRenderer.invoke('openarena:simulation:start', program, speed) as Promise<{ ok: boolean; says?: string }>,
    },
    openCsv: () => ipcRenderer.invoke('openarena:open-csv') as Promise<unknown>,
    // Updates of OpenArena. The main process checks who asks, and an install needs the admin's sign-in at the core.
    updates: {
      get: () => ipcRenderer.invoke('openarena:update:get') as Promise<unknown>,
      check: () => ipcRenderer.invoke('openarena:update:check') as Promise<unknown>,
      load: () => ipcRenderer.invoke('openarena:update:load') as Promise<void>,
      now: () => ipcRenderer.invoke('openarena:update:now') as Promise<unknown>,
      set: (patch: { byItself?: boolean; betas?: boolean }) => ipcRenderer.invoke('openarena:update:set', patch) as Promise<unknown>,
      whatsNew: () => ipcRenderer.invoke('openarena:update:whats-new') as Promise<void>,
      onChanged: (cb: (view: unknown) => void) => {
        const listener = (_e: unknown, view: unknown) => cb(view);
        ipcRenderer.on('openarena:update:changed', listener);
        return () => void ipcRenderer.removeListener('openarena:update:changed', listener);
      },
    },
    // The Stop All button: the app goes on with a press when this page has no answer or is taken away.
    stopAll: {
      press: (press: { id: string; at: number }) => ipcRenderer.invoke('openarena:stop-all:press', press) as Promise<void>,
      done: (id: string) => ipcRenderer.invoke('openarena:stop-all:done', id) as Promise<void>,
      get: () => ipcRenderer.invoke('openarena:stop-all:get') as Promise<unknown>,
      onNews: (cb: (news: unknown) => void) => {
        const listener = (_e: unknown, news: unknown) => cb(news);
        ipcRenderer.on('openarena:stop-all:news', listener);
        return () => void ipcRenderer.removeListener('openarena:stop-all:news', listener);
      },
    },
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
