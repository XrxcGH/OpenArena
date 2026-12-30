/** What main.ts does around an update, with Electron and the updater replaced: closing, a refusal, a shutdown, and who may change what. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { UpdateHold } from '../src/supervisor.js';

type Handler = (...args: never[]) => unknown;
type Answer = { response: number };
const fake = vi.hoisted(() => ({
  win: null as null | { emit(event: string, ...args: unknown[]): boolean; loads: string[]; webContents: { mainFrame: { url: string } } },
  app: {} as { emit(event: string, ...args: unknown[]): boolean; removeAllListeners?(): void; quits: number; relaunches: number },
  handlers: new Map<string, Handler>(),
  /** The open questions, oldest first. */
  asked: [] as Array<{ message: string; detail: string; answer(r: Answer): void }>,
  core: null as null | { emit(event: string, ...args: unknown[]): boolean; sent: unknown[] },
  updater: {} as {
    onClose: () => string | null;
    readyVersion: string | null;
    set: ReturnType<typeof vi.fn<(patch: unknown) => unknown>>;
    run: (stop: () => Promise<string | null>, byPerson?: boolean) => Promise<{ ok: boolean; says: string; stopped: boolean }>;
  },
}));

vi.mock('../src/updater.js', () => ({
  Updater: class {
    settle = () => null;
    onStart = () => null;
    tick = () => undefined;
    view = () => ({ newest: null, says: null, version: '0' });
    onClose = () => fake.updater.onClose();
    get readyVersion() {
      return fake.updater.readyVersion;
    }
    run = (stop: () => Promise<string | null>, byPerson?: boolean) => fake.updater.run(stop, byPerson);
    set = (patch: unknown) => fake.updater.set(patch);
  },
}));

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  const nothing = () => undefined;
  class Contents extends Emitter {
    mainFrame = { url: 'http://127.0.0.1:4600/app/' };
    session = { cookies: { get: async () => [] } };
    setWindowOpenHandler = nothing;
    send = nothing;
    isCrashed = () => false;
  }
  class BrowserWindow extends Emitter {
    webContents = new Contents();
    loads: string[] = [];
    constructor() {
      super();
      fake.win = this;
    }
    setProgressBar = nothing;
    loadURL = async (url: string) => void this.loads.push(url);
    loadFile = async (_file: string, o: { query: Record<string, string> }) => void this.loads.push(JSON.stringify(o.query));
    getBounds = () => ({ x: 0, y: 0, width: 1, height: 1 });
  }
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } };
  const app = Object.assign(new Emitter(), { quits: 0, relaunches: 0, isPackaged: false, getPath: () => 'Z:/none', getVersion: () => '0', requestSingleInstanceLock: () => true, whenReady: async () => undefined, quit: () => void (app.quits += 1), relaunch: () => void (app.relaunches += 1) });
  fake.app = app;
  return {
    BrowserWindow,
    Menu: { setApplicationMenu: nothing },
    Notification: { isSupported: () => false },
    app,
    dialog: { // With or without a window first.
      showMessageBox: (...args: Array<{ message: string; detail: string }>) => new Promise<Answer>((answer) => void fake.asked.push({ message: args.at(-1)!.message, detail: args.at(-1)!.detail, answer })) },
    globalShortcut: { register: () => true, unregister: nothing, unregisterAll: nothing },
    ipcMain: { handle: (name: string, fn: Handler) => void fake.handlers.set(name, fn) },
    nativeTheme: {},
    powerMonitor: { on: nothing },
    powerSaveBlocker: { start: nothing },
    screen: { on: nothing, getAllDisplays: () => [display], getPrimaryDisplay: () => display, getDisplayMatching: () => display },
    session: { defaultSession: { on: nothing, setPermissionCheckHandler: nothing, setPermissionRequestHandler: nothing }, fromPartition: () => ({ on: nothing, setPermissionCheckHandler: nothing, setPermissionRequestHandler: nothing }) },
    shell: {},
    utilityProcess: {
      fork: () => {
        const core = Object.assign(new Emitter(), {
          sent: [] as unknown[],
          kill: nothing,
          postMessage: (m: { t: string; update?: string }) => {
            core.sent.push(m);
            if (m.t === 'stop' && !m.update) core.emit('exit', 0);
          },
        });
        return (fake.core = core);
      },
    },
  };
});

const NEXT = '0.1.0-beta.99';
const hold: UpdateHold = { match: false, emergency: false, restore: false, waits: null, event: 'none', backedUp: true, backsUp: false, lastDayOver: true, nextStart: null };
const turn = () => vi.advanceTimersByTimeAsync(0);
const close = () => {
  const e = { preventDefault: vi.fn() };
  fake.win!.emit('close', e);
  return e.preventDefault;
};
const beat = (running: string[] = []) => fake.core!.emit('message', { t: 'heartbeat', running, update: hold });
const YES = { response: 1 };

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.resetModules();
  // Electron stays the same between tests; main.ts starts anew.
  fake.app.removeAllListeners?.();
  fake.app.quits = 0;
  fake.asked = [];
  fake.handlers.clear();
  // The real one checks the file, then stops the core.
  fake.updater = {
    onClose: () => NEXT,
    readyVersion: NEXT,
    set: vi.fn(),
    run: async (stop) => {
      const says = await stop();
      return says === null ? { ok: true, says: '', stopped: true } : { ok: false, says, stopped: false };
    },
  };
  await import('../src/main.js');
  await turn();
  fake.core!.emit('message', { t: 'ready', port: 4600, url: '', dataDir: 'Z:/none' });
  beat();
  // The first one loads all of main.ts, which takes long on a busy computer.
}, 60_000);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.removeAllListeners('uncaughtException');
});

