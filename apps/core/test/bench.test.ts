import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BENCH_RULES, benchGateVariants, benchTest, benchVariant, blankEvent, initialState, type BenchResultRecord, type EventSettings } from '@openarena/domain';
import { FakeClock, SimNet } from '@openarena/robocol';
import { adminCodeVerifierFor, robotBuildVersion, RobotService } from '../src/robot.js';
import type { BenchStore } from '../src/bench/store.js';
import type { WifiInfo } from '../src/bench/wifi.js';

const CODE = 'bench-only-test-code-7319';
const FL = { roles: ['fieldLead' as const], label: 'fieldLead' };
const DESK = { roles: ['desk' as const], label: 'desk' };
const BSSID = 'aa:bb:cc:dd:ee:01';
const VERSION = 'test+robot.abc';
const dirs: string[] = [];

afterEach(async () => {
  // The last file of a run may still be on its way to the disk.
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

type Appended = { type: string; data: Record<string, unknown> };

function service(opts: { wifi?: Partial<WifiInfo> | null; gate?: { experimental: boolean; set: boolean; isDefault: boolean; easy: boolean } } = {}) {
  const machineDir = mkdtempSync(join(tmpdir(), 'openarena-bench-'));
  dirs.push(machineDir);
  const { wizardCompletedAt: _w, ...blank } = blankEvent();
  const base = initialState();
  const state = { ...base, event: { ...base.event, settings: { ...blank, programId: 'ftc' } as EventSettings }, mode: { ...base.mode, fieldMode: 'allInOne' as const, official: false } };
  const log: Appended[] = [];
  const bound: string[] = [];
  const net = new SimNet(new FakeClock());
  const wifi = {
    current: opts.wifi === undefined ? ({ hidden: false, state: 'connected', ssid: 'GW-Bench-1', bssid: BSSID, channel: 149, band: 5, radioType: '802.11ac' } as WifiInfo) : (opts.wifi as WifiInfo | null),
    /** When set, every Wi-Fi read waits on it, as a slow netsh would. */
    hold: null as Promise<void> | null,
  };
  const svc = new RobotService({
    program: () => 'ftc',
    eventKey: () => 'bench',
    append: (input) => {
      const e = input as unknown as Appended & { type: string };
      log.push(e);
      // The setting slice, as the reducer would keep it.
      if (e.type === 'desk.robot.setting') {
        const d = e.data as { value: 'off' | 'test'; transport: 'sim' | 'udp' | null; acknowledgedUnverified: boolean; purpose?: 'bench' | 'practice' };
        state.robot = { ...state.robot, setting: { value: d.value, transport: d.transport, acknowledgedUnverified: d.acknowledgedUnverified, changedAt: 'now', ...(d.purpose ? { purpose: d.purpose } : {}) } };
      }
      return undefined;
    },
    getState: () => state as never,
    programAllowsFtcDs: () => true,
    verifyAdminCode: adminCodeVerifierFor(CODE),
    ...(opts.gate ? { experimentalOn: () => opts.gate!.experimental, adminCodeSet: () => opts.gate!.set, adminCodeIsDefault: () => opts.gate!.isDefault, adminCodeTooEasy: () => opts.gate!.easy } : {}),
    manualLoop: true,
    timeZone: () => 'America/Chicago',
    interfaces: () => ({ wifi: [{ address: '192.168.43.5', family: 'IPv4', internal: false } as never] }),
    openUdp: async (local) => {
      bound.push(local.address);
      return net.endpoint(local.address, local.port);
    },
    machineDir,
    openArenaVersion: () => VERSION,
    readWifi: async () => {
      if (wifi.hold) await wifi.hold;
      return wifi.current ? { ...wifi.current } : null;
    },
  });
  return { svc, log, bound, wifi, machineDir, state };
}

const on = (transport: 'sim' | 'udp', extra: Record<string, unknown> = {}) => ({ value: 'test', transport, reason: 'Bench session.', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true, team: '1001', ...extra });

function pumpUntil(svc: RobotService, pred: () => boolean, maxMs = 120_000): boolean {
  let now = 1_000_000;
  for (let t = 0; t < maxMs; t += 250) {
    now += 250;
    svc.pump(now);
    if (pred()) return true;
  }
  return pred();
}

/** The bench store the service itself uses: it keeps what it read. */
const storeOf = (svc: RobotService): BenchStore => (svc as unknown as { benchSvc: { store: BenchStore } }).benchSvc.store;

/** Writes a passing record for every gate variant with the full plan, as people would after a full bench. */
async function passEverything(svc: RobotService, hubKey: string, over: Partial<BenchResultRecord> = {}): Promise<void> {
  const store = storeOf(svc);
  const hub = store.hub(hubKey)!;
  for (const g of benchGateVariants()) {
    const v = benchVariant(benchTest(g.test)!, g.variant)!;
    await store.appendResult(hubKey, {
      at: new Date().toISOString(),
      test: g.test,
      variant: g.variant,
      result: 'pass',
      measured: {},
      notes: '',
      runId: null,
      trials: v.plan,
      planTrials: v.plan,
      sdk: hub.sdk,
      robocolVersion: hub.robocolVersion,
      rcAppVersion: hub.rcAppVersion,
      bssid: hub.bssid,
      openArenaVersion: VERSION,
      byRole: 'fieldLead',
      ...over,
    });
  }
}

/** Fills the hub card's versions, as a B2 run on that hub would. */
async function b2Read(svc: RobotService, hubKey: string): Promise<void> {
  const store = storeOf(svc);
  await store.saveHub({ ...store.hub(hubKey)!, sdk: '11.0, built June 2025', robocolVersion: 124 });
}

async function saveHubWithRules(svc: RobotService): Promise<string> {
  expect((await svc.act('bench-hub', { label: 'GW hub 1', serial: 'DQ1234', rcAppVersion: '11.0' }, FL)).ok).toBe(true);
  const hubKey = svc.view().bench!.hub!.hubKey;
  expect((await svc.act('bench-rules', { items: BENCH_RULES.map((r) => r.id) }, FL)).ok).toBe(true);
  return hubKey;
}

describe('every bench start is checked', () => {
  const open = () => ({ experimental: true, set: true, isDefault: false, easy: false });
  const shut: Array<[string, Partial<ReturnType<typeof open>>, RegExp]> = [
    ['the experimental switch is off', { experimental: false }, /experimental switch in Settings is off/],
    ['no admin code is set', { set: false }, /No admin code is set/],
    ['the admin code is 2027', { isDefault: true }, /the default, 2027/],
    ['the admin code is easy to guess', { easy: true }, /hard to guess/],
  ];

  it.each(shut)('refuses on the simulator and on a hub when %s, and nothing is opened', async (_why, patch, says) => {
    for (const transport of ['sim', 'udp'] as const) {
      const gate = open();
      const { svc, bound } = service({ gate });
      expect((await svc.act('setting', on(transport))).ok).toBe(true);
      if (transport === 'udp') await saveHubWithRules(svc);
      Object.assign(gate, patch);
      expect(await svc.act('bench-start', { test: 'B2', variant: '' }, FL)).toMatchObject({ ok: false, says: expect.stringMatching(says) });
      if (transport === 'sim') expect(await svc.act('new-match', { matchKey: 'P1' }, FL)).toMatchObject({ ok: false, says: expect.stringMatching(says) });
      expect(bound).toEqual([]);
      expect(svc.benchRunning()).toBe(false);
      // Stops never wait on any of it.
      expect((await svc.act('stop-all', {}, DESK)).ok).toBe(true);
      expect((await svc.act('bench-abort', {}, DESK)).ok).toBe(true);
      Object.assign(gate, open());
      expect((await svc.act('bench-start', { test: 'B2', variant: '' }, FL)).ok).toBe(true);
      svc.shutdown();
    }
  });

  it('what an earlier run, a backup, or another event left in the log never counts as on', async () => {
    for (const setting of [{ transport: 'udp', purpose: 'bench' }, { transport: 'sim' }]) {
      const { svc, state, log, bound } = service({ gate: open() });
      state.robot = { ...state.robot, setting: { value: 'test', acknowledgedUnverified: true, changedAt: 'before', ...setting } as never };
      await saveHubWithRules(svc);
      expect((await svc.act('bench-start', { test: 'B2', variant: '' }, FL)).ok).toBe(false);
      expect(svc.view().setting.value).toBe('off');
      svc.turnOffAtStart();
      expect(log.filter((e) => e.type === 'desk.robot.setting').map((e) => e.data)).toEqual([expect.objectContaining({ value: 'off', byRole: 'core' })]);
      expect((await svc.act('bench-start', { test: 'B2', variant: '' }, FL)).ok).toBe(false);
      expect(bound).toEqual([]);
      svc.shutdown();
    }
  });

  it('a stop while a bench test is starting wins, and no socket opens', async () => {
    const { svc, wifi, bound } = service({ gate: open() });
    expect((await svc.act('setting', on('udp'))).ok).toBe(true);
    await saveHubWithRules(svc);
    let release: () => void = () => {};
    wifi.hold = new Promise<void>((r) => (release = r));
    const starting = svc.act('bench-start', { test: 'B2', variant: '' }, FL);
    await new Promise((r) => setTimeout(r, 5));
    expect((await svc.act('stop-all', {}, DESK)).ok).toBe(true);
    release();
    expect(await starting).toMatchObject({ ok: false, says: expect.stringMatching(/stopped or turned off while the bench test was starting/) });
    expect(bound).toEqual([]);
    expect(svc.benchRunning()).toBe(false);
    svc.shutdown();
  });
});

describe('bench tests in the core', () => {
  it('the build version carries the robot code digest', () => {
    expect(robotBuildVersion('0.9.0')).toBe('0.9.0+robot.dev');
  });

  it('Mode D defaults to bench tests: no engine and no socket until a test runs', async () => {
    const { svc, bound, log } = service();
    expect((await svc.act('setting', on('udp'))).ok).toBe(true);
    const v = svc.view();
    expect(v.purpose).toBe('bench');
    expect(v.transport).toBeNull();
    expect(v.hub).toBeNull();
    expect(v.bench!.available).toBe(true);
    expect(bound).toEqual([]);
    expect(svc.active()).toBe(false);
    expect(log.filter((e) => e.type === 'desk.robot.setting').at(-1)!.data).toMatchObject({ purpose: 'bench' });
    expect(v.says.join(' ')).toMatch(/sends nothing to a robot until a bench test runs/);
    svc.shutdown();
  });

  it('saves the hub, refuses unticked rules and 2.4 GHz, and needs the field lead', async () => {
    const { svc, wifi, log } = service();
    await svc.act('setting', on('udp'));
    expect((await svc.act('bench-hub', { label: 'GW hub 1', serial: 'DQ1234' }, DESK))).toMatchObject({ ok: false, status: 403 });
    expect((await svc.act('bench-hub', { label: 'GW hub 1', serial: 'DQ1234', rcAppVersion: '11.0' }, FL)).ok).toBe(true);
    expect(svc.view().bench!.hub).toMatchObject({ label: 'GW hub 1', bssid: BSSID, bssidTyped: false, rcAppVersion: '11.0' });
    const partial = await svc.act('bench-rules', { items: BENCH_RULES.slice(1).map((r) => r.id) }, FL);
    expect(!partial.ok && partial.says).toMatch(/Tick every bench rule first/);
    wifi.current = { ...wifi.current!, channel: 6, band: 2.4 };
    await svc.act('bench-wifi', {}, DESK);
    const slow = await svc.act('bench-rules', { items: BENCH_RULES.map((r) => r.id) }, FL);
    expect(!slow.ok && slow.says).toMatch(/2.4 GHz/);
    wifi.current = { ...wifi.current!, channel: 149, band: 5 };
    await svc.act('bench-wifi', {}, DESK);
    expect((await svc.act('bench-rules', { items: BENCH_RULES.map((r) => r.id) }, FL)).ok).toBe(true);
    expect(svc.view().bench!.rules).toMatchObject({ valid: true });
    expect(log.some((e) => e.type === 'desk.robot.bench.rules')).toBe(true);
    svc.shutdown();
  });

  it('a typed hardware address works when Windows hides Wi-Fi details', async () => {
    const { svc } = service({ wifi: { hidden: true, state: null, ssid: null, bssid: null, channel: null, band: null, radioType: null } });
    await svc.act('setting', on('udp'));
    const bad = await svc.act('bench-hub', { label: 'GW hub 1', serial: 'DQ1234', bssidTyped: 'nope' }, FL);
    expect(!bad.ok && bad.says).toMatch(/12 hex digits/);
    expect((await svc.act('bench-hub', { label: 'GW hub 1', serial: 'DQ1234', bssidTyped: 'AA-BB-CC-DD-EE-01' }, FL)).ok).toBe(true);
    expect(svc.view().bench!.hub).toMatchObject({ bssid: BSSID, bssidTyped: true });
    svc.shutdown();
  });

  it('a bench run needs the rules, binds only the hub network address, and Stop All aborts it first', async () => {
    const { svc, bound, log, machineDir } = service();
    await svc.act('setting', on('udp'));
    expect((await svc.act('bench-hub', { label: 'GW hub 1', serial: 'DQ1234' }, FL)).ok).toBe(true);
    const early = await svc.act('bench-start', { test: 'B3', variant: '' }, FL);
    expect(!early.ok && early.says).toMatch(/Confirm the bench rules/);
    expect(bound).toEqual([]);
    expect((await svc.act('bench-rules', { items: BENCH_RULES.map((r) => r.id) }, FL)).ok).toBe(true);
    const beforeB2 = await svc.act('bench-start', { test: 'B3', variant: '', trials: 2 }, FL);
    expect(!beforeB2.ok && beforeB2.says).toMatch(/Run B2 first/);
    expect(bound).toEqual([]);
    await b2Read(svc, svc.view().bench!.hub!.hubKey);
    const manual = await svc.act('bench-start', { test: 'B0', variant: '' }, FL);
    expect(!manual.ok && manual.says).toMatch(/Enter its results by hand/);
    expect((await svc.act('bench-start', { test: 'B3', variant: '', trials: 2 }, FL)).ok).toBe(true);
    expect(bound).toEqual(['192.168.43.5']);
    expect(svc.active()).toBe(true);
    expect(svc.driving()).toBe(true);
    expect(svc.view().bench!.run).toMatchObject({ test: 'B3', running: true });
    const twice = await svc.act('bench-start', { test: 'B3', variant: '' }, FL);
    expect(!twice.ok && twice.says).toMatch(/A bench test is running/);
    // Stop All from a desk session, with no engine: the bench run stops first.
    const stop = await svc.act('stop-all', {}, DESK);
    expect(stop.ok).toBe(true);
    expect(log.filter((e) => e.type === 'desk.robot.stopAll').at(-1)!.data).toMatchObject({ byRole: 'desk' });
    pumpUntil(svc, () => !svc.active(), 10_000);
    expect(svc.active()).toBe(false);
    expect(svc.driving()).toBe(false);
    expect(svc.view().bench!.lastRun).toMatchObject({ test: 'B3', aborted: true });
    svc.shutdown();
  });

  it('a run and its rules refuse a computer that is on another hub', async () => {
    const { svc, wifi, machineDir, bound } = service();
    await svc.act('setting', on('udp'));
    const hubKey = await saveHubWithRules(svc);
    await b2Read(svc, hubKey);
    wifi.current = { ...wifi.current!, bssid: 'aa:bb:cc:dd:ee:02' };
    const start = await svc.act('bench-start', { test: 'B3', variant: '', trials: 2 }, FL);
    expect(!start.ok && start.says).toMatch(/different hub/);
    const rules = await svc.act('bench-rules', { items: BENCH_RULES.map((r) => r.id) }, FL);
    expect(!rules.ok && rules.says).toMatch(/different hub/);
    wifi.current = { ...wifi.current!, bssid: null };
    const unread = await svc.act('bench-start', { test: 'B3', variant: '', trials: 2 }, FL);
    expect(!unread.ok && unread.says).toMatch(/cannot read which hub/);
    expect(bound).toEqual([]);
    svc.shutdown();
  });

  it('Disable and Team STOP reach a running bench run with no engine and no sign in', async () => {
    const { svc, machineDir } = service();
    await svc.act('setting', on('udp'));
    const hubKey = await saveHubWithRules(svc);
    await b2Read(svc, hubKey);
    for (const action of ['disable', 'team-stop']) {
      expect((await svc.act('bench-start', { test: 'B3', variant: '', trials: 2 }, FL)).ok, action).toBe(true);
      expect(svc.active()).toBe(true);
      expect(await svc.act(action, {}, { roles: [], label: 'anyone' }), action).toMatchObject({ ok: true });
      expect(svc.view().bench!.run, action).toMatchObject({ aborted: true });
      expect(pumpUntil(svc, () => !svc.active(), 10_000), action).toBe(true);
    }
    svc.shutdown();
  });

  it('bench-abort and the stop marks need no sign in', async () => {
    const { svc } = service();
    await svc.act('setting', on('sim'));
    expect((await svc.act('bench-start', { test: 'B3', variant: '', trials: 2 }, FL)).ok).toBe(true);
    expect((await svc.act('bench-mark', { mark: 'go' }, DESK))).toMatchObject({ ok: false, status: 403 });
    // The stop press is never gated: B3 is not waiting for it, so the run says so, but it is not a sign-in refusal.
    expect((await svc.act('bench-mark', { mark: 'stop' }, DESK))).not.toMatchObject({ status: 403 });
    expect((await svc.act('bench-abort', {}, { roles: [], label: 'anyone' })).ok).toBe(true);
    pumpUntil(svc, () => !svc.view().bench!.run, 10_000);
    expect(svc.view().bench!.lastRun).toMatchObject({ aborted: true });
    svc.shutdown();
  });

  it('on the simulator a run finishes, shows in the hub panel, and Pass needs the full plan', async () => {
    const { svc, log } = service();
    await svc.act('setting', on('sim'));
    expect(svc.view().bench).toMatchObject({ available: true, sim: true, hub: { hubKey: 'simulator' } });
    expect((await svc.act('bench-start', { test: 'B3', variant: '', trials: 2 }, FL)).ok).toBe(true);
    pumpUntil(svc, () => svc.view().hub?.source === 'bench' && svc.view().hub?.link.state === 'paired', 10_000);
    expect(svc.view().hub).toMatchObject({ source: 'bench', transport: 'sim', hubAddress: '192.168.43.1' });
    expect(pumpUntil(svc, () => svc.view().bench!.run === null)).toBe(true);
    const last = svc.view().bench!.lastRun!;
    expect(last).toMatchObject({ test: 'B3', aborted: false });
    expect(last.measured.initAcks).toBe(2);
    const pass = await svc.act('bench-result', { test: 'B3', variant: '', result: 'pass', runId: last.runId, measured: { nothingMoved: true } }, FL);
    expect(!pass.ok && pass.says).toMatch(/Pass is refused/);
    expect(!pass.ok && pass.says).toMatch(/50/);
    expect((await svc.act('bench-result', { test: 'B3', variant: '', result: 'fail', runId: last.runId, notes: 'Short run on the simulator.' }, FL)).ok).toBe(true);
    const rec = log.filter((e) => e.type === 'desk.robot.bench.result').at(-1)!.data;
    expect(rec).toMatchObject({ hubKey: 'simulator', test: 'B3', result: 'fail', trials: 2, planTrials: 50 });
    expect(svc.view().bench!.tests.find((t) => t.test === 'B3')!.status).toBe('fail');
    // Simulator results never open the gate.
    expect(svc.view().gate!.open).toBe(false);
    svc.shutdown();
  });

  it('notes are capped, and a hand entry cannot pass an automated test', async () => {
    const { svc, machineDir } = service();
    await svc.act('setting', on('udp'));
    const hubKey = await saveHubWithRules(svc);
    const early = await svc.act('bench-result', { test: 'B0', variant: '', result: 'fail', notes: 'Before B2.' }, FL);
    expect(!early.ok && early.says).toMatch(/Run B2 first/);
    await b2Read(svc, hubKey);
    const long = await svc.act('bench-result', { test: 'B0', variant: '', result: 'fail', notes: 'x'.repeat(501) }, FL);
    expect(!long.ok && long.says).toMatch(/500 characters/);
    const auto = await svc.act('bench-result', { test: 'B3', variant: '', result: 'pass', trials: 50 }, FL);
    expect(!auto.ok && auto.says).toMatch(/OpenArena runs B3/);
    svc.shutdown();
  });

  it('the report has the unverified label, the hub, and no password', async () => {
    const { svc } = service();
    await svc.act('setting', on('udp'));
    await saveHubWithRules(svc);
    const r = await svc.act('bench-report', {}, FL);
    expect(r.ok).toBe(true);
    const text = (r as { report: { name: string; text: string } }).report.text;
    expect(text).toMatch(/experimental and unverified/i);
    expect(text).toMatch(/GW hub 1/);
    expect(text).not.toMatch(/password\s*:/i);
    expect(text).not.toMatch(/[\u2013\u2014]/);
    const json = await svc.act('bench-report', { format: 'json' }, FL);
    expect(JSON.parse((json as { report: { text: string } }).report.text)).toMatchObject({ hub: { label: 'GW hub 1' } });
    svc.shutdown();
  });

  it('practice is refused while the gate is locked, and opens for that hub only', async () => {
    const { svc, wifi, machineDir, bound } = service();
    await svc.act('setting', on('udp'));
    const hubKey = await saveHubWithRules(svc);
    const locked = await svc.act('setting', on('udp', { purpose: 'practice' }));
    expect(!locked.ok && locked.says).toMatch(/Practice matches with this hub are locked/);
    expect(bound).toEqual([]);
    await passEverything(svc, hubKey);
    expect(svc.view().gate).toMatchObject({ open: true });
    expect(svc.view().benchTestsPending).not.toContain('B3');
    expect((await svc.act('setting', on('udp', { purpose: 'practice' }))).ok).toBe(true);
    expect(svc.view().purpose).toBe('practice');
    expect(bound).toEqual(['192.168.43.5']);
    expect((await svc.act('new-match', { matchKey: 'P1' }, FL)).ok).toBe(true);
    // Another hub: every action that can start a robot is refused; Stop All still runs.
    wifi.current = { ...wifi.current!, bssid: 'aa:bb:cc:dd:ee:02' };
    await svc.act('bench-wifi', {}, DESK);
    for (const action of ['on-field', 'init-auto', 'go', 'team-init']) {
      const r = await svc.act(action, { name: 'GW Bench Auto' }, FL);
      expect(!r.ok && r.says, action).toMatch(/different hub/);
    }
    expect((await svc.act('stop-all', {}, DESK)).ok).toBe(true);
    expect((await svc.act('team-stop', {}, DESK)).ok).toBe(true);
    svc.shutdown();
  });

  it('a computer that moves to another hub in AUTO sends no start of its own any more', async () => {
    const { svc, wifi } = service();
    await svc.act('setting', on('udp'));
    await passEverything(svc, await saveHubWithRules(svc));
    expect((await svc.act('setting', on('udp', { purpose: 'practice' }))).ok).toBe(true);
    for (const [action, body] of [['new-match', { matchKey: 'P1' }], ['on-field', {}], ['go', {}]] as const) expect((await svc.act(action, body, FL)).ok, action).toBe(true);
    const inner = svc as unknown as { benchSvc: { wifiReadTick: number }; engine: { controller: { link: { commandsBlocked: boolean } } } };
    const held = async () => {
      // The last read is 6 s old, so Windows is asked again.
      inner.benchSvc.wifiReadTick -= 6000;
      svc.pump();
      await new Promise((r) => setTimeout(r, 5));
      svc.pump();
      return inner.engine.controller.link.commandsBlocked;
    };
    expect(await held()).toBe(false);
    wifi.current = { ...wifi.current!, bssid: 'aa:bb:cc:dd:ee:02' };
    expect(await held()).toBe(true);
    expect(svc.view().stations[0]!.says.join(' ')).toMatch(/Join the Wi-Fi of the right robot/);
    svc.shutdown();
  });

  it('one Wi-Fi read that names no hub cancels nothing; two in a row do, counted by reads and not by loop turns', async () => {
    const { svc, wifi } = service();
    await svc.act('setting', on('udp'));
    await passEverything(svc, await saveHubWithRules(svc));
    expect((await svc.act('setting', on('udp', { purpose: 'practice' }))).ok).toBe(true);
    for (const [action, body] of [['new-match', { matchKey: 'P1' }], ['on-field', {}], ['go', {}]] as const) expect((await svc.act(action, body, FL)).ok, action).toBe(true);
    const inner = svc as unknown as { benchSvc: { wifiReadTick: number }; engine: { controller: { link: { commandsBlocked: boolean } } } };
    const good = wifi.current!;
    const held = async (read: WifiInfo | null) => {
      wifi.current = read;
      inner.benchSvc.wifiReadTick -= 6000;
      svc.pump();
      await new Promise((r) => setTimeout(r, 5));
      for (let i = 0; i < 5; i += 1) svc.pump();
      return inner.engine.controller.link.commandsBlocked;
    };
    expect(await held(good)).toBe(false);
    expect(await held(null)).toBe(false);
    expect(await held(good)).toBe(false);
    // Connected, but Windows hides the address: it names no hub either.
    expect(await held({ ...good, bssid: null })).toBe(false);
    expect(await held(null)).toBe(true);
    svc.shutdown();
  });

  it('a stop or turn-off during the Wi-Fi read refuses the practice turn-on, and no engine is left', async () => {
    for (const stop of ['stop-all', 'off'] as const) {
      const { svc, wifi, machineDir, bound, log } = service();
      await svc.act('setting', on('udp'));
      const hubKey = await saveHubWithRules(svc);
      await passEverything(svc, hubKey);
      let release!: () => void;
      wifi.hold = new Promise<void>((r) => {
        release = r;
      });
      const pending = svc.act('setting', on('udp', { purpose: 'practice' }));
      // Let the turn-on reach its Wi-Fi read.
      await new Promise((r) => setTimeout(r, 0));
      if (stop === 'stop-all') expect((await svc.act('stop-all', {}, DESK)).ok).toBe(true);
      else expect((await svc.act('setting', { value: 'off', reason: 'Stop.' }, DESK)).ok).toBe(true);
      wifi.hold = null;
      release();
      const r = await pending;
      expect(!r.ok && r.says, stop).toMatch(/turned off or Stop All was pressed while this was being checked/);
      expect(svc.view().transport, stop).toBeNull();
      expect(svc.active(), stop).toBe(false);
      expect(bound, stop).toEqual([]);
      expect(log.filter((e) => e.type === 'desk.robot.setting').at(-1)!.data, stop).not.toMatchObject({ purpose: 'practice' });
      svc.shutdown();
    }
  });

  it('a practice press never waits on a Wi-Fi read; a stale read asks to press again', async () => {
    const { svc, wifi, machineDir } = service();
    await svc.act('setting', on('udp'));
    const hubKey = await saveHubWithRules(svc);
    await passEverything(svc, hubKey);
    expect((await svc.act('setting', on('udp', { purpose: 'practice' }))).ok).toBe(true);
    // A read that never finishes does not hold up the press while the last read is fresh.
    wifi.hold = new Promise<void>(() => undefined);
    expect((await svc.act('new-match', { matchKey: 'P1' }, FL)).ok).toBe(true);
    svc.shutdown();
  });

  it('a pass on another OpenArena build keeps the gate locked', async () => {
    const { svc, machineDir } = service();
    await svc.act('setting', on('udp'));
    const hubKey = await saveHubWithRules(svc);
    await passEverything(svc, hubKey, { openArenaVersion: 'test+robot.old' });
    const gate = svc.view().gate!;
    expect(gate.open).toBe(false);
    expect(gate.says.join(' ')).toMatch(/OpenArena changed version/);
    svc.shutdown();
  });
});

describe('a bench run and what comes after it', () => {
  const start = { test: 'B2', variant: '' };

  it.each(['stop-all', 'bench-abort'])('%s while a bench file is still saving stops the start that waits for it', async (stop) => {
    const { svc, state } = service();
    state.robot = { ...state.robot };
    expect((await svc.act('setting', on('sim'), FL)).ok).toBe(true);
    let saved = () => {};
    const bench = (svc as unknown as { benchSvc: { store: BenchStore } }).benchSvc;
    void bench.store.line.add(() => new Promise<void>((r) => (saved = r)));
    const going = svc.act('bench-start', start, FL);
    await svc.act(stop, {}, FL);
    saved();
    expect(await going).toMatchObject({ ok: false, says: expect.stringMatching(/so it did not start/) });
    expect(svc.benchRunning()).toBe(false);
  });

  it('the end of a match by a person stops the start that waits, and a bench test that runs', async () => {
    const { svc } = service();
    expect((await svc.act('setting', on('sim'), FL)).ok).toBe(true);
    let saved = () => {};
    void storeOf(svc).line.add(() => new Promise<void>((r) => (saved = r)));
    const going = svc.act('bench-start', start, FL);
    svc.stopMatch('qm1', 'desk');
    await new Promise((r) => setTimeout(r, 5));
    saved();
    expect(await going).toMatchObject({ ok: false, says: expect.stringMatching(/so it did not start/) });
    expect((await svc.act('bench-start', start, FL)).ok).toBe(true);
    expect(svc.benchRunning()).toBe(true);
    svc.stopMatch('qm1', 'desk');
    expect(pumpUntil(svc, () => !svc.benchRunning(), 10_000)).toBe(true);
    expect(svc.view().bench!.lastRun).toMatchObject({ aborted: true });
  });

  it('an emergency that is cleared again still stops the start that waits', async () => {
    const { svc } = service();
    expect((await svc.act('setting', on('sim'), FL)).ok).toBe(true);
    let saved = () => {};
    void storeOf(svc).line.add(() => new Promise<void>((r) => (saved = r)));
    const going = svc.act('bench-start', start, FL);
    svc.emergencyRaised();
    await new Promise((r) => setTimeout(r, 5));
    saved();
    expect(await going).toMatchObject({ ok: false, says: expect.stringMatching(/so it did not start/) });
    expect(svc.benchRunning()).toBe(false);
    // The same for turning robot control on again.
    expect((await svc.act('setting', { value: 'off', reason: 'Done' }, FL)).ok).toBe(true);
    const turning = svc.act('setting', on('sim'), FL);
    svc.emergencyRaised();
    expect((await turning).ok).toBe(false);
  });

  it('an emergency ends the run at once, and starts the robot no more', async () => {
    const { svc, state } = service();
    expect((await svc.act('setting', on('sim'), FL)).ok).toBe(true);
    expect((await svc.act('bench-start', { test: 'B3', variant: '', opMode: 'GW Bench Auto', trials: 50 }, FL)).ok).toBe(true);
    expect(pumpUntil(svc, () => (svc.view().bench!.run?.trial ?? 0) >= 2)).toBe(true);
    state.alerts = { ...state.alerts, emergency: { kind: 'evacuate' } } as never;
    const stop = vi.spyOn(svc as unknown as { stopBench: (by: string) => unknown }, 'stopBench');
    expect(pumpUntil(svc, () => !svc.benchRunning(), 10_000)).toBe(true);
    expect(svc.view().bench!.lastRun).toMatchObject({ aborted: true });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('counts for the hub it ran on and for no other', async () => {
    const { svc } = service();
    expect((await svc.act('setting', on('sim'), FL)).ok).toBe(true);
    const bench = (svc as unknown as { benchSvc: { lastRun: unknown; lastRunHubKey: string } }).benchSvc;
    bench.lastRun = { runId: 'B3-1', test: 'B3', variant: '', aborted: false, measured: {}, trial: 1 };
    bench.lastRunHubKey = 'another-hub';
    const r = await svc.act('bench-result', { test: 'B3', variant: '', result: 'fail', runId: 'B3-1' }, FL);
    expect(r).toMatchObject({ ok: false, says: expect.stringMatching(/not the last finished run/) });
  });

  it('an old Wi-Fi read stays old when the computer clock is set back', async () => {
    const { svc } = service();
    const bench = (svc as unknown as { benchSvc: { refreshWifi: () => Promise<unknown>; wifiAgeMs: () => number } }).benchSvc;
    await bench.refreshWifi();
    const wall = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 600_000);
    const mono = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 60_000);
    try {
      expect(bench.wifiAgeMs()).toBeGreaterThan(50_000);
    } finally {
      wall.mockRestore();
      mono.mockRestore();
    }
  });
});
