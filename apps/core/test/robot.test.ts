import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../src/core.js';
import { adminCodeVerifierFor, adminCodeVerifierFromEnv, type RobotPanelView } from '../src/robot.js';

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

  it('takes the admin code from the environment only when it is strong enough', () => {
    expect(adminCodeVerifierFromEnv({})).toBeNull();
    expect(adminCodeVerifierFromEnv({ FIELDSIDE_ROBOT_ADMIN_CODE: 'password' })).toBeNull();
    const v = adminCodeVerifierFromEnv({ FIELDSIDE_ROBOT_ADMIN_CODE: 'k7-river-otter-42' })!;
    expect(v('k7-river-otter-42')).toBe(true);
    expect(v('k7-river-otter-43')).toBe(false);
  });
});
