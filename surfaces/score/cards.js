// @ts-check
/**
 * The scorer tablet's layout as data: this station's fields grouped into one
 * card per period (in the pack's order), each row with its side label, its
 * points hint, and its choices in words; the points each card adds up to;
 * whether a card's period has started; and which of the tablet's states a
 * match is in (entering, check and send final, sent, committed). No DOM;
 * tests run it in Node.
 */

import { clockView } from '../shared/clock.js';
import { sideLabel, stationLabel } from '../shared/model.js';
import { SCORER_WORDS, fieldStripLabel, finalScoreStep, pointsHint, sideStripLabel } from './words.js';

/**
 * @typedef {{ label: string, kind: string, min: number | null, max: number | null, choices: string[] | null, side: string | null, entry?: string }} PathInfo
 *   One path from /api/score/context.
 * @typedef {{ id: string, label: string, scope: string, kind: string, period: string, entry: string, points?: number, credit?: { to: string }, instances?: number }} SeasonField
 *   One scoring field from /api/public-season.
 * @typedef {{ kind: 'robot' | 'side' | 'field', side: string | null, station: string | null, fieldId: string, instance: number | null }} PathParts
 * @typedef {{ big: string, small: string }} SideTag
 * @typedef {{
 *   path: string, fieldId: string, label: string, kind: string, min: number | null, max: number | null,
 *   choices: Array<{ value: string, label: string }>, points: number, credit: string, hint: string, tag: SideTag | null,
 * }} Row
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
 * @param {{ fields: SeasonField[], periods: Array<{ id: string, label: string, startSec: number }>, sides: Array<{ id: string, teams: string[] }>, stations: string[], labels?: import('../shared/model.js').SideLabel[], teams?: Record<string, string> }} o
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
    if (rows) out.push({ id: p.id, label: p.label, rows });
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
 * side. Fouls (credited to the other side) are never on a scorer tablet.
 * @param {Row} row
 * @param {unknown} value
 */
export function rowPoints(row, value) {
  if (!row.points || row.credit === 'opponent') return 0;
  let units = 0;
  if (row.kind === 'boolean') units = value === true ? 1 : 0;
  else if (row.kind === 'count') units = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  else if (row.kind === 'choice') units = typeof value === 'string' && value !== '' && value !== 'none' ? 1 : 0;
  return units * row.points;
}

/** A card's subtotal. @param {Card} card @param {Record<string, unknown>} values */
export function cardTotal(card, values) {
  return card.rows.reduce((sum, r) => sum + rowPoints(r, values[r.path]), 0);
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

/** The value a control shows when nothing is entered: No, the minimum, or None. @param {Row} row @param {unknown} value */
export function shownValue(row, value) {
  if (value !== undefined && value !== null && value !== '') return value;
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
  const started = Date.parse(record.startedAt);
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
 * - committed: the head referee committed the score.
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
 * The three steps after Send final: sent, reviewing, final score.
 * @param {Phase} phase
 * @param {string} [score] once committed, this side's score in words ("Red 87")
 * @returns {Array<{ label: string, state: 'done' | 'now' | 'next' }>}
 */
export function sentSteps(phase, score = '') {
  const now = phase === 'committed' ? 2 : 1;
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
