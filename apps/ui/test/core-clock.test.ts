/** The desk on a second computer whose clock is wrong: everything it counts goes by the core. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const T0 = Date.parse('2027-02-06T17:00:00.300Z');
let core: () => number;
let asked = 0;
let answers = true;
let moved: Record<string, number> | null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  // This computer is 10 minutes ahead of the core.
  vi.setSystemTime(T0 + 600_000);
  const from = performance.now();
  core = () => T0 + performance.now() - from;
  asked = 0;
  answers = true;
  moved = null;
  vi.stubGlobal('fetch', async (url: string) => {
    expect(url).toBe('/api/time');
    asked += 1;
    if (!answers) throw new Error('no link');
    return new Response(JSON.stringify({ now: core(), ...(moved ? { moved } : {}) }));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
/** The time as a state answer carries it, to the second. */
const header = () => Math.floor(core() / 1000) * 1000;

it("takes the core's time once, and again when somebody sets this computer's clock", async () => {
  const { coreNow, followCore } = await import('../src/lib/coreClock.js');
  await followCore(header());
  expect(coreNow()).toBe(core());
  for (let i = 0; i < 20; i += 1) {
    await vi.advanceTimersByTimeAsync(970);
    await followCore(header());
  }
  expect(asked).toBe(1);
  for (const ms of [-3_600_000, 30_000]) {
    const before = asked;
    vi.setSystemTime(Date.now() + ms);
    await followCore(header());
    expect(coreNow()).toBe(core());
    expect(asked).toBe(before + 1);
  }
});

it('follows a core whose clock was set, and asks again after an answer that never came', async () => {
  const { coreNow, followCore } = await import('../src/lib/coreClock.js');
  answers = false;
  await followCore(header());
  answers = true;
  await followCore(header());
  expect(coreNow()).toBe(core());
  const old = core;
  core = () => old() - 120_000;
  await followCore(header());
  expect(coreNow()).toBe(core());
  // An answer with no time in it changes nothing.
  await followCore(Number.NaN);
  expect(asked).toBe(3);
});

it.each([600_000, -600_000])("keeps the clock of a running match when the core's clock is set (%i ms)", async (by) => {
  const { coreNow, followCore } = await import('../src/lib/coreClock.js');
  const { consoleClock } = await import('../src/pages/allinone/console.js');
  const { clockBackSays } = await import('../src/shell/ClockBack.js');
  const { default: pack } = await import('@openarena/schemas/data/packs/frc-2026-rebuilt.json');
  await followCore(header());
  const startedAt = new Date(core() - 30_000).toISOString();
  const record = { state: 'running', startedAt, match: { matchKey: 'qm4', level: 'qualification', number: 4 } } as never;
  const clock = () => consoleClock(pack as never, record, coreNow());
  const before = clock();
  const old = core;
  core = () => old() + by;
  moved = { [startedAt]: by };
  await followCore(header());
  expect(coreNow()).toBe(core());
  expect(clock()).toEqual(before);
  expect(clockBackSays({ matches: { byKey: { qm4: record } } } as never, coreNow())).toBeNull();
});

it("sends a press of Stop All, and reads ages and the schedule form, in the core's time", async () => {
  const { followCore } = await import('../src/lib/coreClock.js');
  await followCore(header());
  const { ago } = await import('../src/lib/labels.js');
  expect(ago(new Date(core() - 5_000).toISOString())).toBe(ago(new Date(0).toISOString(), 5_000));
  const sent: Array<{ press: { at: number } }> = [];
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, stops: [], aborted: [] }));
  });
  vi.stubGlobal('window', { location: { origin: 'http://desk.test' } });
  vi.stubGlobal('location', { origin: 'http://desk.test' });
  const { sendStopAll } = await import('../src/lib/stopSend.js');
  await sendStopAll();
  expect(Math.abs(sent[0]!.press.at - core())).toBeLessThan(2);
});
