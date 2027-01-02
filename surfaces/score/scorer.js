// @ts-check
/**
 * Scorer tablet. One station enters its own side's breakdown, card by card
 * as the periods open. Every change is saved on the tablet first, then sent
 * in order with a per-station sequence number, so a dropped connection loses
 * nothing and a resend is never counted twice. When the match ends the
 * tablet asks the scorer to check every value, then Send final (zero is an
 * answer), and locks while the head referee reviews.
 */
import { fetchSeason, restartOnError } from '../shared/client.js';
import { get, h, post, signInForm } from '../shared/act.js';
import { onTabletState, setBar, tabletNow, tabletState, yesNoControl } from '../shared/tablet.js';
import { countBox, countHeld, typedCount } from '../shared/count.js';
import { repeats } from '../shared/guard.js';
import { PRACTICE_LINE, SAYS, STRIP_WORDS } from '../shared/says.js';
import { wallClock } from '../shared/dom.js';
import { timeText } from '../shared/event-time.js';
import { icon } from '../shared/icons.js';
import { clockView } from '../shared/clock.js';
import { isPractice, matchOnField, matchTitle, sideLabel, stationLabel } from '../shared/model.js';
import { cardGate, cardTotal, committedScore, confirmShown, endClockText, entryTotal, isEntered, missingRows, scorerCards, robotsFull, scorerPhase, sentBackNow, sentSteps, shownValue, stripWho, unfinalStale, valueText } from './cards.js';
import { CHECK_BAND, CLOSED_BAND, DONE_BAND, HELD_BAND, LIVE_BAND, REVIEW_BAND, SCORER_WORDS, TAKEN_BAND, checkMissingBand, missingAsk, opensAt, sentBackBand, sendFinalOpensAt, sendingBand, sentBand, signInTitle } from './words.js';
import { DRAFTS_KEY, attemptOf, newestRun, reconcileDrafts, sameAttempt, sameEvent, savedDrafts, unknownStationLine, waitingLine } from './drafts.js';
import { READING_SAYS, SEND_MS } from './entry.js';
import { DISCARD, DISCARD_CONFIRM, DISCARD_KEEP, EARLIER_RUN_SAYS, HELD_HEAD, HELD_KEY, HELD_NOTE, OTHER_EVENT, SEND_AGAIN, WAIT_DISK, afterSend, canRetry, discardHeld, entryStatus, heldKey, holdInto, leftBehind, makeHeld, retryHeld, seenBy, sentDraft, unseenDrafts, valueLines } from './queue.js';

restartOnError();

const OFFLINE = 'This tablet is offline. Entries are kept here and sent when it reconnects.';
const KEEP_OPEN = 'Do not close this page.';
const KEEP_SCORING = `Keep scoring. ${KEEP_OPEN}`;
const app = /** @type {HTMLElement} */ (document.getElementById('app'));

