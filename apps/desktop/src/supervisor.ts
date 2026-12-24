/**
 * Keeps the core running. If the core exits unexpectedly or stops sending
 * heartbeats, the supervisor restarts it, at most 3 times in 10 minutes;
 * after that it stops trying and says so. No Electron imports, so it is
 * tested with a fake process.
 */

export const RESTART_LIMIT = 3;
export const RESTART_WINDOW_MS = 10 * 60_000;
export const HEARTBEAT_TIMEOUT_MS = 10_000;
export const RESTART_DELAY_MS = 1_000;
/** How often a core that could not write its folder is started again. */
export const FOLDER_RETRY_MS = 5_000;
/** The watchdog counts the silence in short steps, so it sees when this app stood still too. */
const WATCH_STEP_MS = 1_000;
/** A step this much too long means the whole computer slept or stalled, not the core. */
const PAUSE_MS = 1_000;

export class RestartBudget {
  #times: number[] = [];

  constructor(
    readonly limit = RESTART_LIMIT,
    readonly windowMs = RESTART_WINDOW_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records a restart if the budget allows one; returns false when the budget is spent. */
  take(): boolean {
    const t = this.now();
    this.#times = this.#times.filter((x) => t - x < this.windowMs);
    if (this.#times.length >= this.limit) return false;
    this.#times.push(t);
    return true;
  }

  get used(): number {
    const t = this.now();
    return this.#times.filter((x) => t - x < this.windowMs).length;
  }
}

/** A running core process, as the supervisor sees it. */
export interface CoreProcess {
  onMessage(listener: (message: unknown) => void): void;
  onExit(listener: (code: number | null) => void): void;
  send(message: unknown): void;
  kill(): void;
}

/** What an update has to wait for, as the core says it in every heartbeat (apps/core/src/update-hold.ts). */
export interface UpdateHold {
  match: boolean;
  emergency: boolean;
  restore: boolean;
  waits: string | null;
  event: 'none' | 'before' | 'inProgress' | 'finished';
  backedUp: boolean;
  backsUp: boolean;
  lastDayOver: boolean;
  nextStart: number | null;
}

/** How long a core has to check and back up before an update. */
export const UPDATE_ANSWER_MS = 60_000;
/** How long it then has to close. It ends itself after 15 seconds. */
const UPDATE_CLOSE_MS = 20_000;

export type SupervisorEvent =
  | { t: 'ready'; port: number; url: string; restarts: number; dataDir?: string }
  /** `running`: the names of the matches that ran when the core stopped. */
  | { t: 'restarting'; reason: string; restarts: number; running: readonly string[] }
  | { t: 'gaveUp'; reason: string }
  | { t: 'fatal'; says: string; suggestedPort?: number; retry?: boolean }
  | { t: 'planned' }
  /** The core copies a backup, however long it takes; the next event says how it went on. */
  | { t: 'restoring'; from: string }
  | { t: 'stopped' };

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** Milliseconds that never jump when someone sets the clock. */
  clock(): number;
}

const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  clock: () => performance.now(),
};

export class CoreSupervisor {
  #proc: CoreProcess | null = null;
  #stopping = false;
  #gaveUp = false;
  #watchdog: unknown = null;
  /** How long the core has been silent while this app was awake. */
  #silentMs = 0;
  /** True once a pause gave the core its full time again. Only once per silence, so an app that is always late still stops a core that hangs. */
  #pardoned = false;
  #budget: RestartBudget;
  #restarts = 0;
  #planned = false;
  /** The start that waits its turn, or null. */
  #next: unknown = null;
  #restartLoses = false;
  #running: string[] = [];
  #hold: UpdateHold | null = null;
  /** Takes the core's answer to a stop for an update. */
  #updateAnswer: ((refusal: string | null) => void) | null = null;
  /** The core restores a backup: it cannot answer, and nothing here ends it. */
  #restoring = false;
  /** Starts the time a core has to stop, once its restore is over. */
  #afterRestore: (() => void) | null = null;

  constructor(
    private readonly launch: () => CoreProcess,
    private readonly emit: (event: SupervisorEvent) => void,
    private readonly timers: Timers = realTimers,
    budget?: RestartBudget,
    private readonly heartbeatTimeoutMs = HEARTBEAT_TIMEOUT_MS,
  ) {
    this.#budget = budget ?? new RestartBudget();
  }

  start(): void {
    this.#stopping = false;
    this.#spawn();
  }

