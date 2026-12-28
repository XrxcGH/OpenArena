/** The simulation in main.ts, with Electron replaced: who may start it, its windows, and that Stop All stays with the real core. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

type Listener = (...args: unknown[]) => unknown;
interface Proc {
  file: string;
  env: Record<string, string>;
  sent: Array<{ t: string }>;
  killed: boolean;
  emit(event: string, ...args: unknown[]): boolean;
}
interface Win {
  options: { partition?: string; preload?: string };
  parent: unknown;
  title: string;
  full: boolean;
  setFullScreen(on: boolean): void;
  destroyed: boolean;
  loads: string[];
  opens: (d: { url: string }) => unknown;
  webContents: { mainFrame: { url: string }; emit(event: string, ...args: unknown[]): boolean };
  emit(event: string, ...args: unknown[]): boolean;
}
const fake = vi.hoisted(() => ({
  windows: [] as Win[],
  procs: [] as Proc[],
  handlers: new Map<string, Listener>(),
  asked: [] as Array<{ tied: boolean; message: string; signal?: AbortSignal; answer(r: { response: number }): void }>,
  app: {} as { emit(event: string, ...args: unknown[]): boolean; removeAllListeners(): void; quits: number },
  stopKey: () => undefined as void,
  update: null as string | null,
  downloads: null as unknown as Listener,
  notes: [] as string[],
}));

vi.mock('../src/updater.js', () => ({
  Updater: class {
    settle = () => null;
    onStart = () => null;
    tick = () => undefined;
    view = () => ({ newest: null, says: null, version: '0' });
    onClose = () => fake.update;
    readyVersion = null;
    run = async (stop: () => Promise<string | null>) => ({ ok: true, says: '', stopped: (await stop()) === null });
  },
}));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  const nothing = () => undefined;
  class Contents extends EventEmitter {
    mainFrame = { url: 'http://127.0.0.1:4600/app/' };
    setWindowOpenHandler: Listener;
    send = nothing;
    isCrashed = () => false;
    constructor(win: { opens: unknown }) {
      super();
      this.setWindowOpenHandler = (fn) => (win.opens = fn);
    }
  }
  class BrowserWindow extends EventEmitter {
    opens: unknown = null;
    webContents = new Contents(this);
    loads: string[] = [];
    destroyed = false;
    full = false;
    title = '';
    options: unknown;
    constructor(o: { webPreferences: unknown }) {
      super();
      this.options = o.webPreferences;
      fake.windows.push(this as unknown as Win);
    }
    setProgressBar = nothing;
    focus = nothing;
    isFocused = () => true;
    isMinimized = () => false;
    isFullScreen = () => this.full;
    setFullScreen = (on: boolean) => {
      this.full = on;
      if (on) this.emit('enter-full-screen');
    };
    setTitle = (t: string) => (this.title = t);
    isDestroyed = () => this.destroyed;
    destroy = () => {
      this.destroyed = true;
      this.emit('closed');
    };
    loadURL = async (url: string) => void this.loads.push(url);
    loadFile = async () => undefined;
    getBounds = () => ({ x: 0, y: 0, width: 1, height: 1 });
  }
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } };
  const app = Object.assign(new EventEmitter(), { quits: 0, isPackaged: false, getPath: () => 'Z:/none', getVersion: () => '0', requestSingleInstanceLock: () => true, whenReady: async () => undefined, quit: () => void (app.quits += 1) });
  fake.app = app as never;
  const own = { on: nothing, setPermissionCheckHandler: nothing, setPermissionRequestHandler: nothing };
  const simulated = { ...own, on: (_event: string, fn: Listener) => void (fake.downloads = fn) };
  return {
    BrowserWindow,
    Menu: { setApplicationMenu: nothing },
    Notification: class {
      static isSupported = () => true;
      constructor(private readonly o: { body: string }) {}
      show = () => void fake.notes.push(this.o.body);
    },
    app,
    dialog: {
      showMessageBox: (...args: Array<{ message: string; signal?: AbortSignal }>) =>
        new Promise((answer) => void fake.asked.push({ tied: args.length > 1, message: args.at(-1)!.message, signal: args.at(-1)!.signal, answer })),
    },
    globalShortcut: { register: (_key: string, press: () => void) => ((fake.stopKey = press), true), unregister: nothing, unregisterAll: nothing },
    ipcMain: { handle: (name: string, fn: Listener) => void fake.handlers.set(name, fn) },
    nativeTheme: {},
    powerMonitor: { on: nothing },
    powerSaveBlocker: { start: nothing },
    screen: { on: nothing, getAllDisplays: () => [display], getPrimaryDisplay: () => display, getDisplayMatching: () => display },
    session: { defaultSession: own, fromPartition: () => simulated },
    shell: { beep: nothing },
    utilityProcess: {
      fork: (file: string, _args: string[], o: { env: Record<string, string> }) => {
        const p = Object.assign(new EventEmitter(), {
          file,
          env: o.env,
          sent: [] as Array<{ t: string }>,
          killed: false,
          kill: () => {
            p.killed = true;
            p.emit('exit', 0);
          },
          postMessage: (m: { t: string; update?: string }) => {
            p.sent.push(m);
            if (m.update) p.emit('message', { t: 'updateReady' });
            if (m.t === 'remove' || (m.t === 'stop' && !file.endsWith('app.mjs'))) p.emit('exit', 0);
          },
        });
        fake.procs.push(p);
        return p;
      },
    },
  };
});
vi.mock('node:fs', async (real) => {
  const fs = await real<typeof import('node:fs')>();
  const profile = (path: unknown) => String(path).includes('profiles');
  return {
    ...fs,
    readdirSync: (path: string) => (profile(path) ? ['any.json'] : fs.readdirSync(path)),
    readFileSync: (path: string, how: 'utf8') => (profile(path) ? '{"programId":"any","displayName":"Any"}' : fs.readFileSync(path, how)),
  };
});

const turn = () => vi.advanceTimersByTimeAsync(0);
const main = () => fake.windows[0]!;
const call = (name: string, ...args: unknown[]) => fake.handlers.get(`openarena:${name}`)!({ sender: main().webContents, senderFrame: main().webContents.mainFrame }, ...args);
const press = (w: Win, event: string) => {
  const e = { preventDefault: vi.fn() };
  w.emit(event, e);
  return e.preventDefault;
};
let home: boolean;
let asked: string[];
const real = () => fake.procs[0]!;
const [SIM, CORE] = [1, 2];

/** Starts one, and gives its control window. */
async function simulate(): Promise<Win> {
  const answer = call('simulation:start', 'any', 1);
  await turn();
  fake.procs[SIM]!.emit('message', { t: 'made', env: {} });
  fake.procs[CORE]!.emit('message', { t: 'ready', port: 5001 });
  fake.procs[SIM]!.emit('message', { t: 'ready', port: 5002 });
  expect(await answer).toEqual({ ok: true });
  return fake.windows.at(-1)!;
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.resetModules();
  fake.app.removeAllListeners?.();
  fake.app.quits = 0;
  fake.windows.length = fake.procs.length = fake.asked.length = 0;
  fake.handlers.clear();
  fake.notes.length = 0;
  home = true;
  asked = [];
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify({ ok: true, library: { home } }));
  });
  vi.stubEnv('OPENARENA_SIMULATION', '1');
  await import('../src/main.js');
  await turn();
  real().emit('message', { t: 'ready', port: 4600, url: '', dataDir: 'Z:/none' });
  await turn();
}, 60_000);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.removeAllListeners('uncaughtException');
});

