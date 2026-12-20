import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../src/core.js';
import { adminCodeVerifierFor, type RobotPanelView } from '../src/robot.js';
import { Device } from './device.js';

const CODE = 'bench-only-test-code-7319';
let dir: string;
let core: RunningCore;
let clock = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fieldside-robot-'));
  core = await startCore(
    { dataDir: join(dir, 'data'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'robot-bench', program: 'ftc', version: 'test' },
    { verifyAdminCode: adminCodeVerifierFor(CODE), robotManualLoop: true },
  );
  // The machine's experimental switch is set on the Settings page with the admin code; the bench starts with it on.
  core.machine.update({ experimental: { ...core.machine.settings.experimental, ftcRobotControlUnverified: true } });
  clock = performance.now();
});

afterAll(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

const url = (path: string) => `http://127.0.0.1:${core.port}${path}`;
const view = async () => (await (await fetch(url('/api/robot'))).json()) as RobotPanelView;
async function post(action: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(url(`/api/robot/${action}`), { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as { ok: boolean; says?: string; view?: RobotPanelView } };
}
/** Runs the robot loop for `ms` of simulated time. */
function run(ms: number) {
  for (let t = 0; t < ms; t += 20) {
    clock += 20;
    core.robot.pump(clock);
  }
}
const station = () => core.robot.view().stations[0]!;
const types = () => core.log.events.map((e) => e.type);

describe('experimental FTC robot control in the core', () => {
  it('is off by default and says it is unverified', async () => {
    const v = await view();
    expect(v.setting.value).toBe('off');
    expect(v.stations).toEqual([]);
    expect(v.badge).toBeNull();
    expect(v.unverified).toMatch(/unverified/i);
    expect(v.benchTestsPending).toContain('B16');
  });

  it('Stop All works with the switch off, and is logged', async () => {
    const r = await post('stop-all', { byRole: 'fieldLead' });
    expect(r.status).toBe(200);
    expect(types()).toContain('desk.robot.stopAll');
  });

  it('refuses a post from another site or without JSON', async () => {
    expect((await post('stop-all', {}, { origin: 'http://evil.example' })).status).toBe(403);
    const res = await fetch(url('/api/robot/stop-all'), { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
    expect(res.status).toBe(403);
  });

  it('needs the admin code, a reason, and the unverified acknowledgment; "on" is refused in this beta', async () => {
    const base = { value: 'test', transport: 'sim', reason: 'Bench run', acknowledgeUnverified: true, adminCode: CODE };
    expect((await post('setting', { ...base, adminCode: 'wrong-code-0000' })).status).toBe(403);
    expect((await post('setting', { ...base, reason: '' })).json.says).toMatch(/reason/);
    expect((await post('setting', { ...base, acknowledgeUnverified: false })).json.says).toMatch(/Acknowledge first/);
    expect((await post('setting', { ...base, value: 'on' })).json.says).toMatch(/safety test stages 1, 2, and 3/);
    expect((await post('team-stop', {})).json.says).toMatch(/Turn on the experimental switch/);
    expect(core.state().robot.setting.value).toBe('off');
  });

  it('turns on the simulator, runs a match, and Stop All latches the robot for the match', async () => {
    const on = await post('setting', { value: 'test', transport: 'sim', reason: 'Bench run', acknowledgeUnverified: true, adminCode: CODE, team: '1001' });
    expect(on.status).toBe(200);
    expect(core.state().robot.setting).toMatchObject({ value: 'test', transport: 'sim', acknowledgedUnverified: true });
    run(3000);
    expect(station().link).toBe('paired');
    expect((await post('new-match', { matchKey: 'P1' })).status).toBe(200);
    await post('on-field', {});
    await post('init-auto', { name: 'Auto Near' });
    run(500);
    expect(station().opMode).toEqual({ name: 'Auto Near', state: 'init' });
    await post('go', {});
    run(1000);
    expect(station().opMode).toEqual({ name: 'Auto Near', state: 'running' });
    await post('stop-all', { byRole: 'fieldLead' });
    run(500);
    expect(station()).toMatchObject({ latch: 'match', stopReceived: true, opModeEnded: true });
    expect(core.state().robot.stations.S1).toMatchObject({ latch: 'match', enabled: false });
    for (const t of ['desk.robot.setting', 'desk.robot.link', 'desk.robot.ftc.command', 'desk.robot.ftc.state']) expect(types()).toContain(t);
    // Nothing restarts it this match.
    await post('team-init', { name: 'Drive Main' });
    await post('go', {});
    run(2000);
    expect(station().opMode?.state).not.toBe('running');
  });

  it('turning off needs no code, stops the robot, and the log never holds the admin code', async () => {
    const off = await post('setting', { value: 'off' });
    expect(off.status).toBe(200);
    run(2500);
    expect(core.state().robot.setting.value).toBe('off');
    expect(core.robot.view().stations).toEqual([]);
    const logs = join(dir, 'data', 'logs');
    for (const f of readdirSync(logs)) expect(readFileSync(join(logs, f), 'utf8')).not.toContain(CODE);
  });
});

describe('robot control gates', () => {
  it('is not available in a program without the FTC Driver Station link', async () => {
    const d = mkdtempSync(join(tmpdir(), 'fieldside-robot-tp-'));
    const c = await startCore(
      { dataDir: join(d, 'data'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'tp', program: 'table-play', version: 'test' },
      { verifyAdminCode: adminCodeVerifierFor(CODE), robotManualLoop: true },
    );
    const r = await c.robot.act('setting', { value: 'test', reason: 'x', acknowledgeUnverified: true, adminCode: CODE });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.says).toMatch(/not available for this program/);
    await c.close();
    rmSync(d, { recursive: true, force: true });
  });

  it('stays off while the machine experimental switch is off, and takes the admin code from the code store', async () => {
    const d = mkdtempSync(join(tmpdir(), 'fieldside-robot-sw-'));
    const c = await startCore({ dataDir: join(d, 'data'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'sw', program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true });
    const body = { value: 'test', reason: 'Bench session.', acknowledgeUnverified: true, adminCode: CODE };
    const off = await c.robot.act('setting', body);
    expect(!off.ok && off.says).toMatch(/experimental robot control switch in Settings is off/);
    c.machine.update({ experimental: { ...c.machine.settings.experimental, ftcRobotControlUnverified: true } });
    // Fieldside ships with no codes, so nothing turns robot control on until the admin code is set.
    const noCode = await c.robot.act('setting', body);
    expect(!noCode.ok && noCode.says).toMatch(/No admin code is set/);
    expect(c.robot.view().adminCodeReady).toBe(false);
    await c.close();
    rmSync(d, { recursive: true, force: true });
  });

  it('takes the admin code from the code store, and goes off when the experimental switch goes off', async () => {
    const d = mkdtempSync(join(tmpdir(), 'fieldside-robot-store-'));
    const c = await startCore({ dataDir: join(d, 'data'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'store', program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true });
    const admin = new Device(() => `http://127.0.0.1:${c.port}`);
    expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
    expect(c.robot.view().adminCodeReady).toBe(true);
    const on = await admin.post('/api/settings/experimental', { ftcRobotControlUnverified: true, acknowledgeUnverified: true, adminCode: CODE });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    const body = { value: 'test', transport: 'sim', reason: 'Bench session.', acknowledgeUnverified: true };
    expect(await c.robot.act('setting', { ...body, adminCode: 'not-the-code-1' })).toMatchObject({ ok: false, status: 403 });
    expect((await c.robot.act('setting', { ...body, adminCode: CODE })).ok).toBe(true);
    expect(c.state().robot.setting.value).toBe('test');
    expect((await admin.post('/api/settings/experimental', { ftcRobotControlUnverified: false })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(c.state().robot.setting.value).toBe('off');
    await c.close();
    rmSync(d, { recursive: true, force: true });
  });
});

describe('robot timing from the season pack', () => {
  it('reads AUTO, transition, and TELEOP lengths from the pack periods', async () => {
    const { BUILTIN } = await import('../src/packs.js');
    const { matchTimingFromPack } = await import('../src/robot.js');
    expect(matchTimingFromPack(BUILTIN.packs['demo-fictional-ftc']!)).toEqual({ autoLengthMs: 30_000, transitionMs: 8_000, teleopLengthMs: 120_000 });
    expect(matchTimingFromPack({ periods: [{ id: 'play', label: 'Play', startSec: 0, endSec: 60, robotPhase: null }] } as never)).toBeNull();
  });
});
