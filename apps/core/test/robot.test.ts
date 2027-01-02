import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { blankEvent, type EventSettings } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { ROBOT_STOPPED_AT_RESTART, adminCodeVerifierFor, hubNetworkAddress, type RobotPanelView } from '../src/robot.js';
import { Device } from './device.js';
import { logged } from './logged.js';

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
  await core.machine.update({ experimental: { ...core.machine.settings.experimental, ftcRobotControlUnverified: true } });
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
    const last = logged(core).filter((e) => e.type === 'desk.robot.stopAll').at(-1)!;
    expect(last.data).toMatchObject({ byRole: 'loopback' });
  });

  it('the controls that start a robot need the field lead; a desk session gets 403 and stops stay ungated', async () => {
    // The admin code for this computer, through the wizard; the desk and the field lead sign in with it.
    const admin = new Device(() => url(''));
    expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
    const desk = new Device(() => url(''));
    expect((await desk.post('/api/session', { role: 'desk', code: CODE })).status).toBe(200);
    for (const action of ['go', 'new-match', 'init-auto', 'team-init', 'on-field']) {
      const r = await post(action, { matchKey: 'P1', name: 'Auto Near', byRole: 'fieldLead' }, {}, desk);
      expect(r.status, action).toBe(403);
      expect(r.json.signIn).toBe('fieldLead');
    }
    expect((await post('go', { byRole: 'fieldLead' }, {}, null)).status).toBe(403);
    expect((await post('stop-all', {}, {}, desk)).status).toBe(200);
    expect(logged(core).filter((e) => e.type === 'desk.robot.stopAll').at(-1)!.data).toMatchObject({ byRole: 'desk' });
    expect((await lead.post('/api/session', { role: 'fieldLead', code: CODE })).status).toBe(200);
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

  it('starts no robot while the emergency banner is up', async () => {
    const desk = new Device(() => url(''));
    expect((await desk.post('/api/session', { role: 'desk', code: CODE })).status).toBe(200);
    expect((await desk.post('/api/emergency/raise', { kind: 'evacuate', confirm: true })).status).toBe(200);
    const r = await post('setting', { value: 'test', transport: 'sim', reason: 'Bench run', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true });
    expect(r.json.says).toMatch(/no robot can start/);
    expect(core.state().robot.setting.value).toBe('off');
    expect((await post('stop-all', {})).status).toBe(200);
    expect((await desk.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId })).status).toBe(200);
  });

  it('a hold starts no robot outside a running match, and the banner stops a running one for the rest of its match', async () => {
    await new Device(() => url('')).post('/api/wizard/admin-code', { code: CODE, confirm: CODE });
    expect((await lead.post('/api/session', { role: 'fieldLead', code: CODE })).status).toBe(200);
    const desk = new Device(() => url(''));
    expect((await desk.post('/api/session', { role: 'desk', code: CODE })).status).toBe(200);
    expect((await post('setting', { value: 'test', transport: 'sim', reason: 'Bench run', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true })).status).toBe(200);
    run(3000);
    expect((await post('new-match', { matchKey: 'H1' })).status).toBe(200);
    await post('on-field', {});
    expect((await desk.post('/api/hold/start')).status).toBe(200);
    for (const [action, body] of [['new-match', { matchKey: 'H2' }], ['init-auto', { name: 'Auto Near' }], ['go', {}]] as const) {
      expect((await post(action, body)).json.says, action).toBe('The event is held. End the hold before a match loads or starts.');
    }
    expect((await desk.post('/api/hold/end')).status).toBe(200);
    await post('init-auto', { name: 'Auto Near' });
    run(500);
    await post('go', {});
    run(1000);
    expect(station().opMode?.state).toBe('running');
    expect((await desk.post('/api/emergency/raise', { kind: 'evacuate', confirm: true })).status).toBe(200);
    run(200);
    expect(station().opMode?.name).toBe('$Stop$Robot$');
    run(60_000);
    expect(station().opMode?.name).toBe('$Stop$Robot$');
    expect(station().says.join(' ')).toMatch(/so OpenArena stopped this robot/);
    expect((await desk.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId })).status).toBe(200);
    await post('setting', { value: 'off' });
    run(2500);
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
    // A press that was stuck on its way starts nothing, and one from now does. A stop always works.
    const old = Date.now() - 6000;
    for (const [action, body] of [['init-auto', { name: 'Auto Near' }], ['go', {}], ['setting', { value: 'test' }], ['bench-start', {}], ['bench-mark', { mark: 'go' }]] as const) expect((await post(action, { ...body, pressedAt: old })).json.says, action).toMatch(/too late, so it did nothing/);
    expect((await post('bench-mark', { mark: 'stop', pressedAt: old })).json.says).not.toMatch(/too late/);
    run(100);
    expect(station().opMode?.name).toBe('$Stop$Robot$');
    expect(core.robot.driving()).toBe(false);
    expect((await post('init-auto', { name: 'Auto Near', pressedAt: Date.now() })).status).toBe(200);
    run(500);
    expect(station().opMode).toEqual({ name: 'Auto Near', state: 'init' });
    await post('go', {});
    run(1000);
    expect(station().opMode).toEqual({ name: 'Auto Near', state: 'running' });
    expect(core.robot.driving()).toBe(true);
    // A new match is refused while this one is in play.
    const early = await post('new-match', { matchKey: 'P2' });
    expect(early.status).toBe(409);
    expect(early.json.says).toMatch(/still in play/);
    const stop = await post('stop-all', { byRole: 'admin' });
    expect(stop.json.stops).toEqual([expect.objectContaining({ queued: true, says: expect.stringMatching(/Watch its tile for STOP received and OpMode ended/) })]);
    expect(logged(core).filter((e) => e.type === 'desk.robot.stopAll').at(-1)!.data).toMatchObject({ byRole: 'fieldLead' });
    run(500);
    expect(station()).toMatchObject({ latch: 'match', stopReceived: true, opModeEnded: true });
    expect(core.robot.driving()).toBe(false);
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
    await first.machine.update({ experimental: { ...first.machine.settings.experimental, ftcRobotControlUnverified: true } });
    inHouseEvent(first);
    expect((await first.robot.act('setting', { value: 'test', transport: 'sim', reason: 'Bench run', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true })).ok).toBe(true);
    // A crash, not a planned close (which turns robot control off first): the log still says robot control was on.
    first.robot.stopForClose = async () => ({ robotStop: 'none', matchesAborted: [] });
    await first.close();
    const second = await startCore(cfg, { verifyAdminCode: adminCodeVerifierFor(CODE), robotManualLoop: true });
    expect(second.state().robot.setting.value).toBe('off');
    expect(second.log.events.filter((e) => e.type === 'desk.robot.setting').at(-1)!.data).toMatchObject({ value: 'off', byRole: 'core' });
    expect(second.robot.view().setting.value).toBe('off');
    expect(second.robot.view().stations).toEqual([]);
    expect(second.robot.view().says).toContain(ROBOT_STOPPED_AT_RESTART);
    const fl = { roles: ['fieldLead' as const], label: 'fieldLead' };
    for (const action of ['go', 'team-stop', 'disable']) expect(await second.robot.act(action, {}, fl)).toMatchObject({ ok: false, says: ROBOT_STOPPED_AT_RESTART });
    // The simulator's bench tests wait for it too, and Stop All still works.
    expect((await second.robot.act('bench-start', { test: 'B2', variant: '' }, fl)).ok).toBe(false);
    expect((await second.robot.act('stop-all', {}, fl)).ok).toBe(true);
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
    await c.machine.update({ experimental: { ...c.machine.settings.experimental, ftcRobotControlUnverified: true } });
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
    // Mode D defaults to bench tests on one hub: no engine and no socket until a bench test runs (bench.test.ts checks that bind).
    expect((await svc.act('setting', body)).ok).toBe(true);
    expect(bound).toEqual([]);
    svc.shutdown();
  });

  it('stays off while the machine experimental switch is off, and takes the admin code from the code store', async () => {
    const d = mkdtempSync(join(tmpdir(), 'openarena-robot-sw-'));
    const c = await startCore({ dataDir: join(d, 'data'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'sw', program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true });
    inHouseEvent(c);
    const body = { value: 'test', reason: 'Bench session.', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true };
    const off = await c.robot.act('setting', body);
    expect(!off.ok && off.says).toMatch(/experimental and unverified. An admin must turn on the unverified switch/);
    await c.machine.update({ experimental: { ...c.machine.settings.experimental, ftcRobotControlUnverified: true } });
    // OpenArena ships with no codes, so nothing turns robot control on until the admin code is set.
    const noCode = await c.robot.act('setting', body);
    expect(!noCode.ok && noCode.says).toMatch(/No admin code is set/);
    expect(c.robot.view().adminCodeReady).toBe(false);
    await c.close();
    rmSync(d, { recursive: true, force: true });
  });

  it('refuses to turn robot control on while the admin code is still 2027, and Stop All still works', async () => {
    const d = mkdtempSync(join(tmpdir(), 'openarena-robot-default-'));
    const c = await startCore({ dataDir: join(d, 'data'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'default-code', program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true });
    inHouseEvent(c);
    const says = 'Robot control cannot be turned on while the admin code is the default, 2027. Change the admin code on the Roles and access page first.';
    const admin = new Device(() => `http://127.0.0.1:${c.port}`);
    expect((await admin.post('/api/wizard/admin-code', { code: '2027', confirm: '2027' })).status).toBe(200);
    const flip = (adminCode: string) => admin.post('/api/settings/experimental', { ftcRobotControlUnverified: true, acknowledgeUnverified: true, adminCode });
    const refused = await flip('2027');
    expect(refused.status).toBe(409);
    expect(refused.body.says).toBe(says);
    expect(c.machine.settings.experimental.ftcRobotControlUnverified).toBe(false);
    // With the machine switch already on (an older setup), the event's own switch refuses too.
    await c.machine.update({ experimental: { ...c.machine.settings.experimental, ftcRobotControlUnverified: true } });
    const body = { transport: 'sim', reason: 'Bench session.', acknowledgeUnverified: true, fieldLeadConfirmed: true };
    for (const value of ['test', 'on']) expect((await c.robot.act('setting', { ...body, value, adminCode: '2027' })).ok).toBe(false);
    expect(await c.robot.act('setting', { ...body, value: 'test', adminCode: '2027' })).toMatchObject({ ok: false, says });
    expect(c.robot.view().says).toContain(says);
    expect((await c.robot.act('stop-all', {})).ok).toBe(true);
    expect((await c.robot.act('setting', { value: 'off' })).ok).toBe(true);
    expect((await admin.post('/api/codes/change', { code: CODE, confirm: CODE, adminCode: '2027' })).status).toBe(200);
    expect((await flip(CODE)).status).toBe(200);
    expect((await c.robot.act('setting', { ...body, value: 'test', adminCode: CODE })).ok).toBe(true);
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

describe('robot control and the one admin code', () => {
  const BODY = { value: 'test', transport: 'sim', reason: 'Bench session.', acknowledgeUnverified: true, fieldLeadConfirmed: true };
  let d: string;
  let c: RunningCore;
  let admin: Device;
  const device = () => new Device(() => `http://127.0.0.1:${c.port}`);

  beforeEach(async () => {
    d = mkdtempSync(join(tmpdir(), 'openarena-robot-code-'));
    c = await startCore({ dataDir: join(d, 'data'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'one-code', program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true });
    inHouseEvent(c);
    admin = device();
    expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
    expect((await admin.post('/api/settings/experimental', { ftcRobotControlUnverified: true, acknowledgeUnverified: true, adminCode: CODE })).status).toBe(200);
  });
  afterEach(async () => {
    await c.close();
    rmSync(d, { recursive: true, force: true });
  });

  it('refuses 2027 as the admin code while robot control is on, for this event or this computer', async () => {
    const change = (code: string, adminCode: string) => admin.post('/api/codes/change', { code, confirm: code, adminCode });
    const says = 'The admin code cannot be 2027 while robot control is on. Choose another code, or turn robot control off on the Settings page first.';
    expect((await admin.post('/api/robot/setting', { ...BODY, adminCode: CODE })).status).toBe(200);
    expect(await change('2027', CODE)).toMatchObject({ status: 409, body: { says } });
    expect((await admin.get('/api/desk')).body.adminCode.isDefault).toBe(false);
    expect(c.state().robot.setting.value).toBe('test');
    // Another code is fine while it is on.
    expect((await change('gear-garden-41', CODE)).status).toBe(200);
    // Off for this event only: another event on this computer may still have it on.
    expect((await admin.post('/api/robot/setting', { value: 'off' })).status).toBe(200);
    expect(await change('2027', 'gear-garden-41')).toMatchObject({ status: 409, body: { says } });
    expect((await admin.post('/api/settings/experimental', { ftcRobotControlUnverified: false })).status).toBe(200);
    expect((await change('2027', 'gear-garden-41')).status).toBe(200);
  });

  it('refuses a code that is easy to guess for robot control, and keeps it for an ordinary event', async () => {
    const change = (code: string, adminCode: string) => admin.post('/api/codes/change', { code, confirm: `${code} `, adminCode });
    expect(await change(' 2027', CODE)).toMatchObject({ status: 409, body: { says: expect.stringMatching(/cannot be 2027 while robot control is on/) } });
    expect(await change('robot1', CODE)).toMatchObject({ status: 409, body: { says: 'That code is too easy to guess while robot control is on. Use at least 8 characters, and more than a common word with numbers, or turn robot control off on the Settings page first.' } });
    expect(await change('123123', CODE)).toMatchObject({ status: 409 });
    expect((await admin.post('/api/settings/experimental', { ftcRobotControlUnverified: false })).status).toBe(200);
    expect((await change('robot1', CODE)).status).toBe(200);
    const flip = await admin.post('/api/settings/experimental', { ftcRobotControlUnverified: true, acknowledgeUnverified: true, adminCode: 'robot1' });
    expect(flip).toMatchObject({ status: 409, body: { says: 'Robot control needs an admin code that is hard to guess. Use at least 8 characters, and more than a common word with numbers. Change it on the Roles and access page first.' } });
    // An older setup that has the switch on.
    await c.machine.update({ experimental: { ...c.machine.settings.experimental, ftcRobotControlUnverified: true } });
    expect(await admin.post('/api/robot/setting', { ...BODY, adminCode: 'robot1' })).toMatchObject({ status: 409, body: { says: expect.stringMatching(/hard to guess/) } });
    expect(c.robot.view().setting.value).toBe('off');
  });

  it('never locks a device out for wrong codes at sign-in or at robot control', async () => {
    const guest = device();
    await guest.get('/api/desk');
    for (let i = 0; i < 4; i += 1) expect((await guest.post('/api/session', { role: 'scorer', code: 'wrong-code-1' })).status).toBe(403);
    for (let i = 0; i < 4; i += 1) expect(await guest.post('/api/robot/setting', { ...BODY, adminCode: 'wrong-code-1' })).toMatchObject({ status: 403, body: { says: 'That code is not right. Check the code and try again.' } });
    expect((await guest.post('/api/robot/setting', { ...BODY, adminCode: CODE })).status).toBe(200);
  }, 20_000);
});

describe('robot timing from the season pack', () => {
  it('reads AUTO, transition, and TELEOP lengths from the pack periods', async () => {
    const { BUILTIN } = await import('../src/packs.js');
    const { matchTimingFromPack } = await import('../src/robot.js');
    expect(matchTimingFromPack(BUILTIN.packs['demo-fictional-ftc']!)).toEqual({ autoLengthMs: 30_000, transitionMs: 8_000, teleopLengthMs: 120_000 });
    expect(matchTimingFromPack({ periods: [{ id: 'play', label: 'Play', startSec: 0, endSec: 60, robotPhase: null }] } as never)).toBeNull();
  });
});

describe('safe close, the bench run slot, and the hub time zone', () => {
  type Appended = { type: string; visibility: string; data: Record<string, unknown> };

  /** A standalone service over a ready event, with one match in the given state; match.aborted moves it. */
  async function standalone(opts: { matchState?: 'running' | 'loaded' | null; timeZone?: string; openUdp?: boolean } = {}) {
    const { RobotService } = await import('../src/robot.js');
    const { initialState } = await import('@openarena/domain');
    const { FakeClock, SimNet } = await import('@openarena/robocol');
    const { wizardCompletedAt: _w, ...blank } = blankEvent();
    const base = initialState();
    const matches = { ...base.matches, byKey: {} as Record<string, unknown> };
    if (opts.matchState) matches.byKey.qm1 = { match: { matchKey: 'qm1' }, state: opts.matchState, isReplay: false, period: null, startedAt: null };
    const state = { ...base, matches, event: { ...base.event, settings: { ...blank, programId: 'ftc' } as EventSettings }, mode: { ...base.mode, fieldMode: 'allInOne' as const, official: false } } as never as ReturnType<typeof initialState>;
    const log: Appended[] = [];
    const net = new SimNet(new FakeClock());
    const svc = new RobotService({
      program: () => 'ftc',
      eventKey: () => 'close',
      append: (input) => {
        const e = input as unknown as Appended;
        log.push(e);
        if (e.type === 'match.aborted') (matches.byKey[e.data.matchKey as string] as { state: string }).state = 'aborted';
        return undefined;
      },
      getState: () => state,
      programAllowsFtcDs: () => true,
      verifyAdminCode: adminCodeVerifierFor(CODE),
      manualLoop: true,
      ...(opts.timeZone ? { timeZone: () => opts.timeZone! } : {}),
      interfaces: () => ({ wifi: [{ address: '192.168.43.5', family: 'IPv4', internal: false } as never] }),
      openUdp: async (local) => net.endpoint(local.address, local.port),
    });
    return { svc, log, matches };
  }
  const onBody = (transport: 'sim' | 'udp') => ({ value: 'test', transport, reason: 'Bench session.', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true, team: '1001' });
  const FL = { roles: ['fieldLead' as const], label: 'fieldLead' };

  /** A fake bench run: running until stopped, and confirming its STOP when asked to. */
  function fakeBench(confirms = true) {
    const calls: string[] = [];
    let running = true;
    let closed = false;
    const slot = {
      running: () => running && (confirms || !closed),
      stopAll: (byRole: string) => {
        calls.push(`stop:${byRole}`);
        if (confirms) running = false;
        return true;
      },
      stopConfirmed: () => confirms && !running,
      close: () => {
        closed = true;
        running = false;
        calls.push('close');
      },
    };
    return { slot, calls, isClosed: () => closed };
  }

  it('tells the hub this computer\'s time zone, never the link\'s UTC default', async () => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // Mode D practice (udp) needs an open bench gate; bench.test.ts checks its time zone.
    for (const transport of ['sim'] as const) {
      const { svc } = await standalone();
      expect((await svc.act('setting', onBody(transport))).ok).toBe(true);
      const link = (svc as unknown as { engine: { controller: { link: { tz: string } } } }).engine.controller.link;
      expect(link.tz).toBe(tz);
      svc.shutdown();
      const fixed = await standalone({ timeZone: 'America/Chicago' });
      expect((await fixed.svc.act('setting', onBody(transport))).ok).toBe(true);
      expect((fixed.svc as unknown as { engine: { controller: { link: { tz: string } } } }).engine.controller.link.tz).toBe('America/Chicago');
      // Robot control is on, but nothing drives a robot.
      expect([fixed.svc.active(), fixed.svc.driving()]).toEqual([true, false]);
      fixed.svc.shutdown();
    }
  });

  it('Stop All, Disable, and team STOP reach a running bench run first, with no session and no engine', async () => {
    const { svc, log } = await standalone();
    for (const action of ['disable', 'team-stop', 'stop-all']) {
      const b = fakeBench();
      svc.setBenchRun(b.slot);
      expect(svc.active()).toBe(true);
      const r = await svc.act(action, {});
      expect(r.ok, action).toBe(true);
      expect(b.calls[0], action).toBe('stop:loopback');
      expect(svc.active(), action).toBe(false);
      if (action === 'stop-all') {
        expect(r.ok && r.stops).toEqual([expect.objectContaining({ station: 'bench', queued: true })]);
        expect(log.filter((e) => e.type === 'desk.robot.stopAll').at(-1)).toMatchObject({ visibility: 'private', data: { matchKey: null, byRole: 'loopback' } });
      }
    }
    // With no bench run and no engine, Disable and team STOP still answer with the reason.
    expect(await svc.act('disable', {})).toMatchObject({ ok: false, says: 'There is no robot connected to disable.' });
    svc.shutdown();
  });

  it('the bench Disable route answers 200 with no session and stops the run', async () => {
    const b = fakeBench();
    core.robot.setBenchRun(b.slot);
    const r = await post('disable', {}, {}, null);
    expect(r.status).toBe(200);
    expect(b.calls).toEqual(['stop:loopback']);
    expect(core.robot.active()).toBe(false);
    core.robot.setBenchRun(null);
  });

  it('Stop All keeps via only when it is the desk key', async () => {
    const { svc, log } = await standalone();
    await svc.act('stop-all', { via: 'desktopKey' });
    expect(log.at(-1)!.data).toEqual({ matchKey: null, byRole: 'loopback', via: 'desktopKey' });
    await svc.act('stop-all', { via: 'rocket' });
    expect(log.at(-1)!.data).toEqual({ matchKey: null, byRole: 'loopback' });
  });

  it('quit and restart leave a running match for the match timer, and log nothing when no robot is active', async () => {
    const { svc, log, matches } = await standalone({ matchState: 'running' });
    expect(svc.active()).toBe(false);
    expect(await svc.stopForClose({ abortMatches: false })).toEqual({ robotStop: 'none', matchesAborted: [] });
    expect(log).toEqual([]);
    expect((matches.byKey.qm1 as { state: string }).state).toBe('running');
  });

  it('an event switch runs Stop All first and aborts a running match even with no robot', async () => {
    const { svc, log } = await standalone({ matchState: 'running' });
    const admin = { roles: ['admin' as const], label: 'admin' };
    expect(await svc.stopForClose({ abortMatches: true, actor: admin })).toEqual({ robotStop: 'none', matchesAborted: ['qm1'] });
    expect(log.map((e) => e.type)).toEqual(['desk.robot.stopAll', 'match.aborted']);
    expect(log[0]!.data).toMatchObject({ byRole: 'admin' });
    const idle = await standalone({ matchState: 'loaded' });
    expect(await idle.svc.stopForClose({ abortMatches: true })).toEqual({ robotStop: 'none', matchesAborted: [] });
    expect(idle.log).toEqual([]);
  });

  it('with the simulator running a match, close sends STOP, turns robot control off, and the robot confirms', async () => {
    const { svc, log, matches } = await standalone({ matchState: 'running' });
    expect((await svc.act('setting', onBody('sim'))).ok).toBe(true);
    const world = (svc as unknown as { engine: { world: { run(ms: number): void } } }).engine.world;
    world.run(3000);
    expect((await svc.act('new-match', { matchKey: 'qm1' }, FL)).ok).toBe(true);
    await svc.act('on-field', {}, FL);
    await svc.act('init-auto', { name: 'Auto Near' }, FL);
    world.run(500);
    await svc.act('go', {}, FL);
    world.run(1000);
    expect(svc.view().stations[0]!.opMode).toEqual({ name: 'Auto Near', state: 'running' });
    expect(svc.active()).toBe(true);
    const r = await svc.stopForClose({ abortMatches: false });
    expect(r).toEqual({ robotStop: 'confirmed', matchesAborted: [] });
    expect(svc.active()).toBe(false);
    const types = log.map((e) => e.type);
    expect(types.indexOf('desk.robot.stopAll')).toBeGreaterThan(-1);
    expect(types.indexOf('desk.robot.stopAll')).toBeLessThan(types.lastIndexOf('desk.robot.setting'));
    expect(log.filter((e) => e.type === 'desk.robot.setting').at(-1)!.data).toMatchObject({ value: 'off', reason: 'OpenArena stopped or restarted.' });
    expect(types).not.toContain('match.aborted');
    expect((matches.byKey.qm1 as { state: string }).state).toBe('running');
    svc.shutdown();
  });

  it('a bench run is stopped and closed on close; one that never confirms is unconfirmed within the limit', async () => {
    const { svc } = await standalone();
    const good = fakeBench(true);
    svc.setBenchRun(good.slot);
    expect(await svc.stopForClose({ abortMatches: false })).toEqual({ robotStop: 'confirmed', matchesAborted: [] });
    expect(good.calls).toEqual(['stop:loopback', 'close']);
    const bad = fakeBench(false);
    svc.setBenchRun(bad.slot);
    const started = Date.now();
    expect(await svc.stopForClose({ abortMatches: true, maxMs: 200 })).toEqual({ robotStop: 'unconfirmed', matchesAborted: [] });
    expect(Date.now() - started).toBeLessThan(1500);
    svc.shutdown();
    expect(bad.isClosed()).toBe(true);
    expect(svc.active()).toBe(false);
  });
});
