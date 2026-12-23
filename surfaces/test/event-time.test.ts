/**
 * Times of day on the screens: by the event's clock on a screen set to any
 * time zone, and with the day of a match that is not today.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { clockTime, dayTime, standbyFrame, upNextFrame } from '../display/frame.js';
import { deckCard, scheduleView } from '../pit/pit-view.js';
import { shortClock, wallClock } from '../shared/dom.js';
import { eventFormat, laterDay, setEventZone, timeText } from '../shared/event-time.js';
import { ARENA_WORDS, SAYS } from '../shared/says.js';
import { timerView } from '../timer/timer-view.js';
import { T0, iso, record, stateWith } from './fixtures.js';

afterEach(() => setEventZone(undefined));

const HOUR = 60 * 60_000;
/** The minutes and hour as the zone reads them, whatever 12 or 24 hour style this computer uses. */
const read = (ms: number, timeZone?: string) => new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit', timeZone }).format(ms);

describe('the event clock', () => {
  it('shows every time in the event zone, not in the zone of the screen', () => {
    for (const zone of ['America/Los_Angeles', 'Asia/Tokyo', 'Asia/Kolkata']) {
      setEventZone(zone);
      for (const show of [wallClock, timeText]) expect(show(T0)).toBe(read(T0, zone));
      for (const show of [shortClock, clockTime]) expect(read(T0, zone)).toContain(show(T0));
    }
  });

  it('follows the screen when the core sends no zone, or one this browser does not know', () => {
    setEventZone('Asia/Tokyo');
    setEventZone('Mars/Olympus');
    expect(wallClock(T0)).toBe(read(T0));
    setEventZone(undefined);
    expect(wallClock(T0)).toBe(read(T0));
  });

  it('names a day only when it is a later one by the event clock', () => {
    setEventZone('America/Los_Angeles');
    // T0 is Sunday, December 20, 9:00 in Los Angeles.
    expect(laterDay(T0 + 14 * HOUR, T0)).toBe('');
    expect(laterDay(T0 + 24 * HOUR, T0)).toBe('Mon, Dec 21');
    expect(laterDay(null, T0)).toBe('');
    // A match left from an earlier day is played now.
    expect(laterDay(T0, T0 + 24 * HOUR)).toBe('');
    // The same two moments are one day in Los Angeles and two in Tokyo.
    setEventZone('Asia/Tokyo');
    expect(laterDay(T0 + 14 * HOUR, T0 - 3 * HOUR)).toBe('Mon, Dec 21');
    expect(eventFormat('en-US', { hour: 'numeric' }).format(T0)).toBe('2 AM');
  });
});

describe('a next match on another day', () => {
  const zone = 'America/Los_Angeles';
  /** Saturday evening. Q2 and Q3 start on Sunday and Q4 on Monday. */
  const evening = T0 - 14 * HOUR;
  const monday = record(4, 'scheduled', ['99901'], ['99902']);
  monday.match.scheduledStart = iso(T0 + 24 * HOUR);
  const rest = [record(2, 'scheduled', ['99901'], ['99902']), record(3, 'scheduled', ['99903'], ['99904']), monday];
  const state = stateWith([record(1, 'posted', ['99901'], ['99902']), ...rest]);
  const opts = { labels: [], clockText: wallClock };

  it('is not called to queuing on the pit screen, and the schedule says the day', () => {
    setEventZone(zone);
    expect(deckCard(state, evening, opts)?.label).toBe(`${ARENA_WORDS.onDeck} \u00b7 Sun, Dec 20`);
    expect(scheduleView(state, evening, opts).timesNote).toBe('From Q4: Mon');
    expect(scheduleView(stateWith(rest.slice(0, 2)), evening, opts).timesNote).toBe('Sun, Dec 20');
    expect(scheduleView(stateWith(rest.slice(0, 2)), T0, opts).timesNote).toBe('Scheduled times');
    expect(deckCard(state, T0, opts)?.label).toBe(`${ARENA_WORDS.onDeck} \u00b7 ${ARENA_WORDS.reportToQueuing}`);
    expect(scheduleView(state, T0, opts).timesNote).toBe('From Q4: Mon');
  });

  it('is still called to queuing when it is left from an earlier day', () => {
    setEventZone(zone);
    expect(deckCard(state, T0 + 20 * HOUR, opts)?.label).toBe(`${ARENA_WORDS.onDeck} \u00b7 ${ARENA_WORDS.reportToQueuing}`);
  });

  it('has its day on the audience display and the timer', () => {
    setEventZone(zone);
    expect(upNextFrame(state, evening)?.sub).toBe('Scheduled \u00b7 Sun, Dec 20');
    expect(upNextFrame(state, T0)?.sub).not.toContain('Dec');
    expect(upNextFrame(state, evening)?.rows.map((r) => r.word)).toEqual(['Sun', 'Mon']);
    expect(upNextFrame(state, T0)?.rows.map((r) => r.word)).toEqual([ARENA_WORDS.onDeck, 'Mon']);
    expect(dayTime(T0, evening)).toBe(`Sun ${clockTime(T0)}`);
    expect(dayTime(T0, T0)).toBe(clockTime(T0));
    const first = standbyFrame(stateWith(rest), evening, { standby: SAYS.noMatch });
    expect(first.first).toMatchObject({ day: 'Sun, Dec 20', time: clockTime(T0 + 7 * 60_000) });
    expect(first.says.todo).toContain('on Sun, Dec 20');
    expect(timerView(state, { pack: null, profile: null }, evening).next?.line).toMatch(/ \u00b7 Sun, Dec 20$/);
  });
});
