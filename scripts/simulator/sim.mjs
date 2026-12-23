// The simulated event: its crew, its settings, and the walk through the steps.
// It only talks to the core over its routes.

import { has } from './routes.mjs';
import { Device } from './crew.mjs';
import { MARK } from './guard.mjs';
import { INCIDENTS } from './incidents.mjs';
import { Pace } from './pace.mjs';
import { PARTS, STEPS } from './steps.mjs';
import { strengths } from './scores.mjs';

const KEPT_LINES = 200;
/** A scorer tablet says it is here this often, also while the simulation is paused. */
const HERE_MS = 5000;
const RETRY_LABEL = 'This step did not work. The simulation tries it again after Next step';

/** A time as the core reads it, with this computer's offset. */
function localIso(ms) {
  const d = new Date(ms);
  const offset = -d.getTimezoneOffset();
  const two = (n) => String(n).padStart(2, '0');
  const abs = Math.abs(offset);
  return `${new Date(ms + offset * 60_000).toISOString().slice(0, 19)}.000${offset < 0 ? '-' : '+'}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

/** The key of a simulated event. The core has to start with it. */
export const eventKeyOf = (program) => `simulation-${program}`;

export class Simulation {
  lines = [];
  errors = [];
  counts = { matches: 0, stops: 0, replays: 0 };
  incidents = [];
  live = null;
  champion = null;
  part = null;
  step = null;
  done = {};
  finished = false;
  stations = [];
  #seq = 0;
  #here = null;

  constructor({ base, code, profile, routes, seed = 'openarena', teamCount, matchesPerTeam, speed = 1, lunchMin = 45, steps = STEPS, onLine = () => undefined, onFail = null }) {
    Object.assign(this, { base, code, profile, program: profile.programId, routes, seed, teamCount, matchesPerTeam, lunchMin, steps, onLine, onFail });
    this.pace = new Pace({ speed });
    const device = (name, roles) => new Device(name, { base, roles, code });
    this.viewer = device('Screens', []);
    this.admin = device('Admin', ['admin']);
    this.desk = device('Desk', ['desk']);
    this.ref = device('Head referee', ['official']);
    this.tablets = {};
    this.name = `${MARK} ${profile.programId.toUpperCase()} test event`;
  }

  has(needs) {
    return has(this.routes, needs);
  }

  say(who, text) {
    const line = { at: Date.now(), who, text };
    this.lines.push(line);
    if (this.lines.length > KEPT_LINES) this.lines.shift();
    this.onLine(line);
  }

  fail(text) {
    this.errors.push({ at: Date.now(), step: this.step?.id ?? null, text });
    this.say('ERROR', text);
  }

  /** Everything the desk sees. */
  async state() {
    const r = await this.desk.get('/api/state');
    if (!r.ok) throw new Error(`The core did not give its state: ${r.says}`);
    return r;
  }

  sideLabel(id) {
    return this.shape.sides.find((s) => s.id === id)?.label ?? id;
  }

  // ---- Set up ----

  async setUpEvent() {
    const range = this.profile.fixtureTeamRange;
    await this.admin.must('/api/wizard/admin-code', { code: this.code, confirm: this.code });
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
    const today = localIso(Date.now()).slice(0, 10);
    await this.admin.must('/api/event/settings', {
      settings: {
        eventKey: eventKeyOf(this.program),
        name: this.name,
        shortName: MARK,
        startDate: today,
        endDate: today,
        timeZone,
        programId: this.program,
        seasonPackId: this.profile.defaultPackId,
        eventTier: 'standard',
        fieldSystemMode: 'allInOne',
        official: false,
        hostKind: 'groundworkInHouse',
        hostName: 'Simulated host',
        fields: [{ fieldId: '1', label: 'Field 1' }],
        pitList: true,
      },
    });
    await this.admin.must('/api/wizard/finish');
    // Only the numbers the program keeps for tests: no real team has one.
    this.teams = Array.from({ length: this.teamCount }, (_, i) => String(range.min + i + 1));
    if (Number(this.teams.at(-1)) > range.max) throw new Error(`This program has test numbers for ${range.max - range.min} teams at most.`);
    this.strength = strengths(this.teams, this.seed);
    // Every sixth name is long, so a screen with too little room shows it.
    const names = this.teams.map((t, i) => (i % 6 === 5 ? `Test Team ${i + 1} with a very long name` : `Test Team ${i + 1}`));
    await this.admin.must('/api/teams/import', { csv: ['number,displayName', ...this.teams.map((t, i) => `${t},${names[i]}`)].join('\n') });
    this.say('Admin', `${this.name}: ${this.teams.length} test teams.`);
  }

  async placePits() {
    const columns = Math.ceil(Math.sqrt(this.teams.length * 1.6));
    await this.admin.must('/api/pits/layout', {
      areas: [{ areaId: 'main', name: 'Main hall', rows: Math.ceil(this.teams.length / columns), columns, labels: { style: 'letters', startRow: 'A', startNumber: 1, skipClosed: false }, cells: [] }],
      randomize: true,
      seed: this.seed,
    });
    this.say('Admin', 'Every team has a pit.');
  }

  async signInCrew() {
    await this.desk.signIn();
    await this.ref.signIn();
    const { pack, stations, practiceShape } = await this.viewer.get('/api/pack');
    Object.assign(this, { pack, stations, shape: practiceShape });
    for (const st of stations) {
      this.tablets[st.stationId] = new Device(st.label, { base: this.base, roles: ['scorer'], code: this.code });
      await this.tablets[st.stationId].signIn();
    }
    await this.checkIn();
    this.#here = setInterval(() => void this.checkIn().catch(() => undefined), HERE_MS);
    this.#here.unref();
    this.say('Desk', `The desk, the head referee and ${stations.length} scorers are signed in.`);
  }

  /** Every scorer tablet says it is here. A station somebody took with a real tablet stays theirs. */
  async checkIn() {
    await Promise.all(this.stations.map((st) => this.tablets[st.stationId].post('/api/score/presence', { stationId: st.stationId })));
  }

  async enter(station, matchKey, values, final) {
    const r = await this.tablets[station.stationId].post('/api/score/entry', { matchKey, stationId: station.stationId, device: `sim-${station.stationId}`, seq: (this.#seq += 1), values, final });
    // Late for a match that just stopped, or a person has the station: no error, as on a real tablet.
    if (!r.ok && !['entriesClosed', 'stationTaken'].includes(r.code)) throw new Error(`${station.label}: ${[r.says, ...(r.problems ?? [])].join(' ')}`);
  }

  async makeSchedule() {
    const { periods, fieldResetSec } = this.pack;
    const matchSec = Math.max(...periods.map((p) => p.endSec));
    // The next match every whole minute, with a little more than the field reset.
    const cycleTimeSec = Math.ceil((matchSec + fieldResetSec + 60) / 60) * 60;
    const perMatch = this.shape.sides.length * this.shape.teamsPerSide;
    const count = Math.ceil((this.teams.length * this.matchesPerTeam) / perMatch);
    this.lunchAfter = Math.ceil(count / 2);
    // Check-in and practice come first.
    const first = Math.ceil((this.pace.now() + 15 * 60_000) / 300_000) * 300_000;
    const lunch = first + this.lunchAfter * cycleTimeSec * 1000;
    const { result } = await this.admin.must('/api/schedule/generate', {
      matchesPerTeam: this.matchesPerTeam,
      cycleTimeSec,
      seed: this.seed,
      startAt: localIso(first),
      iterations: 20_000,
      breaks: [{ kind: 'lunch', startsAt: localIso(lunch), endsAt: localIso(lunch + this.lunchMin * 60_000), label: 'Lunch' }],
    });
    await this.admin.must('/api/schedule/publish', { draftId: result.draftId, acceptFailedChecks: true });
    this.say('Admin', `The schedule has ${count} matches, one every ${cycleTimeSec / 60} minutes.`);
  }

  // ---- During the day ----

  /** Shows a status card on every screen for a while, with the time it ends, then takes it off. */
  async card(kind, message, wait) {
    const { pace } = this;
    const until = wait.until ?? pace.now() + wait.seconds * 1000;
    const real = pace.speed === 0 ? until - pace.now() : (until - pace.now()) / pace.speed;
    await this.desk.must('/api/status-card', { kind, message, ...(kind === 'custom' ? {} : { returnAt: new Date(Date.now() + real).toISOString() }) });
    await pace.wait({ ...wait, until });
    await this.desk.must('/api/status-card', { kind: 'cleared' });
  }

  /** STOP on the control page: the core first, then the simulation holds. */
  async stopAll() {
    const r = await this.desk.post('/api/robot/stop-all');
    this.pace.setPaused(true);
    this.say('Control page', r.ok ? 'STOP. The simulation is paused.' : `STOP did not work: ${r.says}`);
    return r;
  }

  jump(part) {
    const to = PARTS.findIndex((p) => p.id === part);
    const at = PARTS.findIndex((p) => p.id === this.part);
    if (to < 0) return 'There is no such part of the day.';
    if (to <= at || this.finished) return 'That part of the day is over. Start a new simulation to see it again.';
    this.pace.jump(part);
    return null;
  }

  status(step) {
    if (this.done[step.id]) return this.done[step.id];
    if (this.step === step) return 'now';
    if (!this.has(step.needs)) return 'missing';
    return step.run ? 'later' : 'todo';
  }

  /** Plays the day from the first step to the last. A step that fails twice waits for a person. */
  async play() {
    try {
      for (const step of this.steps) {
        this.step = null;
        if (this.pace.jumpTo === step.part) this.pace.jump(null);
        this.part = step.part;
        if (!this.has(step.needs) || !step.run) continue;
        await this.pace.gate('Paused');
        this.step = step;
        for (let tries = 1; ; tries += 1) {
          try {
            await step.run(this);
            break;
          } catch (err) {
            this.fail(`${step.title}: ${err.message}`);
            if (this.onFail) throw err;
            if (tries < 2) {
              await this.pace.wait({ seconds: 3, min: 2000, label: 'This step did not work. It is tried again' });
            } else {
              this.pace.jump(null);
              this.pace.setPaused(true);
              await this.pace.wait({ label: RETRY_LABEL });
            }
          }
        }
        this.done[step.id] = 'done';
      }
      this.step = null;
      this.pace.jump(null);
      this.finished = true;
      this.say('Simulation', `The day is over: ${this.counts.matches} matches, ${this.errors.length} errors.`);
    } finally {
      clearInterval(this.#here);
    }
  }

  view() {
    return {
      name: this.name,
      program: this.program,
      seed: this.seed,
      pace: this.pace.view(),
      part: this.part,
      step: this.step ? { id: this.step.id, title: this.step.title } : null,
      parts: PARTS,
      steps: this.steps.map((s) => ({ id: s.id, part: s.part, title: s.title, status: this.status(s) })),
      incidents: INCIDENTS.map((x) => ({ id: x.id, title: x.title, nth: x.nth, done: this.incidents.includes(x.id) })),
      live: this.live,
      counts: this.counts,
      champion: this.champion,
      errors: this.errors.slice(-20),
      errorCount: this.errors.length,
      lines: this.lines.slice(-60),
      finished: this.finished,
    };
  }
}