/** @param {string} key @param {any} fallback */
function load(key, fallback) {
  try {
    const v = localStorage.getItem(`openarena.score.${key}`);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}
/** @param {string} key @param {any} value */
function save(key, value) {
  localStorage.setItem(`openarena.score.${key}`, JSON.stringify(value));
}

/** A random id for this tablet, made once and kept. */
const device = load('device', null) ?? (() => {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  save('device', id);
  return id;
})();

const urlStation = new URLSearchParams(location.search).get('station');
/** @type {string | null} A ?station= link wins when it names a station; refresh() checks it. */
let station = urlStation ?? load('station', null);
/** @type {boolean} True while `station` came from the link and has not been checked yet. */
let stationFromUrl = urlStation !== null;
/** @type {string} Says why the link's station was not used. */
let stationProblem = '';
/** @type {Array<import('./drafts.js').Queued>} */
let queue = load('queue', []);
// Version 1 drafts carry no attempt, so they cannot be told from a replay's: the desk's own entry reseeds them.
try {
  localStorage.removeItem('openarena.score.drafts');
} catch {
  // Nothing to clear.
}
/** @type {Record<string, import('./drafts.js').Draft>} values by match key, each for one attempt */
let drafts = savedDrafts(load(DRAFTS_KEY, {}));
const left = leftBehind(drafts);
let offline = false;
/** @type {Array<import('./queue.js').Held>} Entries the desk refused, kept until sent again or discarded. */
let held = load(HELD_KEY, []);
/** @type {string} Why the queue is waiting (signed out, the desk is not scoring), or ''. */
let waitWhy = '';
/** @type {string} The desk's sentence when another tablet holds this station, or ''. */
let stationSays = '';
/** @type {string | null} The match whose tap is saved but not yet queued. */
let pendingKey = null;
/** @type {string | null} The held entry whose Discard was tapped once. */
let confirmDiscard = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let confirmTimer = null;
/** @type {Record<string, string>} Path to label, from every match the desk has sent, for the held card. */
const labelCache = {};
let heartbeatSent = false;
/** @type {any} */
let context = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let sendTimer = null;
let signingIn = false;
/** @type {import('../shared/surface.js').Season} The season's periods, fields, and side words. */
let season = { pack: null, profile: null };
let seasonFor = /** @type {string | null} */ (null);
/** @type {Record<string, string>} Matches this tablet saw under review, by key, with the run's start: back to scoring then means sent back. */
const reviewSeen = load('reviewSeen', {});
/** @type {Record<string, string>} When this tablet first knew a match in scoring was sent back, by key, as an ISO time. */
const backSeen = load('backSeen', {});
/** @type {string | null} The match whose values nobody entered are listed before Send final. */
let asking = null;
/** When a finger went down on the page, in ms, or 0. Nothing is drawn under it until the tap lands. */
let pressedAt = 0;
/** A press held longer than this is not a tap: the page draws again. */
const PRESS_MS = 1500;
/** @type {{ m: any, values: Record<string, unknown> } | null} The last match sent final, kept on screen once committed until the next match loads. */
let kept = null;

/** @param {string} stationId */
function nextSeq(stationId) {
  const key = `seq.${stationId}`;
  const n = Number(load(key, 0)) + 1;
  save(key, n);
  return n;
}

/**
 * Queues the whole draft for a match; the newest entry wins at the desk.
 * Send final queues it with the final flag, even with nothing entered: zero is an answer.
 * @param {string} matchKey
 * @param {boolean} [final]
 * @param {string | null} [st] the station that made it
 */
function queueEntry(matchKey, final = false, st = station) {
  enqueue(matchKey, final, st);
  void flush();
}
/** The same, without sending. @param {string} matchKey @param {boolean} final @param {string | null} st */
function enqueue(matchKey, final, st) {
  if (!st) return;
  queue = queue.filter((q) => q.matchKey !== matchKey || q.stationId !== st);
  const d = drafts[matchKey];
  if (d) {
    d.unsent = true;
    save(DRAFTS_KEY, drafts);
  }
  // The run this entry belongs to: the core refuses it if the match was set for replay since.
  const bar = d ? d.attempt.indexOf('|') : -1;
  const startedAt = d && bar >= 0 ? d.attempt.slice(bar + 1) : '';
  queue.push({ matchKey, stationId: st, device, seq: nextSeq(st), values: { ...(d?.values ?? {}) }, enteredAt: new Date().toISOString(), ...(startedAt ? { startedAt } : {}), ...seenBy(context?.matches ?? [], matchKey, st, d?.rev ?? 0), ...(final ? { final: /** @type {const} */ (true) } : {}) });
  if (final) {
    // A new final answers a send-back: the tablet locks again.
    delete reviewSeen[matchKey];
    save('reviewSeen', reviewSeen);
  }
  // A new entry for this run replaces a refused one; an earlier run's card stays until the scorer reads it.
  held = held.filter((x) => !(x.item.matchKey === matchKey && x.item.stationId === st && x.code !== 'earlierRun'));
  save(HELD_KEY, held);
  save('queue', queue);
}

/** @param {any} m an open match from the context */
function titleOf(m) {
  return matchTitle({ level: m.level, number: m.number, fieldId: m.fieldId ?? '', matchKey: m.matchKey, scheduledStart: '', sides: m.sides, ...(m.set !== undefined ? { set: m.set } : {}) });
}

/** What the held card shows for an entry: the event, when, the match name, and the values in words. @param {import('./drafts.js').Queued} item */
function metaFor(item) {
  const m = (context?.matches ?? []).find((/** @type {any} */ x) => x.matchKey === item.matchKey);
  return { eventKey: tabletState()?.meta?.eventKey ?? '', nowIso: new Date().toISOString(), title: m ? titleOf(m) : item.matchKey, lines: valueLines(item.values, labelCache) };
}

/** The desk has this entry, or the scorer discarded it: nothing in it is unsent. @param {import('./drafts.js').Queued} item */
function settle(item) {
  const d = drafts[item.matchKey];
  if (!d) return;
  drafts[item.matchKey] = sentDraft(d, item.values);
  save(DRAFTS_KEY, drafts);
}

let flushing = false;
async function flush() {
  if (flushing) return;
  flushing = true;
  let sent = false;
  try {
    while (queue.length > 0) {
      const item = /** @type {typeof queue[number]} */ (queue[0]);
      const r = await post('/api/score/entry', item, true);
      // Only the desk taking it drops an entry; a refusal goes to the held list with its reason.
      const a = afterSend({ queue, held }, item, r, metaFor(item));
      queue = a.queue;
      held = a.held;
      offline = a.outcome === 'offline';
      waitWhy = a.stop ? a.why : '';
      if (r.code === 'stationTaken') stationSays = r.says ?? '';
      save('queue', queue);
      save(HELD_KEY, held);
      if (a.outcome === 'signIn') void refresh();
      if (a.outcome === 'sent') {
        sent = true;
        settle(item);
      }
      if (a.stop) break;
    }
  } finally {
    flushing = false;
    // The desk's entry shows at once, not on the next poll.
    if (sent) void refresh();
    render();
  }
}

let asked = 0;
/** The newest question that has its answer. An answer to an earlier one says how it was before. */
let had = 0;
async function refresh() {
  if (signingIn) return;
  const n = (asked += 1);
  const r = await get(`/api/score/context?station=${encodeURIComponent(station ?? '')}`);
  if (n < had) return;
  had = n;
  if (r.status === 401 || r.status === 403) {
    context = null;
    signingIn = true;
    actions.classList.add('fs-hidden');
    // The sign-in names the station this tablet scores, from the link or the one saved here.
    const labels = season.profile?.sides ?? [];
    const named = station ? (/\d$/.test(station) ? stationLabel(station, labels) : sideLabel(station, labels)) : '';
    setBar({ station, labels });
    signInForm(app, [['scorer', 'Scorer']], () => {
      signingIn = false;
      void refresh();
    }, signInTitle(named));
    return;
  }
  // An answer that failed lists no matches, and that is not news about them.
  if (!r.ok) {
    // Before the first good answer, the page says why there is none. After one, its matches stay.
    offline = r.status === 0 || Boolean(context?.ok);
    if (!offline) context = r;
    render();
    return;
  }
  offline = false;
  context = r;
  // Another season, or this event's own points changed.
  const seasonIs = `${r.packName ?? ''} ${r.rulesSeq ?? 0}`;
  if (seasonIs !== seasonFor) {
    seasonFor = seasonIs;
    fetchSeason().then((v) => {
      season = v;
      render();
    }, () => undefined);
  }
  for (const m of r.matches ?? []) for (const [path, info] of Object.entries(m.paths ?? {})) labelCache[path] = /** @type {any} */ (info).label ?? path;
  stationSays = r.stationClaim === 'other' ? (r.stationSays ?? '') : '';
  if (station && !(r.stations ?? []).some((/** @type {any} */ s) => s.stationId === station)) {
    // Say why, and never save the link's bad station over a good one saved on this tablet.
    if (stationFromUrl) stationProblem = unknownStationLine(station);
    else save('station', null);
    station = null;
  }
  stationFromUrl = false;
  // Claim the station at once, not after the first 5 s.
  if (station && !heartbeatSent) {
    heartbeatSent = true;
    void heartbeat();
  }
  reconcile();
  render();
}

/** Drops drafts from an earlier attempt and seeds from the desk's entry. Queued entries it takes out go to the held list, never away unseen. */
function reconcile() {
  if (!context?.ok) return;
  tidy();
  if (!station || !known()) return;
  for (const x of left.take({ drafts, queue, held, matches: context.matches ?? [], attemptOf: currentAttempt, stationId: station })) if (x.matchKey !== pendingKey) queueEntry(x.matchKey, false, x.stationId);
}
function tidy() {
  const look = () => reconcileDrafts(drafts, queue, context.matches ?? [], tabletState(), device);
  let rc = look();
  const unseen = unseenDrafts(drafts, rc.drafts, { queue, held });
  if (pendingKey !== null && !rc.drafts[pendingKey]?.unsent) clearPending();
  for (const key of unseen) enqueue(key, false, drafts[key]?.station ?? station);
  if (unseen.length > 0) rc = look();
  if (!rc.changed) return;
  drafts = rc.drafts;
  queue = rc.queue;
  for (const item of rc.dropped) held = holdInto(held, makeHeld(item, { status: 409, ok: false, says: EARLIER_RUN_SAYS, code: 'earlierRun' }, metaFor(item)));
  save(DRAFTS_KEY, drafts);
  save('queue', queue);
  if (rc.dropped.length > 0) save(HELD_KEY, held);
  if (unseen.length > 0) void flush();
}

/** Sends a held entry again, as a new entry at the end of the queue. @param {string} key */
function retry(key) {
  const h = held.find((x) => heldKey(x) === key);
  if (!h) return;
  const seenRev = seenBy(context?.matches ?? [], h.item.matchKey, h.item.stationId).seenRev;
  const s = retryHeld({ queue, held }, key, nextSeq(h.item.stationId), seenRev);
  queue = s.queue;
  held = s.held;
  // The scorer checked these values against the desk's, so a tap before the desk answers builds on them.
  const d = drafts[h.item.matchKey];
  if (d && seenRev !== undefined) {
    d.rev = seenRev;
    save(DRAFTS_KEY, drafts);
  }
  save('queue', queue);
  save(HELD_KEY, held);
  void flush();
}

/** The first tap asks; a second within 4 s discards. @param {string} key */
function discard(key) {
  if (confirmTimer) clearTimeout(confirmTimer);
  if (confirmDiscard === key) {
    confirmDiscard = null;
    const h = held.find((x) => heldKey(x) === key);
    held = discardHeld(held, key);
    save(HELD_KEY, held);
    if (h && h.code !== 'earlierRun') settle(h.item);
    reconcile();
    render();
    return;
  }
  confirmDiscard = key;
  confirmTimer = setTimeout(() => {
    confirmDiscard = null;
    render();
  }, 4000);
  render();
}

/** The attempt a new value belongs to: the event and this run's start time, from the live feed or the last poll. @param {string} matchKey */
function currentAttempt(matchKey) {
  const pub = tabletState();
  return pub ? attemptOf(pub.meta?.eventKey, newestRun(pub.matches?.byKey?.[matchKey], (context?.matches ?? []).find((/** @type {any} */ m) => m.matchKey === matchKey))) : '';
}
/** Whether the run of each match is known: the public state is there, and the last poll is of the same event. */
const known = () => Boolean(tabletState()) && sameEvent(tabletState(), context?.matches ?? []);
/** The run is not known, or the match was loaded again and did not start: a value tapped now was meant for the run before. @param {string} attempt */
const noRun = (attempt) => !known() || attempt.endsWith('|');

/** @param {string} matchKey @param {string} path @param {unknown} value */
function setValue(matchKey, path, value) {
  const attempt = currentAttempt(matchKey);
  if (noRun(attempt)) return render();
  const prev = drafts[matchKey];
  // Values from another attempt never ride along with a new tap.
  const kept = prev && sameAttempt(prev.attempt, attempt) ? prev.values : {};
  drafts[matchKey] = { attempt, values: { ...kept, [path]: value }, rev: prev && kept === prev.values ? (prev.rev ?? 0) : 0, unsent: true, ...(station ? { station } : {}) };
  save(DRAFTS_KEY, drafts);
  if (pendingKey && pendingKey !== matchKey) queueEntry(pendingKey);
  pendingKey = matchKey;
  pressedAt = 0;
  render();
  sendTimer ??= setTimeout(sendPending, SEND_MS);
}

function clearPending() {
  if (sendTimer) clearTimeout(sendTimer);
  sendTimer = null;
  pendingKey = null;
}
/** Queues the taps that still wait for the next one. */
function sendPending() {
  const key = pendingKey;
  clearPending();
  if (key) queueEntry(key);
}

/** The page may never come back: what waits goes now. */
function leave() {
  if (!pendingKey) return;
  const busy = flushing;
  sendPending();
  const last = queue.at(-1);
  // The one before it may never get its answer here. The core counts each number once.
  if (busy && last) void post('/api/score/entry', last, true);
}

/**
 * One field's control, built once; set() updates it in place on every draw, so
 * a tap on a kept button always lands and a focused box keeps its number.
 * @param {string} matchKey
 * @param {string} path
 * @param {{ label: string, kind: string, min: number | null, max: number | null, choices: string[] | null }} info
 * @param {import('./cards.js').Row} row
 * @returns {{ el: HTMLElement, set: (value: unknown, open: boolean, full?: boolean) => void }}
 */
function control(matchKey, path, info, row) {
  if (info.kind === 'boolean') return yesNoControl((v) => setValue(matchKey, path, v), info.label);
  if (info.kind === 'choice') return choiceControl((v) => setValue(matchKey, path, v), info.label, row.choices);
  let cur = 0;
  const minus = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', 'aria-label': `One less: ${info.label}` }, ['\u2212']));
  const plus = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', 'aria-label': `One more: ${info.label}` }, ['+']));
  repeats(minus, `${matchKey} ${path} -1`);
  repeats(plus, `${matchKey} ${path} +1`);
  minus.addEventListener('click', () => setValue(matchKey, path, cur - 1));
  plus.addEventListener('click', () => setValue(matchKey, path, cur + 1));
  // A large count (FRC FUEL) also takes a typed number; it commits on change, Enter, or blur.
  const shown = typedCount(info) ? countBox({ label: info.label, path, value: 0, min: info.min, max: info.max, disabled: true, onCommit: (v) => setValue(matchKey, path, v) }) : h('output', {}, ['0']);
  const box = shown instanceof HTMLInputElement ? shown : null;
  return {
    el: h('span', { class: 'fs-count' }, [minus, shown, plus]),
    set(value, open) {
      cur = typeof value === 'number' ? value : (info.min ?? 0);
      minus.disabled = !open || cur <= (info.min ?? 0);
      plus.disabled = !open || (info.max !== null && cur >= info.max);
      if (!box) {
        if (shown.textContent !== String(cur)) shown.textContent = String(cur);
        return;
      }
      box.disabled = !open;
      // A focused box, or one holding a number not yet committed, keeps what the scorer typed.
      if (document.activeElement === box || countHeld(box)) return;
      box.value = String(cur);
      box.dataset.committed = String(cur);
    },
  };
}

/**
 * A choice as a segmented control: the pack's choices in words, None first,
 * one pressed. A tap sets the value; it never clears it. Nothing entered
 * shows None pressed, which is what the desk counts.
 * @param {(value: string) => void} onPick
 * @param {string} label the field, read out by a screen reader
 * @param {Array<{ value: string, label: string }>} options
 * @returns {{ el: HTMLElement, set: (value: unknown, open: boolean) => void }}
 */
function choiceControl(onPick, label, options) {
  const buttons = options.map((o) => {
    const b = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', 'data-value': o.value }, [o.label]));
    b.addEventListener('click', () => onPick(o.value));
    return b;
  });
  const el = h('div', { class: 'seg', role: 'group', 'aria-label': label }, buttons);
  return {
    el,
    set(value, open) {
      const v = typeof value === 'string' && value !== '' ? value : 'none';
      for (const b of buttons) {
        b.setAttribute('aria-pressed', String(b.dataset.value === v));
        b.disabled = !open;
      }
    },
  };
}

/**
 * @typedef {import('./cards.js').Phase} Phase
 * @typedef {{ row: import('./cards.js').Row, el: HTMLElement, value: HTMLElement, hint: HTMLElement, handle: { set: (value: unknown, open: boolean, full?: boolean) => void } }} RowView
 * @typedef {{ card: import('./cards.js').Card, body: HTMLElement, gate: HTMLElement, sum: HTMLElement }} CardView
 * @typedef {{
 *   el: HTMLElement, struct: string, rows: RowView[], cards: CardView[],
 *   strip: HTMLElement, whoLabel: HTMLElement, whoBig: HTMLElement, whoSmall: HTMLElement, when: HTMLElement, clock: HTMLElement, total: HTMLElement,
 *   practice: HTMLElement, progress: HTMLElement, band: HTMLElement, note: HTMLElement, missing: import('./cards.js').Row[],
 *   status: HTMLElement, glyph: HTMLElement, text: HTMLElement,
 *   m: any, phase: Phase, finalQueued: boolean, gateKey: string, st: { tone: string, glyph: string, text: string },
 * }} View
 * @typedef {{ bar: HTMLElement, top: HTMLElement, pack: HTMLElement, pick: HTMLSelectElement, problem: HTMLElement, notices: HTMLElement, held: HTMLElement, list: HTMLElement, stationsKey: string }} Parts
 */

/** @type {Parts | null} The page's four sections, built once. */
let parts = null;
/** @type {Map<string, View>} One view per open match, kept across draws. */
const views = new Map();

const actions = /** @type {HTMLElement} */ (document.getElementById('actions'));
const hint = /** @type {HTMLElement} */ (document.getElementById('hint'));
const send = /** @type {HTMLButtonElement} */ (document.getElementById('send'));
/** @type {{ mode: 'none' | 'final' | 'now', key: string }} What the footer button does, for the match it speaks for. */
let footer = { mode: 'none', key: '' };
/** What the footer button did when a finger last went down on it, until the tap lands. @type {typeof footer | null} */
let pressedFooter = null;
send.addEventListener('click', (e) => {
  // A key press (detail 0) has no finger under it.
  const pressed = e.detail === 0 ? null : pressedFooter;
  pressedFooter = null;
  // The tap has landed: draw what it does at once.
  pressedAt = 0;
  // Held until the button changed: the tap was not meant for the new words.
  if (pressed && (pressed.mode !== footer.mode || pressed.key !== footer.key)) {
    render();
    return;
  }
  if (footer.mode === 'final') {
    // Values nobody entered are listed first; one tap there confirms them all.
    if ((views.get(footer.key)?.missing.length ?? 0) > 0) {
      asking = footer.key;
      render();
      sheet.focus();
    } else sendFinal(footer.key);
  }
  else if (footer.mode === 'now') queueEntry(footer.key);
});

/** The list of values nobody entered, over the footer: it covers the page and moves nothing on it. Its answer is not over Send final. */
const sheet = h('div', { class: 'sc-missing fs-hidden', role: 'alertdialog', 'aria-label': SCORER_WORDS.notEntered, tabindex: '-1' }, []);
const sheetText = h('div', { class: 'sc-missing-text' }, []);
const sheetBack = h('button', { type: 'button', class: 'btn big' }, [SCORER_WORDS.goBack]);
sheetBack.addEventListener('click', () => {
  asking = null;
  render();
});
const sheetSend = h('button', { type: 'button', class: 'btn big primary' }, [SCORER_WORDS.confirmAll]);
sheetSend.addEventListener('click', () => {
  if (!asking) return;
  const key = asking;
  confirmMissing(key);
  sendFinal(key);
});
sheet.append(sheetText, h('div', { class: 'sc-missing-actions' }, [sheetSend, sheetBack]));
actions.prepend(sheet);

/** Draws in place. Nothing a scorer is touching or typing in is rebuilt; it draws when the focus leaves or the tap lands. */
function render() {
  if (pressedAt > 0 && performance.now() - pressedAt < PRESS_MS) return;
  draw();
}

/** Builds the page's sections when they are missing (the first draw, or after the sign-in form replaced the page). */
function ensureParts() {
  if (parts?.bar.isConnected) return parts;
  app.replaceChildren();
  views.clear();
  const pack = h('span', { class: 'grow' }, []);
  const pick = /** @type {HTMLSelectElement} */ (h('select', { 'aria-label': 'Station' }, []));
  pick.addEventListener('change', () => {
    station = pick.value || null;
    stationProblem = '';
    save('station', station);
    void refresh();
    void heartbeat();
  });
  const problem = h('p', { class: 'fs-line bad fs-hidden', role: 'alert' }, []);
  // The station picker shows only while no match is open: a station never changes under an open match.
  const top = h('div', { class: 'fs-bar' }, [h('strong', {}, ['Scoring']), pack, pick]);
  const bar = h('div', { class: 'sc-pick' }, [top, problem]);
  const notices = h('div', { class: 'fs-notices' }, []);
  const held = h('section', { class: 'fs-held-list fs-hidden' }, []);
  const list = h('div', { class: 'sc-list' }, []);
  app.append(bar, notices, held, list);
  parts = { bar, top, pack, pick, problem, notices, held, list, stationsKey: '' };
  return parts;
}

/**
 * True while a box or menu inside `el` has focus. A focused button does not
 * count, so Send again and Discard still change the card they are on.
 * @param {HTMLElement} el
 */
function focusIn(el) {
  const a = document.activeElement;
  return Boolean(a && el.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName));
}

