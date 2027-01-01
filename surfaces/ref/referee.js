// @ts-check
/**
 * Head referee panel. Shows the match in review: each side's score, a band
 * that says what stands between the panel and the commit, the values where
 * stations differ (settled with one tap), the breakdown by part, the head
 * referee's own fouls (open while the match runs) and the Fouls checked tap,
 * a guarded disqualify the core keeps, the values nobody entered, every
 * station's entry and when it sent final, and the commit sheet. A station can be marked lost,
 * its values scored as zero, and any value set with a reason. Before commit,
 * scores say leads or tied.
 */
import { followSeason, restartOnError } from '../shared/client.js';
import { get, h, post, signInForm } from '../shared/act.js';
import { countBox, redraw, typedCount } from '../shared/count.js';
import { segmented, tabletState, yesNoControl } from '../shared/tablet.js';
import { fieldLabel, matchShort, matchTitle, sideLabel, stationLabel } from '../shared/model.js';
import { timeText } from '../shared/event-time.js';
import { icon } from '../shared/icons.js';
import {
  COMMITTED,
  COMMITTED_PRACTICE,
  DQ_CHANGED,
  DQ_WORDS,
  SCORES_CHANGED,
  choiceOptions,
  commitAction,
  commitSummary,
  dqLabel,
  dropReason,
  dropZeroReason,
  enteredWords,
  foulReason,
  leadWords,
  pathWords,
  pickerLabel,
  refBreakdown,
  refCells,
  returnWords,
  reviewBand,
  sawValues,
  setLine,
  settleReason,
  settledLine,
  stateWord,
  stationRow,
  valueWord,
  whatLine,
  zeroLine,
} from './review-words.js';
import { TWICE_MS, repeats, shut, touchGuard } from '../shared/guard.js';
import { PANEL_SAYS, SAYS, fill } from '../shared/says.js';

restartOnError();

const app = /** @type {HTMLElement} */ (document.getElementById('app'));
const actions = /** @type {HTMLElement} */ (document.getElementById('actions'));
const hint = /** @type {HTMLElement} */ (document.getElementById('hint'));
const backBtn = /** @type {HTMLButtonElement} */ (document.getElementById('return'));
const commitBtn = /** @type {HTMLButtonElement} */ (document.getElementById('commit'));
// No rebuild under a finger or a keyboard; the held one runs when the touch or the focus ends.
const guard = touchGuard(app, document, () => {
  lastShape = '';
  render();
});
/** @type {string | null} */
let chosen = null;
/** @type {string | null} The match that opened by itself. It stays while it runs or is in review, so another field never moves the panel. */
let held = null;
/** @type {Record<string, unknown>} Values staged in "Set a value", saved together with a reason. */
let pending = {};
/** @type {Record<string, Record<string, unknown>>} What each station had sent for a staged value when it was staged. */
let stagedOver = {};
/** @type {Record<string, unknown>} Values sent on a tap (a settled difference, a foul), shown until the core answers. */
let inflight = {};
let reason = '';
let setReason = '';
let editing = false;
/** @type {Record<string, boolean>} Disqualification marks on their way to the core, by team. The core keeps the marks; this page only shows them. */
let marking = {};
/** @type {string | null} The match the page last drew. */
let drawn = null;
/** Where the page's buttons stand, as last drawn. */
let rows = '';
/** @type {HTMLElement | null} The band over the last review while the desk does not answer. */
let lostBand = null;
/** @type {{ step: 'pick' } | { step: 'confirm', team: string } | null} The disqualify guard: pick a team, then ask again. */
let dqStep = null;
let line = '';
let lineBad = false;
/** @type {string | null} What the review said when an answer put the line up. The line goes once the review says something else. */
let lineAt = null;
/** @type {string | null} The event of the last answer. */
let eventKey = null;
/** @type {Set<string> | null} The matches on a field at the last answer, so the last line goes once another match is loaded. */
let onField = null;
let signingIn = false;
/** @type {any} */
let last = null;
/** @type {string} */
let lastShape = '';
/** @type {{ matchKey: string, totals: string, dq: string[] } | null} The scores and marks shown on the commit sheet, open after the first tap on Commit. */
let confirming = null;
/** @type {{ matchKey: string } | null} The send-back sheet, open after a tap on Send back to scorers. */
let returning = null;
/** What the head referee asks the scorers to check, kept while the sheet redraws. */
let backReason = '';
/** @type {{ matchKey: string, totals: Record<string, number>, dq: string[] } | null} The open match the action bar acts on. */
let current = null;
/** @type {{ pack: any, profile: any }} */
let season = { pack: null, profile: null };

/** @param {string} id */
const sideWord = (id) => sideLabel(id, season.profile?.sides ?? []);
/** A time of day with seconds, such as 10:41:07. @param {string} iso */
const timeOf = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : timeText(d.getTime());
};

/** Where a review stands, for the line that says what was done. @param {any} r */
const reviewAt = (r) => (r?.view ? JSON.stringify([r.matchKey, r.view.record.state, r.view.counts?.sentFinal, r.view.dqMarks]) : null);

/** Whether a match waits for the head referee, or with `running` also runs. A posted one never does. @param {{ state: string, unfinished?: unknown }} m @param {boolean} [running] */
const inReview = (m, running = false) => m.state === 'scoring' || m.state === 'underReview' || (Boolean(m.unfinished) && m.state !== 'posted') || (running && m.state === 'running');

