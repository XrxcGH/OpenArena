/**
 * OpenArena desktop app (Electron main process).
 *
 * Starts the core as a utility process, keeps it running with the
 * supervisor, and opens the operator UI the core serves on this computer.
 */

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { BrowserWindow, Menu, Notification, app, dialog, globalShortcut, ipcMain, nativeTheme, powerMonitor, powerSaveBlocker, screen, session, shell, utilityProcess, type IpcMainInvokeEvent, type Session } from 'electron';
import { PageGuard, pageStoppedWords } from './pageGuard.js';
import { limitPermissions } from './permissions.js';
import { freePath, paperFor, saveFolder } from './saves.js';
import { SIM_SAYS, SIM_SPEEDS, SimulationRunner, realEventProblem, simulationUrl } from './simulation.js';
import { CoreSupervisor, type CoreProcess, type SupervisorEvent } from './supervisor.js';
import { stopQuestion } from './stopQuestion.js';
import { StopKeyMachine, mergeUiJson, savedStopKey, type KeyInput, type StopKeyPress } from './stopKey.js';
import { StopButton, restartWords } from './stopButton.js';
import { sendStopAll } from './stopSend.js';
import { csvText } from './csvText.js';
import { restartRefusal } from './restartRefusal.js';
import { coversMainWindow, screenChoices, surfacePathFrom, surfacePathOk, surfaceTitle } from './surfaceWindows.js';
import { STANDBY_PAGE, TITLEBAR_COLORS, WINDOW_BACKGROUND, readColors, standbyQuery, type Colors, type StandbyState, type Theme } from './titlebar.js';
import { APP_GUID, GITHUB, RELEASES_PAGE, devPage, forAllUsers, isOperatorPage } from './updatePlan.js';
import { testSource } from './updateTestSource.js';
import { Updater } from './updater.js';

/** True only in a build made for scripts/test-update.mjs (build.mjs). */
declare const __OPENARENA_UPDATE_TEST__: boolean;

const isPackaged = app.isPackaged;
const resources = isPackaged ? process.resourcesPath : join(__dirname, '..', '..');
const corePath = isPackaged ? join(resources, 'core', 'core.cjs') : join(resources, 'core', 'dist', 'core.cjs');
const uiDir = isPackaged ? join(resources, 'ui') : join(resources, 'ui', 'dist');
const surfacesDir = isPackaged ? join(resources, 'surfaces') : join(resources, '..', 'surfaces');
const simulatorDir = isPackaged ? join(resources, 'simulator') : join(__dirname, 'simulator');
const devUiUrl = devPage(isPackaged, process.env);

let win: BrowserWindow | null = null;
let coreOrigin: string | null = null;
/** No core runs, and none starts by itself. */
let coreGone = false;
let quitting = false;
/** When Windows last asked whether it may shut down or sign out. Another program can still refuse that. */
let endingAt = -Infinity;
let updates: Updater | null = null;
/** An update is being checked or started: nothing else closes OpenArena until the installer runs or the update was refused. */
let updating = false;
/** The core of this version does not start, or keeps stopping. */
let coreBroken = false;
/** A person was asked once in this run whether to update a version whose core does not run. */
let offered = false;
/** The open event's folder, from the core. Exports go into its exports folder. */
let eventDir: string | null = null;
let theme: Theme = 'dark';
let colors: Colors = 'iris';
/** Screens opened from the operator UI, by path@display, so a second Open brings the same window forward. */
const surfaceWins = new Map<string, BrowserWindow>();
/** Loads each of those windows again when its page ends. */
const surfaceGuards = new WeakMap<BrowserWindow, PageGuard>();

/** The theme (mode) and the color theme are mirrored to a small file, so the window opens in them before the UI loads. */
const uiSettingsPath = () => join(app.getPath('userData'), 'ui.json');

/** ui.json as text, or null. Writes merge into it (mergeUiJson), so the theme and the Stop All key never drop each other. */
function readUiText(): string | null {
  try {
    return readFileSync(uiSettingsPath(), 'utf8');
  } catch {
    return null;
  }
}

function readSavedUi(): { theme?: unknown; colors?: unknown } {
  try {
    return (JSON.parse(readUiText() ?? '') as { theme?: unknown; colors?: unknown } | null) ?? {};
  } catch {
    return {};
  }
}

function writeUi(patch: Record<string, unknown>): void {
  try {
    writeFileSync(uiSettingsPath(), mergeUiJson(readUiText(), patch));
  } catch {
    // The UI keeps its own theme copy, so the next start opens dark at worst. The key stays armed for this run only.
  }
}

/** Set when the operator picks another port after a port conflict; saved to machine settings by the core. */
let portOverride: number | null = null;

function launchCore(): CoreProcess {
  const child = utilityProcess.fork(corePath, [], {
    serviceName: 'OpenArena core',
    stdio: 'inherit',
    env: {
      ...process.env,
      // The real core is never marked as a made-up event.
      OPENARENA_SIMULATION: '',
      // One folder per event under Documents/OpenArena/events; the core's event library picks which one opens.
      // OPENARENA_DATA_DIR still pins one folder, and only when it is set in the environment (in ...process.env above).
      OPENARENA_EVENTS_DIR: process.env.OPENARENA_EVENTS_DIR ?? join(app.getPath('documents'), 'OpenArena', 'events'),
      OPENARENA_SURFACES_DIR: surfacesDir,
      OPENARENA_UI_DIR: uiDir,
      // Machine settings (codes, sessions, network, the local certificate) live with the app, outside the event folder.
      OPENARENA_SETTINGS_DIR: process.env.OPENARENA_SETTINGS_DIR ?? join(app.getPath('userData'), 'machine'),
      OPENARENA_RESTARTS: String(supervisor.restartsInWindow),
      ...(portOverride ? { OPENARENA_PORT: String(portOverride), OPENARENA_PORT_SAVE: '1' } : {}),
    },
  });
  return asProcess(child);
}

