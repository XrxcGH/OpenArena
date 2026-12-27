#!/usr/bin/env node
// npm run simulate: plays a whole made-up event on a core of its own, so every
// screen can be seen in use. See --help for the choices.

import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { USUAL } from './programs.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HELP = `npm run simulate -- [choices]

  --program frc|ftc     The program. FRC when left out.
  --speed 1|4|skip      1: real time. 4: the waiting is 4 times as short. skip: no waiting.
                        At 1 and 4 a match takes its real time, since the core has one clock.
                        With skip the desk ends each match after about 5 seconds.
  --seed <text>         The same seed plays the same scores.
  --teams <number>      How many teams. 24 for FRC, 16 for FTC.
  --matches <number>    Qualification matches for each team. 6 for FRC, 5 for FTC.
  --from <part>         Goes straight to a part of the day: checkin, morning, lunch, afternoon,
                        selection, playoffs, awards.
  --port <number>       The core's port, 8890. The control page has the next one.
  --folder <path>       A new folder for the test event. Left out: one in the temporary folder.
  --exit                Ends when the day is over, or when a step fails twice. The exit code says if there were errors.
  --no-build            Uses OpenArena as it was built last.`;

const { values: opt } = parseArgs({
  options: {
    program: { type: 'string', default: 'frc' },
    speed: { type: 'string', default: '1' },
    seed: { type: 'string', default: 'openarena' },
    teams: { type: 'string' },
    matches: { type: 'string' },
    from: { type: 'string' },
    port: { type: 'string', default: '8890' },
    folder: { type: 'string' },
    exit: { type: 'boolean', default: false },
    'no-build': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

function stopWith(text) {
  console.error(text);
  process.exit(1);
}
function whole(name, text, min, max) {
  const n = Number(text);
  if (!Number.isInteger(n) || n < min || n > max) stopWith(`--${name} is a whole number from ${min} to ${max}.`);
  return n;
}

if (opt.help) {
  console.log(HELP);
  process.exit(0);
}
const usual = USUAL[opt.program] ?? stopWith('--program is frc or ftc.');
const speed = { 1: 1, 4: 4, skip: 0 }[opt.speed] ?? stopWith('--speed is 1, 4 or skip.');
const teamCount = whole('teams', opt.teams ?? usual.teams, 8, 64);
const matchesPerTeam = whole('matches', opt.matches ?? usual.matches, 1, 12);
const port = whole('port', opt.port, 1024, 65534);

if (!opt['no-build']) {
  const windows = process.platform === 'win32';
  const r = spawnSync(windows ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: root, stdio: 'inherit', shell: windows });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

// These read the built packages, so they come after the build.
const { MARK, openEventProblem, realPorts } = await import('./guard.mjs');
const { PARTS } = await import('./steps.mjs');
const { coreEnv, newEvent, openSimulation } = await import('./run.mjs');

if (opt.from && !PARTS.slice(1).some((p) => p.id === opt.from)) stopWith(`--from is one of ${PARTS.slice(1).map((p) => p.id).join(', ')}.`);

const problem = await openEventProblem(realPorts());
if (problem) stopWith(problem);
let folder;
let code;
try {
  ({ folder, code } = newEvent(opt.folder));
} catch (err) {
  stopWith(err.message);
}

const surfacesDir = join(root, 'surfaces');
const coreFile = join(root, 'apps', 'core', 'dist', 'core.cjs');
// None of this computer's OpenArena settings reach the simulation, so it cannot find a real event.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('OPENARENA_')));
const core = spawn(process.execPath, [coreFile], {
  cwd: folder,
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  env: { ...env, ...coreEnv({ folder, program: opt.program, port, surfacesDir, uiDir: join(root, 'apps', 'ui', 'dist') }) },
});
const coreLog = createWriteStream(join(folder, 'core.log'));
core.stdout.pipe(coreLog, { end: false });
core.stderr.pipe(coreLog, { end: false });

let ending = false;
async function end(status) {
  if (ending) return;
  ending = true;
  control?.close();
  control?.closeAllConnections();
  if (core.exitCode === null && core.connected) {
    const gone = new Promise((done) => core.once('exit', done));
    core.send({ t: 'stop' });
    const late = setTimeout(() => core.kill(), 15_000);
    await gone;
    clearTimeout(late);
  }
  process.exit(status);
}
let control = null;
core.on('exit', (status) => {
  if (ending) return;
  console.error(`The core of the simulation ended (${status}). Its own words are in ${join(folder, 'core.log')}.`);
  void end(1);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void end(0));

await new Promise((ready) =>
  core.on('message', (m) => {
    if (m?.t === 'ready') ready();
    if (m?.t === 'fatal') console.error(m.says);
  }),
);

let sim;
try {
  ({ sim, control } = await openSimulation({
    folder,
    code,
    profile: JSON.parse(readFileSync(join(root, 'packages', 'schemas', 'data', 'profiles', `${opt.program}.json`), 'utf8')),
    coreFile,
    surfacesDir,
    corePort: port,
    controlPort: port + 1,
    seed: opt.seed,
    teamCount,
    matchesPerTeam,
    speed,
    // Nobody is there to help a step along, so a failed one ends the run.
    onFail: opt.exit,
    onLine: (l) => console.log(`${new Date(l.at).toTimeString().slice(0, 8)}  ${l.who}: ${l.text}`),
  }));
} catch (err) {
  console.error(err.code ? `The control page could not open on port ${port + 1} (${err.code}). Choose another --port.` : err.message);
  await end(1);
}
if (opt.from) sim.pace.jump(opt.from);

console.log(`
${MARK}. A made-up test event. Nothing in it is real.
  Control page  http://127.0.0.1:${port + 1}/
  Wall          http://127.0.0.1:${port + 1}/wall
  Folder        ${folder}
Ctrl+C ends it.
`);

try {
  await sim.play();
} catch (err) {
  // play() has said it already when a step failed.
  if (!sim.errors.some((e) => e.text.endsWith(err.message))) sim.fail(err.message);
}
const missing = sim.view().steps.filter((s) => s.status === 'missing').map((s) => s.title);
const todo = sim.view().steps.filter((s) => s.status === 'todo').map((s) => s.title);
if (missing.length) console.log(`Not in this core yet: ${missing.join('; ')}.`);
if (todo.length) console.log(`In this core, but the simulator does not play it yet: ${todo.join('; ')}.`);
if (opt.exit) await end(sim.errors.length > 0 ? 1 : 0);
console.log('The screens stay open. Ctrl+C ends it.');
