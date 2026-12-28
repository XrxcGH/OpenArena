// @ts-check
/** The panel rotation for screens nobody operates. */

/**
 * Turns through a list of panels, one every `dwellMs`. The list can change
 * between turns; the rotation keeps its place when it can. A panel may have a
 * length of its own, and a rest: until that is over its turn is skipped.
 */
export class Rotator {
  /** @param {number} dwellMs */
  constructor(dwellMs) {
    this.dwellMs = dwellMs;
    /** @type {string[]} */
    this.list = [];
    this.index = 0;
    this.since = 0;
    /** When each panel was last up. @type {Map<string, number>} */
    this.ended = new Map();
  }

  /**
   * The panel to show now.
   * @param {string[]} list
   * @param {number} nowMs
   * @param {Record<string, { ms: number, rest: number }>} [own] The panels with a length and a rest of their own.
   */
  current(list, nowMs, own = {}) {
    if (list.length === 0) {
      this.list = [];
      return null;
    }
    const was = this.list[this.index];
    const rested = (/** @type {string} */ k) => nowMs - (this.ended.get(k) ?? -Infinity) >= (own[k]?.rest ?? 0);
    if (list.join('|') !== this.list.join('|')) {
      const keep = was ? list.indexOf(was) : -1;
      this.list = list;
      if (keep < 0 && was) this.ended.set(was, nowMs);
      this.index = keep >= 0 ? keep : Math.max(0, list.findIndex(rested));
      if (keep < 0) this.since = nowMs;
    }
    const up = this.list[this.index] ?? '';
    if (nowMs - this.since >= (own[up]?.ms ?? this.dwellMs)) {
      this.ended.set(up, nowMs);
      const after = this.list.map((_, i) => (this.index + 1 + i) % this.list.length);
      // With nothing rested the one that has waited longest goes on.
      const longest = [...after].sort((a, b) => (this.ended.get(this.list[a] ?? '') ?? 0) - (this.ended.get(this.list[b] ?? '') ?? 0))[0] ?? 0;
      this.index = after.find((i) => rested(this.list[i] ?? '')) ?? longest;
      this.since = nowMs;
    }
    return this.list[this.index] ?? null;
  }

  /** The panel another screen has up, and since when. False when this one has no such panel. @param {string[]} list @param {string} panel @param {number} from */
  follow(list, panel, from) {
    const at = list.indexOf(panel);
    if (at < 0) return false;
    Object.assign(this, { list, index: at, since: from });
    return true;
  }
}

/**
 * Shows one panel and hides the rest.
 * @param {Record<string, HTMLElement>} panels
 * @param {string | null} active
 */
export function showPanel(panels, active) {
  for (const [id, el] of Object.entries(panels)) el.toggleAttribute('data-active', id === active);
}
