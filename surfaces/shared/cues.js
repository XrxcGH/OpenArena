// @ts-check
/**
 * Sound cues for any timer page. Which cues play, and when, comes from the
 * season pack's sounds; this file only turns them into tones. Browsers play
 * sound only after a tap, so a page calls turnOn() from a button. The choice
 * stays on this device: after a reload sound comes back where the browser
 * allows it, and is `blocked` until one tap where it does not.
 */
import { cuesBetween, matchLength } from './match-clock.js';

/** @typedef {'start' | 'end' | 'abort' | 'cue'} ToneKind */

/** States a match moves to when its clock runs out (the core writes the end at 0:00). */
const ENDED_STATES = new Set(['scoring', 'underReview', 'committed', 'posted']);

/**
 * When a match this screen saw running has just ended, the elapsed seconds of
 * its last running frame, so the cues up to the end (the end buzzer) still
 * play; null otherwise. The screen ticks every 250 ms and the core moves the
 * match on at exactly 0:00, so most last frames fall just short of the end.
 * CuePlayer.passed plays nothing when that frame is 2 s or more before it.
 * @param {{ key: string, sec: number | null, state: string }} last
 * @param {string} key
 * @param {string} state
 * @returns {number | null}
 */
export function endedFrom(last, key, state) {
  if (key === '' || key !== last.key || last.state !== 'running' || last.sec === null) return null;
  return ENDED_STATES.has(state) ? last.sec : null;
}

/**
 * The sounds of one frame of a match screen, and what to keep for the next
 * frame. A screen that lost its link plays no cue of a running match, since the
 * match may be stopped. A match ended early plays the end tone: drive teams
 * watch their robots, and listen.
 * @param {CuePlayer} cues
 * @param {import('./match-clock.js').ClockPack | null} pack
 * @param {{ key: string, sec: number | null, state: string }} last
 * @param {{ key: string, state: string, elapsed: number | null, lost: boolean }} now `elapsed`: seconds since the start, null before one.
 * @returns {{ key: string, sec: number | null, state: string }}
 */
export function matchCues(cues, pack, last, { key, state, elapsed, lost }) {
  if (key === last.key && state === 'aborted' && last.state === 'running') cues.abort();
  // The core ends the match at 0:00, usually between two frames: play what was left up to the end.
  const ended = endedFrom(last, key, state);
  if (pack && ended !== null) {
    const end = matchLength(pack);
    // 2 s or more left is what passed() stays quiet about. Past the end now, it is a screen that stood still.
    if (end - ended >= 2 && elapsed !== null && elapsed < end) cues.tone('end');
    else cues.passed(pack, ended, end);
  }
  let sec = null;
  if (pack && state === 'running' && elapsed !== null) {
    sec = elapsed;
    // A start seen live plays the start cue at 0 s.
    const same = key === last.key;
    const from = same && last.sec !== null ? last.sec : same && last.state === 'loaded' && sec < 2 ? -0.001 : null;
    if (!lost) cues.passed(pack, from, sec);
  }
  return { key, sec, state };
}

/** @type {Record<ToneKind, Array<[number, number, number]>>} frequency, offset, and length in seconds */
const PATTERNS = {
  start: [[880, 0, 0.6]],
  end: [[440, 0, 1.2]],
  abort: [[330, 0, 0.2], [330, 0.3, 0.2], [330, 0.6, 0.2]],
  cue: [[660, 0, 0.18], [660, 0.25, 0.18]],
};

/** Where this device remembers that sound was turned on. */
const SOUND_KEY = 'openarena.sound';

/** @returns {Pick<Storage, 'getItem' | 'setItem'> | null} */
function deviceStore() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export class CuePlayer {
  /** @type {AudioContext | null} */
  #audio = null;

  #wanted = false;
  #store;

  /** @param {Pick<Storage, 'getItem' | 'setItem'> | null} [store] */
  constructor(store = deviceStore()) {
    this.#store = store;
    try {
      this.#wanted = store?.getItem(SOUND_KEY) === 'on';
    } catch {
      // Storage off: sound starts off, as on a new device.
    }
    if (this.#wanted) this.#open();
  }

  /** `on` when a cue can be heard, `blocked` when sound is wanted and the browser waits for a tap. @returns {'on' | 'off' | 'blocked'} */
  get state() {
    if (!this.#wanted) return 'off';
    return this.#audio?.state === 'running' ? 'on' : 'blocked';
  }

  #open() {
    try {
      this.#audio ??= new AudioContext();
    } catch {
      // No audio on this device: it stays blocked, and the desk sees that its sound is off.
    }
  }

  /** @param {boolean} on */
  #want(on) {
    this.#wanted = on;
    try {
      this.#store?.setItem(SOUND_KEY, on ? 'on' : 'off');
    } catch {
      // Remembered for this page only.
    }
  }

  /** Turns sound on, from a tap, and plays the short cue so the room hears that it works. */
  async turnOn() {
    this.#want(true);
    this.#open();
    try {
      await this.#audio?.resume();
    } catch {
      return;
    }
    this.tone('cue');
  }

  async turnOff() {
    this.#want(false);
    const audio = this.#audio;
    this.#audio = null;
    await audio?.close();
  }

  /** @param {ToneKind} kind */
  tone(kind) {
    const audio = this.#audio;
    // A blocked player's clock stands still: a cue put in now would sound with every other one at the tap.
    if (!audio || audio.state !== 'running') return;
    const t0 = audio.currentTime + 0.02;
    for (const [freq, at, dur] of PATTERNS[kind]) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'square';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + at);
      gain.gain.exponentialRampToValueAtTime(0.3, t0 + at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
      osc.connect(gain).connect(audio.destination);
      osc.start(t0 + at);
      osc.stop(t0 + at + dur + 0.05);
    }
  }

  /**
   * Plays every cue whose moment passed between two clock readings. Cues play
   * only as their moment passes on this screen, never in a burst on reload.
   * @param {import('./match-clock.js').ClockPack} pack
   * @param {number | null} fromSec elapsed seconds at the last frame, or null on the first
   * @param {number} toSec elapsed seconds now
   */
  passed(pack, fromSec, toSec) {
    if (fromSec === null || toSec - fromSec >= 2) return;
    const end = matchLength(pack);
    for (const c of cuesBetween(pack, fromSec, toSec)) this.tone(c.atSec === 0 ? 'start' : c.atSec === end ? 'end' : 'cue');
  }

  abort() {
    this.tone('abort');
  }
}
