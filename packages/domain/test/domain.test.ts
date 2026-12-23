import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SeasonPack } from '@openarena/schemas';
import {
  DEFAULT_FTC_DS_TIMING,
  MATCH_STATES,
  allowedActions,
  classifyTeamStop,
  DEFAULT_ADMIN_CODE,
  cleanCode,
  codeProblems,
  isEasyCode,
  computeSideScores,
  decideTeleopInitResend,
  emptyBreakdown,
  checkBreakdown,
  initialState,
  modeBadge,
  nextMatchState,
  rankingPointsFor,
  resultFlag,
  robotControlBadge,
  robotControlRefusals,
  sendsTransitionInit,
  defaultAppSettings,
  RESERVED_PORTS,
  MESSAGES,
  type RobotControlGateContext,
  type TeamStopInput,
} from '../src/index.js';

const pack = JSON.parse(
  readFileSync(new URL('../../schemas/data/packs/demo-fictional-ftc.json', import.meta.url), 'utf8'),
) as SeasonPack;

describe('match state machine', () => {
  it('walks the normal path', () => {
    let state = MATCH_STATES[0]!;
    for (const action of ['load', 'start', 'end', 'beginReview', 'approve', 'post'] as const) {
      const r = nextMatchState(state, action);
      expect(r.ok).toBe(true);
      if (r.ok) state = r.to;
    }
    expect(state).toBe('posted');
  });

  it('refuses with a sentence', () => {
    const r = nextMatchState('posted', 'start');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('A match that is posted cannot be started. It can be started only when it is loaded on the field.');
  });

  it('routes an abort to an official decision', () => {
    expect(allowedActions('aborted').sort()).toEqual(['replay', 'resume', 'unload']);
    const replay = nextMatchState('aborted', 'replay');
    expect(replay.ok && replay.to).toBe('replayPending');
    expect(nextMatchState('replayPending', 'load')).toEqual({ ok: true, to: 'loaded' });
  });

  it('never allows posting before commit', () => {
    for (const s of MATCH_STATES.filter((x) => x !== 'committed')) expect(nextMatchState(s, 'post').ok).toBe(false);
  });
});

describe('scoring evaluator', () => {
  const sides = [
    { id: 'red', teams: ['99901', '99902'] },
    { id: 'blue', teams: ['99903', '99904'] },
  ];

  it('scores an empty breakdown as zero', () => {
    const scores = computeSideScores(pack, ['red', 'blue'], emptyBreakdown(pack, sides));
    expect(scores.red!.score).toBe(0);
    expect(scores.blue!.score).toBe(0);
    expect(resultFlag(scores)).toEqual({ winner: null, tie: true });
  });

  it('credits self, opponent, choice, and owner fields', () => {
    const b = emptyBreakdown(pack, sides);
    b.sides.red!.robots[0]!.values.autoLeave = true; // 3
    b.sides.red!.robots[1]!.values.park = true; // 5
    b.sides.red!.values.autoGears = 2; // 8
    b.sides.red!.values.teleopGears = 10; // 20
    b.sides.blue!.values.minorFouls = 1; // red +5
    b.sides.red!.values.majorFouls = 1; // blue +15
    b.field.planterOwner = ['red', 'blue', 'none'];
    b.field.planterGears = [2, 4, 9]; // red +6, blue +12, none 0
    expect(checkBreakdown(pack, b)).toEqual([]);
    const s = computeSideScores(pack, ['red', 'blue'], b);
    expect(s.red!.score).toBe(3 + 5 + 8 + 20 + 5 + 6);
    expect(s.blue!.score).toBe(15 + 12);
    expect(s.red!.aggregates.totalNoFouls).toBe(42);
    expect(s.red!.aggregates.autoPoints).toBe(11);
    expect(s.red!.aggregates.gears).toBe(12);
    expect(s.red!.aggregates.mobility).toBe(8);
    expect(resultFlag(s)).toEqual({ winner: 'red', tie: false });
    const rp = rankingPointsFor(pack.ranking.rankingPointRules, 'red', s);
    expect(rp.byRule).toEqual({ win: 3, gearRush: 1 });
    expect(rp.total).toBe(4);
    expect(rankingPointsFor(pack.ranking.rankingPointRules, 'blue', s).total).toBe(0);
  });

  it('checks bounds and kinds with plain sentences', () => {
    const b = emptyBreakdown(pack, sides);
    b.sides.red!.values.autoGears = 61;
    b.field.planterOwner = ['purple', 'none', 'none'];
    const problems = checkBreakdown(pack, b);
    expect(problems.map((p) => p.path).sort()).toEqual(['field.planterOwner[0]', 'sides.red.autoGears']);
    expect(problems.find((p) => p.path === 'sides.red.autoGears')!.message).toBe('Gears scored in AUTO must be from 0 to 60.');
  });
});

