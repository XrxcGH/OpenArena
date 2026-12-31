// The event simulator: its clock, its scores, that it stays away from real
// events, the doors to the core, and one small event from start to end.

import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { allPaths, bracketView, defaultStations, entryProblems } from '@openarena/domain';
import { startCore } from '../../apps/core/src/core.ts';
import { ROUTES } from '../../apps/core/src/routes.ts';
import { drive } from '../simulator/app.mjs';
import { MARK, makeFolder, openEventProblem, removeFolder, removeOldFolders, usedBy, writeNote } from '../simulator/guard.mjs';
import { INCIDENTS } from '../simulator/incidents.mjs';
import { Pace } from '../simulator/pace.mjs';
import { USUAL } from '../simulator/programs.mjs';
import { has, routesIn } from '../simulator/routes.mjs';
import { planMatch, stationValues, strengths } from '../simulator/scores.mjs';
import { createControl } from '../simulator/server.mjs';
import { Simulation, eventKeyOf, eventZone } from '../simulator/sim.mjs';
import { STEPS } from '../simulator/steps.mjs';

const data = (path) => JSON.parse(readFileSync(new URL(`../../packages/schemas/data/${path}.json`, import.meta.url), 'utf8'));
const cleanup = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'openarena-sim-test-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const listen = async (server) => {
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  cleanup.push(() => new Promise((done) => (server.closeAllConnections(), server.close(done))));
  return server.address().port;
};
/** A request with any Host and Origin, which fetch does not allow. */
const ask = (port, path, { headers = {}, method = 'GET', body } = {}) =>
  new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', fail);
    req.end(body);
  });

/** A folder that a simulation left behind, with these lines in its note. */
const left = (lines) => {
  const dir = makeFolder();
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'event'));
  writeFileSync(join(dir, 'event', 'log'), 'x');
  writeNote(dir, lines);
  return dir;
};
/** The id of a process that is gone. */
const ended = () => spawnSync(process.execPath, ['-e', '']).pid;

describe('the pace', () => {
  it('waits a quarter of the time at 4x, and lets a match run in real time', () => {
    let t = 0;
    const pace = new Pace({ speed: 4, now: () => t });
    t = 1000;
    expect(pace.now()).toBe(4000);
    pace.setMatch(true);
    t = 2000;
    expect(pace.now()).toBe(5000);
  });

  it('holds while paused, and Next step ends only the wait of this moment', async () => {
    const pace = new Pace({ speed: 0 });
    pace.setPaused(true);
    let ended = 0;
    const waits = (async () => {
      await pace.wait({ seconds: 60, label: 'a' });
      ended = 1;
      await pace.wait({ seconds: 60, label: 'b' });
      ended = 2;
    })();
    await new Promise((r) => setTimeout(r, 150));
    expect(ended).toBe(0);
    pace.next();
    await new Promise((r) => setTimeout(r, 150));
    expect(ended).toBe(1);
    pace.setPaused(false);
    await waits;
    expect(ended).toBe(2);
  });
});

describe('the time zone of the event', () => {
  it('is the one here early in the day, and else one where it is morning, so the whole day fits', () => {
    expect(eventZone(Date.parse('2027-02-06T16:30:00Z'), 'America/Los_Angeles')).toBe('America/Los_Angeles');
    for (let h = 0; h < 24; h += 1) {
      const at = Date.parse('2027-02-06T00:30:00Z') + h * 3_600_000;
      const time = new Intl.DateTimeFormat('en-GB', { timeZone: eventZone(at, 'UTC'), hour: '2-digit', minute: '2-digit' }).format(at);
      expect(time >= '05:00' && time < '09:00', `${h}: ${time}`).toBe(true);
    }
  });
});

