// @ts-check
/**
 * The scorer tablet's layout as data: this station's fields grouped into one
 * card per period (in the pack's order), each row with its side label, its
 * points hint, and its choices in words; the points each card adds up to;
 * whether a card's period has started; and which of the tablet's states a
 * match is in (entering, check and send final, sent, committed). No DOM;
 * tests run it in Node.
 */

import { clockView, startMs } from '../shared/clock.js';
import { sideLabel, stationLabel } from '../shared/model.js';
import { SCORER_WORDS, fieldStripLabel, finalScoreStep, pointsHint, sideStripLabel } from './words.js';

/**
 * @typedef {{ label: string, kind: string, min: number | null, max: number | null, choices: string[] | null, side: string | null, entry?: string }} PathInfo
 *   One path from /api/score/context.
 * @typedef {{ id: string, label: string, scope: string, kind: string, period: string, entry: string, points?: number, credit?: { to: string, ownerField?: string }, instances?: number, min?: number, max?: number, choices?: string[] }} SeasonField
 *   One scoring field from /api/public-season. An `owner` credit names the choice field that says whose it is.
 * @typedef {{ kind: 'robot' | 'side' | 'field', side: string | null, station: string | null, fieldId: string, instance: number | null }} PathParts
 * @typedef {{ big: string, small: string }} SideTag
 * @typedef {{
 *   path: string, fieldId: string, label: string, kind: string, min: number | null, max: number | null,
 *   choices: Array<{ value: string, label: string }>, points: number, credit: string, hint: string, tag: SideTag | null,
 *   ownerPath: string | null,
 * }} Row
 *   `ownerPath`: for an owner-credited field, the path of the choice that names the owner at the same instance.
 * @typedef {{ id: string, label: string, rows: Row[] }} Card
 * @typedef {'closed' | 'live' | 'check' | 'sent' | 'review' | 'committed'} Phase
 */

/**
 * A path's parts: `r.<side>.<station>.<field>`, `s.<side>.<field>`, or `f.<field>.<instance>`.
 * @param {string} path
 * @returns {PathParts | null}
 */
export function parsePath(path) {
  const p = path.split('.');
  if (p[0] === 'r' && p.length >= 4) return { kind: 'robot', side: p[1] ?? null, station: p[2] ?? null, fieldId: p.slice(3).join('.'), instance: null };
  if (p[0] === 's' && p.length >= 3) return { kind: 'side', side: p[1] ?? null, station: null, fieldId: p.slice(2).join('.'), instance: null };
  if (p[0] === 'f' && p.length >= 3) {
    const n = Number(p[p.length - 1]);
    return { kind: 'field', side: null, station: null, fieldId: p.slice(1, -1).join('.'), instance: Number.isInteger(n) ? n : null };
  }
  return null;
}

/**
 * The paths a scorer station would enter, laid out from the season alone, for
 * `?preview=1`: robot rows for each of `stations` on `side`, that side's own
 * rows, and the shared field's rows for the field station. With no side, every
 * side's rows and the field's. The head referee's fields are never here.
 * @param {SeasonField[]} fields
 * @param {{ side: string | null, stations: string[] }} o
 * @returns {Record<string, PathInfo>}
 */
export function previewPaths(fields, o) {
  const sideOf = (/** @type {string} */ st) => /^(.*?)\d*$/.exec(st)?.[1] ?? st;
  const all = !o.side;
  const field = all || o.side === 'field';
  const stations = all ? o.stations : o.stations.filter((st) => sideOf(st) === o.side);
  const sides = all ? [...new Set(o.stations.map(sideOf))] : field ? [] : [/** @type {string} */ (o.side)];
  /** @type {Record<string, PathInfo>} */
  const out = {};
  for (const f of fields) {
    if (f.entry === 'headReferee') continue;
    /** @param {string | null} side @returns {PathInfo} */
    const info = (side) => ({ label: f.label, kind: f.kind, min: f.min ?? (f.kind === 'count' ? 0 : null), max: f.max ?? null, choices: f.choices ?? null, side, entry: f.entry });
    if (f.scope === 'robot') for (const st of stations) out[`r.${sideOf(st)}.${st}.${f.id}`] = info(sideOf(st));
    else if (f.scope === 'side') for (const side of sides) out[`s.${side}.${f.id}`] = info(side);
    else if (field) for (let i = 0; i < (f.instances ?? 1); i += 1) out[`f.${f.id}.${i}`] = info(null);
  }
  return out;
}

/**
 * A choice field's options in words, None first. Side ids read as the
 * program's side words; `none` reads None. Never an added option.
 * @param {string[] | null} choices
 * @param {import('../shared/model.js').SideLabel[]} labels
 */
