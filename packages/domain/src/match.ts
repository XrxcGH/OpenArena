/**
 * Matches, sides, and the match state machine.
 *
 * The machine alone says what may happen next to a match, so the timer, the
 * scorer pages, the head referee panel, and robot control cannot disagree.
 *
 *   scheduled --load--> loaded --start--> running --end--> scoring
 *   scoring --beginReview--> underReview --approve--> committed --post--> posted
 *   underReview --return--> scoring
 *   underReview --replay--> replayPending --load--> loaded (isReplay)
 *   loaded --unload--> scheduled
 *   running --abort--> aborted   (Stop All, or an Official's abort)
 *   aborted --replay--> replayPending        (Official decides)
 *   aborted --resume--> scoring             (Official decides a result from what was played)
 *   aborted --unload--> scheduled           (Official decides to drop it for now)
 *
 * Corrections to a committed or posted match do not move the machine; they
 * are audited `score.corrected` events (see results.ts).
 */

import type { MatchLevel } from '@openarena/schemas';
import type { SideTeams, TeamNumber } from '@openarena/event-log';
import type { FunLabel } from './fun.js';

export type { MatchLevel, SideTeams };

export type NoShowCount = 'zero' | 'notCounted';

export interface NoShow {
  team: TeamNumber;
  counts: NoShowCount;
}

export interface Side extends SideTeams {
  /** Teams on this side playing as surrogates in this match. */
  surrogates?: TeamNumber[];
  /** Teams marked absent for this match, and how each counts. */
  noShows?: NoShow[];
}

export interface ScheduledMatch {
  matchKey: string;
  level: MatchLevel;
  number: number;
  set?: number;
  fieldId: string;
  /** ISO 8601 with offset. Imported times are editable estimates. */
  scheduledStart: string;
  sides: Side[];
  /** A fun match (fun.ts). Its level is practice. */
  fun?: FunLabel;
}

export type MatchState =
  | 'scheduled'
  | 'loaded'
  | 'running'
  | 'scoring'
  | 'underReview'
  | 'committed'
  | 'posted'
  | 'aborted'
  | 'replayPending';

export const MATCH_STATES: readonly MatchState[] = [
  'scheduled',
  'loaded',
  'running',
  'scoring',
  'underReview',
  'committed',
  'posted',
  'aborted',
  'replayPending',
];

export type MatchAction =
  | 'load'
  | 'unload'
  | 'start'
  | 'end'
  | 'abort'
  | 'beginReview'
  | 'approve'
  | 'return'
  | 'replay'
  | 'resume'
  | 'post';

/** Roles that may take an action. Safety stops (Stop All) are separate and always allowed. */
export type ActionAuthority = 'desk' | 'official' | 'reviewer';

interface Transition {
  from: MatchState[];
  to: MatchState;
  /** Who decides. `reviewer` is the desk role or the Official role on the head referee panel. */
  authority: ActionAuthority;
}

export const MATCH_TRANSITIONS: Record<MatchAction, Transition> = {
  load: { from: ['scheduled', 'replayPending'], to: 'loaded', authority: 'desk' },
  unload: { from: ['loaded', 'aborted'], to: 'scheduled', authority: 'desk' },
  start: { from: ['loaded'], to: 'running', authority: 'desk' },
  end: { from: ['running'], to: 'scoring', authority: 'desk' },
  abort: { from: ['running', 'loaded'], to: 'aborted', authority: 'official' },
  beginReview: { from: ['scoring'], to: 'underReview', authority: 'reviewer' },
  approve: { from: ['underReview'], to: 'committed', authority: 'reviewer' },
  return: { from: ['underReview'], to: 'scoring', authority: 'reviewer' },
  replay: { from: ['underReview', 'aborted'], to: 'replayPending', authority: 'official' },
  resume: { from: ['aborted'], to: 'scoring', authority: 'official' },
  post: { from: ['committed'], to: 'posted', authority: 'desk' },
};

export type TransitionResult = { ok: true; to: MatchState } | { ok: false; reason: string };

/** The state after an action, or a plain sentence saying why it cannot happen. */
export function nextMatchState(state: MatchState, action: MatchAction): TransitionResult {
  const t = MATCH_TRANSITIONS[action];
  if (t.from.includes(state)) return { ok: true, to: t.to };
  return {
    ok: false,
    reason: `A match that is ${STATE_WORDS[state]} cannot be ${ACTION_WORDS[action]}. It can be ${ACTION_WORDS[action]} only when it is ${t.from
      .map((s) => STATE_WORDS[s])
      .join(' or ')}.`,
  };
}

export function allowedActions(state: MatchState): MatchAction[] {
  return (Object.keys(MATCH_TRANSITIONS) as MatchAction[]).filter((a) => MATCH_TRANSITIONS[a].from.includes(state));
}

/** A match is "in progress" from load until it is posted, unloaded, or aborted and decided. The mode cannot switch then. */
export function isInProgress(state: MatchState): boolean {
  return state !== 'scheduled' && state !== 'posted';
}

/** A practice match: no schedule, never ranked, never in results or exports. */
export function isPracticeMatch(m: { level: string }): boolean {
  return m.level === 'practice';
}

