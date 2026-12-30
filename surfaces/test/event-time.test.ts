/**
 * Times of day on the screens: by the event's clock on a screen set to any
 * time zone, and with the day of a match that is not today.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextFrame } from '../display/frame.js';
import { lateTag, pitNext } from '../pit/pit-view.js';
import { clockTime, dayTime } from '../shared/board-view.js';
import { shortClock, wallClock } from '../shared/dom.js';
import { eventFormat, laterDay, setEventZone, timeText } from '../shared/event-time.js';
import { publicTimes } from '../shared/next-rows.js';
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

describe('the times of a whole day', () => {
  it('make a formatter once, not for every match: the desk and every screen ask each second', () => {
    setEventZone('America/Denver');
    const state = stateWith(Array.from({ length: 80 }, (_, i) => record(i + 1, 'scheduled', ['99901'], ['99902'])));
    const Real = Intl.DateTimeFormat;
    const made = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (...args) {
      return new Real(...args);
    });
    try {
      expect(publicTimes(state, T0)).toHaveLength(80);
      expect(made.mock.calls.length).toBeLessThan(3);
    } finally {
      made.mockRestore();
    }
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
  const opts = { labels: [], clockText: clockTime };
  const day = (ms: number, name: string) => `${name} ${clockTime(ms)}`;
  const q = (n: number) => T0 + (n - 1) * 7 * 60_000;

  it('has its day in the pit, and no word about being late', () => {
    setEventZone(zone);
    expect(pitNext(state, evening, opts).rows.map((r) => r.time)).toEqual([day(q(2), 'SUN'), day(q(3), 'SUN'), day(T0 + 24 * HOUR, 'MON')]);
    expect(lateTag(pitNext(state, evening, opts).late)).toBeNull();
    expect(pitNext(state, T0, opts).rows.map((r) => r.time)).toEqual([clockTime(q(2)), clockTime(q(3)), day(T0 + 24 * HOUR, 'MON')]);
  });

  it('has its day on the audience display and the timer', () => {
    setEventZone(zone);
    const night = nextFrame(state, evening);
    expect(night.when).toBe(`STARTS ${day(q(2), 'SUN')}`);
    expect(night.later.map((r) => r.time)).toEqual([day(q(3), 'SUN'), day(T0 + 24 * HOUR, 'MON')]);
    expect(nextFrame(state, T0).when).toBe(`STARTS ${clockTime(q(2))}`);
    expect(dayTime(T0, evening)).toBe(`Sun ${clockTime(T0)}`);
    expect(dayTime(T0, T0)).toBe(clockTime(T0));
    expect(timerView(state, { pack: null, profile: null }, evening, { clockText: clockTime }).starts).toEqual({ word: 'STARTS', time: day(q(2), 'SUN') });
  });
});
