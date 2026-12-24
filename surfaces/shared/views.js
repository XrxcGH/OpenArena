// @ts-check
/** The panel rotation for screens nobody operates. */

/**
 * Turns through a list of panels, one every `dwellMs`. The list can change
 * between turns; the rotation keeps its place when it can.
 */
export class Rotator {
  /** @param {number} dwellMs */
  constructor(dwellMs) {
    this.dwellMs = dwellMs;
    /** @type {string[]} */
    this.list = [];
    this.index = 0;
    this.since = 0;
  }

  /**
   * The panel to show now.
   * @param {string[]} list
   * @param {number} nowMs
   */
  current(list, nowMs) {
    if (list.length === 0) {
      this.list = [];
      return null;
    }
    const was = this.list[this.index];
    if (list.join('|') !== this.list.join('|')) {
      const keep = was ? list.indexOf(was) : -1;
      this.list = list;
      this.index = keep >= 0 ? keep : 0;
      if (keep < 0) this.since = nowMs;
    }
    if (nowMs - this.since >= this.dwellMs) {
      this.index = (this.index + 1) % this.list.length;
      this.since = nowMs;
    }
    return this.list[this.index] ?? null;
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