async function refresh() {
  if (signingIn) return;
  takeSeason(tabletState());
  const asked = chosen ?? held;
  const r = await get(`/api/review${asked ? `?match=${encodeURIComponent(asked)}` : ''}`);
  // The panel moved to another match while this answer was on its way.
  if (asked !== (chosen ?? held)) return;
  if (r.status === 401 || r.status === 403) {
    signingIn = true;
    lastShape = '';
    actions.classList.add('fs-hidden');
    signInForm(app, [['official', 'Official (head referee)'], ['desk', 'Desk']], () => {
      signingIn = false;
      void refresh();
    });
    return;
  }
  if (!r.ok) {
    // The next good answer draws again, even when nothing in it changed.
    lastShape = '';
    // No answer at all: the last review stays under a band, so nothing typed is wiped.
    if (r.status === 0 && last) {
      if (!lostBand?.isConnected) {
        lostBand = band({ tone: 'warn', icon: 'bang', ...SAYS.reconnecting });
        app.prepend(lostBand);
        moved();
      }
      return;
    }
    actions.classList.add('fs-hidden');
    app.replaceChildren(h('p', { class: 'fs-line bad' }, [r.says ?? 'OpenArena did not answer.']));
    return;
  }
  lostBand?.remove();
  if (!chosen) {
    const was = held;
    held = r.view && inReview({ state: r.view.record.state, unfinished: r.view.unfinished }, true) ? r.matchKey : null;
    // Done with: the core picks the next one.
    if (was && !held) return refresh();
  }
  const loaded = new Set(Object.values(tabletState()?.matches?.onField ?? {}).filter(Boolean));
  // With no match in review the last line stays, but only until the next match is on the field.
  if (onField && !r.view && line && [...loaded].some((k) => !onField?.has(k))) {
    line = '';
    lastShape = '';
  }
  onField = loaded;
  const event = tabletState()?.meta?.eventKey ?? null;
  const at = reviewAt(r);
  if (line && ((eventKey && event && event !== eventKey) || (lineAt && at && at !== lineAt))) {
    line = '';
    lastShape = '';
  }
  if (!line) lineAt = null;
  eventKey = event ?? eventKey;
  // Redraw only when something changed, so a half-typed reason is not lost.
  const shape = JSON.stringify([
    r.matchKey,
    r.view?.flat,
    r.view?.blockers,
    r.view?.entries,
    r.view?.lost,
    r.view?.record?.state,
    r.view?.counts,
    r.view?.parts,
    r.view?.result?.committedAt,
    r.view?.unfinished,
    r.view?.dqMarks,
    r.view?.foulsChecked,
    r.stations?.map((/** @type {any} */ s) => (s.lastSeenMsAgo === null ? -1 : Math.floor(s.lastSeenMsAgo / 20000))),
    r.candidates,
    r.restoredAwaitingConfirm,
    // The field names arrive with public state, which may land after the first review.
    tabletState()?.event?.fields,
  ]);
  last = r;
  if (shape !== lastShape) {
    lastShape = shape;
    render();
  }
}

/** @param {string} path @param {unknown} value @param {Record<string, any>} entries the entries the panel shows */
function stage(path, value, entries) {
  pending = { ...pending, [path]: value };
  stagedOver = { ...stagedOver, ...sawValues([path], entries) };
  lastShape = '';
  render();
}

/** @param {string} what @param {Promise<import('../shared/act.js').Reply>} p */
async function act(what, p) {
  const r = await p;
  line = r.ok ? what : [r.says, ...(r.problems ?? [])].filter(Boolean).join(' ');
  lineBad = !r.ok;
  if (r.ok) pending = {};
  lastShape = '';
  lineAt = null;
  await refresh();
  if (r.ok) lineAt = reviewAt(last);
  render();
}

/**
 * Sends one value on a tap, with the reason the tap means (a settled
 * difference, a foul count). The value shows at once and stays until the
 * core answers. A foul count goes as its change (`by`), so a foul added on
 * another panel at the same moment counts too. `saw` is what the panel showed
 * from the scorers for this value.
 * @param {string} matchKey @param {string} path @param {unknown} value @param {string} why @param {number} [by] @param {Record<string, Record<string, unknown>>} [saw]
 */
async function send(matchKey, path, value, why, by, saw) {
  inflight = { ...inflight, [path]: value };
  lastShape = '';
  render();
  const r = by === undefined ? await post('/api/review/adjust', { matchKey, values: { [path]: value }, ...(saw ? { saw } : {}), reason: why }) : await sendTap({ matchKey, add: { [path]: by }, reason: why });
  if (inflight[path] === value) {
    const { [path]: _sent, ...rest } = inflight;
    inflight = rest;
  }
  if (!r.ok) {
    line = [r.says, ...(r.problems ?? [])].filter(Boolean).join(' ');
    lineBad = true;
  } else if (lineBad) line = '';
  lastShape = '';
  await refresh();
  render();
}

/** Posts a foul change. With no answer it goes again with the same id, so the core counts it once. @param {Record<string, unknown>} body */
async function sendTap(body) {
  const tap = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  for (let left = 2; ; left -= 1) {
    const r = await post('/api/review/adjust', { ...body, tap });
    if (r.status !== 0) return r;
    if (left === 0) return { ...r, says: `${PANEL_SAYS['review.tapLost'].what} ${PANEL_SAYS['review.tapLost'].todo}` };
    await new Promise((done) => setTimeout(done, 1000));
  }
}

/** Posts a fact the core keeps (a disqualification mark, Fouls checked) and draws its answer. Staged values stay. @param {string} path @param {Record<string, unknown>} body */
async function record(path, body) {
  const r = await post(path, body);
  if (!r.ok) {
    line = [r.says, ...(r.problems ?? [])].filter(Boolean).join(' ');
    lineBad = true;
  } else if (lineBad) line = '';
  lastShape = '';
  await refresh();
}

/** Marks a team for disqualification in the core, or takes the mark back. @param {string} matchKey @param {string} team @param {boolean} marked */
async function mark(matchKey, team, marked) {
  marking = { ...marking, [team]: marked };
  render();
  await record('/api/review/disqualify', { matchKey, team, marked });
  const { [team]: _sent, ...rest } = marking;
  marking = rest;
  render();
}

/**
 * A control for one value. A choice is a segmented control with the pack's
 * choices (a side reads as the side, `none` as None), never a select.
 * @param {string} path
 * @param {{ label: string, kind: string, min?: number | null, max?: number | null, choices?: string[] | null }} info
 * @param {unknown} value
 * @param {(value: unknown, step?: number) => void} onSet the new value, and the change when a minus or plus made it
 */
function control(path, info, value, onSet) {
  if (info.kind === 'boolean') {
    const yn = yesNoControl((v) => onSet(v), info.label);
    yn.set(value, true);
    return yn.el;
  }
  if (info.kind === 'choice') {
    const seg = segmented(choiceOptions(info.choices ?? [], season.profile?.sides ?? []), { value: typeof value === 'string' ? value : '', onChange: (v) => onSet(v) });
    seg.setAttribute('aria-label', info.label);
    return seg;
  }
  const n = typeof value === 'number' ? value : 0;
  const minus = repeats(h('button', { type: 'button', 'aria-label': `One less: ${info.label}` }, ['\u2212']), `${path} -1`);
  const plus = repeats(h('button', { type: 'button', 'aria-label': `One more: ${info.label}` }, ['+']), `${path} +1`);
  minus.disabled = n <= (info.min ?? 0);
  plus.disabled = info.max !== null && info.max !== undefined && n >= info.max;
  minus.addEventListener('click', () => onSet(n - 1, -1));
  plus.addEventListener('click', () => onSet(n + 1, 1));
  // A large count (FRC FUEL) also takes a typed number; it commits on change, Enter, or blur.
  const shown = typedCount(info) ? countBox({ label: info.label, path, value: n, min: info.min ?? null, max: info.max ?? null, disabled: false, onCommit: (v) => onSet(v) }) : h('output', {}, [String(n)]);
  return h('span', { class: 'fs-count' }, [minus, shown, plus]);
}