/**
 * Rebuilds an element's contents only when its key changed and nothing in it is being typed in.
 * @param {HTMLElement} el
 * @param {string} key
 * @param {() => Array<Node | string>} build
 */
function patch(el, key, build) {
  if (el.dataset.key === key) return;
  if (focusIn(el)) return;
  el.replaceChildren(...build());
  el.dataset.key = key;
}

/** @param {HTMLElement} el @param {string} text */
function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

/** This tablet's side: red, blue, or field. */
function stationSide() {
  return /** @type {string | null} */ ((context?.stations ?? []).find((/** @type {any} */ s) => s.stationId === station)?.side ?? null);
}

/** The public record for a match, for its start time and clock. @param {string} key */
function recordOf(key) {
  return tabletState()?.matches?.byKey?.[key] ?? null;
}

function draw() {
  if (!context) return;
  const p = ensureParts();
  const labels = season.profile?.sides ?? [];
  const stations = /** @type {any[]} */ (context.stations ?? []);
  const mine = stations.find((s) => s.stationId === station && s.stationId !== s.side);
  setBar({ station, name: mine?.label, side: mine?.side, labels });

  setText(p.pack, context.packName ?? '');
  const stationsKey = JSON.stringify(stations.map((s) => [s.stationId, s.label, s.field]));
  if (stationsKey !== p.stationsKey && document.activeElement !== p.pick) {
    p.pick.replaceChildren(h('option', { value: '' }, ['Choose this tablet\'s station']), ...stations.map((s) => h('option', { value: s.stationId }, [s.field ? `${s.label}, ${s.field}` : (s.label ?? s.stationId)])));
    p.stationsKey = stationsKey;
  }
  if (document.activeElement !== p.pick) p.pick.value = station ?? '';
  // A station never changes under an open match, or one under review: entries would go to the wrong side.
  const locked = Boolean(station) && (context.matches ?? []).some((/** @type {any} */ m) => m.state === 'running' || m.state === 'scoring' || m.state === 'underReview');
  p.pick.disabled = locked;
  p.top.classList.toggle('fs-hidden', locked);
  setText(p.problem, stationProblem);
  p.problem.classList.toggle('fs-hidden', !stationProblem);

  const matches = /** @type {any[]} */ (context.matches ?? []);
  const pub = tabletState();
  // A value entered before the run of the match is known would push the saved ones out.
  const showMatches = known() && !context.says && Boolean(station) && matches.length > 0;
  /** @type {any[]} */
  let shown = showMatches ? matches : [];
  // The next match may have been loaded and stopped on the field of the kept one while this tablet was asleep.
  const next = kept ? pub?.matches?.onField?.[recordOf(kept.m.matchKey)?.match?.fieldId ?? ''] : null;
  if (next && next !== kept?.m.matchKey) kept = null;
  // The last final stays on screen once committed, with its final score, until the next match loads.
  const keptState = kept ? recordOf(kept.m.matchKey)?.state : null;
  if (shown.length === 0 && kept && !context.says && (keptState === 'committed' || keptState === 'posted')) shown = [{ ...kept.m, state: keptState }];
  else if (shown.length > 0 && !shown.some((m) => m.matchKey === kept?.m.matchKey)) kept = null;

  // With rows on the page, the notices, refused entries, and the station picker sit under them, so none of them moves a row.
  app.classList.toggle('has-rows', shown.length > 0);

  /** @type {Array<[string, boolean]>} sentence, and whether it is an alert */
  const lines = [];
  // With rows on the page, the band above them says it.
  if (offline && shown.length === 0) lines.push([`${OFFLINE} ${KEEP_SCORING}`, true]);
  if (stationSays) lines.push([stationSays, true]);
  if (queue.length > 0) lines.push([waitingLine(queue.length), false]);
  if (context.says) lines.push([context.says, false]);
  else if (!station) lines.push(['Choose the station this tablet scores.', false]);
  else if (!known()) lines.push([READING_SAYS, false]);
  else if (shown.length === 0) {
    // A stopped match stays on the field with nothing to score: say so, not that no match is loaded.
    const onField = pub ? matchOnField(pub, new URLSearchParams(location.search).get('field')) : null;
    const stopped = onField?.state === 'aborted' ? (isPractice(onField.match) ? SAYS.practiceStopped : SAYS.aborted) : null;
    lines.push([stopped ? `${stopped.what} ${stopped.todo}` : 'No match is loaded yet. Wait for the desk.', false]);
  }
  patch(p.notices, JSON.stringify(lines), () => lines.map(([text, bad]) => h('p', bad ? { class: 'fs-line bad', role: 'alert' } : { class: 'fs-line' }, [text])));

  const eventKey = tabletState()?.meta?.eventKey ?? '';
  p.held.classList.toggle('fs-hidden', held.length === 0);
  patch(p.held, JSON.stringify([held.map(heldKey), held.map((x) => x.says), confirmDiscard, eventKey]), () => heldParts(eventKey));

  noteReviews(shown);
  noteSentBack(matches);
  for (const [key, v] of views) {
    if (shown.some((m) => m.matchKey === key)) continue;
    v.el.remove();
    views.delete(key);
  }
  const teams = tabletState()?.teams ?? {};
  for (const m of shown) {
    const names = m.sides.flatMap((/** @type {any} */ s) => s.teams.map((/** @type {string} */ t) => teams[t] ?? ''));
    const struct = JSON.stringify([m.matchKey, station, season.pack?.packId ?? '', names, Object.entries(/** @type {Record<string, any>} */ (m.paths)).map(([path, i]) => [path, i.kind, i.label, i.min, i.max, i.choices, i.side])]);
    let v = views.get(m.matchKey);
    if (v && v.struct !== struct && !focusIn(v.el)) {
      v.el.remove();
      v = undefined;
    }
    if (!v) {
      v = buildView(m, struct);
      views.set(m.matchKey, v);
    }
    updateView(v, m);
  }
  // Re-append only when the order on the page differs from the desk's.
  const order = shown.map((m) => /** @type {View} */ (views.get(m.matchKey)).el);
  if (order.some((el, i) => p.list.children[i] !== el) || p.list.children.length !== order.length) p.list.replaceChildren(...order);

  // The footer speaks for the first match that is running or over; its status line moves there.
  const all = shown.map((m) => /** @type {View} */ (views.get(m.matchKey)));
  const primary = all.find((v) => v.phase !== 'closed') ?? all[0] ?? null;
  for (const v of all) v.status.classList.toggle('fs-hidden', v === primary || v.st.text === '');
  drawFooter(primary);
}