function asProcess(child: Electron.UtilityProcess): CoreProcess {
  return {
    onMessage: (listener) => child.on('message', listener),
    onExit: (listener) => child.on('exit', (code) => listener(code)),
    send: (message) => child.postMessage(message),
    kill: () => {
      child.kill();
    },
  };
}

/** The main window shows the standby page, not the operator page. */
let onStandby = false;

/** Loads what the main window shows now: the operator page, or the last standby page. */
let loadPage = (): void => undefined;
const pageGuard = new PageGuard(() => loadPage(), () => void pageStopped(null, pageGuard));

/** Tells the operator page something, when there is one. */
function tellPage(channel: string, data: unknown): void {
  if (win && !win.webContents.isCrashed()) win.webContents.send(channel, data);
}

/** A page that keeps ending. A native window says so, since the page itself cannot; it is tied to no other window. */
async function pageStopped(screenTitle: string | null, guard: PageGuard): Promise<void> {
  const key = stopKey.snapshot();
  const r = await dialog.showMessageBox({
    type: 'warning',
    buttons: ['Load it again', 'Close this message'],
    defaultId: 0,
    cancelId: 1,
    title: 'OpenArena',
    ...pageStoppedWords(screenTitle, key.state === 'armed' ? key.accelerator : null),
  });
  if (r.response === 0) guard.again();
}

/** The standby page from the app's resources, so its fonts are the bundled brand fonts. `boot` draws the startup screen. */
function showStandby(title: string, body: string, state: StandbyState = 'busy'): void {
  loadPage = () => showStandby(title, body, state);
  onStandby = true;
  if (!win) return;
  // A Stop All with no answer comes first. The startup screen has no heading, so it turns into the plain page.
  const words = stopButton.standby(title, body);
  void win.loadFile(join(surfacesDir, ...STANDBY_PAGE), { query: standbyQuery(words.title, words.body, theme, state === 'boot' && words.title !== title ? 'busy' : state, colors) });
}

function applyTheme(next: Theme, nextColors: Colors = colors): void {
  if (next !== theme || nextColors !== colors) writeUi({ theme: next, colors: nextColors });
  theme = next;
  colors = nextColors;
  nativeTheme.themeSource = next;
  if (!win) return;
  win.setBackgroundColor(WINDOW_BACKGROUND[nextColors][next]);
  if (process.platform !== 'darwin') win.setTitleBarOverlay(TITLEBAR_COLORS[nextColors][next]);
}

/**
 * The core could not use its port: offer the next free one instead of a dead end. The one native window tied to the
 * main window: no core runs while it is up, so there is no match and no Stop All for it to block.
 */
async function offerOtherPort(says: string, suggestedPort: number): Promise<void> {
  if (!win) return;
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: [`Use port ${suggestedPort}`, 'Stop OpenArena'],
    defaultId: 0,
    cancelId: 1,
    title: 'Port in use',
    message: says,
    detail: `Port ${suggestedPort} is free. OpenArena remembers it, and tablets use the new address shown on the Displays page.`,
  });
  if (r.response === 0) {
    portOverride = suggestedPort;
    showStandby('Starting OpenArena.', `The core is starting on port ${suggestedPort}.`, 'boot');
    supervisor.restart();
  } else {
    await stopAndQuit();
  }
}

/** What the standby page says while the app waits for a disk that refuses writes, or null. */
let waitsFor: string | null = null;

const RESTORE_WAIT = 'This can take several minutes with a slow drive. Leave the drive plugged in and this window open. The event as it was is kept.';

function onSupervisor(event: SupervisorEvent): void {
  if (event.t !== 'ready') simulationMakesRoom(event);
  coreGone = event.t === 'gaveUp' || event.t === 'stopped' || (event.t === 'fatal' && !event.retry);
  // A port that is in use is not the fault of this version.
  coreBroken = event.t === 'gaveUp' || (event.t === 'fatal' && !event.retry && !event.suggestedPort);
  if (event.t === 'ready') {
    portOverride = null;
    eventDir = event.dataDir ?? null;
    coreOrigin = `http://127.0.0.1:${event.port}`;
    const page = devUiUrl ?? `${coreOrigin}/app/`;
    loadPage = () => void win?.loadURL(page);
    onStandby = false;
    stopButton.pageLoaded();
    pageGuard.again();
    simulationMakesRoom(event);
  } else if (event.t === 'restarting') {
    showStandby('The OpenArena core stopped and is restarting.', restartWords(event.running));
  } else if (event.t === 'gaveUp') {
    showStandby('The OpenArena core stopped 3 times in 10 minutes, so OpenArena stopped restarting it.', 'Close OpenArena and start it again. If it happens again, send the maintainers the logs folder of this event, in Documents, OpenArena, events. A newer version may fix it: see github.com/XrxcGH/OpenArena/releases.', 'done');
  } else if (event.t === 'planned') {
    showStandby('Restarting the OpenArena core.', 'It opens the event with the new settings in a few seconds. Screens keep their last picture.');
  } else if (event.t === 'restoring') {
    showStandby(`Restoring the event from ${event.from}.`, RESTORE_WAIT);
  } else if (event.t === 'fatal' && event.retry) {
    // Said once: the page stays up while the app tries again.
    if (event.says !== waitsFor) showStandby('OpenArena cannot start yet.', `${event.says} OpenArena tries again every 5 seconds, so leave this window open.`);
    waitsFor = event.says;
    return;
  } else if (event.t === 'fatal') {
    showStandby('OpenArena could not start.', event.says, 'done');
    if (event.suggestedPort) void offerOtherPort(event.says, event.suggestedPort);
  }
  waitsFor = null;
}