/** Redraws, but never while a count box holds a half-typed number; a skipped poll draws on the next one. */
function render() {
  if (guard.busy()) {
    lastShape = '';
    return;
  }
  if (!redraw(document, app, draw)) lastShape = '';
  else moved();
}

/** A row that went away moves the next one up, and a line on top moves everything down: no tap counts just then. */
function moved() {
  const top = app.getBoundingClientRect?.().top ?? 0;
  const now = [...(app.querySelectorAll?.('button') ?? [])].map((b) => (b.closest('.fs-confirm') ? 'sheet' : Math.round(b.getBoundingClientRect().top - top))).join();
  if (rows && now !== rows) shut(TWICE_MS);
  rows = now;
}

/** A card with its head, and a sum at the head's right. @param {string} title @param {string | null} sum @param {...Node} body */
function card(title, sum, ...body) {
  return h('section', { class: 'card' }, [h('div', { class: 'card-head' }, [title, ...(sum ? [h('span', { class: 'sum' }, [sum])] : [])]), ...body]);
}

/** A band: an icon, one bold line, and what to do. @param {{ tone: string, icon: 'check' | 'bang' | 'clock' | 'x', what: string, todo: string }} b @param {Node[]} [extra] */
function band(b, extra = []) {
  return h('div', { class: `band ${b.tone}`, role: b.tone === 'warn' || b.tone === 'bad' ? 'alert' : 'status' }, [h('span', { class: 'g' }, [icon(b.icon)]), h('div', {}, [h('b', {}, [b.what]), ...(b.todo ? [b.todo] : []), ...extra])]);
}

/** Sets the bar's match and field chips to the match in review. @param {string | null} title @param {string | null} field */
function setChips(title, field) {
  for (const [id, text] of /** @type {Array<[string, string | null]>} */ ([
    ['tb-match', title],
    ['tb-field', field],
  ])) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.classList.toggle('fs-hidden', !text);
    if (el.textContent !== (text ?? '')) el.textContent = text ?? '';
  }
}

/** @param {string} stationId @param {string | undefined} side */
function stationChip(stationId, side) {
  const tone = side === 'red' || side === 'blue' ? side : '';
  return h('span', { class: `chip${tone ? ` ${tone}` : ''}`, ...(tone ? { 'data-side': tone } : {}) }, [stationLabel(stationId, season.profile?.sides ?? [])]);
}

