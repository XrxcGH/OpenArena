// @ts-check
/**
 * What the field timer shows, as plain data: the match, the clock with its
 * period, the period bar, and, when the timer is bound to a station, that
 * station and its team. Pure, so tests run it in Node; timer.js only draws it.
 *
 * With the link down during a match the clock is dashes: this screen cannot
 * know whether the match still runs, so it never shows a time that may be wrong.
 */

import { barView, boardTitle, codeOf, fieldTag, isAgain, kindOf, plateOf, roundOf } from '../shared/board-view.js';
import { clockView, startMs } from '../shared/clock.js';
import { goalAt } from '../shared/goal-shifts.js';
import { laterDay } from '../shared/event-time.js';
import { publicTimes } from '../shared/next-rows.js';
import { LATE } from '../shared/says.js';
import { allPlayed, isFun, isPractice, matchOnField, nextForStation, stationLabel, teamName, timerPlate } from '../shared/model.js';

/**
 * @typedef {import('../shared/model.js').PublicState} PublicState
 * @typedef {import('../shared/model.js').MatchRecord} MatchRecord
 * @typedef {import('../shared/model.js').SideLabel} SideLabel
 * @typedef {import('../shared/clock.js').Timing} Timing
 * @typedef {{ side: string, label: string, position: string, team: string, name: string, noShow?: true }} StationView
 * @typedef {{ on: boolean, known: boolean, word: string, warn: boolean, next: string, sec: string }} GoalBar The station's own goal: ACTIVE, INACTIVE, or not known yet, and what comes next with its seconds.
 * @typedef {{
 *   state: ReturnType<typeof timerPlate>['state'],
 *   record: MatchRecord | null,
 *   title: string,
 *   round: string,
 *   tag: string,
 *   field: string,
 *   starts: { word: string, time: string } | null,
 *   station: StationView | null,
 *   plate: import('../shared/board-view.js').PlateView,
 *   bar: import('../shared/board-view.js').BarPart[],
 *   goal: GoalBar | null,
 * }} TimerView
 */

/**
 * The station: "RED 2", the team at that position in this match (or, while
 * waiting, in the next match there), its name, and whether the desk marked
 * it a no-show.
 * @param {PublicState} state
 * @param {string} station Such as red2.
 * @param {MatchRecord | null} record
 * @param {{ team: string, record: MatchRecord } | null} next
 * @param {SideLabel[]} labels
 * @returns {StationView | null}
 */
export function stationView(state, station, record, next, labels) {
  const m = /^(.*?)(\d+)$/.exec(station);
  if (!m) return null;
  const side = m[1] ?? '';
  const team = record ? record.match.sides.find((s) => s.id === side)?.teams[Number(m[2]) - 1] ?? '' : next?.team ?? '';
  const noShow = Boolean(team) && (record ?? next?.record)?.match.sides.some((s) => s.id === side && s.noShows?.some((n) => n.team === team));
  return { side, label: stationLabel(station, labels).toUpperCase(), position: m[2] ?? '', team, name: team ? teamName(state, team) : '', ...(noShow ? { noShow: true } : {}) };
}

/** The last seconds of a shift warn that the goal closes or opens. */
const GOAL_WARN_SEC = 3;

/**
 * What a station says about its alliance's goal in a season where the goals
 * take turns. While nobody knows it says so: a guess would send fuel the wrong way.
 * @param {(Timing & { goalShifts?: import('../shared/goal-shifts.js').GoalRule | null }) | null} pack
 * @param {MatchRecord} record
 * @param {string} side
 * @param {number} nowMs
 * @returns {GoalBar | null}
 */