describe('team STOP classification', () => {
  const base: TeamStopInput = {
    atMs: 0,
    autoLengthMs: 30_000,
    teleopCueMs: 38_000,
    matchEndMs: 158_000,
    windowMs: DEFAULT_FTC_DS_TIMING.autoEndWindowMs,
    flag: null,
  };
  const at = (atMs: number | null, flag: TeamStopInput['flag'] = null) => classifyTeamStop({ ...base, atMs, flag });

  it('uses a 1000 ms window', () => {
    expect(DEFAULT_FTC_DS_TIMING.autoEndWindowMs).toBe(1000);
  });

  it('latches the rest of AUTO for a STOP in true AUTO', () => {
    expect(at(10_000)).toEqual({ kind: 'eStop', basis: 'timer', phase: 'auto', latch: 'untilTeleop' });
    expect(at(28_999).latch).toBe('untilTeleop');
  });

  it('treats 30 s plus or minus 1 s as the normal AUTO end', () => {
    for (const t of [29_000, 30_000, 31_000]) expect(at(t)).toMatchObject({ kind: 'autoEnd', latch: 'none' });
  });

  it('sets no latch in the transition, before GO, or after the match', () => {
    expect(at(31_001)).toMatchObject({ kind: 'noLatch', phase: 'transition', latch: 'none' });
    expect(at(37_999)).toMatchObject({ phase: 'transition', latch: 'none' });
    expect(at(null)).toMatchObject({ phase: 'beforeGo', latch: 'none' });
    expect(at(158_000)).toMatchObject({ phase: 'afterMatch', latch: 'none' });
  });

  it('latches the rest of the match for a STOP in true TELEOP', () => {
    expect(at(38_000)).toMatchObject({ kind: 'eStop', phase: 'teleop', latch: 'match' });
  });

  it('trusts an explicit flag over the window', () => {
    expect(at(29_500, 'pressed')).toMatchObject({ kind: 'eStop', basis: 'flag', latch: 'untilTeleop' });
    expect(at(30_500, 'pressed')).toMatchObject({ kind: 'noLatch', basis: 'flag', phase: 'transition' });
    expect(at(30_000, 'scheduledEnd')).toMatchObject({ kind: 'autoEnd', basis: 'flag' });
  });
});

describe('TeleOp INIT re-send', () => {
  const clean = {
    disabledThisMatch: false,
    latchedForMatch: false,
    autoLatched: false,
    transitionInitSent: false,
    transitionStopCount: 1,
    teamInitedSinceStop: false,
  };

  it('re-sends once, at the transition INIT or now', () => {
    expect(decideTeleopInitResend(clean).resend).toBe('atTransitionInit');
    expect(decideTeleopInitResend({ ...clean, transitionInitSent: true }).resend).toBe('now');
  });

  it('never re-sends to a disabled or match-latched station', () => {
    expect(decideTeleopInitResend({ ...clean, disabledThisMatch: true }).resend).toBe('none');
    expect(decideTeleopInitResend({ ...clean, latchedForMatch: true }).resend).toBe('none');
  });

  it('does not re-send twice in one transition or after a team INIT', () => {
    expect(decideTeleopInitResend({ ...clean, transitionStopCount: 2 }).resend).toBe('none');
    expect(decideTeleopInitResend({ ...clean, teamInitedSinceStop: true }).resend).toBe('none');
  });

  it('leaves TELEOP to the team after an AUTO latch by default', () => {
    expect(sendsTransitionInit({ disabledThisMatch: false, latchedForMatch: false, autoLatched: true }).send).toBe(false);
    expect(sendsTransitionInit({ disabledThisMatch: false, latchedForMatch: false, autoLatched: true }, false).send).toBe(true);
  });
});