it('starts the installer although a person closes the window again', async () => {
  let launch = (): void => undefined;
  fake.updater.run = async (stop) => {
    const says = await stop();
    await new Promise<void>((r) => (launch = r));
    return { ok: says === null, says: says ?? '', stopped: says === null };
  };
  expect(close()).toHaveBeenCalled();
  expect(fake.asked[0]!.detail).toContain(`updates to ${NEXT}`);
  fake.asked[0]!.answer(YES);
  await turn();
  expect(fake.core!.sent).toEqual([{ t: 'stop', update: 'auto' }]);
  // The page with Stop All stays until the core said yes.
  expect(fake.win!.loads.at(-1)).toBe('http://127.0.0.1:4600/app/');
  // Again while the core makes its backup, and once more when it is gone.
  expect(close()).toHaveBeenCalled();
  fake.core!.emit('message', { t: 'updateReady' });
  fake.core!.emit('exit', 0);
  await turn();
  expect(fake.win!.loads.at(-1)).toContain(NEXT);
  expect(close()).toHaveBeenCalled();
  const quit = { preventDefault: vi.fn() };
  fake.app.emit('before-quit', quit);
  expect(quit.preventDefault).toHaveBeenCalled();
  expect(fake.asked).toHaveLength(1);
  expect(fake.app.quits).toBe(0);
  launch();
  await turn();
  expect(fake.app.quits).toBe(1);
  expect(close()).not.toHaveBeenCalled();
});

it('lets Windows shut down in the middle of an update', async () => {
  fake.updater.run = () => new Promise(() => undefined);
  close();
  fake.asked[0]!.answer(YES);
  await turn();
  fake.win!.emit('session-end');
  expect(close()).not.toHaveBeenCalled();
  const quit = { preventDefault: vi.fn() };
  fake.app.emit('before-quit', quit);
  expect(quit.preventDefault).not.toHaveBeenCalled();
});

it('asks again when a match started after the question, and leaves the core alone', async () => {
  close();
  fake.asked[0]!.answer(YES);
  await turn();
  fake.core!.emit('message', { t: 'updateRefused', says: 'A match runs.', running: ['Qualification 1'] });
  await turn();
  expect(fake.core!.sent).toEqual([{ t: 'stop', update: 'auto' }]);
  expect(fake.asked[1]!.message).toContain('Qualification 1 is running.');
  expect(fake.app.quits).toBe(0);
  // Keep running.
  fake.asked[1]!.answer({ response: 0 });
  await turn();
  expect(fake.core!.sent).toHaveLength(1);
  expect(fake.win!.loads.at(-1)).toBe('http://127.0.0.1:4600/app/');
});

it('stops without the update when the core refuses it for a reason the person knew', async () => {
  close();
  fake.asked[0]!.answer(YES);
  await turn();
  fake.core!.emit('message', { t: 'updateRefused', says: 'No backup.', running: [] });
  await turn();
  expect(fake.core!.sent).toEqual([{ t: 'stop', update: 'auto' }, { t: 'stop' }]);
  expect(fake.app.quits).toBe(1);
});

it('installs nothing that the question did not name', async () => {
  fake.updater.onClose = () => null;
  close();
  expect(fake.asked[0]!.detail).not.toContain(NEXT);
  // The download ends while the question is up.
  fake.updater.onClose = () => NEXT;
  fake.asked[0]!.answer(YES);
  await turn();
  expect(fake.core!.sent).toEqual([{ t: 'stop' }]);
  expect(fake.app.quits).toBe(1);
});

it('offers the update once when the core of this version does not run', async () => {
  const byPerson: unknown[] = [];
  const run = fake.updater.run;
  fake.updater.run = (stop, person) => (byPerson.push(person), run(stop, person));
  fake.core!.emit('message', { t: 'fatal', says: 'Broken.' });
  fake.core!.emit('exit', 1);
  await vi.advanceTimersByTimeAsync(3000);
  expect(fake.asked).toHaveLength(1);
  expect(fake.asked[0]!.message).toContain(NEXT);
  expect(fake.asked[0]!.detail).toContain('cannot make a new backup');
  fake.asked[0]!.answer({ response: 0 });
  await turn();
  expect(byPerson).toEqual([true]);
  expect(fake.app.quits).toBe(1);
});

it('does not take a port in use for a broken version', async () => {
  fake.core!.emit('message', { t: 'fatal', says: 'The port is in use.', suggestedPort: 4601 });
  fake.core!.emit('exit', 1);
  await vi.advanceTimersByTimeAsync(3000);
  expect(fake.asked.map((a) => a.message)).toEqual(['The port is in use.']);
});

it('changes how OpenArena updates only for an admin, on the operator page', async () => {
  const contents = fake.win!.webContents;
  const set = (patch: unknown) => fake.handlers.get('openarena:update:set')!(...([{ sender: contents, senderFrame: contents.mainFrame }, patch] as never[]));
  const core = vi.fn(async (_url: string, _init: { body: string }) => new Response('{"ok":false,"says":"Sign in first."}', { status: 401 }));
  vi.stubGlobal('fetch', core);
  await set({ betas: true });
  expect(fake.updater.set).not.toHaveBeenCalled();
  expect([core.mock.calls[0]![0], core.mock.calls[0]![1].body]).toEqual(['http://127.0.0.1:4600/api/update/check', '{"settings":true}']);
  core.mockImplementation(async () => new Response('{"ok":true}'));
  await set({ betas: true });
  expect(fake.updater.set).toHaveBeenCalledWith({ betas: true });
  // Another page in the same window.
  contents.mainFrame.url = 'http://127.0.0.1:4600/s/score/';
  expect(await set({ betas: false })).toBeNull();
  expect(fake.updater.set).toHaveBeenCalledTimes(1);
});
