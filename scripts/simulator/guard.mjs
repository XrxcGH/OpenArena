// Keeps the simulator away from real events. It runs its own core in a folder
// of its own, and it does not start while another event is open here.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEFAULT_PORT } from '@openarena/domain';

/** Every simulated event's name starts with this word. */
export const MARK = 'SIMULATION';
const NOTE = 'SIMULATION.txt';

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
    if (state.event && !String(state.event.name).startsWith(MARK)) return `An event is open in OpenArena on this computer (port ${port}): ${state.event.name}. Close it first. The simulator does not run next to a real event.`;
    // The screens get no event while it is still being set up.
    if (!state.event && desk.library?.home === false && (desk.library.enabled || desk.event)) return `An event is being set up in OpenArena on this computer (port ${port}). Close it first. The simulator does not run next to a real event.`;
  }
  return null;
}

/** Makes the folder of a simulated event. A folder that has anything in it is refused, so no event is ever written over. */
export function makeFolder(wanted) {
  const dir = wanted ? resolve(wanted) : mkdtempSync(join(tmpdir(), 'openarena-simulation-'));
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`The folder ${dir} is not empty. Give the simulator a new folder.`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function writeNote(dir, lines) {
  writeFileSync(join(dir, NOTE), [`${MARK}. This folder holds a made-up test event. Nothing in it is real. It may be deleted.`, ...lines, ''].join('\n'));
}