/**
 * Notes each match this tablet sees under review, so a move back to scoring reads as sent back.
 * Forgets matches that are no longer in review or scoring.
 * @param {any[]} shown
 */
function noteReviews(shown) {
  let changed = false;
  for (const m of shown) {
    const r = recordOf(m.matchKey);
    if ((r?.state ?? m.state) !== 'underReview') continue;
    const run = r?.startedAt ?? '';
    if (reviewSeen[m.matchKey] !== run) {
      reviewSeen[m.matchKey] = run;
      changed = true;
    }
  }
  for (const key of Object.keys(reviewSeen)) {
    const st = recordOf(key)?.state;
    if (st === undefined || st === 'scoring' || st === 'underReview') continue;
    delete reviewSeen[key];
    changed = true;
  }
  if (changed) save('reviewSeen', reviewSeen);
}

/**
 * True when this tablet saw the match under review and it is back in scoring for the same run. The review starts on
 * its own with the last final, so the feed can say under review while the last poll still says scoring: not sent back.
 * @param {any} m
 */
function seenBackHere(m) {
  const r = recordOf(m.matchKey);
  const run = r?.startedAt ?? '';
  return m.state === 'scoring' && r?.state !== 'underReview' && reviewSeen[m.matchKey] !== undefined && reviewSeen[m.matchKey] === run;
}