const supervisor = new CoreSupervisor(launchCore, onSupervisor);

/** The keys of the simulation's windows in surfaceWins start with this. */
const SIM_KEY = 'simulation ';
/** Its cookies and storage, in memory only. */
const SIM_PARTITION = 'simulation';

/** A made-up event next to the list of events (simulation.ts). Nothing here sets coreOrigin, so Stop All, Emergency and the Stop All key only ever reach the real core. */
const simulation = new SimulationRunner({
  forkCore: (env) => asProcess(utilityProcess.fork(corePath, [], { serviceName: 'OpenArena simulation core', stdio: 'inherit', env })),
  forkSimulator: (env) => asProcess(utilityProcess.fork(join(simulatorDir, 'app.mjs'), [], { serviceName: 'OpenArena simulator', stdio: 'inherit', env })),
  env: process.env,
  paths: { profiles: join(simulatorDir, 'profiles'), coreFile: corePath, surfacesDir, uiDir },
  realProblem: () => (supervisor.restoring || coreGone ? Promise.resolve(SIM_SAYS.noAnswer) : realEventProblem(coreOrigin)),
  open: (port) => openSimulationWindow(`http://127.0.0.1:${port}/`),
  over: (says) => {
    endQuestion?.abort();
    for (const [key, w] of surfaceWins) if (key.startsWith(SIM_KEY) && !w.isDestroyed()) w.destroy();
    if (says !== null && Notification.isSupported()) new Notification({ title: 'OpenArena: the simulation ended', body: says }).show();
  },
  timers: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) },
});

/** A real event that opens ends the simulation. */
function simulationMakesRoom(event: SupervisorEvent): void {
  if (!simulation.running) return;
  if (event.t === 'planned' || event.t === 'restoring') void simulation.end(SIM_SAYS.eventOpens);
  // A core that came back by itself may have an event open.
  if (event.t === 'ready') void realEventProblem(coreOrigin).then((says) => (says === null ? undefined : simulation.end(SIM_SAYS.eventOpens)));
}

/** The open question whether to end the simulation. Not tied to a window, so Stop All keeps working. */
let endQuestion: AbortController | null = null;

async function askEndSimulation(): Promise<void> {
  endQuestion?.abort();
  const question = (endQuestion = new AbortController());
  const r = await dialog.showMessageBox({
    signal: question.signal,
    type: 'question',
    buttons: ['Keep it running', 'End the simulation'],
    defaultId: 0,
    cancelId: 0,
    title: 'End the simulation?',
    message: 'End the simulation?',
    detail: 'Its windows close, and the made-up event is deleted. Your real events stay as they are.',
  });
  if (question.signal.aborted) return;
  endQuestion = null;
  if (r.response === 1) await simulation.end();
}

/** The programs the simulator has, as the page offers them. */
function simulationPrograms(): Array<{ programId: string; displayName: string }> {
  try {
    return readdirSync(join(simulatorDir, 'profiles')).map((f) => JSON.parse(readFileSync(join(simulatorDir, 'profiles', f), 'utf8')) as { programId: string; displayName: string }).map(({ programId, displayName }) => ({ programId, displayName }));
  } catch {
    return [];
  }
}

function setUpSimulation(): void {
  const own = session.fromPartition(SIM_PARTITION);
  limitPermissions(own);
  // A file saved on a simulated page goes to Downloads, with no window that asks. The simulation's own folder is deleted.
  // Its pages have no bridge, so Windows says where the file is.
  saveInto(own, () => app.getPath('downloads'), (path, ok) => {
    if (Notification.isSupported()) new Notification(ok ? { title: 'OpenArena: a file of the simulation is saved', body: `${basename(path)} is in Downloads.` } : { title: 'OpenArena: a file of the simulation was not saved', body: `${basename(path)} did not get to Downloads. Try again.` }).show();
  });
  // The page asks before its dialog opens. Null: a simulation runs, and its control page came to the front.
  ipcMain.handle('openarena:simulation:programs', (e) => {
    if (!fromPage(e)) return [];
    if (simulation.port === null) return simulationPrograms();
    openSimulationWindow(`http://127.0.0.1:${simulation.port}/`);
    return null;
  });
  ipcMain.handle('openarena:simulation:start', (e, program: unknown, speed: unknown) => {
    const known = simulationPrograms().some((p) => p.programId === program) && SIM_SPEEDS.some((s) => s === speed);
    if (!fromPage(e) || !known || quitting || updating) return { ok: false, says: 'OpenArena cannot start a simulation now.' };
    return simulation.start(program as string, speed as number);
  });
}

/** The open stop question. Asking again takes it down and puts up a new one, so it is never lost behind the main window. */
let openQuestion: AbortController | null = null;

/** What a person said yes to: the matches that ran, and the version that installs after the stop. */
interface Agreed {
  running: readonly string[];
  update: string | null;
}