it('never starts the real core as a simulation, whatever the environment says', () => {
  expect(real().env.OPENARENA_SIMULATION).toBe('');
});

it('starts only for the operator page, and only with no real event open', async () => {
  home = false;
  expect(await call('simulation:start', 'any', 1)).toMatchObject({ ok: false, says: expect.stringContaining('Close it first') });
  home = true;
  main().webContents.mainFrame.url = 'http://127.0.0.1:4600/s/score/';
  expect(await call('simulation:start', 'any', 1)).toMatchObject({ ok: false });
  expect(await call('simulation:programs')).toEqual([]);
  main().webContents.mainFrame.url = 'http://127.0.0.1:4600/app/';
  expect(await call('simulation:start', 'another', 1)).toMatchObject({ ok: false });
  expect(await call('simulation:start', 'any', 9)).toMatchObject({ ok: false });
  expect(fake.procs).toHaveLength(1);
  expect(await call('simulation:programs')).toEqual([{ programId: 'any', displayName: 'Any' }]);
  await simulate();
});

it('opens only its own pages, with no bridge, its own sign-ins, and SIMULATION in the title', async () => {
  const control = await simulate();
  expect(control.loads).toEqual(['http://127.0.0.1:5002/']);
  expect(control.options.partition).toBe('simulation');
  expect(control.options.preload).toBeUndefined();
  control.opens({ url: 'http://127.0.0.1:4600/app/' });
  control.opens({ url: 'https://example.com/' });
  expect(fake.windows).toHaveLength(2);
  control.opens({ url: 'http://desk.localhost:5002/app/' });
  const desk = fake.windows[2]!;
  const titled = { preventDefault: vi.fn() };
  desk.emit('page-title-updated', titled, 'OpenArena');
  expect(desk.title).toBe('SIMULATION: OpenArena');
  const go = { preventDefault: vi.fn() };
  desk.webContents.emit('will-navigate', go, 'http://127.0.0.1:4600/app/');
  expect(go.preventDefault).toHaveBeenCalled();
  // The only display holds the main window, with Stop All.
  desk.webContents.emit('before-input-event', { preventDefault: vi.fn() }, { type: 'keyDown', key: 'F11' });
  expect(desk.full).toBe(false);
  // The page itself, or Windows.
  desk.setFullScreen(true);
  expect(desk.full).toBe(false);
  // Asked for again, the one that runs comes to the front.
  expect(await call('simulation:programs')).toBeNull();
  expect(fake.windows).toHaveLength(3);
});

