/** The simulator in the app, with fake processes: when it may start, what it is given, and that it ends. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SIM_END_MS, SIM_SAYS, SIM_START_MS, SimulationRunner, realEventProblem, simulationUrl } from '../src/simulation.js';
import type { CoreProcess } from '../src/supervisor.js';

class Proc implements CoreProcess {
  sent: Array<{ t: string }> = [];
  killed = false;
  /** It ends when it is asked to. */
  obeys = true;
  #message: Array<(m: unknown) => void> = [];
  #exit: Array<(c: number | null) => void> = [];
  constructor(readonly env: Record<string, string>) {}
  onMessage = (l: (m: unknown) => void) => void this.#message.push(l);
  onExit = (l: (c: number | null) => void) => void this.#exit.push(l);
  send = (m: unknown) => {
    this.sent.push(m as { t: string });
    const last = this.sent.at(-1)!.t;
    if (this.obeys && last === this.lastWord) this.exit();
  };
  lastWord = 'stop';
  kill = () => {
    this.killed = true;
    this.exit();
  };
  say = (m: unknown) => this.#message.forEach((l) => l(m));
  exit = () => this.#exit.splice(0).forEach((l) => l(0));
}

let order: string[];
let core: Proc | null;
let sim: Proc | null;
let problem: string | null;
let over: Array<string | null>;
let opened: number[];
let runner: SimulationRunner;
const MADE = { t: 'made', env: { OPENARENA_DATA_DIR: 'T:/sim/event', OPENARENA_LAN: '0' } };
const turn = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  [order, core, sim, problem, over, opened] = [[], null, null, null, [], []];
  runner = new SimulationRunner({
    forkCore: (env) => {
      core = new Proc(env);
      core.onExit(() => order.push('core gone'));
      return core;
    },
    forkSimulator: (env) => {
      sim = new Proc(env);
      sim.lastWord = 'remove';
      const { send } = sim;
      sim.send = (m) => (order.push((m as { t: string }).t), send(m));
      return sim;
    },
    env: { PATH: 'x', OPENARENA_EVENTS_DIR: 'C:/real', openarena_settings_dir: 'C:/real', OPENARENA_PORT: '8720' },
    paths: { profiles: 'p', coreFile: 'c', surfacesDir: 's', uiDir: 'u' },
    realProblem: async () => problem,
    open: (port) => void opened.push(port),
    over: (says) => void over.push(says),
    timers: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) },
  });
});
afterEach(() => void vi.useRealTimers());

/** A simulation with its control page open. */
async function running() {
  const answer = runner.start('any', 4);
  await turn();
  sim!.say(MADE);
  core!.say({ t: 'ready', port: 5001 });
  sim!.say({ t: 'ready', port: 5002 });
  expect(await answer).toEqual({ ok: true });
}

describe('the check of the real core', () => {
  const asked = (body: unknown, status = 200) => realEventProblem('http://x', (async () => new Response(JSON.stringify(body), { status })) as typeof fetch);

  it('lets a simulation start only next to the list of events', async () => {
    expect(await asked({ library: { home: true, restartPending: false } })).toBeNull();
    expect(await asked({ library: { home: false } })).toBe(SIM_SAYS.eventOpen);
    // An event was chosen, and the core restarts to open it.
    expect(await asked({ library: { home: true, restartPending: true } })).toBe(SIM_SAYS.eventOpen);
    // A core pinned to one event has no list.
    expect(await asked({})).toBe(SIM_SAYS.eventOpen);
  });

  it('takes no answer for a no', async () => {
    expect(await realEventProblem(null)).toBe(SIM_SAYS.noAnswer);
    expect(await asked({ library: { home: true } }, 500)).toBe(SIM_SAYS.noAnswer);
    expect(await realEventProblem('http://x', (async () => Promise.reject(new Error('down'))) as typeof fetch)).toBe(SIM_SAYS.noAnswer);
  });
});

