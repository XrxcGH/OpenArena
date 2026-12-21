import { describe, expect, it } from 'vitest';
import {
  BENCH_GATE_TESTS,
  BENCH_RULES,
  BENCH_TESTS,
  benchFields,
  benchGate,
  benchGateVariants,
  benchPassProblems,
  benchVariantStatus,
  framesToMs,
  normalizeBssid,
  type BenchHub,
  type BenchMeasured,
  type BenchResultRecord,
} from '../src/bench.js';

const NOW = Date.parse('2026-12-21T15:00:00Z');
const VERSION = '0.1.0-beta.2+abc123';
const hub: BenchHub = {
  hubKey: 'hub-gw1',
  label: 'GW hub 1',
  serial: 'GW1',
  bssid: 'aa:bb:cc:dd:ee:ff',
  bssidTyped: false,
  ssid: 'GW-Bench',
  rcAppVersion: '10.3',
  dsAppVersion: '10.3',
  robocolVersion: 124,
  sdk: '12.0, built September 2026',
  createdAt: '2026-12-21T09:00:00Z',
};

/** A value that meets a field's pass rule. */
function passing(test: string, variant: string, trials: number): BenchMeasured {
  const def = BENCH_TESTS.find((t) => t.id === test)!;
  const m: BenchMeasured = {};
  for (const f of benchFields(def, variant)) {
    const w = f.want;
    if (!w) m[f.key] = f.kind === 'text' ? 'noted' : f.kind === 'yesNo' ? true : 1;
    else if ('yes' in w) m[f.key] = true;
    else if ('no' in w) m[f.key] = false;
    else if ('eq' in w) m[f.key] = w.eq;
    else if ('atLeast' in w) m[f.key] = w.atLeast;
    else if ('atMost' in w) m[f.key] = w.atMost;
    else if ('below' in w) m[f.key] = w.below - 1;
    else if ('eqTrials' in w) m[f.key] = trials;
  }
  for (const f of benchFields(def, variant)) if (f.want && 'eqKey' in f.want) m[f.key] = m[f.want.eqKey] ?? null;
  return m;
}

function record(test: string, variant: string, patch: Partial<BenchResultRecord> = {}): BenchResultRecord {
  const plan = BENCH_TESTS.find((t) => t.id === test)!.variants.find((v) => v.id === variant)!.plan;
  return {
    at: '2026-12-21T12:00:00Z',
    test,
    variant,
    result: 'pass',
    measured: passing(test, variant, plan),
    notes: '',
    runId: null,
    trials: plan,
    planTrials: plan,
    sdk: hub.sdk,
    robocolVersion: hub.robocolVersion,
    rcAppVersion: hub.rcAppVersion,
    bssid: hub.bssid,
    openArenaVersion: VERSION,
    byRole: 'fieldLead',
    ...patch,
  };
}

const allPass = () => benchGateVariants().map((g) => record(g.test, g.variant));
const live = { bssid: 'AA:BB:CC:DD:EE:FF' };
const gate = (results: BenchResultRecord[], patch: Partial<Parameters<typeof benchGate>[0]> = {}) => benchGate({ hub, results, live, openArenaVersion: VERSION, now: NOW, ...patch });

describe('bench catalog', () => {
  it('covers B0 to B7 with B6b, each with steps, a pass rule, and a plan', () => {
    expect(BENCH_TESTS.map((t) => t.id)).toEqual([...BENCH_GATE_TESTS]);
    for (const t of BENCH_TESTS) {
      expect(t.passWhen.length, t.id).toBeGreaterThan(0);
      expect(t.steps.length, t.id).toBeGreaterThan(0);
      expect(t.variants.length, t.id).toBeGreaterThan(0);
      for (const v of t.variants) expect(v.plan, `${t.id}${v.id}`).toBeGreaterThan(0);
    }
    expect(BENCH_RULES).toHaveLength(7);
  });

  it('has no em or en dashes, and no ranges written with a hyphen between numbers', () => {
    const text = JSON.stringify({ BENCH_TESTS, BENCH_RULES });
    expect(text).not.toMatch(/[\u2013\u2014]/);
    expect(text).not.toMatch(/\d\s?-\s?\d/);
    expect(text).not.toMatch(/\bsafe(ly)?\b/i);
  });

  it('cuts the hazard variants: no B5 d', () => {
    expect(BENCH_TESTS.find((t) => t.id === 'B5')!.variants.map((v) => v.id)).toEqual(['a', 'b', 'c', 'e']);
  });

  it('turns video frames into ms', () => {
    expect(framesToMs(20, 240)).toBe(83);
    expect(framesToMs(120)).toBe(500);
  });

  it('normalizes hardware addresses', () => {
    expect(normalizeBssid('AA-BB-CC-DD-EE-FF')).toBe('aa:bb:cc:dd:ee:ff');
    expect(normalizeBssid('nope')).toBeNull();
  });
});

