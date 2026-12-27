/** The windows of the desktop app, with Electron replaced: what main.ts does when page processes end, and what pages may use. */

import { EventEmitter } from 'node:events';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGE_RELOAD_DELAY_MS } from '../src/pageGuard.js';
import { RESTART_LIMIT } from '../src/supervisor.js';

const fake = vi.hoisted(() => ({
  windows: [] as Array<{ loads: string[]; crash(): void }>,
  messages: 0,
  handlers: new Map<string, (e: unknown, ...args: unknown[]) => unknown>(),
  mayUse: null as null | ((page: unknown, permission: string) => boolean),
  asked: null as null | ((page: unknown, permission: string, answer: (ok: boolean) => void) => void),
  core: null as null | { emit(event: string, ...args: unknown[]): boolean },
}));

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  const nothing = () => undefined;
  class Contents extends Emitter {
    crashed = false;
    setWindowOpenHandler = nothing;
    send = nothing;
    pasted = 0;
    paste = () => void this.pasted++;
    isCrashed = () => this.crashed;
  }
  class BrowserWindow extends Emitter {
    webContents = new Contents();
    loads: string[] = [];
    constructor() {
      super();
      fake.windows.push(this);
    }
    shown: string[] = [];
    #load = async (url: string, o?: { query?: { title: string; body: string } }) => {
      this.shown.push(o?.query ? `${o.query.title} ${o.query.body}` : url);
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
    isFocused = () => true;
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
    session: { defaultSession: { on: nothing, setPermissionCheckHandler: (fn: typeof fake.mayUse) => void (fake.mayUse = fn), setPermissionRequestHandler: (fn: typeof fake.asked) => void (fake.asked = fn) }, fromPartition: () => ({ on: nothing, setPermissionCheckHandler: nothing, setPermissionRequestHandler: nothing }) },
    shell: { beep: nothing },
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

it('lets a page copy text, and use no camera, microphone, location, or other browser permission', () => {
  const answers = (permission: string) => {
    let granted: boolean | null = null;
    fake.asked!(null, permission, (ok) => void (granted = ok));
    return [fake.mayUse!(null, permission), granted];
  };
  expect(answers('clipboard-sanitized-write')).toEqual([true, true]);
  for (const p of ['media', 'geolocation', 'notifications', 'midi', 'clipboard-read', 'deprecated-sync-clipboard-read', 'display-capture', 'idle-detection', 'local-fonts', 'window-management', 'openExternal', 'usb', 'serial', 'hid', 'unknown']) expect(answers(p)).toEqual([false, false]);
});

it('pastes for the main window only', () => {
  const main = (fake.windows[0] as unknown as { webContents: { pasted: number } }).webContents;
  fake.handlers.get('openarena:paste')!({ sender: {} });
  expect(main.pasted).toBe(0);
  fake.handlers.get('openarena:paste')!({ sender: main });
  expect(main.pasted).toBe(1);
});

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

it('keeps a press of the Stop All button that has no answer on the standby page while the core restarts', async () => {
  const main = fake.windows[0]! as unknown as { shown: string[]; webContents: EventEmitter };
  const sent: Array<{ press: { id: string } }> = [];
  let up = false;
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    if (!up) throw new TypeError('fetch failed');
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, stops: [] }));
  });
  fake.core!.emit('message', { t: 'heartbeat', running: ['Qualification 1'] });
  fake.handlers.get('openarena:stop-all:press')!({ sender: main.webContents }, { id: 'p', at: 1 });
  fake.core!.emit('exit', 1);
  expect(main.shown.at(-1)).toContain('Qualification 1 was running');
  await vi.advanceTimersByTimeAsync(2000);
  expect(main.shown.at(-1)).toMatch(/^Stop All is not confirmed\. Stop the robots by hand now\..*Qualification 1 was running/);
  up = true;
  ready();
  await vi.advanceTimersByTimeAsync(1000);
  expect(main.shown.at(-1)).toBe('http://127.0.0.1:4600/app/');
  expect(sent[0]!.press.id).toBe('p');
  expect(fake.handlers.get('openarena:stop-all:get')!({})).toMatchObject({ waiting: false, said: { id: 'p', ok: true } });
  vi.unstubAllGlobals();
});