function draw() {
  const r = last;
  if (!r) return;
  const labels = season.profile?.sides ?? [];
  const fields = season.pack?.scoringFields ?? [];
  const periods = season.pack?.periods ?? [];
  // Nothing half done for one match (a staged value, a sheet, the "Committed." line) reaches another.
  if ((r.matchKey ?? null) !== drawn) {
    drawn = r.matchKey ?? null;
    pending = {};
    inflight = {};
    marking = {};
    dqStep = null;
    editing = false;
    confirming = null;
    returning = null;
    backReason = '';
    // With no match to show, the last line stays: it says how the last one ended.
    if (drawn) line = '';
  }
  /** @param {string} id */
  const stationName = (id) => id === 'headReferee' ? 'Head referee' : r.stations?.find((/** @type {any} */ s) => s.stationId === id)?.label ?? stationLabel(id, labels);
  app.replaceChildren();

  // Rebuilt from a backup: nothing starts until the next match is confirmed here.
  if (r.restoredAwaitingConfirm) {
    const b = h('button', { type: 'button', class: 'primary' }, [`Confirm the next match is ${r.nextUnplayedTitle ?? 'the first unplayed match'}`]);
    b.addEventListener('click', () => void act('Next match confirmed.', post('/api/review/confirm-restore', { nextMatch: r.nextUnplayed })));
    app.append(band({ tone: 'warn', icon: 'bang', what: 'This event was rebuilt from a backup.', todo: 'Confirm the next match before anything starts.' }, [h('div', { class: 'band-act' }, [b])]));
  }

  const candidates = /** @type {Array<{ matchKey: string, state: string, title?: string, unfinished?: boolean }>} */ (r.candidates ?? []);
  const v = r.view;
  if (candidates.length > 1 || (!v && candidates.length > 0) || chosen) {
    const pick = h('select', { 'aria-label': 'Match' }, [h('option', { value: '' }, ['Choose a match'])]);
    for (const c of candidates) {
      const rec = tabletState()?.matches?.byKey?.[c.matchKey];
      pick.append(h('option', { value: c.matchKey }, [pickerLabel(c, rec ? matchTitle(rec.match) : null)]));
    }
    pick.value = chosen ?? '';
    pick.addEventListener('change', () => {
      chosen = pick.value || null;
      held = null;
      pending = {};
      inflight = {};
      dqStep = null;
      editing = false;
      confirming = null;
      lastShape = '';
      void refresh();
    });
    app.append(h('label', { class: 'pick' }, [h('span', { class: 'label' }, ['Match']), pick]));
  }

  // The send-back sheet stands only while its match is open.
  if (returning) {
    const open = v && (v.record.state === 'scoring' || v.record.state === 'underReview') && !v.result;
    if (!open || returning.matchKey !== r.matchKey) returning = null;
  }
  // The commit sheet stands only for the scores and disqualifications it showed.
  if (confirming) {
    const open = v && (v.record.state === 'scoring' || v.record.state === 'underReview' || v.unfinished) && (!v.result || v.unfinished);
    // A question that came up since, such as a recount, is settled first; the band says which.
    if (!open || v.blockers.length > 0 || confirming.matchKey !== r.matchKey || Object.keys(pending).length > 0 || Object.keys(inflight).length > 0) confirming = null;
    else if (confirming.totals !== JSON.stringify(v.totals)) {
      confirming = null;
      line = SCORES_CHANGED;
      lineBad = true;
    } else if (!v.result && [...confirming.dq].sort().join() !== [...(v.dqMarks ?? [])].sort().join()) {
      confirming = null;
      line = DQ_CHANGED;
      lineBad = true;
    }
  }
  if (line) app.append(band({ tone: lineBad ? 'bad' : 'info', icon: lineBad ? 'bang' : 'check', what: line, todo: '' }));
  // In review the score tiles say it all; the clock strip comes back once no match is in review.
  document.getElementById('tb-strip')?.toggleAttribute('data-review', Boolean(v && v.record.state !== 'running'));
  if (!v) {
    setChips(null, null);
    current = null;
    actions.classList.add('fs-hidden');
    const stopped = candidates.filter((c) => c.state === 'aborted').map((c) => c.title ?? c.matchKey);
    app.append(h('div', { class: 'empty', role: 'status' }, [
      h('p', { class: 'empty-title' }, [stopped.length > 0 ? `${stopped.join(' and ')} ${stopped.length === 1 ? 'was' : 'were'} stopped.` : 'No match is waiting for review.']),
      h('p', { class: 'empty-sub' }, [stopped.length > 0 ? 'Tell the desk: replay it, score what was played, or unload it.' : r.reviewWaiting ?? '']),
    ]));
    return;
  }
  const state = v.record.state;
  const committed = v.result;
  const open = state === 'scoring' || state === 'underReview';
  const running = state === 'running';
  // The core's marks, with the ones on their way.
  const dq = new Set(v.dqMarks ?? []);
  for (const [team, on] of Object.entries(marking)) on ? dq.add(team) : dq.delete(team);
  // Another screen marked the team this one was asking about.
  if (dqStep?.step === 'confirm' && dq.has(dqStep.team)) dqStep = null;
  /** @type {Array<{ team: string, counts: string }>} */
  const noShows = v.noShows ?? [];
  // A commit that stopped partway: it can only be committed again, with its disqualified teams while no score is saved.
  const again = Boolean(v.unfinished);
  const fieldId = v.record.match.fieldId;
  const pub = tabletState();
  // The bar of a phone has room for the short name only.
  const phone = globalThis.matchMedia?.('(max-width: 700px)').matches ?? false;
  setChips((phone ? matchShort : matchTitle)(v.record.match), fieldId ? (pub ? fieldLabel(pub, fieldId) : `Field ${fieldId}`) : null);

  // Score tiles: the side, who leads, the score, and the teams.
  /** @type {Record<string, number>} */
  const totals = committed ? Object.fromEntries(committed.sides.map((/** @type {any} */ s) => [s.id, s.score])) : v.totals;
  const lead = leadWords(totals, sideWord, Boolean(committed), committed?.outcome ?? null);
  app.append(
    h(
      'div',
      { class: 'totals' },
      v.record.match.sides.map((/** @type {any} */ s) =>
        h('div', { class: 'tside', 'data-side': s.id }, [h('span', { class: 'label' }, [lead[s.id] ?? sideWord(s.id)]), h('span', { class: 'n' }, [String(totals[s.id] ?? 0)]), h('span', { class: 'tm' }, [s.teams.map((/** @type {string} */ t) => (noShows.some((n) => n.team === t) ? `${t} (no-show)` : t)).join(' \u00b7 ')])]),
      ),
    ),
  );
  if (running) app.append(band({ tone: 'info', icon: 'clock', ...PANEL_SAYS['review.running'] }));
  else if (!open && !committed && !again) app.append(h('p', { class: 'tb-hint' }, [`${matchTitle(v.record.match)} is ${stateWord(state).toLowerCase()}. Review opens when the match ends.`]));

  // What stands between the panel and the commit, in one band.
  const unsettled = v.differences.filter((/** @type {any} */ d) => !d.settled);
  const settled = v.differences.filter((/** @type {any} */ d) => d.settled);
  const missing = v.practice ? [] : v.missing.map(stationName);
  const sentFinal = new Set(v.sentFinal ?? []);
  // Stations still working: an entry, but not its newest final, and not marked lost.
  const notFinal = (r.stations ?? []).filter((/** @type {any} */ s) => v.entries[s.stationId] && !sentFinal.has(s.stationId) && v.lost[s.stationId] === undefined).map((/** @type {any} */ s) => stationName(s.stationId));
  if (open || committed || again) {
    app.append(
      band(
        reviewBand({
          committed: Boolean(committed),
          missing,
          unsettled: unsettled.map((/** @type {any} */ d) => ({ stations: d.values.map((/** @type {any} */ x) => (x.stationId === 'headReferee' ? 'the head referee' : stationName(x.stationId))) })),
          settled: settled.length,
          lostUnset: (v.lostUnset ?? []).map((/** @type {any} */ l) => ({ station: stationName(l.stationId), count: l.paths.length })),
          blockers: v.blockers,
          counts: v.counts ?? { sentFinal: 0, stations: 0 },
          notFinal,
          lost: (r.stations ?? []).filter((/** @type {any} */ s) => v.lost[s.stationId] !== undefined && !sentFinal.has(s.stationId)).map((/** @type {any} */ s) => ({ station: stationName(s.stationId), part: (v.entered ?? []).some((/** @type {any} */ x) => x.stationId === s.stationId && x.entered > (x.refereeChanged ?? 0)) })),
          practice: Boolean(v.practice),
          unfinished: again,
          foulsOpen: open && !v.foulsChecked,
          notEntered: open ? (v.entered ?? []).reduce((/** @type {number} */ n, /** @type {any} */ x) => n + x.untouched.length, 0) : 0,
        }),
      ),
    );
  }

  /** @type {Node[]} What goes under the values the head referee acts on. */
  const below = [];
  // Differences: settle each with one tap on the value that counts.
  if (v.differences.length > 0) {
    const rows = [];
    for (const d of unsettled) {
      const info = v.paths[d.path] ?? { kind: typeof d.values[0]?.value === 'boolean' ? 'boolean' : 'count', label: d.label };
      const w = pathWords(d.path, { fields, periods, labels, fallback: d.label, team: info.team });
      /** @type {unknown[]} */
      const distinct = [];
      for (const x of d.values) if (!distinct.some((y) => JSON.stringify(y) === JSON.stringify(x.value))) distinct.push(x.value);
      const said = d.values.map((/** @type {any} */ x) => ({ who: stationName(x.stationId), value: valueWord(x.value, info.kind, labels) }));
      const who = h('div', { class: 'who' }, said.flatMap((/** @type {{ who: string, value: string }} */ s, /** @type {number} */ i) => [...(i ? [' \u00b7 '] : []), `${s.who} ${s.who === 'Head referee' ? 'set' : 'says'} `, h('b', {}, [s.value])]));
      /** @type {HTMLElement[]} */
      const parts = [h('div', {}, [h('div', { class: 'what' }, [whatLine(w)]), who])];
      if (open) {
        const now = d.path in inflight ? JSON.stringify(inflight[d.path]) : '';
        const seg = segmented(
          distinct.map((x) => ({ value: JSON.stringify(x), label: valueWord(x, info.kind, labels) })),
          {
            value: now,
            onChange: (s) => {
              const value = JSON.parse(s);
              void send(r.matchKey, d.path, value, settleReason(whatLine(w), said, valueWord(value, info.kind, labels)), undefined, sawValues([d.path], v.entries));
            },
          },
        );
        seg.setAttribute('aria-label', `Settle ${whatLine(w)}`);
        parts.push(seg);
      }
      rows.push(h('div', { class: 'diff' }, parts));
    }
    for (const d of settled) {
      const info = v.paths[d.path] ?? { kind: undefined };
      const w = pathWords(d.path, { fields, periods, labels, fallback: d.label, team: info.team });
      rows.push(h('div', { class: 'rcpt' }, [icon('check'), ' ', settledLine(w, valueWord(v.flat[d.path], info.kind, labels), '')]));
    }
    const differ = card('Differences', `${unsettled.length} to settle`, h('div', { class: 'card-body' }, rows));
    // While the match runs nobody can settle them, and they come and go: under the fouls, which stand still.
    if (running) below.push(differ);
    else app.append(differ);
  }

  // Every value the head referee set, fouls aside, with a way back to the scorer's. The commit sheet lists them too.
  // A lost station scored as zero is one row, so the fouls below stay near.
  /** @type {Array<{ stationId: string, values: Record<string, unknown> }>} */
  const zeroed = v.zeroed ?? [];
  /** @param {string} what @param {string} small @param {Record<string, Record<string, unknown>>} saw @param {string} why */
  const refereeRow = (what, small, saw, why) => {
    const row = [h('span', { class: 'fl' }, [what, h('small', {}, [small])])];
    if (open) {
      const b = h('button', { type: 'button', 'data-stays': `drop ${what}`, 'aria-label': `Drop the head referee's value: ${what}` }, ['Drop']);
      b.addEventListener('click', () => {
        b.disabled = true;
        void record('/api/review/adjust', { matchKey: r.matchKey, values: Object.fromEntries(Object.keys(saw).map((p) => [p, null])), saw, reason: why });
      });
      row.push(b);
    }
    return h('div', { class: 'frow' }, row);
  };
  const refereeRows = () => [
    ...(v.refereeValues ?? []).filter((/** @type {any} */ x) => !zeroed.some((z) => x.path in z.values)).map((/** @type {any} */ x) => {
      const info = v.paths[x.path] ?? {};
      const what = whatLine(pathWords(x.path, { fields, periods, labels, fallback: x.label, team: info.team }));
      const value = valueWord(x.value, info.kind, labels);
      const said = x.said.map((/** @type {any} */ s) => ({ who: stationName(s.stationId), value: valueWord(s.value, info.kind, labels) }));
      return refereeRow(what, setLine(value, said), { [x.path]: Object.fromEntries([['headReferee', x.value], ...x.said.map((/** @type {any} */ s) => [s.stationId, s.value])]) }, dropReason(what, value));
    }),
    ...zeroed.map((z) => refereeRow(zeroLine(stationName(z.stationId), Object.keys(z.values).length), 'It was marked lost and sent nothing.', Object.fromEntries(Object.entries(z.values).map(([p, x]) => [p, { headReferee: x }])), dropZeroReason(stationName(z.stationId)))),
  ];
  const refereeCount = (v.refereeValues ?? []).length;
  const refereeOver = (v.refereeValues ?? []).some((/** @type {any} */ x) => x.said.some((/** @type {any} */ s) => JSON.stringify(s.value) !== JSON.stringify(x.value)));
  const refereeSays = `${fill(PANEL_SAYS['review.refValues'].what, { values: refereeCount === 1 ? '1 value' : `${refereeCount} values` })}${refereeOver ? ` ${PANEL_SAYS['review.refOver'].what}` : ''}${open ? ` ${PANEL_SAYS['review.refValues'].todo}` : ''}`;
  if (open && refereeCount > 0) app.append(card('Set by the head referee', String(refereeCount), h('div', { class: 'card-body' }, [h('p', { class: 'ask' }, [refereeSays]), ...refereeRows()])));

  // Breakdown by part, then the total. It goes under what the head referee acts on.
  const bd = refBreakdown(v.parts ?? {}, totals, season.pack);
  if (bd) {
    below.push(
      card(
        'Breakdown',
        null,
        h('table', { class: 'ttable tight' }, [
          h('thead', {}, [h('tr', {}, [h('th', { scope: 'col' }, ['Part']), ...bd.sides.map((id) => h('th', { scope: 'col', class: 'r' }, [sideWord(id)]))])]),
          h(
            'tbody',
            {},
            bd.rows.map((row) => h('tr', { class: row.id === 'total' ? 'tot' : '' }, [h('td', {}, [row.label]), ...bd.sides.map((id) => h('td', { class: 'm r' }, [row.values[id] ?? '']))])),
          ),
        ]),
      ),
    );
  }

  // The head referee's own values: fouls as a grid of counters, open from the start of the match.
  const cells = refCells(v.paths, fields, v.record.match.sides.map((/** @type {any} */ s) => s.id), labels);
  if (cells.length > 0 || open) {
    const grid = cells.map((c) => {
      const value = c.path in inflight ? inflight[c.path] : v.flat[c.path] ?? (c.kind === 'count' ? 0 : null);
      const info = { ...(v.paths[c.path] ?? {}), label: c.label };
      const ctl = open || running ? control(c.path, info, value, (nv, step) => {
              if (c.kind !== 'count') return void send(r.matchKey, c.path, nv, `${c.label}: set to ${valueWord(nv, c.kind, labels)} on the head referee panel.`);
              // Counted from the newest tap, which may not be drawn yet.
              const from = Number(c.path in inflight ? inflight[c.path] : value);
              const by = step ?? Number(nv) - from;
              if (by !== 0) void send(r.matchKey, c.path, from + by, foulReason(c.label, by), by);
            }) : h('span', { class: 'val-ro' }, [valueWord(value, c.kind, labels)]);
      return h('div', { class: 'frow', ...(c.side ? { 'data-side': c.side } : {}) }, [h('span', { class: 'fl' }, [c.label, ...(c.hint ? [h('small', {}, [c.hint])] : [])]), ctl]);
    });
    /** @type {Node[]} */
    const checked = [];
    // A fun match has no fouls to check and no cards.
    if (open && !v.record.match.fun) {
      const done = v.foulsChecked;
      const words = PANEL_SAYS[done ? 'review.foulsDone' : 'review.foulsAsk'];
      const b = h('button', { type: 'button', 'data-stays': done ? 'fouls undo' : 'fouls checked', ...(done ? {} : { class: 'primary' }) }, [done ? 'Undo' : 'Mark fouls as checked']);
      if (done) b.setAttribute('aria-label', 'Undo Fouls checked');
      b.disabled = confirming !== null || Object.keys(inflight).length + Object.keys(marking).length > 0;
      b.addEventListener('click', () => void record('/api/review/fouls-checked', { matchKey: r.matchKey, checked: !done }));
      checked.push(h('div', { class: `checked${done ? ' done' : ''}` }, [h('div', {}, [h('b', {}, [fill(words.what, { time: done ? timeOf(done.at) : '' })]), words.todo]), b]));
    }
    app.append(card('Fouls', null, ...(grid.length ? [h('div', { class: 'card-body fgrid' }, grid)] : []), ...checked));
  }

  // Stations: each tablet, its entry, and when it sent final.
  /** @type {Node[]} */
  const lostTools = [];
  // A station can be marked lost when it sent nothing, or never sent final, so a dead tablet never holds the commit.
  const canMarkLost = (/** @type {any} */ s) => v.lost[s.stationId] === undefined && (!v.entries[s.stationId] || (!v.practice && !sentFinal.has(s.stationId)));
  const reasonNeeded = open && ((r.stations ?? []).some(canMarkLost) || (v.lostUnset ?? []).length > 0);
  /** @param {string} msg */
  const needReason = (msg) => {
    line = msg;
    lineBad = true;
    lastShape = '';
    render();
  };
  const stationRows = (r.stations ?? []).map((/** @type {any} */ s) => {
    const entry = v.entries[s.stationId];
    const lost = v.lost[s.stationId];
    const row = stationRow(s, entry, lost, timeOf, (v.entered ?? []).find((/** @type {any} */ x) => x.stationId === s.stationId) ?? null);
    /** @type {Array<Node | string>} */
    const entryCell = [row.entry];
    if (open && canMarkLost(s)) {
      const b = h('button', { type: 'button', class: 'small' }, ['Mark lost']);
      b.addEventListener('click', () => {
        const why = reason.trim();
        if (why.length < 3) return needReason('Type a reason in the box under Stations first, such as "Tablet battery died."');
        void act(`${stationName(s.stationId)} marked lost.`, post('/api/review/lost', { matchKey: r.matchKey, stationId: s.stationId, reason: why }));
      });
      entryCell.push(' ', b);
    }
    return h('tr', {}, [
      h('td', {}, [stationChip(s.stationId, s.side)]),
      h('td', { class: row.tablet.ok ? 'st-ok' : 'st-warn' }, [icon(row.tablet.ok ? 'check' : 'bang'), ' ', row.tablet.text]),
      h('td', {}, entryCell),
      h('td', { class: 'r' }, [h('span', { class: 'sent' }, [row.sent])]),
    ]);
  });
  // A lost station's values are never committed as zero by default: set them, or score them as zero on purpose.
  for (const l of /** @type {Array<{ stationId: string, paths: string[], zeros: Record<string, unknown> }>} */ (v.lostUnset ?? [])) {
    /** @type {HTMLElement[]} */
    const parts = [h('span', { class: 'fl' }, [`${stationName(l.stationId)} was marked lost: ${l.paths.length} of its values are not set.`])];
    if (open) {
      const b = h('button', { type: 'button' }, ['Score them as zero']);
      b.addEventListener('click', () => {
        const why = reason.trim();
        if (why.length < 3) return needReason('Type a reason in the box under Stations first, such as "Red tablet lost; head referee saw no scoring."');
        void act(`${stationName(l.stationId)}'s values scored as zero.`, post('/api/review/adjust', { matchKey: r.matchKey, values: l.zeros, saw: sawValues(l.paths, v.entries), reason: why }));
      });
      parts.push(b);
    }
    lostTools.push(h('div', { class: 'frow' }, parts));
  }
  if (reasonNeeded) {
    const reasonInput = h('input', { type: 'text', placeholder: 'Reason, kept in the log', 'aria-label': 'Reason for marking a station lost or scoring it as zero' });
    reasonInput.value = reason;
    reasonInput.addEventListener('input', () => {
      reason = reasonInput.value;
    });
    lostTools.push(h('div', { class: 'reason' }, [reasonInput]));
  }
  const counts = v.counts ?? { sentFinal: 0, stations: 0 };
  below.unshift(
    card(
      'Stations',
      `${counts.sentFinal} of ${counts.stations} final`,
      h('table', { class: 'ttable tight' }, [
        h('thead', {}, [h('tr', {}, [h('th', { scope: 'col' }, ['Station']), h('th', { scope: 'col' }, ['Tablet']), h('th', { scope: 'col' }, ['Entry']), h('th', { scope: 'col', class: 'r' }, ['Sent final'])])]),
        h('tbody', {}, stationRows),
      ]),
      ...(lostTools.length ? [h('div', { class: 'card-body' }, lostTools)] : []),
    ),
  );

  if (open) {
    // Set any value the scorers sent, with a reason. Fouls have their own card above.
    const staged = Object.keys(pending).length;
    const shown = editing || staged > 0 || (v.lostUnset ?? []).length > 0;
    /** @type {Node[]} */
    const body = [];
    if (!shown) {
      const b = h('button', { type: 'button', 'data-stays': 'set' }, ['Set a value']);
      b.addEventListener('click', () => {
        editing = true;
        lastShape = '';
        render();
      });
      body.push(h('div', { class: 'inline' }, [b, h('span', { class: 'tb-hint' }, ['Change a value the scorers sent. Each change needs a reason, kept in the log.'])]));
    } else {
      for (const [path, info] of Object.entries(/** @type {Record<string, any>} */ (v.paths))) {
        if (info.entry === 'headReferee') continue;
        const value = path in pending ? pending[path] : v.flat[path];
        const w = pathWords(path, { fields, periods, labels, fallback: info.label, team: info.team });
        const said = v.adjusted.includes(path) || path in pending ? Object.entries(sawValues([path], v.entries)[path] ?? {}).map(([id, x]) => `${stationName(id)} ${valueWord(x, info.kind, labels)}`) : [];
        const notes = [...said, path in pending ? 'Not saved' : ''].filter(Boolean).join(' \u00b7 ');
        body.push(h('div', { class: 'frow' }, [h('span', { class: 'fl' }, [whatLine(w), ...(notes ? [h('small', {}, [notes])] : [])]), control(path, info, value, (nv) => stage(path, nv, v.entries))]));
      }
      const reasonInput = h('input', { type: 'text', placeholder: 'Reason, kept in the log', 'aria-label': 'Reason for the change' });
      reasonInput.value = setReason;
      reasonInput.addEventListener('input', () => {
        setReason = reasonInput.value;
      });
      const saveBtn = h('button', { type: 'button', 'data-stays': 'save', class: 'primary' }, ['Save changes']);
      saveBtn.disabled = staged === 0;
      saveBtn.addEventListener('click', () => {
        const sent = post('/api/review/adjust', { matchKey: r.matchKey, values: pending, saw: stagedOver, reason: setReason });
        void act('Changes saved.', sent).then(async () => {
          if (!lineBad) setReason = '';
          // The panel now shows the newer value that refused this, so the next press saves over it.
          else if ((await sent).code === 'newerValue') stagedOver = sawValues(Object.keys(pending), last?.view?.entries ?? {});
        });
      });
      const close = h('button', { type: 'button', 'data-stays': staged ? 'undo changes' : 'close' }, [staged ? 'Undo changes' : 'Close']);
      close.addEventListener('click', () => {
        pending = {};
        editing = false;
        lastShape = '';
        render();
      });
      body.push(h('div', { class: 'reason' }, [reasonInput, close, saveBtn]));
    }
    below.push(card('Set a value', staged ? `${staged} not saved` : null, h('div', { class: 'card-body' }, body)));
  }

  if ((open || (again && !committed)) && !v.record.match.fun) {
    // Disqualify: asks which team, then asks again. It takes effect only through the commit sheet.
    /** @type {Node[]} */
    const dqBody = [];
    const locked = confirming !== null;
    if (!dqStep) {
      const b = h('button', { type: 'button' }, [DQ_WORDS.open]);
      b.disabled = locked;
      b.addEventListener('click', () => {
        dqStep = { step: 'pick' };
        render();
      });
      dqBody.push(h('div', { class: 'inline' }, [b, h('span', { class: 'tb-hint' }, [DQ_WORDS.hint])]));
    } else {
      const asked = dqStep.step === 'confirm' ? dqStep.team : null;
      // The teams keep their place, and the question comes as a sheet at the foot: no answer lies where a team was tapped.
      const teams = v.record.match.sides.flatMap((/** @type {any} */ s) =>
        s.teams
          .filter((/** @type {string} */ t) => !dq.has(t))
          .map((/** @type {string} */ t) => {
            const name = pub?.teams?.[t];
            const b = h('button', { type: 'button', class: 'fs-dq', 'data-side': s.id, 'aria-pressed': String(t === asked) }, [t, ...(name ? [h('small', {}, [name])] : [])]);
            b.addEventListener('click', () => {
              dqStep = { step: 'confirm', team: t };
              render();
            });
            return b;
          }),
      );
      const back = h('button', { type: 'button' }, [DQ_WORDS.back]);
      back.addEventListener('click', () => {
        dqStep = null;
        render();
      });
      dqBody.push(h('p', { class: 'ask' }, [DQ_WORDS.pick]), h('div', { class: 'inline' }, [...teams, back]));
    }
    for (const t of dq) {
      const undo = h('button', { type: 'button' }, [DQ_WORDS.undo]);
      undo.disabled = locked || t in marking;
      undo.addEventListener('click', () => {
        void mark(r.matchKey, t, false);
      });
      dqBody.push(h('div', { class: 'frow' }, [h('span', { class: 'fl dq-on' }, [dqLabel(t, true)]), undo]));
    }
    app.append(card('Disqualify', null, h('div', { class: 'card-body' }, dqBody)));
  }

  // Another match waits: a button to it, and never a move. It goes under what is tapped, so nothing shifts.
  for (const c of candidates.filter((x) => x.matchKey !== r.matchKey && inReview(x))) {
    const title = c.title || 'Another match';
    const b = h('button', { type: 'button' }, [`Open ${title}`]);
    b.addEventListener('click', () => {
      chosen = null;
      held = c.matchKey;
      lastShape = '';
      void refresh();
    });
    app.append(band({ tone: 'info', icon: 'clock', what: fill(PANEL_SAYS['review.otherWaiting'].what, { match: title }), todo: '' }, [h('div', { class: 'band-act' }, [b])]));
  }

  // Values no tablet sent and nobody set. A zero sent on purpose is not here.
  const untouched = open ? (v.entered ?? []).filter((/** @type {any} */ x) => x.untouched.length > 0) : [];
  if (untouched.length > 0) {
    /** @type {Node[]} */
    const list = [h('p', { class: 'ask' }, [`${PANEL_SAYS['review.untouched'].what} ${PANEL_SAYS['review.untouched'].todo}`])];
    for (const x of untouched) {
      list.push(
        h('p', { class: 'open-head' }, [`${stationName(x.stationId)}, ${enteredWords(x)}`]),
        h('ul', { class: 'open-list' }, x.untouched.map((/** @type {string} */ p) => h('li', {}, [whatLine(pathWords(p, { fields, periods, labels, fallback: v.paths[p]?.label, team: v.paths[p]?.team }))]))),
      );
    }
    app.append(card('Not entered', null, h('div', { class: 'card-body' }, list)));
  }
  app.append(...below);

  // The action bar: send back, and commit with the words for what is in the way.
  const action = commitAction({
    unsettled: unsettled.length,
    missing,
    notFinal: v.practice ? [] : notFinal,
    lostUnset: (v.lostUnset ?? []).length,
    blockers: v.blockers.length,
    pending: Object.keys(pending).length + Object.keys(inflight).length + Object.keys(marking).length,
  });
  const dqTeam = (open || again) && dqStep?.step === 'confirm' ? dqStep.team : null;
  actions.classList.toggle('fs-hidden', !(open || again) || confirming !== null || returning !== null || dqTeam !== null);
  hint.textContent = '';
  backBtn.disabled = !open;
  commitBtn.textContent = action.label;
  commitBtn.disabled = !(open || again) || !action.ready || confirming !== null;
  current = open || again ? { matchKey: r.matchKey, totals: v.totals, dq: [...dq] } : null;
  if (confirming) {
    // The core says where a disqualified team's alliance loses, and which sides a no-show already costs the match.
    // A score already saved keeps its disqualified teams: committing again only finishes the rest.
    const out = committed ? committed.sides.flatMap((/** @type {any} */ s) => s.disqualified ?? []) : confirming.dq;
    const losing = v.dqLoses ? v.record.match.sides.filter((/** @type {any} */ s) => v.dqLoses.sides.includes(s.id) || s.teams.some((/** @type {string} */ t) => out.includes(t))).map((/** @type {any} */ s) => s.id) : [];
    app.append(...commitSheet(r.matchKey, matchTitle(v.record.match), totals, out, losing, noShows, v.tiebreak ?? null, committed || refereeCount === 0 ? [] : [h('p', {}, [refereeSays]), h('div', { class: 'set-list' }, refereeRows())]));
  } else if (returning) app.append(...returnSheet(r.matchKey, matchTitle(v.record.match)));
  else if (dqTeam) app.append(...dqSheet(r.matchKey, dqTeam));
}

