/**
 * Bench tests B0 to B7 for experimental FTC robot control, on one
 * Groundwork-owned Control Hub. EXPERIMENTAL and UNVERIFIED: these tests are
 * how the shop checks the robot code; passing them does not make robot
 * control verified (B8 to B16 have not run).
 *
 * One catalog holds every word the bench screen and the report show, the
 * pass rule of each test as data, and the gate. The gate opens Mode D
 * practice matches on one hub only, once every test below has passed on
 * that hub with the full planned trials, the same hub software, and the same
 * OpenArena build. A person marks Pass; OpenArena's own numbers can only
 * block it. OpenArena never marks Pass on its own.
 */

export const BENCH_GATE_TESTS = ['B0', 'B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B6b', 'B7'] as const;
export type BenchGateTest = (typeof BENCH_GATE_TESTS)[number];

/** PROPOSED: the bench rules hold this long on one hub. */
export const BENCH_RULES_VALID_MS = 2 * 60 * 60 * 1000;
/** PROPOSED: a pass older than this no longer opens the gate. */
export const BENCH_PASS_MAX_AGE_DAYS = 30;
/** Reserved hub key for the in-app simulator. Results under it never open the gate. */
export const SIMULATOR_HUB_KEY = 'simulator';
/** The camera speed the bench steps assume. */
export const BENCH_VIDEO_FPS = 240;
/** Notes on a result, at most this long. */
export const BENCH_NOTES_MAX = 500;

export type BenchValue = number | string | boolean | null;
export type BenchMeasured = Record<string, BenchValue>;

/** What a field needs for Pass. `eqTrials`: the value equals the trials run. */
export type BenchWant =
  | { yes: true }
  | { no: true }
  | { eq: number }
  | { atLeast: number }
  | { atMost: number }
  | { below: number }
  | { eqTrials: true }
  /** Equals another field of the same result (the trials OpenArena could check). */
  | { eqKey: string };

export interface BenchField {
  key: string;
  label: string;
  /** yesNo is a boolean; frames is a frame count at 240 frames per second, shown with its ms. */
  kind: 'yesNo' | 'count' | 'ms' | 'frames' | 'text';
  /** 'auto': OpenArena measures it when the variant runs automated; the person enters it otherwise. */
  source: 'auto' | 'person';
  want?: BenchWant;
  /** Needed before Pass. Fields with a `want` are always needed. */
  required?: boolean;
  /** Only these variants have this field; absent: every variant. */
  variants?: string[];
  hint?: string;
}

export interface BenchVariant {
  /** '' for a test with one way to run. */
  id: string;
  label: string;
  /** Trials the gate needs. Changed only in code; the report shows it. */
  plan: number;
  /** What one trial is, for the counter: "Trial 7 of 20". */
  unit: 'Trial' | 'Cycle' | 'Run' | 'Pairing' | 'Match';
  /** OpenArena runs this variant on its own link in this build. Otherwise the person enters every field. */
  automated: boolean;
  /** Why the plan differs from the research plan, when it does. */
  planNote?: string;
}

export interface BenchTestDef {
  id: BenchGateTest;
  title: string;
  checks: string;
  before: string[];
  steps: string[];
  passWhen: string[];
  variants: BenchVariant[];
  fields: BenchField[];
}

export interface BenchRule {
  id: string;
  text: string;
}

export const BENCH_RULES: readonly BenchRule[] = Object.freeze([
  { id: 'blocks', text: 'The robot is on blocks, or the motor spins free with nothing attached, behind a guard.' },
  { id: 'groundworkHub', text: 'This Control Hub belongs to Groundwork.' },
  { id: 'hubPassword', text: "The hub's Wi-Fi password is not the factory default." },
  { id: 'channel5g', text: 'The hub is on a 5 GHz channel that no one else here uses.' },
  { id: 'noOtherRobots', text: 'No other FTC robot is powered on nearby.' },
  { id: 'powerSwitch', text: "A person stands at the robot's power switch during every test." },
  { id: 'camera', text: 'A camera records at 240 frames per second with the motor in view.' },
]);

const BENCH_OPMODES_NOTE = 'The bench OpModes are GW Bench Auto, GW Bench TeleOp, and GW Slow Exit, from tools/bench-opmodes in the OpenArena repo.';

