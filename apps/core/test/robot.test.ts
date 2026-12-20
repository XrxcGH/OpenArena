import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blankEvent, type EventSettings } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { ROBOT_STOPPED_AT_RESTART, adminCodeVerifierFor, hubNetworkAddress, type RobotPanelView } from '../src/robot.js';
import { Device } from './device.js';

const CODE = 'bench-only-test-code-7319';
let dir: string;
let core: RunningCore;
let clock = 0;

/** A Groundwork in-house FTC event in all-in-one mode, as the wizard would leave it. */
function inHouseEvent(c: RunningCore, patch: Partial<EventSettings> = {}, fieldMode: 'allInOne' | 'linked' | null = 'allInOne'): void {
  const { wizardCompletedAt: _w, ...blank } = blankEvent();
  const program = c.state().meta.program ?? 'ftc';
  const eventKey = c.state().meta.eventKey ?? 'robot-bench';
  const base = { program, eventKey, source: 'openarena', confidence: 'authoritative' as const };
  const settings: EventSettings = { ...blank, eventKey, name: 'Bench', shortName: 'Bench', programId: program, seasonPackId: 'demo-fictional-ftc', fieldSystemMode: fieldMode, ...patch };
  c.append({ ...base, visibility: 'private', type: 'desk.event.set', data: { settings, byRole: 'admin' } } as never);
  if (fieldMode) c.append({ ...base, visibility: 'public', type: 'event.mode.set', data: { fieldMode, previous: null, official: settings.official, reason: 'Test setup.' } } as never);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-robot-'));
  core = await startCore(
    { dataDir: join(dir, 'data'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'robot-bench', program: 'ftc', version: 'test' },
    { verifyAdminCode: adminCodeVerifierFor(CODE), robotManualLoop: true },
  );
  // The machine's experimental switch is set on the Settings page with the admin code; the bench starts with it on.
  core.machine.update({ experimental: { ...core.machine.settings.experimental, ftcRobotControlUnverified: true } });
  inHouseEvent(core);
  clock = performance.now();
});

