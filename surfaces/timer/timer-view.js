// @ts-check
/**
 * What the field timer shows, as plain data: the field and match title, the
 * station chip when the timer is bound to a station, the word and its
 * glyph, the clock, the next match while waiting, the says line, and the
 * period rail. Pure, so tests run it in Node; timer.js only draws it.
 *
 * The plate state comes from timerPlate (model.js), unchanged: this adds
 * the arena look's pieces around it.
 */

import { clockView } from '../shared/clock.js';
import { otherDay } from '../shared/event-time.js';
import { allPlayed, fieldLabel, isPractice, matchOnField, matchTitle, nextForStation, nextPeriodLine, railView, stationLabel, teamName, timerPlate, upcomingWithTimes } from '../shared/model.js';
import { ARENA_WORDS, SAYS, TIMER_WORDS, stationNextLine, withDay } from '../shared/says.js';

/**
 * @typedef {import('../shared/model.js').PublicState} PublicState
 * @typedef {import('../shared/model.js').SideLabel} SideLabel
 * @typedef {import('../shared/icons.js').IconName} IconName
 * @typedef {import('../shared/clock.js').Timing} Timing
 * @typedef {{ side: string, label: string, team: string, name: string, noShow?: true }} StationChip
 * @typedef {{ label: string, title: string, atMs: number | null, line: string }} NextMatch
 * @typedef {{
 *   state: ReturnType<typeof timerPlate>['state'],
 *   record: import('../shared/model.js').MatchRecord | null,
 *   field: string,
 *   title: string,
 *   chip: StationChip | null,
 *   word: string,
 *   icon: IconName | null,
 *   tone: 'accent' | 'ink' | 'quiet',
 *   clock: string,
 *   clockQuiet: boolean,
 *   clockLabel: string,
 *   next: NextMatch | null,
 *   what: string,
 *   todo: string,
 *   rail: import('../shared/model.js').RailView | null,
 * }} TimerView
 */

/**
 * The station chip: "Red 2", the team at that position in this match (or,
 * while waiting, in the next match there), its name, and whether the desk
 * marked it a no-show.
 * @param {PublicState} state
 * @param {string} station Such as red2.
 * @param {import('../shared/model.js').MatchRecord | null} record
 * @param {{ team: string, record: import('../shared/model.js').MatchRecord } | null} next
 * @param {SideLabel[]} labels
 * @returns {StationChip | null}
 */
export function stationChip(state, station, record, next, labels) {
  const m = /^(.*?)(\d+)$/.exec(station);
  if (!m) return null;
  const side = m[1] ?? '';
  const team = record ? record.match.sides.find((s) => s.id === side)?.teams[Number(m[2]) - 1] ?? '' : next?.team ?? '';
  const noShow = Boolean(team) && (record ?? next?.record)?.match.sides.some((s) => s.id === side && s.noShows?.some((n) => n.team === team));
  return { side, label: stationLabel(station, labels), team, name: team ? teamName(state, team) : '', ...(noShow ? { noShow: true } : {}) };
}

/**
 * @param {PublicState} state
 * @param {{ pack: Timing | null, profile: { sides: SideLabel[] } | null }} season
 * @param {number} nowMs
 * @param {{ fieldId?: string | null, station?: string | null, stoppedAt?: Record<string, number>, lostForMs?: number }} [opts]
 * @returns {TimerView}
 */
export function timerView(state, season, nowMs, opts = {}) {
  const labels = season.profile?.sides ?? [];
  const fieldId = opts.fieldId ?? null;
  const station = opts.station ?? null;
  const record = matchOnField(state, fieldId);
  const stoppedAt = record ? opts.stoppedAt?.[record.match.matchKey] : undefined;
  const clock = record ? clockView(season.pack, record, nowMs, stoppedAt) : null;
  const plate = timerPlate(record, clock, opts.lostForMs ?? 0);

  // The field: this match's, else the one this timer is set to, else the event's first.
  const fields = Array.isArray(state.event?.fields) ? /** @type {Array<{ fieldId?: string }>} */ (state.event.fields) : [];
  const fid = record?.match.fieldId ?? fieldId ?? fields[0]?.fieldId ?? '';
  const field = fid ? fieldLabel(state, fid) : '';
  const title = record ? matchTitle(record.match) + (record.isReplay ? ' (replay)' : '') : state.event?.name ?? '';

  /** @type {NextMatch | null} */
  let next = null;
  /** @type {ReturnType<typeof nextForStation>} */
  let stationNext = null;
  if (!record) {
    if (station) {
      const n = nextForStation(state, nowMs, station, fieldId, labels);
      if (n) {
        stationNext = n;
        next = { label: ARENA_WORDS.nextOnStation, title: n.title, atMs: n.atMs, line: stationNextLine(withDay(n.label, otherDay(n.atMs, nowMs)), n.name || n.team, n.station) };
      }
    } else {
      const up = upcomingWithTimes(state, nowMs, fieldId)[0];
      if (up) next = { label: ARENA_WORDS.upNext, title: matchTitle(up.record.match), atMs: up.atMs, line: withDay(up.label, otherDay(up.atMs, nowMs)) };
    }
  }

  /** @type {TimerView} */
  const view = {
    state: plate.state,
    record,
    field,
    title,
    chip: station ? stationChip(state, station, record, stationNext, labels) : null,
    word: plate.word,
    icon: null,
    tone: 'accent',
    clock: clock?.text ?? '',
    clockQuiet: false,
    clockLabel: '',
    next,
    what: plate.line.what,
    todo: plate.line.todo,
    rail: record ? railView(season.pack, record, nowMs, stoppedAt) : null,
  };

  switch (plate.state) {
    case 'waiting': {
      const line = allPlayed(state) ? SAYS.allPlayed : SAYS.noMatch;
      // A station plate carries no operator line: the desk's step is not the drive team's.
      return { ...view, word: TIMER_WORDS.waiting, icon: 'clock', tone: 'ink', clock: '', what: line.what, todo: station ? '' : line.todo, rail: null };
    }
    case 'lost': {
      // The clock runs on this screen's own count of the core's time, so it goes on; only what the desk does since is unknown.
      const skip = clock?.skipText ?? null;
      const label = [clock?.periodLabel ?? '', skip === null ? TIMER_WORDS.matchClock : `${TIMER_WORDS.matchClock} ${view.clock}`].filter(Boolean).join(' \u00b7 ');
      return { ...view, word: TIMER_WORDS.linkLost, icon: 'bang', tone: 'ink', clock: skip ?? view.clock, clockLabel: label, rail: null };
    }
    case 'stop':
      return { ...view, word: ARENA_WORDS.stop, icon: 'x', tone: 'ink', clockLabel: view.clock ? ARENA_WORDS.timeLeft : '' };
    case 'pre':
      return { ...view, icon: 'clock', tone: 'quiet', clockQuiet: true, clockLabel: ARENA_WORDS.matchLength };
    case 'over':
      return { ...view, word: ARENA_WORDS.matchOver, tone: 'quiet', clockQuiet: true };
    case 'skip':
    case 'running': {
      const coming = record ? nextPeriodLine(season.pack, record, nowMs) : '';
      const practice = record ? isPractice(record.match) : false;
      const todo = [coming, practice ? plate.line.todo : ''].filter(Boolean).join(' \u00b7 ');
      if (plate.state === 'skip' && clock) return { ...view, clock: clock.skipText ?? '', clockLabel: `${TIMER_WORDS.matchClock} ${clock.text}`, todo };
      return { ...view, todo };
    }
    default:
      return view;
  }
}