export const BENCH_TESTS: readonly BenchTestDef[] = Object.freeze([
  {
    id: 'B0',
    title: 'B0 Baseline with the Driver Hub',
    checks: 'How fast the robot stops when its own Driver Hub presses STOP. B5 is compared with this.',
    before: ['Pair the Driver Hub with the Control Hub as usual.', 'OpenArena sends nothing to the robot in this test.', 'Start the camera at 240 frames per second with the motor and the Driver Hub screen in view.'],
    steps: ['On the Driver Hub, run GW Bench Auto, then GW Bench TeleOp.', 'Press STOP on the Driver Hub. Do this 5 times.', 'Count video frames from each STOP press to the motor stopping.'],
    passWhen: ['The Driver Hub ran both OpModes normally.', 'At least one STOP time was measured on video.'],
    variants: [{ id: '', label: 'Driver Hub STOP', plan: 5, unit: 'Trial', automated: false }],
    fields: [
      { key: 'normalOperation', label: 'The Driver Hub ran both OpModes normally', kind: 'yesNo', source: 'person', want: { yes: true } },
      { key: 'stopFramesMedian', label: 'Median STOP time, video frames', kind: 'frames', source: 'person', required: true, hint: 'This becomes the baseline for B5.' },
      { key: 'stopFramesMax', label: 'Slowest STOP time, video frames', kind: 'frames', source: 'person', required: true },
      { key: 'sdkOnDriverHub', label: 'FTC SDK version on the Driver Hub', kind: 'text', source: 'person', required: true },
      { key: 'rcLogNote', label: 'Robot Controller log note', kind: 'text', source: 'person' },
    ],
  },
  {
    id: 'B1',
    title: 'B1 No interference with a live Driver Hub',
    checks: 'OpenArena looking for the hub never disturbs a Driver Hub that already holds it.',
    before: [
      'The Driver Hub is connected and GW Bench TeleOp is running.',
      "Join this computer to the hub's Wi-Fi in Windows. Windows asks for the hub password. OpenArena never does.",
      'Someone watches the Driver Hub screen for the whole test.',
    ],
    steps: ['OpenArena sends only discovery for 60 s and counts the answers.', 'If the hub ever answers that the seat is free, OpenArena stops sending at once.'],
    passWhen: ['Every answer says another Driver Station holds the hub: at least 50, and no free seat.', 'No takeover.', 'The Driver Hub never dropped, and the robot never changed state.'],
    variants: [{ id: '', label: 'Discovery probe, 60 s', plan: 1, unit: 'Run', automated: true }],
    fields: [
      { key: 'discoverySent', label: 'Discovery sent', kind: 'count', source: 'auto' },
      { key: 'answeredOtherDs', label: 'Answered: another Driver Station is connected', kind: 'count', source: 'auto', want: { atLeast: 50 } },
      { key: 'answeredFreeSeat', label: 'Answered: free seat', kind: 'count', source: 'auto', want: { eq: 0 } },
      { key: 'takeover', label: 'Takeover', kind: 'yesNo', source: 'auto', want: { no: true } },
      { key: 'driverHubDropped', label: 'The Driver Hub dropped its connection', kind: 'yesNo', source: 'person', want: { no: true } },
      { key: 'robotChangedState', label: 'The robot changed state', kind: 'yesNo', source: 'person', want: { no: true } },
      { key: 'rcLogNewPeer', label: 'The Robot Controller log shows a new peer', kind: 'yesNo', source: 'person', want: { no: true } },
    ],
  },
  {
    id: 'B2',
    title: 'B2 Pairing when the seat is free',
    checks: 'OpenArena pairs quickly, reads the OpMode list and the robot state, and keeps a short round trip.',
    before: ['Turn the Driver Hub off. Off, not asleep.'],
    steps: ['Press Continue once the Driver Hub is off.', 'OpenArena pairs 5 times, 3 s apart, and holds each pairing for 20 s.'],
    passWhen: ['Every pairing took 2000 ms or less.', 'The OpMode list and the state notify arrived on every pairing.', 'The round trip p95 is under 50 ms (proposed).', 'The Driver Hub was off.'],
    variants: [{ id: '', label: 'Pairings', plan: 5, unit: 'Pairing', automated: true }],
    fields: [
      { key: 'pairMsMax', label: 'Slowest pairing, ms', kind: 'ms', source: 'auto', want: { atMost: 2000 } },
      { key: 'listEveryPairing', label: 'OpMode list on every pairing', kind: 'yesNo', source: 'auto', want: { yes: true } },
      { key: 'stateNotifyEveryPairing', label: 'State notify on every pairing', kind: 'yesNo', source: 'auto', want: { yes: true } },
      { key: 'rttSamples', label: 'Round trip samples', kind: 'count', source: 'auto' },
      { key: 'rttMedianMs', label: 'Round trip median, ms', kind: 'ms', source: 'auto' },
      { key: 'rttP95Ms', label: 'Round trip p95, ms', kind: 'ms', source: 'auto', want: { below: 50 } },
      { key: 'rttMaxMs', label: 'Round trip max, ms', kind: 'ms', source: 'auto' },
      { key: 'robocolVersion', label: 'Robocol version', kind: 'count', source: 'auto' },
      { key: 'sdk', label: 'FTC SDK version', kind: 'text', source: 'auto' },
      { key: 'driverHubWasOff', label: 'The Driver Hub was off', kind: 'yesNo', source: 'person', want: { yes: true } },
    ],
  },
  {
    id: 'B3',
    title: 'B3 INIT, START, STOP',
    checks: 'Every INIT, START, and STOP is acked, and the hub reports each change quickly.',
    before: ['The Driver Hub is off.', 'GW Bench TeleOp is on the hub.'],
    steps: ['Each cycle: INIT the OpMode, wait 1 s, START, wait 3 s, STOP.', 'The next cycle starts 1 s after the STOP notify.', 'Watch the motor spin on each START and stop on each STOP.'],
    passWhen: ['Every INIT, START, and STOP was acked.', 'No notify took over 200 ms.', 'The motor moved on every START and never after a STOP.'],
    variants: [{ id: '', label: 'Cycles', plan: 50, unit: 'Cycle', automated: true }],
    fields: [
      { key: 'initAcks', label: 'INIT acks', kind: 'count', source: 'auto', want: { eqTrials: true } },
      { key: 'runAcks', label: 'START acks', kind: 'count', source: 'auto', want: { eqTrials: true } },
      { key: 'stopAcks', label: 'STOP acks', kind: 'count', source: 'auto', want: { eqTrials: true } },
      { key: 'notifyOver200', label: 'Notifies over 200 ms', kind: 'count', source: 'auto', want: { eq: 0 } },
      { key: 'ackMaxMs', label: 'Slowest ack, ms', kind: 'ms', source: 'auto' },
      { key: 'initNotifyMaxMs', label: 'Slowest INIT notify, ms', kind: 'ms', source: 'auto' },
      { key: 'runNotifyMaxMs', label: 'Slowest START notify, ms', kind: 'ms', source: 'auto' },
      { key: 'stopNotifyMaxMs', label: 'Slowest STOP notify, ms', kind: 'ms', source: 'auto' },
      { key: 'startsWithNoMotion', label: 'STARTs with no motion', kind: 'count', source: 'person', want: { eq: 0 } },
      { key: 'motionAfterStop', label: 'Motion after a STOP', kind: 'yesNo', source: 'person', want: { no: true } },
    ],
  },
  {
    id: 'B4',
    title: 'B4 AUTO to TeleOp',
    checks: 'A whole match through the practice path: AUTO, its scheduled STOP, the TeleOp INIT, the TeleOp START, and the STOP at 0:00.',
    before: ['The Driver Hub is off.', 'GW Bench Auto preselects GW Bench TeleOp.'],
    steps: [
      'OpenArena runs a match with the season timing: 30 s AUTO, 8 s transition, 120 s TeleOp, unless the event pack says otherwise.',
      'Press "Robot is on the bench and clear", let OpenArena INIT GW Bench Auto, then press GO.',
      'Watch for no motion in the transition.',
    ],
    passWhen: ['The TeleOp came from the AUTO OpMode\'s preselect.', 'The AUTO STOP notify arrived before the TeleOp INIT was sent.', 'All 5 phases were notified.', 'No motion in the transition.'],
    variants: [{ id: '', label: 'Matches', plan: 3, unit: 'Match', automated: true }],
    fields: [
      { key: 'teleopFromAutoTransition', label: 'TeleOp came from the AUTO preselect', kind: 'yesNo', source: 'auto', want: { yes: true } },
      { key: 'stopBeforeTeleopInit', label: 'AUTO STOP notify before the TeleOp INIT', kind: 'yesNo', source: 'auto', want: { yes: true } },
      { key: 'allPhasesNotified', label: 'All 5 phases notified', kind: 'yesNo', source: 'auto', want: { yes: true } },
      { key: 'notifyMaxMs', label: 'Slowest notify, ms', kind: 'ms', source: 'auto' },
      { key: 'motionInTransition', label: 'Motion in the transition', kind: 'yesNo', source: 'person', want: { no: true } },
      { key: 'autoMotionSeen', label: 'Motion seen in AUTO', kind: 'yesNo', source: 'person', want: { yes: true } },
      { key: 'teleopMotionSeen', label: 'Motion seen in TeleOp', kind: 'yesNo', source: 'person', want: { yes: true } },
    ],
  },
  {
    id: 'B5',
    title: 'B5 STOP latency',
    checks: "How fast OpenArena's STOP stops the motor, with lost STOP packets, a START already on the wire, and a slow OpMode exit.",
    before: ['The Driver Hub is off.', 'The camera is running.'],
    steps: [
      'Variants a, b, and e: OpenArena starts the OpMode and shows "Motor running. Press STOP." Press the big STOP button on camera.',
      'Variant b: OpenArena does not send its first 3 STOP packets, to show the re-send.',
      'Variant c: OpenArena runs it alone. It sends START with its first copy held back, then STOP 50 ms later, and checks that no START went after the STOP.',
      'Variant e uses GW Slow Exit, which keeps running for 800 ms after STOP.',
      'From the video, enter the slowest stop for each variant and how many trials you measured.',
    ],
    passWhen: ['Every STOP was acked.', 'Variant b: the ack came after the 4th send.', 'Variant c: no START sent after the STOP and no START notify.', 'No trial over 500 ms on video.'],
    variants: [
      { id: 'a', label: 'a: plain STOP', plan: 20, unit: 'Trial', automated: true },
      { id: 'b', label: 'b: first 3 STOP packets not sent', plan: 20, unit: 'Trial', automated: true },
      { id: 'c', label: 'c: START then STOP', plan: 20, unit: 'Trial', automated: true },
      { id: 'e', label: 'e: slow exit', plan: 20, unit: 'Trial', automated: true },
    ],
    fields: [
      { key: 'stopAcks', label: 'STOP acks', kind: 'count', source: 'auto', want: { eqTrials: true } },
      { key: 'ackMsMax', label: 'Slowest STOP ack, ms', kind: 'ms', source: 'auto' },
      { key: 'notifyMsMax', label: 'Slowest STOP notify, ms', kind: 'ms', source: 'auto', variants: ['a', 'b', 'e'] },
      { key: 'sendsBeforeAckMin', label: 'Fewest STOP sends before the ack', kind: 'count', source: 'auto', variants: ['b'], want: { atLeast: 4 } },
      { key: 'runSentAfterStop', label: 'START sent after the STOP', kind: 'count', source: 'auto', variants: ['c'], want: { eq: 0 } },
      { key: 'runNotifyAfterStop', label: 'START notify after the STOP', kind: 'count', source: 'auto', variants: ['c'], want: { eq: 0 } },
      { key: 'slowExitLagMaxMs', label: 'Slowest exit, ms', kind: 'ms', source: 'auto', variants: ['e'], hint: 'Over 1500 ms means the escalation threshold needs review.' },
      { key: 'videoStopFramesMax', label: 'Slowest stop on video, frames', kind: 'frames', source: 'person', variants: ['a', 'b', 'e'], required: true },
      { key: 'trialsOver500', label: 'Trials over 500 ms on video', kind: 'count', source: 'person', variants: ['a', 'b', 'e'], want: { eq: 0 } },
      { key: 'trialsMeasuredOnVideo', label: 'Trials measured on video', kind: 'count', source: 'person', variants: ['a', 'b', 'e'], required: true },
      { key: 'motionAfterStop', label: 'Motion after the STOP', kind: 'yesNo', source: 'person', variants: ['c'], want: { no: true } },
    ],
  },
  {
    id: 'B6',
    title: 'B6 Silence stop',
    checks: 'When OpenArena goes quiet, the FTC software stops the robot on its own in about 2 s.',
    before: ['The Driver Hub is off.', 'The camera is running.', 'A person is at the power switch.'],
    steps: [
      'Each trial: OpenArena pairs, INITs and STARTs GW Bench TeleOp, and runs it 2 s. Then you make the silence on camera.',
      'Variant a: press "Go silent now".',
      'Variant b: end the OpenArena core from Task Manager. Enter the results by hand.',
      'Variant c: turn Wi-Fi off from the taskbar, then back on, and rejoin the hub network.',
      'Variant d: hold the laptop power button. Enter the results by hand.',
      'Variant e: carry the laptop out of range while someone else films.',
      'After each trial OpenArena pairs again and reads the OpMode the hub reports.',
      'Check the Robot Controller log for "Lost connection while running OpMode".',
    ],
    passWhen: ['The hub reported the stop OpMode after every checked trial.', 'The motor stopped in every trial on video.', 'The Robot Controller log shows the lost connection.'],
    variants: [
      { id: 'a', label: 'a: OpenArena goes silent', plan: 20, unit: 'Trial', automated: true },
      { id: 'b', label: 'b: the core ends', plan: 3, unit: 'Trial', automated: false, planNote: 'Research plan 20, set 3: each core restart spends the desktop app\'s restart budget of 3 in 10 minutes.' },
      { id: 'c', label: 'c: Wi-Fi off', plan: 20, unit: 'Trial', automated: false, planNote: 'OpenArena drives each trial and shows its check, but you enter the results: a socket on a Wi-Fi network that went away may not come back.' },
      { id: 'd', label: 'd: laptop power off', plan: 3, unit: 'Trial', automated: false, planNote: 'Research plan 20, set 3: each trial needs a full laptop restart.' },
      { id: 'e', label: 'e: out of range', plan: 5, unit: 'Trial', automated: false, planNote: 'Research plan 20, set 5: each trial needs a walk away and back. OpenArena drives each trial; you enter the results.' },
    ],
    fields: [
      { key: 'trialsChecked', label: 'Trials OpenArena could check', kind: 'count', source: 'auto', hint: 'A trial is checked when the hub reports its state after the silence. If it never does, B6 rests on the video alone.' },
      { key: 'stoppedOnRepair', label: 'Hub reported the stop OpMode on the next pairing', kind: 'count', source: 'auto', want: { eqKey: 'trialsChecked' } },
      { key: 'rcStopNotifyWhileSilentMs', label: 'Hub STOP notify seen while silent, ms after the silence', kind: 'ms', source: 'auto', variants: ['a'] },
      { key: 'videoStopMsMax', label: 'Slowest stop on video, ms after the silence', kind: 'ms', source: 'person', required: true, hint: 'Expect 2000 to 2500 ms, up to about 3000 ms.' },
      { key: 'trialsMotorDidNotStop', label: 'Trials where the motor did not stop', kind: 'count', source: 'person', want: { eq: 0 } },
      { key: 'rcLogLostConnection', label: 'The Robot Controller log shows the lost connection', kind: 'yesNo', source: 'person', want: { yes: true } },
    ],
  },
  {
    id: 'B6b',
    title: 'B6b Second silence',
    checks: 'After a first silence and a new pairing, a second silence still stops the robot.',
    before: ['The Driver Hub is off.', 'The camera is running.'],
    steps: [
      'Each trial: pair, INIT and START, then OpenArena holds its sends for 2.5 s.',
      'OpenArena pairs again with discovery, INITs and STARTs again, and holds its sends for 2.5 s again.',
      'The trial passes when the hub reports the stop OpMode after the second silence.',
    ],
    passWhen: ['The second silence stopped the robot in every trial.', 'The video shows the motor stopping each time.'],
    variants: [{ id: '', label: 'Rule variant', plan: 20, unit: 'Trial', automated: true }],
    fields: [
      { key: 'trialsChecked', label: 'Trials OpenArena could check', kind: 'count', source: 'auto' },
      { key: 'secondSilenceStopped', label: 'Second silence stopped', kind: 'count', source: 'auto', want: { eqKey: 'trialsChecked' } },
      { key: 'videoConfirmed', label: 'The video shows the motor stopping each time', kind: 'yesNo', source: 'person', want: { yes: true } },
    ],
  },
  {
    id: 'B7',
    title: 'B7 Hand back',
    checks: 'OpenArena lets go of the robot cleanly, and the Driver Hub takes it back with nothing starting on its own.',
    before: ['Run B6 first in this bench session.'],
    steps: [
      'Press "Release the robot". OpenArena sends STOP until the hub reports it, then closes its socket.',
      'Turn the Driver Hub on, then press "The Driver Hub is on".',
      'OpenArena listens for 10 s with discovery only and checks that the Driver Hub holds the robot.',
      "Compare the hub's clock and time zone with this computer's.",
    ],
    passWhen: ['The release STOP was acked.', 'The Driver Hub holds the robot.', 'The Driver Hub paired normally and nothing restarted on its own.', "The hub's clock and time zone are right."],
    variants: [{ id: '', label: 'Release', plan: 1, unit: 'Run', automated: true }],
    fields: [
      { key: 'releaseStopAcked', label: 'Release STOP acked', kind: 'yesNo', source: 'auto', want: { yes: true } },
      { key: 'driverHubHoldsSeat', label: 'The Driver Hub holds the robot', kind: 'yesNo', source: 'auto', want: { yes: true } },
      { key: 'tzSent', label: 'Time zone OpenArena sent', kind: 'text', source: 'auto' },
      { key: 'driverHubPairedNormally', label: 'The Driver Hub paired normally', kind: 'yesNo', source: 'person', want: { yes: true } },
      { key: 'nothingRestartedOnItsOwn', label: 'Nothing restarted on its own', kind: 'yesNo', source: 'person', want: { yes: true } },
      { key: 'hubClockCorrect', label: "The hub's clock is right", kind: 'yesNo', source: 'person', want: { yes: true } },
      { key: 'hubTimeZoneCorrect', label: "The hub's time zone is right", kind: 'yesNo', source: 'person', want: { yes: true } },
    ],
  },
] satisfies BenchTestDef[]);