/** Null: OpenArena keeps running. Not tied to the main window: Stop All there keeps working while the question is up. */
async function confirmStop(): Promise<Agreed | null> {
  if (!win) return { running: supervisor.running, update: null };
  openQuestion?.abort();
  const question = (openQuestion = new AbortController());
  const named = supervisor.running;
  const update = updates?.onClose() ?? null;
  const r = await dialog.showMessageBox({
    signal: question.signal,
    type: 'question',
    buttons: ['Keep running', 'Stop OpenArena'],
    defaultId: 0,
    cancelId: 0,
    title: 'Stop OpenArena?',
    ...stopQuestion(named, supervisor.restartLoses, supervisor.restoring, update),
  });
  if (question.signal.aborted || r.response !== 1) return null;
  // A match that started while the question was up was not in it.
  return supervisor.running.every((name) => named.includes(name)) ? { running: named, update } : confirmStop();
}

const exportsDir = () => saveFolder([...(eventDir ? [join(eventDir, 'exports')] : []), app.getPath('downloads')]);

/** The files saved in this run: the only ones Open folder shows. */
const saved = new Set<string>();

/** Tells the operator UI where a file went, or that it did not get there. */
function tellSaved(path: string, ok: boolean): void {
  if (ok) saved.add(path);
  tellPage('openarena:saved', { ok, path, name: basename(path), folder: dirname(path) });
}

/** The paths of downloads on their way, so two of one name never share one. */
const saving = new Set<string>();

/** Every download of these pages goes straight to a free name in the folder. */
function saveInto(pages: Session, folder: () => string, done: (path: string, ok: boolean) => void): void {
  pages.on('will-download', (_e, item) => {
    const path = freePath(folder(), item.getFilename(), (p) => existsSync(p) || saving.has(p));
    saving.add(path);
    item.setSavePath(path);
    item.once('done', (_done, state) => {
      saving.delete(path);
      done(path, state === 'completed');
    });
  });
}

/**
 * Files in and out with nothing that turns the main window off. A download goes straight to the exports folder, the
 * Join codes print to a PDF there, and the window to open a file is not tied to the main window.
 */
function setUpFiles(): void {
  saveInto(session.defaultSession, exportsDir, tellSaved);
  ipcMain.handle('openarena:show-saved', (_e, path: unknown) => {
    if (typeof path === 'string' && saved.has(path)) shell.showItemInFolder(path);
    else void shell.openPath(exportsDir());
  });
  ipcMain.handle('openarena:save-pdf', async (e, name: unknown) => {
    if (e.sender !== win?.webContents) return;
    const path = freePath(exportsDir(), typeof name === 'string' ? name : 'page.pdf');
    try {
      await writeFile(path, await win.webContents.printToPDF({ pageSize: paperFor(app.getLocaleCountryCode()) }), { flag: 'wx' });
      tellSaved(path, true);
    } catch {
      tellSaved(path, false);
    }
  });
  ipcMain.handle('openarena:paste', (e) => {
    if (e.sender === win?.webContents) win.webContents.paste();
  });
  let picking = false;
  ipcMain.handle('openarena:open-csv', async (e) => {
    if (e.sender !== win?.webContents) return { ok: false };
    if (picking) return { ok: false, says: 'The window to pick a file is already open. It may be behind this one.' };
    picking = true;
    try {
      const r = await dialog.showOpenDialog({ title: 'Open a team list', properties: ['openFile'], filters: [{ name: 'CSV', extensions: ['csv'] }] });
      const file = r.filePaths[0];
      if (r.canceled || !file) return { ok: false };
      if ((await stat(file)).size > 1024 * 1024) return { ok: false, says: 'That file is too large for a team list.' };
      return { ok: true, text: csvText(await readFile(file)) };
    } catch {
      return { ok: false, says: 'OpenArena could not read that file.' };
    } finally {
      picking = false;
    }
  });
}

async function askAndStop(): Promise<void> {
  const agreed = await confirmStop();
  if (agreed) await stopAndQuit(agreed);
}

async function stopAndQuit(agreed: Agreed = { running: [], update: null }): Promise<void> {
  if (updating) return;
  if (supervisor.restoring) showStandby('OpenArena stops when the restore is done.', RESTORE_WAIT);
  // Only the version the question named.
  else if (updates && agreed.update !== null && agreed.update === updates.onClose()) {
    const r = await runUpdate(agreed.update, false, () => supervisor.stopForUpdate(false));
    if (r.stopped) return app.quit();
    console.error(`OpenArena did not update: ${r.says}`);
    // A match that started while the update was checked was not in the question.
    if (!sessionOver() && supervisor.running.some((name) => !agreed.running.includes(name))) return askAndStop();
  }
  quitting = true;
  await Promise.all([supervisor.stop(), simulation.end()]);
  app.quit();
}

/** The operator page, with its Stop All, stays until `stop` says that the core is gone. */
async function runUpdate(version: string, byPerson: boolean, stop: () => Promise<string | null>): Promise<{ ok: boolean; says: string; stopped: boolean }> {
  updating = true;
  openQuestion?.abort();
  win?.setProgressBar(2);
  try {
    return await updates!.run(async () => {
      const says = await stop();
      if (says === null) {
        quitting = true;
        showStandby(`Updating OpenArena to ${version}.`, UPDATE_WAIT);
        // Its processes run from the files the installer replaces.
        await simulation.end();
      }
      return says;
    }, byPerson);
  } finally {
    updating = false;
    win?.setProgressBar(-1);
  }
}

const UPDATE_WAIT = 'This window closes, and OpenArena opens again by itself in about a minute. Leave the computer on. Every event stays as it is.';

/** Windows is shutting down or signing out: an install would be cut in the middle. */
const ending = (): boolean => performance.now() - endingAt < 30_000;

/** Windows does not wait any more, so nothing holds the app open. */
const sessionOver = (): boolean => endingAt === Infinity;