describe('pass rule', () => {
  it('refuses Pass below the catalog plan, and says which number fails', () => {
    expect(benchPassProblems('B3', '', passing('B3', '', 50), 50)).toEqual([]);
    expect(benchPassProblems('B3', '', passing('B3', '', 49), 49).join(' ')).toMatch(/needs 50 cycles; 49 ran/);
    const missing = { ...passing('B3', '', 50), initAcks: 48 };
    expect(benchPassProblems('B3', '', missing, 50).join(' ')).toMatch(/INIT acks: 48\. The pass rule needs 50/);
    expect(benchPassProblems('B1', '', { ...passing('B1', '', 1), takeover: true }, 1).join(' ')).toMatch(/Takeover: yes/);
  });

  it('checks B6 stops against the trials OpenArena could check', () => {
    const m = { ...passing('B6', 'a', 20), trialsChecked: 20, stoppedOnRepair: 19 };
    expect(benchPassProblems('B6', 'a', m, 20).join(' ')).toMatch(/Hub reported the stop OpMode/);
  });
});

describe('bench gate', () => {
  it('opens only when every test and variant passed on this hub', () => {
    expect(gate(allPass())).toEqual({ open: true, says: [], pending: [] });
  });

  it('locks for a missing test, a later fail, an old pass, other versions, another hub, and the simulator', () => {
    const results = allPass();
    expect(gate(results.filter((r) => r.test !== 'B3')).says).toContain('B3 has not passed.');
    const failed = gate([...results, record('B5', 'a', { at: '2026-12-21T13:00:00Z', result: 'fail' })]);
    expect(failed.open).toBe(false);
    expect(failed.says.join(' ')).toMatch(/B5 variant a failed on 21 Dec 2026/);
    const old = results.map((r) => (r.test === 'B2' ? { ...r, at: '2026-10-01T12:00:00Z' } : r));
    expect(gate(old).says).toContain('B2 passed more than 30 days ago.');
    expect(gate(results, { hub: { ...hub, sdk: '12.1, built November 2026' } }).says.join(' ')).toMatch(/now reports SDK 12\.1/);
    expect(gate(results, { hub: { ...hub, rcAppVersion: '10.4' } }).open).toBe(false);
    expect(gate(results, { hub: { ...hub, robocolVersion: 125 } }).open).toBe(false);
    expect(gate(results, { openArenaVersion: '0.1.0-beta.2+def456' }).says).toContain('OpenArena changed version since the bench passed.');
    expect(gate(results, { live: { bssid: '11:22:33:44:55:66' } }).says).toContain('This computer is on a different hub. The hardware address does not match.');
    expect(gate(results, { live: { bssid: null } }).open).toBe(false);
    expect(gate(results, { live: { bssid: live.bssid, sdk: '12.1, built November 2026' } }).open).toBe(false);
    expect(gate(results, { hub: { ...hub, hubKey: 'simulator' } }).says).toEqual(['Simulator results never unlock a real hub.']);
    expect(gate(results, { hub: null }).open).toBe(false);
  });

  it('locks a pass with fewer trials than the plan', () => {
    const results = allPass().map((r) => (r.test === 'B6' && r.variant === 'e' ? { ...r, trials: 3 } : r));
    expect(gate(results).says.join(' ')).toMatch(/B6 variant e passed with 3 of 5 trials/);
  });

  it('never needs B8 to B16', () => {
    expect(benchGateVariants().map((g) => g.test)).not.toContain('B8');
  });

  it('reports an old pass as out of date', () => {
    const s = benchVariantStatus('B2', '', hub, [record('B2', '', { at: '2026-10-01T12:00:00Z' })], VERSION, NOW);
    expect(s.status).toBe('stale');
  });
});
