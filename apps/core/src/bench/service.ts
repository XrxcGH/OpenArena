/**
 * The bench test runner in the core: the hub under test, the bench rules,
 * one bench run at a time on its own socket, results per hub in the machine
 * folder, the report, and the gate for Mode D practice matches.
 * EXPERIMENTAL and UNVERIFIED.
 *
 * - Purpose 'bench' starts no engine and opens no socket. A run opens UDP
 *   20884 on this computer's hub network address only while it runs.
 * - Stop All, Disable, Team STOP, "Stop test", and the stop presses on the
 *   run card are never gated and never confirmed. They reach the run through
 *   RobotService's bench slot before anything else.
 * - Every other bench action needs the field lead or the admin.
 * - A person marks Pass. OpenArena's numbers can only block it.
 * - The gate reads only this computer's store, so an event switch never
 *   moves it. Simulator results never open it.
 */

import { randomUUID } from 'node:crypto';
import {
  BENCH_NOTES_MAX,
  BENCH_OPMODES,
  BENCH_RULES,
  BENCH_RULES_VALID_MS,
  SIMULATOR_HUB_KEY,
  benchFields,
  benchGate,
  benchGateVariants,
  benchLabel,
  benchPassProblems,
  benchTest,
  benchVariant,
  benchVariantStatus,
  normalizeBssid,
  type BenchGate,
  type BenchHub,
  type BenchMeasured,
  type BenchResultRecord,
  type BenchStatus,
  type BenchValue,
} from '@openarena/domain';
import { BenchRun, BenchSim, benchScript, systemClock, type BenchMark, type BenchRunView, type HubStatusView, type MatchTiming, type RobotLogEvent, type Transport } from '@openarena/robocol';
import { benchReportJson, benchReportMarkdown } from './report.js';
import { BenchStore, hubKeyFor, type BenchRulesRecord } from './store.js';
import type { WifiInfo } from './wifi.js';

/** What RobotService hands the bench. */
export interface BenchDeps {
  machineDir: string;
  /** The OpenArena build: the version plus the robot code digest, so a rebuild with robot changes re-locks the gate. */
  openArenaVersion: () => string;
  log: (e: RobotLogEvent) => void;
  timeZone: () => string;
  hubAddress: () => string | null;
  openUdp: (local: { address: string; port: number }) => Promise<Transport>;
  readWifi: () => Promise<WifiInfo | null>;
  matchTiming: () => Partial<MatchTiming> | null;
  /** Puts the run in RobotService's stop slot (or clears it). */
  setSlot: (run: BenchRun | null) => void;
  /** 'sim' or 'udp' while robot control is test with bench (or sim); null otherwise. */
  mode: () => 'sim' | 'udp' | null;
  /** Why no robot may be started now (the experimental switch, the admin code), or null. */
  refusal: () => string | null;
  /** Counts every Stop All, Disable, Team STOP, and turn-off. */
  stops: () => number;
  /** Tests: a fixed wall clock. */
  now?: () => Date;
}

export interface BenchActor {
  roles: string[];
  label: string;
}

export interface BenchTestRow {
  test: string;
  variant: string;
  label: string;
  status: BenchStatus;
  at: string | null;
  says: string[];
}

export interface BenchView {
  /** Bench tests can run now (purpose bench on Mode D, or the simulator). */
  available: boolean;
  sim: boolean;
  hubs: Array<{ hubKey: string; label: string }>;
  hub: BenchHub | null;
  wifi: (WifiInfo & { readAt: string | null }) | null;
  wifiError: string | null;
  thisComputer: string | null;
  rules: { at: string; until: string; items: string[]; valid: boolean; byRole: string } | null;
  tests: BenchTestRow[];
  run: BenchRunView | null;
  /** The last finished run, for the result form. */
  lastRun: BenchRunView | null;
  pendingTrials: string | null;
  openArenaVersion: string;
  timeZone: string;
  /** This computer's time, to compare with the hub's in B7. */
  computerTime: string;
}

export type BenchResult =
  | { ok: true; report?: { name: string; mime: string; text: string } }
  | { ok: false; status: number; says: string; signIn?: 'fieldLead' };