describe('the scores', () => {
  it.each(['frc-2026-rebuilt', 'ftc-2026-27-biobuzz', 'demo-fictional-ftc'])('%s: every entry is one the core takes, counts only go up, and a seed repeats itself', (packId) => {
    const pack = data(`packs/${packId}`);
    const sides = ['red', 'blue'].map((id, s) => ({ id, teams: Array.from({ length: pack.alliances.size }, (_, i) => String(100 + s * 10 + i)) }));
    const strength = strengths(sides.flatMap((s) => s.teams), 'x');
    for (let n = 0; n < 25; n += 1) {
      const plan = planMatch(pack, sides, strength, `x:${n}`);
      expect(planMatch(pack, sides, strength, `x:${n}`)).toEqual(plan);
      for (const st of defaultStations(pack, ['red', 'blue'])) {
        let before = {};
        for (const sec of [0, 21, 60, 120, plan.length]) {
          const values = stationValues(pack, st, sides, plan, sec);
          expect(entryProblems(pack, st, sides, values)).toEqual([]);
          for (const [k, v] of Object.entries(values)) if (typeof v === 'number') expect(v).toBeGreaterThanOrEqual(before[k] ?? 0);
          before = values;
        }
      }
      const paths = allPaths(pack, sides);
      for (const f of plan.fouls) expect(paths.get(f.path).field.entry).toBe('headReferee');
    }
  });
});