  #spawn(): void {
    this.#dropNext();
    const proc = this.launch();
    this.#proc = proc;
    this.#restartLoses = false;
    this.#running = [];
    this.#hold = null;
    this.#restoring = false;
    let exited = false;
    let fatal = false;
    let retry = false;
    this.#armWatchdog(proc);
    proc.onMessage((raw) => {
      const msg = raw as { t?: string; port?: number; url?: string; dataDir?: string; says?: string; suggestedPort?: number; retry?: boolean; restartLoses?: boolean; running?: string[]; from?: string; update?: UpdateHold };
      if (msg?.t === 'restoring') {
        this.#restoring = true;
        this.#clearWatchdog();
        if (!this.#stopping) this.emit({ t: 'restoring', from: msg.from ?? '' });
        return;
      }
      if (msg?.t === 'restored') this.#restoreOver(proc);
      if (msg?.t === 'heartbeat') {
        this.#restartLoses = msg.restartLoses === true;
        this.#running = msg.running ?? [];
        this.#hold = msg.update ?? null;
      }
      // A backup before an update keeps the core busy, and that has its own limit.
      if ((msg?.t === 'heartbeat' || msg?.t === 'ready') && !this.#updateAnswer) this.#armWatchdog(proc);
      if (msg?.t === 'ready' && typeof msg.port === 'number') this.emit({ t: 'ready', port: msg.port, url: msg.url ?? '', restarts: this.#restarts, ...(typeof msg.dataDir === 'string' ? { dataDir: msg.dataDir } : {}) });
      // A browser on this computer asked for it, or an event was chosen there.
      if (msg?.t === 'restart' && this.#proc === proc && !this.#planned) this.restart();
      if (msg?.t === 'updateReady' || msg?.t === 'updateRefused') {
        if (msg.t === 'updateReady' && this.#updateAnswer) {
          this.#stopping = true;
          this.#clearWatchdog();
        }
        if (msg.running) this.#running = msg.running;
        this.#updateAnswer?.(msg.t === 'updateReady' ? null : (msg.says ?? 'The OpenArena core refused the update.'));
      }
      if (msg?.t === 'fatal') {
        // A start failure with a reason (port in use, a damaged event) is not fixed by restarting. A disk that refuses writes may work later.
        fatal = true;
        retry = msg.retry === true;
        this.emit({ t: 'fatal', says: msg.says ?? 'The OpenArena core could not start.', ...(typeof msg.suggestedPort === 'number' ? { suggestedPort: msg.suggestedPort } : {}), ...(retry ? { retry } : {}) });
      }
    });
    proc.onExit((code) => {
      if (exited) return;
      exited = true;
      this.#restoring = false;
      this.#clearWatchdog();
      if (this.#proc === proc) this.#proc = null;
      if (this.#stopping) return this.emit({ t: 'stopped' });
      if (this.#planned) {
        // A restart the operator asked for (after a setup change) does not spend the crash budget.
        this.#planned = false;
        return this.#spawn();
      }
      if (fatal) {
        if (retry) this.#spawnIn(FOLDER_RETRY_MS);
        return;
      }
      this.#restart(`The core stopped with code ${code ?? 'none'}.`);
    });
  }

  #restoreOver(proc: CoreProcess): void {
    this.#restoring = false;
    this.#afterRestore?.();
    this.#afterRestore = null;
    if (!this.#stopping) this.#armWatchdog(proc);
  }

  #restart(reason: string): void {
    if (this.#gaveUp || this.#stopping) return;
    if (!this.#budget.take()) {
      this.#gaveUp = true;
      this.emit({ t: 'gaveUp', reason });
      return;
    }
    this.#restarts += 1;
    this.emit({ t: 'restarting', reason, restarts: this.#restarts, running: this.#running });
    this.#spawnIn(RESTART_DELAY_MS);
  }

  #spawnIn(ms: number): void {
    this.#dropNext();
    this.#next = this.timers.setTimeout(() => {
      this.#next = null;
      if (!this.#stopping) this.#spawn();
    }, ms);
  }

  #dropNext(): void {
    if (this.#next !== null) this.timers.clearTimeout(this.#next);
    this.#next = null;
  }

  #armWatchdog(proc: CoreProcess): void {
    this.#clearWatchdog();
    this.#silentMs = 0;
    this.#pardoned = false;
    this.#watch(proc);
  }

  #watch(proc: CoreProcess): void {
    const step = Math.min(WATCH_STEP_MS, this.heartbeatTimeoutMs - this.#silentMs);
    const from = this.timers.clock();
    this.#watchdog = this.timers.setTimeout(() => {
      if (this.#proc !== proc) return;
      const took = this.timers.clock() - from;
      if (took < step + PAUSE_MS) this.#silentMs += Math.max(took, step);
      else if (this.#pardoned) this.#silentMs += step;
      else {
        // This app stood still as well, and the core's heartbeats may be waiting to be read.
        this.#pardoned = true;
        this.#silentMs = 0;
      }
      // No heartbeat: the core is stuck. Kill it; the exit handler restarts it.
      if (this.#silentMs >= this.heartbeatTimeoutMs) proc.kill();
      else this.#watch(proc);
    }, step);
  }

  /** The system says the computer woke up: a core that is watched gets its full time to answer. */
  woke(): void {
    if (this.#proc && this.#watchdog !== null) this.#armWatchdog(this.#proc);
  }

  #clearWatchdog(): void {
    if (this.#watchdog !== null) this.timers.clearTimeout(this.#watchdog);
    this.#watchdog = null;
  }

  /**
   * Restarts the core on request, between matches, after a setup change. It
   * closes the log cleanly like stop(), then starts the core again. It does
   * not count against the crash budget, and it also starts a core that gave
   * up or failed to start. A core that restores a backup is starting already.
   */
  restart(graceMs = 5000): void {
    if (this.#stopping || this.#restoring) return;
    this.emit({ t: 'planned' });
    const proc = this.#proc;
    this.#gaveUp = false;
    if (!proc) {
      this.#spawn();
      return;
    }
    this.#planned = true;
    this.#clearWatchdog();
    const force = this.timers.setTimeout(() => proc.kill(), graceMs);
    proc.onExit(() => this.timers.clearTimeout(force));
    proc.send({ t: 'stop' });
  }

  /** Crash restarts in the last 10 minutes, which the core shows on its health panel. */
  get restartsInWindow(): number {
    return this.#budget.used;
  }

  /** Asks the core to close its log cleanly; kills it if it has not exited after `graceMs`. That time starts after a restore, which always ends first. */
  stop(graceMs = 5000): Promise<void> {
    this.#stopping = true;
    this.#clearWatchdog();
    this.#dropNext();
    const proc = this.#proc;
    if (!proc) return Promise.resolve();
    return new Promise((resolve) => {
      let force: unknown = null;
      const arm = () => {
        force = this.timers.setTimeout(() => {
          proc.kill();
          resolve();
        }, graceMs);
      };
      if (this.#restoring) this.#afterRestore = arm;
      else arm();
      proc.onExit(() => {
        if (force !== null) this.timers.clearTimeout(force);
        resolve();
      });
      proc.send({ t: 'stop' });
    });
  }

  /**
   * Asks the core to check, back up the event, and stop, all in one step, before an update. Null once the core is
   * gone. Otherwise the reason it refused, and the core goes on. `asked`: an admin chose the update.
   */
  async stopForUpdate(asked: boolean): Promise<string | null> {
    const proc = this.#proc;
    if (!proc || this.#stopping || this.#restoring || this.#planned || this.#updateAnswer) return 'The OpenArena core is busy or not running. Try again in a moment.';
    const gone = new Promise<void>((resolve) => proc.onExit(() => resolve()));
    const refusal = await new Promise<string | null>((resolve) => {
      const late = this.timers.setTimeout(() => done('The OpenArena core did not answer, so nothing was updated.'), UPDATE_ANSWER_MS);
      const done = (r: string | null) => {
        this.timers.clearTimeout(late);
        this.#updateAnswer = null;
        if (r !== null && this.#proc === proc) this.#armWatchdog(proc);
        resolve(r);
      };
      this.#updateAnswer = done;
      this.#clearWatchdog();
      proc.onExit(() => done('The OpenArena core stopped, so nothing was updated.'));
      proc.send({ t: 'stop', update: asked ? 'asked' : 'auto' });
    });
    if (refusal !== null) return refusal;
    const force = this.timers.setTimeout(() => proc.kill(), UPDATE_CLOSE_MS);
    await gone;
    this.timers.clearTimeout(force);
    return null;
  }

  /** What an update has to wait for. Null while no core says so. */
  get hold(): UpdateHold | null {
    return this.#proc === null ? null : this.#hold;
  }

  /** True when stopping the core now would lose a Stop All or banner change that is on no disk. */
  get restartLoses(): boolean {
    return this.#proc !== null && this.#restartLoses;
  }

  /** True while the core restores a backup. */
  get restoring(): boolean {
    return this.#restoring;
  }

  /** The names of the matches that run now. */
  get running(): readonly string[] {
    return this.#proc === null ? [] : this.#running;
  }

  get gaveUp(): boolean {
    return this.#gaveUp;
  }
}