export function goalBar(pack, record, side, nowMs) {
  if (!pack?.goalShifts || record.state !== 'running' || !record.startedAt) return null;
  const elapsed = (nowMs - startMs(record.startedAt)) / 1000;
  const goal = goalAt(pack.goalShifts, pack.periods, elapsed, side, record.goalFirst?.side);
  const period = pack.periods.find((p) => elapsed >= p.startSec && elapsed < p.endSec);
  if (!period) return null;
  if (!goal) return { on: false, known: false, word: `${pack.goalShifts.goal.toUpperCase()} NOT KNOWN YET`, warn: false, next: '', sec: '' };
  const left = Math.max(0, Math.ceil(period.endSec - elapsed));
  const turns = goal.then !== null && goal.then !== goal.on;
  const soon = turns && left <= GOAL_WARN_SEC;
  const sec = `:${String(left).padStart(2, '0')}`;
  const plain = { on: goal.on, known: true, word: goal.on ? 'ACTIVE' : 'INACTIVE', warn: false, next: '', sec: '' };
  // The whole period before the shifts says that this goal closes first.
  if (goal.on && turns && !pack.goalShifts.periods.includes(period.id)) return { ...plain, next: 'OFF IN', sec };
  return soon ? { ...plain, word: goal.on ? 'CLOSING' : 'OPENS', warn: true, sec } : plain;
}

/**
 * @param {PublicState} state
 * @param {{ pack: Timing | null, profile: { sides: SideLabel[] } | null }} season
 * @param {number} nowMs
 * @param {{ fieldId?: string | null, station?: string | null, stoppedAt?: Record<string, number>, lostForMs?: number, clockText?: (ms: number) => string }} [opts]
 * @returns {TimerView}
 */
export function timerView(state, season, nowMs, opts = {}) {
  const labels = season.profile?.sides ?? [];
  const fieldId = opts.fieldId ?? null;
  const station = opts.station ?? null;
  const record = matchOnField(state, fieldId);
  const stoppedAt = record ? opts.stoppedAt?.[record.match.matchKey] : undefined;
  const now = timerPlate(record, record ? clockView(season.pack, record, nowMs, stoppedAt) : null, opts.lostForMs ?? 0).state;
  const lost = now === 'lost';

  const times = publicTimes(state, nowMs, fieldId);
  /** When a match starts: the given time, or from five minutes late on about when. @param {MatchRecord} r */
  const starts = (r) => {
    const u = times.find((x) => x.record.match.matchKey === r.match.matchKey);
    if (!u || u.shown === null) return null;
    return { word: u.about ? 'ABOUT' : u.label === LATE ? 'SCHEDULED' : 'STARTS', time: [laterDay(u.shown, nowMs).split(',')[0], opts.clockText?.(u.shown) ?? ''].filter(Boolean).join(' ').toUpperCase() };
  };
  if (!record) {
    const due = station ? nextForStation(state, nowMs, station, fieldId, labels) : null;
    const up = due ?? times[0] ?? null;
    const none = allPlayed(state) ? 'ALL MATCHES PLAYED' : 'NO MATCH LOADED';
    return {
      state: 'waiting',
      record: null,
      title: up ? 'UP NEXT' : '',
      round: up ? codeOf(up.record.match) : '',
      tag: '',
      field: fieldTag(state, fieldId ?? up?.record.match.fieldId ?? ''),
      starts: up ? starts(up.record) : null,
      station: station ? stationView(state, station, null, due, labels) : null,
      plate: { clock: up ? codeOf(up.record.match) : '', icon: 'clock', per: up ? kindOf(state, up.record) : none, sec: '', dark: false, dead: false },
      bar: [],
      goal: null,
    };
  }

  const own = station ? stationView(state, station, record, null, labels) : null;
  // A station has room for the full name.
  const plate = plateOf(season.pack, record, nowMs, { stoppedAt, lost });
  const playing = now === 'running' || now === 'skip' || now === 'over' || now === 'stop' || lost;
  return {
    state: now,
    record,
    title: boardTitle(state, record.match),
    round: roundOf(state, record),
    tag: isFun(record.match) ? 'FUN MATCH' : isPractice(record.match) ? 'PRACTICE' : '',
    field: fieldTag(state, record.match.fieldId),
    starts: now === 'pre' ? starts(record) : null,
    station: own,
    plate: { ...plate, per: own && plate.per === 'TRANSITION' && season.pack?.periods.some((p) => p.id === 'shift1') ? 'TRANSITION SHIFT' : plate.per },
    bar: playing ? barView(season.pack, record, nowMs, stoppedAt) : [],
    goal: own && !lost ? goalBar(season.pack, record, own.side, nowMs) : null,
  };
}
