/**
 * WHO EVERYONE IS WAITING FOR: one line, the same words on every crew screen.
 * It names a job, never a person, and never how long that job takes. Yellow
 * only for a count, a referee, or a post that takes long, a tablet with no
 * link, and a hold. Red only for an emergency and a stopped match.
 */

import type { MatchState } from '../match.js';
import type { DeskCrewView } from './crew-views.js';
import { HOLD_WORDS, type HoldState } from './hold.js';

export interface WaitTablet {
  id: string;
  /** "BLUE SCORER". */
  label: string;
  here: boolean;
  /** Its count is in, or it was marked lost. */
  done: boolean;
  /** Marked lost, with no count. */
  lost?: boolean;
}

export interface WaitFacts {
  programId: string;
  /** When the emergency banner went up. */
  emergencyAt?: string | null;
  hold?: HoldState | null;
  /** The match on this field; null when there is none. */
  match: { short: string; state: MatchState; stoppedAt?: string | null } | null;
  /** The next match for this field, such as "Q15". */
  next: string | null;
  tablets: readonly WaitTablet[];
  /** START may be pressed now. */
  canStart: boolean;
  /** When the match clock was at 0:00. Null while it is not over. */
  overAt?: number | null;
  /** When the desk could first post. */
  postableAt?: number | null;
  crew?: Pick<DeskCrewView, 'head' | 'tablets' | 'submit' | 'announce' | 'canPost'> | null;
  now: number;
}

export interface Waiting {
  code: 'emergency' | 'stopped' | 'held' | 'load' | 'noLink' | 'tablets' | 'start' | 'count' | 'headReferee' | 'card' | 'post' | 'notReady';
  /** "BLUE SCORER TO SEND THE COUNT", after "Waiting for". */
  text: string;
  /** How many more wait behind it: "+1". */
  more: number;
  tone: 'normal' | 'quiet' | 'yellow' | 'red';
  /** Only an emergency, a stop, and a hold show a clock. */
  since: string | null;
  /** True once the desk may be told that a wait is long. */
  tell: boolean;
}

/** Seconds after 0:00 before a count is late, and one minute later the desk is told. */
const COUNT_LATE_SEC: Readonly<Record<string, number>> = { frc: 45 };
const COUNT_LATE_SEC_OTHER = 90;
const POST_LATE_SEC = 15;
const POST_TELL_SEC = 30;

/** The line, or null when nobody waits: a match is running, or the day is done. */
export function waitingFor(f: WaitFacts): Waiting | null {
  const say = (code: Waiting['code'], text: string, tone: Waiting['tone'] = 'normal', more = 0, x: Partial<Waiting> = {}): Waiting => ({ code, text, tone, more, since: null, tell: false, ...x });
  const past = (from: number | null | undefined) => (from === null || from === undefined ? 0 : (f.now - from) / 1000);
  if (f.emergencyAt) return say('emergency', 'EMERGENCY', 'red', 0, { since: f.emergencyAt });
  const m = f.match;
  if (m?.state === 'aborted') return say('stopped', 'MATCH STOPPED', 'red', 0, { since: m.stoppedAt ?? null });
  if (m?.state === 'running') return null;
  if (f.hold) return say('held', `HELD BY ${HOLD_WORDS[f.hold.heldBy]}`, 'yellow', 0, { since: f.hold.at });
  if (!m || m.state === 'scheduled' || m.state === 'replayPending' || m.state === 'posted') return f.next ? say('load', `DESK: LOAD ${f.next}`) : null;

  const crew = f.crew ?? null;
  if (m.state === 'loaded') {
    const gone = f.tablets.filter((t) => !t.here);
    if (gone.length > 0) return say('noLink', `${gone[0]!.label} TABLET: NO LINK`, 'yellow', gone.length - 1);
    const missing = crew ? crew.tablets.of - crew.tablets.here : 0;
    if (missing > 0) return say('tablets', missing === 1 ? '1 CREW TABLET: NO LINK' : `${missing} CREW TABLETS: NO LINK`, 'yellow');
    return f.canStart ? say('start', 'DESK: START') : say('notReady', 'DESK: SEE WHAT IS MISSING');
  }

  if (m.state === 'scoring' || m.state === 'underReview') {
    const counting = f.tablets.filter((t) => !t.done);
    // A tablet with no link comes first: somebody has to do something about it.
    const first = counting.find((t) => !t.here) ?? counting[0];
    if (first) {
      const late = COUNT_LATE_SEC[f.programId] ?? COUNT_LATE_SEC_OTHER;
      const s = past(f.overAt);
      if (!first.here) return say('noLink', `${first.label} TABLET: NO LINK`, 'yellow', counting.length - 1, { tell: true });
      return say('count', `${first.label} TO SEND THE COUNT`, s >= late ? 'yellow' : 'normal', counting.length - 1, { tell: s >= late + 60 });
    }
    if (!crew) return say('headReferee', 'HEAD REFEREE OR DESK: COMMIT', 'quiet');
    if (crew.submit.state !== 'submitted') return crew.head.mode === 'desk' ? say('headReferee', 'DESK: REVIEW', 'quiet') : say('headReferee', 'HEAD REFEREE: SUBMIT', 'quiet');
  }
  // Submitted, or committed and not posted.
  if (crew?.announce.needed && !crew.announce.done) return say('card', 'CARD: READ IT ALOUD', 'quiet');
  if (crew && m.state !== 'committed' && !crew.canPost) return say('notReady', 'DESK: SEE WHAT IS MISSING');
  const s = past(f.postableAt);
  return say('post', 'DESK: POST', s >= POST_LATE_SEC ? 'yellow' : 'normal', 0, { tell: s >= POST_TELL_SEC });
}