/** Asks again before a team is disqualified, as a sheet like the commit one. @param {string} matchKey @param {string} team */
function dqSheet(matchKey, team) {
  const yes = h('button', { type: 'button', 'data-stays': `dq ${team}`, class: 'primary big' }, [DQ_WORDS.yes(team)]);
  yes.addEventListener('click', () => {
    dqStep = null;
    void mark(matchKey, team, true);
  });
  const cancel = () => {
    dqStep = { step: 'pick' };
    render();
  };
  const back = h('button', { type: 'button', 'data-stays': 'dq back', class: 'big' }, [DQ_WORDS.back]);
  back.addEventListener('click', cancel);
  const scrim = h('div', { class: 'scrim', 'aria-hidden': 'true' });
  scrim.addEventListener('click', cancel);
  const name = tabletState()?.teams?.[team];
  return [
    scrim,
    h('div', { class: 'fs-confirm', role: 'group', 'aria-labelledby': 'dq-title' }, [
      h('h2', { id: 'dq-title' }, [DQ_WORDS.ask(team)]),
      ...(name ? [h('p', { class: 'sum' }, [name])] : []),
      h('p', {}, [DQ_WORDS.sure]),
      h('div', { class: 'fs-confirm-actions' }, [yes, back]),
    ]),
  ];
}