/**
 * Notes when this tablet first knew each match was sent back (the core's word,
 * or its own sight of the review), and turns a final queued before then into
 * an ordinary entry, so the scorer checks against the head referee's reason
 * and sends final again. Forgets a match once it leaves scoring.
 * @param {any[]} open the open matches from the desk
 */
function noteSentBack(open) {
  let changed = false;
  for (const key of Object.keys(backSeen)) {
    const m = open.find((x) => x.matchKey === key);
    if (m && m.state === 'scoring') continue;
    delete backSeen[key];
    changed = true;
  }
  for (const m of open) {
    if (m.state !== 'scoring' || !(m.sentBack || seenBackHere(m))) continue;
    if (backSeen[m.matchKey] === undefined) {
      backSeen[m.matchKey] = new Date().toISOString();
      changed = true;
    }
    if (!station) continue;
    const st = station;
    const u = unfinalStale(queue, { matchKey: m.matchKey, stationId: st, seenAt: backSeen[m.matchKey] ?? '' }, () => nextSeq(st));
    if (u.changed) {
      queue = u.queue;
      save('queue', queue);
    }
  }
  if (changed) save('backSeen', backSeen);
}

/** The scorer said the values nobody entered are right as shown: from here they count as entered. @param {string} matchKey */
function confirmMissing(matchKey) {
  const v = views.get(matchKey);
  if (!v) return;
  const attempt = currentAttempt(matchKey);
  const prev = drafts[matchKey];
  const same = prev && sameAttempt(prev.attempt, attempt);
  drafts[matchKey] = { attempt, values: confirmShown(v.cards.map((c) => c.card), same ? prev.values : {}), rev: same ? (prev.rev ?? 0) : 0, unsent: true };
  save(DRAFTS_KEY, drafts);
}

/** Send final: the draft as it stands, even with nothing entered. @param {string} matchKey */
function sendFinal(matchKey) {
  if (noRun(currentAttempt(matchKey))) return render();
  if (sendTimer) clearTimeout(sendTimer);
  sendTimer = null;
  if (pendingKey && pendingKey !== matchKey) queueEntry(pendingKey);
  pendingKey = null;
  const attempt = currentAttempt(matchKey);
  const prev = drafts[matchKey];
  // Zero is an answer: an empty draft still carries this run's start, so it never lands in a replay.
  if (!prev || !sameAttempt(prev.attempt, attempt)) {
    drafts[matchKey] = { attempt, values: {} };
    save(DRAFTS_KEY, drafts);
  }
  asking = null;
  queueEntry(matchKey, true);
}

