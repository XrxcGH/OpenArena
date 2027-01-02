/**
 * A match that a person or an emergency ends also stops the robot that OpenArena drives, before anything is logged.
 * On a real core with the simulator's robot. The robot's loop runs by hand, so a whole match takes no time.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Device } from './device.js';
import { CODE, HeldEvent, disk, useHeldDisk } from './held-disk.js';

let undo: () => void;
beforeAll(() => {
  undo = useHeldDisk();
});
afterAll(() => undo());

const LEAD = { roles: ['fieldLead' as const, 'admin' as const], label: 'fieldLead' };
let e: HeldEvent;
let clock: number;

/** Runs the robot's loop for `ms`. */
function run(ms: number): void {
  for (let t = 0; t < ms; t += 20) e.core.robot.pump((clock += 20));
}
const act = async (action: string, body: object = {}) => {
  const r = await e.core.robot.act(action, body as Record<string, unknown>, LEAD);
  expect(r.ok, `${action}: ${JSON.stringify(r)}`).toBe(true);
};
const robot = () => e.core.robot.view().stations[0]!;

/** The robot is loaded with this match, on the field, and has done its INIT. */
async function ready(matchKey: string): Promise<void> {
  await act('setting', { value: 'test', transport: 'sim', reason: 'Bench run', acknowledgeUnverified: true, adminCode: CODE, fieldLeadConfirmed: true });
  run(3000);
  await act('new-match', { matchKey });
  await act('on-field');
  await act('init-auto', { name: 'Auto Near' });
  run(500);
  expect(robot().opMode).toEqual({ name: 'Auto Near', state: 'init' });
}
async function inAuto(matchKey: string): Promise<void> {
  await ready(matchKey);
  await act('go');
  run(1000);
  expect(robot().opMode).toEqual({ name: 'Auto Near', state: 'running' });
}
/** The robot stopped, and nothing starts it in the rest of the match. */
function stopped(): void {
  run(200);
  expect(robot().opMode?.name).toBe('$Stop$Robot$');
  for (let t = 0; t < 170_000; t += 1000) {
    run(1000);
    if (robot().opMode?.name !== '$Stop$Robot$') throw new Error(`The robot runs ${robot().opMode?.name} again.`);
  }
  expect(robot()).toMatchObject({ latch: 'match', stopReceived: true, opModeEnded: true });
}

beforeEach(async () => {
  e = await new HeldEvent().setUp({ robotManualLoop: true });
  await e.core.machine.update({ experimental: { ...e.core.machine.settings.experimental, ftcRobotControlUnverified: true } });
  clock = performance.now();
}, 60_000);
afterEach(() => e.end());

describe('the robot of a match that a person ends', () => {
  it('stops with STOP MATCH in AUTO, and no TeleOp START ever goes out', async () => {
    const matchKey = await e.qualification(1);
    await inAuto(matchKey);
    await e.ok('/api/match/abort', { matchKey });
    stopped();
    // It is no Stop All: the other matches and their starts go on.
    expect(e.core.log.events.some((x) => x.type === 'desk.robot.stopAll')).toBe(false);
  });

  it('stops with the key it has on its own page, which is no match here', async () => {
    const matchKey = await e.qualification(1);
    await inAuto('P1');
    await e.ok('/api/match/abort', { matchKey });
    stopped();
  });

  it('stops with End early in TeleOp, and not with the end by the clock', async () => {
    const matchKey = await e.qualification(1);
    await inAuto(matchKey);
    run(45_000);
    expect(robot().opMode).toEqual({ name: 'Drive Main', state: 'running' });
    const second = await e.qualification(2);
    expect(e.core.engine.endMatch('timer', { matchKey: second }).ok).toBe(true);
    run(200);
    expect(robot().opMode?.state).toBe('running');
    await e.ok('/api/match/end', { matchKey });
    stopped();
  });

  it('stops with the head referee\'s tablet', async () => {
    const head = new Device(() => e.base);
    await e.ok('/api/session/sign-in', { role: 'official', code: CODE }, head);
    const matchKey = await e.qualification(1);
    await inAuto(matchKey);
    await e.ok('/api/match/abort', { matchKey }, head);
    stopped();
  });

  it.each(['abort', 'unload'])('stops before the start with %s, and the GO after it does nothing', async (action) => {
    const matchKey = 'qm1';
    const sides = [{ id: 'red', teams: ['99901', '99902'] }, { id: 'blue', teams: ['99903', '99904'] }];
    e.log('match.scheduled', { matchKey, level: 'qualification', number: 1, fieldId: '1', scheduledStart: '2027-02-06T09:00:00.000-08:00', sides });
    e.log('match.loaded', { matchKey, fieldId: '1', isReplay: false, sides });
    await ready(matchKey);
    await e.ok(`/api/match/${action}`, { matchKey });
    await act('go');
    stopped();
  });

  it('stops while the disk holds or refuses every log line', async () => {
    const matchKey = await e.qualification(1);
    await inAuto(matchKey);
    disk.hold = true;
    expect(await e.ok('/api/match/abort', { matchKey })).toMatchObject({ saved: false });
    run(200);
    expect(robot().opMode?.name).toBe('$Stop$Robot$');
    disk.release();

    await act('new-match', { matchKey: 'P2' });
    await act('on-field');
    await act('init-auto', { name: 'Auto Near' });
    run(500);
    await act('go');
    run(500);
    expect(robot().opMode?.state).toBe('running');
    disk.refuse = () => true;
    await e.admin.post('/api/match/abort', {});
    stopped();
  }, 30_000);

  it('goes on through a stop on the other field while its own match is only loaded, and stops with its own', async () => {
    const sides = [{ id: 'red', teams: ['99901', '99902'] }, { id: 'blue', teams: ['99903', '99904'] }];
    const load = (number: number, fieldId: string) => {
      const matchKey = `qm${number}`;
      e.log('match.scheduled', { matchKey, level: 'qualification', number, fieldId, scheduledStart: '2027-02-06T09:00:00.000-08:00', sides });
      e.log('match.loaded', { matchKey, fieldId, isReplay: false, sides });
      return matchKey;
    };
    const [other, own] = [load(1, '1'), load(2, '2')];
    await inAuto(own);
    await e.ok('/api/match/abort', { matchKey: other });
    run(500);
    expect(robot()).toMatchObject({ opMode: { name: 'Auto Near', state: 'running' }, latch: 'none' });
    await e.ok('/api/match/abort', { matchKey: own });
    stopped();
  });

  it('goes on in the match that runs on the other field, and stops when every match is stopped', async () => {
    const [first, second] = [await e.qualification(1), await e.qualification(2)];
    await inAuto(second);
    await e.ok('/api/match/abort', { matchKey: first });
    run(500);
    expect(robot()).toMatchObject({ opMode: { name: 'Auto Near', state: 'running' }, latch: 'none' });
    await e.ok('/api/match/abort');
    stopped();
  });
});

