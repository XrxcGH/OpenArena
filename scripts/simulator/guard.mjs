// Keeps the simulator away from real events. It runs its own core in a folder
// of its own, and it does not start while another event is open here.

import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DEFAULT_PORT } from '@openarena/domain';

/** Every simulated event's name starts with this word. */
export const MARK = 'SIMULATION';
const NOTE = 'SIMULATION.txt';
const TEMP_NAME = 'openarena-simulation-';

/** The ports a real OpenArena on this computer may use: the usual one, and the one its window saved. */
export function realPorts(env = process.env) {
  const ports = new Set([DEFAULT_PORT]);
  if (/^\d+$/.test(env.OPENARENA_PORT ?? '')) ports.add(Number(env.OPENARENA_PORT));
  const folders = [env.OPENARENA_SETTINGS_DIR, ...(env.APPDATA ? ['OpenArena', '@openarena/desktop'].map((n) => join(env.APPDATA, n, 'machine')) : [])];
  for (const dir of folders) {
    try {
      const { port } = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
      if (Number.isInteger(port)) ports.add(port);
    } catch {
      // No settings there.
    }
  }
  return [...ports];
}

/** Why the simulator may not start next to what answers on these ports, or null. */
export async function openEventProblem(ports, waitMs = 10_000) {
  for (const port of ports) {
    const read = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(waitMs) })).json();
    let state;
    let desk;
    try {
      if (!('stream' in (await read('/api/health')))) continue;
    } catch (err) {
      // A busy computer may keep a real event from answering.
      if (err.name === 'TimeoutError') return `Something on port ${port} does not answer. It may be OpenArena with an event open, busy at the moment. Close it, or try again.`;
      continue; // Nothing there, or another program.
    }
    try {
      state = await read('/api/public-state');
      desk = await read('/api/desk');
    } catch {
      return `OpenArena runs on port ${port}, and it did not say which event is open. Close it first.`;
    }
    // The core says that it is a simulation. A name proves nothing.
    if (state.simulation === true) continue;
    if (state.event) return `An event is open in OpenArena on this computer (port ${port}): ${state.event.name}. Close it first. The simulator does not run next to a real event.`;
    // The screens get no event while it is still being set up.
    if (!state.event && desk.library?.home === false && (desk.library.enabled || desk.event)) return `An event is being set up in OpenArena on this computer (port ${port}). Close it first. The simulator does not run next to a real event.`;
  }
  return null;
}

/** Makes the folder of a simulated event. A folder that has anything in it is refused, so no event is ever written over. */
export function makeFolder(wanted) {
  const dir = wanted ? resolve(wanted) : mkdtempSync(join(tmpdir(), TEMP_NAME));
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`The folder ${dir} is not empty. Give the simulator a new folder.`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function writeNote(dir, lines) {
  writeFileSync(join(dir, NOTE), [`${MARK}. This folder holds a made-up test event. Nothing in it is real. It may be deleted.`, ...lines, ''].join('\n'));
}

/**
 * Deletes the folder of a simulation that is over. Only one that makeFolder made: a real folder with our name, right in
 * the temporary folder, with the note in it. Anything else stays, and so does one that cannot be deleted. True when it is gone.
 */
export function removeFolder(dir) {
  try {
    if (noteOf(dir) === null) return false;
    const gone = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    // The note goes last, so what one try leaves is still known by the next.
    for (const name of readdirSync(dir)) if (name !== NOTE) gone(join(dir, name));
    gone(dir);
    return true;
  } catch {
    return false;
  }
}

/** The note of a folder that makeFolder made, or null for any other folder. */
function noteOf(dir) {
  if (!basename(dir).startsWith(TEMP_NAME) || !lstatSync(dir).isDirectory()) return null;
  if (realpathSync(dirname(dir)) !== realpathSync(tmpdir())) return null;
  const note = readFileSync(join(dir, NOTE), 'utf8');
  return note.startsWith(`${MARK}.`) ? note : null;
}

/** The line of the note with the processes that use the folder. The app writes it. A folder of the command has none, and stays. */
const USED_BY = 'Used by processes: ';
export const usedBy = (pids) => `${USED_BY}${pids.join(', ')}`;

/** False only when the system says that there is no such process. What is no process id counts as one that runs. */
function mayRun(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== 'ESRCH';
  }
}

/**
 * Deletes what earlier simulations of the app left when Windows signed out or the app crashed. Only a folder that
 * removeFolder may delete, whose note names its processes, with none of them running. One in doubt stays.
 */
export function removeOldFolders() {
  let names = [];
  try {
    names = readdirSync(tmpdir()).filter((n) => n.startsWith(TEMP_NAME));
  } catch {
    // Tried again at the next start.
  }
  for (const name of names) {
    const dir = join(tmpdir(), name);
    try {
      const pids = (noteOf(dir)?.split('\n').find((l) => l.startsWith(USED_BY)) ?? '').slice(USED_BY.length).split(', ').map(Number);
      if (!pids.every((pid) => !mayRun(pid))) continue;
      // Windows renames no folder with a file open in it, and only one of two starts gets it.
      const mine = `${dir}-old`;
      renameSync(dir, mine);
      removeFolder(mine);
    } catch {
      // Not ours, or still in use.
    }
  }
}