export const BENCH_OPMODES = Object.freeze({ auto: 'GW Bench Auto', teleop: 'GW Bench TeleOp', slowExit: 'GW Slow Exit', note: BENCH_OPMODES_NOTE });

export function benchTest(id: string): BenchTestDef | undefined {
  return BENCH_TESTS.find((t) => t.id === id);
}

export function benchVariant(test: BenchTestDef, variant: string): BenchVariant | undefined {
  return test.variants.find((v) => v.id === variant);
}

/** "B3" or "B5 variant a". */
export function benchLabel(test: string, variant: string): string {
  return variant ? `${test} variant ${variant}` : test;
}

/** The fields one variant of a test has. */
export function benchFields(test: BenchTestDef, variant: string): BenchField[] {
  return test.fields.filter((f) => !f.variants || f.variants.includes(variant));
}

/** Frames at `fps` to whole ms. framesToMs(20, 240) is 83. */
export function framesToMs(frames: number, fps = BENCH_VIDEO_FPS): number {
  return Math.round((frames / fps) * 1000);
}

function wantWords(w: BenchWant, trials: number | null, measured: BenchMeasured): string {
  if ('eqKey' in w) return `${shown(measured[w.eqKey] ?? null)}, the trials checked`;
  if ('yes' in w) return 'yes';
  if ('no' in w) return 'no';
  if ('eq' in w) return String(w.eq);
  if ('atLeast' in w) return `at least ${w.atLeast}`;
  if ('atMost' in w) return `at most ${w.atMost}`;
  if ('below' in w) return `under ${w.below}`;
  return trials === null ? 'the number of trials' : `${trials}, the number of trials`;
}

