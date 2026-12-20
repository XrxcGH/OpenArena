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

export type SupervisorEvent =
  | { t: 'ready'; port: number; url: string; restarts: number }
  | { t: 'restarting'; reason: string; restarts: number }
  | { t: 'gaveUp'; reason: string }
  | { t: 'fatal'; says: string }
  | { t: 'stopped' };

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class CoreSupervisor {
  #proc: CoreProcess | null = null;
  #stopping = false;
  #gaveUp = false;
  #watchdog: unknown = null;
  #budget: RestartBudget;
  #restarts = 0;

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
    const proc = this.launch();
    this.#proc = proc;
    let exited = false;
    let fatal = false;
    this.#armWatchdog(proc);
    proc.onMessage((raw) => {
      const msg = raw as { t?: string; port?: number; url?: string; says?: string };
      if (msg?.t === 'heartbeat' || msg?.t === 'ready') this.#armWatchdog(proc);
      if (msg?.t === 'ready' && typeof msg.port === 'number') this.emit({ t: 'ready', port: msg.port, url: msg.url ?? '', restarts: this.#restarts });
      if (msg?.t === 'fatal') {
        // A start failure with a reason (port in use, folder not writable) is not fixed by restarting.
        fatal = true;
        this.emit({ t: 'fatal', says: msg.says ?? 'The Fieldside core could not start.' });
      }
    });
    proc.onExit((code) => {
      if (exited) return;
      exited = true;
      this.#clearWatchdog();
      if (this.#proc === proc) this.#proc = null;
      if (this.#stopping) return this.emit({ t: 'stopped' });
      if (fatal) return;
      this.#restart(`The core stopped with code ${code ?? 'none'}.`);
    });
  }

  #restart(reason: string): void {
    if (this.#gaveUp || this.#stopping) return;
    if (!this.#budget.take()) {
      this.#gaveUp = true;
      this.emit({ t: 'gaveUp', reason });
      return;
    }
    this.#restarts += 1;
    this.emit({ t: 'restarting', reason, restarts: this.#restarts });
    this.timers.setTimeout(() => {
      if (!this.#stopping) this.#spawn();
    }, RESTART_DELAY_MS);
  }

  #armWatchdog(proc: CoreProcess): void {
    this.#clearWatchdog();
    this.#watchdog = this.timers.setTimeout(() => {
      if (this.#proc !== proc) return;
      // No heartbeat: the core is stuck. Kill it; the exit handler restarts it.
      proc.kill();
    }, this.heartbeatTimeoutMs);
  }

  #clearWatchdog(): void {
    if (this.#watchdog !== null) this.timers.clearTimeout(this.#watchdog);
    this.#watchdog = null;
  }

  /** Asks the core to close its log cleanly; kills it if it has not exited after `graceMs`. */
  stop(graceMs = 5000): Promise<void> {
    this.#stopping = true;
    this.#clearWatchdog();
    const proc = this.#proc;
    if (!proc) return Promise.resolve();
    return new Promise((resolve) => {
      const force = this.timers.setTimeout(() => {
        proc.kill();
        resolve();
      }, graceMs);
      proc.onExit(() => {
        this.timers.clearTimeout(force);
        resolve();
      });
      proc.send({ t: 'stop' });
    });
  }

  get gaveUp(): boolean {
    return this.#gaveUp;
  }
}