// The first tap opens the send-back sheet, which asks what the scorers should check.
backBtn.addEventListener('click', () => {
  if (!current) return;
  returning = { matchKey: current.matchKey };
  confirming = null;
  line = '';
  lastShape = '';
  render();
  document.getElementById('return-reason')?.focus();
});

/**
 * The send-back sheet: like the commit sheet, under the bar and the emergency
 * band, a group and not a dialog. The reason goes to every scorer tablet.
 * @param {string} matchKey
 * @param {string} title
 */
function returnSheet(matchKey, title) {
  const words = returnWords(title);
  const input = h('input', { id: 'return-reason', type: 'text', maxlength: '200', placeholder: words.placeholder });
  input.value = backReason;
  input.addEventListener('input', () => {
    backReason = input.value;
  });
  const yes = h('button', { type: 'button', 'data-stays': 'return', class: 'primary big' }, [words.yes]);
  yes.addEventListener('click', () => {
    const reason = backReason.trim();
    returning = null;
    // A refused send back keeps the reason for the next try.
    void act(words.done, post('/api/review/return', { matchKey, reason }).then((r) => {
      if (r.ok) backReason = '';
      return r;
    }));
  });
  const cancel = () => {
    returning = null;
    lastShape = '';
    render();
  };
  const back = h('button', { type: 'button', 'data-stays': 'return back', class: 'big' }, [words.back]);
  back.addEventListener('click', cancel);
  const scrim = h('div', { class: 'scrim', 'aria-hidden': 'true' });
  scrim.addEventListener('click', cancel);
  return [
    scrim,
    h('div', { class: 'fs-confirm', role: 'group', 'aria-labelledby': 'return-title' }, [
      h('h2', { id: 'return-title' }, [words.title]),
      h('label', { class: 'reason', for: 'return-reason' }, [h('span', { class: 'label' }, [words.label]), input]),
      h('p', { class: 'fs-muted' }, [words.note]),
      h('div', { class: 'fs-confirm-actions' }, [back, yes]),
    ]),
  ];
}
// The first tap opens the sheet; only the sheet commits.
commitBtn.addEventListener('click', () => {
  if (!current) return;
  confirming = { matchKey: current.matchKey, totals: JSON.stringify(current.totals), dq: current.dq };
  dqStep = null;
  line = '';
  render();
  // The tapped button is now hidden: focus moves to the sheet so its buttons are announced. Only on this first open.
  document.getElementById('commit-title')?.focus();
});