/** A playoff match earns no ranking points, whatever its log stored, so no page or export shows them for one. */
export function isPlayoffLevel(level: string): boolean {
  return level === 'playoff' || level === 'final';
}

const LEVEL_WORDS: Record<string, string> = {
  practice: 'Practice',
  qualification: 'Qualification',
  playoff: 'Playoff',
  final: 'Final',
  test: 'Test',
  scrimmage: 'Scrimmage',
};
const LEVEL_SHORT: Record<string, string> = { qualification: 'Q', playoff: 'M', final: 'F', test: 'T', scrimmage: 'S' };
type Nameable = Pick<ScheduledMatch, 'level' | 'number'> & { set?: number; matchKey?: string; fun?: FunLabel };

/** A bracket match by its set: "Playoff match 3", then "(tie replay)" from the second attempt on. */
function bracketName(word: string, set: number, attempt: number): string {
  if (attempt <= 1) return `${word} ${set}`;
  return attempt === 2 ? `${word} ${set} (tie replay)` : `${word} ${set} (tie replay ${attempt - 1})`;
}

/** Finals after this one are overtime matches (FRC manual 10.6.2.2): Final 3, then Overtime 1. */
export const LAST_FINAL = 3;

/** The name a person reads: "Qualification 4", "Practice 2", "Playoff match 3", "Final 1". Headings, sentences, pickers, the TV. Never the storage key. */
export function matchName(m: Nameable): string {
  // Never a number: it would read as a match of the schedule.
  if (m.fun) return m.fun.title;
  const word = LEVEL_WORDS[m.level];
  if (!word) return m.matchKey ?? `Match ${m.number}`;
  if (m.set !== undefined && m.level === 'playoff') return bracketName('Playoff match', m.set, m.number);
  if (m.set !== undefined && m.level === 'final') return m.set > LAST_FINAL ? bracketName('Overtime', m.set - LAST_FINAL, m.number) : bracketName('Final', m.set, m.number);
  return m.set !== undefined ? `${word} ${m.set}-${m.number}` : `${word} ${m.number}`;
}

/** The short form for tables and chips: "Q4", "M3", "F1", "M3 replay". A practice match stays "Practice 2", so it never reads as a scheduled match. */
export function matchShort(m: Nameable): string {
  if (isPracticeMatch(m)) return matchName(m);
  const letter = LEVEL_SHORT[m.level];
  if (!letter) return matchName(m);
  if (m.set !== undefined && (m.level === 'playoff' || m.level === 'final')) {
    const short = m.level === 'final' && m.set > LAST_FINAL ? `OT${m.set - LAST_FINAL}` : `${letter}${m.set}`;
    return m.number <= 1 ? short : m.number === 2 ? `${short} replay` : `${short} replay ${m.number - 1}`;
  }
  return m.set !== undefined ? `${letter}${m.set}-${m.number}` : `${letter}${m.number}`;
}

/** True while a robot could be enabled: only while the match clock runs. */
export function robotsMayRun(state: MatchState): boolean {
  return state === 'running';
}

export const STATE_WORDS: Record<MatchState, string> = {
  scheduled: 'scheduled',
  loaded: 'loaded on the field',
  running: 'running',
  scoring: 'waiting for scorers',
  underReview: 'under head referee review',
  committed: 'committed',
  posted: 'posted',
  aborted: 'stopped',
  replayPending: 'waiting for a replay',
};

/** Sentence-case words for a match's state in tables and badges. STATE_WORDS stays for sentences. */
export const MATCH_STATE_LABELS: Record<MatchState, string> = {
  scheduled: 'Scheduled',
  loaded: 'Loaded',
  running: 'Running',
  scoring: 'Scoring',
  underReview: 'In review',
  committed: 'Committed',
  posted: 'Posted',
  aborted: 'Stopped',
  replayPending: 'Waiting for a replay',
};

/** Badge tone per state, matching kit.css .badge.off/info/ok/warn/err. */
export const MATCH_STATE_TONE: Record<MatchState, 'off' | 'info' | 'ok' | 'warn' | 'err'> = {
  scheduled: 'off',
  loaded: 'info',
  running: 'info',
  scoring: 'warn',
  underReview: 'warn',
  replayPending: 'warn',
  aborted: 'err',
  committed: 'ok',
  posted: 'ok',
};

/** The state of one match in words. A fun match the desk ended without a score keeps its state, and nobody scores it. */
export const matchStateWord = (m: { state: MatchState; endedAt?: string | undefined }): string => (m.endedAt ? 'Ended' : MATCH_STATE_LABELS[m.state]);
export const matchStateTone = (m: { state: MatchState; endedAt?: string | undefined }) => (m.endedAt ? 'info' : MATCH_STATE_TONE[m.state]);

export const ACTION_WORDS: Record<MatchAction, string> = {
  load: 'loaded',
  unload: 'unloaded',
  start: 'started',
  end: 'ended',
  abort: 'aborted',
  beginReview: 'sent to review',
  approve: 'approved',
  return: 'returned to the scorers',
  replay: 'set for a replay',
  resume: 'scored from what was played',
  post: 'posted',
};
