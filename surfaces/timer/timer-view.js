// @ts-check
/**
 * What the field timer shows, as plain data: the match, the clock with its
 * period, the period bar, and, when the timer is bound to a station, that
 * station and its team. Pure, so tests run it in Node; timer.js only draws it.
 *
 * With the link down during a match the clock is dashes: this screen cannot
 * know whether the match still runs, so it never shows a time that may be wrong.
 */

import { barView, boardTitle, codeOf, fieldTag, isAgain, kindOf, plateOf } from '../shared/board-view.js';
import { clockView } from '../shared/clock.js';
import { laterDay } from '../shared/event-time.js';
import { allPlayed, isPractice, matchOnField, nextForStation, stationLabel, teamName, timerPlate, upcomingWithTimes } from '../shared/model.js';

/**
 * @typedef {import('../shared/model.js').PublicState} PublicState
 * @typedef {import('../shared/model.js').MatchRecord} MatchRecord
 * @typedef {import('../shared/model.js').SideLabel} SideLabel
 * @typedef {import('../shared/clock.js').Timing} Timing
 * @typedef {{ side: string, label: string, position: string, team: string, name: string, noShow?: true }} StationView
 * @typedef {{
 *   state: ReturnType<typeof timerPlate>['state'],
 *   record: MatchRecord | null,
 *   title: string,
 *   round: string,
 *   tag: string,
 *   field: string,
 *   starts: string,
 *   station: StationView | null,
 *   plate: import('../shared/board-view.js').PlateView,
 *   bar: import('../shared/board-view.js').BarPart[],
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

  /** @param {number | null} ms */
  const time = (ms) => (ms === null ? '' : [laterDay(ms, nowMs).split(',')[0], opts.clockText?.(ms) ?? ''].filter(Boolean).join(' ').toUpperCase());
  if (!record) {
    const due = station ? nextForStation(state, nowMs, station, fieldId, labels) : null;
    const up = due ?? upcomingWithTimes(state, nowMs, fieldId)[0] ?? null;
    const none = allPlayed(state) ? 'ALL MATCHES PLAYED' : 'NO MATCH LOADED';
    return {
      state: 'waiting',
      record: null,
      title: 'UP NEXT',
      round: up ? codeOf(up.record.match) : '',
      tag: '',
      field: fieldTag(state, fieldId ?? up?.record.match.fieldId ?? ''),
      starts: up ? time(up.atMs) : '',
      station: station ? stationView(state, station, null, due, labels) : null,
      plate: { clock: up ? codeOf(up.record.match) : '', icon: 'clock', per: up ? kindOf(state, up.record) : none, sec: '', dark: false, dead: false },
      bar: [],
    };
  }

  const playing = now === 'running' || now === 'skip' || now === 'over' || now === 'stop' || lost;
  return {
    state: now,
    record,
    title: boardTitle(record.match),
    round: isAgain(record) ? 'REPLAY' : '',
    tag: isPractice(record.match) ? 'PRACTICE' : '',
    field: fieldTag(state, record.match.fieldId),
    starts: '',
    station: station ? stationView(state, station, record, null, labels) : null,
    plate: plateOf(season.pack, record, nowMs, { stoppedAt, lost }),
    bar: playing ? barView(season.pack, record, nowMs, stoppedAt) : [],
  };
}