/**
 * The commit sheet: it rises from the bottom over a scrim, under the bar and
 * the emergency band, so an emergency always shows above it. Not a modal
 * dialog: Go back or a tap on the scrim closes it.
 * @param {string} matchKey
 * @param {string} title
 * @param {Record<string, number>} totals
 * @param {string[]} dqList
 * @param {string[]} losing
 * @param {Array<{ team: string, counts: string }>} noShows
 * @param {{ winner: string, criterion: string } | null} tiebreak
 * @param {Node[]} refereeSet the values the head referee set, each with its Drop button
 */
function commitSheet(matchKey, title, totals, dqList, losing, noShows, tiebreak, refereeSet) {
  const words = commitSummary(title, totals, sideWord, dqList, losing, noShows, tiebreak, Boolean(last?.view?.practice));
  const heading = h('h2', { id: 'commit-title', tabindex: '-1' }, [words.title]);
  const yes = h('button', { type: 'button', 'data-stays': 'commit', class: 'primary big' }, [words.yes]);
  yes.addEventListener('click', () => {
    const list = confirming?.dq ?? dqList;
    const shown = confirming ? JSON.parse(confirming.totals) : totals;
    confirming = null;
    void act(last?.view?.practice ? COMMITTED_PRACTICE : COMMITTED, post('/api/review/commit', { matchKey, screen: 'headReferee', dq: list, totals: shown }));
  });
  const cancel = () => {
    confirming = null;
    lastShape = '';
    render();
  };
  const back = h('button', { type: 'button', 'data-stays': 'commit back', class: 'big' }, [words.back]);
  back.addEventListener('click', cancel);
  const scrim = h('div', { class: 'scrim', 'aria-hidden': 'true' });
  scrim.addEventListener('click', cancel);
  // Over a scrim, but a group, not a dialog.
  return [
    scrim,
    h('div', { class: 'fs-confirm', role: 'group', 'aria-labelledby': 'commit-title' }, [
      heading,
      h('p', { class: 'sum' }, [words.scores]),
      ...refereeSet,
      ...words.noShows.map((x) => h('p', { class: 'dq-on' }, [x])),
      h('p', { class: dqList.length ? 'dq-on' : 'fs-muted' }, [words.dq, ' ', words.note]),
      // The answer is not where Commit score was.
      h('div', { class: 'fs-confirm-actions' }, [yes, back]),
    ]),
  ];
}

// The panel works without the season; labels fall back to the core's words.
const takeSeason = followSeason((s) => {
  season = s;
  lastShape = '';
  render();
});

void refresh();
setInterval(() => void refresh(), 1000);
