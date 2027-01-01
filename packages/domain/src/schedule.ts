/** Schedule generation inputs and outputs. A generated schedule is a private draft until the admin publishes it. */

import type { BreakKind, TeamNumber } from '@openarena/event-log';
import type { MatchLevel } from '@openarena/schemas';
import type { NoShowCount, ScheduledMatch } from './match.js';

export interface ScheduleBreakDefinition {
  kind: BreakKind;
  startsAt: string;
  endsAt: string;
  label: string;
}

export interface ScheduleRequest {
  level: MatchLevel;
  teams: TeamNumber[];
  matchesPerTeam: number;
  /** Field ids matches rotate across. */
  fieldIds: string[];
  /** Seconds from one match start to the next on one field. */
  cycleTimeSec: number;
  startAt: string;
  breaks: ScheduleBreakDefinition[];
  /** Minimum matches between one team's appearances. */
  minGapMatches: number;
  seed: string;
  /** Present when the draft was asked to fit as many matches as the days hold. Absent in older drafts. */
  fit?: ScheduleFitRules;
}

/** One day of qualification play. Times are ISO with an offset, or local times in the event's time zone. */
export interface ScheduleDay {
  firstMatchAt: string;
  /** The last match starts at or before this. */
  lastStartBy?: string;
  /** The last match is off the field by this. Give this, lastStartBy, or both. */
  endBy?: string;
  breaks: ScheduleBreakDefinition[];
}

/** How the matches go over the days. */
export interface FitSplit {
  /** Matches for each day. */
  perDay: number[];
  /** Every so many matches the next one waits until everyone is rested. 0: never. */
  pauseEvery: number;
}

/** A request for as many equal matches as the days hold. */
export interface ScheduleFitInput {
  level: MatchLevel;
  teams: TeamNumber[];
  days: ScheduleDay[];
  fieldIds: string[];
  /** Seconds from one match start to the next on one field. */
  cycleTimeSec: number;
  /** True: nobody typed that time; OpenArena stretched it over the days (offeredCycleSec). */
  cycleOffered?: true;
  /** Seconds the match clock runs. */
  matchSec: number;
  /** Seconds to clear and reset the field after a match. */
  resetSec: number;
  /** Matches between a team's own matches, or the same rest in real time (a break or a night counts). */
  minGapMatches?: number;
  /** Minutes from the end of a team's match to the start of its next. */
  turnaroundMin?: number;
  /** True: nobody typed that rest; it is the event's setting. */
  turnaroundOffered?: true;
  /** Upper limit on matches per team; 20 when absent. */
  maxMatchesPerTeam?: number;
  /** True: nobody typed that limit; it is the event's setting. */
  limitOffered?: true;
  /** True: fields never start at the same time, for a crew that serves them all. Otherwise they do when it fits more matches per team. */
  takeTurns?: boolean;
  /** The split to keep. Without it each day gets its share. */
  split?: FitSplit;
  /** The first so many days hold just so many matches; the shares go by time on both sides of that. */
  upTo?: { days: number; matches: number };
  /** IANA zone for local times and for the times written out. */
  timeZone?: string;
  seed: string;
}

/** What a fitted draft was checked against, kept with its request. */
export interface ScheduleFitRules {
  /** True: nobody typed the request's cycle, so it does not say how fast the field runs. */
  cycleOffered?: true;
  /** The days as asked, every time with its offset. */
  days: ScheduleDay[];
  matchSec: number;
  /** Seconds a match holds its field: the match and the reset. It must end before a break or the day's end. */
  fieldBusySec: number;
  /** Least seconds from the start of a team's match to the start of its next. */
  restSec: number;
  minGapMatches?: number;
  turnaroundMin?: number;
  /** True: the rest, or the limit, is the event's setting and nobody typed it. */
  turnaroundOffered?: true;
  maxMatchesPerTeam?: number;
  limitOffered?: true;
  takeTurns?: boolean;
}

/** What keeps a team from one more match: the time, the turnaround, the limit asked for, or the most OpenArena allows. */
export type FitStop = 'time' | 'turnaround' | 'limit' | 'most';