afterAll(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

const url = (path: string) => `http://127.0.0.1:${core.port}${path}`;
const view = async () => (await (await fetch(url('/api/robot'))).json()) as RobotPanelView;
/** The field lead's session on this computer: the controls that start a robot need it. */
const lead = new Device(() => url(''));
async function post(action: string, body: unknown, headers: Record<string, string> = {}, device: Device | null = lead) {
  const cookie = device ? [...device.cookies].map(([k, v]) => `${k}=${v}`).join('; ') : '';
  const res = await fetch(url(`/api/robot/${action}`), { method: 'POST', headers: { 'content-type': 'application/json', cookie, ...headers }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as { ok: boolean; says?: string; signIn?: string; view?: RobotPanelView; stops?: Array<{ queued: boolean; says: string }> } };
}
const LEAD_CODE = 'field-lead-bench-4821';
const DESK_CODE = 'desk-bench-code-5512';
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

  it('Stop All works with the switch off, and is logged with the server-side role, never the body\'s', async () => {
    const r = await post('stop-all', { byRole: 'admin' }, {}, null);
    expect(r.status).toBe(200);
    expect(r.json.stops).toEqual([]);
    const last = core.log.events.filter((e) => e.type === 'desk.robot.stopAll').at(-1)!;
    expect(last.data).toMatchObject({ byRole: 'loopback' });
  });

  it('the controls that start a robot need the field lead; a desk session gets 403 and stops stay ungated', async () => {
    // Codes for this computer: the admin code through the wizard, then desk and field lead.
    const admin = new Device(() => url(''));
    expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
    for (const [role, code] of [['desk', DESK_CODE], ['fieldLead', LEAD_CODE]] as const) {
      const r = await admin.post('/api/codes/set', { role, code, confirm: code, adminCode: CODE });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const desk = new Device(() => url(''));
    expect((await desk.post('/api/session', { role: 'desk', code: DESK_CODE })).status).toBe(200);
    for (const action of ['go', 'new-match', 'init-auto', 'team-init', 'on-field']) {
      const r = await post(action, { matchKey: 'P1', name: 'Auto Near', byRole: 'fieldLead' }, {}, desk);
      expect(r.status, action).toBe(403);
      expect(r.json.signIn).toBe('fieldLead');
    }
    expect((await post('go', { byRole: 'fieldLead' }, {}, null)).status).toBe(403);
    expect((await post('stop-all', {}, {}, desk)).status).toBe(200);
    expect(core.log.events.filter((e) => e.type === 'desk.robot.stopAll').at(-1)!.data).toMatchObject({ byRole: 'desk' });
    expect((await lead.post('/api/session', { role: 'fieldLead', code: LEAD_CODE })).status).toBe(200);
  });

  it('refuses a post from another site or without JSON', async () => {
    expect((await post('stop-all', {}, { origin: 'http://evil.example' })).status).toBe(403);
    const res = await fetch(url('/api/robot/stop-all'), { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
    expect(res.status).toBe(403);
  });

  it('needs the admin code, a reason, and the unverified acknowledgment; "on" is refused in this beta', async () => {
    const base = { value: 'test', transport: 'sim', reason: 'Bench run', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true };
    expect((await post('setting', { ...base, adminCode: 'wrong-code-0000' })).status).toBe(403);
    expect((await post('setting', { ...base, reason: '' })).json.says).toMatch(/reason/);
    expect((await post('setting', { ...base, acknowledgeUnverified: false })).json.says).toMatch(/Acknowledge first/);
    expect((await post('setting', { ...base, value: 'on' })).json.says).toMatch(/safety test stages 1, 2, and 3/);
    expect((await post('setting', { ...base, fieldLeadConfirmed: false })).json.says).toMatch(/Name an adult field lead/);
    expect((await post('team-stop', {})).json.says).toMatch(/Robot control is off/);
    expect(core.state().robot.setting.value).toBe('off');
  });

  it('turns on the simulator, runs a match, and Stop All latches the robot for the match', async () => {
    const on = await post('setting', { value: 'test', transport: 'sim', reason: 'Bench run', acknowledgeUnverified: true, adminCode: CODE, team: '1001', fieldLeadConfirmed: true, byRole: 'scorer' });
    expect(on.status).toBe(200);
    expect(core.log.events.filter((e) => e.type === 'desk.robot.setting').at(-1)!.data).toMatchObject({ byRole: 'admin', fieldLeadConfirmed: true });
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
    // A new match is refused while this one is in play.
    const early = await post('new-match', { matchKey: 'P2' });
    expect(early.status).toBe(409);
    expect(early.json.says).toMatch(/still in play/);
    const stop = await post('stop-all', { byRole: 'admin' });
    expect(stop.json.stops).toEqual([expect.objectContaining({ queued: true, says: expect.stringMatching(/Watch its tile for STOP received and OpMode ended/) })]);
    expect(core.log.events.filter((e) => e.type === 'desk.robot.stopAll').at(-1)!.data).toMatchObject({ byRole: 'fieldLead' });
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

  it('after a restart no robot runs, and the panel says why and how to reconnect', async () => {
    const d = mkdtempSync(join(tmpdir(), 'openarena-robot-restart-'));
    const cfg = { dataDir: join(d, 'data'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'restart', program: 'ftc', version: 'test', lan: false };
    const first = await startCore(cfg, { verifyAdminCode: adminCodeVerifierFor(CODE), robotManualLoop: true });
    first.machine.update({ experimental: { ...first.machine.settings.experimental, ftcRobotControlUnverified: true } });
    inHouseEvent(first);
    expect((await first.robot.act('setting', { value: 'test', transport: 'sim', reason: 'Bench run', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true })).ok).toBe(true);
    await first.close();
    const second = await startCore(cfg, { verifyAdminCode: adminCodeVerifierFor(CODE), robotManualLoop: true });
    expect(second.state().robot.setting.value).toBe('test');
    expect(second.robot.view().stations).toEqual([]);
    expect(second.robot.view().says).toContain(ROBOT_STOPPED_AT_RESTART);
    const fl = { roles: ['fieldLead' as const], label: 'fieldLead' };
    for (const action of ['go', 'team-stop', 'disable']) expect(await second.robot.act(action, {}, fl)).toMatchObject({ ok: false, says: ROBOT_STOPPED_AT_RESTART });
    await second.close();
    rmSync(d, { recursive: true, force: true });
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
    const d = mkdtempSync(join(tmpdir(), 'openarena-robot-tp-'));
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

  it('enforces the event gates: the wizard done, in-house, all-in-one, never official, and a named field lead', async () => {
    const d = mkdtempSync(join(tmpdir(), 'openarena-robot-gates-'));
    const c = await startCore({ dataDir: join(d, 'data'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'gates', program: 'ftc', version: 'test', lan: false }, { verifyAdminCode: adminCodeVerifierFor(CODE), robotManualLoop: true });
    c.machine.update({ experimental: { ...c.machine.settings.experimental, ftcRobotControlUnverified: true } });
    const body = { value: 'test', transport: 'sim', reason: 'Bench session.', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true };
    const says = async () => {
      const r = await c.robot.act('setting', body);
      return r.ok ? '' : r.says;
    };
    expect(await says()).toMatch(/Finish the first-run wizard first/);
    inHouseEvent(c, {}, null);
    expect(await says()).toMatch(/needs all-in-one mode/);
    inHouseEvent(c, { hostKind: 'teamHostedPractice' });
    expect(await says()).toMatch(/only for Groundwork in-house events/);
    inHouseEvent(c, { hostKind: 'otherHost' });
    expect(await says()).toMatch(/only for Groundwork in-house events/);
    inHouseEvent(c, { official: true });
    expect(await says()).toMatch(/off at official events/);
    inHouseEvent(c, {}, 'linked');
    expect(await says()).toMatch(/needs all-in-one mode/);
    inHouseEvent(c);
    expect(await c.robot.act('setting', { ...body, fieldLeadConfirmed: false })).toMatchObject({ ok: false, says: expect.stringMatching(/Name an adult field lead/) });
    // A field lead named for every field also passes, with no confirmation.
    inHouseEvent(c, { fieldLeadRefs: { field1: 'lead-ref-1' } });
    expect((await c.robot.act('setting', { ...body, fieldLeadConfirmed: false })).ok).toBe(true);
    expect(c.state().robot.setting.value).toBe('test');
    await c.close();
    rmSync(d, { recursive: true, force: true });
  });

  it('Mode D binds only to this computer\'s address on the hub network, never 0.0.0.0', async () => {
    expect(hubNetworkAddress({ eth: [{ address: '10.0.0.5', family: 'IPv4', internal: false } as never], wifi: [{ address: '192.168.43.7', family: 'IPv4', internal: false } as never] })).toBe('192.168.43.7');
    expect(hubNetworkAddress({ lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true } as never], eth: [{ address: '10.0.0.5', family: 'IPv4', internal: false } as never] })).toBeNull();
    const { RobotService } = await import('../src/robot.js');
    const { initialState } = await import('@openarena/domain');
    const { FakeClock, SimNet } = await import('@openarena/robocol');
    const { wizardCompletedAt: _w, ...blank } = blankEvent();
    const state = initialState();
    const ready = { ...state, event: { ...state.event, settings: { ...blank, programId: 'ftc' } as EventSettings }, mode: { ...state.mode, fieldMode: 'allInOne' as const, official: false } } as never;
    const bound: string[] = [];
    let ifaces: Record<string, never[]> = { eth: [{ address: '10.0.0.5', family: 'IPv4', internal: false } as never] };
    const net = new SimNet(new FakeClock());
    const svc = new RobotService({
      program: () => 'ftc',
      eventKey: () => 'udp',
      append: () => undefined,
      getState: () => ready,
      programAllowsFtcDs: () => true,
      verifyAdminCode: adminCodeVerifierFor(CODE),
      manualLoop: true,
      interfaces: () => ifaces,
      openUdp: async (local) => {
        bound.push(local.address);
        return net.endpoint(local.address, local.port);
      },
    });
    const body = { value: 'test', transport: 'udp', reason: 'Bench session.', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true };
    const refused = await svc.act('setting', body);
    expect(!refused.ok && refused.says).toMatch(/not on a robot's hub network/);
    expect(bound).toEqual([]);
    ifaces = { wifi: [{ address: '192.168.43.5', family: 'IPv4', internal: false } as never] };
    expect((await svc.act('setting', body)).ok).toBe(true);
    expect(bound).toEqual(['192.168.43.5']);
    expect(bound).not.toContain('0.0.0.0');
    svc.shutdown();
  });

  it('stays off while the machine experimental switch is off, and takes the admin code from the code store', async () => {
    const d = mkdtempSync(join(tmpdir(), 'openarena-robot-sw-'));
    const c = await startCore({ dataDir: join(d, 'data'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'sw', program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true });
    inHouseEvent(c);
    const body = { value: 'test', reason: 'Bench session.', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true };
    const off = await c.robot.act('setting', body);
    expect(!off.ok && off.says).toMatch(/experimental and unverified. An admin must turn on the unverified switch/);
    c.machine.update({ experimental: { ...c.machine.settings.experimental, ftcRobotControlUnverified: true } });
    // OpenArena ships with no codes, so nothing turns robot control on until the admin code is set.
    const noCode = await c.robot.act('setting', body);
    expect(!noCode.ok && noCode.says).toMatch(/No admin code is set/);
    expect(c.robot.view().adminCodeReady).toBe(false);
    await c.close();
    rmSync(d, { recursive: true, force: true });
  });

  it('takes the admin code from the code store, and goes off when the experimental switch goes off', async () => {
    const d = mkdtempSync(join(tmpdir(), 'openarena-robot-store-'));
    const c = await startCore({ dataDir: join(d, 'data'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'store', program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true });
    inHouseEvent(c);
    const admin = new Device(() => `http://127.0.0.1:${c.port}`);
    expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
    expect(c.robot.view().adminCodeReady).toBe(true);
    const on = await admin.post('/api/settings/experimental', { ftcRobotControlUnverified: true, acknowledgeUnverified: true, adminCode: CODE });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    const body = { value: 'test', transport: 'sim', reason: 'Bench session.', acknowledgeUnverified: true, fieldLeadConfirmed: true };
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