describe('staying away from real events', () => {
  it('refuses a folder with anything in it', () => {
    const dir = folder();
    expect(makeFolder(dir)).toBe(dir);
    writeFileSync(join(dir, 'event.json'), '{}');
    expect(() => makeFolder(dir)).toThrow(/not empty/);
  });

  it('deletes only a folder it made itself, in the temporary folder, with its note', () => {
    const made = () => {
      const dir = makeFolder();
      cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
      writeNote(dir, []);
      return dir;
    };
    const own = made();
    mkdirSync(join(own, 'event'));
    writeFileSync(join(own, 'event', 'log'), 'x');
    expect(removeFolder(own)).toBe(true);
    expect(existsSync(own)).toBe(false);
    expect(removeFolder(own)).toBe(false);

    const noNote = makeFolder();
    cleanup.push(() => rmSync(noNote, { recursive: true, force: true }));
    const otherNote = made();
    writeFileSync(join(otherNote, 'SIMULATION.txt'), 'A real event.');
    const elsewhere = join(folder(), basename(made()));
    mkdirSync(elsewhere);
    writeNote(elsewhere, []);
    const otherName = folder();
    writeNote(otherName, []);
    for (const dir of [noNote, otherNote, elsewhere, otherName]) {
      expect(removeFolder(dir), dir).toBe(false);
      expect(existsSync(dir), dir).toBe(true);
    }
  });

  it('deletes what an earlier simulation left, and leaves every folder in doubt', () => {
    const gone = left(['Admin code of this test event: x', usedBy([ended(), ended()])]);
    const stays = {
      'a process still runs': left([usedBy([ended(), process.pid])]),
      'no process named, as the command leaves it': left([]),
      'not a number': left([usedBy(['x'])]),
      'an empty list': left([usedBy([])]),
      'process 0': left([usedBy([0])]),
      'another note': left([usedBy([ended()])]),
      'no note': left([usedBy([ended()])]),
    };
    writeFileSync(join(stays['another note'], 'SIMULATION.txt'), `A real event.\n${usedBy([ended()])}\n`);
    rmSync(join(stays['no note'], 'SIMULATION.txt'));
    const otherName = folder();
    writeNote(otherName, [usedBy([ended()])]);
    stays['another name'] = otherName;
    removeOldFolders();
    expect(existsSync(gone)).toBe(false);
    expect(readdirSync(tmpdir()).filter((n) => n.startsWith(basename(gone)))).toEqual([]);
    for (const [why, dir] of Object.entries(stays)) expect(existsSync(join(dir, why === 'another name' ? 'SIMULATION.txt' : 'event')), why).toBe(true);
  });

  // Windows only: elsewhere an open file does not hold its folder.
  it.runIf(process.platform === 'win32')('leaves a folder whole while a file in it is open, and does not fail', () => {
    const dir = left([usedBy([ended()])]);
    const fd = openSync(join(dir, 'event', 'log'), 'r');
    removeOldFolders();
    closeSync(fd);
    expect(readFileSync(join(dir, 'event', 'log'), 'utf8')).toBe('x');
    removeOldFolders();
    expect(existsSync(dir)).toBe(false);
  });

  it('says on the control page in plain words that a part is not built yet', () => {
    const page = readFileSync(new URL('../simulator/page/control.js', import.meta.url), 'utf8');
    expect(page).toContain("missing: 'NOT BUILT YET'");
    expect(page).not.toMatch(/IN THIS CORE|IN THE SIMULATOR'/);
  });

  it('refuses while another event is open here, and not for a simulation, an empty OpenArena, or another program', async () => {
    let event = { name: 'A real event' };
    let simulation;
    const openarena = await listen(createServer((req, res) => res.end(JSON.stringify(req.url === '/api/health' ? { ok: true, stream: 's' } : { event, simulation }))));
    const other = await listen(createServer((_req, res) => res.end('hello')));
    expect(await openEventProblem([openarena])).toMatch(/A real event/);
    event = { name: `${MARK} day of a real event` };
    expect(await openEventProblem([openarena])).toMatch(/An event is open/);
    simulation = true;
    expect(await openEventProblem([openarena])).toBeNull();
    simulation = undefined;
    event = null;
    expect(await openEventProblem([openarena, other])).toBeNull();
  });

  it('refuses while an event is being set up, and next to a port that does not answer', async () => {
    let library = { enabled: true, home: false };
    const openarena = await listen(createServer((req, res) => res.end(JSON.stringify(req.url === '/api/health' ? { ok: true, stream: 's' } : req.url === '/api/desk' ? { event: null, library } : { event: null }))));
    expect(await openEventProblem([openarena])).toMatch(/being set up/);
    library = { enabled: true, home: true };
    expect(await openEventProblem([openarena])).toBeNull();
    const busy = await listen(createServer(() => undefined));
    expect(await openEventProblem([busy], 200)).toMatch(/does not answer/);
  });

  it('ends a play with nobody there after a step fails twice', async () => {
    let tries = 0;
    const step = { id: 'x', part: 'setup', title: 'A step', run: async () => { tries += 1; throw new Error('no'); } };
    const sim = new Simulation({ base: 'http://127.0.0.1:9', code: 'x', profile: data('profiles/ftc'), routes: [], teamCount: 8, matchesPerTeam: 4, speed: 0, steps: [step], onFail: true });
    await expect(sim.play()).rejects.toThrow('no');
    expect([tries, sim.errors.length]).toEqual([2, 2]);
  });
});

describe('inside the desktop app', () => {
  it('gives its core a new folder, a free port and no network, and deletes the folder once the core is gone', async () => {
    const said = [];
    let gone = false;
    const app = drive({ send: (m) => said.push(m), quit: () => (gone = true) });
    await app({ t: 'start', program: 'nothing' });
    expect(said.pop()).toMatchObject({ t: 'fatal' });
    const [program] = Object.keys(USUAL);
    const old = left([usedBy([ended()])]);
    await app({ t: 'start', program, speed: 0, surfacesDir: 's', uiDir: 'u' });
    const { env } = said.pop();
    const dir = dirname(env.OPENARENA_DATA_DIR);
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    expect(env).toMatchObject({ OPENARENA_SIMULATION: '1', OPENARENA_LAN: '0', OPENARENA_SETTINGS_DIR: join(dir, 'machine'), OPENARENA_PROGRAM: program });
    // Pinned to its own folder, so the simulated desk can open no other event.
    expect(env).not.toHaveProperty('OPENARENA_EVENTS_DIR');
    expect(Number(env.OPENARENA_PORT)).toBeGreaterThan(1023);
    expect(readdirSync(dir)).toEqual(['SIMULATION.txt']);
    expect(readFileSync(join(dir, 'SIMULATION.txt'), 'utf8')).toContain(usedBy([process.pid, process.ppid]));
    expect(existsSync(old)).toBe(false);
    await app({ t: 'stop' });
    expect(existsSync(dir)).toBe(true);
    await app({ t: 'remove' });
    expect([existsSync(dir), gone]).toEqual([false, true]);
  });

  it('has a profile with enough test team numbers for each program it plays', () => {
    for (const [id, usual] of Object.entries(USUAL)) {
      const { fixtureTeamRange: range } = data(`profiles/${id}`);
      expect(range.max - range.min, id).toBeGreaterThanOrEqual(usual.teams);
    }
  });

  it.each(['control.html', 'wall.html'])('%s names its stop button after the simulation', (page) => {
    expect(readFileSync(new URL(`../simulator/page/${page}`, import.meta.url), 'utf8')).toContain('data-action="stop">STOP SIMULATED MATCH<');
  });
});

describe('the control page and the doors to the core', () => {
  it('answers only its own names, takes buttons only from its own page, and gives each device its own sign-in', async () => {
    const seen = [];
    const core = await listen(
      createServer((req, res) => {
        seen.push(req.headers);
        res.setHeader('content-security-policy', `default-src 'self'; frame-ancestors ${req.url === '/s/main/' ? "'self'" : "'none'"}`);
        res.setHeader('set-cookie', 'fs_session=other');
        res.end('page');
      }),
    );
    const did = [];
    const port = await listen(createControl({ corePort: core, brandDir: folder(), devices: () => ({ ref: { cookie: () => 'fs_session=ref' } }), view: () => ({}), act: async (a) => (did.push(a), null) }));
    const json = { 'content-type': 'application/json' };
    const press = (headers) => ask(port, '/sim/do', { method: 'POST', body: '{"action":"stop"}', headers });
    expect((await ask(port, '/sim/state', { headers: { host: `evil.example:${port}` } })).status).toBe(403);
    expect((await ask(port, '/', { headers: { host: `nobody.localhost:${port}` } })).status).toBe(403);
    expect((await press({ ...json, host: `127.0.0.1:${port}`, origin: 'http://evil.example' })).status).toBe(403);
    expect((await press({ host: `127.0.0.1:${port}`, 'content-type': 'text/plain' })).status).toBe(415);
    expect(did).toEqual([]);
    expect((await press({ ...json, host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` })).status).toBe(200);
    expect(did).toEqual(['stop']);

    const page = await ask(port, '/s/ref/', { headers: { host: `ref.localhost:${port}`, origin: `http://ref.localhost:${port}` } });
    expect(page.headers['content-security-policy']).toContain(`frame-ancestors http://127.0.0.1:${port}`);
    // The desk shows a screen in a frame of its own site.
    expect((await ask(port, '/s/main/', { headers: { host: `ref.localhost:${port}` } })).headers['content-security-policy']).toBe(`default-src 'self'; frame-ancestors 'self' http://127.0.0.1:${port} http://localhost:${port}`);
    expect(page.headers['set-cookie']).toBeUndefined();
    expect(seen[0]).toMatchObject({ cookie: 'fs_session=ref', host: `127.0.0.1:${core}`, origin: `http://127.0.0.1:${core}` });
    await ask(port, '/s/ref/', { headers: { host: `ref.localhost:${port}`, origin: 'http://evil.example' } });
    expect(seen.at(-1).origin).toBe('http://evil.example');
  });
});

describe('the table of steps', () => {
  it('names only routes this core has, or patterns for parts that are still to come', () => {
    const routes = ROUTES.map((r) => r.path.replace(/\/\*$/, ''));
    for (const x of [...STEPS, ...INCIDENTS]) if (typeof x.needs === 'string') expect(has(routes, x.needs), x.id).toBe(true);
    for (const x of STEPS) if (!x.run) expect(x.needs, x.id).toBeInstanceOf(RegExp);
    expect(routesIn('a("/api/match/load") route2("layout", x)')).toEqual(['/api/match/load', '/api/pits/layout']);
  });
});

describe('one small event', () => {
  it('plays from the empty folder to the champion through the routes, with no error', async () => {
    const dir = folder();
    const profile = data('profiles/ftc');
    const core = await startCore(
      { dataDir: join(dir, 'event'), settingsDir: join(dir, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: eventKeyOf('ftc'), program: 'ftc', version: 'test' },
      {},
    );
    cleanup.push(() => core.close());
    const sim = new Simulation({ base: `http://127.0.0.1:${core.port}`, code: 'sim-test-k7q4', profile, routes: ROUTES.map((r) => r.path.replace(/\/\*$/, '')), seed: 'test', teamCount: 8, matchesPerTeam: 4, speed: 0, onFail: true });
    // The last part, so nothing on the way waits.
    sim.pace.jump('awards');
    await sim.play();
    expect(sim.errors).toEqual([]);
    expect(sim.finished).toBe(true);
    const s = core.state();
    expect(s.event.settings.name).toContain(MARK);
    for (const t of s.teams.order) expect(Number(t)).toBeGreaterThanOrEqual(profile.fixtureTeamRange.min);
    const quals = s.matches.order.filter((k) => s.matches.byKey[k].match.level === 'qualification');
    expect(quals).toHaveLength(8);
    for (const k of quals) expect(s.matches.byKey[k].state).toBe('posted');
    expect(sim.incidents.sort()).toEqual(INCIDENTS.map((x) => x.id).sort());
    expect(sim.counts).toMatchObject({ stops: 1, replays: 1, fun: 2 });
    expect(core.log.events.filter((e) => e.type === 'desk.fun.ended')).toHaveLength(1);
    expect(bracketView(s).champion).toBe(sim.champion.alliance);
    expect(s.alerts.emergency).toBeNull();
    // The crew's own way: tablets with a seat, a thumb from each, cards, a plan that made the schedule, and roll call.
    const types = core.log.events.map((e) => e.type);
    const named = ['desk.crew.placed', 'desk.day.saved', 'alliances.rollCall', 'alliances.selection.clock', 'desk.emergency.answered', 'card.issued'];
    expect(named.filter((t) => !types.includes(t))).toEqual([]);
    expect(core.log.events.filter((e) => e.type === 'card.issued').map((e) => e.data.card)).toEqual(['yellow', 'red']);
    expect(s.calls.every((c) => c.answeredAt !== null)).toBe(true);
    expect(s.crew.setup.headReferee).toBe('tablet');
    expect(readdirSync(join(dir, 'event', 'exports')).length).toBeGreaterThan(0);
  }, 120_000);

  it.each(['ftc', 'frc'])('%s: goes on after the first answer to each kind of press is lost, and does nothing twice', async (program) => {
    const dir = folder();
    const profile = data(`profiles/${program}`);
    const core = await startCore(
      { dataDir: join(dir, 'event'), settingsDir: join(dir, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: eventKeyOf(program), program, version: 'test' },
      {},
    );
    cleanup.push(() => core.close());
    const real = globalThis.fetch;
    cleanup.push(() => (globalThis.fetch = real));
    const lost = [];
    globalThis.fetch = async (url, options) => {
      const res = await real(url, options);
      const { pathname } = new URL(url);
      if (options?.method !== 'POST' || !res.ok || lost.includes(pathname)) return res;
      if ((await res.clone().json()).ok === false) return res;
      lost.push(pathname);
      throw new TypeError('lost');
    };
    const sim = new Simulation({ base: `http://127.0.0.1:${core.port}`, code: 'sim-test-k7q4', profile, routes: ROUTES.map((r) => r.path.replace(/\/\*$/, '')), seed: 'test', teamCount: program === 'frc' ? 24 : 8, matchesPerTeam: program === 'frc' ? 2 : 4, speed: 0 });
    sim.pace.jump('awards');
    const stuck = new Promise((_, fail) => {
      const look = setInterval(() => {
        const other = sim.errors.find((e) => !/: lost$/.test(e.text));
        if (other) fail(new Error(`${other.text} (after a lost ${lost.at(-1)})`));
        // Next step, each time it asks for one.
        else if (sim.pace.paused) (sim.pace.jump('awards'), sim.pace.next());
      }, 20);
      cleanup.push(() => clearInterval(look));
    });
    await Promise.race([sim.play(), stuck]);
    const s = core.state();
    expect(bracketView(s).champion).toBe(sim.champion.alliance);
    expect(s.alerts.emergency).toBeNull();
    expect(sim.incidents.sort()).toEqual(INCIDENTS.map((x) => x.id).sort());
    expect(sim.counts).toMatchObject({ stops: 1, replays: 1 });
    expect(core.log.events.filter((e) => e.type === 'card.issued').map((e) => e.data.card)).toEqual(['yellow', 'red']);
    // The practice match and the three fun matches.
    expect(core.log.events.filter((e) => e.type === 'desk.practice.opened')).toHaveLength(4);
    expect(core.log.events.filter((e) => e.type === 'desk.fun.ended')).toHaveLength(1);
    expect(core.log.events.filter((e) => e.type === 'alliances.final' && e.data.backup)).toHaveLength(program === 'frc' ? 1 : 0);
    expect(lost.length).toBeGreaterThan(40);
  }, 400_000);
});
