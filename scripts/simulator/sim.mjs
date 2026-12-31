// The simulated event: its crew, its settings, and the walk through the steps.
// It only talks to the core over its routes.

import { daySeason, firstDayPlan, shapeFromProfile, solveDay } from '@openarena/domain';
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

/** The date and the time of day in a time zone. */
function dayAndTime(ms, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** A whole event has to fit in the day. Later than 9 here, the event is held where it is about 8 in the morning now. */
export function eventZone(ms, here = Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC') {
  const { time } = dayAndTime(ms, here);
  if (time >= '05:00' && time < '09:00') return here;
  let ahead = 8 - new Date(ms).getUTCHours();
  if (ahead < -12) ahead += 24;
  // The sign of these names is the other way around.
  return ahead === 0 ? 'UTC' : `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
}

/** The key of a simulated event. The core has to start with it. */
export const eventKeyOf = (program) => `simulation-${program}`;

export class Simulation {
  lines = [];
  errors = [];
  counts = { matches: 0, stops: 0, replays: 0, fun: 0 };
  incidents = [];
  /** The match that is being played, so a step that is tried again goes on with it. */
  playing = null;
  /** What other steps keep, for when they are tried again. */
  kept = {};
  live = null;
  champion = null;
  part = null;
  step = null;
  done = {};
  finished = false;
  stations = [];
  /** The referee tablets, by seat. */
  referees = {};
  crew = null;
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
    // Refused when it is set already, by a try whose answer was lost. Then the code signs in.
    if (!(await this.admin.post('/api/wizard/admin-code', { code: this.code, confirm: this.code })).ok) await this.admin.signIn();
    this.timeZone = eventZone(Date.now());
    const today = dayAndTime(Date.now(), this.timeZone).date;
    await this.admin.must('/api/event/settings', {
      settings: {
        eventKey: eventKeyOf(this.program),
        name: this.name,
        shortName: MARK,
        startDate: today,
        endDate: today,
        timeZone: this.timeZone,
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
    this.say('Admin', `${this.name}: ${this.teams.length} test teams. Its time zone is ${this.timeZone}.`);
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

  /** The admin makes the crew and a link for every tablet; each tablet joins with its own. The head referee takes the job with the PIN. */
  async signInCrew() {
    await this.desk.signIn();
    await this.ref.signIn();
    const { starting } = await this.admin.get('/api/crew');
    const setup = { ...starting, headReferee: 'tablet' };
    const [field] = setup.fields;
    const names = Object.fromEntries(field.referees.map((r, i) => [r.refereeId, `Test Referee ${i + 1}`]));
    await this.admin.must('/api/crew/setup', { setup, names });
    this.crew = field;
    const seat = async (seatId, name) => {
      // A tablet that joined and never heard so still has the seat.
      await this.admin.must('/api/crew/free', { seatId });
      const { path } = await this.admin.must('/api/crew/link', { seatId });
      const tablet = new Device(name, { base: this.base, roles: [], code: this.code });
      await tablet.must('/api/crew/join', { token: decodeURIComponent(path.split('#join=')[1]) });
      return tablet;
    };
    for (const r of field.referees) this.referees[r.refereeId] ??= await seat(r.refereeId, names[r.refereeId]);
    for (const s of field.scorers) this.tablets[s.stationId] ??= await seat(s.stationId, s.label);
    // A PIN of this event only, five digits from its code.
    const pin = String(10_000 + ([...this.code].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 90_000, 7)));
    await this.admin.must('/api/crew/pin', { pin, confirm: pin, code: this.code });
    await this.ref.must('/api/head-referee/claim', { fieldId: field.fieldId, pin });
    const { pack, stations, practiceShape } = await this.viewer.get('/api/pack');
    Object.assign(this, { pack, stations, shape: practiceShape });
    await this.checkIn();
    this.#here ??= setInterval(() => void this.checkIn().catch(() => undefined), HERE_MS);
    this.#here.unref();
    this.say('Desk', `The desk, the head referee, ${field.referees.length} referees and ${field.scorers.length} scorers are signed in.`);
  }

  /** The head referee looks at who stands where, and says after how many matches they move. */
  async placeReferees() {
    const { fields } = await this.ref.get('/api/crew');
    const [{ rotation, now }] = fields;
    if (rotation.qualification > 0 || rotation.playoff > 0) await this.ref.must('/api/crew/rotation', { fieldId: this.crew.fieldId, qualification: 2, playoff: 3 });
    this.say('Head referee', `The referees start at ${now.map((p) => p.label).join(', ')}.${rotation.qualification > 0 ? ' They move after every 2 matches.' : ' They stay.'}`);
  }

  /** Every tablet says it is here, as its page does all day. */
  async checkIn() {
    await Promise.all([
      ...this.crew.scorers.map((s) => this.tablets[s.stationId].post('/api/score/presence', { stationId: s.stationId })),
      ...Object.values(this.referees).map((r) => r.get('/api/referee/context')),
      this.ref.get('/api/review'),
    ]);
  }

  /** Who stands at each place now: the referee's tablet, by place. */
  async places() {
    const out = {};
    for (const tablet of Object.values(this.referees)) {
      const { you } = await tablet.get('/api/referee/context');
      if (you) out[you.placeId] = tablet;
    }
    return out;
  }

  /** One tablet sends its count. A place with boxes is scored by the referee who stands there (`places`). */
  async enter(station, matchKey, values, final, places = {}) {
    const tablet = this.tablets[station.stationId] ?? places[station.stationId];
    if (!tablet) throw new Error(`Nobody stands at ${station.label}.`);
    const r = await tablet.post('/api/score/entry', { matchKey, stationId: station.stationId, device: `sim-${station.stationId}`, seq: (this.#seq += 1), values, final });
    // Late for a match that just stopped, or a person has the station: no error, as on a real tablet.
    if (!r.ok && !['entriesClosed', 'stationTaken'].includes(r.code)) throw new Error(`${station.label}: ${[r.says, ...(r.problems ?? [])].join(' ')}`);
  }

  /** The desk plans the day; the plan makes the schedule. */
  async makeSchedule() {
    if (!(await this.state()).schedule.publishedLevels.includes('qualification')) await this.#publishPlan();
    const { matches } = await this.state();
    const starts = matches.order.map((k) => matches.byKey[k].match).filter((m) => m.level === 'qualification').map((m) => Date.parse(m.scheduledStart));
    this.lunchAfter = starts.filter((t) => t < this.kept.lunch).length;
    this.say('Admin', `The schedule has ${starts.length} matches.`);
  }

  async #publishPlan() {
    const { event, schedule } = await this.state();
    const season = daySeason(this.pack, shapeFromProfile(this.profile, []), event.settings);
    const { date } = dayAndTime(this.pace.now(), this.timeZone);
    // Check-in and practice come first.
    const first = Math.ceil((this.pace.now() + 15 * 60_000) / 300_000) * 300_000;
    const at = (ms) => dayAndTime(ms, this.timeZone).time;
    const plan = firstDayPlan(season, { startDate: date, endDate: date, teams: this.teams.length });
    const count = Math.ceil((this.teams.length * this.matchesPerTeam) / season.perMatch);
    this.lunchAfter = Math.ceil(count / 2);
    const lunch = Math.ceil((first + this.lunchAfter * plan.cycleSec * 1000) / 300_000) * 300_000;
    Object.assign(plan, {
      days: [{ date, doors: at(this.pace.now()), first: at(first), stop: '23:00', closes: null }],
      mostEach: this.matchesPerTeam,
      blocks: plan.blocks.map((b) => (b.kind === 'lunch' ? { ...b, min: this.lunchMin, place: { at: 'time', day: 0, time: at(lunch) } } : b)),
    });
    const solved = solveDay(plan, season);
    if (solved.each !== this.matchesPerTeam) this.say('Desk', `The day has room for ${solved.each} matches for each team.`);
    this.kept.lunch = lunch;
    await this.desk.must('/api/day/save', { plan, rev: schedule.day?.rev ?? 0, change: 'The first plan' });
    this.say('Desk', `The day plan is saved: first match ${at(first)}, lunch ${at(lunch)}, one match every ${plan.cycleSec / 60} minutes.`);
    const made = await this.admin.must('/api/day/schedule');
    this.say('Admin', made.says);
    await this.admin.must('/api/day/publish', { rev: made.day.rev, acceptFailedChecks: true });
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

  /** Plays the day from the first step to the last. A step that fails twice waits for a person, or with `onFail` ends the play. */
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
            if (this.onFail && tries >= 2) throw err;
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
      this.say('Simulation', `The day is over: ${this.counts.matches} matches, ${this.counts.fun} fun matches, ${this.errors.length} errors.`);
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
      timeZone: this.timeZone,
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