export interface ScheduleFitDay {
  matches: number;
  /** Null when no match falls on this day. */
  firstStart: string | null;
  lastStart: string | null;
  /** When the last match is off the field. */
  lastEnd: string | null;
  /** Why the day has no match: not one fits in its times, or there are fewer matches than days. */
  why?: 'time' | 'few';
}

/** What one more match per team would take. Null values: that change alone cannot do it. */
export interface FitOneMore {
  matchesPerTeam: number;
  matches: number;
  /** Start times missing, with fields starting together where the request allows it. */
  startsShort: number;
  /** Minutes to add to the end of the last day. */
  extraMinutes: number;
  /** The longest cycle that does it in the same time. */
  cycleTimeSec: number | null;
  /** Seconds that cycle leaves to reset the field after a match. */
  resetSec: number | null;
  /** True when the request has fields take turns, and starting them together would do it. */
  fieldsTogether: boolean;
}

/** The plain facts of a fit, for the page and the draft. */
export interface ScheduleFitFacts {
  teams: number;
  matchesPerTeam: number;
  matches: number;
  /** Teams that play one extra match as a surrogate. */
  surrogates: number;
  /** Match start times the days hold at this cycle and turnaround. */
  startTimes: number;
  spareStarts: number;
  /** True when fields start matches at the same time, because that fits more matches per team than taking turns. */
  fieldsTogether: boolean;
  /** Short waits added from spare time, so teams mix when the turnaround is tight. */
  mixingPauses: number;
  fieldBusySec: number;
  restSec: number;
  days: ScheduleFitDay[];
  stoppedBy: FitStop;
  oneMore: FitOneMore | null;
  /** The same facts as sentences. */
  says: string[];
}

/** The numbers a fit worked with, so the page can show the season pack's values in boxes left empty. */
export interface ScheduleFitUsed {
  cycleTimeSec: number;
  matchSec: number;
  turnaroundMin: number | null;
  /** The season's usual limit on matches per team. */
  matchesPerTeam: number;
}

export type QualityRuleId =
  | 'equalMatches'
  | 'minTurnaround'
  | 'partnerRepeats'
  | 'opponentRepeats'
  | 'sideBalance'
  | 'surrogates';

export interface QualityCheck {
  rule: QualityRuleId;
  passed: boolean;
  /** Plain sentence shown on screen before publishing. */
  says: string;
  /** Worst value found, for the report. */
  worst?: number;
}

/** The event settings a schedule follows. */
export interface ScheduleSettings {
  matchesPerTeam: number;
  restMin: number;
  matchSec: number;
  /** The ids of the event's fields. Missing on a draft of an earlier version. */
  fields?: string[];
  /** Missing on a draft of an earlier version. */
  timeZone?: string;
}

export interface ScheduleDraft {
  draftId: string;
  seed: string;
  method: string;
  request: ScheduleRequest;
  matches: ScheduledMatch[];
  quality: QualityCheck[];
  /** Present on a draft made to fit its days. */
  fit?: ScheduleFitFacts;
  /** The event's settings when it was made. Missing on a draft of an earlier version. */
  madeWith?: ScheduleSettings;
  /** Where it goes another way than those settings, as sentences to accept before publishing. Missing when it follows them. */
  differs?: string[];
  /** True: made from the day plan, so its times are the plan's. */
  dayPlan?: true;
}

export type ScheduleEditKind = 'swap' | 'noShow' | 'clearNoShow' | 'withdraw' | 'lateTeam' | 'putBack';

/** One change to the published schedule, as the log recorded it. The reason is private. */
export interface ScheduleEdit {
  seq: number;
  at: string;
  kind: ScheduleEditKind;
  team: TeamNumber;
  replacement: TeamNumber | null;
  counts: NoShowCount | null;
  surrogate: boolean;
  matchKeys: string[];
  /** For a withdrawal: its matches where the team was a surrogate, so putting it back keeps that. Absent when none. */
  surrogateIn?: string[];
  /** For a withdrawal: its matches where the team was a no-show already, so putting it back keeps that. Absent when none. */
  noShowIn?: Record<string, NoShowCount>;
  /** For a withdrawal with a replacement: the matches where the replacement took the place. */
  replacementIn?: string[];
  reason: string;
  byRole: string;
}
