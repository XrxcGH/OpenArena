// The simulator inside the desktop app: a process of its own that the app
// starts next to the simulation's core (apps/desktop/src/simulation.ts).
//
// From the app: {t:'start', program, speed, profiles, coreFile, surfacesDir, uiDir}, {t:'core', port} once the core
// answers, {t:'stop'} when the simulation ends, and {t:'remove'} once the core is gone.
// To the app: {t:'made', env} with the values its core needs, {t:'ready', port} of the control page, {t:'fatal', says}.

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { removeFolder, removeOldFolders, usedBy } from './guard.mjs';
import { USUAL } from './programs.mjs';
import { coreEnv, newEvent, openSimulation } from './run.mjs';

/** A port nothing on this computer uses. The core keeps it when somebody restarts it from the simulated desk. */
const freePort = () =>
  new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

/** @param {{ send: (message: object) => void, quit: () => void }} app */
export function drive({ send, quit }) {
  let start;
  let event;
  let control = null;
  const on = {
    async start(m) {
      if (!Object.hasOwn(USUAL, m.program)) throw new Error('The simulator does not know that program.');
      start = m;
      // The app is the parent. Its core ends with it.
      event = newEvent(undefined, [usedBy([process.pid, process.ppid])]);
      send({ t: 'made', env: coreEnv({ folder: event.folder, program: m.program, port: await freePort(), surfacesDir: m.surfacesDir, uiDir: m.uiDir }) });
      removeOldFolders();
    },
    async core({ port }) {
      const usual = USUAL[start.program];
      const profile = JSON.parse(readFileSync(join(start.profiles, `${start.program}.json`), 'utf8'));
      const opened = await openSimulation({ ...event, profile, coreFile: start.coreFile, surfacesDir: start.surfacesDir, corePort: port, controlPort: 0, seed: randomBytes(3).toString('hex'), teamCount: usual.teams, matchesPerTeam: usual.matches, speed: start.speed });
      control = opened.control;
      send({ t: 'ready', port: control.address().port });
      // A step that fails says so on the control page, and waits there for a person.
      await opened.sim.play();
    },
    stop() {
      control?.close();
      control?.closeAllConnections();
    },
    remove() {
      if (event) removeFolder(event.folder);
      quit();
    },
  };
  return async (m) => {
    try {
      await on[m.t]?.(m);
    } catch (err) {
      send({ t: 'fatal', says: `The simulation stopped: ${err.message}` });
    }
  };
}

const { parentPort } = process;
if (parentPort) {
  const take = drive({ send: (m) => parentPort.postMessage(m), quit: () => process.exit(0) });
  parentPort.on('message', (e) => void take(e.data));
  // The day goes on by itself: one late answer of the core must not end it.
  process.on('unhandledRejection', (err) => console.error(`The simulator caught an error and kept running: ${err?.message ?? err}`));
}