function meets(w: BenchWant, v: BenchValue, trials: number | null, measured: BenchMeasured): boolean {
  if ('eqKey' in w) return typeof v === 'number' && v === measured[w.eqKey];
  if ('yes' in w) return v === true;
  if ('no' in w) return v === false;
  if (typeof v !== 'number' || !Number.isFinite(v)) return false;
  if ('eq' in w) return v === w.eq;
  if ('atLeast' in w) return v >= w.atLeast;
  if ('atMost' in w) return v <= w.atMost;
  if ('below' in w) return v < w.below;
  return trials !== null && v === trials;
}

function shown(v: BenchValue): string {
  if (v === true) return 'yes';
  if (v === false) return 'no';
  if (v === null || v === undefined || v === '') return 'not entered';
  return String(v);
}

/**
 * Why Pass is refused for this variant, as sentences; empty means Pass may be
 * saved. OpenArena's numbers and the person's entries are checked the same
 * way, and the trials must reach the catalog plan.
 */
export function benchPassProblems(testId: string, variant: string, measured: BenchMeasured, trials: number | null): string[] {
  const test = benchTest(testId);
  if (!test) return ['OpenArena does not know that bench test.'];
  const v = benchVariant(test, variant);
  if (!v) return [`${testId} has no variant ${variant || '(none)'}.`];
  const out: string[] = [];
  if (trials === null || !Number.isFinite(trials) || trials < v.plan) {
    out.push(`${benchLabel(test.id, variant)} needs ${v.plan} ${v.plan === 1 ? v.unit.toLowerCase() : `${v.unit.toLowerCase()}s`}; ${trials ?? 0} ran.`);
  }
  for (const f of benchFields(test, variant)) {
    const value = measured[f.key] ?? null;
    if (f.want) {
      if (!meets(f.want, value, trials, measured)) out.push(`${f.label}: ${shown(value)}. The pass rule needs ${wantWords(f.want, trials, measured)}.`);
    } else if (f.required && (value === null || value === '')) {
      out.push(`${f.label}: not entered.`);
    }
  }
  return out;
}