/** @param {any} m @param {string} struct @returns {View} */
function buildView(m, struct) {
  const pub = tabletState();
  const labels = season.profile?.sides ?? [];
  const pack = season.pack;
  const cards = scorerCards(m.paths ?? {}, {
    fields: /** @type {any[]} */ (pack?.scoringFields ?? []),
    periods: pack?.periods ?? [],
    sides: m.sides,
    stations: pack?.stations ?? [],
    labels,
    teams: pub?.teams ?? {},
  });
  /** @type {RowView[]} */
  const rows = [];
  /** @type {CardView[]} */
  const cardViews = [];
  const sections = cards.map((card) => {
    const rowEls = card.rows.map((row) => {
      const info = /** @type {any} */ (m.paths[row.path]);
      const aria = row.tag ? `${row.tag.big} ${row.label}` : row.label;
      const handle = control(m.matchKey, row.path, { label: aria, kind: info.kind, min: info.min, max: info.max, choices: info.choices }, row);
      const value = h('span', { class: 'v' }, []);
      const hint = h('small', {}, [row.hint]);
      /** @type {Node[]} */
      const kids = [];
      if (row.tag) kids.push(h('span', { class: 'side-tag' }, [h('b', {}, [row.tag.big]), h('span', {}, [row.tag.small])]));
      kids.push(h('span', { class: 'fl' }, [row.label, hint]));
      // The control and the value share one place, and the mark keeps its own, so a row never changes size.
      kids.push(h('span', { class: 'miss' }, [SCORER_WORDS.notEntered]), h('span', { class: 'cell' }, [h('span', { class: 'ctl' }, [handle.el]), value]));
      const el = h('div', { class: row.tag ? 'frow sided' : 'frow', 'data-mode': 'edit' }, kids);
      rows.push({ row, el, value, hint, handle });
      return el;
    });
    const gate = h('span', { class: 'tlabel gate' }, []);
    const sum = h('span', { class: 'sum' }, []);
    const body = h('div', { class: 'card-body' }, rowEls);
    cardViews.push({ card, body, gate, sum });
    return h('section', { class: 'card' }, [h('div', { class: 'card-head' }, [h('span', { class: 'ph' }, [card.label]), gate, sum]), body]);
  });
  const whoLabel = h('span', { class: 'tlabel' }, []);
  const whoBig = h('b', {}, []);
  const whoSmall = h('span', {}, []);
  const when = h('span', { class: 'tlabel' }, []);
  const clock = h('span', { class: 'mono', role: 'timer', 'aria-live': 'off' }, []);
  const total = h('span', { class: 'mono' }, []);
  const strip = h('div', { class: 'mstrip' }, [
    h('div', { class: 'who' }, [whoLabel, whoBig, whoSmall]),
    h('div', { class: 'right' }, [h('div', { class: 'when' }, [when, clock]), h('div', { class: 'total' }, [h('span', { class: 'tlabel' }, [SCORER_WORDS.yourEntry]), total])]),
  ]);
  const practice = h('p', { class: 'note fs-hidden' }, [PRACTICE_LINE]);
  const progress = h('div', { class: 'progress fs-hidden' }, []);
  const band = h('div', { class: 'band fs-hidden' }, []);
  const note = h('p', { class: 'note fs-hidden' }, []);
  const glyph = h('span', { class: 'fs-glyph', 'aria-hidden': 'true' }, []);
  const text = h('span', {}, []);
  const status = h('p', { class: 'fs-status', role: 'status', 'aria-live': 'polite' }, [glyph, text]);
  const el = h('section', { class: 'sc-match' }, [strip, practice, h('div', { class: 'sc-slot' }, [...slotSizes(), h('div', { class: 'sc-now' }, [progress, band])]), ...sections, note, status]);
  return { el, struct, rows, cards: cardViews, strip, whoLabel, whoBig, whoSmall, when, clock, total, practice, progress, band, note, missing: [], status, glyph, text, m, phase: 'closed', finalQueued: false, gateKey: '', st: { tone: 'none', glyph: '', text: '' } };
}

/** The band with no link: keep going, and what happens to the entries. @param {boolean} check the match is over */
const offlineBand = (check) => ({ what: check ? CHECK_BAND.what : KEEP_SCORING, todo: check ? `${OFFLINE} ${KEEP_OPEN}` : OFFLINE });

/** The band while the desk's disk refuses what is sent. */
const DISK_BAND = { what: KEEP_SCORING, todo: WAIT_DISK };

/** As long as a reason can be, in words that wrap like a real one. */
const LONG_REASON = 'Red 1 did not park. '.repeat(10);

/**
 * Hidden copies of every line the band can show, each with its words in an
 * attribute. They hold the band's place at the height of the tallest, so a new
 * line never moves the rows under it. On a phone the longest reason scrolls in
 * that place instead.
 */
function slotSizes() {
  const words = (/** @type {'b' | 'span'} */ tag, /** @type {string} */ text) => h(tag, { 'data-text': text }, []);
  const size = (/** @type {{ what: string, todo: string }} */ line) => h('div', { class: 'band' }, [h('span', { class: 'g' }, [icon('clock')]), h('div', {}, [words('b', line.what), ...(line.todo ? [words('span', line.todo)] : [])])]);
  const lines = [CLOSED_BAND, LIVE_BAND, CHECK_BAND, checkMissingBand(99), sentBackBand(), REVIEW_BAND, DONE_BAND, HELD_BAND, TAKEN_BAND, offlineBand(false), offlineBand(true), DISK_BAND];
  const sent = h('div', { class: 'sc-now' }, [h('div', { class: 'progress' }, sentSteps('sent').map((s) => h('span', {}, [h('b', {}, []), words('span', s.label)]))), size({ what: sentBand(sentTime('2026-01-01T12:00:00'), 0).what, todo: '' })]);
  const hold = (/** @type {HTMLElement} */ el, cls = 'sc-size') => h('div', { class: cls, 'aria-hidden': 'true' }, [el]);
  return [...lines.map((line) => hold(size(line))), hold(sent), hold(size(sentBackBand(LONG_REASON)), 'sc-size long')];
}

/** The wall time, for when a final was sent. @param {string} iso */
function sentTime(iso) {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? timeText(ms) : '';
}

/** Which cards' periods have not started, as a key, so the tick redraws only when one opens. @param {View} v */
function gatesOf(v) {
  if (v.phase !== 'live') return v.cards.map(() => ({ off: false, opensAt: '' }));
  const record = recordOf(v.m.matchKey);
  const now = tabletNow();
  return v.cards.map((c) => cardGate(c.card, season.pack, record, now));
}

/** The strip's period word and clock. @param {View} v */
function paintClock(v) {
  const record = recordOf(v.m.matchKey) ?? { state: v.m.state, startedAt: null, period: null };
  const c = clockView(season.pack ?? null, { ...record, state: v.m.state }, tabletNow());
  /** @type {string} */
  let word;
  if (v.phase === 'live') word = c.phase === 'pre' ? STRIP_WORDS.pre : c.phase === 'over' ? STRIP_WORDS.over : c.periodLabel;
  else if (v.phase === 'closed') word = STRIP_WORDS.pre;
  else if (v.phase === 'committed') word = STRIP_WORDS.committed;
  else if (v.phase === 'review' || v.m.state === 'underReview') word = STRIP_WORDS.underReview;
  else word = STRIP_WORDS.over;
  setText(v.when, word);
  v.when.dataset.live = String(v.phase === 'live' && c.phase === 'play');
  setText(v.clock, c.text);
}

