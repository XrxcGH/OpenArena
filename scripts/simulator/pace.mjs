// The pace of a simulated day: real time, 4 times as fast, or no waiting.
// It keeps the event's own clock. A match on the field always takes its real
// time on that clock; only the waiting between things gets shorter.

/** Choices on the control page. 0: skip the waiting. */
export const SPEEDS = [1, 4, 0];
const LOOK_MS = 100;

export class Pace {
  #base;
  #real;
  #skipOne = false;
  #wake = () => undefined;
  /** What the crew waits for now, for the control page. */
  waiting = null;
  paused = false;
  speed;
  /** The part of the day a jump goes to, or null. */
  jumpTo = null;
  /** True while a match clock runs in the core, which nothing makes faster. */
  #match = false;

  constructor({ speed = 1, now = Date.now } = {}) {
    this.speed = speed;
    this.clock = now;
    this.#real = now();
    this.#base = this.#real;
  }

  /** No waiting: the skip speed, or on the way to a part of the day. */
  get fast() {
    return this.speed === 0 || this.jumpTo !== null;
  }

  #rate() {
    if (this.#match || this.fast) return 1;
    return this.paused ? 0 : this.speed;
  }

  /** The event's own time, in ms. */
  now() {
    return this.#base + (this.clock() - this.#real) * this.#rate();
  }

  #set(change) {
    this.#base = this.now();
    this.#real = this.clock();
    change();
    this.#wake();
  }

  setSpeed(speed) {
    if (!SPEEDS.includes(speed)) throw new Error('The speed is 1, 4, or 0 for no waiting.');
    this.#set(() => (this.speed = speed));
  }
  setPaused(paused) {
    this.#set(() => (this.paused = paused));
  }
  jump(part) {
    this.#set(() => {
      this.jumpTo = part;
      if (part !== null) this.paused = false;
    });
  }
  setMatch(running) {
    this.#set(() => (this.#match = running));
  }
  /** Puts the event's clock at a time, such as the real one when the playoffs are planned. */
  setClock(ms) {
    this.#set(() => (this.#base = ms));
    this.#base = ms;
  }

  /** Ends the wait of this moment, or, in a match, ends the match early. Works while paused too. */
  next() {
    this.#skipOne = true;
    this.#wake();
  }
  /** True once after next(): the match asks it. */
  takeNext() {
    const was = this.#skipOne;
    this.#skipOne = false;
    return was;
  }

  /**
   * Waits `seconds` of event time, or until the event time `until`. `min`: the
   * real ms a screen still gets with no waiting (none on a jump).
   */
  async wait({ seconds = 0, until = this.now() + seconds * 1000, min = 0, label }) {
    const from = this.clock();
    this.#skipOne = false;
    this.waiting = { label, until };
    for (;;) {
      if (this.#skipOne) break;
      if (!this.paused) {
        if (this.fast ? this.jumpTo !== null || this.clock() - from >= min : this.now() >= until) break;
      }
      await new Promise((done) => {
        const t = setTimeout(done, LOOK_MS);
        this.#wake = () => {
          clearTimeout(t);
          done();
        };
      });
    }
    this.#skipOne = false;
    this.waiting = null;
    if (this.now() < until) this.setClock(until);
  }

  /** Holds here while paused, with nothing to wait for otherwise. */
  async gate(label) {
    if (this.paused) await this.wait({ label });
  }

  view() {
    const w = this.waiting;
    const rate = this.#rate();
    return {
      speed: this.speed,
      paused: this.paused,
      jumpTo: this.jumpTo,
      eventTime: this.now(),
      waiting: w ? { label: w.label, secondsLeft: this.fast || rate === 0 ? null : Math.max(0, Math.ceil((w.until - this.now()) / 1000 / rate)) } : null,
    };
  }
}