describe('robot control gates', () => {
  const ready: RobotControlGateContext = {
    requested: 'test',
    programAllowsRobotControl: true,
    ftcDsLink: true,
    experimentalSwitchOn: true,
    official: false,
    fieldSystemMode: 'allInOne',
    hostKind: 'groundworkInHouse',
    fieldLeadsNamed: true,
    safetyStagesPassed: false,
    ftcEnrollmentComplete: true,
  };

  it('allows test with adults when every gate holds', () => {
    expect(robotControlRefusals(ready)).toEqual([]);
  });

  it('refuses FTC control until the unverified switch is set', () => {
    expect(robotControlRefusals({ ...ready, experimentalSwitchOn: false })[0]).toMatch(/experimental and unverified/);
  });

  it('refuses on until the safety stages pass, and at official events', () => {
    expect(robotControlRefusals({ ...ready, requested: 'on' })).toHaveLength(1);
    expect(robotControlRefusals({ ...ready, official: true, fieldSystemMode: 'linked' })).toHaveLength(2);
  });
});

describe('roles, badges, settings, and state', () => {
  it('takes the default code and refuses weak ones', () => {
    expect(DEFAULT_ADMIN_CODE).toBe('2027');
    expect(codeProblems(DEFAULT_ADMIN_CODE)).toEqual([]);
    expect(codeProblems('gear-garden-41')).toEqual([]);
    expect(codeProblems('202')).toContain('The admin code needs at least 4 characters.');
    for (const run of ['1234', '4321', '123456']) expect(codeProblems(run)).toContain('A code cannot be a straight run such as 123456 or abcdef.');
    for (const same of ['0000', 'aaaaaa']) expect(codeProblems(same)).toContain('A code cannot be one character repeated.');
  });

  it('reads a code the same with spaces, wide digits, or invisible characters at its ends', () => {
    for (const form of ['2027', ' 2027 ', '2027\u00a0', '２０２７', '2027\u200b']) expect(cleanCode(form)).toBe('2027');
    expect(cleanCode(' two words ')).toBe('two words');
    expect(codeProblems('202 ')).toContain('The admin code needs at least 4 characters.');
  });

  it('knows a code that is too easy for robot control, and leaves it alone for an ordinary event', () => {
    for (const easy of ['2027', ' 2027', '2026', '1999', '1212', '1122', '1221', 'pass', 'Admin', 'team', 'robot1', 'abab', '1 2 3 4', '0000']) expect(isEasyCode(easy), easy).toBe(true);
    const common = ['123123', '20272027', '2027!', '7202', '12341234', '1234a', 'abc123', 'abc1234', '1357', '2468', '2580', 'qwer', 'qwer1234', '1q2w3e', '1q2w3e4r', 'passw0rd', 'P@ssw0rd2026', 'iloveyou', 'monkey', 'guest', 'root', 'user', 'demo', 'judge', 'volunteer', 'admin!', 'admin12345', 'Admin2026!', '112233', '11223344', '121314', '123321', '123123123', '12312312', '1234567890', 'adminadmin', '2027-robotics', 'robot 2027 !!'];
    for (const easy of common) expect(isEasyCode(easy), easy).toBe(true);
    // Robot control asks for 8 characters.
    for (const short of ['8642', '7319', 'k7qz-41']) expect(isEasyCode(short), short).toBe(true);
    for (const own of ['gear-garden-41', 'Kestrel-Harbor-42', '83517926', 'usergarden', 'bench-only-test-code-7319']) expect(isEasyCode(own), own).toBe(false);
    for (const allowed of ['2026', '1212', 'pass', 'team', '8642', 'abc123', 'guest']) expect(codeProblems(allowed)).toEqual([]);
  });

  it('words the badges exactly', () => {
    expect(modeBadge('linked', 'FTC Live')).toBe('Linked: FTC Live runs the field');
    expect(modeBadge('allInOne')).toBe('All-in-one: OpenArena scores this event');
    expect(robotControlBadge('on')).toBe('Robot control on: OpenArena enables robots');
    expect(robotControlBadge('test')).toBe('Robot control test: adults only');
    expect(robotControlBadge('off')).toBeNull();
  });

  it('keeps robot control off and loopback-only by default', () => {
    const s = defaultAppSettings();
    expect(s.experimental.ftcRobotControlUnverified).toBe(false);
    expect(s.bindings).toEqual([{ address: '127.0.0.1', category: 'production' }]);
    expect(RESERVED_PORTS).not.toContain(s.port);
  });

  it('writes every message without dashes', () => {
    for (const msg of Object.values(MESSAGES)) {
      expect(`${msg.what} ${msg.todo}`).not.toMatch(/[\u2013\u2014]/);
    }
  });

  it('starts from a JSON-only state', () => {
    const s = initialState();
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });
});