/** The folder the installer wrote in the registry, for every user (HKLM) or for this one (HKCU). */
function installedAt(hive: 'HKLM' | 'HKCU'): string | null {
  try {
    const out = execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'), ['query', `${hive}\\Software\\${APP_GUID}`, '/v', 'InstallLocation', '/reg:64'], { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return /REG_SZ\s+(.+)/.exec(out)?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
}

/** Whether this copy of OpenArena can update itself, and whether it is installed for every user of the computer. */
function installKind(): { notHere: string | null; allUsers: boolean } {
  if (!isPackaged || process.platform !== 'win32') return { notHere: 'This OpenArena runs from its source, so it does not update itself.', allUsers: false };
  const dir = dirname(process.execPath);
  if (!existsSync(join(dir, 'Uninstall OpenArena.exe'))) return { notHere: 'This OpenArena was not put here by its installer, so it does not update itself. Install a new version by hand.', allUsers: false };
  let writable = true;
  try {
    const probe = join(dir, `write-test-${randomUUID()}`);
    writeFileSync(probe, '');
    unlinkSync(probe);
  } catch {
    writable = false;
  }
  const machine = writable ? installedAt('HKLM') : null;
  return { notHere: null, allUsers: forAllUsers(dir, writable, machine, machine === null ? null : installedAt('HKCU')) };
}

/** Only the operator page itself: its window, its top frame, and its address. */
function fromPage(e: IpcMainInvokeEvent): boolean {
  if (!win || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) return false;
  return isOperatorPage(e.senderFrame?.url ?? '', coreOrigin, devUiUrl);
}

/**
 * Asks the core, with the page's own sign-in, whether an admin may start an update now, or only change how OpenArena
 * updates (settings). The reason it says no, or null.
 */
async function askCore(what: { settings?: true }): Promise<string | null> {
  const none = 'OpenArena cannot reach its core right now. Try again in a moment.';
  if (!win || !coreOrigin) return none;
  try {
    const cookies = await win.webContents.session.cookies.get({ url: coreOrigin, name: 'fs_session' });
    const res = await fetch(`${coreOrigin}/api/update/check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookies[0] ? { cookie: `fs_session=${cookies[0].value}` } : {}) },
      body: JSON.stringify(what),
      signal: AbortSignal.timeout(10_000),
    });
    const answer = (await res.json()) as { ok?: unknown; says?: unknown };
    return res.ok && answer.ok === true ? null : typeof answer.says === 'string' ? answer.says : none;
  } catch {
    return none;
  }
}

/** An admin pressed Update now and said yes. */
async function updateNow(): Promise<{ ok: boolean; says?: string }> {
  const version = updates?.readyVersion ?? null;
  if (updating || version === null) return { ok: false, says: 'No update is ready.' };
  const refusal = await askCore({});
  if (refusal !== null) return { ok: false, says: refusal };
  if (updating || quitting) return { ok: false, says: 'OpenArena is closing already.' };
  return leaveForUpdate(await runUpdate(version, true, () => supervisor.stopForUpdate(true)));
}

/** Closes this version for the installer. When the installer did not start, the old version opens again and says so. */
function leaveForUpdate(r: { ok: boolean; says: string; stopped: boolean }): { ok: boolean; says?: string } {
  if (!r.stopped) return { ok: false, says: r.says };
  if (!r.ok && !ending()) app.relaunch();
  app.quit();
  return { ok: true };
}

/** With no core there is no page to press Update now on, and the person at this computer is the only one who can help. */
async function offerUpdate(version: string): Promise<void> {
  offered = true;
  const r = await dialog.showMessageBox({
    type: 'question',
    buttons: ['Update now', 'Not now'],
    defaultId: 0,
    cancelId: 1,
    title: 'Update OpenArena?',
    message: `OpenArena ${version} is ready. The core of this version does not run, and the new version may fix that.`,
    detail: 'OpenArena closes, installs the update, and opens again in about a minute. Every event stays as it is. OpenArena cannot make a new backup first, because its core does not run.',
  });
  if (r.response !== 0 || !coreBroken || updating || quitting) return;
  const left = leaveForUpdate(await runUpdate(version, true, () => supervisor.stop().then(() => null)));
  if (!left.ok) await dialog.showMessageBox({ type: 'info', buttons: ['Close this message'], title: 'OpenArena did not update', message: 'OpenArena did not update.', detail: left.says ?? '' });
}

/** Said once, at the start after an install that did not happen. Tied to no other window, so Stop All keeps working. */
async function updateFailed(): Promise<void> {
  const { newest, says, version } = updates!.view();
  const r = await dialog.showMessageBox({
    type: 'info',
    buttons: ['Open the release page', 'Close this message'],
    defaultId: 1,
    cancelId: 1,
    title: 'OpenArena did not update',
    message: `OpenArena did not update. It still runs version ${version}, and every event is as it was.`,
    detail: says ?? '',
  });
  if (r.response === 0) void shell.openExternal(releasePage(newest));
}

const releasePage = (version: string | null): string => `${RELEASES_PAGE}/tag/v${version ?? app.getVersion()}`;

function setUpUpdates(): Updater {
  const u = new Updater({
    version: app.getVersion(),
    dir: join(app.getPath('userData'), 'updates'),
    stateFile: join(app.getPath('userData'), 'update.json'),
    source: __OPENARENA_UPDATE_TEST__ ? testSource() : GITHUB,
    ...installKind(),
    // electron-builder's installer keeps a copy of itself here, for an updater OpenArena does not use.
    leftovers: process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'openarena-updater')] : [],
    hold: () => supervisor.hold,
    coreBroken: () => coreBroken,
    places: [dirname(process.execPath), app.getPath('temp')],
    ending,
    changed: (view) => tellPage('openarena:update:changed', view),
  });
  const forPage = <T>(channel: string, run: (arg: unknown) => T): void => ipcMain.handle(channel, (e, arg: unknown) => (fromPage(e) ? run(arg) : null));
  forPage('openarena:update:get', () => u.view());
  forPage('openarena:update:check', () => u.check(true).then(() => u.view()));
  forPage('openarena:update:load', () => u.want());
  forPage('openarena:update:now', () => updateNow());
  forPage('openarena:update:whats-new', () => shell.openExternal(releasePage(u.view().newest)));
  forPage('openarena:update:set', async (arg) => {
    if ((await askCore({ settings: true })) !== null) return u.view();
    const { byItself, betas } = (arg ?? {}) as { byItself?: unknown; betas?: unknown };
    u.set({ ...(typeof byItself === 'boolean' ? { byItself } : {}), ...(typeof betas === 'boolean' ? { betas } : {}) });
    return u.view();
  });
  return u;
}

/** The installer needs this version gone, and opens the new one when it is done. A notification stays without a process, and a window would not. */
function sayUpdating(): void {
  app.setAppUserModelId('org.groundworkrobotics.openarena');
  if (Notification.isSupported()) new Notification({ title: 'OpenArena is updating', body: 'It opens by itself when the update is done. If it does not open in 10 minutes, restart the computer and open OpenArena.' }).show();
  setTimeout(() => app.quit(), 1500);
}

/** Starts the core, after an update that is ready and harmless now. */
async function start(failed: boolean): Promise<void> {
  const u = updates!;
  const version = u.onStart();
  if (version) {
    const r = await runUpdate(version, false, () => Promise.resolve(null));
    if (r.ok || sessionOver()) return app.quit();
    quitting = false;
    showStandby('Starting OpenArena.', 'The core is starting on this computer.', 'boot');
    failed = u.settle() === 'failed';
  }
  if (quitting) return;
  supervisor.start();
  setInterval(() => {
    u.tick();
    if (coreBroken && !offered && !updating && !quitting && u.readyVersion !== null) void offerUpdate(u.readyVersion);
  }, 1000);
  if (failed) void updateFailed();
}

/** The display that holds the main window: a surface is never full screen there, so Stop All stays in reach. */
function mainDisplayId(): number | null {
  return win ? screen.getDisplayMatching(win.getBounds()).id : null;
}

/**
 * Takes every surface window out of full screen that now sits on the main window's display. A projector
 * unplugged mid-event, a display change, or a dragged window can move a full-screen surface there.
 */
function unfullOverMain(): void {
  const main = mainDisplayId();
  for (const s of surfaceWins.values()) {
    if (s.isDestroyed()) continue;
    if (coversMainWindow(s.isFullScreen(), screen.getDisplayMatching(s.getBounds()).id, main)) s.setFullScreen(false);
  }
}

/** Opens one of OpenArena's own screens in an app window, full screen on a picked display that is not the main window's. */
function openSurfaceWindow(path: string, displayId: number | null): { ok: boolean; says?: string } {
  if (!coreOrigin) return { ok: false, says: 'The core is not running yet.' };
  openAppWindow(`${path}@${displayId ?? 'here'}`, { url: () => `${coreOrigin}${path}`, title: surfaceTitle(path), own: (url) => surfacePathFrom(url, [coreOrigin]) !== null, displayId });
  return { ok: true };
}

/** Opens a page of the simulation. Its windows share no sign-in with the real event, and say SIMULATION in their title. */
function openSimulationWindow(url: string): void {
  const page = simulationUrl(url, simulation.port);
  if (page === null) return;
  const control = new URL(page).pathname === '/' && new URL(page).hostname === '127.0.0.1';
  const w = openAppWindow(`${SIM_KEY}${page}`, { url: () => page, title: 'SIMULATION', own: (to) => simulationUrl(to, simulation.port) !== null, displayId: null, partition: SIM_PARTITION });
  if (!w) return;
  w.on('page-title-updated', (e, title) => {
    e.preventDefault();
    w.setTitle(title.startsWith('SIMULATION') ? title : `SIMULATION: ${title}`);
  });
  w.webContents.setWindowOpenHandler(({ url: to }) => {
    openSimulationWindow(to);
    return { action: 'deny' };
  });
  if (!control) return;
  w.on('close', (e) => {
    if (quitting || sessionOver() || ending() || !simulation.running) return;
    e.preventDefault();
    void askEndSimulation();
  });
  // Gone without the question, such as closed by its own page. Nothing runs without its control window.
  w.on('closed', () => void simulation.end());
}

interface AppWindow {
  url: () => string;
  title: string;
  /** Whether the window may go to this address. */
  own: (url: string) => boolean;
  displayId: number | null;
  /** The name of its own cookies and storage, kept in memory only. */
  partition?: string;
}

/** The new window, or null when it was open already and came to the front. */
function openAppWindow(key: string, { url, title, own, displayId, partition }: AppWindow): BrowserWindow | null {
  const open = surfaceWins.get(key);
  if (open && !open.isDestroyed()) {
    if (open.isMinimized()) open.restore();
    open.focus();
    if (open.webContents.isCrashed()) surfaceGuards.get(open)?.again();
    return null;
  }
  const display = displayId === null ? null : (screen.getAllDisplays().find((d) => d.id === displayId) ?? null);
  const fullScreen = display !== null && display.id !== mainDisplayId();
  const surface = new BrowserWindow({
    ...(display ? { x: display.bounds.x, y: display.bounds.y, width: display.bounds.width, height: display.bounds.height } : { width: 1280, height: 720 }),
    title,
    backgroundColor: WINDOW_BACKGROUND[colors].dark,
    autoHideMenuBar: true,
    // No preload: a screen never gets the desktop bridge.
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required', ...(partition ? { partition } : {}) },
  });
  surfaceWins.set(key, surface);
  surface.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  surface.webContents.on('will-navigate', (e, to) => {
    if (!own(to)) e.preventDefault();
  });
  const guard = new PageGuard(
    () => {
      if (!surface.isDestroyed()) void surface.loadURL(url());
    },
    () => void pageStopped(title, guard),
  );
  surfaceGuards.set(surface, guard);
  surface.webContents.on('render-process-gone', () => {
    if (!quitting) guard.gone();
  });
  const onMainDisplay = () => win !== null && screen.getDisplayMatching(surface.getBounds()).id === mainDisplayId();
  surface.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      e.preventDefault();
      if (surface.isFullScreen()) surface.setFullScreen(false);
      else if (!onMainDisplay()) surface.setFullScreen(true);
    } else if (input.key === 'Escape' && surface.isFullScreen()) {
      e.preventDefault();
      surface.setFullScreen(false);
    }
  });
  // Never full screen over the main window, whichever way it was asked for.
  surface.on('enter-full-screen', () => {
    if (onMainDisplay()) surface.setFullScreen(false);
  });
  surface.on('move', unfullOverMain);
  surface.on('moved', unfullOverMain);
  surface.on('closed', () => {
    if (surfaceWins.get(key) === surface) surfaceWins.delete(key);
  });
  surface
    .loadURL(url())
    .then(() => {
      if (fullScreen && !surface.isDestroyed()) surface.setFullScreen(true);
    })
    .catch(() => {
      // The screen shows its own reconnecting state once the core is back.
    });
  return surface;
}

/** The origins the operator UI loads from: the core, and the Vite dev server when developing. */
function uiOrigins(): Array<string | null> {
  return [coreOrigin, devUiUrl ? new URL(devUiUrl).origin : null];
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1600,
    height: 960,
    minWidth: 1024,
    minHeight: 680,
    title: 'OpenArena',
    backgroundColor: WINDOW_BACKGROUND[colors][theme],
    // The app draws its own neutral title bar; Windows keeps its own buttons over the right end.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : { titleBarStyle: 'hidden' as const, titleBarOverlay: TITLEBAR_COLORS[colors][theme] }),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      additionalArguments: [`--openarena-version=${app.getVersion()}`],
    },
  });
  showStandby('Starting OpenArena.', 'The core is starting on this computer.', 'boot');
  // Only the Groundwork site opens, in the system browser (the About endorsement link).
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url === 'https://groundworkrobotics.org' || url.startsWith('https://groundworkrobotics.org/')) {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    // OpenArena's own screens (the head referee link, Join codes) open in an app window.
    const p = surfacePathFrom(url, uiOrigins());
    if (p) openSurfaceWindow(p, null);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const allowed = uiOrigins().filter(Boolean) as string[];
    if (!allowed.some((origin) => url.startsWith(`${origin}/`))) e.preventDefault();
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error(`The page process of the OpenArena window ended: ${details.reason}.`);
    if (!quitting) pageGuard.gone();
  });
  win.on('close', (e) => {
    if (sessionOver() || (quitting && !updating)) return;
    e.preventDefault();
    if (!updating) void askAndStop();
  });
  // Windows shuts down or signs out: no question and no install, and the core closes its log if it gets the time.
  win.on('query-session-end', () => {
    endingAt = performance.now();
  });
  win.on('session-end', () => {
    endingAt = Infinity;
    quitting = true;
    simulation.kill();
    void supervisor.stop().then(() => app.quit());
  });
  win.on('move', unfullOverMain);
  win.on('moved', unfullOverMain);
  win.on('closed', () => {
    win = null;
    for (const s of surfaceWins.values()) if (!s.isDestroyed()) s.destroy();
    surfaceWins.clear();
  });
}

/** The Stop All button of the main window goes on here when the page has no answer (stopButton.ts). */
const stopButton = new StopButton({
  origin: () => coreOrigin,
  gone: () => coreGone || quitting,
  say: (r, wait) => sayPress({ ...r, wait, focused: windowInFront() }),
  standby: () => onStandby,
  changed: () => {
    if (onStandby) loadPage();
    else tellPage('openarena:stop-all:news', stopButton.news());
  },
});

// A window with no page shows no answer, so the notification does.
const windowInFront = () => Boolean(win?.isFocused() && !win.webContents.isCrashed());

function onStopKeyPress(press: StopKeyPress): void {
  tellPage('openarena:stop-key:pressed', press);
  if (press.mode !== 'armed') return;
  const key = `key-${press.at}`;
  if (press.wait === 'waiting') stopButton.waits(key);
  else stopButton.answered(key, press);
  sayPress(press);
}

function sayPress(press: { ok: boolean; says: string; focused: boolean; wait?: 'waiting' | 'over' }): void {
  if (!press.ok) {
    shell.beep();
    if (Notification.isSupported()) new Notification({ title: press.wait === 'waiting' ? 'OpenArena: Stop All is not confirmed yet' : 'OpenArena: Stop All failed', body: press.says, urgency: 'critical' }).show();
  } else if ((!press.focused || press.wait) && Notification.isSupported()) {
    new Notification({ title: 'OpenArena: Stop All sent', body: press.says }).show();
  }
  if (!press.focused && win) {
    win.flashFrame(true);
    win.once('focus', () => win?.flashFrame(false));
  }
}

/**
 * The desktop Stop All key (stopKey.ts): an OS hotkey, F13 to F24 only, that POSTs Stop All to the core over
 * loopback with no confirm (stopSend.ts), so it works with OpenArena behind other windows. An extra path: the
 * on-screen Stop All button is the main one.
 */
const stopKey = new StopKeyMachine({
  register: (accelerator, onPress) => globalShortcut.register(accelerator, onPress),
  unregister: (accelerator) => globalShortcut.unregister(accelerator),
  send: (accelerator, waiting) => sendStopAll(accelerator, { origin: () => coreOrigin, gone: () => coreGone || quitting, now: () => Date.now(), id: randomUUID }, waiting),
  focused: windowInFront,
  now: () => Date.now(),
  elapsed: () => performance.now(),
  onPress: onStopKeyPress,
  save: (accelerator) => writeUi({ stopKey: accelerator }),
});

function setUpStopKey(): void {
  const isKeyInput = (v: unknown): v is KeyInput => typeof v === 'object' && v !== null && typeof (v as { code?: unknown }).code === 'string';
  const mine = (e: { sender: unknown }) => e.sender === win?.webContents;
  ipcMain.handle('openarena:stop-all:press', (e, press: unknown) => {
    if (mine(e)) void stopButton.press(press);
  });
  ipcMain.handle('openarena:stop-all:done', (e, id: unknown) => {
    if (mine(e)) stopButton.done(id);
  });
  ipcMain.handle('openarena:stop-all:get', () => stopButton.news());
  ipcMain.handle('openarena:stop-key:get', () => stopKey.snapshot());
  ipcMain.handle('openarena:stop-key:learn', (_e, input: unknown) => {
    if (!isKeyInput(input)) return stopKey.snapshot();
    const k = input as KeyInput & Record<string, unknown>;
    return stopKey.learn({ code: k.code, ctrl: k.ctrl === true, alt: k.alt === true, shift: k.shift === true, meta: k.meta === true });
  });
  ipcMain.handle('openarena:stop-key:arm', () => stopKey.arm());
  ipcMain.handle('openarena:stop-key:test', () => stopKey.test());
  ipcMain.handle('openarena:stop-key:off', () => stopKey.off());
  stopKey.restore(savedStopKey(readUiText()));
  app.on('will-quit', () => globalShortcut.unregisterAll());
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      if (pageGuard.gaveUp) pageGuard.again();
    }
  });
  ipcMain.handle('openarena:stop', async () => {
    if (!updating) await askAndStop();
  });
  ipcMain.handle('openarena:restart-core', async () => {
    const cookies = win && coreOrigin ? await win.webContents.session.cookies.get({ url: coreOrigin, name: 'fs_session' }) : [];
    const says = coreOrigin ? await restartRefusal(coreOrigin, cookies[0]?.value) : null;
    if (says !== null) return { ok: false, says };
    supervisor.restart();
    return { ok: true };
  });
  ipcMain.handle('openarena:screens', (e) => {
    if (e.sender !== win?.webContents) return [];
    return screenChoices(screen.getAllDisplays(), screen.getPrimaryDisplay().id, mainDisplayId());
  });
  ipcMain.handle('openarena:open-surface', (e, path: unknown, displayId: unknown) => {
    const p = typeof path === 'string' ? surfacePathOk(path) : null;
    if (e.sender !== win?.webContents || !p) return { ok: false, says: 'OpenArena opens only its own screens here.' };
    return openSurfaceWindow(p, typeof displayId === 'number' ? displayId : null);
  });
  ipcMain.handle('openarena:set-theme', (_e, next: unknown, nextColors?: unknown) => {
    if (next === 'dark' || next === 'light') applyTheme(next, nextColors === undefined ? colors : readColors(nextColors));
  });
  void app.whenReady().then(() => {
    updates = setUpUpdates();
    let last: ReturnType<Updater['settle']> = null;
    try {
      last = updates.settle();
    } catch (err) {
      console.error(`OpenArena could not see how its last update went: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (last === 'updating') return sayUpdating();
    // Keep the screen awake during an event.
    powerSaveBlocker.start('prevent-display-sleep');
    // A closed lid or the power button still puts the computer to sleep.
    powerMonitor.on('resume', () => supervisor.woke());
    // The operator UI draws its own menus and owns Ctrl+= and Ctrl+- (UI scale), so Windows gets no native menu.
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    const saved = readSavedUi();
    theme = saved.theme === 'light' ? 'light' : 'dark';
    colors = readColors(saved.colors);
    nativeTheme.themeSource = theme;
    limitPermissions(session.defaultSession);
    createWindow();
    // A display that goes away or changes can move a full-screen surface onto the main window's display.
    screen.on('display-removed', () => {
      unfullOverMain();
      // Windows moves the stranded windows a moment after the event.
      setTimeout(unfullOverMain, 500);
    });
    screen.on('display-metrics-changed', unfullOverMain);
    setUpStopKey();
    setUpFiles();
    // Electron answers an uncaught error with a native window that stops this whole process, and every button with it.
    process.on('uncaughtException', (err) => {
      console.error(`OpenArena caught an unexpected error and kept running: ${err instanceof Error ? err.message : String(err)}`);
    });
    void start(last === 'failed');
    // Last, so a fault in it never keeps the core from starting.
    setUpSimulation();
  });
  app.on('before-quit', (e) => {
    if (updating && !sessionOver()) e.preventDefault();
  });
  app.on('will-quit', () => simulation.kill());
  app.on('window-all-closed', () => {
    if (quitting) app.quit();
  });
}