const STOPPED_WHILE_STARTING = 'Robot control was stopped or turned off while the bench test was starting, so it did not start.';
const NEEDS_FIELD_LEAD = 'This bench action needs the field lead. Sign in as Field lead with the admin code on this computer first.';
const WIFI_FRESH_MS = 10_000;
const B2_FIRST = 'Run B2 first. It reads the hub SDK and Robocol versions that every other result is keyed to.';

function sameBssid(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a) && Boolean(b) && a!.toLowerCase() === b!.toLowerCase();
}

function str(v: unknown, max = 80): string | null {
  return typeof v === 'string' && v.trim() !== '' && v.length <= max ? v.trim() : null;
}

export class BenchService {
  readonly store: BenchStore;
  private run: BenchRun | null = null;
  private runHubKey: string | null = null;
  /** The hub hardware address Windows read when the run started (null on the simulator). */
  private runBssid: string | null = null;
  private lastRun: BenchRunView | null = null;
  /** The hub of that run: it counts for no other. */
  private lastRunHubKey: string | null = null;
  private wifi: WifiInfo | null = null;
  private wifiReadAt: number | null = null;
  /** The same moment on the monotonic clock: a computer clock set back never makes an old read fresh. */
  private wifiReadTick = 0;
  private wifiError: string | null = null;
  private wifiReading: Promise<unknown> | null = null;
  /** Completed Wi-Fi reads in a row in which Windows named no hub. */
  private unnamedReads = 0;