/** @param {View} v @param {any} m */
function updateView(v, m) {
  const pub = tabletState();
  const labels = season.profile?.sides ?? [];
  const record = recordOf(m.matchKey);
  const committed = m.state === 'committed' || m.state === 'posted';
  const values = (committed ? kept?.values : drafts[m.matchKey]?.values) ?? {};
  const mine = (/** @type {import('./drafts.js').Queued} */ q) => q.matchKey === m.matchKey && q.stationId === station;
  const finalQueued = queue.some((q) => mine(q) && q.final === true);
  // Sent back: the core says so, so a tablet offline through the review knows too; or this tablet saw the review itself.
  const sentBack = sentBackNow({ state: m.state, coreSentBack: Boolean(m.sentBack), final: m.myEntry?.final === true, seenHere: seenBackHere(m) });
  // A review can start with this station marked lost, or its entry opened again: it can still check and send final.
  const reopened = m.state === 'underReview' && m.myEntry?.final !== true;
  const phase = scorerPhase({ state: reopened ? 'scoring' : m.state, final: m.myEntry?.final === true, finalQueued, sentBack });
  // The sent-back band: the core says so with the reason, so a tablet that never saw the review shows it too.
  const backBand = m.state === 'scoring' && (Boolean(m.sentBack) || sentBack);
  v.m = m;
  v.phase = phase;
  v.finalQueued = finalQueued;
  if (phase === 'sent' || phase === 'review') kept = { m, values: { ...values } };
  const open = phase === 'live' || phase === 'check';
  const side = stationSide();

  // The side strip: whose side, the teams, the period and clock, and this tablet's entry in points.
  const who = stripWho({ side, sides: m.sides, labels, teams: pub?.teams ?? {}, title: titleOf(m) });
  setText(v.whoLabel, who.label);
  v.whoLabel.classList.toggle('fs-hidden', who.label === '');
  setText(v.whoBig, who.big);
  setText(v.whoSmall, who.small);
  v.whoSmall.classList.toggle('fs-hidden', who.small === '');
  if (v.strip.dataset.side !== (side ?? '')) v.strip.dataset.side = side ?? '';
  paintClock(v);
  setText(v.total, String(entryTotal(v.cards.map((c) => c.card), values)));
  v.practice.classList.toggle('fs-hidden', m.level !== 'practice');

  // After Send final: sent, the head referee reviewing, the final score.
  const steps = phase === 'sent' || phase === 'committed' ? sentSteps(phase, committedScore(pub?.results?.[m.matchKey] ?? null, side, labels)) : [];
  v.progress.classList.toggle('fs-hidden', steps.length === 0);
  patch(v.progress, JSON.stringify(steps), () =>
    steps.map((s, i) => h('span', s.state === 'done' ? { 'data-done': '' } : s.state === 'now' ? { 'data-now': '' } : {}, [h('b', {}, s.state === 'done' ? [icon('check')] : [String(i + 1)]), s.label])),
  );

  const entry = entryStatus({ matchKey: m.matchKey, stationId: station ?? '', open, queue, held, pending: pendingKey === m.matchKey, offline, why: waitWhy, myEntry: m.myEntry ?? null, values, clockText: wallClock });
  // The head referee's reason keeps the band, so the bottom bar says what else is wrong, unless the entry's own status does.
  const reasonShown = phase === 'check' && backBand;
  const also = !reasonShown || entry.tone === 'wait' || entry.tone === 'bad' ? '' : offline ? OFFLINE : stationSays ? TAKEN_BAND.what : '';
  /** @type {View['st']} */
  const st = also ? { tone: 'note', glyph: '!', text: also } : entry;
  v.st = st;
  if (v.status.dataset.tone !== st.tone) v.status.dataset.tone = st.tone;
  setText(v.glyph, st.glyph);
  setText(v.text, st.text);

  v.missing = missingRows(v.cards.map((c) => c.card), values);
  const sent = sentBand(sentTime(m.myEntry?.enteredAt ?? ''), m.myEntry?.rev ?? 0);
  /** @type {{ tone: string, icon: import('../shared/icons.js').IconName, line: { what: string, todo: string }, alert?: true } | null} */
  let band = null;
  if (phase === 'closed' && m.state === 'loaded') band = { tone: 'info', icon: 'clock', line: CLOSED_BAND };
  else if (phase === 'live') band = { tone: 'info', icon: 'check', line: LIVE_BAND };
  else if (phase === 'check') band = reasonShown ? { tone: 'warn', icon: 'bang', line: sentBackBand(m.sentBack?.reason ?? '') } : { tone: 'info', icon: 'arrow', line: v.missing.length > 0 ? checkMissingBand(v.missing.length) : CHECK_BAND };
  else if (phase === 'sent') band = finalQueued ? { tone: 'info', icon: 'clock', line: sendingBand('') } : { tone: 'go', icon: 'check', line: { what: sent.what, todo: '' } };
  else if (phase === 'review') band = { tone: 'info', icon: 'clock', line: REVIEW_BAND };
  else if (phase === 'committed') band = { tone: 'info', icon: 'clock', line: DONE_BAND };
  // What the scorer must know now takes the band's place, never the head referee's reason; the same words never push the rows down.
  if (phase !== 'sent' && phase !== 'committed' && !reasonShown) {
    if (offline) band = { tone: 'warn', icon: 'bang', line: offlineBand(phase === 'check'), alert: true };
    else if (waitWhy === WAIT_DISK) band = { tone: 'warn', icon: 'bang', line: DISK_BAND, alert: true };
    else if (held.some((x) => canRetry(x, pub?.meta?.eventKey ?? '') && (phase === 'closed' || phase === 'live' || mine(x.item)))) band = { tone: 'warn', icon: 'bang', line: HELD_BAND, alert: true };
    else if (stationSays) band = { tone: 'warn', icon: 'bang', line: TAKEN_BAND, alert: true };
  }
  v.band.className = band ? `band ${band.tone}` : 'band fs-hidden';
  patch(v.band, JSON.stringify(band), () => (band ? [h('span', { class: 'g' }, [icon(band.icon)]), h('div', band.alert ? { role: 'alert' } : {}, [h('b', {}, [band.line.what]), band.line.todo])] : []));

  const fouls = (season.pack?.scoringFields ?? []).some((/** @type {any} */ f) => f.entry === 'headReferee');
  // Once sent, the band has only its first line; the rest is here, under the rows.
  const note = phase === 'sent' && !finalQueued ? sent.todo : fouls && phase === 'check' ? SCORER_WORDS.foulsNote : '';
  v.note.classList.toggle('fs-hidden', note === '');
  patch(v.note, note, () => (note ? [note] : []));

  // Cards: a period not yet started is dimmed with the time it opens; once sent, every card is locked.
  const locked = phase === 'sent' || phase === 'review' || phase === 'committed';
  const gates = gatesOf(v);
  v.gateKey = JSON.stringify(gates);
  v.cards.forEach((c, i) => {
    const gate = gates[i] ?? { off: false, opensAt: '' };
    c.body.classList.toggle('off', gate.off);
    c.body.setAttribute('aria-disabled', String(gate.off || locked));
    c.body.toggleAttribute('data-locked', locked);
    patch(c.gate, JSON.stringify([gate.off ? gate.opensAt : '', locked]), () => (gate.off ? [opensAt(gate.opensAt)] : locked ? [icon('lock'), SCORER_WORDS.locked] : []));
    setText(c.sum, String(cardTotal(c.card, values)));
    for (const r of v.rows.filter((x) => c.card.rows.includes(x.row))) {
      // The same controls stay after 0:00, so a tap on its way lands on the button it was meant for.
      const mode = locked ? 'lock' : 'edit';
      if (r.el.dataset.mode !== mode) r.el.dataset.mode = mode;
      const most = robotsFull(context.limits, values, r.row.path);
      r.handle.set(shownValue(r.row, values[r.row.path]), open && !gate.off, most !== null);
      setText(r.value, valueText(r.row, values[r.row.path]));
      setText(r.hint, most === null ? r.row.hint : `At most ${most} ${most === 1 ? 'robot' : 'robots'}`);
      r.el.toggleAttribute('data-untouched', !isEntered(values[r.row.path]));
      r.el.toggleAttribute('data-missing', (locked || phase === 'check') && !isEntered(values[r.row.path]));
    }
  });
}

