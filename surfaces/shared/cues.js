// @ts-check
/**
 * Sound cues for any timer page. Which cues play, and when, comes from the
 * season pack's sounds; this file only turns them into tones. Browsers play
 * sound only after a tap, so a page calls toggle() from a button.
 */
import { cuesBetween, matchLength } from './match-clock.js';

/** @typedef {'start' | 'end' | 'abort' | 'cue'} ToneKind */

/** @type {Record<ToneKind, Array<[number, number, number]>>} frequency, offset, and length in seconds */
const PATTERNS = {
  start: [[880, 0, 0.6]],
  end: [[440, 0, 1.2]],
  abort: [[330, 0, 0.2], [330, 0.3, 0.2], [330, 0.6, 0.2]],
  cue: [[660, 0, 0.18], [660, 0.25, 0.18]],
};

export class CuePlayer {
  /** @type {AudioContext | null} */
  #audio = null;

  /** Turns sound on or off; returns true when on. */
  toggle() {
    if (this.#audio) {
      void this.#audio.close();
      this.#audio = null;
      return false;
    }
    this.#audio = new AudioContext();
    this.tone('cue');
    return true;
  }

  /** @param {ToneKind} kind */
  tone(kind) {
    const audio = this.#audio;
    if (!audio) return;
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
