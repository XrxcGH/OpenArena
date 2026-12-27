// @ts-check
/**
 * The core's clock on a page: this device's clock plus the difference the core
 * answered. A computer that sets its clock during the day is noticed, this one
 * or the core's, and the core is asked again. Every screen and tablet keeps time with this.
 */

import { measureClockOffset } from './client.js';

/** This device's clock moved by more than this since the core's time was measured: it is measured again. */
const CLOCK_SLIP_MS = 250;
/** The core's clock looks this far back: more than a message that was only late on its way. */
const CORE_BACK_MS = 1000;

export function coreClock() {
  let offset = 0;
  /** True once the core's clock was measured; until then its hello sets the time. */
  let measured = false;
  /** This device's wall clock minus its steady clock when that was. They part when the computer sets its clock. */
  let apart = 0;
  let watching = false;
  /** Counts questions, so an answer that sat on a dead link is dropped. */
  let asked = 0;

  /** Asks the core for its time. Keeps the last difference when no answer comes. */
  const measure = async () => {
    const mine = ++asked;
    const was = Date.now() - performance.now();
    try {
      const o = await measureClockOffset();
      if (mine !== asked) return;
      offset = o;
      apart = was;
      measured = true;
    } catch {
      // Keep the last offset.
    }
  };

  const again = () => {
    if (watching) return;
    watching = true;
    void measure().finally(() => (watching = false));
  };

  return {
    /** The core's time, in ms. */
    now: () => Date.now() + offset,
    /** The time from one of the core's messages: a first reading, and later the sign that a clock was set. @param {number} o */
    hello: (o) => {
      if (!measured) offset = o;
      else if (o - offset > CLOCK_SLIP_MS || offset - o > CORE_BACK_MS) again();
    },
    measure,
    /** Call this often while the link is up: a computer that set its clock would show a wrong time until the next link. */
    watch: () => {
      if (measured && Math.abs(Date.now() - performance.now() - apart) >= CLOCK_SLIP_MS) again();
    },
  };
}