  constructor(private readonly deps: BenchDeps) {
    this.store = new BenchStore(deps.machineDir);
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private sim(): boolean {
    return this.deps.mode() === 'sim';
  }

  /** The hub results are kept under: the simulator's reserved key on the simulator. */
  private hubKey(): string | null {
    return this.sim() ? SIMULATOR_HUB_KEY : this.store.selected();
  }

  private hub(): BenchHub | null {
    if (this.sim()) {
      return { hubKey: SIMULATOR_HUB_KEY, label: 'Simulator', serial: 'simulator', bssid: null, bssidTyped: false, ssid: null, rcAppVersion: null, dsAppVersion: null, robocolVersion: 124, sdk: '12.0, built September 2026', createdAt: '' };
    }
    const key = this.store.selected();
    return key ? this.store.hub(key) : null;
  }

  private results(): BenchResultRecord[] {
    const key = this.hubKey();
    return key ? this.store.results(key) : [];
  }

  /** True while a run holds a link to a hub. */
  running(): boolean {
    return this.run?.running() ?? false;
  }

  /** The hub panel's view of the running bench run's link, if any. */
  hubView(): (HubStatusView & { sim: boolean }) | null {
    const v = this.run?.hubView() ?? null;
    return v ? { ...v, sim: this.run?.sim !== null } : null;
  }

  async refreshWifi(force = false): Promise<WifiInfo | null> {
    if (!force && (this.wifiAgeMs() ?? Infinity) < WIFI_FRESH_MS) return this.wifi;
    try {
      this.wifi = await this.deps.readWifi();
      this.wifiError = this.wifi ? null : 'OpenArena could not read Wi-Fi details on this computer. Type the hub hardware address instead.';
    } catch {
      this.wifi = null;
      this.wifiError = 'OpenArena could not read Wi-Fi details on this computer. Type the hub hardware address instead.';
    }
    this.unnamedReads = this.wifi?.bssid ? 0 : this.unnamedReads + 1;
    this.wifiReadAt = Date.now();
    this.wifiReadTick = performance.now();
    return this.wifi;
  }

  /** Starts a Wi-Fi read when the cached one is stale, and never waits for it. One read at a time. */
  refreshWifiSoon(maxAgeMs = WIFI_FRESH_MS): void {
    if (this.wifiReading) return;
    if ((this.wifiAgeMs() ?? Infinity) < maxAgeMs) return;
    this.wifiReading = this.refreshWifi(true)
      .catch(() => null)
      .finally(() => {
        this.wifiReading = null;
      });
  }

  /** The last Wi-Fi read names the hub under test. False when Windows did not say. */
  onHub(): boolean {
    return sameBssid(this.wifi?.bssid, this.hub()?.bssid);
  }

  /** For a match under way: Windows names another hub, or named none twice in a row. One failed read is no reason to cancel TeleOp. */
  lostHub(): boolean {
    return this.wifi?.bssid ? !this.onHub() : this.unnamedReads >= 2;
  }

  /** How old the last Wi-Fi read is, in ms; null before the first read. */
  wifiAgeMs(): number | null {
    return this.wifiReadAt === null ? null : performance.now() - this.wifiReadTick;
  }

  /** The gate for the hub under test, from the store and what this computer reads now. */
  gateFor(live: { sdk?: string | null; robocolVersion?: number | null } = {}): BenchGate {
    const hub = this.sim() ? null : this.hub();
    return benchGate({
      hub,
      results: hub ? this.store.results(hub.hubKey) : [],
      live: { bssid: this.wifi?.bssid ?? null, ...live },
      openArenaVersion: this.deps.openArenaVersion(),
      now: this.now().getTime(),
    });
  }

  /** The selected real hub's key, for the practice setting's log. */
  selectedHubKey(): string | null {
    return this.store.selected();
  }

  /** Stop All, Disable, Team STOP: aborts the run and sends STOP. Never gated. */
  stopAll(byRole: string): boolean {
    const r = this.run;
    if (!r || !r.running()) return false;
    return r.abort(byRole);
  }

  /** Resolves once every bench file asked for is on the disk or refused. */
  saved(): Promise<void> {
    return this.store.line.empty();
  }

  /** One loop turn (RobotService's pump). */
  tick(now: number): void {
    const r = this.run;
    if (!r) return;
    r.tick(now);
    if (!r.running()) this.finish(r);
  }

  private finish(r: BenchRun): void {
    if (this.run !== r) return;
    r.close();
    const view = r.view();
    this.lastRun = view;
    const key = this.runHubKey;
    this.lastRunHubKey = key;
    if (key) {
      // The run file is a copy; the result a person saves is the record.
      this.store.saveRun(key, r.runId, { view, sends: r.sends() }).catch(() => undefined);
      // B2 reads the hub's own versions: they fill the hub card (and a change re-locks the gate).
      if (r.test === 'B2' && key !== SIMULATOR_HUB_KEY && !view.aborted) {
        const hub = this.store.hub(key);
        const robocol = typeof view.measured.robocolVersion === 'number' ? view.measured.robocolVersion : null;
        const sdk = typeof view.measured.sdk === 'string' ? view.measured.sdk : null;
        // Only when the run was on this hub: another hub's versions never land on this card.
        if (hub && robocol !== null && sdk !== null && sameBssid(this.runBssid, hub.bssid))
          this.store.saveHub({ ...hub, robocolVersion: robocol, sdk }).catch((err: Error) => console.warn(`OpenArena could not save the versions B2 read: ${err.message}`));
      }
    }
    this.run = null;
    this.runHubKey = null;
    this.runBssid = null;
    this.deps.setSlot(null);
  }

  /** Why this computer is not on the hub under test now, or null when it is. Reads Wi-Fi first. */
  private async liveHubRefusal(hub: BenchHub): Promise<string | null> {
    await this.refreshWifi(true);
    if (!hub.bssid) return 'The hub record has no hardware address. Read Wi-Fi again, or type it, and save the hub.';
    if (this.wifi?.bssid == null) return 'OpenArena cannot read which hub this computer is on. In Windows, turn on location access for desktop apps, then read Wi-Fi again.';
    if (!sameBssid(this.wifi.bssid, hub.bssid)) return 'This computer is on a different hub. The hardware address does not match the hub under test.';
    return null;
  }

  /** On a real hub, every test but B2 waits for B2's versions, so earlier results never go stale when B2 fills them in. */
  private needsB2(hub: BenchHub, testId: string): boolean {
    return !this.sim() && testId !== 'B2' && (hub.sdk === null || hub.robocolVersion === null);
  }

  close(): void {
    if (this.run) {
      this.run.abort('admin');
      this.run.close();
      this.run = null;
      this.deps.setSlot(null);
    }
  }

  private rulesValid(rules: BenchRulesRecord | null, hubKey: string): boolean {
    return rules !== null && rules.hubKey === hubKey && this.now().getTime() - Date.parse(rules.at) <= BENCH_RULES_VALID_MS && BENCH_RULES.every((r) => rules.items.includes(r.id));
  }

  private no(says: string, status = 409): BenchResult {
    return { ok: false, status, says };
  }

  async act(action: string, body: Record<string, unknown>, actor: BenchActor): Promise<BenchResult> {
    const lead = actor.roles.includes('fieldLead') || actor.roles.includes('admin');
    // Stops first: never gated.
    if (action === 'bench-abort') {
      const r = this.run;
      if (!r || !r.running()) return { ok: true };
      r.abort(actor.label);
      this.deps.log({ type: 'desk.robot.enable', data: { matchKey: `BENCH-${r.test}${r.variant}`, station: 'S1', team: null, enabled: false, reason: `Bench test stopped by ${actor.label}. STOP sent.` } });
      return { ok: true };
    }
    if (action === 'bench-mark') {
      const mark = body.mark as BenchMark;
      const r = this.run;
      if (!r) return this.no('No bench test is running.');
      if (!BenchRun.isUngated(mark) && !lead) return { ok: false, status: 403, says: NEEDS_FIELD_LEAD, signIn: 'fieldLead' };
      const blocked = BenchRun.isUngated(mark) ? null : this.deps.refusal();
      if (blocked) return this.no(blocked);
      const refused = r.mark(mark);
      return refused ? this.no(refused) : { ok: true };
    }
    if (action === 'bench-wifi') {
      await this.refreshWifi(true);
      return { ok: true };
    }
    if (!lead) return { ok: false, status: 403, says: NEEDS_FIELD_LEAD, signIn: 'fieldLead' };
    // Read before the wait: a stop that lands during it wins.
    const stops = this.deps.stops();
    // What a finished run saves is read below.
    await this.store.line.empty();
    switch (action) {
      case 'bench-hub':
        return this.saveHub(body);
      case 'bench-rules':
        return this.confirmRules(body, actor);
      case 'bench-start':
        return this.start(body, stops);
      case 'bench-result':
        return this.saveResult(body, actor);
      case 'bench-report':
        return this.report(body);
      default:
        return this.no('OpenArena does not know that bench action.', 404);
    }
  }

  private async saveHub(body: Record<string, unknown>): Promise<BenchResult> {
    if (this.sim()) return this.no('On the simulator the hub is the simulator. Switch robot control to bench tests to save a real hub.');
    const pick = str(body.select, 60);
    if (pick) {
      if (!this.store.hub(pick)) return this.no('That hub is not saved on this computer.', 404);
      await this.store.select(pick);
      return { ok: true };
    }
    const label = str(body.label, 40);
    const serial = str(body.serial, 40);
    if (!label) return this.no('Give the hub a short name you can read on it, like GW hub 1.', 400);
    if (!serial) return this.no("Type the hub's serial number from its label.", 400);
    const hubKey = hubKeyFor(serial);
    const prev = this.store.hub(hubKey);
    await this.refreshWifi();
    const typed = normalizeBssid(typeof body.bssidTyped === 'string' ? body.bssidTyped : null);
    if (typeof body.bssidTyped === 'string' && body.bssidTyped.trim() !== '' && !typed) return this.no('A hardware address is 12 hex digits, such as aa:bb:cc:dd:ee:ff.', 400);
    const read = this.wifi?.bssid ?? null;
    const hub: BenchHub = {
      hubKey,
      label,
      serial,
      bssid: read ?? typed ?? prev?.bssid ?? null,
      bssidTyped: read ? false : typed ? true : (prev?.bssidTyped ?? false),
      ssid: this.wifi?.ssid ?? prev?.ssid ?? null,
      rcAppVersion: str(body.rcAppVersion, 40) ?? prev?.rcAppVersion ?? null,
      dsAppVersion: str(body.dsAppVersion, 40) ?? prev?.dsAppVersion ?? null,
      robocolVersion: prev?.robocolVersion ?? null,
      sdk: prev?.sdk ?? null,
      createdAt: prev?.createdAt ?? this.now().toISOString(),
    };
    await this.store.saveHub(hub);
    await this.store.select(hubKey);
    return { ok: true };
  }

  private async confirmRules(body: Record<string, unknown>, actor: BenchActor): Promise<BenchResult> {
    const hub = this.hub();
    if (!hub) return this.no('Save the hub under test first.');
    const items = Array.isArray(body.items) ? body.items.filter((i): i is string => typeof i === 'string') : [];
    const missing = BENCH_RULES.filter((r) => !items.includes(r.id));
    if (missing.length > 0) return this.no(`Tick every bench rule first. Not ticked: ${missing.map((r) => r.text).join(' ')}`, 400);
    if (!this.sim()) {
      const other = await this.liveHubRefusal(hub);
      if (this.wifi?.band === 2.4) return this.no('Windows reports 2.4 GHz. Move the hub to a 5 GHz channel first.');
      if (other) return this.no(other);
    }
    const rec: BenchRulesRecord = { hubKey: hub.hubKey, at: this.now().toISOString(), items: BENCH_RULES.map((r) => r.id), byRole: actor.label };
    await this.store.saveRules(rec);
    this.deps.log({ type: 'desk.robot.bench.rules', data: { hubKey: hub.hubKey, hubLabel: hub.label, items: rec.items, byRole: actor.label } });
    return { ok: true };
  }

  private async start(body: Record<string, unknown>, stops: number): Promise<BenchResult> {
    const refused = this.deps.refusal() ?? (this.deps.stops() !== stops ? STOPPED_WHILE_STARTING : null);
    if (refused) return this.no(refused);
    const mode = this.deps.mode();
    if (!mode) return this.no('Bench tests run when robot control is set to bench tests on one hub, or to the simulator. Change it in Settings.');
    if (this.run?.running()) return this.no('A bench test is running. Press Stop test first.');
    const testId = str(body.test, 8);
    const test = testId ? benchTest(testId) : undefined;
    if (!test) return this.no('Pick a bench test.', 400);
    const variant = typeof body.variant === 'string' ? body.variant : '';
    const v = benchVariant(test, variant);
    if (!v) return this.no(`${test.id} has no variant ${variant}.`, 400);
    if (!benchScript(test.id, variant)) return this.no(`OpenArena runs nothing for ${benchLabel(test.id, variant)}. Enter its results by hand.`);
    const trialsIn = typeof body.trials === 'number' && Number.isInteger(body.trials) ? body.trials : v.plan;
    if (trialsIn < 1 || trialsIn > Math.max(200, v.plan)) return this.no('Trials is a whole number from 1 to 200.', 400);
    const opMode = str(body.opMode, 120) ?? BENCH_OPMODES.teleop;
    if (opMode.startsWith('$')) return this.no('OpenArena never INITs or STARTs a system OpMode.', 400);
    const hub = this.hub();
    if (!hub) return this.no('Save the hub under test first.');
    if (mode === 'udp' && !this.rulesValid(this.store.rules(hub.hubKey), hub.hubKey)) return this.no('Confirm the bench rules for this hub first. They hold for 2 hours.');
    if (mode === 'udp' && this.needsB2(hub, test.id)) return this.no(B2_FIRST);
    const tz = this.deps.timeZone();
    const runId = `${test.id}${variant}-${this.now().toISOString().replace(/[^0-9]/g, '').slice(0, 14)}-${randomUUID().slice(0, 6)}`;
    const match = this.deps.matchTiming();
    let run: BenchRun;
    let runBssid: string | null = null;
    if (mode === 'sim') {
      const sim = new BenchSim({ dsOn: test.id === 'B1', stopLagMs: test.id === 'B5' && variant === 'e' ? 800 : 0 });
      // A Driver Hub that is on holds the seat before the run starts.
      if (sim.dsOn) for (let t = 0; t < 3000; t += sim.stepMs) sim.stepWorld();
      run = new BenchRun({ runId, test: test.id, variant, trials: trialsIn, clock: sim.clock, transport: sim.laptop(), log: this.deps.log, tz, opMode, sim, ...(match ? { match } : {}) });
    } else {
      // The run and its results belong to the hub this computer is on, so it must be the hub under test.
      const other = await this.liveHubRefusal(hub);
      if (other) return this.no(other);
      runBssid = this.wifi?.bssid ?? null;
      const address = this.deps.hubAddress();
      if (!address) return this.no("This computer is not on a robot's hub network (192.168.43.x). Join the hub's Wi-Fi in Windows first.");
      const now = () => (this.deps.refusal() ?? (this.deps.stops() !== stops || this.deps.mode() !== mode ? STOPPED_WHILE_STARTING : null));
      const early = now();
      if (early) return this.no(early);
      let socket: Transport;
      try {
        socket = await this.deps.openUdp({ address, port: 20884 });
      } catch {
        return this.no('OpenArena could not open UDP port 20884 on this computer. Close any Driver Station software, check the firewall, and try again.');
      }
      // A stop that landed while the socket opened wins, and another start that got there first keeps its run.
      const late = now() ?? (this.run?.running() ? 'A bench test is running. Press Stop test first.' : null);
      if (late) {
        socket.close();
        return this.no(late);
      }
      run = new BenchRun({ runId, test: test.id, variant, trials: trialsIn, clock: systemClock, transport: socket, log: this.deps.log, tz, opMode, ...(match ? { match } : {}) });
    }
    this.run = run;
    this.runHubKey = hub.hubKey;
    this.runBssid = runBssid;
    this.lastRun = null;
    this.deps.setSlot(run);
    return { ok: true };
  }

  private async saveResult(body: Record<string, unknown>, actor: BenchActor): Promise<BenchResult> {
    const hub = this.hub();
    if (!hub) return this.no('Save the hub under test first.');
    const testId = str(body.test, 8);
    const test = testId ? benchTest(testId) : undefined;
    if (!test) return this.no('Pick a bench test.', 400);
    const variant = typeof body.variant === 'string' ? body.variant : '';
    const v = benchVariant(test, variant);
    if (!v) return this.no(`${test.id} has no variant ${variant}.`, 400);
    if (this.needsB2(hub, test.id)) return this.no(B2_FIRST);
    const result = body.result;
    if (result !== 'pass' && result !== 'fail' && result !== 'notRun') return this.no('The result is Pass, Fail, or Not run.', 400);
    const notes = typeof body.notes === 'string' ? body.notes.trim() : '';
    if (notes.length > BENCH_NOTES_MAX) return this.no(`Notes are ${BENCH_NOTES_MAX} characters at most.`, 400);
    const runId = str(body.runId, 80);
    const run = runId && this.lastRunHubKey === hub.hubKey && this.lastRun?.runId === runId && this.lastRun.test === test.id && this.lastRun.variant === variant ? this.lastRun : null;
    if (runId && !run) return this.no('That run is not the last finished run of this test. Run it again, or enter it by hand with no run.');
    const fromRun = run !== null && v.automated && !run.aborted;
    const inMeasured = body.measured && typeof body.measured === 'object' && !Array.isArray(body.measured) ? (body.measured as Record<string, unknown>) : {};
    const measured: BenchMeasured = {};
    for (const f of benchFields(test, variant)) {
      if (fromRun && f.source === 'auto') {
        measured[f.key] = run.measured[f.key] ?? null;
        continue;
      }
      const raw = inMeasured[f.key];
      let val: BenchValue = null;
      if (f.kind === 'yesNo') val = typeof raw === 'boolean' ? raw : null;
      else if (f.kind === 'text') val = typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 120) : null;
      else val = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null;
      measured[f.key] = val;
    }
    let trials: number | null;
    if (fromRun) trials = run.trial;
    else trials = typeof body.trials === 'number' && Number.isInteger(body.trials) && body.trials >= 0 ? body.trials : null;
    if (result === 'pass') {
      if (v.automated && !fromRun && !this.sim()) return this.no(`OpenArena runs ${benchLabel(test.id, variant)}. Run it, then save Pass from the run.`);
      const problems = benchPassProblems(test.id, variant, measured, trials);
      if (problems.length > 0) return this.no(`Pass is refused: ${problems.slice(0, 3).join(' ')}`);
    }
    const rec: BenchResultRecord = {
      at: this.now().toISOString(),
      test: test.id,
      variant,
      result,
      measured,
      notes,
      runId: run?.runId ?? null,
      trials,
      planTrials: v.plan,
      sdk: hub.sdk,
      robocolVersion: hub.robocolVersion,
      rcAppVersion: hub.rcAppVersion,
      bssid: hub.bssid,
      openArenaVersion: this.deps.openArenaVersion(),
      byRole: actor.label,
    };
    await this.store.appendResult(hub.hubKey, rec);
    this.deps.log({
      type: 'desk.robot.bench.result',
      data: {
        hubKey: hub.hubKey,
        hubLabel: hub.label,
        test: benchLabel(test.id, variant),
        result,
        runId: rec.runId,
        trials,
        planTrials: v.plan,
        measured,
        sdk: hub.sdk,
        robocolVersion: hub.robocolVersion,
        rcAppVersion: hub.rcAppVersion,
        openArenaVersion: rec.openArenaVersion,
        byRole: actor.label,
        ...(notes ? { notes } : {}),
      },
    });
    return { ok: true };
  }