describe('the robot when the emergency banner goes up', () => {
  const raise = (body: object = {}) => e.ok('/api/emergency/raise', { kind: 'evacuate', confirm: true, ...body });
  const clear = () => e.ok('/api/emergency/clear', { confirm: true, id: e.core.state().alerts.emergency?.eventId });

  it.each([['AUTO', 1000], ['the transition', 32_000], ['TeleOp', 45_000]] as const)('stops in %s, stays stopped when the banner is cleared, and starts again only with a new match', async (_when, at) => {
    const matchKey = await e.qualification(1);
    await inAuto(matchKey);
    run(at - 1000);
    await raise();
    run(200);
    expect(robot().opMode?.name).toBe('$Stop$Robot$');
    // The banner stops the robot only. The match goes on, and the desk is told so.
    expect(e.core.state().matches.byKey[matchKey]!.state).toBe('running');
    await clear();
    expect((await e.core.robot.act('go', {}, LEAD)).ok).toBe(true);
    stopped();
    await act('new-match', { matchKey: 'P2' });
    run(1000);
    expect(robot().opMode?.name).toBe('$Stop$Robot$');
    await act('on-field');
    await act('init-auto', { name: 'Auto Near' });
    run(500);
    await act('go');
    run(500);
    expect(robot().opMode?.state).toBe('running');
  });

  it('stops also when the banner is cleared before the next turn of the robot loop', async () => {
    await inAuto('P1');
    await raise();
    await clear();
    stopped();
  });

  it('in a second match stops an INIT on its way, does not call the robot stopped yet, and a GO after it does nothing', async () => {
    await inAuto('P1');
    expect(e.core.robot.stopAll('desk').ok).toBe(true);
    run(500);
    await act('new-match', { matchKey: 'P2' });
    await act('on-field');
    await act('init-auto', { name: 'Auto Near' });
    // The robot has not reported the INIT yet.
    expect(robot().opMode?.name).toBe('$Stop$Robot$');
    expect((await raise()).robot).toMatch(/^STOP went to the robot that OpenArena drives/);
    await clear();
    run(500);
    expect(robot().opMode?.name).toBe('$Stop$Robot$');
    await e.core.robot.act('on-field', {}, LEAD);
    await e.core.robot.act('go', {}, LEAD);
    run(45_000);
    expect(robot().opMode?.name).toBe('$Stop$Robot$');
  }, 30_000);

  it('under a banner that stays up, refuses every start, queues no more STOPs, and sends nothing by itself when it is cleared', async () => {
    await inAuto('P1');
    expect((await raise()).robot).toMatch(/^STOP went to the robot that OpenArena drives/);
    run(500);
    expect((await raise({ kind: 'medical' })).robot).toBe('The robot that OpenArena drives is stopped.');
    run(60_000);
    expect(e.core.robot.view().hub!.packets.pending).toBe(0);
    for (const [action, body] of [['new-match', { matchKey: 'P2' }], ['on-field', {}], ['init-auto', { name: 'Auto Near' }], ['team-init', { name: 'Drive Main' }], ['go', {}]] as const) {
      expect(await e.core.robot.act(action, body, LEAD), action).toMatchObject({ ok: false, status: 409 });
      run(300);
      expect(robot().opMode?.name, action).toBe('$Stop$Robot$');
    }
    await clear();
    for (let t = 0; t < 170_000; t += 1000) {
      run(1000);
      expect(robot().opMode?.name).toBe('$Stop$Robot$');
    }
  }, 30_000);

  it('stops before GO, and a GO after it does nothing until a new match', async () => {
    await ready('P1');
    await raise();
    run(200);
    expect(robot().opMode?.name).toBe('$Stop$Robot$');
    await clear();
    await act('go');
    run(45_000);
    expect(robot().opMode?.name).toBe('$Stop$Robot$');
  });

  it('stops while the disk holds or refuses every log line', async () => {
    await inAuto('P1');
    disk.hold = true;
    expect(await raise()).toMatchObject({ saved: false });
    run(200);
    expect(robot().opMode?.name).toBe('$Stop$Robot$');
    disk.release();
  }, 30_000);
});
