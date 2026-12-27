/**
 * When a setting may still change. The core checks every change with this, and
 * the Event page prints the same words, so the two never disagree.
 */

import { matchLengthSec, type SeasonPack } from '@openarena/schemas';
import { Clock } from '../allinone/schedule-fit.js';
import { isPracticeMatch, matchShort } from '../match.js';
import type { EventSettings } from '../event.js';
import type { MatchRecord, OpenArenaState } from '../state.js';
import { clockWords, type SettingDef } from './rules.js';

export interface LockState {
  open: boolean;
  /** What locks it, or what it waits for. In capitals, as the page shows it. */
  says: string;
  /** Locked, and FIX A MISTAKE may still change it: with the admin code, a reason, and the head referee's yes. */
  fix?: boolean;
  /** Open, but only with the admin code and a reason. */
  needsCode?: boolean;
}

const idle = (r: MatchRecord): boolean => r.state === 'scheduled' || r.state === 'replayPending';
const onField = (r: MatchRecord): boolean => r.state === 'loaded' || r.state === 'running';
const short = (r: MatchRecord): string => matchShort(r.match).toUpperCase();

/** The first match that counts and is loaded, played, or saved. */
function firstCounted(state: OpenArenaState): MatchRecord | null {
  return state.matches.order.map((k) => state.matches.byKey[k]!).find((r) => !isPracticeMatch(r.match) && !idle(r)) ?? null;
}

const LATER = 'LOCKS WHEN THE FIRST QUALIFICATION MATCH IS LOADED';

function gameLock(state: OpenArenaState, scoring: boolean): LockState {
  const all = Object.values(state.matches.byKey);
  const practice = all.find((r) => isPracticeMatch(r.match) && onField(r));
  const first = firstCounted(state);
  if (!first) return practice ? { open: false, says: 'WAIT UNTIL THE PRACTICE MATCH IS OVER' } : { open: true, says: LATER };
  const name = short(first);
  if (!scoring) return { open: false, says: first.state === 'loaded' ? `UNLOAD ${name} TO CHANGE THIS` : `LOCKED SINCE ${name} WAS LOADED` };
  if (Object.values(state.scoring.results).some((r) => r && !isPracticeMatch({ level: state.matches.byKey[r.matchKey]?.match.level ?? '' }))) return { open: false, says: `LOCKED SINCE THE FIRST RESULT WAS SAVED` };
  const running = all.find((r) => r.state === 'running');
  if (running) return { open: false, says: `LOCKED WHILE ${short(running)} RUNS` };
  return { open: false, fix: true, says: first.state === 'loaded' ? `UNLOAD ${name}, OR FIX A MISTAKE` : `LOCKED SINCE ${name} WAS LOADED. FIX A MISTAKE UNTIL THE FIRST RESULT IS SAVED` };
}

