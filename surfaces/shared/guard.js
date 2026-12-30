// @ts-check
/**
 * Holds a page's rebuild while a finger is down or a text box has focus, so a
 * tap lands on the button it started on and a half-typed reason keeps its
 * keyboard. The rebuild that was skipped runs once the touch ends or the focus
 * leaves. No DOM types beyond what it reads; tests pass fake objects.
 */

/** Wait after a touch ends, so the click lands on the same button before any rebuild. */
export const SETTLE_MS = 60;

const TYPING = ['text', 'search', 'number', 'password', 'tel', 'email'];

/**
 * True for a box that takes typing. A select does not count, so choosing a match redraws at once.
 * @param {{ tagName?: string, type?: string } | null | undefined} el
 */
export function isTyping(el) {
  if (!el || !el.tagName) return false;
  if (el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && TYPING.includes(String(el.type ?? 'text').toLowerCase());
}

/**
 * @typedef {{ addEventListener: (type: string, fn: (e?: any) => void) => void }} Target
 * @param {Target & { contains: (el: any) => boolean }} root the page's root element
 * @param {Target & { activeElement: any }} doc the document
 * @param {() => void} redraw runs the rebuild that was held
 * @param {(fn: () => void, ms: number) => unknown} [later]
 * @returns {{ busy: () => boolean }}
 */
export function touchGuard(root, doc, redraw, later = setTimeout) {
  /** The pointers that are down. A finger on a counter is not one: it counts by the counter, so the new number shows under it. @type {Set<number | undefined>} */
  const down = new Set();
  let owed = false;
  const busy = () => {
    const active = doc.activeElement;
    if (down.size > 0 || (active && root.contains(active) && isTyping(active))) {
      owed = true;
      return true;
    }
    return false;
  };
  const settle = () => {
    if (!owed) return;
    if (busy()) return;
    owed = false;
    redraw();
  };
  root.addEventListener('pointerdown', (e) => {
    // No other finger is down now, so one that is still here never told that it lifted.
    if (e?.isPrimary !== false) down.clear();
    if (!byLift(e) || !e.target?.closest?.('[data-repeat]')) down.add(e?.pointerId);
  });
  for (const type of ['pointerup', 'pointercancel']) {
    doc.addEventListener(type, (e) => {
      down.delete(e?.pointerId);
      later(settle, SETTLE_MS);
    });
  }
  root.addEventListener('focusout', () => {
    later(settle, SETTLE_MS);
  });
  return { busy };
}

/** Whether a pointer is a finger or a pen: guardPresses counts those by their lift. The mouse stays with its click. @param {any} e */
const byLift = (e) => Boolean(e?.pointerType) && e.pointerType !== 'mouse';

/** A second tap this soon is the second half of a double tap. */
export const TWICE_MS = 600;
/** A finger lands this close to its last tap, in px. */
const NEAR_PX = 40;
/** A finger that rested this long on a button that does not count was no tap. */
const REST_MS = 500;
/** A page that moved this short a time ago still rolls: the finger on it stops it. */
const ROLL_MS = 150;

/** On the steady clock, so a tablet that sets its clock back does not ignore taps for an hour. */
let shutUntil = 0;
/** The same for the buttons that enter something. */
let entriesUntil = 0;
/** Ignores every tap for a while, except STOP and EMERGENCY. @param {number} ms @param {boolean} [entries] false: a counter, MINOR and MAJOR still take each tap */
export function shut(ms, entries = true) {
  shutUntil = Math.max(shutUntil, performance.now() + ms);
  if (entries) entriesUntil = Math.max(entriesUntil, performance.now() + ms);
}
/** From when a button takes taps. @param {Element | null} [b] */
const opensAt = (b) => Math.max(b?.matches?.('[data-repeat], [data-enters]') ? entriesUntil : shutUntil, Number(b?.getAttribute?.('data-held') ?? 0));
/** Whether a tap counts now. @param {Element | null} [b] the button */
export const tapOk = (b) => performance.now() >= opensAt(b);
/** Marks a button that enters something, as MINOR does. @template {HTMLElement} T @param {T} b */
export function enters(b) {
  b.setAttribute('data-enters', '');
  return b;
}
/** A button that takes no tap until then, and looks so. @template {HTMLElement} T @param {T} b @param {number} until on the steady clock */
export function holds(b, until) {
  const ms = until - performance.now();
  if (ms <= 0) return b;
  b.setAttribute('data-held', String(until));
  b.classList.add('held');
  setTimeout(() => b.classList.remove('held'), ms);
  return b;
}
/** When the last question closed. */
let closedAt = -Infinity;
export const questionClosed = () => {
  closedAt = performance.now();
};
/** For tests. */
export const openTaps = () => {
  shutUntil = entriesUntil = 0;
};

/** When a finger or the mouse last came down, on the steady clock. */
let pressedAt = -Infinity;
/** How long ago somebody last touched this page, in ms. */
export const pressedAgo = () => performance.now() - pressedAt;

/** @typedef {{ x: number, y: number, at: number, again: string }} Tap `again`: the counter it was on, or '' for every other button */

/**
 * Whether a tap is the second half of a double tap: on the same spot, soon after the last one. The same counter may count again,
 * and so may the counter beside it while the last one still stands where it was: the number keys on a phone are small.
 * So may the counter that took the place of the last one.
 * @param {Tap | null} last @param {Tap} now @param {boolean} [stands]
 */
export function isDouble(last, now, stands = false) {
  if (!last || now.at - last.at >= TWICE_MS || Math.hypot(now.x - last.x, now.y - last.y) >= NEAR_PX) return false;
  return !(now.again && (now.again === last.again || (last.again && stands)));
}

/** Marks a button that counts, so quick taps on it all count. @template {HTMLElement} T @param {T} b @param {string} id the same after each drawing, and no other button's */
export function repeats(b, id) {
  b.setAttribute('data-repeat', id);
  return b;
}

/**
 * A button by its place and its words, and the words beside it: a list that moved up has the same button in the same place,
 * but not beside the same words. What stood under the first tap may change by it, and numbers may too, and UNDO names the last tap.
 * @param {Element} b @param {{ x: number, y: number }} at the first tap
 */
function looksOf(b, at) {
  const under = (/** @type {DOMRect} */ r) => at.x >= r.left && at.x <= r.right && at.y >= r.top && at.y <= r.bottom;
  const r = b.getBoundingClientRect();
  if (under(r)) return null;
  const beside = [...(b.parentElement?.children ?? [])].filter((x) => x !== b && !under(x.getBoundingClientRect())).map((x) => x.textContent?.replace(/^UNDO .*/, 'UNDO'));
  return JSON.stringify([...[r.left, r.top, r.width, r.height].map(Math.round), b.getAttribute('aria-label'), b.textContent?.replace(/\d+/g, '#'), beside]);
}

/** The other buttons that a finger could reach from here by a small step. @param {Document} doc @param {{ x: number, y: number }} at */
function around(doc, at) {
  return [...doc.querySelectorAll('button')].flatMap((b) => {
    const r = b.getBoundingClientRect();
    if (b.disabled || Math.hypot(Math.max(r.left - at.x, 0, at.x - r.right), Math.max(r.top - at.y, 0, at.y - r.bottom)) >= NEAR_PX) return [];
    // A button that lies under a question is not there yet.
    return doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('button') === b ? [looksOf(b, at)] : [];
  });
}

/**
 * A question opens under the finger that asked for it, and a list moves up
 * under the finger that took a row away. So on every tablet page a double tap
 * is one tap, whatever it lands on. STOP and EMERGENCY always answer. A second
 * tap on another button that stood there before the first one is meant.
 *
 * A browser makes no click of fingers that are down at the same time. So a
 * finger on a counter counts when it lifts there, and so does each of several
 * fingers on any button; the click a browser still makes of it is left out.
 * @param {Document} doc
 */
export function guardPresses(doc) {
  /** @type {Tap | null} */
  let last = null;
  /** What stood around the last tap that counted, before it did anything. @type {{ x: number, y: number, all: Array<string | null> }} */
  let before = { x: 0, y: 0, all: [] };
  /** When the last finger came down. */
  let downAt = 0;
  /** The fingers that are down, by pointer. `many`: another one was down at the same time. @type {Map<number, { el: Element, again: string, at: number, x: number, y: number, many: boolean }>} */
  const fingers = new Map();
  /** The fingers that counted when they lifted, for a moment. @type {Array<{ id: number, x: number, y: number, at: number }>} */
  let lifted = [];
  /** What scrolled last, and when. @type {{ on: Node, at: number } | null} */
  let rolled = null;
  /** The browser took the last finger for a scroll, so the page may still roll. A page that moves by itself, as when a line comes in, does not. */
  let taken = false;
  /** The same, for the fingers that are down now. */
  let stops = false;
  /** When the finger lifted whose press is sent from here now. @type {number | null} */
  let sent = null;
  /** When a finger lifted that came down on a question that is closed now. The browser may make a click of it on what lay behind. */
  let stale = -Infinity;

  const lift = (/** @type {any} */ e) => {
    const f = fingers.get(e.pointerId);
    fingers.delete(e.pointerId);
    if (f && e.type === 'pointercancel') taken = true;
    if (f && f.at < closedAt) stale = e.timeStamp;
    if (!f || e.type !== 'pointerup' || e.button > 0) return;
    // STOP acted when the finger came down.
    if (!f.again && (!f.many || e.timeStamp - f.at >= REST_MS || f.el.matches('.stm'))) return;
    // A finger that stops a rolling page is no tap. The browser knows: it makes no click of it.
    if (stops && rolled && rolled.at > f.at - ROLL_MS && rolled.on.contains(doc.elementFromPoint(e.clientX, e.clientY))) return;
    // The button under the finger now: a counter may be drawn again, but it has to be the same one.
    const under = () => {
      const el = doc.elementFromPoint(e.clientX, e.clientY)?.closest('button, .scrim');
      return el && !(/** @type {HTMLButtonElement} */ (el).disabled) && (f.again ? el.getAttribute('data-repeat') === f.again : el === f.el) ? el : null;
    };
    let el = under();
    const typing = /** @type {HTMLElement | null} */ (doc.activeElement);
    if (el && isTyping(typing)) {
      // What is typed there goes first, as with a click.
      typing?.blur();
      el = under();
    }
    // Another counter took its place while the finger was down, as when AUTO ends: the tap is for the one it came down on.
    if (!el && f.again && !f.el.isConnected && Math.hypot(e.clientX - f.x, e.clientY - f.y) < NEAR_PX && doc.elementFromPoint(e.clientX, e.clientY)?.closest('.stage [data-repeat]')) el = f.el;
    if (!el) return;
    lifted = [...lifted.filter((x) => e.timeStamp - x.at < TWICE_MS), { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp }];
    sent = e.timeStamp;
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, detail: 1, clientX: e.clientX, clientY: e.clientY }));
    sent = null;
  };
  /** The click a browser makes of a finger that counted already. @param {any} e */
  const counted = (e) => e.isTrusted && e.detail !== 0 && e.pointerType !== 'mouse' && lifted.some((x) => e.timeStamp - x.at < TWICE_MS && (x.id === e.pointerId || ((x.at >= downAt || !e.pointerId) && Math.hypot(e.clientX - x.x, e.clientY - x.y) < NEAR_PX)));
  doc.addEventListener('scroll', (e) => {
    rolled = { on: /** @type {Node} */ (e.target), at: e.timeStamp };
  }, true);
  doc.addEventListener('pointerdown', (e) => {
    pressedAt = performance.now();
    if (!byLift(e)) return;
    downAt = e.timeStamp;
    stale = -Infinity;
    // The first finger: one that is still here never told that it lifted.
    if (e.isPrimary) {
      fingers.clear();
      stops = taken;
      taken = false;
    }
    for (const f of fingers.values()) f.many = true;
    const el = /** @type {Element | null} */ (/** @type {Element} */ (e.target)?.closest?.('button, .scrim')) ?? doc.documentElement;
    fingers.set(e.pointerId, { el, again: el.getAttribute('data-repeat') ?? '', at: e.timeStamp, x: e.clientX, y: e.clientY, many: fingers.size > 0 });
    // A button that is drawn again while the finger is down is off the page, and some browsers tell only the old one.
    for (const type of ['pointerup', 'pointercancel']) e.target?.addEventListener(type, lift, { once: true });
  }, true);
  for (const type of ['pointerup', 'pointercancel']) doc.addEventListener(type, lift, true);
  // A key that is held down is one press.
  doc.addEventListener('keydown', (e) => {
    if (e.repeat && e.key === 'Enter' && /** @type {Element | null} */ (e.target)?.closest?.('button')) e.preventDefault();
  }, true);
  doc.addEventListener('click', (e) => {
    if (sent === null && counted(e)) {
      e.stopImmediatePropagation();
      e.preventDefault();
      return;
    }
    const el = /** @type {Element | null} */ (/** @type {Element} */ (e.target)?.closest?.('button, .scrim'));
    if (!el) return;
    // When the finger tapped, not when a slow tablet got to it.
    const at = sent ?? (e.timeStamp || performance.now());
    let { clientX: x, clientY: y } = e;
    // A key on the keyboard has no spot: the middle of its button.
    if (e.detail === 0) {
      const r = el.getBoundingClientRect();
      x = r.left + r.width / 2;
      y = r.top + r.height / 2;
    }
    const now = { x, y, at, again: el.getAttribute('data-repeat') ?? '' };
    // A counter that is gone gave its place to this one, as when AUTO ends.
    const stands = Boolean(last?.again) && (doc.elementFromPoint(last?.x ?? 0, last?.y ?? 0)?.closest('[data-repeat]')?.getAttribute('data-repeat') === last?.again || Boolean(el.closest('.stage') && !doc.querySelector(`[data-repeat="${CSS.escape(last?.again ?? '')}"]`)));
    const looks = el.matches('button') ? looksOf(el, before) : null;
    const double = isDouble(last, now, stands) && !(looks && before.all.includes(looks));
    const ok = at >= opensAt(el) && !(e.isTrusted && e.detail !== 0 && at - stale < TWICE_MS);
    if (!double && ok) before = { x, y, all: around(doc, now) };
    // A tap that came too soon after the page moved did nothing, so the next one is no second half.
    if (double || ok) last = now;
    if (el.matches('.stm, .cs-call') || (!double && ok)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
  }, true);
}