export function choiceOptions(choices, labels = []) {
  const list = choices ?? [];
  const ordered = [...list.filter((c) => c === 'none'), ...list.filter((c) => c !== 'none')];
  return ordered.map((c) => ({ value: c, label: c === 'none' ? SCORER_WORDS.none : sideLabel(c, labels) }));
}

/**
 * The side label for a robot's row: the team number big, and "Red 1 · Demo Team 1" under it.
 * @param {PathParts} parts
 * @param {{ sides: Array<{ id: string, teams: string[] }>, stations: string[], labels: import('../shared/model.js').SideLabel[], teams: Record<string, string> }} o
 * @returns {SideTag | null}
 */
export function sideTag(parts, o) {
  if (parts.kind !== 'robot' || !parts.station || !parts.side) return null;
  const where = stationLabel(parts.station, o.labels);
  const index = o.stations.filter((s) => s.startsWith(parts.side ?? '')).indexOf(parts.station);
  const team = o.sides.find((s) => s.id === parts.side)?.teams[index] ?? '';
  if (!team) return { big: where, small: '' };
  return { big: team, small: [where, o.teams[team] ?? ''].filter(Boolean).join(' \u00b7 ') };
}

/**
 * This station's fields as cards, one per period in the pack's order, then
 * the fields that count in any period. Without a season every field sits on
 * one card.
 * @param {Record<string, PathInfo>} paths
 * @param {{ fields: SeasonField[], periods: Array<{ id: string, label: string, scoreLabel?: string, startSec: number }>, sides: Array<{ id: string, teams: string[] }>, stations: string[], labels?: import('../shared/model.js').SideLabel[], teams?: Record<string, string> }} o
 * @returns {Card[]}
 */
export function scorerCards(paths, o) {
  const labels = o.labels ?? [];
  const teams = o.teams ?? {};
  /** @type {Map<string, Row[]>} */
  const byPeriod = new Map();
  for (const [path, info] of Object.entries(paths)) {
    const parts = parsePath(path);
    const field = parts ? o.fields.find((f) => f.id === parts.fieldId) : undefined;
    const instances = field?.instances ?? 1;
    const base = field?.label ?? info.label;
    const label = parts?.kind === 'field' && instances > 1 && parts.instance !== null ? `${base} ${parts.instance + 1}` : base;
    const points = typeof field?.points === 'number' ? field.points : 0;
    /** @type {Row} */
    const row = {
      path,
      fieldId: parts?.fieldId ?? path,
      label,
      kind: info.kind,
      min: info.min,
      max: info.max,
      choices: info.kind === 'choice' ? choiceOptions(info.choices, labels) : [],
      points,
      credit: field?.credit?.to ?? 'self',
      hint: pointsHint(info.kind, points),
      tag: parts ? sideTag(parts, { sides: o.sides, stations: o.stations, labels, teams }) : null,
      ownerPath: field?.credit?.to === 'owner' && field.credit.ownerField && parts?.kind === 'field' && parts.instance !== null ? `f.${field.credit.ownerField}.${parts.instance}` : null,
    };
    const period = field ? field.period : o.fields.length === 0 ? '' : 'any';
    const list = byPeriod.get(period) ?? [];
    list.push(row);
    byPeriod.set(period, list);
  }
  const periods = [...o.periods].sort((a, b) => a.startSec - b.startSec);
  /** @type {Card[]} */
  const out = [];
  for (const p of periods) {
    const rows = byPeriod.get(p.id);
    if (rows) out.push({ id: p.id, label: p.scoreLabel ?? p.label, rows });
    byPeriod.delete(p.id);
  }
  // Periods the pack does not list, then any period, then a season-less list.
  for (const [id, rows] of byPeriod) {
    if (id === 'any' || id === '') continue;
    out.push({ id, label: id.toUpperCase(), rows });
  }
  const any = byPeriod.get('any');
  if (any) out.push({ id: 'any', label: SCORER_WORDS.wholeMatch, rows: any });
  const none = byPeriod.get('');
  if (none) out.push({ id: '', label: SCORER_WORDS.scoring, rows: none });
  return out;
}

/**
 * The points a row's value adds to this tablet's entry. A count is its
 * points per unit, Yes its points, and a choice its points when it names a
 * side. A row credited to an owner adds nothing while its owner is None or
 * not entered. Fouls (credited to the other side) are never on a scorer tablet.
 * @param {Row} row
 * @param {unknown} value
 * @param {Record<string, unknown>} [values] the whole entry, for the owner a row is credited to
 */
export function rowPoints(row, value, values = {}) {
  if (!row.points || row.credit === 'opponent') return 0;
  if (row.credit === 'owner') {
    const owner = row.ownerPath ? values[row.ownerPath] : undefined;
    if (typeof owner !== 'string' || owner === '' || owner === 'none') return 0;
  }
  let units = 0;
  if (row.kind === 'boolean') units = value === true ? 1 : 0;
  else if (row.kind === 'count') units = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  else if (row.kind === 'choice') units = typeof value === 'string' && value !== '' && value !== 'none' ? 1 : 0;
  return units * row.points;
}