it('sends Stop All to the real core while a simulation runs', async () => {
  await simulate();
  asked = [];
  await call('stop-all:press', { id: 'a', at: 0 });
  await vi.advanceTimersByTimeAsync(5000);
  call('stop-key:learn', { code: 'F13', ctrl: false, alt: false, shift: false, meta: false });
  call('stop-key:arm');
  fake.stopKey();
  await vi.advanceTimersByTimeAsync(5000);
  const stops = asked.filter((u) => u.includes('stop-all'));
  expect(stops.length).toBeGreaterThanOrEqual(2);
  expect(stops.every((u) => u.startsWith('http://127.0.0.1:4600/'))).toBe(true);
});

it('asks in a window of its own before the control window closes, and then ends everything', async () => {
  const control = await simulate();
  control.opens({ url: 'http://127.0.0.1:5002/wall' });
  expect(press(control, 'close')).toHaveBeenCalled();
  expect(fake.asked).toMatchObject([{ tied: false, message: 'End the simulation?' }]);
  fake.asked[0]!.answer({ response: 0 });
  await turn();
  expect(control.destroyed).toBe(false);
  press(control, 'close');
  fake.asked[1]!.answer({ response: 1 });
  await turn();
  expect(fake.windows.map((w) => w.destroyed)).toEqual([false, true, true]);
  expect(fake.procs[CORE]!.sent.at(-1)).toEqual({ t: 'stop' });
  expect(fake.procs[SIM]!.sent.at(-1)).toEqual({ t: 'remove' });
  expect(real().sent).toEqual([]);
});

it('never runs on without its control window', async () => {
  const control = await simulate();
  control.emit('closed');
  await turn();
  expect(fake.procs[SIM]!.sent.at(-1)).toEqual({ t: 'remove' });
});

it('says where a file of a simulated page went, and gives two at once two names', () => {
  const save = () => {
    const item = { path: '', done: (_e: unknown, _state: string) => undefined as unknown, getFilename: () => 'results.csv', setSavePath: (p: string) => void (item.path = p), once: (_event: string, fn: Listener) => void (item.done = fn) };
    fake.downloads({}, item);
    return item;
  };
  const [first, second] = [save(), save()];
  expect(second.path).not.toBe(first.path);
  first.done({}, 'completed');
  second.done({}, 'interrupted');
  expect(fake.notes).toEqual(['results.csv is in Downloads.', expect.stringContaining('did not get to Downloads')]);
  expect(save().path).toBe(first.path);
});

it('ends when a real event opens', async () => {
  const control = await simulate();
  // The core asks for the restart that opens the event.
  real().emit('message', { t: 'restart' });
  await turn();
  expect(control.destroyed).toBe(true);
  expect(fake.procs[SIM]!.sent.at(-1)).toEqual({ t: 'remove' });
});

it('ends when the real core comes back with an event open, and not when it comes back with the list', async () => {
  const control = await simulate();
  real().emit('message', { t: 'ready', port: 4600, url: '' });
  await turn();
  expect(control.destroyed).toBe(false);
  home = false;
  real().emit('message', { t: 'ready', port: 4600, url: '' });
  await turn();
  expect(control.destroyed).toBe(true);
});

it.each([['a closed app', null], ['an update', 'next']])('ends with %s', async (_what, update) => {
  fake.update = update;
  await simulate();
  press(main(), 'close');
  fake.asked[0]!.answer({ response: 1 });
  await turn();
  expect(real().sent).toEqual([update ? { t: 'stop', update: 'auto' } : { t: 'stop' }]);
  expect(fake.procs[SIM]!.sent.at(-1)).toEqual({ t: 'remove' });
  expect(fake.app.quits).toBe(1);
});

it('ends at once when Windows signs out', async () => {
  await simulate();
  main().emit('session-end');
  expect([fake.procs[SIM]!.killed, fake.procs[CORE]!.killed]).toEqual([true, true]);
});