/** The footer's icon for a status tone. @param {string} tone @returns {import('../shared/icons.js').IconName | null} */
function toneIcon(tone) {
  return tone === 'sent' ? 'check' : tone === 'busy' ? 'dot' : tone === 'wait' ? 'clock' : tone === 'bad' ? 'x' : tone === 'note' ? 'bang' : null;
}

/**
 * The bottom bar for the match the tablet speaks for: its status, and Send
 * final (disabled until the match ends, primary once it has, Sent once sent).
 * @param {View | null} v
 */
function drawFooter(v) {
  actions.classList.toggle('fs-hidden', !v);
  drawSheet(v);
  if (!v) {
    footer = { mode: 'none', key: '' };
    return;
  }
  /** @type {'none' | 'final' | 'now'} */
  let mode = 'none';
  let label = '';
  /** @type {import('../shared/icons.js').IconName | null} */
  let btnIcon = null;
  /** @type {import('../shared/icons.js').IconName | null} */
  let hintIcon = toneIcon(v.st.tone);
  let hintText = v.st.text;
  if (v.phase === 'check') {
    mode = 'final';
    label = SCORER_WORDS.sendFinal;
  } else if (v.phase === 'live' && v.st.tone === 'note') {
    mode = 'now';
    label = SCORER_WORDS.sendNow;
  } else if (v.phase === 'live' || v.phase === 'closed') {
    label = sendFinalOpensAt(endClockText(season.pack));
  } else if (v.phase === 'sent' && v.finalQueued) {
    label = SCORER_WORDS.sending;
  } else if (v.phase === 'sent' || v.phase === 'committed') {
    label = SCORER_WORDS.sent;
    btnIcon = 'check';
    hintIcon = v.phase === 'sent' ? 'clock' : 'check';
    hintText = v.phase === 'sent' ? SCORER_WORDS.reviewing : SCORER_WORDS.committedHint;
  } else {
    label = SCORER_WORDS.closed;
  }
  footer = { mode, key: v.m.matchKey };
  // While the list is open its own buttons answer, so a double tap on Send final never confirms it.
  send.disabled = mode === 'none' || asking !== null;
  send.classList.toggle('primary', mode !== 'none');
  patch(send, JSON.stringify([label, btnIcon]), () => (btnIcon ? [icon(btnIcon), label] : [label]));
  hint.dataset.tone = v.st.tone;
  patch(hint, JSON.stringify([hintIcon, hintText]), () => [...(hintIcon ? [h('span', { class: 'hi' }, [icon(hintIcon)])] : []), h('span', { class: 'ht' }, [hintText])]);
}

/** The values nobody entered, listed once Send final is tapped. It closes when there is nothing left to ask. @param {View | null} v */
function drawSheet(v) {
  if (!v || v.phase !== 'check' || v.m.matchKey !== asking || v.missing.length === 0) asking = null;
  sheet.classList.toggle('fs-hidden', !asking);
  if (!asking || !v) return;
  const rows = v.missing;
  const ask = missingAsk(rows.length);
  patch(sheetText, JSON.stringify(rows.map((r) => r.path)), () => [
    h('b', {}, [ask.what]),
    h('p', {}, [ask.todo]),
    h('ul', {}, rows.map((r) => h('li', {}, [h('span', {}, [r.tag ? `${r.tag.big} ${r.label}` : r.label]), h('b', {}, [valueText(r, undefined)])]))),
  ]);
}

/** Keeps the strip clocks moving, and redraws when a period opens a card. */
function tick() {
  for (const v of views.values()) {
    paintClock(v);
    if (v.phase === 'live' && JSON.stringify(gatesOf(v)) !== v.gateKey) {
      render();
      return;
    }
  }
}

/** The entries the desk refused, each with its reason, its values in words, Send again, and Discard. @param {string} eventKey */
function heldParts(eventKey) {
  /** @type {Node[]} */
  const out = [h('h2', {}, [HELD_HEAD]), h('p', { class: 'fs-muted' }, [HELD_NOTE])];
  for (const x of held) {
    const key = heldKey(x);
    const actions = h('div', { class: 'fs-held-actions' }, []);
    if (canRetry(x, eventKey)) {
      const again = h('button', { type: 'button', class: 'primary' }, [SEND_AGAIN]);
      again.addEventListener('click', () => retry(key));
      actions.append(again);
    } else if (x.code !== 'earlierRun') actions.append(h('p', { class: 'fs-muted' }, [OTHER_EVENT]));
    const asks = confirmDiscard === key;
    const drop = h('button', { type: 'button' }, [asks ? DISCARD_CONFIRM : DISCARD]);
    drop.addEventListener('click', () => discard(key));
    actions.append(drop);
    if (asks) {
      // Where Discard was is the way back, never the answer.
      const back = h('button', { type: 'button' }, [DISCARD_KEEP]);
      back.addEventListener('click', () => {
        confirmDiscard = null;
        render();
      });
      actions.append(back);
    }
    out.push(
      h('div', { class: 'fs-held' }, [
        h('strong', {}, [x.title]),
        h('p', {}, [x.says]),
        ...(x.problems.length > 0 ? [h('ul', {}, x.problems.map((p) => h('li', {}, [p])))] : []),
        h('ul', { class: 'fs-held-values' }, x.lines.map(([label, text]) => h('li', {}, [`${label}: ${text}`]))),
        actions,
      ]),
    );
  }
  return out;
}

async function heartbeat() {
  if (station) {
    const r = await post('/api/score/presence', { stationId: station, queued: queue.length, held: held.length });
    offline = r.status === 0;
    if (r.code === 'stationTaken') stationSays = r.says ?? '';
    else if (r.ok) stationSays = '';
  }
  if (queue.length > 0) void flush();
  render();
}

// The live feed sees a load or a new start before the 2 s poll does.
onTabletState(() => {
  reconcile();
  render();
});

void refresh();
setInterval(() => void refresh(), 2000);
setInterval(() => void heartbeat(), 5000);
setInterval(tick, 250);
window.addEventListener('online', () => void flush());
window.addEventListener('pagehide', leave);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') leave();
  else if (queue.length > 0) void flush();
});
// A draw waits for a tap in progress, so the tap lands on what was under the finger.
app.addEventListener('pointerdown', () => {
  pressedAt = performance.now();
});
actions.addEventListener('pointerdown', () => {
  pressedAt = performance.now();
  pressedFooter = footer;
});
for (const type of ['pointerup', 'pointercancel']) {
  window.addEventListener(type, () => {
    if (pressedAt === 0) return;
    // The click comes just after the finger lifts.
    setTimeout(() => {
      pressedAt = 0;
      render();
    }, 80);
  });
}
// Anything skipped while a control had focus draws when the focus leaves.
app.addEventListener('focusout', () => setTimeout(render, 0));