describe('a simulation', () => {
  it('starts nothing when the real core says no, and can be asked again', async () => {
    problem = SIM_SAYS.eventOpen;
    expect(await runner.start('any', 1)).toEqual({ ok: false, says: SIM_SAYS.eventOpen });
    expect([sim, core, runner.running]).toEqual([null, null, false]);
    problem = null;
    await running();
  });

  it('gives neither process an OpenArena value of this computer', async () => {
    await running();
    expect(sim!.env).toEqual({ PATH: 'x' });
    expect(core!.env).toEqual({ PATH: 'x', ...MADE.env });
    expect(sim!.sent).toEqual([{ t: 'start', program: 'any', speed: 4, profiles: 'p', coreFile: 'c', surfacesDir: 's', uiDir: 'u' }, { t: 'core', port: 5001 }]);
    expect(opened).toEqual([5002]);
  });

  it('runs once', async () => {
    await running();
    expect(await runner.start('any', 1)).toEqual({ ok: false, says: SIM_SAYS.running });
  });

  it('ends its windows first, then its core, then its folder', async () => {
    await running();
    order = [];
    await runner.end();
    expect(over).toEqual([null]);
    expect(order).toEqual(['stop', 'core gone', 'remove']);
    expect([runner.running, runner.port]).toEqual([false, null]);
  });

  it('kills what does not end by itself', async () => {
    await running();
    core!.obeys = false;
    sim!.obeys = false;
    const end = runner.end();
    await vi.advanceTimersByTimeAsync(2 * SIM_END_MS + 10);
    await end;
    expect([core!.killed, sim!.killed, runner.running]).toEqual([true, true, false]);
  });

  it('ends while it starts, also during the check of the real core', async () => {
    const first = runner.start('any', 1);
    await runner.end(SIM_SAYS.eventOpens);
    expect(await first).toEqual({ ok: false, says: SIM_SAYS.eventOpens });
    expect(sim).toBeNull();
    const second = runner.start('any', 1);
    await turn();
    sim!.say(MADE);
    await runner.end(SIM_SAYS.eventOpens);
    expect(await second).toEqual({ ok: false, says: SIM_SAYS.eventOpens });
    expect(core!.sent).toEqual([{ t: 'stop' }]);
    // Said in the dialog that waits, not a second time.
    expect(over).toEqual([null, null]);
  });

  it('starts no core for a simulation that is over', async () => {
    const answer = runner.start('any', 1);
    await turn();
    sim!.obeys = false;
    const end = runner.end();
    await turn();
    sim!.say(MADE);
    expect(core).toBeNull();
    await vi.advanceTimersByTimeAsync(SIM_END_MS);
    await Promise.all([end, answer]);
  });

  it('ends when one of its processes does, and says so', async () => {
    await running();
    core!.exit();
    await turn();
    expect([over, runner.running]).toEqual([[SIM_SAYS.coreLost], false]);
    await running();
    sim!.exit();
    await turn();
    expect([over[1], core!.sent, runner.running]).toEqual([SIM_SAYS.simLost, [{ t: 'stop' }], false]);
  });

  it('gives up a start that takes too long', async () => {
    const answer = runner.start('any', 1);
    await vi.advanceTimersByTimeAsync(SIM_START_MS);
    expect(await answer).toEqual({ ok: false, says: SIM_SAYS.slow });
    expect(runner.running).toBe(false);
  });

  it('lets both processes go at once when Windows does not wait', async () => {
    await running();
    runner.kill();
    expect([core!.killed, sim!.killed]).toEqual([true, true]);
  });
});

it('knows only the pages of its own port', () => {
  expect(simulationUrl('http://127.0.0.1:5002/wall', 5002)).toBe('http://127.0.0.1:5002/wall');
  expect(simulationUrl('http://score-red.localhost:5002/s/score/?station=RED', 5002)).toContain('score-red.localhost');
  for (const url of ['http://127.0.0.1:8720/app/', 'https://127.0.0.1:5002/', 'http://evil.example:5002/', 'http://127.0.0.1.evil.example:5002/', 'file:///C:/x', 'nothing']) expect(simulationUrl(url, 5002), url).toBeNull();
  expect(simulationUrl('http://127.0.0.1:5002/', null)).toBeNull();
});