/** A card's subtotal. @param {Card} card @param {Record<string, unknown>} values */
export function cardTotal(card, values) {
  return card.rows.reduce((sum, r) => sum + rowPoints(r, values[r.path], values), 0);
}

/** This tablet's entry in points: every card added up. @param {Card[]} cards @param {Record<string, unknown>} values */
export function entryTotal(cards, values) {
  return cards.reduce((sum, c) => sum + cardTotal(c, values), 0);
}

/**
 * A value in words for the read-only rows: Yes or No, the count, or the choice's word.
 * @param {Row} row
 * @param {unknown} value
 */
export function valueText(row, value) {
  if (row.kind === 'boolean') return value === true ? SCORER_WORDS.yes : SCORER_WORDS.no;
  if (row.kind === 'count') return String(typeof value === 'number' ? value : (row.min ?? 0));
  const v = typeof value === 'string' && value !== '' ? value : 'none';
  return row.choices.find((c) => c.value === v)?.label ?? (v === 'none' ? SCORER_WORDS.none : v);
}

/** A person entered this value, a zero or No included. @param {unknown} value */
export function isEntered(value) {
  return value !== undefined && value !== null && value !== '';
}

/** The rows nobody entered a value for, in the order on the page. @param {Card[]} cards @param {Record<string, unknown>} values */
export function missingRows(cards, values) {
  return cards.flatMap((c) => c.rows.filter((r) => !isEntered(values[r.path])));
}

/**
 * The entry once the scorer confirms what nobody entered: each such row takes
 * the value it shows, the same value a tap would give. A choice without a None
 * has no such value and stays not entered.
 * @param {Card[]} cards
 * @param {Record<string, unknown>} values
 * @returns {Record<string, unknown>}
 */
export function confirmShown(cards, values) {
  const out = { ...values };
  for (const r of missingRows(cards, values)) {
    const v = shownValue(r, undefined);
    if (isEntered(v)) out[r.path] = v;
  }
  return out;
}

/** The value a control shows when nothing is entered: No, the minimum, or None. @param {Row} row @param {unknown} value */
export function shownValue(row, value) {
  if (isEntered(value)) return value;
  if (row.kind === 'boolean') return false;
  if (row.kind === 'count') return row.min ?? 0;
  return row.choices.some((c) => c.value === 'none') ? 'none' : '';
}

/** A record started at the epoch, for reading the clock at a second into the match. */
const EPOCH = { state: 'running', startedAt: new Date(0).toISOString(), period: null };

/**
 * The clock's words at a second into the match, as the field timer shows them.
 * @param {import('../shared/clock.js').Timing} timing
 * @param {number} sec
 */
export function clockAt(timing, sec) {
  return clockView(timing, EPOCH, sec * 1000).text;
}

/** The clock's words when the match ends: "0:00" on a countdown. @param {import('../shared/clock.js').Timing | null | undefined} timing */
export function endClockText(timing) {
  if (!timing || timing.periods.length === 0) return '0:00';
  return clockView(timing, { state: 'scoring', startedAt: EPOCH.startedAt, period: null }, 0).text;
}

/**
 * A card's period has not started yet: it shows dimmed with the time it opens, and its controls stay off.
 * Only while the match runs; once it is over every card is open for the check.
 * @param {Card} card
 * @param {import('../shared/clock.js').Timing | null | undefined} timing
 * @param {{ state: string, startedAt: string | null } | null | undefined} record
 * @param {number} nowMs
 * @returns {{ off: boolean, opensAt: string }}
 */
export function cardGate(card, timing, record, nowMs) {
  if (!timing || !record || record.state !== 'running' || !record.startedAt) return { off: false, opensAt: '' };
  const period = timing.periods.find((p) => p.id === card.id);
  const started = startMs(record.startedAt);
  if (!period || !Number.isFinite(started)) return { off: false, opensAt: '' };
  const t = (nowMs - started) / 1000;
  return t >= period.startSec ? { off: false, opensAt: '' } : { off: true, opensAt: clockAt(timing, period.startSec) };
}

/**
 * Which state the tablet shows for a match.
 * - closed: loaded, entry waits for the start.
 * - live: the match runs; values save and send as they change.
 * - check: the match is over; check every value, then Send final.
 * - sent: final sent (or saved and sending); locked while the head referee reviews.
 * - review: under review and this tablet never sent final; entries are closed.
 * - committed: the score is committed.
 * @param {{ state: string, final: boolean, finalQueued: boolean, sentBack: boolean }} o
 * @returns {Phase}
 */
