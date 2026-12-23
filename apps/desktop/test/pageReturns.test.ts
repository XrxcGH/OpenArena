/** The windows of the desktop app, with Electron replaced: only what main.ts does when page processes end. */

import { EventEmitter } from 'node:events';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGE_RELOAD_DELAY_MS } from '../src/pageGuard.js';
import { RESTART_LIMIT } from '../src/supervisor.js';

const fake = vi.hoisted(() => ({
  windows: [] as Array<{ loads: string[]; crash(): void }>,
  messages: 0,
  handlers: new Map<string, (e: unknown, ...args: unknown[]) => unknown>(),
  core: null as null | { emit(event: string, ...args: unknown[]): boolean },
}));

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  const nothing = () => undefined;
  class Contents extends Emitter {
    crashed = false;
    setWindowOpenHandler = nothing;
    send = nothing;
    isCrashed = () => this.crashed;
  }
  class BrowserWindow extends Emitter {
    webContents = new Contents();
    loads: string[] = [];
    constructor() {
      super();
      fake.windows.push(this);
    }
    #load = async (url: string) => {
      this.webContents.crashed = false;
      this.loads.push(url);
    };
    loadURL = this.#load;
    loadFile = this.#load;
    crash() {
      this.webContents.crashed = true;
      this.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    }
    getBounds = () => ({ x: 0, y: 0, width: 1, height: 1 });
    isMinimized = () => false;
    isFullScreen = () => false;
    isDestroyed = () => false;
    focus = nothing;
  }
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } };
  return {
    BrowserWindow,
    Menu: { setApplicationMenu: nothing },
    Notification: { isSupported: () => false },
    app: { isPackaged: false, getPath: () => 'Z:/none', getVersion: () => '0', requestSingleInstanceLock: () => true, whenReady: async () => undefined, on: nothing, quit: nothing },
    dialog: {
      // Every message is closed, never answered with "Load it again".
      showMessageBox: async () => {
        fake.messages += 1;
        return { response: 1 };
      },
    },
    globalShortcut: { register: () => true, unregister: nothing, unregisterAll: nothing },
    ipcMain: { handle: (name: string, fn: (e: unknown, ...args: unknown[]) => unknown) => void fake.handlers.set(name, fn) },
    nativeTheme: {},
    powerMonitor: { on: nothing },
    powerSaveBlocker: { start: nothing },
    screen: { on: nothing, getAllDisplays: () => [display], getPrimaryDisplay: () => display, getDisplayMatching: () => display },
    session: { defaultSession: { on: nothing } },
    shell: {},
    utilityProcess: { fork: () => (fake.core = Object.assign(new Emitter(), { postMessage: nothing, kill: nothing })) },
  };
});

const errors: unknown[] = [];
beforeAll(async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation((...a) => void errors.push(a));
  await import('../src/main.js');
  await vi.advanceTimersByTimeAsync(0);
  ready();
});
afterAll(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
beforeEach(() => {
  fake.messages = 0;
});

const ready = () => fake.core!.emit('message', { t: 'ready', port: 4600, url: '', dataDir: 'Z:/none' });
/** Ends the page until OpenArena gives up and says so. */
async function giveUp(w: { crash(): void }): Promise<void> {
  for (let i = 0; i <= RESTART_LIMIT; i += 1) {
    w.crash();
    await vi.advanceTimersByTimeAsync(PAGE_RELOAD_DELAY_MS);
  }
  expect(fake.messages).toBe(1);
}

describe('a page that OpenArena gave up on and that came back another way', () => {
  it('is loaded again by itself after the core started again', async () => {
    const main = fake.windows[0]!;
    await giveUp(main);
    ready();
    const before = main.loads.length;
    main.crash();
    await vi.advanceTimersByTimeAsync(PAGE_RELOAD_DELAY_MS);
    expect(main.loads.slice(before)).toEqual(['http://127.0.0.1:4600/app/']);
  });

  it('is loaded again by itself after a person opened that screen again', async () => {
    const open = () => fake.handlers.get('openarena:open-surface')!({ sender: (fake.windows[0] as unknown as { webContents: EventEmitter }).webContents }, '/s/display/', null);
    expect(open()).toEqual({ ok: true });
    const screen = fake.windows[1]!;
    await giveUp(screen);
    const before = screen.loads.length;
    expect(open()).toEqual({ ok: true });
    expect(screen.loads).toHaveLength(before + 1);
    screen.crash();
    await vi.advanceTimersByTimeAsync(PAGE_RELOAD_DELAY_MS);
    expect(screen.loads).toHaveLength(before + 2);
  });
});