export function settingLock(def: Pick<SettingDef, 'lock' | 'break'>, state: OpenArenaState): LockState {
  switch (def.lock) {
    case 'none':
      return { open: true, says: 'STAYS OPEN' };
    case 'lengths':
      return gameLock(state, false);
    case 'scoring':
      return gameLock(state, true);
    case 'schedule':
      return state.schedule.publishedLevels.includes('qualification') ? { open: false, says: 'LOCKED SINCE THE SCHEDULE WAS PUBLISHED' } : { open: true, says: 'LOCKS WHEN THE SCHEDULE IS PUBLISHED' };
    case 'selection':
      if (state.playoffs?.bracket.published) return { open: false, says: 'LOCKED SINCE THE BRACKET WAS PUBLISHED' };
      // The running selection keeps the values it started with, so a change now would only make two pages disagree.
      if ((state.playoffs?.selection.status ?? 'none') !== 'none') return { open: false, says: 'LOCKED SINCE ALLIANCE SELECTION STARTED. RESTART SELECTION OPENS IT AGAIN' };
      return { open: true, says: 'LOCKS WHEN ALLIANCE SELECTION STARTS' };
    case 'pickClock':
      if (state.playoffs?.bracket.published) return { open: false, says: 'LOCKED SINCE THE BRACKET WAS PUBLISHED' };
      return { open: true, says: 'STAYS OPEN. CHANGES START WITH THE NEXT CLOCK' };
    case 'foulRecord':
      // One of the two for the whole event, from its first match with a crew on.
      return state.crew?.setup && (Object.keys(state.crew.matches).length > 0 || (state.practice?.lastNumber ?? 0) > 0)
        ? { open: false, says: 'LOCKED SINCE THE FIRST MATCH WITH A REFEREE CREW' }
        : { open: true, says: 'LOCKS WITH THE FIRST MATCH THAT HAS A REFEREE CREW' };
    case 'rest': {
      const started = Object.values(state.matches.byKey).some((r) => (r.match.level === 'playoff' || r.match.level === 'final') && !idle(r));
      return started ? { open: true, needsCode: true, says: 'NEEDS THE ADMIN CODE AND A REASON. COUNTS FOR THE NEXT MATCHES' } : { open: true, says: 'STAYS OPEN. NEEDS THE ADMIN CODE ONCE THE PLAYOFFS START' };
    }
    case 'break': {
      const b = state.playoffs?.bracket;
      if (b?.published && b.format?.id === def.break?.formatId && Object.entries(b.matchSeries).some(([k, at]) => at.seriesId === def.break!.matchId && state.matches.byKey[k] !== undefined && !idle(state.matches.byKey[k]!))) return { open: false, says: 'THIS MATCH HAS STARTED' };
      return { open: true, says: 'EACH BREAK LOCKS WHEN ITS MATCH STARTS' };
    }
  }
}

/**
 * Why the season or the fields of an event cannot change like this. The published schedule was made for them. A name of
 * a field may always change.
 */
export function setupLocked(state: OpenArenaState, was: Pick<EventSettings, 'seasonPackId' | 'fields'>, next: Pick<EventSettings, 'seasonPackId' | 'fields'>): string | null {
  const lock = settingLock({ lock: 'schedule' }, state);
  if (!lock.open && next.seasonPackId !== was.seasonPackId) return `SEASON: ${lock.says}`;
  const ids = (e: Pick<EventSettings, 'fields'>) => e.fields.map((f) => f.fieldId);
  const gone = ids(was).filter((id) => !ids(next).includes(id));
  if (!lock.open && (gone.length > 0 || ids(next).some((id) => !ids(was).includes(id)))) return `FIELDS: ${lock.says}`;
  const used = Object.values(state.matches.byKey).find((r) => gone.includes(r.match.fieldId) && (!isPracticeMatch(r.match) || state.matches.onField[r.match.fieldId] === r.match.matchKey));
  return used ? `${short(used)} is on this field, so the field stays.` : null;
}

/**
 * What to ask before longer matches are saved once the schedule is published: a match and its field reset no longer
 * fit between two starts on one field, so every match would run later. Null when they fit, or get no longer.
 */
export function tightSays(state: OpenArenaState, was: SeasonPack, now: Pick<SeasonPack, 'periods' | 'fieldResetSec'>): string | null {
  const takes = (p: Pick<SeasonPack, 'periods' | 'fieldResetSec'>): number => matchLengthSec(p) + p.fieldResetSec;
  if (takes(now) <= takes(was)) return null;
  const last = new Map<string, number>();
  let gap = Infinity;
  const starts = Object.values(state.matches.byKey)
    .filter((r) => r.match.level === 'qualification')
    .map((r) => ({ field: r.match.fieldId, at: Date.parse(r.match.scheduledStart) }))
    .filter((x) => Number.isFinite(x.at))
    .sort((a, b) => a.at - b.at);
  for (const { field, at } of starts) {
    gap = Math.min(gap, (at - (last.get(field) ?? -Infinity)) / 1000);
    last.set(field, at);
  }
  return takes(now) > gap ? `A MATCH AND ITS FIELD RESET WOULD TAKE ${clockWords(takes(now))}. THE PUBLISHED MATCHES START ${clockWords(Math.floor(gap))} APART, SO EACH ONE WOULD RUN LATER` : null;
}

