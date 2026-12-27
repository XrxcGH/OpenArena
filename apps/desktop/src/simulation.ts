/**
 * The event simulator in the app: a made-up event on a core of its own, next to the real core. Its core and the
 * simulator itself (scripts/simulator/app.mjs) each run in a process of their own, and both end with the simulation.
 * It never runs while a real event is open. No Electron imports, so it is tested with fake processes.
 */

import type { CoreProcess, Timers } from './supervisor.js';

/** How long both processes have to start. */
export const SIM_START_MS = 60_000;
/** How long each of them has to end. After that it is killed. */
export const SIM_END_MS = 5_000;
const ASK_MS = 5_000;

export const SIM_SPEEDS = [1, 4, 0] as const;

export const SIM_SAYS = {
  running: 'A simulation is already running.',
  eventOpen: 'An event is open or being set up. The simulator does not run next to a real event. Close it first.',
  noAnswer: 'OpenArena could not check whether a real event is open, so the simulation did not start. Try again in a moment.',
  eventOpens: 'OpenArena is opening an event or starting again, so the simulation ended.',
  coreLost: 'The simulation ended because its core stopped.',
  simLost: 'The simulation ended because the simulator stopped.',
  slow: 'The simulation did not start in time.',
  ended: 'The simulation was ended.',
} as const;

/** Why no simulation may run next to the real core, or null. Only the list of events, with none open and none on its way, is safe. */
export async function realEventProblem(origin: string | null, ask: typeof fetch = fetch): Promise<string | null> {
  if (!origin) return SIM_SAYS.noAnswer;
  try {
    const res = await ask(`${origin}/api/desk`, { signal: AbortSignal.timeout(ASK_MS) });
    if (!res.ok) return SIM_SAYS.noAnswer;
    const { library } = (await res.json()) as { library?: { home?: unknown; restartPending?: unknown } };
    return library?.home === true && library.restartPending !== true ? null : SIM_SAYS.eventOpen;
  } catch {
    return SIM_SAYS.noAnswer;
  }
}

/** Only pages of the simulation that has its control page on this port. */
export function simulationUrl(url: string, port: number | null): string | null {
  if (port === null) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && u.port === String(port) && /^(127\.0\.0\.1|[a-z0-9-]+\.localhost)$/.test(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

export interface SimulationDeps {
  /** Start the simulation's core, and the simulator, with exactly these environment values. */
  forkCore(env: Record<string, string>): CoreProcess;
  forkSimulator(env: Record<string, string>): CoreProcess;
  /** This computer's environment. */
  env: Record<string, string | undefined>;
  paths: { profiles: string; coreFile: string; surfacesDir: string; uiDir: string };
  /** Asks the real core (realEventProblem). */
  realProblem(): Promise<string | null>;
  /** Opens the control page. */
  open(port: number): void;
  /** Closes every window of the simulation. `says`: why it ended by itself, once it had started. */
  over(says: string | null): void;
  timers: Pick<Timers, 'setTimeout' | 'clearTimeout'>;
}

type Answer = { ok: boolean; says?: string };

interface Run {
  core: CoreProcess | null;
  simulator: CoreProcess | null;
  port: number | null;
  /** Answers the start, once. */
  answer: (r: Answer) => void;
  late: unknown;
  ending: Promise<void> | null;
}

export class SimulationRunner {
  #run: Run | null = null;

  constructor(private readonly deps: SimulationDeps) {}

  get running(): boolean {
    return this.#run !== null;
  }

  /** The port of the control page, while there is one. */
  get port(): number | null {
    return this.#run?.port ?? null;
  }

  async start(program: string, speed: number): Promise<Answer> {
    if (this.#run) return { ok: false, says: SIM_SAYS.running };
    const { timers, realProblem, forkSimulator, paths } = this.deps;
    let answer: Run['answer'] = () => undefined;
    const answered = new Promise<Answer>((resolve) => (answer = resolve));
    const run: Run = { core: null, simulator: null, port: null, answer, late: null, ending: null };
    this.#run = run;
    const problem = await realProblem();
    if (run.ending) return answered;
    if (problem !== null) {
      this.#run = null;
      return { ok: false, says: problem };
    }
    run.late = timers.setTimeout(() => void this.end(SIM_SAYS.slow), SIM_START_MS);
    const simulator = (run.simulator = forkSimulator(this.#env({})));
    simulator.onMessage((m) => this.#fromSimulator(run, m as { t?: string; env?: Record<string, string>; port?: number; says?: string }));
    simulator.onExit(() => {
      run.simulator = null;
      void this.#end(run, SIM_SAYS.simLost);
    });
    simulator.send({ t: 'start', program, speed, ...paths });
    return answered;
  }

  /** None of this computer's own OpenArena settings reach the simulation, so it cannot find a real event. */
  #env(own: Record<string, string>): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.deps.env)) if (v !== undefined && !/^OPENARENA_/i.test(k)) env[k] = v;
    return { ...env, ...own };
  }

  #fromSimulator(run: Run, m: { t?: string; env?: Record<string, string>; port?: number; says?: string }): void {
    if (run.ending) return;
    if (m?.t === 'made' && m.env && !run.core) {
      const core = (run.core = this.deps.forkCore(this.#env(m.env)));
      let told = false;
      core.onMessage((raw) => {
        const c = raw as { t?: string; port?: number; says?: string };
        // A core that somebody restarts from the simulated desk comes back on the same port.
        if (c?.t === 'ready' && !told) {
          told = true;
          run.simulator?.send({ t: 'core', port: c.port });
        }
        if (c?.t === 'fatal') void this.#end(run, c.says ?? SIM_SAYS.coreLost);
      });
      core.onExit(() => {
        run.core = null;
        void this.#end(run, SIM_SAYS.coreLost);
      });
    }
    if (m?.t === 'ready' && typeof m.port === 'number') {
      this.deps.timers.clearTimeout(run.late);
      run.port = m.port;
      this.deps.open(m.port);
      run.answer({ ok: true });
    }
    if (m?.t === 'fatal') void this.#end(run, m.says ?? SIM_SAYS.simLost);
  }

  /** Ends the simulation: its windows at once, then its core, then its folder. `says`: why, when nobody here asked for it. */
  end(says: string | null = null): Promise<void> {
    return this.#run ? this.#end(this.#run, says) : Promise.resolve();
  }

  #end(run: Run, says: string | null): Promise<void> {
    return (run.ending ??= (async () => {
      // Off the current message, so `ending` is set before anything answers.
      await Promise.resolve();
      const { timers } = this.deps;
      if (run.late !== null) timers.clearTimeout(run.late);
      const started = run.port !== null;
      run.port = null;
      this.deps.over(started ? says : null);
      run.simulator?.send({ t: 'stop' });
      await this.#stop(run.core, { t: 'stop' });
      // The folder goes last: the core had its files open.
      await this.#stop(run.simulator, { t: 'remove' });
      if (this.#run === run) this.#run = null;
      run.answer({ ok: false, says: says ?? SIM_SAYS.ended });
    })());
  }

  #stop(proc: CoreProcess | null, message: unknown): Promise<void> {
    if (!proc) return Promise.resolve();
    return new Promise((resolve) => {
      const force = this.deps.timers.setTimeout(() => {
        proc.kill();
        resolve();
      }, SIM_END_MS);
      proc.onExit(() => {
        this.deps.timers.clearTimeout(force);
        resolve();
      });
      proc.send(message);
    });
  }

  /** Windows does not wait, or the app is gone in a moment: both processes end now, and the folder stays. */
  kill(): void {
    this.#run?.core?.kill();
    this.#run?.simulator?.kill();
  }
}