  private async report(body: Record<string, unknown>): Promise<BenchResult> {
    const hub = this.hub();
    if (!hub) return this.no('Save the hub under test first.');
    const format = body.format === 'json' ? 'json' : 'md';
    const now = this.now();
    const input = { hub, results: this.results(), gate: this.gateFor(), rules: hub.hubKey === SIMULATOR_HUB_KEY ? null : this.store.rules(hub.hubKey), openArenaVersion: this.deps.openArenaVersion(), now };
    const text = format === 'json' ? benchReportJson(input) : benchReportMarkdown(input);
    const stamp = now.toISOString().replace(/[^0-9]/g, '').slice(0, 12);
    const name = `bench-${hub.hubKey}-${stamp}.${format}`;
    try {
      await this.store.saveReport(hub.hubKey, name, text);
    } catch {
      // The download still goes; the copy is a convenience.
    }
    return { ok: true, report: { name, mime: format === 'json' ? 'application/json' : 'text/markdown', text } };
  }

  view(): BenchView {
    const hub = this.hub();
    const results = this.results();
    const version = this.deps.openArenaVersion();
    const now = this.now();
    const tests: BenchTestRow[] = benchGateVariants().map((g) => {
      const s = benchVariantStatus(g.test, g.variant, hub, results, version, now.getTime());
      return { test: g.test, variant: g.variant, label: benchLabel(g.test, g.variant), status: s.status, at: s.latest?.at ?? null, says: s.says };
    });
    const rulesRec = hub && !this.sim() ? this.store.rules(hub.hubKey) : null;
    return {
      available: this.deps.mode() !== null,
      sim: this.sim(),
      hubs: this.store.hubs().map((h) => ({ hubKey: h.hubKey, label: h.label })),
      hub,
      wifi: this.wifi ? { ...this.wifi, readAt: this.wifiReadAt === null ? null : new Date(this.wifiReadAt).toISOString() } : null,
      wifiError: this.wifiError,
      thisComputer: this.deps.hubAddress(),
      rules: rulesRec
        ? {
            at: rulesRec.at,
            until: new Date(Date.parse(rulesRec.at) + BENCH_RULES_VALID_MS).toISOString(),
            items: rulesRec.items,
            valid: this.rulesValid(rulesRec, rulesRec.hubKey),
            byRole: rulesRec.byRole,
          }
        : null,
      tests,
      run: this.run ? this.run.view() : null,
      lastRun: this.lastRun,
      pendingTrials: null,
      openArenaVersion: version,
      timeZone: this.deps.timeZone(),
      computerTime: now.toISOString(),
    };
  }
}