/** Later than this in the morning is a new day, however late the evening was. */
const NIGHT_ENDS = '05:00';

/** The dates that matches belong to, from their starts in order. Play that runs on past midnight belongs to the day before. */
export function matchDates(starts: readonly number[], clock: Clock): string[] {
  const out: string[] = [];
  starts.forEach((ms, i) => {
    const at = clock.write(ms);
    out.push(i > 0 && ms - starts[i - 1]! < 3_600_000 && at.slice(11, 16) < NIGHT_ENDS ? out[i - 1]! : at.slice(0, 10));
  });
  return out;
}

type When = Pick<EventSettings, 'startDate' | 'endDate' | 'timeZone'>;

/**
 * What to ask before other event dates or another time zone are saved once a schedule is published, and what happens to
 * its times. Null when there is nothing to ask. The zone of matches that a field system gives only changes how they read.
 */
export function datesSay(state: OpenArenaState, was: When, next: When): string | null {
  const zone = next.timeZone !== was.timeZone;
  if (!zone && next.startDate === was.startDate && next.endDate === was.endDate) return null;
  const linked = state.mode.fieldMode === 'linked';
  const matches = Object.values(state.matches.byKey)
    .filter((r) => r.match.level === 'qualification' && Number.isFinite(Date.parse(r.match.scheduledStart)))
    .sort((a, b) => Date.parse(a.match.scheduledStart) - Date.parse(b.match.scheduledStart));
  if (matches.length === 0) return null;
  const one = matches.length === 1;
  const [before, after] = [new Clock(was.timeZone), new Clock(next.timeZone)];
  const says: string[] = [];
  if (zone) {
    const { match } = matches[0]!;
    const ms = Date.parse(match.scheduledStart);
    const all = one ? 'The published match' : `All ${matches.length} published matches`;
    says.push(
      linked
        ? `${all} will read another time: ${matchShort(match)} is ${after.say(ms)} instead of ${before.say(ms)}. The field system sets when ${one ? 'it starts' : 'they start'}.`
        : `${all} ${one ? 'keeps its' : 'keep their'} time on the clock, as printed: ${matchShort(match)} stays ${before.say(ms)}, now by the clock of ${next.timeZone}.`,
    );
  }
  const clock = linked ? after : before;
  const out = matchDates(matches.map((r) => Date.parse(r.match.scheduledStart)), clock).filter((d) => d < next.startDate || d > next.endDate);
  if (out.length > 0) {
    const last = out[out.length - 1]!;
    says.push(`${out.length === 1 ? '1 published match is' : `${out.length} published matches are`} on ${out[0]}${last === out[0] ? '' : ` to ${last}`}, outside the new dates. ${out.length === 1 ? 'It keeps its time' : 'They keep their times'}.`);
  } else if (!zone) says.push(one ? 'The published match keeps its date and time.' : `All ${matches.length} published matches keep their dates and times.`);
  return says.join(' ');
}

/** The starts that keep every match at its time on the clock, and so on paper, when the event gets another time zone. Practice matches have no printed time. */
export function startsInZone(state: OpenArenaState, was: string, next: string): Array<{ matchKey: string; scheduledStart: string }> {
  const [before, after] = [new Clock(was), new Clock(next)];
  return Object.values(state.matches.byKey).flatMap(({ match }) => {
    const ms = Date.parse(match.scheduledStart);
    if (isPracticeMatch(match) || !Number.isFinite(ms)) return [];
    const r = after.read(before.write(ms).slice(0, 23), match.matchKey);
    // A time that the clocks skip that night has no other start to go to.
    return 'ms' in r && r.ms !== ms ? [{ matchKey: match.matchKey, scheduledStart: after.write(r.ms) }] : [];
  });
}