export function scorerPhase(o) {
  if (o.state === 'running') return 'live';
  if (o.state === 'committed' || o.state === 'posted') return 'committed';
  if (o.state === 'scoring') return o.finalQueued || (o.final && !o.sentBack) ? 'sent' : 'check';
  if (o.state === 'underReview') return o.finalQueued || o.final ? 'sent' : 'review';
  return 'closed';
}

/**
 * Whether a match in scoring was sent back to this tablet. The core says so
 * (`m.sentBack`), so a tablet that was offline through the review knows too;
 * this tablet also knows when it saw the review itself. The core takes the
 * final flag off every entry when it sends a match back, so a final entry
 * from the desk while it still says sent back is this station's answer.
 * @param {{ state: string, coreSentBack: boolean, final: boolean, seenHere: boolean }} o
 */
export function sentBackNow(o) {
  if (o.state !== 'scoring') return false;
  return (o.coreSentBack && !o.final) || o.seenHere;
}

/**
 * A final queued before this tablet first saw the match sent back answers the
 * earlier check, not the head referee's reason. It goes back to an ordinary
 * entry with the same values and a new sequence number, so the scorer checks
 * and sends final again. Anything else in the queue stays as it is.
 * @param {Array<import('./drafts.js').Queued>} queue
 * @param {{ matchKey: string, stationId: string, seenAt: string }} o seenAt: when this tablet first saw the send-back, as an ISO time
 * @param {() => number} nextSeq
 * @returns {{ queue: Array<import('./drafts.js').Queued>, changed: boolean }}
 */
export function unfinalStale(queue, o, nextSeq) {
  let changed = false;
  const out = queue.map((q) => {
    if (q.matchKey !== o.matchKey || q.stationId !== o.stationId || q.final !== true || !(q.enteredAt < o.seenAt)) return q;
    changed = true;
    const { final: _final, ...rest } = q;
    return { ...rest, seq: nextSeq() };
  });
  return { queue: changed ? out : queue, changed };
}

/**
 * The three steps after Send final: sent, reviewing, final score.
 * @param {Phase} phase
 * @param {string} [score] once committed, this side's score in words ("Red 87")
 * @returns {Array<{ label: string, state: 'done' | 'now' | 'next' }>}
 */
export function sentSteps(phase, score = '') {
  const now = phase === 'committed' ? 3 : 1;
  const [a = '', b = '', c = ''] = SCORER_WORDS.steps;
  return [a, b, phase === 'committed' ? finalScoreStep(score) : c].map((label, i) => ({ label, state: i < now ? 'done' : i === now ? 'now' : 'next' }));
}

/**
 * The score a committed match shows on the last step: this side's ("Red 87"), or every side's for the field station.
 * @param {{ sides: Array<{ id: string, score: number }> } | null | undefined} result
 * @param {string | null} side
 * @param {import('../shared/model.js').SideLabel[]} [labels]
 */
export function committedScore(result, side, labels = []) {
  if (!result) return '';
  const mine = result.sides.filter((s) => !side || side === 'field' || s.id === side);
  return mine.map((s) => `${sideLabel(s.id, labels)} ${s.score}`).join(' \u00b7 ');
}

/**
 * The side strip's words: whose side this tablet scores, its teams, and their names.
 * @param {{ side: string | null, sides: Array<{ id: string, teams: string[] }>, labels?: import('../shared/model.js').SideLabel[], teams?: Record<string, string>, title: string }} o
 * @returns {{ label: string, big: string, small: string }}
 */
export function stripWho(o) {
  const labels = o.labels ?? [];
  const names = o.teams ?? {};
  const mine = o.sides.find((s) => s.id === o.side);
  if (!o.side || o.side === 'field' || !mine) {
    return { label: o.side ? fieldStripLabel(sideLabel(o.side, labels)) : '', big: o.title, small: o.sides.map((s) => `${sideLabel(s.id, labels)} ${s.teams.join(' \u00b7 ')}`.trim()).join('  |  ') };
  }
  const label = sideStripLabel(sideLabel(mine.id, labels));
  const teams = mine.teams.filter(Boolean);
  if (teams.length === 0) return { label, big: o.title, small: '' };
  return { label, big: teams.join(' \u00b7 '), small: teams.map((t) => names[t] ?? '').filter(Boolean).join(' \u00b7 ') };
}

/**
 * The most robots of a side that may have this yes, when that many have one and this robot does not. Else null.
 * @param {Record<string, number> | undefined} limits by scoring field @param {Record<string, unknown>} values @param {string} path
 */
export function robotsFull(limits, values, path) {
  const [scope, side, , box] = path.split('.');
  const most = scope === 'r' && box ? limits?.[box] : undefined;
  if (most === undefined || values[path] === true) return null;
  return Object.entries(values).filter(([p, v]) => v === true && p.startsWith(`r.${side}.`) && p.endsWith(`.${box}`)).length >= most ? most : null;
}