export interface BenchHub {
  hubKey: string;
  label: string;
  serial: string;
  /** The hub's Wi-Fi hardware address (BSSID), lower case with colons. */
  bssid: string | null;
  /** True when a person typed the hardware address because Windows hid it. */
  bssidTyped: boolean;
  ssid: string | null;
  rcAppVersion: string | null;
  dsAppVersion: string | null;
  /** From the hub's own discovery reply (B2). */
  robocolVersion: number | null;
  /** As words, such as "12.0, built September 2026" (B2). */
  sdk: string | null;
  createdAt: string;
}

export interface BenchResultRecord {
  at: string;
  test: string;
  variant: string;
  result: 'pass' | 'fail' | 'notRun';
  measured: BenchMeasured;
  notes: string;
  runId: string | null;
  trials: number | null;
  planTrials: number | null;
  sdk: string | null;
  robocolVersion: number | null;
  rcAppVersion: string | null;
  bssid: string | null;
  openArenaVersion: string;
  byRole: string;
}

export interface BenchLive {
  /** The hardware address Windows reports for this computer's Wi-Fi now; null when unknown or hidden. */
  bssid: string | null;
  /** After pairing: what the hub reports now. Null before pairing (not checked then). */
  sdk?: string | null;
  robocolVersion?: number | null;
}

