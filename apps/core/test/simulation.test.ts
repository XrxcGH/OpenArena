/** The core of a made-up event says so, whatever the event's name, and refuses all that leads out of its own folder. */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configFromEnv } from '../src/config.js';
import { startCore, type RunningCore } from '../src/core.js';
import { ROUTES } from '../src/routes.js';
import { Device } from './device.js';

const CODE = 'blue-crane-41';
let root: string;
let made: RunningCore;
let real: RunningCore;
const desk = new Device(() => `http://127.0.0.1:${made.port}`);
const realDesk = new Device(() => `http://127.0.0.1:${real.port}`);

const start = (name: string, more: object) =>
  startCore(
    { dataDir: join(root, name, 'event'), settingsDir: join(root, name, 'machine'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: name, program: 'ftc', version: 'test', ...more },
    { lanHooks: { interfaces: () => [{ name: 'test', address: '127.0.0.2', looksLikeField: false }], teamTools: () => [] } },
  );

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'openarena-simulation-core-'));
  for (const name of ['made', 'real']) {
    mkdirSync(join(root, name, 'machine'), { recursive: true });
    // As if an earlier run had left the network and robot control on.
    writeFileSync(join(root, name, 'machine', 'settings.json'), JSON.stringify({ bindings: [{ address: '127.0.0.2', category: 'production' }], experimental: { ftcRobotControlUnverified: true } }));
  }
  made = await start('made', { simulation: true, lan: true });
  real = await start('real', { lan: false });
  for (const d of [desk, realDesk]) expect((await d.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
}, 60_000);
afterAll(async () => {
  await made?.close();
  await real?.close();
  rmSync(root, { recursive: true, force: true });
});

describe('a simulation', () => {
  it('is what the core was started as, never something in the event', async () => {
    expect((await desk.get('/api/desk')).body.simulation).toBe(true);
    expect((await desk.get('/api/public-state')).body.simulation).toBe(true);
    expect((await desk.get('/api/public-state?unposted=1')).body.simulation).toBe(true);
    for (const path of ['/api/desk', '/api/public-state', '/api/public-state?unposted=1']) expect((await realDesk.get(path)).body, path).not.toHaveProperty('simulation');
  });

  it('starts only from the environment, on this computer, with one folder', () => {
    const env = { OPENARENA_HOST: '0.0.0.0', OPENARENA_EVENTS_DIR: root };
    expect(configFromEnv({ ...env, OPENARENA_SIMULATION: '1' })).toMatchObject({ simulation: true, pinned: true, host: '127.0.0.1' });
    for (const value of ['', '0', 'true']) expect(configFromEnv({ ...env, OPENARENA_SIMULATION: value })).not.toHaveProperty('simulation');
  });

  it('opens no network, even with one in the settings', () => {
    expect(made.lan().endpoints).toEqual([]);
    expect(made.lan().servers).toEqual([]);
  });

  const drive = () => join(root, 'drive');
  it.each([
    ['/api/settings/network', () => ({ bindings: [{ address: '127.0.0.2', category: 'production' }] })],
    ['/api/settings/second-desk', () => ({ on: true, adminCode: CODE })],
    ['/api/settings/experimental', () => ({ ftcRobotControlUnverified: true })],
    ['/api/backup/location', () => ({ path: drive() })],
    ['/api/backup/restore/check', () => ({ path: drive() })],
    ['/api/backup/restore', () => ({ path: drive() })],
    ['/api/events/new', () => ({ name: 'Another' })],
    ['/api/events/open', () => ({ id: 'real' })],
    ['/api/events/close', () => ({})],
    ['/api/events/delete', () => ({ id: 'real', code: CODE })],
    ['/api/update/check', () => ({})],
    ['/api/robot/setting', () => ({ value: 'on', transport: 'udp' })],
    ...['new-match', 'on-field', 'init-auto', 'set-teleop', 'team-init', 'go', 'bench-start'].map((a) => [`/api/robot/${a}`, () => ({})] as [string, () => object]),
  ] as Array<[string, () => object]>)('refuses %s in plain words, and a real event does not', async (path, body) => {
    mkdirSync(drive(), { recursive: true });
    const r = await desk.post(path, body());
    expect(r).toMatchObject({ status: 409, body: { ok: false, says: expect.stringMatching(/^This is a simulation/) } });
    expect(readdirSync(drive())).toEqual([]);
    if (!path.startsWith('/api/events/')) expect(JSON.stringify((await realDesk.post(path, {})).body)).not.toContain('simulation');
  });

  it('marks its exports, and a real event none of its own', () => {
    expect(made.engine.simulation).toBe(true);
    expect(real.engine.simulation).toBe(false);
  });

  it('still answers every stop', async () => {
    const stops = ROUTES.filter((r) => r.loopbackOnly && r.secondDesk.may === 'stop' && r.path.startsWith('/api/robot/')).map((r) => r.path);
    expect(stops).toContain('/api/robot/stop-all');
    for (const path of stops) expect(JSON.stringify((await desk.post(path)).body), path).not.toContain('This is a simulation');
    expect((await desk.post('/api/robot/stop-all')).status).toBe(200);
  });

  it('has no socket to a robot, and robot control stays off, whatever the settings say', async () => {
    const deps = (core: RunningCore) => (core.robot as unknown as { deps: { experimentalOn(): boolean; openUdp?: (local: object) => Promise<unknown> } }).deps;
    expect(deps(real).experimentalOn()).toBe(true);
    expect(deps(made).experimentalOn()).toBe(false);
    await expect(deps(made).openUdp!({ address: '127.0.0.1', port: 0 })).rejects.toThrow(/simulation/);
  });
});
