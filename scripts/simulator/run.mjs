// One simulation once its core answers: the crew, the control page, and the
// buttons on it. Used by `npm run simulate` and by the desktop app (app.mjs).

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeFolder, writeNote } from './guard.mjs';
import { routesIn } from './routes.mjs';
import { screensOf } from './screens.mjs';
import { createControl } from './server.mjs';
import { Simulation, eventKeyOf } from './sim.mjs';

/** With no waiting, a result kept up for its usual 30 seconds would hide what comes next. */
const SHORT_HOLD_S = 2;

/** Makes the folder of a new simulation, with a code of its own for this test event only. It is in the folder's note, not on the pages. */
export function newEvent(wanted, lines = []) {
  const folder = makeFolder(wanted);
  const code = `sim-${randomBytes(6).toString('hex')}`;
  writeNote(folder, [`Admin code of this test event: ${code}`, ...lines]);
  return { folder, code };
}

/** Every OPENARENA_ value the simulation's core gets. None of this computer's own may reach it, so it cannot find a real event. */
export const coreEnv = ({ folder, program, port, surfacesDir, uiDir }) => ({
  OPENARENA_DATA_DIR: join(folder, 'event'),
  OPENARENA_SETTINGS_DIR: join(folder, 'machine'),
  OPENARENA_EVENT_KEY: eventKeyOf(program),
  OPENARENA_PROGRAM: program,
  OPENARENA_PORT: String(port),
  // The core marks every page, and refuses all that leads out of this folder (apps/core/src/simulation.ts).
  OPENARENA_SIMULATION: '1',
  OPENARENA_LAN: '0',
  OPENARENA_SURFACES_DIR: surfacesDir,
  OPENARENA_UI_DIR: uiDir,
});

/** Opens the control page on `controlPort` (0: any free one). The caller plays the day with `sim.play()`. */
export async function openSimulation({ folder, code, profile, coreFile, surfacesDir, corePort, controlPort, seed, teamCount, matchesPerTeam, speed, onFail, onLine }) {
  const sim = new Simulation({ base: `http://127.0.0.1:${corePort}`, code, profile, routes: routesIn(readFileSync(coreFile, 'utf8')), seed, teamCount, matchesPerTeam, speed, onFail, onLine });
  const actions = {
    speed: (v) => void sim.pace.setSpeed(v),
    pause: () => void sim.pace.setPaused(true),
    go: () => void sim.pace.setPaused(false),
    next: () => void sim.pace.next(),
    jump: (v) => sim.jump(v),
    stop: async () => {
      const r = await sim.stopAll();
      return r.ok ? null : r.says;
    },
  };
  const control = createControl({
    corePort,
    brandDir: join(surfacesDir, 'shared', 'brand'),
    devices: () => ({ screens: sim.viewer, desk: sim.desk, ref: sim.ref, ...Object.fromEntries(Object.entries(sim.tablets).map(([id, d]) => [`score-${id.toLowerCase()}`, d])), ...Object.fromEntries(Object.entries(sim.referees).map(([id, d]) => [`ref-${id.toLowerCase()}`, d])) }),
    view: () => ({
      ...sim.view(),
      folder,
      screens: screensOf({ surfacesDir, stations: sim.crew?.scorers ?? [], referees: Object.entries(sim.referees).map(([refereeId, d]) => ({ refereeId, label: d.name })), hold: speed === 0 ? SHORT_HOLD_S : null }).map((s) => ({ ...s, url: `http://${s.device}.localhost:${control.address().port}${s.path}` })),
    }),
    act: async (action, value) => (Object.hasOwn(actions, action) ? ((await actions[action](value)) ?? null) : 'The simulator does not know that.'),
  });
  await new Promise((open, fail) => {
    control.once('error', fail);
    control.listen(controlPort, '127.0.0.1', open);
  });
  return { sim, control };
}