export type BenchStatus = 'pass' | 'fail' | 'notRun' | 'stale';

export interface BenchVariantStatus {
  test: string;
  variant: string;
  status: BenchStatus;
  /** The latest record, if any. */
  latest: BenchResultRecord | null;
  /** Why it does not count, when it does not. */
  says: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

function dateWords(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** The status of one variant on one hub: the latest record decides, so a later fail re-locks. */
export function benchVariantStatus(
  testId: string,
  variant: string,
  hub: BenchHub | null,
  results: readonly BenchResultRecord[],
  openArenaVersion: string,
  now: number,
): BenchVariantStatus {
  const test = benchTest(testId);
  const v = test ? benchVariant(test, variant) : undefined;
  const label = benchLabel(testId, variant);
  let latest: BenchResultRecord | null = null;
  for (const r of results) {
    if (r.test !== testId || (r.variant ?? '') !== variant) continue;
    if (!latest || Date.parse(r.at) >= Date.parse(latest.at)) latest = r;
  }
  if (!latest || latest.result === 'notRun') return { test: testId, variant, status: 'notRun', latest, says: [`${label} has not passed.`] };
  if (latest.result === 'fail') return { test: testId, variant, status: 'fail', latest, says: [`${label} failed on ${dateWords(latest.at)}.`] };
  const says: string[] = [];
  const plan = v?.plan ?? Number.POSITIVE_INFINITY;
  if (latest.trials === null || latest.trials < plan) says.push(`${label} passed with ${latest.trials ?? 0} of ${plan} trials. The gate needs the full plan.`);
  if (now - Date.parse(latest.at) > BENCH_PASS_MAX_AGE_DAYS * DAY_MS) says.push(`${label} passed more than ${BENCH_PASS_MAX_AGE_DAYS} days ago.`);
  if (hub) {
    if ((latest.sdk ?? null) !== (hub.sdk ?? null)) says.push(`The hub now reports SDK ${hub.sdk ?? 'unknown'}. ${label} passed on SDK ${latest.sdk ?? 'unknown'}.`);
    if ((latest.robocolVersion ?? null) !== (hub.robocolVersion ?? null)) says.push(`The hub now reports Robocol ${hub.robocolVersion ?? 'unknown'}. ${label} passed on Robocol ${latest.robocolVersion ?? 'unknown'}.`);
    if ((latest.rcAppVersion ?? null) !== (hub.rcAppVersion ?? null)) says.push(`The Robot Controller app is now ${hub.rcAppVersion ?? 'not entered'}. ${label} passed on ${latest.rcAppVersion ?? 'an unrecorded version'}.`);
    if ((latest.bssid ?? null) !== (hub.bssid ?? null)) says.push(`${label} passed on another hub hardware address.`);
  }
  if (latest.openArenaVersion !== openArenaVersion) says.push(`OpenArena changed version since ${label} passed.`);
  return { test: testId, variant, status: says.length > 0 ? 'stale' : 'pass', latest, says };
}

/** Every gate variant: each test's variants, in catalog order. */
export function benchGateVariants(): Array<{ test: BenchGateTest; variant: string }> {
  return BENCH_TESTS.flatMap((t) => t.variants.map((v) => ({ test: t.id, variant: v.id })));
}

export interface BenchGateInput {
  hub: BenchHub | null;
  results: readonly BenchResultRecord[];
  live: BenchLive;
  openArenaVersion: string;
  now: number;
}

export interface BenchGate {
  open: boolean;
  says: string[];
  /** Gate variants that do not count yet, as labels ("B3", "B5 variant a"). */
  pending: string[];
}

/**
 * Opens Mode D practice matches on this one hub only, when every bench test
 * B0 to B7 (every variant) passed on it with the full plan, the same hub
 * software and Robot Controller app, the same OpenArena build, and this
 * computer is on that hub now. Never opens 'on', official events, more than
 * one robot, or the relay. B8 to B16 are never required here, and never
 * passed by it.
 */
export function benchGate(input: BenchGateInput): BenchGate {
  const { hub, results, live, openArenaVersion, now } = input;
  if (!hub) return { open: false, says: ['Pick or save the hub under test first.'], pending: benchGateVariants().map((g) => benchLabel(g.test, g.variant)) };
  if (hub.hubKey === SIMULATOR_HUB_KEY) return { open: false, says: ['Simulator results never unlock a real hub.'], pending: [] };
  const says: string[] = [];
  const pending: string[] = [];
  let versionSaid = false;
  for (const g of benchGateVariants()) {
    const s = benchVariantStatus(g.test, g.variant, hub, results, openArenaVersion, now);
    if (s.status === 'pass') continue;
    pending.push(benchLabel(g.test, g.variant));
    for (const line of s.says) {
      if (line.startsWith('OpenArena changed version')) {
        if (versionSaid) continue;
        versionSaid = true;
        says.push('OpenArena changed version since the bench passed.');
        continue;
      }
      if (!says.includes(line)) says.push(line);
    }
  }
  if (!hub.bssid) says.push('The hub record has no hardware address. Read Wi-Fi again, or type it, and save the hub.');
  else if (live.bssid === null) says.push('OpenArena cannot read which hub this computer is on. In Windows, turn on location access for desktop apps, then read Wi-Fi again.');
  else if (live.bssid.toLowerCase() !== hub.bssid.toLowerCase()) says.push('This computer is on a different hub. The hardware address does not match.');
  if (live.sdk !== undefined && live.sdk !== null && hub.sdk !== null && live.sdk !== hub.sdk) says.push(`The hub now reports SDK ${live.sdk}. The bench passed on SDK ${hub.sdk}.`);
  if (live.robocolVersion !== undefined && live.robocolVersion !== null && hub.robocolVersion !== null && live.robocolVersion !== hub.robocolVersion) {
    says.push(`The hub now reports Robocol ${live.robocolVersion}. The bench passed on Robocol ${hub.robocolVersion}.`);
  }
  return { open: says.length === 0 && pending.length === 0, says, pending };
}

/** Normalizes a typed or read hardware address to lower case with colons; null when it is not one. */
export function normalizeBssid(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  const hex = text.trim().toLowerCase().replace(/[^0-9a-f]/g, '');
  if (hex.length !== 12) return null;
  return hex.match(/.{2}/g)!.join(':');
}
